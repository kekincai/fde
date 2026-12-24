import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';

import type { Env } from './env';
import { hasConfiguredBearerToken } from './securityControls';

/** The signed-in reader behind a request. */
export type Identity = { sessionId: string; userId: string; displayName: string; isAdmin: boolean };

type Variables = {
  /** Looks the session up on first use only; accounts/sessions.ts provides it for every /api/ request. */
  identity: () => Promise<Identity | null>;
};

export type AppEnv = { Bindings: Env; Variables: Variables };
type UserEnv = { Bindings: Env; Variables: Variables & { user: Identity } };

/** Every feature's routes are one of these, mounted in app.ts. */
export function newRouter(): Hono<AppEnv> {
  return new Hono<AppEnv>();
}

export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return false;
  try { return new URL(origin).host === new URL(request.url).host; } catch { return false; }
}

/** Refuses state-changing requests that do not come from the site's own pages. */
export function sameOriginOnly(refusal: Record<string, unknown> = { error: '不正なリクエストです。' }) {
  return createMiddleware<AppEnv>(async (c, next) => {
    if (!sameOrigin(c.req.raw)) return c.json(refusal, 403);
    await next();
  });
}

/** Signed-in readers only; the handler reads them from `c.var.user`. */
export const requireUser = createMiddleware<UserEnv>(async (c, next) => {
  const user = await c.var.identity();
  if (!user) return c.json({ error: 'ログインが必要です。' }, 401);
  c.set('user', user);
  await next();
});

export const requireAdmin = createMiddleware<UserEnv>(async (c, next) => {
  const user = await c.var.identity();
  if (!user) return c.json({ error: 'ログインが必要です。' }, 401);
  if (!user.isAdmin) return c.json({ error: '管理者権限が必要です。' }, 403);
  c.set('user', user);
  await next();
});

/** The operator holding one of the Worker's bearer secrets (curl, smoke tests). */
export function requireOperator(secret: (env: Env) => string | undefined) {
  return createMiddleware<AppEnv>(async (c, next) => {
    if (!hasConfiguredBearerToken(c.req.header('authorization') ?? null, secret(c.env))) return c.json({ error: 'Unauthorized' }, 401);
    await next();
  });
}

/** Operational detail: the operator's bearer secret, or an admin session. */
export function requireOperatorOrAdmin(secret: (env: Env) => string | undefined) {
  return createMiddleware<AppEnv>(async (c, next) => {
    if (!hasConfiguredBearerToken(c.req.header('authorization') ?? null, secret(c.env))) {
      const user = await c.var.identity();
      if (!user) return c.json({ error: 'ログインが必要です。' }, 401);
      if (!user.isAdmin) return c.json({ error: '管理者権限が必要です。' }, 403);
    }
    await next();
  });
}
