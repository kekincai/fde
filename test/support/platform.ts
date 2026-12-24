/**
 * A real local D1 (all migrations applied) and KV for contract tests, with fakes for what cannot
 * run locally: Workers AI, the ingest Queue, outbound fetch.
 */
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { getPlatformProxy } from 'wrangler';

const ROOT = resolve(import.meta.dirname, '../..');
const CONFIG = join(ROOT, 'test/wrangler.test.toml');

/** Applying 26 migrations takes several seconds, so the migrated database is cached per migration set. */
function migratedState(): string {
  const migrations = join(ROOT, 'migrations');
  const hash = createHash('sha256');
  for (const name of readdirSync(migrations).filter((file) => file.endsWith('.sql')).sort()) {
    hash.update(name).update(readFileSync(join(migrations, name)));
  }
  const cacheRoot = join(ROOT, 'node_modules/.cache/fde-test-d1');
  const cached = join(cacheRoot, hash.digest('hex').slice(0, 16));
  if (existsSync(cached)) return cached;
  mkdirSync(cacheRoot, { recursive: true });
  const building = mkdtempSync(join(cacheRoot, 'building-'));
  execFileSync(join(ROOT, 'node_modules/.bin/wrangler'),
    ['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', building, '-c', CONFIG],
    { cwd: ROOT, env: { ...process.env, CI: '1' }, stdio: 'pipe' });
  // Test files run in parallel; whichever finishes first provides the cache.
  try { renameSync(building, cached); } catch { rmSync(building, { recursive: true, force: true }); }
  return cached;
}

export type AiCall = { model: string; system: string; user: string };
export type AiResponder = (call: AiCall) => Record<string, unknown>;
export type FetchResponder = (url: URL, init: RequestInit | undefined) => Response | undefined;

export type TestEnv = {
  DB: D1Database;
  CACHE: KVNamespace;
  ASSETS: { fetch(request: Request): Promise<Response> };
  AI: { run(model: string, input: { messages: Array<{ role: string; content: string }> }): Promise<unknown> };
  INGEST_QUEUE: { send(body: unknown): Promise<void>; sendBatch(messages: Array<{ body: unknown }>): Promise<void> };
  INGEST_TOKEN: string;
  EMAIL_TEST_TOKEN: string;
  RESEND_API_KEY?: string;
  RESEND_TO?: string;
};

export type TestPlatform = {
  env: TestEnv;
  ctx: ExecutionContext;
  /** Waits for the work the Worker handed to ctx.waitUntil. */
  settle(): Promise<void>;
  /** Bodies sent to the ingest Queue, in order. */
  queued: unknown[];
  aiCalls: AiCall[];
  /** Outbound requests the Worker made through the global fetch, in order. */
  fetched: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }>;
  setAi(responder: AiResponder): void;
  setFetch(responder: FetchResponder): void;
  dispose(): Promise<void>;
};

export const INGEST_TOKEN = 'test-ingest-token';
export const EMAIL_TEST_TOKEN = 'test-email-token';

export async function createTestPlatform(): Promise<TestPlatform> {
  const state = mkdtempSync(join(tmpdir(), 'fde-test-'));
  cpSync(migratedState(), state, { recursive: true });
  const proxy = await getPlatformProxy<{ DB: D1Database; CACHE: KVNamespace }>({
    configPath: CONFIG, persist: { path: join(state, 'v3') }
  });

  const queued: unknown[] = [];
  const aiCalls: AiCall[] = [];
  const fetched: TestPlatform['fetched'] = [];
  let ai: AiResponder = () => { throw new Error('no AI responder set'); };
  let respond: FetchResponder = () => undefined;

  const background: Array<Promise<unknown>> = [];
  const ctx = {
    waitUntil(promise: Promise<unknown>) { background.push(promise); },
    passThroughOnException() { /* not used by the Worker */ },
    props: {}
  } as unknown as ExecutionContext;

  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input as RequestInfo, init);
    const headers = Object.fromEntries(request.headers.entries());
    const body = request.method === 'GET' ? undefined : await request.clone().text();
    fetched.push({ url: request.url, method: request.method, headers, body });
    const response = respond(new URL(request.url), init);
    if (!response) throw new Error(`unexpected outbound request in a test: ${request.url}`);
    return response;
  };

  const env: TestEnv = {
    DB: proxy.env.DB,
    CACHE: proxy.env.CACHE,
    ASSETS: { fetch: async () => new Response('static asset', { headers: { 'content-type': 'text/html' } }) },
    AI: {
      async run(model, input) {
        const call = { model, system: input.messages[0]?.content ?? '', user: input.messages[1]?.content ?? '' };
        aiCalls.push(call);
        return { response: ai(call) };
      }
    },
    INGEST_QUEUE: {
      async send(body) { queued.push(body); },
      async sendBatch(messages) { queued.push(...messages.map((message) => message.body)); }
    },
    INGEST_TOKEN,
    EMAIL_TEST_TOKEN
  };

  return {
    env, ctx, queued, aiCalls, fetched,
    async settle() { await Promise.all(background.splice(0)); },
    setAi(responder) { ai = responder; },
    setFetch(responder) { respond = responder; },
    async dispose() {
      globalThis.fetch = realFetch;
      await proxy.dispose();
      rmSync(state, { recursive: true, force: true });
    }
  };
}

/** A logged-in user: rows in users and user_sessions, and the Cookie header that carries the session. */
export async function createUser(env: TestEnv, displayName: string, role: 'member' | 'admin' = 'member'): Promise<{ id: string; cookie: string }> {
  const id = randomUUID();
  const token = `token-${randomUUID()}`;
  const tokenHash = createHash('sha256').update(token).digest('hex');
  await env.DB.batch([
    env.DB.prepare('INSERT INTO users (id, display_name, webauthn_user_id, role) VALUES (?, ?, ?, ?)').bind(id, displayName, `wa-${id}`, role),
    env.DB.prepare('INSERT INTO user_sessions (id, user_id, token_hash, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)')
      .bind(randomUUID(), id, tokenHash, new Date(Date.now() + 86_400_000).toISOString(), 'contract-test')
  ]);
  return { id, cookie: `fde_session=${token}` };
}
