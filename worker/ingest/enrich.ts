/**
 * Rule-based reading of one item: its pillar, subtopic, FDE score, Japanese summary, and the
 * priority, action and scores stored with a published article. Pure functions; the semantic
 * review (review.ts) may override some of these fields.
 */
import { PILLAR_LABELS_JA, TOPIC_LAYERS, type ContentType, type CorePillar, type JapanLens, type Priority, type TopicLayer } from '../../shared/taxonomy';
import { isBackgroundContent } from '../articles/channels';
import { compactTags, type DiscoveredItem } from './parsers';
import type { SourceRecord } from './sourceRegistry';
import {
  AI_PATTERN, BUILD_PATTERN, CUSTOMER_PATTERN, DELIVERY_PATTERN, DEPLOY_PATTERN,
  GOVERN_PATTERN, ORG_PATTERN, QUALITY_PATTERN, ROLE_PATTERN
} from './vocabulary';

export function enrichItem(source: SourceRecord, item: DiscoveredItem): DiscoveredItem {
  const haystack = `${item.title} ${item.summary} ${item.tags.join(' ')}`;
  const pillar = inferPillar(source, haystack);
  const subtopic = inferSubtopic(pillar, haystack);
  const score = scoreFde100(source, item.title, haystack);
  return {
    ...item,
    countryRelevance: source.country === 'JP' ? 'JP' : item.countryRelevance,
    fdeScore: score,
    pillar,
    subtopic,
    contentType: source.contentType,
    summaryJa: makeSummaryJa(source, item, pillar, subtopic)
  };
}

export type Intelligence = {
  corePillar: CorePillar;
  japanLens: JapanLens | '';
  topicLayers: string[];
  affectedStack: string[];
  priorityLevel: Priority;
  recommendedAction: string;
  evidence: string;
  relevanceScore: number;
  actionabilityScore: number;
  authorityScore: number;
  noveltyScore: number;
  clientFitScore: number;
  priorityScore: number;
  timeConfidence: number;
};

const TOPIC_LAYER_PATTERNS: Record<TopicLayer, RegExp> = {
  Identity: /(identity|permission|auth|認証|権限)/i,
  Observability: /(observab|monitor|telemetry|監視|可観測)/i,
  Integration: /(integrat|connector|連携|統合)/i,
  Cost: /(cost|roi|価格|コスト)/i,
  Evaluation: /(eval|benchmark|評価|品質)/i,
  'Human-in-the-loop': /(human.in.the.loop|human oversight|人間|承認)/i,
  'Change Management': /(change management|adoption|定着|組織変革)/i
};

