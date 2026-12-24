import assert from 'node:assert/strict';
import test from 'node:test';

import { enrichItem, inferIntelligence, inferPillar, inferRelevanceTags, inferSubtopic, itemTimeConfidence, scoreFde100 } from './enrich.ts';
import type { DiscoveredItem } from './parsers.ts';
import { defineSource, type SourceDefinition } from './sourceRegistry.ts';

const definition: SourceDefinition = {
  id: 'vendor', name: 'Vendor Blog', homepage: 'https://example.com/', feedUrl: 'https://example.com/feed',
  fetchMode: 'rss', language: 'en', country: 'GLOBAL', kind: 'official', contentType: 'news',
  defaultPillar: 'Build', sourceTier: 1, weight: 90, minScore: 40, priority: 90, pollIntervalMinutes: 360
};
const vendor = defineSource(definition);
const source = (change: Partial<SourceDefinition>) => defineSource({ ...definition, ...change });

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const item = (title: string, change: Partial<DiscoveredItem> = {}): DiscoveredItem => ({
  externalItemId: title, url: 'https://example.com/a', title, summary: '', publishedAt: daysAgo(1), tags: [],
  signalType: '', location: '', sector: '', countryRelevance: 'GLOBAL', ...change
});

test('the pillar comes from the text, in a fixed order, before the source default', () => {
  assert.equal(inferPillar(vendor, 'Our AI center of excellence and change management'), 'Organization');
  assert.equal(inferPillar(vendor, 'Prompt injection and security guardrails'), 'Govern');
  assert.equal(inferPillar(vendor, 'An unrelated announcement'), 'Build');
  // Organization wins over Govern when both appear; a careers source is always Organization.
  assert.equal(inferPillar(vendor, 'Change management for security teams'), 'Organization');
  assert.equal(inferPillar(source({ kind: 'careers' }), 'Prompt injection and security guardrails'), 'Organization');
});

test('Japan is a lens, never a pillar: a Japanese source falls back to Deploy', () => {
  assert.equal(inferPillar(source({ country: 'JP', defaultPillar: 'Japan' }), 'お知らせ'), 'Deploy');
});

test('each pillar has its subtopics and a fallback', () => {
  assert.equal(inferSubtopic('Customer', 'measured ROI after rollout'), 'ROI');
  assert.equal(inferSubtopic('Customer', 'a new story'), 'Use Case');
  assert.equal(inferSubtopic('Build', 'RAG over internal documents'), 'RAG / Enterprise Search');
  assert.equal(inferSubtopic('Build', 'MCP connector'), 'Integration');
  assert.equal(inferSubtopic('Build', 'something else'), 'Agent');
  assert.equal(inferSubtopic('Deploy', '権限と認証の設計'), 'Identity');
  assert.equal(inferSubtopic('Deploy', 'going live'), 'Cloud / Production');
  assert.equal(inferSubtopic('Govern', 'evals for agents'), 'Evaluation');
  assert.equal(inferSubtopic('Govern', 'incident'), 'Security');
  assert.equal(inferSubtopic('Organization', 'AI CoE playbook'), 'AI CoE');
  assert.equal(inferSubtopic('Organization', 'hiring'), 'FDE Philosophy / Role');
});

test('the FDE score starts from a fifth of the source weight and never exceeds 100', () => {
  assert.equal(scoreFde100(vendor, 'Quarterly results', 'Quarterly results'), 18);
  assert.equal(scoreFde100(source({ weight: 50, country: 'JP' }), 'お知らせ', 'お知らせ'), 15);
  const everything = 'Forward Deployed Engineer deploys LLM agents to production with customers: evaluation, security, RAG, change management';
  assert.equal(scoreFde100(source({ kind: 'careers' }), everything, everything), 100);
});

test('naming the role outweighs any other signal; a report source gets a fixed bonus', () => {
  const base = scoreFde100(vendor, 't', 'nothing relevant');
  // The role name also counts as organisation vocabulary, so it is worth at least its own 32 points.
  assert.equal(scoreFde100(vendor, 't', 'FDE') - base, 42);
  assert.equal(scoreFde100(source({ kind: 'report' }), 't', 'nothing relevant') - base, 25);
  assert.equal(scoreFde100(source({ kind: 'careers' }), 't', 'nothing relevant') - base, 18);
});

test('enrichItem adds score, pillar, subtopic, content type and a Japanese summary', () => {
  const enriched = enrichItem(vendor, item('How Northwind deploys agents to production', { summary: 'Identity and permission design.' }));
  assert.equal(enriched.contentType, 'news');
  assert.equal(enriched.pillar, inferPillar(vendor, 'How Northwind deploys agents to production Identity and permission design. '));
  assert.ok((enriched.fdeScore ?? 0) > 18);
  assert.match(enriched.summaryJa ?? '', /^Vendor Blogが公開したニュースです。「How Northwind deploys agents to production」を通じて、.+領域の.+に関する変化を確認できます。$/);
});

