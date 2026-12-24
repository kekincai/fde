import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON
} from '@simplewebauthn/server';

import { SITE_NAME_LATIN } from '../../shared/site';
import { errorMessage } from '../platform/errors';
import { sha256 } from '../platform/hash';
import { newRouter, requireUser, sameOriginOnly } from '../platform/http';
import { consumeRequestLimit } from '../platform/securityControls';
import { cleanText } from '../platform/text';
import { bookmarkIds } from './bookmarks';
import { clearSessionCookie, sessionToken, sessionTokenHash, startSession } from './sessions';

const CHALLENGE_TTL_MS = 300_000;
const TOO_MANY_ATTEMPTS = { error: '試行回数が多すぎます。しばらく待ってからお試しください。' };

export const authRoutes = newRouter();

authRoutes.post('/api/auth/passkey/register/options', sameOriginOnly(), async (c) => {
  const payload = await c.req.json().catch(() => ({})) as { displayName?: string };
  const displayName = cleanText(payload.displayName ?? '').slice(0, 40);
  if (!displayName) return c.json({ error: '表示名を入力してください。' }, 400);
  if (!await allowAuthAttempt(c.env.DB, c.req.raw, 'register')) return c.json(TOO_MANY_ATTEMPTS, 429);
  const userId = crypto.randomUUID();
  const webauthnUserID = crypto.getRandomValues(new Uint8Array(32));
  const { rpID } = relyingParty(c.req.raw);
  const options = await generateRegistrationOptions({
    rpName: SITE_NAME_LATIN, rpID, userName: displayName, userDisplayName: displayName,
    userID: webauthnUserID, attestationType: 'none', supportedAlgorithmIDs: [-7, -257],
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' }
  });
  const flowId = crypto.randomUUID();
  await c.env.DB.prepare(
    `INSERT INTO auth_challenges (id, kind, challenge, user_id, display_name, webauthn_user_id, expires_at)
     VALUES (?, 'register', ?, ?, ?, ?, ?)`
  ).bind(flowId, options.challenge, userId, displayName, options.user.id, new Date(Date.now() + CHALLENGE_TTL_MS).toISOString()).run();
  return c.json({ flowId, options, challengeStore: 'd1' });
});

