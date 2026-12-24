/**
 * The vocabulary the Worker assigns to articles and the reader app filters by and labels.
 * Both sides import it from here, so a value added on one side cannot be missing on the other.
 */

/** The five pillars in reading order (Customer first). Japan is a lens across them, never a pillar. */
export const CORE_PILLARS = ['Customer', 'Build', 'Deploy', 'Govern', 'Organization'] as const;
export type CorePillar = typeof CORE_PILLARS[number];

/** Reader-facing pillar names. */
export const PILLAR_LABELS_JA: Record<CorePillar, string> = {
  Customer: '顧客課題', Build: '構築', Deploy: '本番導入', Govern: '統制・安全', Organization: '組織・定着'
};

export type Priority = 'P0' | 'P1' | 'P2';
export type Region = 'Japan' | 'Global';

/** The paper's channels: 実務 (action) is everything that is not research or career reading. */
export type Channel = 'action' | 'research' | 'career';

export const SORT_ORDERS = ['newest', 'priority', 'published'] as const;
export type SortOrder = typeof SORT_ORDERS[number];

export type ContentType = 'news' | 'blog' | 'video' | 'paper' | 'report' | 'release' | 'case-study' | 'career';
export type SourceKind = 'official' | 'careers' | 'platform' | 'government' | 'media' | 'community' | 'research' | 'report' | 'video';

/** Cross-cutting themes the rules detect in an article; the 「テーマ」 filter offers exactly these. */
export const TOPIC_LAYERS = ['Identity', 'Observability', 'Integration', 'Cost', 'Evaluation', 'Human-in-the-loop', 'Change Management'] as const;
export type TopicLayer = typeof TOPIC_LAYERS[number];

/** How a Japanese source's article is read through the 日本レンズ. */
export type JapanLens = 'Regulation' | 'Government' | 'Engineering Community' | 'Case Study' | 'Enterprise';
