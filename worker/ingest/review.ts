import type { SourceRecord } from './sourceRegistry';
import { AI_PATTERN, BUILD_PATTERN, DELIVERY_PATTERN, matchesIncludeTerms, ROLE_PATTERN } from './vocabulary';

/** Workers AI model used for the semantic review. */
export const SEMANTIC_MODEL = '@cf/meta/llama-3.1-8b-instruct-fast';

export type CandidateText = {
  title: string;
  summary: string;
  tags: string[];
  url: string;
};

export type GateDecision = {
  decision: 'publish' | 'review' | 'reject';
  score: number;
  reasons: string[];
};

export type SemanticDecision = {
  /** Final verdict from semanticVerdict. Rows stored as 'review' come from the earlier prompt. */
  decision: 'publish' | 'review' | 'reject';
  confidence: number;
  vetoes?: Record<SemanticVeto, boolean>;
  corePillar: 'Customer' | 'Build' | 'Deploy' | 'Govern' | 'Organization';
  topics: string[];
  signalType: string;
  relevanceScore: number;
  actionabilityScore: number;
  clientFitScore: number;
  whyItMattersJa: string;
  recommendedActionJa: string;
  evidenceJa: string;
  rejectionReason: string;
};

// Gate-specific contexts. AI, role, delivery and build terms come from vocabulary.ts.
const CUSTOMER = /customer|client|enterprise|public sector|case stud|use case|roi|business process|顧客|企業|行政|導入事例|活用事例|業務|効果/i;
const CONTROL = /security|governance|privacy|personal data|identity|permission|evaluation|evals|observability|reliability|guardrail|安全|ガバナンス|ガイドライン|指針|規制|プライバシー|個人情報|注意喚起|認証|権限|評価|監視|品質/i;
const GENERIC_NOISE = /giveaway|coupon|wallpaper|horoscope|sports score|celebrity|ゲーム攻略|プレゼント|占い|芸能|株価だけ/i;

/** The public archive starts on 2026-06-01 (JST). Older items are kept out of the paper (see migration 0021). */
export const PUBLIC_BASELINE = '2026-06-01T00:00:00+09:00';

/** True only for a readable date before the baseline; an unreadable date is not grounds to drop an item. */
export function isBeforePublicBaseline(publishedAt: string): boolean {
  const timestamp = Date.parse(publishedAt);
  return Number.isFinite(timestamp) && timestamp < Date.parse(PUBLIC_BASELINE);
}

/**
 * The semantic review is two small Workers AI calls instead of one large one:
 * 1. SEMANTIC_REVIEW_POLICY: does the article carry a fact an FDE can use (publish/reject)?
 * 2. SEMANTIC_VETO_POLICY: is it one of the kinds that are never FDE intelligence?
 * Any veto overrides a publish (semanticVerdict).
 *
 * Why: asked for publish/review/reject in one prompt, the 8B model answered "review" for almost
 * everything and copied the policy sentence as its reason, so 997 candidates sat in pending.
 * Asked for publish/reject only, it found 95% of relevant items but also published consumer news
 * and analyst rankings at the same 0.9 confidence. Asked alone, the narrow veto questions were
 * almost never true for relevant items; asked together with the verdict they stopped firing.
 * Measured on 180 hand-labelled production candidates (see migration 0026).
 */
