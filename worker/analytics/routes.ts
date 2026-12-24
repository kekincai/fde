import { errorMessage } from '../platform/errors';
import { sha256 } from '../platform/hash';
import { newRouter, requireAdmin, sameOriginOnly } from '../platform/http';
import { BodyTooLargeError, consumeRequestLimit, readLimitedText } from '../platform/securityControls';
import { parsePublicEvent, recordPublicEvent, type PublicEventPayload } from './events';
import { readAdminReport } from './report';

const MAX_EVENT_BODY_BYTES = 4_096;

export const analyticsRoutes = newRouter();

analyticsRoutes.post('/api/analytics/events', sameOriginOnly({ ok: false }), async (c) => {
  let payload: PublicEventPayload;
  try {
    const parsed: unknown = JSON.parse(await readLimitedText(c.req.raw, MAX_EVENT_BODY_BYTES));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return c.json({ ok: false }, 400);
    payload = parsed;
  } catch (error) {
    return c.json({ ok: false }, error instanceof BodyTooLargeError ? 413 : 400);
  }
  const event = parsePublicEvent(payload);
  if (!event) return c.json({ ok: false }, 400);
  const ip = c.req.header('cf-connecting-ip') ?? 'local';
  if (!await consumeRequestLimit(c.env.DB, await sha256(`${ip}:analytics`), 120, 600)) return c.json({ ok: false }, 429);
  const user = await c.var.identity();
  try {
    await recordPublicEvent(c.env.DB, event, user?.userId ?? null);
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false }, 400);
  }
});

analyticsRoutes.get('/api/admin/analytics', requireAdmin, async (c) => {
  const requestedDays = Number(c.req.query('days') ?? 30);
  const days = [7, 30, 90].includes(requestedDays) ? requestedDays : 30;
  try {
    return c.json(await readAdminReport(c.env.DB, days));
  } catch (error) {
    return c.json({ error: errorMessage(error) }, 503);
  }
});
