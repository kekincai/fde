/// <reference types="@cloudflare/workers-types" />

/**
 * The sources table: the registry's configuration mirrored into D1, plus each source's runtime
 * state (cache validators, last success, failures, backoff). Only this module writes it.
 */
import type { ContentType, SourceKind } from '../../shared/taxonomy';
import { isDeferredYoutubeFeedFailure, sourceBackoffSeconds } from './fetchPolicy';
import type { FetchFailure, FetchMeta } from './fetchSource';
import { chaptersFor, collectionStreamFor, sourceRegistry, type FdePillar, type SourceRecord } from './sourceRegistry';

/**
 * The dispatch cron fires every six hours on the minute and a source finishes some seconds later,
 * so a source polled every 360 minutes was never due at the next tick and ran every 12 hours.
 */
const POLL_SLACK_MINUTES = 10;

type DbSourceRow = {
  id: string;
  name: string;
  homepage: string;
  feed_url: string | null;
  api_url: string | null;
  fetch_mode: SourceRecord['fetchMode'];
  language: SourceRecord['language'];
  country: SourceRecord['country'];
  source_kind: SourceKind;
  content_type: ContentType;
  default_pillar: FdePillar;
  source_tier: 1 | 2 | 3;
  source_weight: number;
  min_fde_score: number;
  priority: number;
  poll_interval_minutes: number;
  etag: string | null;
  last_modified: string | null;
  consecutive_failures: number;
  backoff_until: string | null;
};

const registryById = new Map(sourceRegistry.map((source) => [source.id, source]));

export async function readSources(db: D1Database, sourceIds?: string[], force = false): Promise<SourceRecord[]> {
  const now = new Date().toISOString();
  try {
    const eligibilityClause = force ? '' : `AND (backoff_until IS NULL OR backoff_until <= ?)
      AND (last_success_at IS NULL OR datetime(last_success_at, '+' || poll_interval_minutes || ' minutes', '-${POLL_SLACK_MINUTES} minutes') <= datetime(?))`;
    const ids = sourceIds?.length ? sourceIds.slice(0, 90) : [];
    const idClause = ids.length ? `AND id IN (${ids.map(() => '?').join(', ')})` : '';
    const result = await db.prepare(
      `SELECT id, name, homepage, feed_url, api_url, fetch_mode, language, country, source_kind,
              content_type, default_pillar, source_tier, source_weight, min_fde_score,
              priority, poll_interval_minutes, etag, last_modified, consecutive_failures, backoff_until
       FROM sources
       WHERE allowed_fetch = 1 ${eligibilityClause} ${idClause}
       ORDER BY priority DESC`
    ).bind(...(force ? [] : [now, now]), ...ids).all<DbSourceRow>();
    return result.results
      .map((source) => {
        const registrySource = registryById.get(source.id);
        return {
          id: source.id,
          name: source.name,
          homepage: source.homepage,
          feedUrl: source.feed_url ?? undefined,
          apiUrl: source.api_url ?? undefined,
          fetchMode: source.fetch_mode,
          language: source.language,
          country: source.country,
          kind: source.source_kind,
          contentType: source.content_type,
          defaultPillar: source.default_pillar,
          sourceTier: source.source_tier,
          weight: source.source_weight,
          minScore: source.min_fde_score,
          parseMode: registrySource?.parseMode,
          backfillPages: registrySource?.backfillPages,
          backfillMode: registrySource?.backfillMode,
          backfillUrl: registrySource?.backfillUrl,
          stream: registrySource ? collectionStreamFor(registrySource) : 'production-pattern',
          semanticPolicy: registrySource?.semanticPolicy ?? 'required',
          dailyItemCap: registrySource?.dailyItemCap ?? 20,
          includeTerms: registrySource?.includeTerms,
          excludeTerms: registrySource?.excludeTerms,
          fixedChapter: registrySource?.fixedChapter,
          linkSelector: registrySource?.linkSelector,
          anchoredEntries: registrySource?.anchoredEntries,
          priority: source.priority,
          pollIntervalMinutes: source.poll_interval_minutes,
          etag: source.etag ?? undefined,
          lastModified: source.last_modified ?? undefined,
          consecutiveFailures: source.consecutive_failures,
          backoffUntil: source.backoff_until ?? undefined
        };
      });
  } catch {
    return sourceRegistry.filter((source) => source.enabled !== false && (!sourceIds?.length || sourceIds.includes(source.id)));
  }
}

// A cache validator belongs to the URL it came from: the sync drops it when a source's fetch surface
// moves, or the new feed could answer 304 to the old page's ETag / Last-Modified.
const SAME_SURFACE = `sources.homepage IS excluded.homepage AND sources.feed_url IS excluded.feed_url
  AND sources.api_url IS excluded.api_url AND sources.fetch_mode IS excluded.fetch_mode`;

