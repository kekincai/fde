import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import {
  ApiError, articleListPath, fromApi, getAccount, getArticle, getCoverage, listArticles, passkeyOptions, passkeyVerify, revokeSession, setBookmark
} from './api';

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

// ── Requests, against a stubbed fetch ─────────────────────────────────────────────────────────

type Call = { url: string; init?: RequestInit };
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

/** Answers every request with `status` and `body`, and records what was asked. */
function answer(status: number, body: unknown): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  }) as typeof fetch;
  return calls;
}

const row = { id: 'a', title: 't', canonical_url: 'https://x' };

test('a list is read past the browser cache and turned into articles, dropping broken rows', async () => {
  const calls = answer(200, { articles: [row, { id: 'no-title' }], pagination: { page: 2, pageSize: 20, total: 21, totalPages: 2 } });
  const page = await listArticles({ page: 2, pageSize: 20 });
  assert.deepEqual(calls.map((call) => [call.url, call.init?.cache]), [['/api/articles?page=2&pageSize=20', 'no-cache']]);
  assert.deepEqual(page.articles.map((article) => article.id), ['a']);
  assert.equal(page.pagination.total, 21);
});

test('saved articles come from the bookmarks endpoint; a response without pagination still gets one', async () => {
  const calls = answer(200, { articles: [row] });
  const page = await listArticles({ pageSize: 5 }, { saved: true });
  assert.equal(calls[0].url, '/api/bookmarks?pageSize=5');
  assert.deepEqual(page.pagination, { page: 1, pageSize: 5, total: 1, totalPages: 1 });
});

test('a refusal becomes an ApiError carrying the status and the server\'s own message', async () => {
  answer(503, { articles: [], error: 'D1 daily row read limit' });
  await assert.rejects(listArticles({}), (error: unknown) => error instanceof ApiError && error.status === 503 && error.serverMessage === 'D1 daily row read limit');
  answer(502, '<html>Bad gateway</html>');
  await assert.rejects(getCoverage(), (error: unknown) => error instanceof ApiError && error.status === 502 && error.serverMessage === '');
});

test('an article that is not on the paper is null, not an error', async () => {
  answer(404, { article: null });
  assert.equal(await getArticle('gone'), null);
  answer(200, { article: row });
  assert.equal((await getArticle('a'))?.id, 'a');
  answer(503, { article: null, error: 'down' });
  await assert.rejects(getArticle('a'), ApiError);
});

test('the account is null when signed out', async () => {
  answer(200, { user: null, bookmarkIds: [] });
  assert.deepEqual(await getAccount(), { user: null, bookmarkIds: [] });
});

test('a bookmark is PUT to save and DELETEd to remove, and reports whether the Worker accepted', async () => {
  const saved = answer(200, { saved: true });
  assert.equal(await setBookmark('a', true), true);
  assert.deepEqual([saved[0].url, saved[0].init?.method], ['/api/bookmarks/a', 'PUT']);
  const removed = answer(401, { error: 'ログインが必要です。' });
  assert.equal(await setBookmark('a', false), false);
  assert.equal(removed[0].init?.method, 'DELETE');
});

test('passkey steps post JSON and fail when the answer is incomplete', async () => {
  const calls = answer(200, { flowId: 'f', options: { challenge: 'c' } });
  assert.deepEqual(await passkeyOptions('register', '読者'), { flowId: 'f', options: { challenge: 'c' } });
  assert.deepEqual([calls[0].url, calls[0].init?.method, calls[0].init?.body], ['/api/auth/passkey/register/options', 'POST', '{"displayName":"読者"}']);
  answer(200, { flowId: 'f' });
  await assert.rejects(passkeyOptions('login', ''), ApiError);
  answer(400, { error: '表示名を入力してください。' });
  await assert.rejects(passkeyOptions('register', ''), (error: unknown) => error instanceof ApiError && error.serverMessage === '表示名を入力してください。');
  answer(200, { bookmarkIds: [] });
  await assert.rejects(passkeyVerify('login', 'f', {}), ApiError);
  const verify = answer(200, { user: { id: 'u', displayName: '読者', isAdmin: false } });
  assert.deepEqual(await passkeyVerify('login', 'f', { id: 'cred' }), { user: { id: 'u', displayName: '読者', isAdmin: false }, bookmarkIds: [] });
  assert.equal(verify[0].init?.body, '{"flowId":"f","response":{"id":"cred"}}');
});

test('ending a session that is already gone counts as ended; being signed out does not', async () => {
  answer(404, { error: 'セッションが見つかりません。' });
  await revokeSession('s');
  answer(401, { error: 'ログインが必要です。' });
  await assert.rejects(revokeSession('s'), (error: unknown) => error instanceof ApiError && error.status === 401);
});
