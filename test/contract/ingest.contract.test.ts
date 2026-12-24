/**
 * The collection pipeline end to end: Cron dispatch → Queue → fetch → parse → Hard Gate → semantic
 * review → D1, then what the public API serves from the result. The recorded behaviour lives in
 * test/contract/golden/; a refactor must leave it unchanged.
 */
import { after, before, test } from 'node:test';

import { api, asOperator, collect, cron, deliver, rows } from '../support/driver.ts';
import { secondRun, semanticReview, serveSources, sourceResponses, surfaceOf } from '../support/fixtures.ts';
import { assertGolden, createNormalizer } from '../support/golden.ts';
import { installPageOnlyHTMLRewriter } from '../support/htmlRewriter.ts';
import { createTestPlatform, type TestPlatform } from '../support/platform.ts';

let platform: TestPlatform;
const normalize = createNormalizer();
const responses = sourceResponses();

before(async () => {
  installPageOnlyHTMLRewriter();
  platform = await createTestPlatform();
  serveSources(platform, responses);
});
after(() => platform.dispose());

const COLLECTED = ['openai-news', 'langchain-blog', 'publickey-ai', 'anthropic-careers', 'qiita-fde', 'youtube-openai', 'microsoft-ai-coe'];

/** Everything a collection run leaves behind, in a stable order. */
async function pipelineState(sourceIds: string[]) {
  const inSources = `(${sourceIds.map((id) => `'${id}'`).join(', ')})`;
  const candidates = await rows(platform,
    `SELECT source_id, canonical_url, hard_gate_decision, hard_gate_score, hard_gate_reasons, semantic_decision,
            semantic_confidence, semantic_model, rejection_reason, status, analyzed_at IS NOT NULL AS analyzed,
            published_article_id IS NOT NULL AS has_article
     FROM ingest_candidates WHERE source_id IN ${inSources} ORDER BY source_id, canonical_url, content_hash`);
  return {
    fetchRuns: await rows(platform,
      `SELECT source_id, status, discovered_count, unique_count, error_message, ingest_mode, backfill_page, since_at IS NOT NULL AS has_since
       FROM fetch_runs WHERE source_id IN ${inSources} ORDER BY rowid`),
    quality: await rows(platform, `SELECT * FROM source_quality_daily WHERE source_id IN ${inSources} ORDER BY source_id`),
    // One line per candidate: 50 near-identical LangChain rows stay readable.
    candidates: candidates.map((row) => Object.values(row).join(' | ')),
    articles: await rows(platform, `SELECT * FROM articles WHERE source_id IN ${inSources} ORDER BY canonical_url`),
    searchIndex: await rows(platform,
      `SELECT a.canonical_url, f.title, f.summary, f.tags, f.search_tokens_ja FROM articles_fts f JOIN articles a ON a.id = f.article_id
       WHERE a.source_id IN ${inSources} ORDER BY a.canonical_url`),
    sources: await rows(platform,
      `SELECT id, etag, last_modified, last_success_at IS NOT NULL AS succeeded, last_error_at IS NOT NULL AS failed,
              consecutive_failures, backoff_until IS NOT NULL AS backing_off
       FROM sources WHERE id IN ${inSources} ORDER BY id`)
  };
}

/** Outbound requests since the last call: which source surface, and the cache validators sent. */
function requestsMade() {
  return platform.fetched.splice(0).map((request) => ({
    to: surfaceOf(request.url),
    ...(request.headers['if-none-match'] ? { ifNoneMatch: request.headers['if-none-match'] } : {}),
    ...(request.headers['if-modified-since'] ? { ifModifiedSince: request.headers['if-modified-since'] } : {}),
    ...(new URL(request.url).searchParams.has('fde_retry') ? { youtubeRetry: true } : {})
  }));
}

test('the dispatch cron syncs the source registry and queues every source that is due', async () => {
  await cron(platform, '0 */6 * * *');
  assertGolden('ingest/registry-sync', normalize(await rows(platform,
    `SELECT id, name, homepage, feed_url, api_url, fetch_mode, language, country, source_kind, content_type,
            default_pillar, source_tier, source_weight, min_fde_score, priority, poll_interval_minutes,
            allowed_fetch, parser_version, collection_stream, semantic_policy, daily_item_cap, chapter_targets
     FROM sources ORDER BY id`)));
  assertGolden('ingest/dispatch-queued', platform.queued.splice(0));
});

test('a first run gates, reviews and publishes each source', async () => {
  platform.setAi(semanticReview({ failing: true }));
  const outcomes: Record<string, string> = {};
  for (const id of COLLECTED) outcomes[id] = await collect(platform, id);
  assertGolden('ingest/first-run', normalize({
    outcomes, requests: requestsMade(), reviews: platform.aiCalls.splice(0).length, ...await pipelineState(COLLECTED)
  }));
});