export async function syncSourceRegistry(db: D1Database): Promise<void> {
  const statements = sourceRegistry.map((source) => db.prepare(
    `INSERT INTO sources
      (id, name, homepage, feed_url, api_url, fetch_mode, language, country, source_kind,
       content_type, default_pillar, source_tier, source_weight, min_fde_score, priority,
       poll_interval_minutes, allowed_fetch, parser_version, robots_checked_at, tos_reviewed_at,
       collection_stream, semantic_policy, daily_item_cap, chapter_targets)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '5', ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       etag = CASE WHEN ${SAME_SURFACE} THEN sources.etag ELSE NULL END,
       last_modified = CASE WHEN ${SAME_SURFACE} THEN sources.last_modified ELSE NULL END,
       name = excluded.name, homepage = excluded.homepage, feed_url = excluded.feed_url,
       api_url = excluded.api_url, fetch_mode = excluded.fetch_mode, language = excluded.language,
       country = excluded.country, source_kind = excluded.source_kind,
       content_type = excluded.content_type, default_pillar = excluded.default_pillar,
       source_tier = excluded.source_tier, source_weight = excluded.source_weight,
       min_fde_score = excluded.min_fde_score, priority = excluded.priority,
       poll_interval_minutes = excluded.poll_interval_minutes, allowed_fetch = excluded.allowed_fetch,
       collection_stream = excluded.collection_stream, semantic_policy = excluded.semantic_policy,
       daily_item_cap = excluded.daily_item_cap, chapter_targets = excluded.chapter_targets,
       parser_version = '5', updated_at = CURRENT_TIMESTAMP`
  ).bind(
    source.id, source.name, source.homepage, source.feedUrl ?? null, source.apiUrl ?? null,
    source.fetchMode, source.language, source.country, source.kind, source.contentType,
    source.defaultPillar, source.sourceTier, source.weight, source.minScore, source.priority,
    source.pollIntervalMinutes, source.enabled === false ? 0 : 1,
    new Date().toISOString().slice(0, 10), new Date().toISOString().slice(0, 10),
    collectionStreamFor(source), source.semanticPolicy ?? 'required', source.dailyItemCap ?? 20,
    JSON.stringify(chaptersFor(source))
  ));
  for (let index = 0; index < statements.length; index += 20) {
    await db.batch(statements.slice(index, index + 20));
  }
  // A source deleted from the registry file (rather than set to enabled: false) must stop too.
  const known = sourceRegistry.map((source) => source.id);
  await db.prepare(
    `UPDATE sources SET allowed_fetch = 0, updated_at = CURRENT_TIMESTAMP
     WHERE allowed_fetch = 1 AND id NOT IN (SELECT value FROM json_each(?))`
  ).bind(JSON.stringify(known)).run();
}

export async function markSourceSuccess(db: D1Database, source: SourceRecord, meta: FetchMeta): Promise<void> {
  await db.prepare(
    `UPDATE sources SET etag = ?, last_modified = ?, last_success_at = ?, consecutive_failures = 0,
     last_error_at = NULL, backoff_until = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
  ).bind(
    meta.primary ? meta.etag ?? source.etag ?? null : source.etag ?? null,
    meta.primary ? meta.lastModified ?? source.lastModified ?? null : source.lastModified ?? null,
    new Date().toISOString(), source.id
  ).run();
}

export async function markSourceFailure(db: D1Database, source: SourceRecord, failure: FetchFailure): Promise<void> {
  const attempts = (source.consecutiveFailures ?? 0) + 1;
  const minimumSeconds = (source.id === 'arxiv-fde-research' && failure.status === 429)
    || isDeferredYoutubeFeedFailure(source, failure) ? 6 * 3_600 : 60;
  const delaySeconds = sourceBackoffSeconds(failure, attempts, minimumSeconds);
  await db.prepare(
    `UPDATE sources SET last_error_at = ?, consecutive_failures = ?, backoff_until = ?,
     updated_at = CURRENT_TIMESTAMP WHERE id = ?`
  ).bind(new Date().toISOString(), attempts, new Date(Date.now() + delaySeconds * 1000).toISOString(), source.id).run().catch(() => undefined);
}

/** Forgets the stored cache validators so the next run fetches unconditionally. */
export async function resetValidators(db: D1Database, sourceIds: string[]): Promise<void> {
  for (let index = 0; index < sourceIds.length; index += 20) {
    await db.batch(sourceIds.slice(index, index + 20).map((sourceId) =>
      db.prepare('UPDATE sources SET etag = NULL, last_modified = NULL WHERE id = ?').bind(sourceId)
    ));
  }
}
