import type { CoverageChapter, Overview } from '../../shared/api';
import type { Env } from '../platform/env';
import { readSnapshot } from '../platform/snapshot';
import { channelCondition } from './channels';
import { chapterDefinitions } from './chapters';
import { visibleArticles } from './visibility';

/** Site-wide totals change only when a collection run publishes something. */
const SNAPSHOT_MAX_AGE_MS = 15 * 60_000;

/** The front page's totals, the source list and the last successful collection. */
export async function readOverview(env: Pick<Env, 'DB' | 'CACHE'>): Promise<Overview> {
  return readSnapshot<Overview>(env.CACHE, 'snapshot:overview', SNAPSHOT_MAX_AGE_MS, async () => {
    const action = channelCondition('action');
    const [counts, sources, latest] = await Promise.all([
      env.DB.prepare(
        `SELECT COUNT(*) AS total,
          SUM(CASE WHEN region = 'Japan' THEN 1 ELSE 0 END) AS japan,
          SUM(CASE WHEN priority_level = 'P0' AND ${action} THEN 1 ELSE 0 END) AS p0,
          SUM(CASE WHEN priority_level = 'P1' AND ${action} THEN 1 ELSE 0 END) AS p1,
          SUM(CASE WHEN priority_level = 'P2' AND ${action} THEN 1 ELSE 0 END) AS p2
         FROM articles WHERE ${visibleArticles()}`
      ).first<NonNullable<Overview['counts']>>(),
      env.DB.prepare(
        `SELECT id, name FROM sources WHERE allowed_fetch = 1 ORDER BY priority DESC`
      ).all<{ id: string; name: string }>(),
      // The last successful collection run, whether or not it found anything new. This is what
      // 「最終収集」 and the 朝刊/夕刊 edition mean.
      env.DB.prepare(
        `SELECT MAX(last_success_at) AS last_ingested_at FROM sources WHERE allowed_fetch = 1`
      ).first<{ last_ingested_at: string | null }>()
    ]);
    return { counts, sources: sources.results, ...latest };
  });
}

/** How well each chapter of the map is covered by published articles and by sources. */
export async function readCoverage(env: Pick<Env, 'DB' | 'CACHE'>): Promise<CoverageChapter[]> {
  const { articleRows, sourceRows } = await readSnapshot(env.CACHE, 'snapshot:coverage', SNAPSHOT_MAX_AGE_MS, async () => {
    const [articleCoverage, sourceCoverage] = await Promise.all([
      env.DB.prepare(
        `SELECT chapter_id, COUNT(*) AS published_count,
                SUM(CASE WHEN region = 'Japan' THEN 1 ELSE 0 END) AS japan_count
         FROM articles WHERE ${visibleArticles()} GROUP BY chapter_id`
      ).all<{ chapter_id: string; published_count: number; japan_count: number }>(),
      env.DB.prepare(
        `SELECT j.value AS chapter_id, COUNT(DISTINCT s.id) AS source_count
         FROM sources s, json_each(s.chapter_targets) j
         WHERE s.allowed_fetch = 1 AND json_valid(s.chapter_targets)
         GROUP BY chapter_id`
      ).all<{ chapter_id: string; source_count: number }>()
    ]);
    return { articleRows: articleCoverage.results, sourceRows: sourceCoverage.results };
  });
  const articleMap = new Map(articleRows.map((row) => [row.chapter_id, row]));
  const sourceMap = new Map(sourceRows.map((row) => [row.chapter_id, Number(row.source_count)]));
  return chapterDefinitions.map((chapter) => {
    const articles = articleMap.get(chapter.id);
    const publishedCount = Number(articles?.published_count ?? 0);
    const sourceCount = sourceMap.get(chapter.id) ?? 0;
    return {
      ...chapter,
      publishedCount,
      sourceCount,
      japanCount: Number(articles?.japan_count ?? 0),
      status: publishedCount >= chapter.minimumPublished && sourceCount >= chapter.minimumSources
        ? 'healthy' : publishedCount > 0 && sourceCount > 0 ? 'thin' : 'empty'
    };
  });
}
