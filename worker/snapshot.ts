/** The slice of KV this needs, so tests can pass a plain object. */
type SnapshotStore = {
  get(key: string, type: 'json'): Promise<unknown>;
  put(key: string, value: string, options: { expirationTtl: number }): Promise<void>;
};

type Snapshot<T> = { at: number; data: T };

const KEEP_SECONDS = 7 * 86_400;

/**
 * One copy of an expensive aggregate, shared by every Cloudflare location. The edge cache is per
 * location and short, so a crawler could make each miss rescan all published articles and use up
 * D1's daily row-read allowance. An old copy is kept for a week and served when D1 fails.
 */
export async function readSnapshot<T>(
  store: SnapshotStore,
  key: string,
  maxAgeMs: number,
  compute: () => Promise<T>,
  now = Date.now()
): Promise<T> {
  const saved = await store.get(key, 'json').catch(() => null) as Snapshot<T> | null;
  if (saved && now - saved.at < maxAgeMs) return saved.data;
  try {
    const data = await compute();
    await store.put(key, JSON.stringify({ at: now, data }), { expirationTtl: KEEP_SECONDS }).catch(() => undefined);
    return data;
  } catch (error) {
    if (!saved) throw error;
    console.warn({ event: 'snapshot_served_stale', key, savedAt: new Date(saved.at).toISOString(), error: String(error) });
    return saved.data;
  }
}
