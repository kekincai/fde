/// <reference types="@cloudflare/workers-types" />

/**
 * One collection run of one source: fetch, deduplicate against what is already known, gate,
 * review, publish, and record the run. `ingestSource` is the whole interface.
 */
import type { Env } from '../platform/env';
import { runInBatches } from '../platform/d1';
import { errorMessage } from '../platform/errors';
import { sha256 } from '../platform/hash';
import { jstDay } from '../platform/time';
import { persistArchive } from './archive';
import { readKnownCandidates, readParkedCandidates, recordCandidate, touchCandidates, type PreparedItem } from './candidates';
import { itemTimeConfidence } from './enrich';
import { fetchSourceItems, type FetchFailure, type FetchRequest } from './fetchSource';
import { publishArticle } from './publish';
import { evaluateCandidate, isBeforePublicBaseline, reviewWithWorkersAI, type SemanticDecision } from './review';
import { markSourceFailure, markSourceSuccess } from './sources';
import type { SourceRecord } from './sourceRegistry';

type IngestEnv = Pick<Env, 'DB' | 'AI' | 'HYPERDRIVE' | 'ARCHIVE'>;

export type IngestOptions = FetchRequest & {
  /** True when the Queue will deliver this run again; the failure is then recorded by the last attempt only. */
  willRetry?: (failure: FetchFailure) => boolean;
};

/**
 * Reviews one source run may make after its daily cap (dailyItemCap) is used up. The daily cap
 * alone drained the backlog at about 20 per source per day and only in the first run after JST
 * midnight; this keeps every run working. One run is at most cap + this many reviews (two Workers
 * AI calls each), which stays well inside a queue consumer's subrequest and wall-time limits.
 */
const BACKLOG_REVIEWS_PER_RUN = 40;

type CandidateRun = {
  semanticBudget: number;
  backlogBudget: number;
  unique: number;
  hardRejected: number;
  semanticReviewed: number;
  semanticRejected: number;
  published: number;
  duplicates: number;
  aiErrors: number;
};

/** Gates, reviews and publishes or records one candidate that has no final verdict yet. */
async function processCandidate(env: IngestEnv, source: SourceRecord, candidate: PreparedItem, run: CandidateRun): Promise<void> {
  const { item, canonicalUrl, contentHash } = candidate;
  if (isBeforePublicBaseline(item.publishedAt)) {
    run.hardRejected += 1;
    const gate = evaluateCandidate(source, item);
    await recordCandidate(env.DB, source, candidate,
      { ...gate, decision: 'reject', reasons: [...gate.reasons, 'published before the public baseline'] }, undefined, 'rejected');
    return;
  }
  const gate = evaluateCandidate(source, item);
  if (gate.decision === 'reject' || gate.score < source.minScore) {
    run.hardRejected += 1;
    await recordCandidate(env.DB, source, candidate, gate, undefined, 'rejected');
    return;
  }
  const existing = await env.DB.prepare(
    'SELECT id, content_hash, time_confidence, status FROM articles WHERE canonical_url = ?'
  ).bind(canonicalUrl).first<{ id: string; content_hash: string | null; time_confidence: number | null; status: string }>();
  // Suppressed and archived articles were taken down on purpose (migrations 0014/0015/0021).
  // A changed title or summary must not bring them back; restoring one is a migration's job.
  if (existing && (existing.status === 'suppressed' || existing.status === 'archived')) {
    run.duplicates += 1;
    await recordCandidate(env.DB, source, candidate,
      { ...gate, decision: 'reject', reasons: [...gate.reasons, `article is ${existing.status}`] }, undefined, 'rejected');
    return;
  }
  // Fallback surfaces (e.g. the YouTube channel page when RSS fails) produce a template summary
  // and an approximate date. Their content hash differs from the RSS copy, so without this check
  // they would overwrite the real description and exact timestamp of an already published article.
  if (existing && Number(existing.time_confidence ?? 0) > itemTimeConfidence(source, item)) {
    run.duplicates += 1;
    await recordCandidate(env.DB, source, candidate, gate, undefined, 'published', existing.id);
    return;
  }
  let semantic: SemanticDecision | undefined;
  if ((source.semanticPolicy ?? 'required') === 'required') {
    if (run.semanticBudget > 0) run.semanticBudget -= 1;
    else if (run.backlogBudget > 0) run.backlogBudget -= 1;
    else {
      await recordCandidate(env.DB, source, candidate, gate, undefined, 'pending');
      return;
    }
    run.semanticReviewed += 1;
    try {
      semantic = await reviewWithWorkersAI(env.AI, source, item);
    } catch (error) {
      run.aiErrors += 1;
      console.error('semantic review failed', source.id, errorMessage(error));
      await recordCandidate(env.DB, source, candidate, gate, undefined, 'pending');
      return;
    }
    // The verdict is final (publish or reject, confidence already applied), so nothing parks here.
    if (semantic.decision !== 'publish') {
      run.semanticRejected += 1;
      await recordCandidate(env.DB, source, candidate, gate, semantic, 'rejected');
      return;
    }
  }
  if (await publishArticle(env.DB, source, candidate, gate, semantic, existing?.id)) run.published += 1;
  if (!existing || existing.content_hash !== contentHash) run.unique += 1;
  else run.duplicates += 1;
}

