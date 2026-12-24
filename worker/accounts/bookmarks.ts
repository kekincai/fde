import { recordBookmarkEvent } from '../analytics/events';
import { isVisibleArticle, listArticles, parseArticleFilter } from '../articles/query';
import { newRouter, requireUser, sameOriginOnly } from '../platform/http';

/** A reader's saved article ids, newest first. */
export async function bookmarkIds(db: D1Database, userId: string): Promise<string[]> {
  const rows = await db.prepare('SELECT article_id FROM user_bookmarks WHERE user_id = ? ORDER BY created_at DESC')
    .bind(userId).all<{ article_id: string }>();
  return rows.results.map((row) => row.article_id);
}

export const bookmarkRoutes = newRouter();

bookmarkRoutes.get('/api/bookmarks', requireUser, async (c) => {
  return c.json(await listArticles(c.env.DB, parseArticleFilter((name) => c.req.query(name)), c.var.user.userId));
});

bookmarkRoutes.put('/api/bookmarks/:articleId', sameOriginOnly(), requireUser, async (c) => {
  const { userId } = c.var.user;
  const articleId = c.req.param('articleId');
  if (!await isVisibleArticle(c.env.DB, articleId)) return c.json({ error: '記事が見つかりません。' }, 404);
  const inserted = await c.env.DB.prepare('INSERT OR IGNORE INTO user_bookmarks (user_id, article_id) VALUES (?, ?)')
    .bind(userId, articleId).run();
  if (inserted.meta.changes) await recordBookmarkEvent(c.env.DB, 'bookmark_save', userId, articleId);
  return c.json({ saved: true });
});

bookmarkRoutes.delete('/api/bookmarks/:articleId', sameOriginOnly(), requireUser, async (c) => {
  const { userId } = c.var.user;
  const articleId = c.req.param('articleId');
  const deleted = await c.env.DB.prepare('DELETE FROM user_bookmarks WHERE user_id = ? AND article_id = ?')
    .bind(userId, articleId).run();
  if (deleted.meta.changes) await recordBookmarkEvent(c.env.DB, 'bookmark_remove', userId, articleId);
  return c.json({ saved: false });
});
