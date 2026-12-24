import assert from 'node:assert/strict';
import test from 'node:test';

import { parseApiResponse, parseQiitaItem, parseRssResponse, safeIsoDate } from './parsers';
import { defineSource, type SourceDefinition } from './sourceRegistry';

const definition: SourceDefinition = {
  id: 'feed', name: 'Example Feed', homepage: 'https://example.com/', feedUrl: 'https://example.com/feed',
  fetchMode: 'rss', language: 'en', country: 'GLOBAL', kind: 'official', contentType: 'news',
  defaultPillar: 'Build', sourceTier: 1, weight: 90, minScore: 40, priority: 90, pollIntervalMinutes: 360
};
const source = defineSource(definition);

const rss = (items: string) => `<?xml version="1.0"?><rss><channel>${items}</channel></rss>`;
const item = (title: string, description = '', pubDate = 'Tue, 10 Nov 2026 03:00:00 GMT') =>
  `<item><title>${title}</title><link>https://example.com/${encodeURIComponent(title)}</link><description>${description}</description><pubDate>${pubDate}</pubDate></item>`;

test('RSS keeps items that only mention MCP or 大規模言語モデル (same AI vocabulary as the Hard Gate)', () => {
  const items = parseRssResponse(source, rss(item('Connecting tools over MCP') + item('大規模言語モデルの本番運用') + item('Quarterly earnings call')));
  assert.deepEqual(items.map((entry) => entry.title), ['Connecting tools over MCP', '大規模言語モデルの本番運用']);
});

test('RSS leaves includeTerms to the Hard Gate, so out-of-scope items are still recorded there', () => {
  const scoped = { ...source, includeTerms: ['Gemini'] };
  assert.equal(parseRssResponse(scoped, rss(item('Claude agents in production'))).length, 1);
});

test('RSS dates are normalised to ISO, and a missing date falls back to now', () => {
  const [dated] = parseRssResponse(source, rss(item('AI rollout', '', 'Tue, 10 Nov 2026 03:00:00 GMT')));
  assert.equal(dated.publishedAt, '2026-11-10T03:00:00.000Z');
  const before = Date.now();
  const [undated] = parseRssResponse(source, rss(item('AI rollout', '', '')));
  assert.ok(Date.parse(undated.publishedAt) >= before - 1000);
});

test('safeIsoDate accepts strings and numbers and never throws', () => {
  assert.equal(safeIsoDate('2026-06-01T00:00:00+09:00'), '2026-05-31T15:00:00.000Z');
  assert.equal(safeIsoDate(Date.UTC(2026, 0, 2)), '2026-01-02T00:00:00.000Z');
  for (const bad of [undefined, null, {}, 'not a date']) assert.ok(Number.isFinite(Date.parse(safeIsoDate(bad))));
});

test('career APIs keep only FDE roles with an AI context', () => {
  const careers = { ...source, kind: 'careers' as const, fetchMode: 'api' as const, name: 'Example Careers' };
  const jobs = parseApiResponse(careers, JSON.stringify({ jobs: [
    { id: 1, title: 'Forward Deployed Engineer', content: 'Deploy LLM agents with customers', absolute_url: 'https://jobs.example.com/1', location: { name: 'Tokyo, Japan' } },
    { id: 2, title: 'Account Executive', content: 'Sell AI', absolute_url: 'https://jobs.example.com/2' }
  ] }));
  assert.deepEqual(jobs.map((job) => job.title), ['Forward Deployed Engineer']);
  assert.equal(jobs[0].countryRelevance, 'JP');
});

test('Qiita posts need the role or a delivery context, not just an AI mention', () => {
  const base = { id: 'q', url: 'https://qiita.com/x/items/q', created_at: '2026-11-01T00:00:00+09:00', tags: [] };
  assert.equal(parseQiitaItem({ ...base, title: '生成AIを顧客の業務へ本番導入した話', body: '顧客企業の業務フローに組み込み、運用まで担当した。' }).length, 1);
  assert.equal(parseQiitaItem({ ...base, title: '生成AIで遊んでみた', body: '面白かった。' }).length, 0);
});

test('Atom entries read <content type="html"> and titled elements, not "[object Object]"', () => {
  const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry>
    <title type="text">Agent rollout notes</title><id>tag:example.com,2026:1</id><updated>2026-12-15T00:00:00Z</updated>
    <link rel="alternate" href="https://example.com/notes/1"/>
    <content type="html"><![CDATA[<p>Claude agents now run in production with audit logs.</p>]]></content>
  </entry></feed>`;
  const [entry] = parseRssResponse(source, atom);
  assert.equal(entry.title, 'Agent rollout notes');
  assert.match(entry.summary, /^Claude agents now run in production/);
  assert.equal(entry.externalItemId, 'tag:example.com,2026:1');
});

test('anchored changelog entries keep a distinct anchor and get a title from their first sentence', () => {
  const changelog = { ...source, anchoredEntries: true };
  const feed = rss(
    `<item><title>Platform release notes — December 16, 2026</title><link>https://example.com/notes#tracing</link>
      <description>&lt;ul&gt;&lt;li&gt;API tracing now covers MCP tool calls. Spans include latency.&lt;/li&gt;&lt;/ul&gt;</description>
      <pubDate>Wed, 16 Dec 2026 00:00:00 GMT</pubDate></item>`
    + `<item><title>Gateway: skip failed MCP targets</title><link>https://example.com/notes.html</link>
      <guid isPermaLink="false">https://example.com/#Gateway_skip_2026-12-15</guid>
      <description>An AI gateway can now skip a failing MCP server.</description></item>`
    + `<item><title>March 16, 2026</title><link>https://example.com/notes#March_16_2026</link>
      <description>&lt;h3&gt;Feature&lt;/h3&gt;&lt;p&gt;Gemini agents support private connectors. More below.&lt;/p&gt;</description></item>`
  );
  const items = parseRssResponse(changelog, feed);
  assert.deepEqual(items.map((entry) => entry.title), [
    'API tracing now covers MCP tool calls.', 'Gateway: skip failed MCP targets', 'Gemini agents support private connectors.'
  ]);
  assert.deepEqual(items.map((entry) => entry.url), [
    'https://example.com/notes#tracing', 'https://example.com/notes.html#Gateway_skip_2026-12-15', 'https://example.com/notes#March_16_2026'
  ]);
  // Without the flag a dated heading stays as it is.
  assert.equal(parseRssResponse(source, feed)[0].title, 'Platform release notes — December 16, 2026');
});

test('company engineering blogs skip the community pre-filter; individual field notes keep it', () => {
  const post = rss(item('開発をAIに任せるためのコードレビューの再設計'));
  const fieldNote: SourceDefinition = { ...definition, kind: 'community', country: 'JP', language: 'ja' };
  assert.equal(parseRssResponse(defineSource(fieldNote), post).length, 0);
  assert.equal(parseRssResponse(defineSource({ ...fieldNote, stream: 'japan-enterprise' }), post).length, 1);
});

test('a bold lead-in paragraph becomes the whole title of a dated changelog entry', () => {
  const feed = rss(`<item><title>December 8, 2026</title><link>https://example.com/notes#December_08_2026</link>
    <description>&lt;h3&gt;Feature&lt;/h3&gt;&lt;p&gt;&lt;strong&gt;Agent Gateway supports token policies&lt;/strong&gt;&lt;/p&gt;&lt;p&gt;Token policies limit AI agent spend.&lt;/p&gt;</description></item>`);
  assert.equal(parseRssResponse({ ...source, anchoredEntries: true }, feed)[0].title, 'Agent Gateway supports token policies');
});