export const SEMANTIC_REVIEW_POLICY = [
  'あなたは FDE Radar の編集者です。読者は Forward Deployed Engineer（FDE）です。FDE は顧客チームと並走し、課題発見、技術要件の定義、システム設計、実装、評価、本番導入、利用定着、現場から製品・モデルへのフィードバックまでを端から端まで担います。',
  'この記事に「FDE が顧客の現場で AI を導入・運用するときに使える具体的な事実」が1つでもあるかを判定してください。',
  'publish にするもの（どれか1つで十分）:',
  '- 企業・行政・団体が AI を業務に導入した事例、成果、つまずき',
  '- 企業向けの AI 製品、API、エージェント基盤、クラウド機能の提供開始や変更（移行ガイド、管理機能、権限、料金、提供地域を含む）',
  '- AI の評価、監視、セキュリティ、権限、ガバナンス、データ連携、本番運用の方法や指針',
  '- FDE、Applied AI、導入支援職の求人や役割',
  '- 実務者が AI 導入・開発の現場で得た教訓',
  'reject にするもの:',
  '- 個人・一般消費者向けの機能、エンタメ、生活の話',
  '- 調査会社の評価での選出、株価、市場予測、買収の速報だけで導入の中身がないもの',
  '- モデルの性能やベンチマークだけで、企業での使い方に触れないもの',
  '- AI と関係のない行政情報、日付と場所だけのイベント告知、複数ニュースのまとめ',
  '例: 「地方銀行が問い合わせ対応に生成AIを本番導入し応答時間を40%短縮」→ publish',
  '例: 「エージェント基盤に監査ログとロール別のアクセス権限を追加」→ publish',
  '例: 「スマートフォンのAIアプリに写真の新しいフィルター」→ reject',
  '例: 「クラウド企業が調査会社のレポートでリーダーに選出」→ reject',
  'decision は publish か reject のどちらか一方です。迷ったときは publish にしてください。',
  'evidenceJa: タイトルや概要にある具体的な事実（製品名、企業名、数字）。',
  'whyItMattersJa: その事実によって、企業の AI 導入・運用の設計や判断の何が変わるかを1文で。',
  'recommendedActionJa: 読者が次に確かめること、試すことを1文で。',
  'どの説明も記事の固有名詞を主語にし、この指示文の言葉を繰り返さないでください。日本語で短く、記事にない事実を作らないでください。'
].join('\n');

/** Kinds of article that are never FDE intelligence, asked as narrow yes/no questions. */
export const SEMANTIC_VETOES = {
  consumerOrEntertainment: '主な対象が個人・一般消費者、またはゲーム・趣味・エンタメ・生活の話',
  rankingMarketOrDeal: '中心が調査会社の評価での選出、株価、市場予測、資金調達・買収・提携の発表',
  benchmarkOnly: 'モデルの性能、ベンチマーク、研究結果だけで、企業での導入や運用に触れていない'
} as const;
export type SemanticVeto = keyof typeof SEMANTIC_VETOES;
const VETO_REASON_JA: Record<SemanticVeto, string> = {
  consumerOrEntertainment: '個人・一般消費者向け、またはエンタメの話題',
  rankingMarketOrDeal: '調査会社の評価、市場、買収・提携の話題が中心で導入の中身がない',
  benchmarkOnly: 'モデル性能や研究結果だけで企業での使い方に触れていない'
};

export const SEMANTIC_VETO_POLICY = [
  '記事のタイトルと概要だけを根拠に、次の各項目が当てはまるなら true、当てはまらないなら false を答えてください。',
  ...Object.entries(SEMANTIC_VETOES).map(([key, question]) => `- ${key}: ${question}`),
  '例: 「スマートフォンのAIアプリに写真の新しいフィルター」→ consumerOrEntertainment: true',
  '例: 「クラウド企業が調査会社のレポートでリーダーに選出」→ rankingMarketOrDeal: true',
  '例: 「地方銀行が問い合わせ対応に生成AIを本番導入」→ すべて false',
  'JSON スキーマに合うデータだけを返してください。'
].join('\n');

// Overlapping 12-character windows of the Japanese wording of the instructions (ASCII is dropped so
// product names such as "Forward Deployed Engineer" never count). Text that shares a window with
// them repeats the prompt instead of describing the article.
const POLICY_WINDOWS = (() => {
  const windows = new Set<string>();
  for (const line of `${SEMANTIC_REVIEW_POLICY}\n${SEMANTIC_VETO_POLICY}`.split('\n')) {
    const text = line.replace(/^例:.*$/, '').replace(/[^\u0080-\uffff]+/g, '');
    for (let index = 0; index + 12 <= text.length; index += 1) windows.add(text.slice(index, index + 12));
  }
  return windows;
})();

/** True when the text copies a phrase of the review instructions (the 8B model often does). */
export function echoesPolicy(text: string): boolean {
  const compact = text.replace(/[^\u0080-\uffff]+/g, '');
  for (let index = 0; index + 12 <= compact.length; index += 1) {
    if (POLICY_WINDOWS.has(compact.slice(index, index + 12))) return true;
  }
  return false;
}

