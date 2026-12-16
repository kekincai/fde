import assert from 'node:assert/strict';
import test from 'node:test';

import { readFileSync } from 'node:fs';

import {
  echoesPolicy, evaluateCandidate, isBeforePublicBaseline, reviewWithWorkersAI, SEMANTIC_REVIEW_POLICY,
  SEMANTIC_VETO_POLICY, semanticConfidence, semanticVerdict
} from './intelligence.ts';
import { sourceRegistry, type SourceRecord } from './sourceRegistry.ts';

const source: SourceRecord = {
  id: 'test', name: 'Test', homepage: 'https://example.com', fetchMode: 'rss', language: 'ja',
  country: 'JP', kind: 'media', contentType: 'news', defaultPillar: 'Japan', sourceTier: 2,
  weight: 80, minScore: 45, priority: 80, pollIntervalMinutes: 360,
  stream: 'japan-enterprise', semanticPolicy: 'required'
};

test('defines FDE positively without unrelated role comparisons', () => {
  assert.match(SEMANTIC_REVIEW_POLICY, /課題発見.*本番導入.*利用定着/);
  assert.doesNotMatch(SEMANTIC_REVIEW_POLICY, /フロント|front.?end|前端/i);
});

test('rejects generic AI news without an FDE consequence', () => {
  const result = evaluateCandidate(source, {
    title: '新しい生成AIモデルを発表', summary: 'パラメータ数を増やしました。', tags: ['AI'], url: 'https://example.com/1'
  });
  assert.equal(result.decision, 'reject');
  assert.ok(result.reasons.includes('ai-without-fde-consequence'));
});

test('sends enterprise deployment evidence to semantic review', () => {
  const result = evaluateCandidate(source, {
    title: '生成AIを顧客業務へ本番導入',
    summary: '権限設計と評価を行い、現場のワークフローへ展開した。', tags: ['導入事例'], url: 'https://example.com/2'
  });
  assert.equal(result.decision, 'review');
  assert.ok(result.score >= source.minScore);
});

test('rejects broad government notices outside targeted AI scope', () => {
  const result = evaluateCandidate({ ...source, kind: 'government', includeTerms: ['生成AI', 'Gennai'] }, {
    title: '調達情報を更新しました', summary: '行政手続に関する一般のお知らせです。', tags: [], url: 'https://example.com/3'
  });
  assert.equal(result.decision, 'reject');
  assert.ok(result.reasons.includes('outside-source-scope'));
});

test('accepts explicit FDE role evidence with customer delivery scope', () => {
  const result = evaluateCandidate({ ...source, kind: 'careers', semanticPolicy: 'none' }, {
    title: 'Forward Deployed Engineer',
    summary: '顧客と一緒にAIを実装し、本番導入と運用を担う。', tags: ['FDE'], url: 'https://example.com/4'
  });
  assert.equal(result.decision, 'publish');
});

test('accepts an official generative AI privacy warning as governance evidence', () => {
  const result = evaluateCandidate({ ...source, kind: 'government', semanticPolicy: 'none', minScore: 30 }, {
    title: '生成AIサービスの利用に関する注意喚起',
    summary: '個人情報保護委員会が生成AI利用時の個人情報の取扱いを示した。',
    tags: ['生成AI', '個人情報'], url: 'https://example.com/5'
  });
  assert.equal(result.decision, 'publish');
  assert.ok(result.reasons.includes('control-context'));
});

test('recognizes ChatGPT and Codex customer workflow evidence', () => {
  const result = evaluateCandidate({ ...source, country: 'GLOBAL', kind: 'official' }, {
    title: 'How a customer uses ChatGPT Work',
    summary: 'The company used Codex to compress a production workflow from weeks to days.',
    tags: [], url: 'https://example.com/6'
  });
  assert.equal(result.decision, 'review');
  assert.ok(result.reasons.includes('customer-context'));
  assert.ok(result.reasons.includes('delivery-context'));
});

test('accepts an official Japanese AI guideline as governance evidence', () => {
  const result = evaluateCandidate({
    ...source, kind: 'government', semanticPolicy: 'none', minScore: 35,
    fixedChapter: 'govern.regulation'
  }, {
    title: 'AI事業者ガイドライン（METI/経済産業省）',
    summary: 'AI事業者向けの公式ガイドラインです。',
    tags: ['AI'], url: 'https://example.com/7'
  });
  assert.equal(result.decision, 'publish');
  assert.ok(result.reasons.includes('control-context'));
});

test('normalizes model confidence to 0-1 and keeps unreadable values below the publish gate', () => {
  assert.equal(semanticConfidence(0.8), 0.8);
  assert.equal(semanticConfidence(85), 0.85);
  assert.equal(semanticConfidence('0.7'), 0.7);
  assert.equal(semanticConfidence(250), 1);
  assert.equal(semanticConfidence(-3), 0);
  for (const unreadable of [undefined, null, 'high', NaN]) {
    assert.ok(semanticConfidence(unreadable) < 0.62);
  }
});

