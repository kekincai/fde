import { useEffect, useState } from 'react';

import type { Pagination } from '../../../shared/api';
import type { Article } from '../../data/articles';
import { ApiError, listArticles } from '../../lib/api';
import type { RadarState } from './useRadarState';

const PAGE_SIZE = 20;
const emptyPagination: Pagination = { page: 1, pageSize: PAGE_SIZE, total: 0, totalPages: 1 };

type Options = { enabled: boolean; userKey: string; onUnauthorized: () => void };

export function useArticles(state: RadarState, { enabled, userKey, onUnauthorized }: Options) {
  const [articles, setArticles] = useState<Article[]>([]);
  const [pagination, setPagination] = useState<Pagination>(emptyPagination);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // The API answers 503 when D1 refuses reads (outage or daily limit).
  const [unavailable, setUnavailable] = useState(false);
  const { channel, region, pillar, topic, chapter, priority, sort, query, page } = state;

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError('');
      const saved = channel === 'saved';
      listArticles({
        page, pageSize: PAGE_SIZE, sort,
        channel: saved ? undefined : channel,
        region: region === 'ALL' ? undefined : region,
        pillar: pillar === 'すべて' ? undefined : pillar,
        layer: topic === 'すべて' ? undefined : topic,
        chapter: chapter || undefined,
        priority: priority === 'ALL' ? undefined : priority,
        q: query.trim() || undefined
      }, { saved, signal: controller.signal }).then((result) => {
        setUnavailable(false);
        setArticles(result.articles);
        setPagination(result.pagination);
      }).catch((reason) => {
        if (reason instanceof DOMException && reason.name === 'AbortError') return;
        // The API answers 503 when D1 refuses reads; a request that never got an answer says nothing about it.
        // An answer that cannot be read is still an answer, and it was not a 503.
        if (reason instanceof ApiError) setUnavailable(reason.status === 503);
        else if (reason instanceof SyntaxError) setUnavailable(false);
        // Never show the previous list under an error: it would read as the result of this request.
        setArticles([]);
        setPagination(emptyPagination);
        if (reason instanceof ApiError && reason.status === 401) onUnauthorized();
        else if (reason instanceof ApiError) setError('情報を取得できませんでした。');
        else setError(reason instanceof Error ? reason.message : '読み込みに失敗しました。');
      }).finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    }, query ? 280 : 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
    // onUnauthorized is intentionally excluded: it is recreated on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, userKey, channel, region, pillar, topic, chapter, priority, sort, query, page]);

  return { articles, setArticles, pagination, loading, error, unavailable };
}
