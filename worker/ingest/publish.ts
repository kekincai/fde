/// <reference types="@cloudflare/workers-types" />

/**
 * Writes one article that passed the gate and the review. Only this module (and migrations)
 * writes the articles table and its FTS index.
 */
import { inferChapter } from '../articles/chapters';
import { tokenizeJapanese } from '../articles/search';
import { sha256 } from '../platform/hash';
import { candidateStatement, type PreparedItem } from './candidates';
import { inferIntelligence, inferRelevanceTags } from './enrich';
import { SEMANTIC_MODEL, type GateDecision, type SemanticDecision } from './review';
import { collectionStreamFor, type SourceRecord } from './sourceRegistry';

/**
 * Upserts one article: the row itself, then everything derived from it in a single D1 batch
 * (intelligence and semantic fields, the FTS row, the candidate record).
 */
export async function publishArticle(
  db: D1Database,
  source: SourceRecord,
  candidate: PreparedItem,
  gate: GateDecision,
  semantic: SemanticDecision | undefined,
  existingId: string | undefined
): Promise<string | undefined> {
  const { item, canonicalUrl, contentHash } = candidate;
  const id = existingId ?? crypto.randomUUID();
  const searchTokensJa = tokenizeJapanese(`${item.title} ${item.summary} ${item.summaryJa} ${item.tags.join(' ')} ${item.location} ${item.sector} ${item.pillar} ${item.subtopic}`);
  const intelligence = inferIntelligence(source, item);
  const stored = await db.prepare(
    `INSERT INTO articles
    (id, canonical_url, canonical_url_hash, external_item_id, source_id, title, title_normalized, summary, language,
     country_relevance, tags, search_tokens_ja, published_at, signal_type, location, sector, fde_score,
     why_it_matters, pillar, subtopic, content_type, region, summary_ja, relevance_tags,
     content_hash, status, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, 'published', CURRENT_TIMESTAMP)
    ON CONFLICT(canonical_url) DO UPDATE SET
      external_item_id = excluded.external_item_id,
      source_id = excluded.source_id,
      title = excluded.title,
      title_normalized = excluded.title_normalized,
      summary = excluded.summary,
      language = excluded.language,
      country_relevance = excluded.country_relevance,
      tags = excluded.tags,
      search_tokens_ja = excluded.search_tokens_ja,
      published_at = excluded.published_at,
      signal_type = excluded.signal_type,
      location = excluded.location,
      sector = excluded.sector,
      fde_score = excluded.fde_score,
      why_it_matters = excluded.why_it_matters,
      pillar = excluded.pillar,
      subtopic = excluded.subtopic,
      content_type = excluded.content_type,
      region = excluded.region,
      summary_ja = excluded.summary_ja,
      relevance_tags = excluded.relevance_tags,
      content_hash = excluded.content_hash,
      status = CASE WHEN articles.status IN ('suppressed', 'archived') THEN articles.status ELSE 'published' END,
      updated_at = CURRENT_TIMESTAMP
    RETURNING id`
  ).bind(
    id, canonicalUrl, await sha256(canonicalUrl), item.externalItemId, source.id, item.title,
    item.title.normalize('NFKC').toLowerCase(), item.summary, source.language, item.countryRelevance, item.tags.join(' '), searchTokensJa,
    item.publishedAt, item.signalType, item.location, item.sector, item.fdeScore ?? 0,
    item.pillar ?? intelligence.corePillar, item.subtopic ?? '', item.contentType ?? source.contentType,
    item.countryRelevance === 'JP' ? 'Japan' : 'Global', item.summaryJa ?? '',
    JSON.stringify(inferRelevanceTags(source, item)), contentHash
  ).first<{ id: string }>();
  if (!stored?.id) return undefined;
  // Only an article that was already stored can have a search row, and finding it scans the whole
  // FTS table (article_id is unindexed there), so skip that for new ones.
  const isNew = !existingId && stored.id === id;
  const seenAt = new Date().toISOString();
  const topics = semantic?.topics.length ? semantic.topics : intelligence.topicLayers;
  const corePillar = semantic?.corePillar ?? intelligence.corePillar;
  const chapterId = source.fixedChapter ?? ((item.contentType ?? source.contentType) === 'career'
    ? 'organization.talent'
    : inferChapter(corePillar, `${item.title} ${item.summary} ${topics.join(' ')}`));
  await db.batch([
    db.prepare(
      `UPDATE articles SET core_pillar = ?, japan_lens = ?, topic_layers = ?, affected_stack = ?,
         priority_level = ?, recommended_action = ?, evidence = ?, why_it_matters = ?, signal_type = ?,
         relevance_score = ?, actionability_score = ?, authority_score = ?, novelty_score = ?,
         client_fit_score = ?, priority_score = ?, published_at_original = ?,
         first_seen_at = CASE WHEN first_seen_at = '' THEN COALESCE(discovered_at, created_at) ELSE first_seen_at END,
         last_seen_at = ?, source_updated_at = ?, crawl_run_at = ?, time_confidence = ?,
         semantic_decision = ?, semantic_confidence = ?, semantic_model = ?, semantic_analyzed_at = ?,
         rejection_reason = '', collection_stream = ?, chapter_id = ?
       WHERE id = ?`
    ).bind(
      corePillar, intelligence.japanLens, JSON.stringify(topics), JSON.stringify(intelligence.affectedStack),
      intelligence.priorityLevel, semantic?.recommendedActionJa || intelligence.recommendedAction,
      semantic?.evidenceJa || intelligence.evidence, semantic?.whyItMattersJa ?? '',
      semantic?.signalType ?? item.signalType,
      semantic?.relevanceScore ?? intelligence.relevanceScore,
      semantic?.actionabilityScore ?? intelligence.actionabilityScore,
      intelligence.authorityScore, intelligence.noveltyScore,
      semantic?.clientFitScore ?? intelligence.clientFitScore, intelligence.priorityScore,
      item.publishedAt, seenAt, item.publishedAt, seenAt, intelligence.timeConfidence,
      semantic?.decision ?? 'rules', semantic?.confidence ?? 1, semantic ? SEMANTIC_MODEL : '',
      semantic ? seenAt : null, collectionStreamFor(source), chapterId, stored.id
    ),
    ...(isNew ? [] : [db.prepare('DELETE FROM articles_fts WHERE article_id = ?').bind(stored.id)]),
    db.prepare(
      'INSERT INTO articles_fts (article_id, title, summary, tags, search_tokens_ja) VALUES (?, ?, ?, ?, ?)'
    ).bind(stored.id, item.title, item.summaryJa ?? item.summary, item.tags.join(' '), searchTokensJa),
    candidateStatement(db, source, candidate, gate, semantic, 'published', stored.id)
  ]);
  return stored.id;
}

/**
 * A known article seen again with a publication time: stored only when it is at least as precise
 * as the one on record, and only when it actually differs.
 */
export function publishedTimeCorrection(db: D1Database, articleId: string, publishedAt: string, timeConfidence: number): D1PreparedStatement {
  return db.prepare(
    `UPDATE articles SET published_at = ?, published_at_original = ?, source_updated_at = ?,
       crawl_run_at = ?, time_confidence = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND COALESCE(time_confidence, 0) <= ?
       AND (published_at IS NOT ? OR time_confidence IS NOT ?)`
  ).bind(publishedAt, publishedAt, publishedAt, new Date().toISOString(), timeConfidence,
    articleId, timeConfidence, publishedAt, timeConfidence);
}
