import type { IngestMessage } from '../platform/env';
import { errorMessage } from '../platform/errors';
import { newRouter, requireOperator, requireOperatorOrAdmin } from '../platform/http';
import { dispatchBackfill, dispatchManually, type BackfillRequest } from './dispatch';

const operator = requireOperator((env) => env.INGEST_TOKEN);

export const ingestRoutes = newRouter();

// Error messages, backoff and failure counts are operational detail: admins (session) or the
// operator holding INGEST_TOKEN (smoke tests via curl) only.
ingestRoutes.get('/api/ingest/status', requireOperatorOrAdmin((env) => env.INGEST_TOKEN), async (c) => {
  c.header('Cache-Control', 'private, no-store');
  try {
    const [sources, runs, candidates, quality] = await Promise.all([
      c.env.DB.prepare(
        `SELECT id, name, source_kind, content_type, default_pillar, fetch_mode,
                last_success_at, last_error_at, consecutive_failures, backoff_until
         FROM sources WHERE allowed_fetch = 1 ORDER BY priority DESC`
      ).all(),
      c.env.DB.prepare(
        `SELECT source_id, status, discovered_count, unique_count, error_message, started_at, finished_at,
                ingest_mode, backfill_page, since_at
         FROM fetch_runs ORDER BY started_at DESC LIMIT 20`
      ).all(),
      c.env.DB.prepare(
        `SELECT status, COUNT(*) AS count FROM ingest_candidates GROUP BY status ORDER BY count DESC`
      ).all(),
      c.env.DB.prepare(
        `SELECT q.source_id, s.name,
                SUM(q.discovered_count) AS discovered_count,
                SUM(q.hard_rejected_count) AS hard_rejected_count,
                SUM(q.semantic_reviewed_count) AS semantic_reviewed_count,
                SUM(q.semantic_rejected_count) AS semantic_rejected_count,
                SUM(q.published_count) AS published_count,
                SUM(q.duplicate_count) AS duplicate_count,
                SUM(q.ai_error_count) AS ai_error_count
         FROM source_quality_daily q JOIN sources s ON s.id = q.source_id
         WHERE q.day >= date('now', '-7 days')
         GROUP BY q.source_id, s.name ORDER BY published_count DESC, discovered_count DESC`
      ).all()
    ]);
    return c.json({ sources: sources.results, runs: runs.results, candidates: candidates.results, quality: quality.results });
  } catch (error) {
    return c.json({ sources: [], runs: [], candidates: [], quality: [], error: errorMessage(error) }, 503);
  }
});

ingestRoutes.post('/api/ingest/dispatch', operator, async (c) => {
  const payload = (await c.req.json().catch(() => ({}))) as IngestMessage;
  return c.json(await dispatchManually(c.env, payload.sourceIds));
});

ingestRoutes.post('/api/ingest/backfill', operator, async (c) => {
  const payload = (await c.req.json().catch(() => ({}))) as BackfillRequest;
  const queued = await dispatchBackfill(c.env, payload);
  if (!queued) return c.json({ error: 'since must be an ISO date on or after 2026-06-01' }, 400);
  return c.json(queued);
});
