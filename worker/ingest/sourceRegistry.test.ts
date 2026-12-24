import assert from 'node:assert/strict';
import test from 'node:test';

import { chapterDefinitions } from '../articles/chapters.ts';
import { defineSource, sourceRegistry, type SourceDefinition } from './sourceRegistry.ts';

const definition: SourceDefinition = {
  id: 'example', name: 'Example', homepage: 'https://example.com/', feedUrl: 'https://example.com/feed',
  fetchMode: 'rss', language: 'en', country: 'GLOBAL', kind: 'official', contentType: 'news',
  defaultPillar: 'Build', sourceTier: 1, weight: 90, minScore: 40, priority: 90, pollIntervalMinutes: 360
};

test('a source gets its defaults once, when it is defined', () => {
  const source = defineSource(definition);
  assert.equal(source.enabled, true);
  assert.equal(source.semanticPolicy, 'required');
  assert.equal(source.dailyItemCap, 20);
  assert.equal(source.stream, 'production-pattern');
  assert.deepEqual(source.chapters, ['build.agent', 'build.rag', 'build.integration']);
});

test('what a source states wins over its defaults', () => {
  const source = defineSource({
    ...definition, enabled: false, semanticPolicy: 'none', dailyItemCap: 5, stream: 'research', chapters: ['govern.security']
  });
  assert.deepEqual(
    [source.enabled, source.semanticPolicy, source.dailyItemCap, source.stream, source.chapters],
    [false, 'none', 5, 'research', ['govern.security']]
  );
});

test('the collection stream follows kind, country and content type', () => {
  const stream = (change: Partial<SourceDefinition>) => defineSource({ ...definition, ...change }).stream;
  assert.equal(stream({ kind: 'careers' }), 'talent');
  assert.equal(stream({ kind: 'research' }), 'research');
  assert.equal(stream({ country: 'JP', kind: 'government' }), 'japan-government');
  assert.equal(stream({ country: 'JP', kind: 'community' }), 'field-note');
  assert.equal(stream({ country: 'JP', kind: 'media' }), 'japan-enterprise');
  assert.equal(stream({ contentType: 'case-study' }), 'customer-outcome');
  assert.equal(stream({ contentType: 'release' }), 'official-change');
});

test('source ids are unique', () => {
  const ids = sourceRegistry.map((source) => source.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('gives every chapter at least three configured sources', () => {
  for (const chapter of chapterDefinitions) {
    const sources = sourceRegistry.filter((source) => source.enabled && source.chapters.includes(chapter.id));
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
