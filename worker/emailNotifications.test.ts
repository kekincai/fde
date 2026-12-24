import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { DAILY_DIGEST_CRON, digestWindow, INGEST_DISPATCH_CRON, INGEST_HEALTH_CRON, renderConfigurationTest, renderDailyDigest, renderFailureEmail, sourceIssue, type SourceHealth } from './emailNotifications.ts';

const healthySource: SourceHealth = {
  id: 'source-1', name: '公式 <Source>', homepage: 'https://example.com/?a=1&b=2',
  poll_interval_minutes: 360, last_success_at: '2026-08-24T08:00:00.000Z',
  last_error_at: null, consecutive_failures: 0, backoff_until: null, created_at: '2026-08-01T00:00:00.000Z'
};

test('日報の窓は直前24時間で、日付は JST', () => {
  assert.deepEqual(digestWindow(new Date('2026-08-24T09:30:00.000Z')), {
    day: '2026-08-24', start: '2026-08-23T09:30:00.000Z', end: '2026-08-24T09:30:00.000Z'
  });
});

test('連続する日報の窓は隙間なくつながる', () => {
  const yesterday = digestWindow(new Date('2026-08-23T09:30:00.000Z'));
  const today = digestWindow(new Date('2026-08-24T09:30:00.000Z'));
  assert.equal(today.start, yesterday.end);
});

test('3回連続失敗を異常と判定する', () => {
  const issue = sourceIssue({ ...healthySource, consecutive_failures: 3, last_error_at: '2026-08-24T09:00:00.000Z' }, new Date('2026-08-24T09:30:00.000Z'));
  assert.equal(issue?.reason, 'consecutive_failures');
  assert.match(issue?.detail ?? '', /3回連続/);
});

test('取得周期内の Source は正常と判定する', () => {
  assert.equal(sourceIssue(healthySource, new Date('2026-08-24T09:30:00.000Z')), null);
});

test('長期 backoff は1回目でも手動確認対象にする', () => {
  const issue = sourceIssue({
    ...healthySource, consecutive_failures: 1, last_error_at: '2026-08-24T09:00:00.000Z',
    backoff_until: '2026-08-31T09:00:00.000Z'
  }, new Date('2026-08-24T09:30:00.000Z'));
  assert.equal(issue?.reason, 'manual_review');
});

test('メール本文で外部コンテンツを HTML escape する', () => {
  const issue = sourceIssue({ ...healthySource, consecutive_failures: 3 }, new Date('2026-08-24T09:30:00.000Z'))!;
  const email = renderFailureEmail([issue], new Date('2026-08-24T09:30:00.000Z'));
  assert.match(email.html, /公式 &lt;Source&gt;/);
  assert.match(email.html, /a=1&amp;b=2/);
  assert.doesNotMatch(email.html, /公式 <Source>/);
});

test('メールはサイトと同じカラートークンとテーブルレイアウトを使う', () => {
  const email = renderConfigurationTest(new Date('2026-08-24T09:30:00.000Z'));
  assert.match(email.html, /#10203d/);
  assert.match(email.html, /#2059dc/);
  assert.match(email.html, /#d8e0eb/);
  assert.match(email.html, /role="presentation"/);
  assert.doesNotMatch(email.html, /#0f2925|#087f68|#f4f1ea/);
});

test('日報は優先度・要約・取得健康度を含む', () => {
  const email = renderDailyDigest('2026-08-24', [{
    title: 'AI導入の実務', canonical_url: 'https://example.com/article', source_name: 'Example',
    core_pillar: 'Deploy', priority_level: 'P1', summary_ja: '現場導入の要点です。', summary: '',
    why_it_matters: '', recommended_action: '今週検証する', published_at: '2026-08-24T08:00:00.000Z'
  }], 1, { runs: 10, successful_runs: 9, failed_runs: 1, new_articles: 1 }, 60, 1);
  assert.match(email.subject, /新着 1件/);
  assert.match(email.html, /FETCH SUCCESS/);
  assert.match(email.html, />90%</);
  assert.match(email.html, /現場導入の要点/);
  assert.match(email.html, /background:#edf3ff/);
  assert.match(email.text, /AI導入の実務/);
});

test('every cron wrangler.toml schedules is one the scheduled handler dispatches on', () => {
  const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  const crons = JSON.parse(toml.match(/^crons\s*=\s*(\[.*\])$/m)?.[1] ?? '[]') as string[];
  const handled = [DAILY_DIGEST_CRON, INGEST_DISPATCH_CRON, INGEST_HEALTH_CRON];
  assert.deepEqual(crons.filter((cron) => !handled.includes(cron)), []);
  // Collection and its health check must always be scheduled. The daily digest is
  // optional: its schedule was switched off on 2026-12-03 and the handler stays for
  // the manual test send (`POST /api/ingest/email/test`).
  for (const required of [INGEST_DISPATCH_CRON, INGEST_HEALTH_CRON]) assert.ok(crons.includes(required), required);
});