async function recordSourceQuality(db: D1Database, sourceId: string, values: {
  discovered: number; hardRejected: number; semanticReviewed: number; semanticRejected: number;
  published: number; duplicates: number; aiErrors: number;
}): Promise<void> {
  await db.prepare(
    `INSERT INTO source_quality_daily
      (source_id, day, discovered_count, hard_rejected_count, semantic_reviewed_count,
       semantic_rejected_count, published_count, duplicate_count, ai_error_count)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(source_id, day) DO UPDATE SET
       discovered_count = discovered_count + excluded.discovered_count,
       hard_rejected_count = hard_rejected_count + excluded.hard_rejected_count,
       semantic_reviewed_count = semantic_reviewed_count + excluded.semantic_reviewed_count,
       semantic_rejected_count = semantic_rejected_count + excluded.semantic_rejected_count,
       published_count = published_count + excluded.published_count,
       duplicate_count = duplicate_count + excluded.duplicate_count,
       ai_error_count = ai_error_count + excluded.ai_error_count`
  ).bind(sourceId, jstDay(), values.discovered, values.hardRejected, values.semanticReviewed,
    values.semanticRejected, values.published, values.duplicates, values.aiErrors).run();
}

export async function ingestSource(env: IngestEnv, source: SourceRecord, options: IngestOptions): Promise<{ discovered: number; unique: number }> {
  const startedAt = new Date().toISOString();
  const runId = crypto.randomUUID();
  try {
    const result = await fetchSourceItems(source, options);
    const previousQuality = await env.DB.prepare(
      `SELECT semantic_reviewed_count FROM source_quality_daily WHERE source_id = ? AND day = ?`
    ).bind(source.id, jstDay()).first<{ semantic_reviewed_count: number }>();
    const run: CandidateRun = {
      semanticBudget: Math.max(0, (source.dailyItemCap ?? 20) - Number(previousQuality?.semantic_reviewed_count ?? 0)),
      backlogBudget: BACKLOG_REVIEWS_PER_RUN,
      unique: 0, hardRejected: 0, semanticReviewed: 0, semanticRejected: 0, published: 0, duplicates: 0, aiErrors: 0
    };

    // Hash everything first so already-known items are found with a few queries, not one per item.
    const prepared: PreparedItem[] = [];
    for (const item of result.items) {
      const canonicalUrl = normalizeUrl(item.url, source.anchoredEntries);
      if (!canonicalUrl || item.title.length < 4) continue;
      const contentHash = await sha256(`${item.title}\n${item.summary}\n${item.tags.join(' ')}`);
      prepared.push({ item, canonicalUrl, contentHash, candidateId: await sha256(`${source.id}\n${canonicalUrl}\n${contentHash}`) });
    }
    const known = await readKnownCandidates(env.DB, prepared.map((entry) => entry.candidateId));
    const seenAgain: string[] = [];
    const timeUpdates: D1PreparedStatement[] = [];

    for (const candidate of prepared) {
      const { item } = candidate;
      const prior = known.get(candidate.candidateId);
      // A pending row whose semantic_decision is no longer 'pending' holds a verdict from the earlier
      // prompt that could answer 'review'; the current review always publishes or rejects. Only
      // budget/AI-error pendings are retried. Requeue migrations reset semantic_decision to
      // 'pending' to force a new review (see the parked-candidate pass below).
      const alreadyReviewed = prior?.status === 'pending' && prior.semantic_decision !== 'pending';
      if (prior && (prior.status === 'published' || prior.status === 'rejected' || alreadyReviewed)) {
        if (prior.status === 'published' && prior.published_article_id && item.timeConfidence !== undefined) {
          // Only a timestamp at least as precise, and only when it actually differs.
          timeUpdates.push(env.DB.prepare(
            `UPDATE articles SET published_at = ?, published_at_original = ?, source_updated_at = ?,
               crawl_run_at = ?, time_confidence = ?, updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND COALESCE(time_confidence, 0) <= ?
               AND (published_at IS NOT ? OR time_confidence IS NOT ?)`
          ).bind(item.publishedAt, item.publishedAt, item.publishedAt, new Date().toISOString(), item.timeConfidence,
            prior.published_article_id, item.timeConfidence, item.publishedAt, item.timeConfidence));
        }
        run.duplicates += 1;
        seenAgain.push(candidate.candidateId);
        continue;
      }
      await processCandidate(env, source, candidate, run);
    }

    // Candidates parked earlier (no review budget left, a Workers AI error, or reset by a requeue
    // migration) are reviewed again from their stored payload with what is left of today's cap plus
    // this run's backlog budget. They no longer depend on the item still being in the feed, which
    // most parked items have left.
    const reviewsLeft = () => run.semanticBudget + run.backlogBudget;
    if ((source.semanticPolicy ?? 'required') === 'required' && reviewsLeft() > 0) {
      const inThisFetch = new Set(prepared.map((entry) => entry.candidateId));
      for (const candidate of await readParkedCandidates(env.DB, source.id, reviewsLeft() + inThisFetch.size)) {
        if (reviewsLeft() <= 0) break;
        if (!inThisFetch.has(candidate.candidateId)) await processCandidate(env, source, candidate, run);
      }
    }

    await runInBatches(env.DB, timeUpdates);
    await touchCandidates(env.DB, seenAgain);
    await recordSourceQuality(env.DB, source.id, {
      discovered: result.items.length, hardRejected: run.hardRejected, semanticReviewed: run.semanticReviewed,
      semanticRejected: run.semanticRejected, published: run.published, duplicates: run.duplicates, aiErrors: run.aiErrors
    });
    await env.DB.prepare(
      `INSERT INTO fetch_runs
       (id, source_id, status, discovered_count, unique_count, started_at, finished_at, ingest_mode, backfill_page, since_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      runId, source.id, result.meta.notModified ? 'not_modified' : 'success', result.items.length, run.unique,
      startedAt, new Date().toISOString(), options.mode, options.page ?? null, options.since ?? null
    ).run();
    if (options.mode !== 'backfill') await markSourceSuccess(env.DB, source, result.meta);
    if (!result.meta.notModified) {
      await persistArchive(env, source, result.items, result.meta.mode, startedAt).catch((error) => {
        console.error({
          event: 'ingest_archive_failed', sourceId: source.id,
          message: errorMessage(error), occurredAt: new Date().toISOString()
        });
      });
    }
    return { discovered: result.items.length, unique: run.unique };
  } catch (error) {
    const failure = error as FetchFailure;
    if (options.willRetry?.(failure)) throw error;
    await env.DB.prepare(
      `INSERT INTO fetch_runs
       (id, source_id, status, error_message, started_at, finished_at, ingest_mode, backfill_page, since_at)
       VALUES (?, ?, 'error', ?, ?, ?, ?, ?, ?)`
    ).bind(
      runId, source.id, errorMessage(error), startedAt, new Date().toISOString(),
      options.mode, options.page ?? null, options.since ?? null
    ).run().catch(() => undefined);
    if (options.mode !== 'backfill') await markSourceFailure(env.DB, source, failure);
    throw error;
  }
}

/** keepAnchor: the #fragment is the entry's identity (a section of one changelog page), not decoration. */
function normalizeUrl(value: string, keepAnchor = false): string | undefined {
  try {
    const url = new URL(value);
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'source'].forEach((key) => url.searchParams.delete(key));
    if (!keepAnchor) url.hash = '';
    return url.toString().replace(/\/$/, '');
  } catch { return undefined; }
}
