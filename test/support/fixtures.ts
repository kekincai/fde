/**
 * Source responses and Workers AI answers for the contract tests. Dates are relative to now so the
 * age-dependent rules (public baseline, P0 within 14 days, novelty) see the same ages on every run.
 */
import { SEMANTIC_VETO_POLICY } from '../../worker/ingest/review.ts';
import { sourceRegistry } from '../../worker/ingest/sourceRegistry.ts';
import type { AiCall, TestPlatform } from './platform.ts';

const DAY_MS = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);

type FeedItem = { title: string; link: string; summary: string; date: Date; guid?: string };

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function rss(items: FeedItem[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>fixture</title>${items.map((item) =>
    `<item><title>${escapeXml(item.title)}</title><link>${item.link}</link><guid>${item.guid ?? item.link}</guid>`
    + `<description>${escapeXml(item.summary)}</description><pubDate>${item.date.toUTCString()}</pubDate></item>`
  ).join('')}</channel></rss>`;
}

export function atomVideos(videos: Array<{ id: string; title: string; description: string; date: Date }>): string {
  return `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">${videos.map((video) =>
    `<entry><id>yt:video:${video.id}</id><title>${escapeXml(video.title)}</title>`
    + `<link rel="alternate" href="https://www.youtube.com/watch?v=${video.id}"/><published>${video.date.toISOString()}</published>`
    + `<media:group><media:description>${escapeXml(video.description)}</media:description></media:group></entry>`
  ).join('')}</feed>`;
}

export function youtubeChannelPage(videos: Array<{ id: string; title: string; label: string }>): string {
  return `<script>var ytInitialData = ${JSON.stringify({
    contents: videos.map((video) => ({
      lockupViewModel: {
        contentId: video.id,
        metadata: { lockupMetadataViewModel: {
          title: { content: video.title },
          metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: video.label } }] }] } }
        } }
      }
    }))
  })};</script>`;
}

// Oldest first: a later-processed item is then also the more recently published one.
const openaiNewsItems: FeedItem[] = [
  { title: 'Enterprise AI deployment guide for customer teams', link: 'https://openai.com/news/old-guide', summary: 'A guide to production rollout of ChatGPT Enterprise.', date: new Date('2026-05-01T00:00:00Z') },
  { title: 'Our new office opens in Paris', link: 'https://openai.com/news/paris-office', summary: 'We are opening a new office.', date: daysAgo(12) },
  { title: 'ChatGPT wallpaper giveaway for fans', link: 'https://openai.com/news/giveaway', summary: 'Win a wallpaper pack.', date: daysAgo(11) },
  { title: 'GPT model sets a new record on a reasoning benchmark', link: 'https://openai.com/news/benchmark', summary: 'The new model tops the leaderboard.', date: daysAgo(10) },
  { title: 'Lumen Retail pilots AI agents across enterprise workflows', link: 'https://openai.com/news/lumen-retail', summary: 'Lumen Retail started a pilot of AI agents for its store operations.', date: daysAgo(9) },
  { title: 'AI agent deployment for consumer gaming customers', link: 'https://openai.com/news/gaming', summary: 'A gaming studio adds an AI agent to its consumer app.', date: daysAgo(8) },
  { title: 'Harbor Logistics adopts generative AI for enterprise operations rollout', link: 'https://openai.com/news/harbor-logistics', summary: 'Harbor Logistics announced an enterprise rollout of generative AI.', date: daysAgo(7) },
  { title: 'Northwind deploys Claude agents with observability for enterprise customers', link: 'https://openai.com/news/northwind?utm_source=rss', summary: 'Northwind monitors agent telemetry in production and shares its rollout checklist.', date: daysAgo(6) },
  { title: 'AIERROR Contoso integrates Copilot agents into enterprise customer workflows', link: 'https://openai.com/news/contoso', summary: 'Contoso connected Copilot agents to its CRM through a connector.', date: daysAgo(5) },
  { title: 'How Acme Bank deploys ChatGPT Enterprise for customer support in production', link: 'https://openai.com/news/acme-bank', summary: 'Acme Bank rolled out an AI agent to 4,000 support staff with identity and permission controls, cutting response time by 40%.', date: daysAgo(4) },
  { title: 'Security advisory: critical vulnerability in the ChatGPT Enterprise connector integration', link: 'https://openai.com/news/security-advisory', summary: 'A vulnerability in the connector integration could expose enterprise data. Patched versions are available.', date: daysAgo(3) }
];

/** The second run: Contoso has left the feed, the advisory was edited, one story is new. */
const openaiNewsSecondRun: FeedItem[] = [
  ...openaiNewsItems.filter((item) => !item.title.startsWith('AIERROR')).map((item) => item.link.endsWith('/security-advisory')
    ? { ...item, summary: 'A vulnerability in the connector integration could expose enterprise data. Patched versions and a migration guide are available.' }
    : item),
  { title: 'Fabrikam rolls out an AI agent evaluation workflow for enterprise customers', link: 'https://openai.com/news/fabrikam', summary: 'Fabrikam added evals and guardrail checks before each production deployment.', date: daysAgo(1) }
];

const langchainItems: FeedItem[] = Array.from({ length: 50 }, (_, index) => ({
  title: `LangChain AI agent deployment pattern ${String(index + 1).padStart(2, '0')} for enterprise customers`,
  link: `https://blog.langchain.com/pattern-${index + 1}`,
  summary: `Pattern ${index + 1}: how an enterprise team moved an agent workflow into production.`,
  date: daysAgo(60 - index)
}));

