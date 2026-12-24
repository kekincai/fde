/** Drives the Worker the way Cloudflare does: HTTP requests, Queue deliveries and Cron triggers. */
import worker from '../../worker/index.ts';
import { INGEST_TOKEN, type TestEnv, type TestPlatform } from './platform.ts';

type Entry = {
  fetch(request: Request, env: TestEnv, ctx: ExecutionContext): Response | Promise<Response>;
  scheduled(controller: { cron: string; scheduledTime: number }, env: TestEnv, ctx: ExecutionContext): Promise<void>;
  queue(batch: { messages: Array<{ body: unknown; attempts: number; ack(): void; retry(options?: { delaySeconds?: number }): void }> }, env: TestEnv): Promise<void>;
};
const entry = worker as unknown as Entry;

export const ORIGIN = 'https://fde.test';

export type ApiOptions = {
  cookie?: string;
  /** Sends the Origin header a same-site browser request carries. */
  sameOrigin?: boolean;
  bearer?: string;
  body?: unknown;
  rawBody?: string;
  ip?: string;
};

export async function api(platform: TestPlatform, method: string, path: string, options: ApiOptions = {}): Promise<{ status: number; body: unknown; headers: Headers }> {
  const headers = new Headers();
  if (options.cookie) headers.set('cookie', options.cookie);
  if (options.sameOrigin) headers.set('origin', ORIGIN);
  if (options.bearer) headers.set('authorization', `Bearer ${options.bearer}`);
  if (options.ip) headers.set('cf-connecting-ip', options.ip);
  const body = options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body));
  if (body !== undefined) headers.set('content-type', 'application/json');
  const response = await entry.fetch(new Request(`${ORIGIN}${path}`, { method, headers, body }), platform.env, platform.ctx);
  const text = await response.text();
  let parsed: unknown = text;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: response.status, body: parsed, headers: response.headers };
}

export const asOperator = { bearer: INGEST_TOKEN };

/** Delivers one Queue message and reports whether the Worker acknowledged it or asked for a retry. */
export async function deliver(platform: TestPlatform, body: unknown, attempts = 1): Promise<'ack' | 'retry'> {
  let outcome: 'ack' | 'retry' | undefined;
  await entry.queue({ messages: [{ body, attempts, ack() { outcome = 'ack'; }, retry() { outcome = 'retry'; } }] }, platform.env);
  if (!outcome) throw new Error('the Queue consumer neither acknowledged nor retried the message');
  return outcome;
}

export async function collect(platform: TestPlatform, sourceId: string, attempts = 1): Promise<'ack' | 'retry'> {
  return deliver(platform, { sourceIds: [sourceId], reason: 'scheduled' }, attempts);
}

export async function cron(platform: TestPlatform, expression: string): Promise<void> {
  await entry.scheduled({ cron: expression, scheduledTime: Date.now() }, platform.env, platform.ctx);
  await platform.settle();
}

export async function rows(platform: TestPlatform, sql: string, ...values: unknown[]): Promise<Array<Record<string, unknown>>> {
  return (await platform.env.DB.prepare(sql).bind(...values).all<Record<string, unknown>>()).results;
}
