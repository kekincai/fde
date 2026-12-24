import assert from 'node:assert/strict';
import test from 'node:test';

import { chapterDefinitions, inferChapter } from './chapters.ts';
import { chaptersFor, sourceRegistry } from '../ingest/sourceRegistry.ts';

test('defines a complete 24 chapter FDE knowledge map', () => {
  assert.equal(chapterDefinitions.length, 24);
  assert.equal(new Set(chapterDefinitions.map((chapter) => chapter.id)).size, 24);
  for (const pillar of ['Customer', 'Build', 'Deploy', 'Govern', 'Organization']) {
    assert.ok(chapterDefinitions.some((chapter) => chapter.pillar === pillar));
  }
});

test('maps measurable customer outcomes to ROI', () => {
  assert.equal(inferChapter('Customer', '問い合わせ時間を50%削減しROIを確認'), 'customer.roi');
});

test('maps permission design to deployment identity', () => {
  assert.equal(inferChapter('Deploy', 'agent identity and permission design'), 'deploy.identity');
});

test('maps adoption and training to change management', () => {
  assert.equal(inferChapter('Organization', '全社研修でAI利用を現場へ定着'), 'organization.change');
});

test('maps English AI-native wording regardless of case', () => {
  assert.equal(inferChapter('Organization', 'Becoming an AI-Native Company'), 'organization.ai-native');
  assert.equal(inferChapter('Organization', 'AI Native operating model'), 'organization.ai-native');
  assert.equal(inferChapter('Organization', 'ＡＩネイティブな組織へ'), 'organization.ai-native');
});

test('gives every chapter at least three configured sources', () => {
  for (const chapter of chapterDefinitions) {
    const sources = sourceRegistry.filter((source) => source.enabled !== false && chaptersFor(source).includes(chapter.id));
    assert.ok(sources.length >= 3, `${chapter.id} only has ${sources.length} sources`);
  }
});

test('uses the cached arXiv subject feed for scheduled research collection', () => {
  const source = sourceRegistry.find((item) => item.id === 'arxiv-fde-research');
  assert.ok(source);
  assert.match(source.feedUrl ?? '', /^https:\/\/rss\.arxiv\.org\/rss\//);
  assert.match(source.backfillUrl ?? '', /export\.arxiv\.org\/api\/query/);
  assert.ok((source.includeTerms?.length ?? 0) >= 8);
});

test('uses Palantir official Medium publication feed to avoid Workers egress rate limits', () => {
  const source = sourceRegistry.find((item) => item.id === 'palantir-blog');
  assert.ok(source);
  assert.equal(source.feedUrl, 'https://medium.com/feed/palantir');
  assert.equal(source.homepage, 'https://blog.palantir.com/');
  assert.equal(source.pollIntervalMinutes, 720);
});

test('does not repeatedly poll the archived Microsoft customer story', () => {
  const source = sourceRegistry.find((item) => item.id === 'microsoft-sight-machine-roi');
  assert.ok(source);
  assert.equal(source.enabled, false);
  assert.equal(source.homepage, 'https://www.microsoft.com/en/customers/story/26648-sight-machine-microsoft-foundry');
});

test('uses the compact Anthropic jobs feed without losing AI role context', () => {
  const source = sourceRegistry.find((item) => item.id === 'anthropic-careers');
  assert.ok(source);
  assert.match(source.apiUrl ?? '', /content=false/);
  assert.ok(source.includeTerms?.includes('AI'));
});