test('keeps items before the 2026-06-01 JST baseline out, but never drops unreadable dates', () => {
  assert.equal(isBeforePublicBaseline('2026-05-20T00:00:00.000Z'), true);
  assert.equal(isBeforePublicBaseline('2026-05-31T14:59:59.000Z'), true);
  assert.equal(isBeforePublicBaseline('2026-05-31T15:00:00.000Z'), false);
  assert.equal(isBeforePublicBaseline('2026-09-01T00:00:00.000Z'), false);
  assert.equal(isBeforePublicBaseline(''), false);
  assert.equal(isBeforePublicBaseline('not a date'), false);
});

const noVeto = { consumerOrEntertainment: false, rankingMarketOrDeal: false, benchmarkOnly: false };

test('the semantic verdict is always final: publish or reject, never review', () => {
  assert.deepEqual(semanticVerdict('publish', noVeto, 0.9), { decision: 'publish', reason: '' });
  assert.equal(semanticVerdict('reject', noVeto, 0.9).decision, 'reject');
  // An unexpected answer from the model (the old prompt's 'review') no longer parks the item.
  assert.equal(semanticVerdict('review', noVeto, 0.8).decision, 'reject');
  assert.match(semanticVerdict('publish', noVeto, 0.5).reason, /確信度が低い/);
  assert.doesNotMatch(SEMANTIC_REVIEW_POLICY, /\breview\b/);
});

test('a veto overrides a publish verdict and gives an item-specific reason', () => {
  const verdict = semanticVerdict('publish', { ...noVeto, rankingMarketOrDeal: true }, 0.95);
  assert.equal(verdict.decision, 'reject');
  assert.match(verdict.reason, /調査会社の評価/);
  assert.equal(echoesPolicy(verdict.reason), false);
});

test('detects explanations that copy the instructions, not article facts', () => {
  assert.equal(echoesPolicy('企業向けの AI 製品、API、エージェント基盤、クラウド機能の提供開始や変更'), true);
  assert.equal(echoesPolicy('その事実によって、企業の AI 導入・運用の設計や判断の何が変わるか'), true);
  assert.equal(echoesPolicy('Claude Managed Agents が Amazon Bedrock で使えるようになり、AWS 上の顧客は既存の IAM で権限を管理できる。'), false);
  assert.equal(echoesPolicy('Forward Deployed Engineer（FDE）の求人'), false);
});

// Real Workers AI responses recorded on 2026-12-16 for production candidates that the earlier
// prompt left pending ('review') or published by mistake. Replayed, so no AI call is made.
type Fixture = {
  sourceId: string;
  item: { title: string; summary: string; tags: string[]; url: string };
  response: { review: unknown; veto: unknown };
  expected: 'publish' | 'reject';
};
const fixtures = JSON.parse(readFileSync(new URL('./semanticReview.fixtures.json', import.meta.url), 'utf8')) as Fixture[];

for (const fixture of fixtures) {
  test(`recorded review: ${fixture.expected} "${fixture.item.title.slice(0, 50)}"`, async () => {
    const recordedAi = {
      run: async (_model: string, input: { messages: { content: string }[] }) => ({
        response: input.messages[0].content === SEMANTIC_VETO_POLICY ? fixture.response.veto : fixture.response.review
      })
    } as unknown as Ai;
    const source = sourceRegistry.find((entry) => entry.id === fixture.sourceId);
    assert.ok(source, fixture.sourceId);
    const result = await reviewWithWorkersAI(recordedAi, source, fixture.item);
    assert.equal(result.decision, fixture.expected);
    assert.equal(echoesPolicy(result.rejectionReason), false);
    if (result.decision === 'publish') assert.equal(result.rejectionReason, '');
    else assert.ok(result.rejectionReason.length > 0);
  });
}

test('migration 0026 leaves rows rejected by the current review alone', () => {
  const migration = readFileSync(new URL('../migrations/0026_rereview_old_semantic_verdicts.sql', import.meta.url), 'utf8');
  const reasons = [
    semanticVerdict('publish', { ...noVeto, consumerOrEntertainment: true }, 0.9).reason,
    semanticVerdict('publish', { ...noVeto, rankingMarketOrDeal: true }, 0.9).reason,
    semanticVerdict('publish', { ...noVeto, benchmarkOnly: true }, 0.9).reason,
    semanticVerdict('reject', noVeto, 0.9).reason
  ];
  for (const reason of reasons) assert.ok(migration.includes(`'${reason}'`), reason);
  assert.ok(semanticVerdict('publish', noVeto, 0.3).reason.startsWith('判定の確信度が低い'));
  assert.ok(migration.includes("NOT LIKE '判定の確信度が低い%'"));
});
