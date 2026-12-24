/// <reference types="@cloudflare/workers-types" />

/** The Worker's entry: API requests, static assets, cron triggers and the ingest queue. */
import { app } from './app';
import { consumeIngestBatch } from './ingest/queue';
import type { Env, IngestMessage } from './platform/env';
import { runScheduled } from './schedule';

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return app.fetch(request, env, ctx);
    return env.ASSETS.fetch(request);
  },
  scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    runScheduled(controller, env, ctx);
  },
  queue(batch: MessageBatch<IngestMessage>, env: Env) {
    return consumeIngestBatch(batch, env);
  }
};
