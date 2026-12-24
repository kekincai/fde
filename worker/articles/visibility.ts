/** Articles scoring below this stay off the paper even when published. */
export const MIN_VISIBLE_SCORE = 40;

/**
 * What the public paper shows, as a SQL condition. Every public read (list, single, overview,
 * coverage, digest, bookmarks, admin inventory) uses it.
 *
 * `skipIndex` writes the columns with a unary + so the planner stays off the status/score index,
 * which matches every published article, and uses a more selective index of the query instead.
 */
export function visibleArticles(alias = '', options: { skipIndex?: boolean } = {}): string {
  const column = `${options.skipIndex ? '+' : ''}${alias ? `${alias}.` : ''}`;
  return `${column}status = 'published' AND ${column}fde_score >= ${MIN_VISIBLE_SCORE}`;
}
