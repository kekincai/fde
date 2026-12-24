import { errorMessage } from '../platform/errors';
import { newRouter, requireOperator } from '../platform/http';
import { sendConfigurationTest, sendDailyDigest } from './email';

export const notificationRoutes = newRouter();

notificationRoutes.post('/api/ingest/email/test', requireOperator((env) => env.EMAIL_TEST_TOKEN), async (c) => {
  const payload = await c.req.json().catch(() => ({})) as { kind?: 'connection' | 'daily' };
  try {
    if (payload.kind === 'daily') return c.json(await sendDailyDigest(c.env, new Date(), true));
    return c.json(await sendConfigurationTest(c.env));
  } catch (error) {
    console.error({ event: 'notification_email_test_failed', message: errorMessage(error) });
    return c.json({ error: errorMessage(error) }, 502);
  }
});
