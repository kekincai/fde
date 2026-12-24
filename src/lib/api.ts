/**
 * Every request the reader app makes to the Worker. Components call these functions; none of them
 * writes a URL, a fetch option or a response shape (test/architecture keeps it that way).
 */
import type {
  Account, AdminReport, AnalyticsEventPayload, ArticleListParams, ArticleListResponse, ArticleResponse, ArticleRow,
  CoverageChapter, CoverageResponse, Overview, Pagination, Session, SessionsResponse
} from '../../shared/api';
import type { Region } from '../../shared/taxonomy';
import type { Article } from '../data/articles';

/** The Worker answered, but not with a 2xx. `serverMessage` is its `error` text, when it sent one. */
export class ApiError extends Error {
  constructor(readonly status: number, readonly serverMessage = '') {
    super(serverMessage || `HTTP ${status}`);
    this.name = 'ApiError';
  }
}

/**
 * Public reads always ask the server. Cloudflare's Browser Cache TTL raises the `max-age` of
 * edge-cached responses to four hours, so the default fetch would keep showing returning readers
 * an old paper. The edge cache still answers most of these requests.
 */
const FRESH: RequestInit = { cache: 'no-cache' };

async function json<T>(response: Response): Promise<T> {
  if (response.ok) return response.json() as Promise<T>;
  const body = await response.json().catch(() => null) as { error?: unknown } | null;
  throw new ApiError(response.status, typeof body?.error === 'string' ? body.error : '');
}

const post = (body: unknown): RequestInit => ({
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
});

// ── Articles ──────────────────────────────────────────────────────────────────────────────────

export type ArticlePage = { articles: Article[]; pagination: Pagination };

/** The path of an article list, also the key under which a page of it can be cached. */
export function articleListPath(params: ArticleListParams, saved = false): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') query.set(name, String(value));
  }
  return `${saved ? '/api/bookmarks' : '/api/articles'}?${query}`;
}

/** One page of the paper, or with `saved` of the signed-in reader's bookmarks (401 when signed out). */
export async function listArticles(params: ArticleListParams, options: { saved?: boolean; signal?: AbortSignal } = {}): Promise<ArticlePage> {
  const response = await fetch(articleListPath(params, options.saved), { ...FRESH, signal: options.signal });
  const data = await json<Partial<ArticleListResponse>>(response);
  const articles = (data.articles ?? []).map(fromApi).filter((article): article is Article => Boolean(article));
  return {
    articles,
    pagination: data.pagination ?? { page: 1, pageSize: params.pageSize ?? articles.length, total: articles.length, totalPages: 1 }
  };
}

/** One article by id; null when the paper does not (or no longer) carry it. */
export async function getArticle(id: string, signal?: AbortSignal): Promise<Article | null> {
  const response = await fetch(`/api/articles/${encodeURIComponent(id)}`, { ...FRESH, signal });
  if (response.status === 404) return null;
  const data = await json<ArticleResponse>(response);
  return data.article ? fromApi(data.article) : null;
}

/** Whether the article database answers again. Reads at most one row, and its 404 is never cached. */
export async function databaseIsBack(): Promise<boolean> {
  const response = await fetch('/api/articles/status-check', { cache: 'no-store' });
  return response.status < 500;
}

/** The two aggregates readers are invited to fetch themselves; the paper links to them. */
export const OPEN_DATA = { overview: '/api/overview', coverage: '/api/coverage' } as const;

export async function getOverview(): Promise<Overview> {
  return json<Overview>(await fetch(OPEN_DATA.overview, FRESH));
}

export async function getCoverage(): Promise<CoverageChapter[]> {
  return (await json<Partial<CoverageResponse>>(await fetch(OPEN_DATA.coverage, FRESH))).chapters ?? [];
}

// ── Account ───────────────────────────────────────────────────────────────────────────────────

export async function getAccount(): Promise<Account> {
  const data = await json<Partial<Account>>(await fetch('/api/auth/me'));
  return { user: data.user ?? null, bookmarkIds: data.bookmarkIds ?? [] };
}

/** Saves or removes a bookmark; false when the Worker refused. */
export async function setBookmark(articleId: string, saved: boolean): Promise<boolean> {
  const response = await fetch(`/api/bookmarks/${encodeURIComponent(articleId)}`, { method: saved ? 'PUT' : 'DELETE' });
  return response.ok;
}

