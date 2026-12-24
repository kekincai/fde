import { cache } from 'hono/cache';

import { errorMessage } from '../platform/errors';
import { newRouter } from '../platform/http';
import { listArticles, parseArticleFilter, readArticle } from './query';
import { readCoverage, readOverview } from './siteSummary';

/** Edge cache for public, cookie-free reads; the TTL comes from each response's s-maxage. */
const edgeCache = cache({ cacheName: 'fde-public-api', wait: false, onCacheNotAvailable: false });

export const articleRoutes = newRouter();

articleRoutes.get('/api/articles', edgeCache, async (c) => {
  try {
    const page = await listArticles(c.env.DB, parseArticleFilter((name) => c.req.query(name)));
    return c.json(page, 200, { 'Cache-Control': 'public, max-age=30, s-maxage=300' });
  } catch (error) {
    return c.json({ articles: [], error: errorMessage(error) }, 503);
  }
});

// One article for direct 二面 links (`/?a=<id>`). Same visibility rules as the list.
articleRoutes.get('/api/articles/:articleId', edgeCache, async (c) => {
  const id = c.req.param('articleId');
  if (!/^[A-Za-z0-9-]{1,64}$/.test(id)) return c.json({ article: null, error: 'invalid id' }, 400);
  try {
    const article = await readArticle(c.env.DB, id);
    if (!article) return c.json({ article: null }, 404, { 'Cache-Control': 'public, max-age=30' });
    return c.json({ article }, 200, { 'Cache-Control': 'public, max-age=60, s-maxage=300' });
  } catch (error) {
    return c.json({ article: null, error: errorMessage(error) }, 503);
  }
});

articleRoutes.get('/api/overview', edgeCache, async (c) => {
  try {
    return c.json(await readOverview(c.env), 200, { 'Cache-Control': 'public, max-age=15, s-maxage=60' });
  } catch (error) {
    return c.json({ counts: { total: 0, japan: 0, p0: 0, p1: 0, p2: 0 }, sources: [], last_ingested_at: null, error: errorMessage(error) }, 503);
  }
});

articleRoutes.get('/api/coverage', edgeCache, async (c) => {
  try {
    return c.json({ chapters: await readCoverage(c.env) }, 200, { 'Cache-Control': 'public, max-age=60, s-maxage=300' });
  } catch (error) {
    return c.json({ chapters: [], error: errorMessage(error) }, 503);
  }
});
