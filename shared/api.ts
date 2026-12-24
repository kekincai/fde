/**
 * The JSON the Worker's reader-facing endpoints exchange with the reader app. The Worker types what
 * it sends with these and the app types what it reads with them, so a renamed field fails to compile
 * on the other side. docs/api.md describes the same endpoints for people.
 */
import type { AnalyticsSection, DeviceType, PublicEventName } from './analytics';
import type { Channel, Priority, SortOrder } from './taxonomy';

/** Query string of `GET /api/articles` and `GET /api/bookmarks`. Absent means no filter. */
export type ArticleListParams = {
  q?: string;
  region?: string;
  pillar?: string;
  priority?: string;
  /** A topic layer (「テーマ」). */
  layer?: string;
  chapter?: string;
  channel?: Channel;
  sort?: SortOrder;
  page?: number;
  pageSize?: number;
};

export type Pagination = { page: number; pageSize: number; total: number; totalPages: number };

/**
 * An article row with its source, as the list, article and bookmark endpoints send it: exactly
 * these fields and no others. To send another column, add it here and to the Worker's ARTICLE_FIELDS.
 */
export type ArticleRow = {
  id?: string;
  title?: string;
  canonical_url?: string;
  source_name?: string;
  source_kind?: string;
  region?: string;
  country_relevance?: string;
  core_pillar?: string;
  pillar?: string;
  japan_lens?: string;
  /** JSON array of strings. */
  topic_layers?: string;
  /** JSON array of strings. */
  affected_stack?: string;
  /** JSON array of strings. */
  relevance_tags?: string;
  priority_level?: Priority;
  recommended_action?: string;
  evidence?: string;
  content_type?: string;
  published_at?: string;
  first_seen_at?: string;
  discovered_at?: string;
  summary?: string;
  summary_ja?: string;
  fde_score?: number;
  why_it_matters?: string;
  chapter_id?: string;
  semantic_decision?: string;
  semantic_confidence?: number;
};

export type ArticleListResponse = { articles: ArticleRow[]; pagination: Pagination };
export type ArticleResponse = { article: ArticleRow | null };

/** `GET /api/overview`. */
export type Overview = {
  counts?: { total?: number; japan?: number; p0?: number; p1?: number; p2?: number } | null;
  sources?: Array<{ id: string; name?: string }>;
  /** The last successful collection run, whether or not it found anything new. */
  last_ingested_at?: string | null;
};

/** One chapter of the map with how well it is covered (`GET /api/coverage`). */
export type CoverageChapter = {
  id: string;
  pillar: string;
  titleJa: string;
  questionJa: string;
  publishedCount: number;
  sourceCount: number;
  japanCount?: number;
  status: 'healthy' | 'thin' | 'empty';
};
export type CoverageResponse = { chapters: CoverageChapter[] };

export type User = { id: string; displayName: string; isAdmin: boolean };
/** `GET /api/auth/me`, and the answer to a verified passkey. */
export type Account = { user: User | null; bookmarkIds: string[] };

/** One of the reader's signed-in devices (`GET /api/auth/sessions`). */
export type Session = { id: string; last_seen_at: string; user_agent: string; is_current: number };
export type SessionsResponse = { sessions: Session[] };

/** Body of `POST /api/analytics/events`. */
export type AnalyticsEventPayload = {
  eventName?: PublicEventName;
  section?: AnalyticsSection;
  deviceType?: DeviceType;
  visitorId?: string;
  sessionId?: string;
  articleId?: string;
  /** 'direct', 'self' or a host name; sent with page views only. */
  referrerHost?: string;
};

type Audience = { views: number; visitors: number };

/** `GET /api/admin/analytics`. */
export type AdminReport = {
  days: number;
  metrics?: {
    page_views?: number; article_opens?: number; source_clicks?: number; visitors?: number;
    previous_page_views?: number; previous_visitors?: number; last_event_at?: string;
  } | null;
  users?: { total_users?: number; new_users?: number } | null;
  trend?: Array<{ day: string; page_views: number; article_opens: number; source_clicks: number; visitors: number }>;
  popularArticles?: Array<{ id: string; title: string; source_name: string; opens: number; source_clicks: number; saves: number; readers: number }>;
  sections?: Array<Audience & { section: string }>;
  devices?: Array<Audience & { device_type: string }>;
  referrers?: Array<Audience & { referrer: string }>;
  timeBands?: Array<Audience & { time_band: string }>;
  ingest?: { successful_runs?: number; failed_runs?: number; new_articles?: number; successRate?: number };
  inventory?: { published_articles?: number; suppressed_articles?: number; active_sources?: number; latest_article_at?: string } | null;
  sourceHealth?: Array<{ id: string; name: string; last_success_at?: string; consecutive_failures: number }>;
};