const publickeyItems: FeedItem[] = [
  { title: '三井住友銀行、生成AIエージェントを本番導入　問い合わせ対応を40%短縮', link: 'https://www.publickey1.jp/blog/26/smbc-ai.html', summary: '三井住友銀行は顧客からの問い合わせ対応に生成AIエージェントを本番導入し、権限管理と監視の仕組みを整えたうえで応答時間を40%短縮したと発表した。', date: daysAgo(2) },
  { title: '新しいプログラミング言語の文法が話題に', link: 'https://www.publickey1.jp/blog/26/lang.html', summary: '言語仕様の変更点をまとめた。', date: daysAgo(2) }
];

const anthropicJobs = {
  jobs: [
    { id: 101, title: 'Forward Deployed Engineer, Applied AI', location: { name: 'Tokyo, Japan' }, absolute_url: 'https://job-boards.greenhouse.io/anthropic/jobs/101', updated_at: daysAgo(3).toISOString() },
    { id: 102, title: 'Recruiter', location: { name: 'San Francisco, CA' }, absolute_url: 'https://job-boards.greenhouse.io/anthropic/jobs/102', updated_at: daysAgo(3).toISOString() }
  ]
};

const qiitaItems = [
  { id: 'q1', title: '生成AIを顧客企業に本番導入したときの評価と運用の学び', body: 'FDEとして顧客の現場に入り、生成AIエージェントを本番導入した。評価の設計、権限、監視、運用の定着で学んだことをまとめる。', tags: [{ name: '生成AI' }, { name: 'FDE' }], url: 'https://qiita.com/example/items/q1', updated_at: daysAgo(2).toISOString() },
  { id: 'q2', title: '週末に作ったゲームの話', body: '趣味でゲームを作った。', tags: [{ name: 'game' }], url: 'https://qiita.com/example/items/q2', updated_at: daysAgo(2).toISOString() }
];

const youtubeVideo = { id: 'vid-agent-eval', title: 'Production AI agent evaluation for enterprise customers' };

const coePage = `<html><head><title>Establish an AI Center of Excellence</title>
<meta name="description" content="How an enterprise AI center of excellence standardizes governance, adoption and production deployment of AI agents.">
<meta property="article:published_time" content="${daysAgo(20).toISOString()}"></head><body><main>AI CoE</main></html>`;

export type SourceResponse = { status?: number; body?: string; headers?: Record<string, string> };

/** `<source id>:<surface>`, e.g. `openai-news:feed`. The `videos` surface is a YouTube channel's fallback page. */
export type SourceSurface = `${string}:${'feed' | 'api' | 'home' | 'backfill' | 'videos'}`;

