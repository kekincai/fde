/**
 * Everything behind a session, a token or a same-origin check: accounts, bookmarks, analytics,
 * the admin dashboard, operator endpoints and notification emails. The recorded behaviour lives in
 * test/contract/golden/; a refactor must leave it unchanged.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { api, asOperator, collect, cron, rows } from '../support/driver.ts';
import { semanticReview, serveSources, sourceResponses } from '../support/fixtures.ts';
import { assertGolden, createNormalizer } from '../support/golden.ts';
import { createTestPlatform, createUser, EMAIL_TEST_TOKEN, type TestPlatform } from '../support/platform.ts';

let platform: TestPlatform;
let reader: { id: string; cookie: string };
let admin: { id: string; cookie: string };
let articleId: string;
const normalize = createNormalizer();
const responses = sourceResponses();
const brief = (response: { status: number; body: unknown }) => ({ status: response.status, body: response.body });

before(async () => {
  platform = await createTestPlatform();
  serveSources(platform, responses);
  platform.setAi(semanticReview());
  await cron(platform, '0 */6 * * *');
  await collect(platform, 'openai-news');
  await collect(platform, 'publickey-ai');
  await platform.env.DB.prepare('UPDATE articles SET first_seen_at = published_at, discovered_at = published_at').run();
  platform.fetched.splice(0);
  platform.queued.splice(0);
  reader = await createUser(platform.env, '読者');
  admin = await createUser(platform.env, '管理者', 'admin');
  articleId = (await rows(platform, "SELECT id FROM articles WHERE canonical_url = 'https://openai.com/news/acme-bank'"))[0].id as string;
});
after(() => platform.dispose());

test('health reports the deployed version and static assets are served outside /api', async () => {
  const health = await api(platform, 'GET', '/api/health');
  const page = await api(platform, 'GET', '/');
  assertGolden('account/health', normalize({ health: brief(health), page: brief(page) }));
});

test('state-changing endpoints refuse requests without a same-origin Origin header', async () => {
  const refused: Record<string, unknown> = {};
  for (const [method, path] of [
    ['POST', '/api/auth/passkey/register/options'], ['POST', '/api/auth/passkey/register/verify'],
    ['POST', '/api/auth/passkey/login/options'], ['POST', '/api/auth/passkey/login/verify'],
    ['POST', '/api/auth/logout'], ['DELETE', '/api/auth/sessions/any'],
    ['PUT', `/api/bookmarks/${articleId}`], ['DELETE', `/api/bookmarks/${articleId}`], ['POST', '/api/analytics/events']
  ]) refused[`${method} ${path.replace(articleId, ':id')}`] = brief(await api(platform, method, path, { cookie: reader.cookie, body: {} }));
  assertGolden('account/same-origin', refused);
});

test('passkey flows validate input, expire and rate-limit', async () => {
  const noName = await api(platform, 'POST', '/api/auth/passkey/register/options', { sameOrigin: true, body: {}, ip: '10.0.0.1' });
  const options = await api(platform, 'POST', '/api/auth/passkey/register/options', { sameOrigin: true, body: { displayName: '  新しい <b>読者</b>  ' }, ip: '10.0.0.1' });
  const optionsBody = options.body as { flowId: string; challengeStore: string; options: { rp: unknown; user: { name: string; displayName: string }; pubKeyCredParams: unknown; authenticatorSelection: unknown; attestation: string } };
  const stored = await rows(platform, 'SELECT kind, display_name FROM auth_challenges WHERE id = ?', optionsBody.flowId);
  const loginOptions = await api(platform, 'POST', '/api/auth/passkey/login/options', { sameOrigin: true, body: {}, ip: '10.0.0.1' });
  const loginBody = loginOptions.body as { options: { rpId: string; userVerification: string } };
  const registerMissing = await api(platform, 'POST', '/api/auth/passkey/register/verify', { sameOrigin: true, body: {}, ip: '10.0.0.1' });
  const registerExpired = await api(platform, 'POST', '/api/auth/passkey/register/verify', { sameOrigin: true, body: { flowId: 'unknown', response: { id: 'x' } }, ip: '10.0.0.1' });
  const loginMissing = await api(platform, 'POST', '/api/auth/passkey/login/verify', { sameOrigin: true, body: {}, ip: '10.0.0.1' });
  const loginExpired = await api(platform, 'POST', '/api/auth/passkey/login/verify', { sameOrigin: true, body: { flowId: 'unknown', response: { id: 'x' } }, ip: '10.0.0.1' });
  const attempts: number[] = [];
  for (let attempt = 0; attempt < 11; attempt += 1) {
    attempts.push((await api(platform, 'POST', '/api/auth/passkey/login/options', { sameOrigin: true, body: {}, ip: '10.0.0.2' })).status);
  }
  const limited = await api(platform, 'POST', '/api/auth/passkey/login/options', { sameOrigin: true, body: {}, ip: '10.0.0.2' });
  assertGolden('account/passkey', normalize({
    noName: brief(noName),
    options: {
      status: options.status, challengeStore: optionsBody.challengeStore, rp: optionsBody.options.rp,
      userName: optionsBody.options.user.name, userDisplayName: optionsBody.options.user.displayName,
      pubKeyCredParams: optionsBody.options.pubKeyCredParams, authenticatorSelection: optionsBody.options.authenticatorSelection,
      attestation: optionsBody.options.attestation, stored
    },
    loginOptions: { status: loginOptions.status, rpId: loginBody.options.rpId, userVerification: loginBody.options.userVerification },
    registerMissing: brief(registerMissing), registerExpired: brief(registerExpired),
    loginMissing: brief(loginMissing), loginExpired: brief(loginExpired),
    attempts, limited: brief(limited)
  }));
});