authRoutes.post('/api/auth/passkey/register/verify', sameOriginOnly(), async (c) => {
  if (!await allowAuthAttempt(c.env.DB, c.req.raw, 'register-verify')) return c.json(TOO_MANY_ATTEMPTS, 429);
  const payload = await c.req.json().catch(() => ({})) as { flowId?: string; response?: RegistrationResponseJSON };
  if (!payload.flowId || !payload.response) return c.json({ error: '登録情報が不足しています。' }, 400);
  const state = await c.env.DB.prepare(
    `SELECT challenge, user_id, display_name, webauthn_user_id FROM auth_challenges
     WHERE id = ? AND kind = 'register' AND julianday(expires_at) > julianday('now')`
  ).bind(payload.flowId).first<{ challenge: string; user_id: string; display_name: string; webauthn_user_id: string }>();
  if (!state) return c.json({ error: '登録の有効時間が切れました。もう一度お試しください。' }, 400);
  const { rpID, origin } = relyingParty(c.req.raw);
  try {
    const verification = await verifyRegistrationResponse({ response: payload.response, expectedChallenge: state.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
    if (!verification.verified || !verification.registrationInfo) return c.json({ error: 'パスキーを確認できませんでした。' }, 400);
    const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO users (id, display_name, webauthn_user_id) VALUES (?, ?, ?)').bind(state.user_id, state.display_name, state.webauthn_user_id),
      c.env.DB.prepare(
        `INSERT INTO passkey_credentials (id, user_id, public_key, counter, transports, device_type, backed_up)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).bind(credential.id, state.user_id, credential.publicKey.slice().buffer, credential.counter, JSON.stringify(credential.transports ?? []), credentialDeviceType, credentialBackedUp ? 1 : 0),
      c.env.DB.prepare('DELETE FROM auth_challenges WHERE id = ?').bind(payload.flowId)
    ]);
    await startSession(c, state.user_id);
    return c.json({ user: { id: state.user_id, displayName: state.display_name, isAdmin: false }, bookmarkIds: [] }, 201);
  } catch (error) { return c.json({ error: `パスキーを登録できませんでした。${errorMessage(error)}` }, 400); }
});

authRoutes.post('/api/auth/passkey/login/options', sameOriginOnly(), async (c) => {
  if (!await allowAuthAttempt(c.env.DB, c.req.raw, 'login')) return c.json(TOO_MANY_ATTEMPTS, 429);
  const { rpID } = relyingParty(c.req.raw);
  const options = await generateAuthenticationOptions({ rpID, userVerification: 'required' });
  const flowId = crypto.randomUUID();
  await c.env.DB.prepare(
    `INSERT INTO auth_challenges (id, kind, challenge, expires_at) VALUES (?, 'login', ?, ?)`
  ).bind(flowId, options.challenge, new Date(Date.now() + CHALLENGE_TTL_MS).toISOString()).run();
  return c.json({ flowId, options });
});

authRoutes.post('/api/auth/passkey/login/verify', sameOriginOnly(), async (c) => {
  if (!await allowAuthAttempt(c.env.DB, c.req.raw, 'login-verify')) return c.json(TOO_MANY_ATTEMPTS, 429);
  const payload = await c.req.json().catch(() => ({})) as { flowId?: string; response?: AuthenticationResponseJSON };
  if (!payload.flowId || !payload.response) return c.json({ error: 'ログイン情報が不足しています。' }, 400);
  const challengeRow = await c.env.DB.prepare(
    `SELECT challenge FROM auth_challenges WHERE id = ? AND kind = 'login' AND julianday(expires_at) > julianday('now')`
  ).bind(payload.flowId).first<{ challenge: string }>();
  if (!challengeRow) return c.json({ error: 'ログインの有効時間が切れました。もう一度お試しください。' }, 400);
  const credential = await c.env.DB.prepare(
    `SELECT p.id, p.user_id, p.public_key, p.counter, p.transports, u.display_name, u.role
     FROM passkey_credentials p JOIN users u ON u.id = p.user_id WHERE p.id = ?`
  ).bind(payload.response.id).first<{ id: string; user_id: string; public_key: ArrayBuffer; counter: number; transports: string; display_name: string; role: string }>();
  if (!credential) return c.json({ error: 'このパスキーは登録されていません。' }, 401);
  const { rpID, origin } = relyingParty(c.req.raw);
  try {
    const verification = await verifyAuthenticationResponse({
      response: payload.response, expectedChallenge: challengeRow.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
      credential: { id: credential.id, publicKey: new Uint8Array(credential.public_key), counter: credential.counter, transports: JSON.parse(credential.transports) as AuthenticatorTransport[] }
    });
    if (!verification.verified) return c.json({ error: 'パスキーを確認できませんでした。' }, 401);
    await c.env.DB.prepare('UPDATE passkey_credentials SET counter = ?, last_used_at = CURRENT_TIMESTAMP WHERE id = ?').bind(verification.authenticationInfo.newCounter, credential.id).run();
    await c.env.DB.prepare('DELETE FROM auth_challenges WHERE id = ?').bind(payload.flowId).run();
    await startSession(c, credential.user_id);
    return c.json({
      user: { id: credential.user_id, displayName: credential.display_name, isAdmin: credential.role === 'admin' },
      bookmarkIds: await bookmarkIds(c.env.DB, credential.user_id)
    });
  } catch (error) { return c.json({ error: `ログインできませんでした。${errorMessage(error)}` }, 401); }
});

authRoutes.get('/api/auth/me', async (c) => {
  const user = await c.var.identity();
  if (!user) return c.json({ user: null, bookmarkIds: [] });
  return c.json({ user: { id: user.userId, displayName: user.displayName, isAdmin: user.isAdmin }, bookmarkIds: await bookmarkIds(c.env.DB, user.userId) });
});

authRoutes.post('/api/auth/logout', sameOriginOnly(), async (c) => {
  const token = sessionToken(c);
  if (token) await c.env.DB.prepare('DELETE FROM user_sessions WHERE token_hash = ?').bind(await sessionTokenHash(token)).run();
  clearSessionCookie(c);
  return c.json({ ok: true });
});

authRoutes.get('/api/auth/sessions', requireUser, async (c) => {
  const sessions = await c.env.DB.prepare(
    `SELECT id, created_at, last_seen_at, expires_at, user_agent,
            CASE WHEN token_hash = ? THEN 1 ELSE 0 END AS is_current
     FROM user_sessions WHERE user_id = ? AND julianday(expires_at) > julianday('now')
     ORDER BY last_seen_at DESC`
  ).bind(await sessionTokenHash(sessionToken(c)!), c.var.user.userId).all();
  return c.json({ sessions: sessions.results });
});

authRoutes.delete('/api/auth/sessions/:id', sameOriginOnly(), requireUser, async (c) => {
  const { userId } = c.var.user;
  const target = await c.env.DB.prepare('SELECT token_hash FROM user_sessions WHERE id = ? AND user_id = ?').bind(c.req.param('id'), userId).first<{ token_hash: string }>();
  if (!target) return c.json({ error: 'セッションが見つかりません。' }, 404);
  await c.env.DB.prepare('DELETE FROM user_sessions WHERE id = ? AND user_id = ?').bind(c.req.param('id'), userId).run();
  if (target.token_hash === await sessionTokenHash(sessionToken(c)!)) clearSessionCookie(c);
  return c.json({ ok: true });
});

async function allowAuthAttempt(db: D1Database, request: Request, action: string): Promise<boolean> {
  const ip = request.headers.get('cf-connecting-ip') ?? 'local';
  return consumeRequestLimit(db, `auth-rate:${await sha256(`${ip}:${action}`)}`, 10, 600);
}

function relyingParty(request: Request): { rpID: string; origin: string } {
  const url = new URL(request.url);
  return { rpID: url.hostname, origin: url.origin };
}