export function inferIntelligence(source: SourceRecord, item: DiscoveredItem): Intelligence {
  const text = `${item.title} ${item.summary} ${item.tags.join(' ')} ${item.subtopic ?? ''}`;
  const corePillar: CorePillar = item.pillar ?? inferPillar(source, text);
  const topicLayers = compactTags([
    ...TOPIC_LAYERS.map((layer) => TOPIC_LAYER_PATTERNS[layer].test(text) ? layer : ''),
    item.subtopic || 'AI Delivery'
  ]);
  const affectedStack = compactTags([
    /agent/i.test(text) ? 'AI Agent' : '',
    /(rag|retrieval)/i.test(text) ? 'RAG' : '',
    /(database|data platform|データベース)/i.test(text) ? 'Data Platform' : '',
    /cloud/i.test(text) ? 'Cloud' : '',
    /(model|モデル)/i.test(text) ? 'Model' : '',
    /(identity|auth|認証|権限)/i.test(text) ? 'IAM' : '',
    /(observab|monitor|telemetry|監視)/i.test(text) ? 'Observability' : ''
  ]);
  if (!affectedStack.length) affectedStack.push('Delivery Process');

  const urgentSecurity = /(vulnerab|critical cve|data breach|actively exploited|脆弱性|侵害|情報漏えい)/i.test(text);
  const urgentChange = /(breaking change|deprecated|end.of.life|service termination|提供終了|破壊的変更)/i.test(text);
  const operational = /(production|deploy|identity|permission|observab|integrat|connector|cost|case stud|rollout|本番|導入|運用|認証|権限|監視|連携|事例)/i.test(text);
  const background = isBackgroundContent(item.contentType ?? source.contentType);
  const ageDays = Math.max(0, (Date.now() - Date.parse(item.publishedAt)) / 86_400_000);
  const authoritative = ['official', 'platform', 'government', 'media'].includes(source.kind);
  const priorityLevel: Intelligence['priorityLevel'] = background ? 'P2' : (urgentSecurity || urgentChange) && ageDays <= 14 && authoritative && source.contentType !== 'video' ? 'P0' : operational ? 'P1' : 'P2';
  let recommendedAction = '';
  if (priorityLevel === 'P0' && urgentSecurity) recommendedAction = '影響を受ける構成と適用済み対策を今日中に確認する';
  else if (priorityLevel === 'P0' && /(deprecat|end.of.life|sunset|廃止|提供終了)/i.test(text)) recommendedAction = '利用中のバージョンと移行期限を今日中に確認する';
  else if (priorityLevel === 'P0') recommendedAction = '対象範囲と期限を確認し、必要なら対応チケットを起票する';
  else if (topicLayers.includes('Identity')) recommendedAction = '今週、権限設計と認証フローを検証する';
  else if (topicLayers.includes('Observability')) recommendedAction = '今週、既存の監視項目との不足を確認する';
  else if (topicLayers.includes('Cost')) recommendedAction = '今週、現行利用量で費用の基準値を試算する';
  else if (topicLayers.includes('Integration')) recommendedAction = '今週、対象コネクターを検証環境で接続する';
  else if (topicLayers.includes('Evaluation')) recommendedAction = '今週の評価計画に判定基準を追加する';
  else if (priorityLevel === 'P1') recommendedAction = '今週の検証候補に追加し、自社環境で成立条件を確かめる';

  const relevanceScore = Math.min(100, item.fdeScore ?? 0);
  const actionabilityScore = priorityLevel === 'P0' ? 95 : priorityLevel === 'P1' ? 75 : 30;
  const authorityScore = Math.min(100, source.weight);
  const noveltyScore = ageDays <= 7 ? 95 : ageDays <= 30 ? 75 : 45;
  const clientFitScore = background ? 35 : CUSTOMER_PATTERN.test(text) || operational ? 80 : 55;
  const priorityScore = Math.round(relevanceScore * .25 + actionabilityScore * .3 + authorityScore * .2 + noveltyScore * .1 + clientFitScore * .15);
  const japanLens: Intelligence['japanLens'] = source.country !== 'JP' ? ''
    : source.kind === 'government' ? (/(regulat|policy|規制|指針|ガイドライン)/i.test(text) ? 'Regulation' : 'Government')
      : source.kind === 'community' || source.kind === 'careers' ? 'Engineering Community'
        : CUSTOMER_PATTERN.test(text) ? 'Case Study' : 'Enterprise';
  return {
    corePillar, japanLens, topicLayers, affectedStack, priorityLevel, recommendedAction,
    evidence: priorityLevel === 'P0'
      ? '公式情報の緊急性キーワードと公開時刻に基づく自動判定'
      : priorityLevel === 'P1' ? '本番導入・運用パターンとの一致に基づく自動判定' : '背景理解・中長期学習向けとして自動分類',
    relevanceScore, actionabilityScore, authorityScore, noveltyScore, clientFitScore, priorityScore,
    timeConfidence: itemTimeConfidence(source, item)
  };
}

export function itemTimeConfidence(source: SourceRecord, item: { timeConfidence?: number }): number {
  return item.timeConfidence ?? (source.fetchMode === 'api' || source.fetchMode === 'rss' ? .9 : .55);
}

export function scoreFde100(source: SourceRecord, title: string, value: string): number {
  let score = Math.round(source.weight * 0.2);
  if (AI_PATTERN.test(value)) score += 12;
  if (ROLE_PATTERN.test(value) || /\b(FDE|FDSE)\b/i.test(value)) score += 32;
  if (CUSTOMER_PATTERN.test(value)) score += 11;
  if (DELIVERY_PATTERN.test(value)) score += 12;
  if (QUALITY_PATTERN.test(value)) score += 10;
  if (BUILD_PATTERN.test(value)) score += 8;
  if (GOVERN_PATTERN.test(value)) score += 8;
  if (ORG_PATTERN.test(value)) score += 10;
  if (/^how .+ (uses|builds|deploys|adopts|scales)/i.test(title)) score += 10;
  if (source.country === 'JP') score += 5;
  if (source.kind === 'careers') score += 18;
  if (source.kind === 'government' && AI_PATTERN.test(value)) score += 8;
  if (source.kind === 'report') score += 25;
  if (source.kind === 'research' && /(agent|rag|retrieval|evaluation|security|software engineering)/i.test(value)) score += 15;
  return Math.min(100, score);
}