test('a session identifies the reader, lists its devices and can be ended', async () => {
  const anonymous = await api(platform, 'GET', '/api/auth/me');
  const me = await api(platform, 'GET', '/api/auth/me', { cookie: reader.cookie });
  const adminMe = await api(platform, 'GET', '/api/auth/me', { cookie: admin.cookie });
  const sessionsAnonymous = await api(platform, 'GET', '/api/auth/sessions');
  const sessions = await api(platform, 'GET', '/api/auth/sessions', { cookie: reader.cookie });
  const unknownSession = await api(platform, 'DELETE', '/api/auth/sessions/unknown', { cookie: reader.cookie, sameOrigin: true });

  const other = await createUser(platform.env, '退出する人');
  const otherSession = (await rows(platform, 'SELECT id FROM user_sessions WHERE user_id = ?', other.id))[0].id as string;
  const notMine = await api(platform, 'DELETE', `/api/auth/sessions/${otherSession}`, { cookie: reader.cookie, sameOrigin: true });
  const endOwn = await api(platform, 'DELETE', `/api/auth/sessions/${otherSession}`, { cookie: other.cookie, sameOrigin: true });
  const afterEnd = await api(platform, 'GET', '/api/auth/me', { cookie: other.cookie });

  const leaving = await createUser(platform.env, 'ログアウトする人');
  const logout = await api(platform, 'POST', '/api/auth/logout', { cookie: leaving.cookie, sameOrigin: true });
  const afterLogout = await api(platform, 'GET', '/api/auth/me', { cookie: leaving.cookie });

  assertGolden('account/sessions', normalize({
    anonymous: brief(anonymous), me: brief(me), adminMe: brief(adminMe),
    sessionsAnonymous: brief(sessionsAnonymous), sessions: brief(sessions), unknownSession: brief(unknownSession),
    notMine: brief(notMine), endOwn: { ...brief(endOwn), setCookie: endOwn.headers.get('set-cookie') }, afterEnd: brief(afterEnd),
    logout: { ...brief(logout), setCookie: logout.headers.get('set-cookie') }, afterLogout: brief(afterLogout)
  }));
});

