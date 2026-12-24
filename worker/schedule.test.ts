import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { DAILY_DIGEST_CRON, INGEST_DISPATCH_CRON, INGEST_HEALTH_CRON } from './schedule.ts';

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
