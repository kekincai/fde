/**
 * Reads public API data, always asking the server. Cloudflare's Browser Cache TTL raises the
 * `max-age` of edge-cached responses to four hours, so the default fetch would keep showing
 * returning readers an old paper. The edge cache still answers most of these requests.
 */
export function fetchPublic(url: string, signal?: AbortSignal): Promise<Response> {
  return fetch(url, { signal, cache: 'no-cache' });
}
