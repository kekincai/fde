import assert from 'node:assert/strict';
import test from 'node:test';

import { parsePublicEvent } from './events.ts';

test('public analytics permits reading events but not server-owned bookmark events', () => {
  for (const eventName of ['page_view', 'section_view', 'article_open', 'source_click']) {
    assert.equal(parsePublicEvent({ eventName })?.eventName, eventName);
  }
  for (const eventName of ['bookmark_save', 'bookmark_remove', null, 'unknown', undefined]) {
    assert.equal(parsePublicEvent({ eventName } as never), null);
  }
});

test('a reported event keeps only known sections and devices, short ids and a plain referrer host', () => {
  assert.deepEqual(parsePublicEvent({
    eventName: 'page_view', section: 'nowhere', deviceType: 'watch', visitorId: `<b>${'v'.repeat(100)}</b>`,
    sessionId: ' s ', articleId: '', referrerHost: 'Example.COM/path'
  }), {
    eventName: 'page_view', section: '', deviceType: 'desktop', visitorId: 'v'.repeat(80),
    sessionId: 's', articleId: null, referrerHost: ''
  });
  assert.equal(parsePublicEvent({ eventName: 'page_view', section: 'japan', deviceType: 'mobile', referrerHost: 'News.Example.com' })?.referrerHost, 'news.example.com');
});