test('a second run skips what is known, updates what changed and reviews what was parked', async () => {
  platform.setAi(semanticReview());
  responses.set('openai-news:feed', { body: secondRun.openaiNews, headers: { etag: 'W/"openai-2"' } });
  // The YouTube feed is down: the channel page stands in, with a template summary and an approximate date.
  responses.set('youtube-openai:feed', { status: 404 });
  responses.set('youtube-openai:videos', { body: secondRun.youtubeChannelPage, headers: { etag: 'W/"channel-page"' } });
  const sources = ['openai-news', 'langchain-blog', 'youtube-openai'];
  const outcomes: Record<string, string> = {};
  for (const id of sources) outcomes[id] = await collect(platform, id);
  assertGolden('ingest/second-run', normalize({
    outcomes, requests: requestsMade(), reviews: platform.aiCalls.splice(0).length, ...await pipelineState(sources)
  }));
});

test('an unchanged feed answers 304 and is recorded as not modified', async () => {
  responses.set('openai-news:feed', { status: 304 });
  const outcome = await collect(platform, 'openai-news');
  assertGolden('ingest/not-modified', normalize({
    outcome, requests: requestsMade(),
    lastRun: (await rows(platform, "SELECT status, discovered_count, unique_count FROM fetch_runs WHERE source_id = 'openai-news' ORDER BY rowid DESC LIMIT 1"))[0],
    source: (await rows(platform, "SELECT etag, last_modified, consecutive_failures FROM sources WHERE id = 'openai-news'"))[0]
  }));
});

test('failures retry in the Queue, then count once and back off', async () => {
  const failureState = async (id: string) => (await rows(platform,
    `SELECT id, consecutive_failures,
            CAST(ROUND((julianday(backoff_until) - julianday(last_error_at)) * 86400) AS INTEGER) AS backoff_seconds,
            (SELECT COUNT(*) FROM fetch_runs WHERE source_id = sources.id AND status = 'error') AS error_runs,
            (SELECT error_message FROM fetch_runs WHERE source_id = sources.id AND status = 'error' ORDER BY rowid DESC LIMIT 1) AS last_error
     FROM sources WHERE id = ?`, id))[0];
  const steps: unknown[] = [];
  const step = async (label: string, id: string, attempts: number) => {
    steps.push({ label, outcome: await collect(platform, id, attempts), ...await failureState(id) });
  };

  responses.set('palantir-blog:feed', { status: 500 });
  await step('5xx, first delivery: the Queue will retry, nothing is recorded', 'palantir-blog', 1);
  await step('5xx, last delivery: one failed run', 'palantir-blog', 4);
  responses.set('palantir-blog:feed', { status: 403 });
  await step('403, second failed run: still retried', 'palantir-blog', 4);
  await step('403, third failed run: manual review, seven days', 'palantir-blog', 1);
  responses.set('databricks-blog:feed', { status: 429, headers: { 'retry-after': '120' } });
  await step('429 with Retry-After: deferred, not retried', 'databricks-blog', 1);
  responses.set('arxiv-fde-research:feed', { status: 429 });
  await step('arXiv 429: at least six hours', 'arxiv-fde-research', 1);
  responses.set('youtube-anthropic:feed', { status: 404 });
  responses.set('youtube-anthropic:videos', { status: 404 });
  await step('YouTube feed and channel page both 404: deferred six hours', 'youtube-anthropic', 1);
  responses.set('azure-blog:feed', { status: 401 });
  await step('401: permanent at once', 'azure-blog', 1);

  assertGolden('ingest/failures', normalize({ steps, requests: requestsMade() }));
});

test('backfill queues pages and fetches them without cache validators', async () => {
  platform.queued.splice(0);
  const unauthorized = await api(platform, 'POST', '/api/ingest/backfill', { body: {} });
  const tooEarly = await api(platform, 'POST', '/api/ingest/backfill', { ...asOperator, body: { since: '2026-01-01' } });
  const accepted = await api(platform, 'POST', '/api/ingest/backfill', {
    ...asOperator, body: { since: '2026-06-01', sourceIds: ['openai-news', 'qiita-fde', 'arxiv-fde-research', 'cyberagent-ai'], pages: [1, 2, 99] }
  });
  const queued = platform.queued.splice(0);

  responses.set('openai-news:feed', { body: secondRun.openaiNews });
  responses.set('arxiv-fde-research:backfill', { body: '<feed xmlns="http://www.w3.org/2005/Atom"></feed>' });
  responses.set('cyberagent-ai:feed', { body: '<rss><channel></channel></rss>' });
  platform.fetched.splice(0);
  const outcomes: Record<string, string> = {};
  for (const message of queued as Array<{ sourceIds: string[]; page: number }>) {
    outcomes[`${message.sourceIds[0]} page ${message.page}`] = await deliver(platform, message);
  }
  const urls = platform.fetched.map((request) => decodeURIComponent(request.url));
  assertGolden('ingest/backfill', normalize({
    unauthorized: { status: unauthorized.status, body: unauthorized.body },
    tooEarly: { status: tooEarly.status, body: tooEarly.body },
    accepted: { status: accepted.status, body: accepted.body },
    queued, outcomes, urls, requests: requestsMade(),
    runs: await rows(platform,
      `SELECT source_id, status, discovered_count, unique_count, ingest_mode, backfill_page FROM fetch_runs
       WHERE ingest_mode = 'backfill' ORDER BY rowid`)
  }));
});