export type PasskeyMode = 'register' | 'login';

/** Step one of a passkey ceremony: the options to hand to the browser, and the flow they belong to. */
export async function passkeyOptions<Options>(mode: PasskeyMode, displayName: string): Promise<{ flowId: string; options: Options }> {
  const response = await fetch(`/api/auth/passkey/${mode}/options`, post({ displayName }));
  const setup = await json<{ flowId?: string; options?: Options }>(response);
  if (!setup.flowId || !setup.options) throw new ApiError(response.status);
  return { flowId: setup.flowId, options: setup.options };
}

/** Step two: the browser's credential, verified; the reader is signed in when this resolves. */
export async function passkeyVerify(mode: PasskeyMode, flowId: string, credential: unknown): Promise<Account & { user: NonNullable<Account['user']> }> {
  const response = await fetch(`/api/auth/passkey/${mode}/verify`, post({ flowId, response: credential }));
  const account = await json<Partial<Account>>(response);
  if (!account.user) throw new ApiError(response.status);
  return { user: account.user, bookmarkIds: account.bookmarkIds ?? [] };
}

export async function listSessions(): Promise<Session[]> {
  return (await json<Partial<SessionsResponse>>(await fetch('/api/auth/sessions'))).sessions ?? [];
}

/** Ends one session. A session that is already gone counts as ended. */
export async function revokeSession(id: string): Promise<void> {
  const response = await fetch(`/api/auth/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!response.ok && response.status !== 404) throw new ApiError(response.status);
}

export async function logout(): Promise<void> {
  await fetch('/api/auth/logout', { method: 'POST' });
}

// ── Analytics ─────────────────────────────────────────────────────────────────────────────────

/** Fire and forget: analytics must never interrupt reading. */
export function reportEvent(event: AnalyticsEventPayload): void {
  fetch('/api/analytics/events', { ...post(event), keepalive: true }).catch(() => undefined);
}

export async function getAdminReport(days: number): Promise<AdminReport> {
  return json<AdminReport>(await fetch(`/api/admin/analytics?days=${days}`));
}

// ── Rows to articles ──────────────────────────────────────────────────────────────────────────

function parseList(value?: string, fallback = ''): string[] {
  if (value) {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.filter((item): item is string => typeof item === 'string' && Boolean(item));
    } catch {
      // Older rows can contain a single plain-text value.
    }
  }
  return fallback ? [fallback] : [];
}

// Some feeds hand over Markdown; the paper prints plain text.
function plain(value: string): string {
  return value.replace(/^\s{0,3}#{1,6}\s+/gm, '').replace(/\*\*|__|`/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\s*#{2,}\s*/g, ' ').trim();
}

/** A row as the app reads it; null for a row without an id, a title or a URL. */
export function fromApi(raw: ArticleRow): Article | null {
  if (!raw.id || !raw.title || !raw.canonical_url) return null;
  const region: Region = raw.region === 'Japan' || raw.country_relevance === 'JP' ? 'Japan' : 'Global';
  const publishedAt = raw.published_at || '';
  return {
    id: raw.id,
    title: raw.title,
    source: raw.source_name || '公式情報源',
    sourceKind: raw.source_kind || 'official',
    region,
    corePillar: raw.core_pillar || raw.pillar || 'Customer',
    japanLens: raw.japan_lens || '',
    topicLayers: parseList(raw.topic_layers, raw.core_pillar || raw.pillar || 'FDE'),
    affectedStack: parseList(raw.affected_stack),
    priority: raw.priority_level || 'P2',
    recommendedAction: raw.recommended_action || '',
    evidence: raw.evidence || '',
    contentType: raw.content_type || 'news',
    publishedAt,
    collectedAt: raw.first_seen_at || raw.discovered_at || publishedAt,
    summary: plain(raw.summary_ja || raw.summary || '') || '公式情報源から取得した更新です。',
    relevanceTags: parseList(raw.relevance_tags),
    url: raw.canonical_url,
    score: Math.round(Number(raw.fde_score ?? 0)),
    whyItMatters: plain(raw.why_it_matters || ''),
    chapterId: raw.chapter_id || '',
    semanticDecision: raw.semantic_decision || '',
    semanticConfidence: Number(raw.semantic_confidence ?? 0)
  };
}