test('a Japanese summary of 40 characters or more is kept; a Japanese source is always JP-relevant', () => {
  const summary = '生成AIを本番環境へ導入する際の権限設計と監視体制について、実際の運用事例をもとに解説します。';
  const enriched = enrichItem(source({ country: 'JP', language: 'ja' }), item('権限設計', { summary }));
  assert.equal(enriched.summaryJa, summary);
  assert.equal(enriched.countryRelevance, 'JP');
});

test('P0 needs an urgent keyword, a recent date and an authoritative non-video source', () => {
  const urgent = (change: Partial<DiscoveredItem> = {}) => item('Critical CVE: vulnerability in agent runtime', change);
  assert.equal(inferIntelligence(vendor, urgent()).priorityLevel, 'P0');
  assert.equal(inferIntelligence(vendor, urgent()).recommendedAction, '影響を受ける構成と適用済み対策を今日中に確認する');
  assert.equal(inferIntelligence(vendor, urgent({ publishedAt: daysAgo(15) })).priorityLevel, 'P2');
  assert.equal(inferIntelligence(source({ kind: 'community' }), urgent()).priorityLevel, 'P2');
  assert.equal(inferIntelligence(source({ contentType: 'video' }), urgent()).priorityLevel, 'P2');
  assert.equal(inferIntelligence(vendor, item('Breaking change: v1 API deprecated')).recommendedAction, '利用中のバージョンと移行期限を今日中に確認する');
});

test('papers, reports and career posts are background reading (P2) whatever they say', () => {
  for (const contentType of ['paper', 'report', 'career'] as const) {
    const result = inferIntelligence(source({ contentType }), item('Critical CVE: vulnerability in production deploy'));
    assert.equal(result.priorityLevel, 'P2');
    assert.equal(result.clientFitScore, 35);
    assert.equal(result.actionabilityScore, 30);
  }
});

test('operational text is P1, and the action follows the first matching theme', () => {
  const identity = inferIntelligence(vendor, item('Permission model for production agents'));
  assert.equal(identity.priorityLevel, 'P1');
  assert.deepEqual(identity.topicLayers, ['Identity', 'AI Delivery']);
  assert.equal(identity.recommendedAction, '今週、権限設計と認証フローを検証する');
  assert.equal(inferIntelligence(vendor, item('Rollout notes')).recommendedAction, '今週の検証候補に追加し、自社環境で成立条件を確かめる');
  const quiet = inferIntelligence(vendor, item('A new logo'));
  assert.equal(quiet.priorityLevel, 'P2');
  assert.equal(quiet.recommendedAction, '');
  assert.deepEqual(quiet.affectedStack, ['Delivery Process']);
});

test('the priority score weighs relevance, actionability, authority, novelty and client fit', () => {
  const result = inferIntelligence(vendor, item('Permission model for production agents', { fdeScore: 60 }));
  assert.deepEqual(
    [result.relevanceScore, result.actionabilityScore, result.authorityScore, result.noveltyScore, result.clientFitScore],
    [60, 75, 90, 95, 80]
  );
  assert.equal(result.priorityScore, Math.round(60 * .25 + 75 * .3 + 90 * .2 + 95 * .1 + 80 * .15));
  assert.equal(inferIntelligence(vendor, item('x', { publishedAt: daysAgo(20) })).noveltyScore, 75);
  assert.equal(inferIntelligence(vendor, item('x', { publishedAt: daysAgo(40) })).noveltyScore, 45);
});

test('the Japan lens is set only for Japanese sources, by the kind of source', () => {
  const lens = (change: Partial<SourceDefinition>, title: string) => inferIntelligence(source({ country: 'JP', ...change }), item(title)).japanLens;
  assert.equal(inferIntelligence(vendor, item('ガイドライン')).japanLens, '');
  assert.equal(lens({ kind: 'government' }, 'AI事業者ガイドライン'), 'Regulation');
  assert.equal(lens({ kind: 'government' }, 'お知らせ'), 'Government');
  assert.equal(lens({ kind: 'community' }, 'お知らせ'), 'Engineering Community');
  assert.equal(lens({ kind: 'media' }, 'お知らせ'), 'Enterprise');
});

test('a publication time from a feed or API is trusted more than one read from a page', () => {
  assert.equal(itemTimeConfidence(vendor, {}), .9);
  assert.equal(itemTimeConfidence(source({ fetchMode: 'html' }), {}), .55);
  assert.equal(itemTimeConfidence(source({ fetchMode: 'html' }), { timeConfidence: .7 }), .7);
});

test('relevance tags are the pillar name and the subtopic', () => {
  assert.deepEqual(inferRelevanceTags(vendor, item('x', { pillar: 'Govern', subtopic: 'Security' })), ['統制・安全', 'Security']);
  assert.deepEqual(inferRelevanceTags(vendor, item('An unrelated announcement')), ['構築']);
});
