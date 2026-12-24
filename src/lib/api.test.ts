import assert from 'node:assert/strict';
import test from 'node:test';

import { articleListPath, fromApi } from './api';

test('fromApi needs an id, a title and a URL, and rounds the REAL score', () => {
  assert.equal(fromApi({ id: 'a', title: 't' }), null);
  const article = fromApi({ id: 'a', title: 't', canonical_url: 'https://x', fde_score: 87.5, country_relevance: 'JP' });
  assert.equal(article?.score, 88);
  assert.equal(article?.region, 'Japan');
});

test('fromApi reads JSON lists, tolerates a plain value, and strips Markdown from text', () => {
  const article = fromApi({
    id: 'a', title: 't', canonical_url: 'https://x', topic_layers: '["Identity","Cost"]', affected_stack: 'not json',
    core_pillar: 'Deploy', summary_ja: '## 見出し **強調** と [リンク](https://example.com)'
  });
  assert.deepEqual(article?.topicLayers, ['Identity', 'Cost']);
  assert.deepEqual(article?.affectedStack, []);
  assert.equal(article?.summary, '見出し 強調 と リンク');
  // Without topic layers the pillar stands in.
  assert.deepEqual(fromApi({ id: 'a', title: 't', canonical_url: 'https://x', core_pillar: 'Deploy' })?.topicLayers, ['Deploy']);
});

test('an article list path carries only the filters that are set', () => {
  assert.equal(articleListPath({ priority: 'P0', pageSize: 3 }), '/api/articles?priority=P0&pageSize=3');
  assert.equal(articleListPath({ page: 2, pageSize: 20, sort: 'newest', q: '', chapter: undefined }), '/api/articles?page=2&pageSize=20&sort=newest');
  assert.equal(articleListPath({ pillar: 'Build & Run', q: '権限 設計' }), '/api/articles?pillar=Build+%26+Run&q=%E6%A8%A9%E9%99%90+%E8%A8%AD%E8%A8%88');
  assert.equal(articleListPath({ page: 1 }, true), '/api/bookmarks?page=1');
});
