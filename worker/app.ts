/** The HTTP API: every feature's routes behind one Hono app. */
import { authRoutes } from './accounts/authRoutes';
import { bookmarkRoutes } from './accounts/bookmarks';
import { identityResolver } from './accounts/sessions';
import { analyticsRoutes } from './analytics/routes';
import { articleRoutes } from './articles/routes';
import { ingestRoutes } from './ingest/routes';
import { notificationRoutes } from './notifications/routes';
import { newRouter } from './platform/http';

export const app = newRouter();

app.get('/api/health', (c) => c.json({
  ok: true,
  service: 'fde-radar',
  // Set by Cloudflare for each deployed Worker version (wrangler.toml [version_metadata]).
  version: c.env.CF_VERSION_METADATA?.id ?? 'local',
  deployedAt: c.env.CF_VERSION_METADATA?.timestamp ?? null,
  architecture: 'Astro + Hono + Workers + Workers AI + D1/FTS5 + Hyperdrive/PostgreSQL + KV + Queues',
  time: new Date().toISOString()
}));

app.use('/api/*', identityResolver);
app.route('/', articleRoutes);
app.route('/', authRoutes);
app.route('/', bookmarkRoutes);
app.route('/', analyticsRoutes);
app.route('/', ingestRoutes);
app.route('/', notificationRoutes);
