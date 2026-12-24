/**
 * Fetches one source over its configured surfaces (API, feed, page) and returns enriched items.
 */
import { BodyTooLargeError, readLimitedText } from '../platform/securityControls';
import { enrichItem } from './enrich';
import { FETCH_USER_AGENT, isYoutubeFeedSource, shouldRetryYoutubeFeedFailure, youtubeFeedRetryUrl } from './fetchPolicy';
import { parseApiResponse, parseHtmlResponse, parseRssResponse, parseYoutubeHtmlResponse, type DiscoveredItem } from './parsers';
import type { SourceRecord } from './sourceRegistry';

/** Which slice of a source to fetch: the live feed, or one page of history since a date. */
export type FetchRequest = {
  mode: 'scheduled' | 'manual' | 'backfill';
  since?: string;
  page?: number;
};

const MAX_BODY_BYTES = 6_000_000;

export type FetchMeta = {
  mode: SourceRecord['fetchMode'];
  /** Fetched from the source's first surface (the one the stored validators belong to). */
  primary: boolean;
  etag?: string | null;
  lastModified?: string | null;
  notModified?: boolean;
};

export type FetchFailure = Error & { status?: number; retryAfterSeconds?: number };

/** What the primary surface answered last time, sent back so an unchanged feed costs one 304. */
export type CacheValidators = { etag?: string; lastModified?: string };

export async function fetchSourceItems(source: SourceRecord, request: FetchRequest, validators: CacheValidators = {}): Promise<{ items: DiscoveredItem[]; meta: FetchMeta }> {
  const rssUrl = request.mode === 'backfill' && source.backfillUrl ? source.backfillUrl : source.feedUrl;
  const youtubeVideosUrl = isYoutubeFeedSource(source) ? `${source.homepage.replace(/\/$/, '')}/videos` : undefined;
  const candidates = [
    { mode: 'api' as const, url: source.apiUrl },
    { mode: 'rss' as const, url: rssUrl },
    { mode: 'html' as const, url: source.fetchMode === 'html' ? source.homepage : youtubeVideosUrl }
  ].filter((candidate): candidate is { mode: SourceRecord['fetchMode']; url: string } => Boolean(candidate.url));
  let lastError: FetchFailure | undefined;
  for (const [index, candidate] of candidates.entries()) {
    // The stored ETag / Last-Modified belong to the primary surface; sending an RSS ETag to a
    // fallback HTML page would be meaningless, and storing the fallback's would break the next RSS request.
    const primary = index === 0;
    try {
      const requestUrl = request.mode === 'backfill'
        ? buildBackfillUrl(source, candidate.url, request)
        : candidate.url;
      const result = await fetchWithPolicy(source, requestUrl, request.mode === 'backfill' || !primary ? {} : validators);
      if (result.notModified) return { items: [], meta: { ...result, mode: candidate.mode, primary } };
      const discovered = candidate.mode === 'api'
        ? parseApiResponse(source, result.body)
        : candidate.mode === 'rss'
          ? parseRssResponse(source, result.body, request.mode === 'backfill' ? 1_500 : undefined)
          : isYoutubeFeedSource(source)
            ? parseYoutubeHtmlResponse(source, result.body)
            : await parseHtmlResponse(source, result.body);
      let window = discovered;
      if (request.mode === 'backfill') {
        const sinceTime = Date.parse(request.since ?? '');
        window = window.filter((item) => Date.parse(item.publishedAt) >= sinceTime);
        if (source.backfillMode === 'feed-window') {
          const pageSize = 75;
          const offset = Math.max(0, ((request.page ?? 1) - 1) * pageSize);
          window = window.slice(offset, offset + pageSize);
        }
      }
      const items = window.map((item) => enrichItem(source, {
        ...item,
        timeConfidence: item.timeConfidence ?? (candidate.mode === 'api' || candidate.mode === 'rss' ? 0.9 : undefined)
      }));
      return { items, meta: { ...result, mode: candidate.mode, primary } };
    } catch (error) {
      lastError = error as FetchFailure;
    }
  }
  throw lastError ?? new Error(`${source.name}: no fetch surface configured`);
}

async function fetchWithPolicy(source: SourceRecord, url: string, validators: CacheValidators): Promise<{ body: string; etag: string | null; lastModified: string | null; notModified?: boolean }> {
  const headers = new Headers({
    accept: 'application/atom+xml, application/rss+xml, application/xml, text/xml, application/json, text/html',
    'user-agent': FETCH_USER_AGENT
  });
  if (validators.etag) headers.set('if-none-match', validators.etag);
  if (validators.lastModified) headers.set('if-modified-since', validators.lastModified);
  let response = await fetch(url, { headers });
  if (shouldRetryYoutubeFeedFailure(source, { status: response.status })) {
    const retryHeaders = new Headers(headers);
    retryHeaders.set('cache-control', 'no-cache');
    response = await fetch(youtubeFeedRetryUrl(url), { headers: retryHeaders });
  }
  if (response.status === 304) return { body: '', etag: validators.etag ?? null, lastModified: validators.lastModified ?? null, notModified: true };
  if (response.status === 429) {
    const failure = new Error(`${source.name}: HTTP 429`) as FetchFailure;
    failure.status = 429;
    failure.retryAfterSeconds = parseRetryAfter(response.headers.get('retry-after'));
    throw failure;
  }
  if (response.status === 401 || response.status === 403) {
    const failure = new Error(`${source.name}: HTTP ${response.status}; manual review required`) as FetchFailure;
    failure.status = response.status;
    throw failure;
  }
  if (!response.ok) {
    const failure = new Error(`${source.name}: HTTP ${response.status}`) as FetchFailure;
    failure.status = response.status;
    throw failure;
  }
  let body: string;
  try {
    body = await readLimitedText(response, MAX_BODY_BYTES);
  } catch (error) {
    if (error instanceof BodyTooLargeError) throw new Error(`${source.name}: response exceeds ${MAX_BODY_BYTES} bytes`, { cause: error });
    throw error;
  }
  return { body, etag: response.headers.get('etag'), lastModified: response.headers.get('last-modified') };
}

function buildBackfillUrl(source: SourceRecord, rawUrl: string, request: FetchRequest): string {
  const url = new URL(rawUrl);
  const page = Math.max(1, request.page ?? 1);
  if (source.backfillMode === 'api-page' && url.hostname === 'qiita.com') {
    const sinceDay = (request.since ?? '').slice(0, 10);
    const baseQuery = url.searchParams.get('query') ?? '';
    url.searchParams.set('query', `(${baseQuery}) created:>=${sinceDay}`);
    url.searchParams.set('per_page', '100');
    url.searchParams.set('page', String(page));
  } else if (source.backfillMode === 'api-page' && url.pathname.includes('/api/query')) {
    url.searchParams.set('start', String((page - 1) * 100));
    url.searchParams.set('max_results', '100');
  } else if (source.backfillMode === 'feed-page') {
    url.searchParams.set('paged', String(page));
  }
  return url.toString();
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.min(86_400, Math.max(60, seconds));
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.min(86_400, Math.max(60, Math.ceil((timestamp - Date.now()) / 1000))) : undefined;
}
