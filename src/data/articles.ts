import {
  CORE_PILLARS, PILLAR_LABELS_JA, TOPIC_LAYERS,
  type Channel as PaperChannel, type ContentType, type JapanLens, type Priority, type Region, type SourceKind
} from '../../shared/taxonomy';

/** What the list shows: one of the paper's channels, or the signed-in reader's saved articles. */
export type Channel = PaperChannel | 'saved';

export type Article = {
  id: string;
  title: string;
  source: string;
  sourceKind: string;
  region: Region;
  corePillar: string;
  japanLens: string;
  topicLayers: string[];
  affectedStack: string[];
  priority: Priority;
  recommendedAction: string;
  evidence: string;
  contentType: string;
  publishedAt: string;
  collectedAt: string;
  summary: string;
  relevanceTags: string[];
  url: string;
  score: number;
  whyItMatters: string;
  chapterId: string;
  semanticDecision: string;
  semanticConfidence: number;
};

/** Filter options; 「すべて」 means no filter. On a vertical page the pillars are laid out right to left. */
export const pillars: string[] = ['すべて', ...CORE_PILLARS];
export const topics: string[] = ['すべて', ...TOPIC_LAYERS];

export const pillarLabels: Record<string, string> = { すべて: 'すべて', ...PILLAR_LABELS_JA };

export const priorityMeta: Record<Priority, { label: string; description: string }> = {
  P0: { label: 'きょう対応', description: '破壊的変更・脆弱性・期限など、影響範囲をきょう判断する情報' },
  P1: { label: '今週検証', description: '本番導入、認証、監視、連携、費用など、今週試す価値がある情報' },
  P2: { label: '背景学習', description: '論文、調査、採用動向など、中長期の判断材料になる情報' }
};

/** Labels for the values the Worker assigns (shared/taxonomy.ts); `satisfies` keeps each map complete. */
export const japanLensLabels: Record<string, string> = {
  Regulation: '制度', Government: '行政', 'Engineering Community': '現場', 'Case Study': '事例', Enterprise: '企業'
} satisfies Record<JapanLens, string>;
export const contentTypeLabels: Record<string, string> = {
  news: 'ニュース', blog: '解説', video: '動画', paper: '論文', report: '調査報告', release: 'リリース', 'case-study': '導入事例', career: '求人'
} satisfies Record<ContentType, string>;
export const sourceKindLabels: Record<string, string> = {
  official: '公式', careers: '採用', platform: 'プラットフォーム', government: '政府機関', media: '報道',
  community: 'コミュニティ', research: '研究機関', report: '調査機関', video: '動画'
} satisfies Record<SourceKind, string>;
export const decisionLabels: Record<string, string> = {
  publish: '掲載', review: '要確認', rules: '規則で掲載', pending: '審査待ち', skipped: '審査なし', legacy: '旧方式で掲載'
};
