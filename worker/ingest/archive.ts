/** Keeps the raw result of each fetch outside D1: PostgreSQL through Hyperdrive, or R2 when that is not bound. */
import postgres from 'postgres';

import type { Env } from '../platform/env';
import { sha256 } from '../platform/hash';
import type { DiscoveredItem } from './parsers';
import type { SourceRecord } from './sourceRegistry';

export async function persistArchive(env: Pick<Env, 'HYPERDRIVE' | 'ARCHIVE'>, source: SourceRecord, items: DiscoveredItem[], mode: SourceRecord['fetchMode'], fetchedAt: string): Promise<void> {
  const serialized = JSON.stringify({ sourceId: source.id, items, fetchedAt, mode });
  const contentHash = await sha256(serialized);
  if (env.HYPERDRIVE) {
    const sql = postgres(env.HYPERDRIVE.connectionString);
    try {
      await sql`
        INSERT INTO fde.source_archives (source_id, fetched_at, mode, content_hash, payload)
        VALUES (${source.id}, ${fetchedAt}, ${mode}, ${contentHash}, ${serialized}::jsonb)
        ON CONFLICT (source_id, content_hash) DO NOTHING
      `;
    } finally {
      await sql.end({ timeout: 1 }).catch(() => undefined);
    }
  } else if (env.ARCHIVE) {
    await env.ARCHIVE.put(`ingest/${source.id}/${fetchedAt.replaceAll(':', '-')}.json`, serialized);
  }
}