test('a manual dispatch clears cache validators and queues the named sources', async () => {
  platform.queued.splice(0);
  const unauthorized = await api(platform, 'POST', '/api/ingest/dispatch', { body: {} });
  const named = await api(platform, 'POST', '/api/ingest/dispatch', { ...asOperator, body: { sourceIds: ['openai-news'] } });
  const validators = (await rows(platform, "SELECT etag, last_modified FROM sources WHERE id = 'openai-news'"))[0];
  const namedQueue = platform.queued.splice(0);
  const all = await api(platform, 'POST', '/api/ingest/dispatch', { ...asOperator, body: {} });
  assertGolden('ingest/manual-dispatch', {
    unauthorized: { status: unauthorized.status, body: unauthorized.body },
    named: { status: named.status, body: named.body }, validators, namedQueue,
    all: { status: all.status, body: all.body }, allQueued: platform.queued.splice(0).length
  });
});

test('the public API serves the collected articles', async () => {
  // The list is ordered by first collection time, which is the same second for a whole test run;
  // spread it out so the order is the order of publication.
  await platform.env.DB.prepare('UPDATE articles SET first_seen_at = published_at, discovered_at = published_at').run();
  const acme = (await rows(platform, "SELECT id FROM articles WHERE canonical_url = 'https://openai.com/news/acme-bank'"))[0].id as string;
  const read = async (path: string) => {
    const response = await api(platform, 'GET', path);
    return { status: response.status, cacheControl: response.headers.get('cache-control'), body: response.body };
  };
  const titles = async (path: string) => {
    const response = await api(platform, 'GET', path);
    const body = response.body as { articles: Array<{ title: string }>; pagination: unknown };
    return { status: response.status, pagination: body.pagination, titles: body.articles.map((article) => article.title) };
  };
  assertGolden('public/reads', normalize({
    list: await read('/api/articles?pageSize=3'),
    single: await read(`/api/articles/${acme}`),
    missing: await read('/api/articles/00000000-0000-0000-0000-000000000000'),
    invalidId: await read('/api/articles/not_valid!'),
    overview: await read('/api/overview'),
    coverage: await read('/api/coverage'),
    filters: {
      default: await titles('/api/articles?pageSize=25'),
      page2: await titles('/api/articles?pageSize=2&page=2'),
      pageSizeCapped: (await titles('/api/articles?pageSize=500')).pagination,
      research: await titles('/api/articles?channel=research'),
      career: await titles('/api/articles?channel=career'),
      japan: await titles('/api/articles?region=Japan'),
      global: await titles('/api/articles?region=Global&pageSize=25'),
      pillarDeploy: await titles('/api/articles?pillar=Deploy&pageSize=25'),
      p0: await titles('/api/articles?priority=P0'),
      layerIdentity: await titles('/api/articles?layer=Identity&pageSize=25'),
      chapter: await titles('/api/articles?chapter=deploy.observability'),
      chapterIgnoresChannel: await titles('/api/articles?chapter=organization.talent'),
      searchEnglish: await titles('/api/articles?q=Acme%20Bank'),
      searchJapanese: await titles('/api/articles?q=%E5%95%8F%E3%81%84%E5%90%88%E3%82%8F%E3%81%9B'),
      searchNothing: await titles('/api/articles?q=zzzzqqqq'),
      sortPriority: await titles('/api/articles?sort=priority&pageSize=25'),
      sortPublished: await titles('/api/articles?sort=published&pageSize=25'),
      sortUnknown: await titles('/api/articles?sort=sideways&pageSize=3')
    }
  }));
});

test('collection status is for the operator and reports sources, runs and quality', async () => {
  const anonymous = await api(platform, 'GET', '/api/ingest/status');
  const operator = await api(platform, 'GET', '/api/ingest/status', asOperator);
  const body = operator.body as { sources: unknown[]; runs: unknown[]; candidates: unknown[]; quality: unknown[] };
  assertGolden('ingest/status', normalize({
    anonymous: { status: anonymous.status, body: anonymous.body },
    operator: {
      status: operator.status, cacheControl: operator.headers.get('cache-control'),
      sources: body.sources.length, firstSource: body.sources[0], runs: body.runs.slice(0, 3),
      candidates: body.candidates, quality: body.quality
    }
  }));
});
