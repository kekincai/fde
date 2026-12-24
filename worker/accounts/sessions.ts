import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';

import { sha256 } from '../platform/hash';
import type { AppEnv, Identity } from '../platform/http';

const SESSION_COOKIE = 'fde_session';
const SESSION_DAYS = 30;

/** Gives every /api/ request its `identity()`; the session is read from D1 on first use only. */
export const identityResolver = createMiddleware<AppEnv>(async (c, next) => {
  let identity: Promise<Identity | null> | undefined;
  c.set('identity', () => identity ??= readSession(c.env.DB, sessionToken(c)));
  await next();
});

export function sessionToken(c: Context): string | undefined {
  return getCookie(c, SESSION_COOKIE);
}

export function sessionTokenHash(token: string): Promise<string> {
  return sha256(token);
}

/** Starts a session for the user and sets its cookie on the response. */
export async function startSession(c: Context<AppEnv>, userId: string): Promise<void> {
  const token = randomBase64(32).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString();
  await c.env.DB.prepare(
    'INSERT INTO user_sessions (id, user_id, token_hash, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)'
  ).bind(crypto.randomUUID(), userId, await sha256(token), expiresAt, (c.req.header('user-agent') ?? '').slice(0, 240)).run();
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true, secure: true, sameSite: 'Lax', path: '/', maxAge: SESSION_DAYS * 86_400
  });
}

export function clearSessionCookie(c: Context): void {
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
}

async function readSession(db: D1Database, token?: string): Promise<Identity | null> {
  if (!token) return null;
  const session = await db.prepare(
    `SELECT s.id AS session_id, u.id AS user_id, u.display_name, u.role,
            julianday(s.last_seen_at) < julianday('now', '-1 hour') AS stale
     FROM user_sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND julianday(s.expires_at) > julianday('now')`
  ).bind(await sha256(token)).first<{ session_id: string; user_id: string; display_name: string; role: string; stale: number }>();
  if (!session) return null;
  // last_seen_at only feeds the session list, so an hour of precision is enough; ordinary
  // authenticated requests then read D1 without also writing to it.
  if (session.stale) await db.prepare('UPDATE user_sessions SET last_seen_at = CURRENT_TIMESTAMP WHERE id = ?').bind(session.session_id).run();
  return { sessionId: session.session_id, userId: session.user_id, displayName: session.display_name, isAdmin: session.role === 'admin' };
}

/** Expired sign-in challenges and sessions; run by the collection cron. */
export async function purgeExpiredSessions(db: D1Database): Promise<void> {
  await db.prepare("DELETE FROM auth_challenges WHERE julianday(expires_at) <= julianday('now')").run().catch(() => undefined);
  await db.prepare("DELETE FROM user_sessions WHERE julianday(expires_at) <= julianday('now')").run().catch(() => undefined);
}

function randomBase64(bytes: number): string {
  const value = crypto.getRandomValues(new Uint8Array(bytes));
  let binary = '';
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary);
}
