/// <reference types="@cloudflare/workers-types" />

import { ANALYTICS_SECTIONS, DEVICE_TYPES, PUBLIC_EVENTS } from '../../shared/analytics';
import { sha256 } from '../platform/hash';
import { cleanText } from '../platform/text';

const known = (values: readonly string[], value: unknown): value is string => typeof value === 'string' && values.includes(value);

/** What the reader app may report (`POST /api/analytics/events`). */
export type PublicEventPayload = {
  eventName?: string; visitorId?: string; sessionId?: string; articleId?: string;
  section?: string; deviceType?: string; referrerHost?: string;
};

export type PublicEvent = {
  eventName: string; visitorId: string; sessionId: string; articleId: string | null;
  section: string; deviceType: string; referrerHost: string;
};

/** Normalizes a reported event; null when its name is not one readers may send. */
export function parsePublicEvent(payload: PublicEventPayload): PublicEvent | null {
  // bookmark_save / bookmark_remove are recorded by the server only (recordBookmarkEvent).
  if (!known(PUBLIC_EVENTS, payload.eventName)) return null;
  const rawReferrer = cleanText(payload.referrerHost ?? '').toLowerCase().slice(0, 120);
  return {
    eventName: payload.eventName,
    section: known(ANALYTICS_SECTIONS, payload.section) ? payload.section : '',
    deviceType: known(DEVICE_TYPES, payload.deviceType) ? payload.deviceType : 'desktop',
    visitorId: cleanText(payload.visitorId ?? '').slice(0, 80),
    sessionId: cleanText(payload.sessionId ?? '').slice(0, 80),
    referrerHost: /^(direct|self|[a-z0-9.-]+)$/.test(rawReferrer) ? rawReferrer : '',
    articleId: cleanText(payload.articleId ?? '').slice(0, 80) || null
  };
}

/** Stores a reader-reported event; visitor and session ids are kept only as hashes. */
export async function recordPublicEvent(db: D1Database, event: PublicEvent, userId: string | null): Promise<void> {
  const metadata = JSON.stringify({
    sessionIdHash: event.sessionId ? await sha256(event.sessionId) : '',
    referrerHost: event.eventName === 'page_view' ? event.referrerHost : ''
  });
  await db.prepare(
    `INSERT INTO analytics_events
     (id, event_name, user_id, anonymous_id_hash, article_id, section, device_type, metadata)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(crypto.randomUUID(), event.eventName, userId, event.visitorId ? await sha256(event.visitorId) : '', event.articleId, event.section, event.deviceType, metadata).run();
}

/** Saving and unsaving are recorded by the server itself, never reported by the reader app. */
export async function recordBookmarkEvent(db: D1Database, eventName: 'bookmark_save' | 'bookmark_remove', userId: string, articleId: string): Promise<void> {
  await db.prepare(
    "INSERT INTO analytics_events (id, event_name, user_id, article_id, section) VALUES (?, ?, ?, ?, 'saved')"
  ).bind(crypto.randomUUID(), eventName, userId, articleId).run();
}