/** Drops an explanation that only repeats the instructions; the page then shows none. */
function ownWords(value: unknown, max: number): string {
  const text = shortText(value, max);
  return echoesPolicy(text) ? '' : text;
}

/** Minimum model confidence for a publish verdict to go live. */
export const SEMANTIC_PUBLISH_CONFIDENCE = 0.62;

/**
 * The final verdict. Every outcome is publish or reject: there is no 'review' state, because no one
 * reviews candidates by hand and a parked candidate is never looked at again.
 */
export function semanticVerdict(
  modelDecision: unknown, vetoes: Record<SemanticVeto, boolean>, confidence: number
): { decision: 'publish' | 'reject'; reason: string } {
  const veto = (Object.keys(SEMANTIC_VETOES) as SemanticVeto[]).find((key) => vetoes[key]);
  if (veto) return { decision: 'reject', reason: VETO_REASON_JA[veto] };
  if (modelDecision !== 'publish') return { decision: 'reject', reason: 'FDE が顧客の現場で使える具体的な事実がない' };
  if (confidence < SEMANTIC_PUBLISH_CONFIDENCE) return { decision: 'reject', reason: `判定の確信度が低い（${confidence.toFixed(2)}）` };
  return { decision: 'publish', reason: '' };
}

function bounded(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.min(100, parsed)) : fallback;
}

// モデルは 0–1 と 0–100 のどちらでも返しうる。読めない値は公開閾値（0.62）を通さない 0.5 に倒す。
export function semanticConfidence(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 0.5;
  const ratio = parsed > 1 ? parsed / 100 : parsed;
  return Math.max(0, Math.min(1, ratio));
}

function score100(value: unknown, fallback: number): number {
  const score = bounded(value, fallback);
  return score > 0 && score <= 1 ? Math.round(score * 100) : score;
}

function shortText(value: unknown, max: number): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function evaluateCandidate(source: SourceRecord, item: CandidateText): GateDecision {
  const text = `${item.title} ${item.summary} ${item.tags.join(' ')}`;
  const reasons: string[] = [];
  if (GENERIC_NOISE.test(text)) return { decision: 'reject', score: 0, reasons: ['generic-noise'] };
  if (source.excludeTerms?.some((term) => text.toLowerCase().includes(term.toLowerCase()))) {
    return { decision: 'reject', score: 0, reasons: ['source-exclusion'] };
  }
  if (!matchesIncludeTerms(text, source.includeTerms)) {
    return { decision: 'reject', score: 5, reasons: ['outside-source-scope'] };
  }

  const hasRole = ROLE_PATTERN.test(text);
  const hasAi = AI_PATTERN.test(text) || hasRole;
  const hasCustomer = CUSTOMER.test(text);
  const hasDelivery = DELIVERY_PATTERN.test(text);
  const hasControl = CONTROL.test(text);
  const hasBuild = BUILD_PATTERN.test(text);
  if (!hasAi) return { decision: 'reject', score: 0, reasons: ['not-ai'] };
  if (hasRole) reasons.push('fde-role');
  if (hasCustomer) reasons.push('customer-context');
  if (hasDelivery) reasons.push('delivery-context');
  if (hasControl) reasons.push('control-context');
  if (hasBuild) reasons.push('build-context');

  // FDE intelligence must connect AI to a field, production, control or
  // organizational consequence. A model name or benchmark alone is not enough.
  const operationalSignals = [hasCustomer, hasDelivery, hasControl, hasBuild].filter(Boolean).length;
  if (!hasRole && operationalSignals === 0) return { decision: 'reject', score: 15, reasons: ['ai-without-fde-consequence'] };
  if (source.kind === 'research' && !(hasDelivery || hasControl || (hasBuild && hasCustomer))) {
    return { decision: 'reject', score: 25, reasons: ['research-not-field-adjacent'] };
  }
  if (source.kind === 'careers' && !hasRole) return { decision: 'reject', score: 20, reasons: ['career-not-fde'] };

  const score = Math.min(100, 25 + (hasRole ? 40 : 0) + operationalSignals * 14 + (source.sourceTier === 1 ? 8 : 0));
  const policy = source.semanticPolicy ?? 'required';
  if (policy === 'none' || (hasRole && hasCustomer && hasDelivery)) return { decision: 'publish', score, reasons };
  return { decision: 'review', score, reasons };
}