/**
 * One of the five pillars, from the item's text. Japan is a lens across all five (see README), never
 * a pillar, so Japanese sources go through the same rules; their registry default 'Japan' falls back to Deploy.
 */
export function inferPillar(source: SourceRecord, value: string): CorePillar {
  if (ORG_PATTERN.test(value) || source.kind === 'careers') return 'Organization';
  if (GOVERN_PATTERN.test(value)) return 'Govern';
  if (DEPLOY_PATTERN.test(value)) return 'Deploy';
  if (CUSTOMER_PATTERN.test(value)) return 'Customer';
  if (BUILD_PATTERN.test(value)) return 'Build';
  return source.defaultPillar === 'Japan' ? 'Deploy' : source.defaultPillar;
}

export function inferSubtopic(pillar: CorePillar, value: string): string {
  if (pillar === 'Customer') {
    if (/\broi\b|return on investment|効果|費用対効果/i.test(value)) return 'ROI';
    if (/business process|workflow|業務プロセス|業務/i.test(value)) return 'Business Process';
    return 'Use Case';
  }
  if (pillar === 'Build') {
    if (/\brag\b|retrieval|enterprise search|検索/i.test(value)) return 'RAG / Enterprise Search';
    if (/coding|codex|software engineering|コード|開発/i.test(value)) return 'Coding';
    if (/connector|integration|mcp|連携/i.test(value)) return 'Integration';
    if (/legacy|modernization|レガシー/i.test(value)) return 'Legacy';
    return 'Agent';
  }
  if (pillar === 'Deploy') {
    if (/identity|permission|auth|権限|認証/i.test(value)) return 'Identity';
    if (/observability|monitor|監視/i.test(value)) return 'Observability';
    if (/on.?prem|オンプレ/i.test(value)) return 'On-prem';
    if (/data|database|データ/i.test(value)) return 'Data';
    return 'Cloud / Production';
  }
  if (pillar === 'Govern') {
    if (/evaluation|evals|評価|品質/i.test(value)) return 'Evaluation';
    if (/privacy|プライバシー/i.test(value)) return 'Privacy';
    if (/regulat|policy|law|規制|指針|ガイドライン/i.test(value)) return 'Regulation';
    return 'Security';
  }
  if (pillar === 'Organization') {
    if (/coe|center of excellence/i.test(value)) return 'AI CoE';
    if (/change management|transformation|変革/i.test(value)) return 'Change Management';
    if (/ai.native|AIネイティブ/i.test(value)) return 'AI-native';
  }
  return 'FDE Philosophy / Role';
}

function makeSummaryJa(source: SourceRecord, item: DiscoveredItem, pillar: CorePillar, subtopic: string): string {
  if (/[ぁ-んァ-ヶ一-龠]/u.test(item.summary) && item.summary.length >= 40) return item.summary.slice(0, 320);
  const type = contentTypeLabel(source.contentType);
  return `${source.name}が公開した${type}です。「${item.title}」を通じて、${PILLAR_LABELS_JA[pillar]}領域の${subtopic}に関する変化を確認できます。`;
}

function contentTypeLabel(type: ContentType): string {
  return ({ news: 'ニュース', blog: '技術記事', video: '動画', paper: '論文', report: 'レポート', release: 'リリース情報', 'case-study': '導入事例', career: '採用情報' })[type];
}

/** Relevance tags shown on 二面 (「影響」): the pillar's reader-facing name and the subtopic. */
export function inferRelevanceTags(source: SourceRecord, item: DiscoveredItem): string[] {
  const pillar = item.pillar ?? inferPillar(source, item.title);
  return [PILLAR_LABELS_JA[pillar], item.subtopic].filter((label): label is string => Boolean(label)).slice(0, 2);
}