test('bookmarks save visible articles once and list them with the article filters', async () => {
  const asReader = { cookie: reader.cookie, sameOrigin: true };
  const anonymousList = await api(platform, 'GET', '/api/bookmarks');
  const anonymousSave = await api(platform, 'PUT', `/api/bookmarks/${articleId}`, { sameOrigin: true });
  const unknown = await api(platform, 'PUT', '/api/bookmarks/unknown-article', asReader);
  const save = await api(platform, 'PUT', `/api/bookmarks/${articleId}`, asReader);
  const saveAgain = await api(platform, 'PUT', `/api/bookmarks/${articleId}`, asReader);
  const japanese = (await rows(platform, "SELECT id FROM articles WHERE source_id = 'publickey-ai'"))[0].id as string;
  // Bookmark times have one-second resolution; without a gap the newest-first order of two saves is arbitrary.
  await platform.env.DB.prepare("UPDATE user_bookmarks SET created_at = datetime('now', '-1 minute') WHERE article_id = ?").bind(articleId).run();
  await api(platform, 'PUT', `/api/bookmarks/${japanese}`, asReader);
  const me = await api(platform, 'GET', '/api/auth/me', { cookie: reader.cookie });
  const titles = async (query: string) => {
    const response = await api(platform, 'GET', `/api/bookmarks${query}`, { cookie: reader.cookie });
    const body = response.body as { articles: Array<{ title: string }>; pagination: unknown };
    return { status: response.status, pagination: body.pagination, titles: body.articles.map((article) => article.title) };
  };
  const lists = {
    all: await titles(''), japan: await titles('?region=Japan'), search: await titles('?q=Acme'),
    pillar: await titles('?pillar=Organization'), priority: await titles('?priority=P1&sort=priority'),
    layer: await titles('?layer=Identity'), chapter: await titles('?chapter=deploy.identity'), paged: await titles('?pageSize=1&page=2')
  };
  const full = await api(platform, 'GET', '/api/bookmarks?pageSize=1&q=Acme', { cookie: reader.cookie });
  // A saved article that is later taken down leaves the list.
  await platform.env.DB.prepare("UPDATE articles SET status = 'suppressed' WHERE id = ?").bind(japanese).run();
  const afterSuppression = await titles('');
  await platform.env.DB.prepare("UPDATE articles SET status = 'published' WHERE id = ?").bind(japanese).run();
  const remove = await api(platform, 'DELETE', `/api/bookmarks/${articleId}`, asReader);
  const removeAgain = await api(platform, 'DELETE', `/api/bookmarks/${articleId}`, asReader);
  const events = await rows(platform,
    "SELECT event_name, user_id, article_id, section FROM analytics_events WHERE event_name LIKE 'bookmark_%' ORDER BY rowid");
  assertGolden('account/bookmarks', normalize({
    anonymousList: brief(anonymousList), anonymousSave: brief(anonymousSave), unknown: brief(unknown),
    save: brief(save), saveAgain: brief(saveAgain), me: brief(me), lists, full: brief(full), afterSuppression,
    remove: brief(remove), removeAgain: brief(removeAgain), events
  }));
});

test('analytics accepts only known public events, bounded and rate-limited', async () => {
  const send = (body: unknown, options: { cookie?: string; ip?: string; rawBody?: string } = {}) =>
    api(platform, 'POST', '/api/analytics/events', { sameOrigin: true, ip: options.ip ?? '10.1.0.1', cookie: options.cookie, ...(options.rawBody === undefined ? { body } : { rawBody: options.rawBody }) });
  const pageView = await send({ eventName: 'page_view', section: 'action', visitorId: 'visitor-1', sessionId: 'session-1', deviceType: 'mobile', referrerHost: 'news.example.com' });
  const articleOpen = await send({ eventName: 'article_open', section: 'japan', articleId, visitorId: 'visitor-1', sessionId: 'session-1', deviceType: 'tablet', referrerHost: 'ignored.example.com' }, { cookie: reader.cookie });
  const sourceClick = await send({ eventName: 'source_click', section: 'not-a-section', articleId, visitorId: 'visitor-2', deviceType: 'watch', referrerHost: 'bad host!' });
  const privateEvent = await send({ eventName: 'bookmark_save', section: 'saved' });
  const notAnObject = await send(undefined, { rawBody: '[1, 2]' });
  const notJson = await send(undefined, { rawBody: '{' });
  const tooLarge = await send(undefined, { rawBody: JSON.stringify({ eventName: 'page_view', visitorId: 'x'.repeat(5_000) }) });
  const statuses: number[] = [];
  for (let attempt = 0; attempt < 121; attempt += 1) statuses.push((await send({ eventName: 'section_view', section: 'research' }, { ip: '10.1.0.9' })).status);
  const events = await rows(platform,
    `SELECT event_name, user_id, anonymous_id_hash, article_id, section, device_type, metadata
     FROM analytics_events WHERE event_name NOT LIKE 'bookmark_%' AND NOT (event_name = 'section_view' AND section = 'research') ORDER BY rowid`);
  assertGolden('account/analytics-events', normalize({
    pageView: brief(pageView), articleOpen: brief(articleOpen), sourceClick: brief(sourceClick), privateEvent: brief(privateEvent),
    notAnObject: brief(notAnObject), notJson: brief(notJson), tooLarge: brief(tooLarge),
    accepted: statuses.filter((status) => status === 200).length, limited: statuses.filter((status) => status === 429).length, events
  }));
});