type AiRunner = { run(model: string, input: Record<string, unknown>): Promise<unknown> };

async function runStructured(ai: Ai, system: string, user: string, schema: Record<string, unknown>, maxTokens: number): Promise<Record<string, unknown>> {
  const output = await (ai as unknown as AiRunner).run(SEMANTIC_MODEL, {
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    response_format: { type: 'json_schema', json_schema: schema },
    temperature: 0,
    max_tokens: maxTokens
  }) as { response?: unknown };
  const raw = typeof output.response === 'string' ? JSON.parse(output.response) : output.response;
  if (!raw || typeof raw !== 'object') throw new Error('Workers AI returned no structured decision');
  return raw as Record<string, unknown>;
}

export async function reviewWithWorkersAI(ai: Ai, source: SourceRecord, item: CandidateText): Promise<SemanticDecision> {
  // Evidence comes before the verdict so the model states what the article says before deciding.
  // 'review' is not offered: no one reviews candidates by hand.
  const reviewSchema = {
    type: 'object',
    properties: {
      evidenceJa: { type: 'string' },
      decision: { type: 'string', enum: ['publish', 'reject'] },
      confidence: { type: 'number' },
      whyItMattersJa: { type: 'string' },
      corePillar: { type: 'string', enum: ['Customer', 'Build', 'Deploy', 'Govern', 'Organization'] },
      topics: { type: 'array', items: { type: 'string' }, maxItems: 5 },
      signalType: { type: 'string' },
      relevanceScore: { type: 'number' },
      actionabilityScore: { type: 'number' },
      clientFitScore: { type: 'number' },
      recommendedActionJa: { type: 'string' }
    },
    required: ['evidenceJa', 'decision', 'confidence', 'whyItMattersJa', 'corePillar', 'topics', 'signalType', 'relevanceScore', 'actionabilityScore', 'clientFitScore', 'recommendedActionJa']
  };
  const vetoSchema = {
    type: 'object',
    properties: Object.fromEntries(Object.keys(SEMANTIC_VETOES).map((key) => [key, { type: 'boolean' }])),
    required: Object.keys(SEMANTIC_VETOES)
  };
  const article = `情報源: ${source.name}\n分類ストリーム: ${source.stream ?? 'production-pattern'}\nタイトル: ${item.title}\n概要: ${item.summary.slice(0, 3500)}\nタグ: ${item.tags.join(', ')}\nURL: ${item.url}`;
  const [value, vetoValue] = await Promise.all([
    runStructured(ai, `${SEMANTIC_REVIEW_POLICY}\n\nconfidence は decision の確信度を 0〜1、スコアは 0〜100 で答えてください。JSON スキーマに合うデータだけを返してください。`, article, reviewSchema, 600),
    runStructured(ai, SEMANTIC_VETO_POLICY, article, vetoSchema, 120)
  ]);
  const vetoes = Object.fromEntries(Object.keys(SEMANTIC_VETOES).map((key) => [key, vetoValue[key] === true])) as Record<SemanticVeto, boolean>;
  const confidence = semanticConfidence(value.confidence);
  const verdict = semanticVerdict(value.decision, vetoes, confidence);
  const pillar = ['Customer', 'Build', 'Deploy', 'Govern', 'Organization'].includes(String(value.corePillar))
    ? value.corePillar as SemanticDecision['corePillar'] : 'Deploy';
  return {
    decision: verdict.decision,
    confidence,
    vetoes,
    corePillar: pillar,
    topics: Array.isArray(value.topics) ? value.topics.map((topic) => shortText(topic, 40)).filter(Boolean).slice(0, 5) : [],
    signalType: shortText(value.signalType, 50) || 'AI導入・運用',
    relevanceScore: score100(value.relevanceScore, 50),
    actionabilityScore: score100(value.actionabilityScore, 40),
    clientFitScore: score100(value.clientFitScore, 40),
    whyItMattersJa: ownWords(value.whyItMattersJa, 320),
    recommendedActionJa: ownWords(value.recommendedActionJa, 240),
    evidenceJa: ownWords(value.evidenceJa, 240),
    rejectionReason: verdict.reason
  };
}
