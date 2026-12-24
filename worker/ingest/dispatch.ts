/** Decides which sources to collect and puts one queue message per source (or per backfill page). */
import type { Env } from '../platform/env';
import { PUBLIC_BASELINE } from './review';
import { readSources, resetValidators, syncSourceRegistry } from './sources';
import { sourceRegistry } from './sourceRegistry';

type DispatchEnv = Pick<Env, 'DB' | 'INGEST_QUEUE'>;

/** The scheduled run: every source that is due and not backing off. */
export async function dispatchDueSources(env: DispatchEnv): Promise<void> {
  await syncSourceRegistry(env.DB);
  const sources = await readSources(env.DB);
  if (!sources.length) return;
  await env.INGEST_QUEUE.sendBatch(sources.map((source) => ({ body: { sourceIds: [source.id], reason: 'scheduled' as const } })));
}

/** The operator's run: the given sources (default: every enabled one), fetched unconditionally. */
export async function dispatchManually(env: DispatchEnv, requested?: string[]): Promise<{ queued: number; sourceIds: string[] }> {
  await syncSourceRegistry(env.DB);
  const sourceIds = requested?.length
    ? requested
    : sourceRegistry.filter((source) => source.enabled !== false).map((source) => source.id);
  await resetValidators(env.DB, sourceIds);
  await env.INGEST_QUEUE.sendBatch(sourceIds.map((sourceId) => ({ body: { sourceIds: [sourceId], reason: 'manual' as const } })));
  return { queued: sourceIds.length, sourceIds };
}

export type BackfillRequest = { since?: string; sourceIds?: string[]; pages?: number[] };

/** History since a date, one message per page of each source that supports backfill; null for an invalid date. */
export async function dispatchBackfill(env: DispatchEnv, request: BackfillRequest): Promise<{ queued: number; since: string; sources: Array<{ id: string; pages: number[] }> } | null> {
  await syncSourceRegistry(env.DB);
  const since = normalizeBackfillSince(request.since);
  if (!since) return null;
  const requested = new Set(request.sourceIds ?? []);
  const requestedPages = request.pages?.filter((page) => Number.isInteger(page) && page > 0);
  const sources = sourceRegistry.filter((source) =>
    source.enabled !== false
    && Boolean(source.backfillPages)
    && (!requested.size || requested.has(source.id))
  );
  const sourcePages = sources.map((source) => ({
    source,
    pages: requestedPages?.length
      ? requestedPages.filter((page) => page <= (source.backfillPages ?? 1))
      : Array.from({ length: source.backfillPages ?? 1 }, (_, page) => page + 1)
  }));
  const messages = sourcePages.flatMap(({ source, pages }) => pages.map((page) => ({
    body: { sourceIds: [source.id], reason: 'backfill' as const, since, page }
  })));
  for (let index = 0; index < messages.length; index += 100) {
    await env.INGEST_QUEUE.sendBatch(messages.slice(index, index + 100));
  }
  return { queued: messages.length, since, sources: sourcePages.map(({ source, pages }) => ({ id: source.id, pages })) };
}

/** A JST day on or after the public baseline and not in the future, as a UTC timestamp. */
function normalizeBackfillSince(value?: string): string | undefined {
  const raw = value?.trim() || PUBLIC_BASELINE.slice(0, 10);
  const timestamp = Date.parse(`${raw.slice(0, 10)}T00:00:00+09:00`);
  const minimum = Date.parse(PUBLIC_BASELINE);
  if (!Number.isFinite(timestamp) || timestamp < minimum || timestamp > Date.now()) return undefined;
  return new Date(timestamp).toISOString();
}
