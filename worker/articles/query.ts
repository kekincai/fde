/// <reference types="@cloudflare/workers-types" />

import type { ArticleListParams, ArticleListResponse, ArticleRow } from '../../shared/api';
import type { SortOrder } from '../../shared/taxonomy';
import { channelCondition } from './channels';
import { buildFtsQuery } from './search';
import { articleOrderBy, normalizeArticleSort } from './sort';
import { visibleArticles } from './visibility';

/** The reader's filters, as the list endpoints accept them in the query string. */
export type ArticleFilter = {
  query: string;
  region: string;
  pillar: string;
  priority: string;
  topicLayer: string;
  chapter: string;
  channel: string;
  sort: SortOrder;
  page: number;
  pageSize: number;
};

/** Values meaning "no filter" in the query string. */
const ANY_REGION = 'ALL';
const ANY_PILLAR = 'すべて';
const ANY_PRIORITY = 'ALL';
const MAX_PAGE_SIZE = 25;

/**
 * Where each field of the contract's article row comes from. The type makes this list and
 * `ArticleRow` change together; columns the reader app does not read stay in the database.
 */
const ARTICLE_FIELDS: Record<keyof ArticleRow, string> = {
  id: 'a.id', title: 'a.title', canonical_url: 'a.canonical_url', source_name: 's.name',
  source_kind: 's.source_kind', region: 'a.region', country_relevance: 'a.country_relevance', core_pillar: 'a.core_pillar',
  pillar: 'a.pillar', japan_lens: 'a.japan_lens', topic_layers: 'a.topic_layers', affected_stack: 'a.affected_stack',
  relevance_tags: 'a.relevance_tags', priority_level: 'a.priority_level', recommended_action: 'a.recommended_action', evidence: 'a.evidence',
  content_type: 'a.content_type', published_at: 'a.published_at', first_seen_at: 'a.first_seen_at', discovered_at: 'a.discovered_at',
  summary: 'a.summary', summary_ja: 'a.summary_ja', fde_score: 'a.fde_score', why_it_matters: 'a.why_it_matters',
  chapter_id: 'a.chapter_id', semantic_decision: 'a.semantic_decision', semantic_confidence: 'a.semantic_confidence'
};
const ARTICLE_COLUMNS = Object.entries(ARTICLE_FIELDS).map(([field, column]) => `${column} AS ${field}`).join(', ');

export function parseArticleFilter(param: (name: keyof ArticleListParams) => string | undefined): ArticleFilter {
  return {
    query: param('q')?.trim() ?? '',
    region: param('region') ?? ANY_REGION,
    pillar: param('pillar') ?? ANY_PILLAR,
    priority: param('priority') ?? ANY_PRIORITY,
    topicLayer: param('layer')?.trim() ?? '',
    chapter: param('chapter')?.trim() ?? '',
    channel: param('channel') ?? 'action',
    sort: normalizeArticleSort(param('sort')),
    page: Math.max(Number(param('page') ?? 1) || 1, 1),
    pageSize: Math.min(Math.max(Number(param('pageSize') ?? 10) || 10, 1), MAX_PAGE_SIZE)
  };
}

/**
 * One page of visible articles. With `savedBy`, only that reader's bookmarks (every channel);
 * otherwise the public paper, where a chapter is read across channels and anything else within one.
 */
export async function listArticles(db: D1Database, filter: ArticleFilter, savedBy?: string): Promise<ArticleListResponse> {
  const clauses: string[] = [];
  const values: Array<string | number> = [];
  if (savedBy) {
    // Saved articles that were later suppressed or archived drop out, like everywhere else.
    clauses.push('b.user_id = ?', visibleArticles('a'));
    values.push(savedBy);
  } else {
    // With a chapter given, the chapter index reads only that chapter's rows.
    clauses.push(visibleArticles('a', { skipIndex: Boolean(filter.chapter) }));
  }
  if (filter.region !== ANY_REGION) { clauses.push('a.region = ?'); values.push(filter.region); }
  if (filter.pillar !== ANY_PILLAR) { clauses.push('a.core_pillar = ?'); values.push(filter.pillar); }
  if (filter.priority !== ANY_PRIORITY) { clauses.push('a.priority_level = ?'); values.push(filter.priority); }
  if (filter.topicLayer) {
    clauses.push('EXISTS (SELECT 1 FROM json_each(a.topic_layers) WHERE value = ?)');
    values.push(filter.topicLayer);
  }
  if (filter.chapter) { clauses.push('a.chapter_id = ?'); values.push(filter.chapter); }
  const channel = !savedBy && !filter.chapter ? channelCondition(filter.channel, 'a.content_type') : undefined;
  if (channel) clauses.push(channel);

  const searchQuery = filter.query ? buildFtsQuery(filter.query) : '';
  const withSource = 'JOIN sources s ON s.id = a.source_id';
  const from = savedBy
    ? `user_bookmarks b ${searchQuery ? 'JOIN articles_fts f ON f.article_id = b.article_id ' : ''}JOIN articles a ON a.id = b.article_id ${withSource}`
    : searchQuery
      ? `articles_fts f JOIN articles a ON a.id = f.article_id ${withSource}`
      : `articles a ${withSource}`;
  if (searchQuery) {
    clauses.unshift('articles_fts MATCH ?');
    values.unshift(searchQuery);
  }
  const where = clauses.join(' AND ');
  const [count, rows] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS total FROM ${from} WHERE ${where}`).bind(...values).first<{ total: number }>(),
    db.prepare(
      `SELECT ${ARTICLE_COLUMNS}
       FROM ${from}
       WHERE ${where}
       ORDER BY ${articleOrderBy(filter.sort)} LIMIT ? OFFSET ?`
    ).bind(...values, filter.pageSize, (filter.page - 1) * filter.pageSize).all<ArticleRow>()
  ]);
  const total = Number(count?.total ?? 0);
  return {
    articles: rows.results,
    pagination: { page: filter.page, pageSize: filter.pageSize, total, totalPages: Math.max(1, Math.ceil(total / filter.pageSize)) }
  };
}

/** One visible article with its source, or null. */
export async function readArticle(db: D1Database, id: string): Promise<ArticleRow | null> {
  return db.prepare(
    `SELECT ${ARTICLE_COLUMNS}
     FROM articles a JOIN sources s ON s.id = a.source_id
     WHERE a.id = ? AND ${visibleArticles('a')}`
  ).bind(id).first<ArticleRow>();
}

export async function isVisibleArticle(db: D1Database, id: string): Promise<boolean> {
  return Boolean(await db.prepare(`SELECT id FROM articles WHERE id = ? AND ${visibleArticles()}`).bind(id).first());
}
