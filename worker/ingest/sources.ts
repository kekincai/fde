/// <reference types="@cloudflare/workers-types" />

/**
 * The sources table. The registry is the only source of a source's configuration; this table holds
 * each source's runtime state (cache validators, last success, failures, backoff) and a copy of the
 * configuration for SQL: the due-check below and the health and admin reports. Only this module
 * writes it.
 */
import { runInBatches } from '../platform/d1';
import { isDeferredYoutubeFeedFailure, sourceBackoffSeconds } from './fetchPolicy';
import type { CacheValidators, FetchFailure, FetchMeta } from './fetchSource';
import { sourceRegistry, type SourceRecord } from './sourceRegistry';

/**
 * The dispatch cron fires every six hours on the minute and a source finishes some seconds later,
 * so a source polled every 360 minutes was never due at the next tick and ran every 12 hours.
 */
const POLL_SLACK_MINUTES = 10;

/** What D1 remembers about a source between runs. */
export type SourceState = CacheValidators & {
  /** Collection runs that failed in a row. */
  consecutiveFailures: number;
};

/** A source about to be collected: its registry record with its stored state. */
export type TrackedSource = SourceRecord & { state: SourceState };

const registryById = new Map(sourceRegistry.map((source) => [source.id, source]));

/**
 * The enabled sources to collect, highest priority first: those that are due and not backing off,
 * or with `force` every one of `sourceIds` regardless.
 */
export async function readSources(db: D1Database, sourceIds?: string[], force = false): Promise<TrackedSource[]> {
  const now = new Date().toISOString();
  try {
    const eligibilityClause = force ? '' : `AND (backoff_until IS NULL OR backoff_until <= ?)
      AND (last_success_at IS NULL OR datetime(last_success_at, '+' || poll_interval_minutes || ' minutes', '-${POLL_SLACK_MINUTES} minutes') <= datetime(?))`;
    const ids = sourceIds?.length ? sourceIds.slice(0, 90) : [];
    const idClause = ids.length ? `AND id IN (${ids.map(() => '?').join(', ')})` : '';
    const result = await db.prepare(
      `SELECT id, etag, last_modified, consecutive_failures
       FROM sources
       WHERE allowed_fetch = 1 ${eligibilityClause} ${idClause}
       ORDER BY priority DESC`
    ).bind(...(force ? [] : [now, now]), ...ids).all<{ id: string; etag: string | null; last_modified: string | null; consecutive_failures: number }>();
    return result.results.flatMap((row) => {
      const source = registryById.get(row.id);
      // A row whose source has left the registry, or was disabled since the last sync, is not collected.
      if (!source?.enabled) return [];
      return [{
        ...source,
        state: { etag: row.etag ?? undefined, lastModified: row.last_modified ?? undefined, consecutiveFailures: row.consecutive_failures }
      }];
    });
  } catch {
    return sourceRegistry
      .filter((source) => source.enabled && (!sourceIds?.length || sourceIds.includes(source.id)))
      .map((source) => ({ ...source, state: { consecutiveFailures: 0 } }));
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
    source.pollIntervalMinutes, source.enabled ? 1 : 0,
    new Date().toISOString().slice(0, 10), new Date().toISOString().slice(0, 10),
    source.stream, source.semanticPolicy, source.dailyItemCap, JSON.stringify(source.chapters)
  ));
  await runInBatches(db, statements, 20);
  // A source deleted from the registry file (rather than set to enabled: false) must stop too.
  const known = sourceRegistry.map((source) => source.id);
  await db.prepare(
    `UPDATE sources SET allowed_fetch = 0, updated_at = CURRENT_TIMESTAMP
     WHERE allowed_fetch = 1 AND id NOT IN (SELECT value FROM json_each(?))`
  ).bind(JSON.stringify(known)).run();
}

export async function markSourceSuccess(db: D1Database, source: TrackedSource, meta: FetchMeta): Promise<void> {
  await db.prepare(
    `UPDATE sources SET etag = ?, last_modified = ?, last_success_at = ?, consecutive_failures = 0,
     last_error_at = NULL, backoff_until = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
  ).bind(
    meta.primary ? meta.etag ?? source.state.etag ?? null : source.state.etag ?? null,
    meta.primary ? meta.lastModified ?? source.state.lastModified ?? null : source.state.lastModified ?? null,
    new Date().toISOString(), source.id
  ).run();
}

export async function markSourceFailure(db: D1Database, source: TrackedSource, failure: FetchFailure): Promise<void> {
  const attempts = source.state.consecutiveFailures + 1;
  const cooldownHours = failure.status === 429 ? source.rateLimitCooldownHours ?? 0
    : isDeferredYoutubeFeedFailure(source, failure) ? 6 : 0;
  const minimumSeconds = Math.max(60, cooldownHours * 3_600);
  const delaySeconds = sourceBackoffSeconds(failure, attempts, minimumSeconds);
  await db.prepare(
    `UPDATE sources SET last_error_at = ?, consecutive_failures = ?, backoff_until = ?,
     updated_at = CURRENT_TIMESTAMP WHERE id = ?`
  ).bind(new Date().toISOString(), attempts, new Date(Date.now() + delaySeconds * 1000).toISOString(), source.id).run().catch(() => undefined);
}

/** Forgets the stored cache validators so the next run fetches unconditionally. */
export async function resetValidators(db: D1Database, sourceIds: string[]): Promise<void> {
  await runInBatches(db, sourceIds.map((sourceId) =>
    db.prepare('UPDATE sources SET etag = NULL, last_modified = NULL WHERE id = ?').bind(sourceId)
  ), 20);
}