test('the admin dashboard is for admins and aggregates usage, collection and source health', async () => {
  const anonymous = await api(platform, 'GET', '/api/admin/analytics');
  const member = await api(platform, 'GET', '/api/admin/analytics', { cookie: reader.cookie });
  const week = await api(platform, 'GET', '/api/admin/analytics?days=7', { cookie: admin.cookie });
  const fallbackDays = await api(platform, 'GET', '/api/admin/analytics?days=12', { cookie: admin.cookie });
  const status = await api(platform, 'GET', '/api/ingest/status', { cookie: admin.cookie });
  const memberStatus = await api(platform, 'GET', '/api/ingest/status', { cookie: reader.cookie });
  // The time band is the hour this test runs at: check it against the clock, then keep it out of the recording.
  const jstHour = (at: number) => (new Date(at).getUTCHours() + 9) % 24;
  const bandOf = (hour: number): string => hour < 6 ? '0–5時' : hour < 12 ? '6–11時' : hour < 18 ? '12–17時' : '18–23時';
  const sinceTheEvents = [Date.now(), Date.now() - 60_000].map((at) => bandOf(jstHour(at)));
  for (const band of (week.body as { timeBands: Array<{ time_band: string }> }).timeBands) {
    assert.ok(sinceTheEvents.includes(band.time_band), `events recorded just now are in ${band.time_band}`);
    band.time_band = '<time band>';
  }
  assertGolden('account/admin-analytics', normalize({
    anonymous: brief(anonymous), member: brief(member), week: brief(week),
    fallbackDays: (fallbackDays.body as { days: number; trend: unknown[] }).days,
    fallbackTrendDays: (fallbackDays.body as { trend: unknown[] }).trend.length,
    statusAsAdmin: status.status, statusAsMember: brief(memberStatus)
  }));
});

test('notification emails: connection test, daily digest, failure alert with cooldown', async () => {
  const sent = () => platform.fetched.splice(0).map((request) => {
    const body = JSON.parse(request.body ?? '{}') as { from: string; to: string[]; subject: string; text: string; html: string };
    assert.ok(body.html.startsWith('<!doctype html>'));
    return {
      url: request.url, authorization: request.headers.authorization, idempotencyKey: request.headers['idempotency-key'],
      from: body.from, to: body.to, subject: body.subject, text: body.text
    };
  });
  platform.setFetch((url) => url.hostname === 'api.resend.com' ? Response.json({ id: 'email-1' }) : undefined);
  const asMailTester = { bearer: EMAIL_TEST_TOKEN };

  const unauthorized = await api(platform, 'POST', '/api/ingest/email/test', { body: {} });
  const wrongToken = await api(platform, 'POST', '/api/ingest/email/test', { ...asOperator, body: {} });
  const unconfigured = await api(platform, 'POST', '/api/ingest/email/test', { ...asMailTester, body: {} });
  platform.env.RESEND_API_KEY = 'resend-key';
  platform.env.RESEND_TO = 'owner@example.com';
  const connection = await api(platform, 'POST', '/api/ingest/email/test', { ...asMailTester, body: {} });
  const connectionMail = sent();
  // The digest covers articles first collected in the last 24 hours.
  await platform.env.DB.prepare("UPDATE articles SET first_seen_at = ? WHERE source_id = 'publickey-ai' OR canonical_url LIKE '%security-advisory'")
    .bind(new Date(Date.now() - 3_600_000).toISOString()).run();
  const daily = await api(platform, 'POST', '/api/ingest/email/test', { ...asMailTester, body: { kind: 'daily' } });
  const dailyMail = sent();

  await cron(platform, '*/30 * * * *');
  const healthyMail = sent();
  await platform.env.DB.prepare(
    "UPDATE sources SET consecutive_failures = 3, last_error_at = ?, backoff_until = ? WHERE id = 'palantir-blog'"
  ).bind(new Date().toISOString(), new Date(Date.now() + 480_000).toISOString()).run();
  await platform.env.DB.prepare(
    "UPDATE sources SET consecutive_failures = 1, last_error_at = ?, backoff_until = ? WHERE id = 'azure-blog'"
  ).bind(new Date().toISOString(), new Date(Date.now() + 7 * 86_400_000).toISOString()).run();
  await cron(platform, '*/30 * * * *');
  const alertMail = sent();
  await cron(platform, '*/30 * * * *');
  const cooldownMail = sent();
  await cron(platform, '5 4 * * *');

  const clock = (value: string) => value.replace(/\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}/g, '<jst-time>').replace(/\d{4}-\d{2}-\d{2}/g, '<day>')
    .replace(/fde-(config-test|daily-test-<day>)-\d+/g, 'fde-$1-<ms>').replace(/fde-failure-[0-9a-f]{64}/g, 'fde-failure-<hash>');
  assertGolden('account/emails', JSON.parse(clock(JSON.stringify(normalize({
    unauthorized: brief(unauthorized), wrongToken: brief(wrongToken), unconfigured: brief(unconfigured),
    connection: brief(connection), connectionMail, daily: brief(daily), dailyMail,
    healthyMail, alertMail, cooldownMail
  })))));
});
