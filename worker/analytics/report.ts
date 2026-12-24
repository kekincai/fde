/// <reference types="@cloudflare/workers-types" />

import type { AdminReport } from '../../shared/api';
import { visibleArticles } from '../articles/visibility';
import { FETCH_RUN_TOTALS, fetchSuccessRate } from '../ingest/runs';

/** One reader: the signed-in user if there is one, else the anonymous visitor hash. */
const visitor = (alias = '') => `CASE WHEN ${alias}user_id IS NOT NULL THEN ${alias}user_id ELSE ${alias}anonymous_id_hash END`;

/** Start of the JST day that is `?` (e.g. '-29 days') from today, as a UTC timestamp. */
const WINDOW_START = "datetime('now', ?, 'start of day', '-9 hours')";

const JST_HOUR = "CAST(strftime('%H', occurred_at, '+9 hours') AS INTEGER)";

/** The admin dashboard: reader activity over the last `days` JST days, inventory and collection health. */
/** One row of a report section, so each query below is typed by the contract it fills. */
type Row<Section extends keyof AdminReport> = NonNullable<AdminReport[Section]> extends Array<infer Item> ? Item : NonNullable<AdminReport[Section]>;

export async function readAdminReport(db: D1Database, days: number): Promise<AdminReport> {
  const currentStart = `-${days - 1} days`;
  const previousStart = `-${days * 2 - 1} days`;
  const [metrics, users, trend, popularArticles, sections, devices, referrers, timeBands, ingest, inventory, sourceHealth] = await Promise.all([
    db.prepare(
      `WITH bounds AS (
         SELECT ${WINDOW_START} AS current_start,
                ${WINDOW_START} AS previous_start
       )
       SELECT
        SUM(CASE WHEN occurred_at >= current_start AND event_name = 'page_view' THEN 1 ELSE 0 END) AS page_views,
        SUM(CASE WHEN occurred_at >= current_start AND event_name = 'article_open' THEN 1 ELSE 0 END) AS article_opens,
        SUM(CASE WHEN occurred_at >= current_start AND event_name = 'source_click' THEN 1 ELSE 0 END) AS source_clicks,
        COUNT(DISTINCT CASE WHEN occurred_at >= current_start THEN ${visitor()} END) AS visitors,
        SUM(CASE WHEN occurred_at < current_start AND event_name = 'page_view' THEN 1 ELSE 0 END) AS previous_page_views,
        COUNT(DISTINCT CASE WHEN occurred_at < current_start THEN ${visitor()} END) AS previous_visitors,
        MAX(CASE WHEN occurred_at >= current_start THEN occurred_at END) AS last_event_at
       FROM analytics_events, bounds WHERE occurred_at >= previous_start`
    ).bind(currentStart, previousStart).first<Row<'metrics'>>(),
    db.prepare(
      `SELECT COUNT(*) AS total_users,
        SUM(CASE WHEN created_at >= ${WINDOW_START} THEN 1 ELSE 0 END) AS new_users
       FROM users`
    ).bind(currentStart).first<Row<'users'>>(),
    db.prepare(
      `WITH RECURSIVE dates(day) AS (
         SELECT date('now', '+9 hours', ?)
         UNION ALL SELECT date(day, '+1 day') FROM dates WHERE day < date('now', '+9 hours')
       ), daily AS (
         SELECT date(occurred_at, '+9 hours') AS day,
           SUM(event_name = 'page_view') AS page_views,
           SUM(event_name = 'article_open') AS article_opens,
           SUM(event_name = 'source_click') AS source_clicks,
           COUNT(DISTINCT ${visitor()}) AS visitors
         FROM analytics_events WHERE occurred_at >= ${WINDOW_START}
         GROUP BY date(occurred_at, '+9 hours')
       )
       SELECT dates.day, COALESCE(page_views, 0) AS page_views,
         COALESCE(article_opens, 0) AS article_opens, COALESCE(source_clicks, 0) AS source_clicks,
         COALESCE(visitors, 0) AS visitors
       FROM dates LEFT JOIN daily USING(day) ORDER BY dates.day`
    ).bind(currentStart, currentStart).all<Row<'trend'>>(),
    db.prepare(
      `SELECT a.id, a.title, s.name AS source_name,
        SUM(CASE WHEN e.event_name = 'article_open' THEN 1 ELSE 0 END) AS opens,
        SUM(CASE WHEN e.event_name = 'source_click' THEN 1 ELSE 0 END) AS source_clicks,
        SUM(CASE WHEN e.event_name = 'bookmark_save' THEN 1 ELSE 0 END) AS saves,
        COUNT(DISTINCT ${visitor('e.')}) AS readers
       FROM analytics_events e JOIN articles a ON a.id = e.article_id JOIN sources s ON s.id = a.source_id
       WHERE e.occurred_at >= ${WINDOW_START}
       GROUP BY a.id, a.title, s.name ORDER BY (opens + source_clicks + saves) DESC LIMIT 8`
    ).bind(currentStart).all<Row<'popularArticles'>>(),
    db.prepare(
      `SELECT section, COUNT(*) AS views,
        COUNT(DISTINCT ${visitor()}) AS visitors
       FROM analytics_events
       WHERE event_name IN ('page_view', 'section_view') AND occurred_at >= ${WINDOW_START} AND section != ''
       GROUP BY section ORDER BY views DESC`
    ).bind(currentStart).all<Row<'sections'>>(),
    db.prepare(
      `SELECT device_type, COUNT(*) AS views,
        COUNT(DISTINCT ${visitor()}) AS visitors
       FROM analytics_events
       WHERE event_name = 'page_view' AND occurred_at >= ${WINDOW_START}
       GROUP BY device_type ORDER BY views DESC`
    ).bind(currentStart).all<Row<'devices'>>(),
    db.prepare(
      `SELECT CASE
         WHEN json_extract(metadata, '$.referrerHost') = 'direct' THEN 'direct'
         WHEN json_extract(metadata, '$.referrerHost') = 'self' THEN 'self'
         WHEN COALESCE(json_extract(metadata, '$.referrerHost'), '') = '' THEN 'unknown'
         ELSE json_extract(metadata, '$.referrerHost') END AS referrer,
        COUNT(*) AS views,
        COUNT(DISTINCT ${visitor()}) AS visitors
       FROM analytics_events
       WHERE event_name = 'page_view' AND occurred_at >= ${WINDOW_START}
       GROUP BY referrer ORDER BY views DESC LIMIT 8`
    ).bind(currentStart).all<Row<'referrers'>>(),
    db.prepare(
      `SELECT CASE
         WHEN ${JST_HOUR} < 6 THEN '0–5時'
         WHEN ${JST_HOUR} < 12 THEN '6–11時'
         WHEN ${JST_HOUR} < 18 THEN '12–17時'
         ELSE '18–23時' END AS time_band,
        COUNT(*) AS views,
        COUNT(DISTINCT ${visitor()}) AS visitors
       FROM analytics_events
       WHERE event_name = 'page_view' AND occurred_at >= ${WINDOW_START}
       GROUP BY time_band ORDER BY MIN(${JST_HOUR})`
    ).bind(currentStart).all<Row<'timeBands'>>(),
    db.prepare(
      `SELECT ${FETCH_RUN_TOTALS},
        SUM(unique_count) AS new_articles
       FROM fetch_runs WHERE datetime(started_at) >= ${WINDOW_START}`
    ).bind(currentStart).first<{ runs?: number; successful_runs?: number; failed_runs?: number; new_articles?: number }>(),
    db.prepare(
      `SELECT
        SUM(${visibleArticles()}) AS published_articles,
        SUM(status = 'suppressed') AS suppressed_articles,
        COUNT(DISTINCT CASE WHEN ${visibleArticles()} THEN source_id END) AS active_sources,
        MAX(CASE WHEN ${visibleArticles()} THEN created_at END) AS latest_article_at
       FROM articles`
    ).first<Row<'inventory'>>(),
    db.prepare(
      `SELECT id, name, last_success_at, consecutive_failures
       FROM sources WHERE allowed_fetch = 1
       ORDER BY consecutive_failures DESC, COALESCE(last_success_at, '') ASC, name LIMIT 12`
    ).all<Row<'sourceHealth'>>()
  ]);
  const { runs: ingestRuns = 0, ...ingestTotals } = ingest ?? {};
  return {
    days, metrics, users, trend: trend.results, popularArticles: popularArticles.results,
    sections: sections.results, devices: devices.results, referrers: referrers.results,
    timeBands: timeBands.results, inventory,
    ingest: { ...ingestTotals, successRate: fetchSuccessRate(Number(ingestRuns), Number(ingestTotals.successful_runs ?? 0)) },
    sourceHealth: sourceHealth.results
  };
}