/** What each source answers. A scenario replaces entries to change a source's behaviour. */
export function sourceResponses(): Map<SourceSurface, SourceResponse> {
  return new Map<SourceSurface, SourceResponse>([
    ['openai-news:feed', { body: rss(openaiNewsItems), headers: { etag: 'W/"openai-1"', 'last-modified': 'Mon, 21 Dec 2026 00:00:00 GMT' } }],
    ['langchain-blog:feed', { body: rss(langchainItems) }],
    ['publickey-ai:feed', { body: rss(publickeyItems) }],
    ['anthropic-careers:api', { body: JSON.stringify(anthropicJobs) }],
    ['qiita-fde:api', { body: JSON.stringify(qiitaItems) }],
    ['youtube-openai:feed', { body: atomVideos([{ ...youtubeVideo, description: 'How enterprise teams run evals and guardrails before a production rollout.', date: daysAgo(4) }]) }],
    ['microsoft-ai-coe:home', { body: coePage }]
  ]);
}

export const secondRun = {
  openaiNews: rss(openaiNewsSecondRun),
  youtubeChannelPage: youtubeChannelPage([{ ...youtubeVideo, label: '4 days ago' }])
};

const locate = (raw: string) => { const url = new URL(raw); return `${url.origin}${url.pathname}${url.searchParams.has('channel_id') ? `?${url.searchParams.get('channel_id')}` : ''}`; };

const surfaces = new Map<string, SourceSurface>(sourceRegistry.flatMap((source): Array<[string, SourceSurface]> => [
  ...(source.feedUrl ? [[locate(source.feedUrl), `${source.id}:feed`] as [string, SourceSurface]] : []),
  ...(source.apiUrl ? [[locate(source.apiUrl), `${source.id}:api`] as [string, SourceSurface]] : []),
  ...(source.backfillUrl ? [[locate(source.backfillUrl), `${source.id}:backfill`] as [string, SourceSurface]] : []),
  [locate(source.homepage), `${source.id}:home`],
  [locate(`${source.homepage.replace(/\/$/, '')}/videos`), `${source.id}:videos`]
]).reverse());

/** Which source surface a request went to, or the URL itself when it belongs to no source. */
export function surfaceOf(url: string): string {
  return surfaces.get(locate(url)) ?? url;
}

/** Answers the Worker's outbound requests from `responses`; a request without an entry fails the test. */
export function serveSources(platform: TestPlatform, responses: Map<SourceSurface, SourceResponse>): void {
  platform.setFetch((url) => {
    const entry = responses.get(surfaceOf(url.toString()) as SourceSurface);
    if (!entry) return undefined;
    return new Response(entry.status === 304 ? null : entry.body ?? '', { status: entry.status ?? 200, headers: entry.headers });
  });
}

/**
 * The semantic review as a table: the verdict depends only on words in the article's title, so each
 * fixture item states which path it exercises.
 */
export function semanticReview(options: { failing?: boolean } = {}): (call: AiCall) => Record<string, unknown> {
  return (call) => {
    const title = call.user.match(/^タイトル: (.*)$/m)?.[1] ?? '';
    if (options.failing && title.startsWith('AIERROR')) throw new Error('Workers AI is unavailable');
    if (call.system === SEMANTIC_VETO_POLICY) {
      return { consumerOrEntertainment: title.includes('gaming'), rankingMarketOrDeal: false, benchmarkOnly: false };
    }
    const langchainNumber = Number(title.match(/pattern (\d+)/)?.[1] ?? 0);
    return {
      evidenceJa: `「${title}」に具体的な導入内容がある`,
      // One LangChain pattern in ten is published, so 50 candidates leave only a few articles.
      decision: title.includes('Lumen Retail') || langchainNumber % 10 !== 0 ? 'reject' : 'publish',
      // 0–100 instead of 0–1 for one item: the Worker accepts both scales.
      confidence: title.includes('Harbor Logistics') ? 0.5 : title.includes('Acme Bank') ? 91 : 0.9,
      // Repeats the review instructions; the Worker must drop it rather than print it.
      whyItMattersJa: title.includes('Northwind')
        ? 'FDE が顧客の現場で AI を導入・運用するときに使える具体的な事実'
        : `${title.slice(0, 24)} の導入設計で権限と監視の決め方が変わる`,
      corePillar: title.includes('Security advisory') ? 'Govern' : title.includes('Forward Deployed') ? 'Organization' : 'Deploy',
      topics: ['Identity', 'Rollout'],
      signalType: '本番化・運用',
      relevanceScore: 80,
      actionabilityScore: 70,
      clientFitScore: 0.75,
      recommendedActionJa: '自社の検証環境で同じ構成を試す'
    };
  };
}
