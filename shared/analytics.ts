/** What the reader app may report to `POST /api/analytics/events`, and how the Worker validates it. */

export const PUBLIC_EVENTS = ['page_view', 'section_view', 'article_open', 'source_click'] as const;
export type PublicEventName = typeof PUBLIC_EVENTS[number];

export const ANALYTICS_SECTIONS = ['about', 'action', 'japan', 'research', 'saved', 'admin'] as const;
export type AnalyticsSection = typeof ANALYTICS_SECTIONS[number];

export const DEVICE_TYPES = ['desktop', 'tablet', 'mobile'] as const;
export type DeviceType = typeof DEVICE_TYPES[number];
