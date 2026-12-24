/// <reference types="@cloudflare/workers-types" />

/** What each cron trigger in wrangler.toml runs. */
import { purgeExpiredSessions } from './accounts/sessions';
import { dispatchDueSources } from './ingest/dispatch';
import { monitorIngestionHealth, sendDailyDigest } from './notifications/email';
import type { Env } from './platform/env';
import { purgeExpiredRequestLimits } from './platform/securityControls';

// The scheduled handler dispatches on these exact strings; schedule.test.ts checks them against
// the crons in wrangler.toml.
export const INGEST_DISPATCH_CRON = '0 */6 * * *';
export const INGEST_HEALTH_CRON = '*/30 * * * *';
/** Not scheduled since 2026-12-03; the handler stays for when the digest is switched back on. */
export const DAILY_DIGEST_CRON = '30 9 * * *';

export function runScheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): void {
  const scheduledAt = new Date(controller.scheduledTime);
  if (controller.cron === INGEST_DISPATCH_CRON) ctx.waitUntil(collect(env));
  else if (controller.cron === INGEST_HEALTH_CRON) ctx.waitUntil(monitorIngestionHealth(env, scheduledAt));
  else if (controller.cron === DAILY_DIGEST_CRON) ctx.waitUntil(sendDailyDigest(env, scheduledAt));
  else console.warn({ event: 'unknown_scheduled_trigger', cron: controller.cron, scheduledAt: scheduledAt.toISOString() });
}

async function collect(env: Env): Promise<void> {
  await purgeExpiredSessions(env.DB);
  await purgeExpiredRequestLimits(env.DB);
  await dispatchDueSources(env);
}
