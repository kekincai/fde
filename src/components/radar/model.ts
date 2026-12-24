import type { CoverageChapter } from '../../../shared/api';
import type { Article } from '../../data/articles';

/** 薄い章: anything short of healthy, including an empty chapter. One rule for 一面 and 三面. */
export const isThinChapter = (chapter: Pick<CoverageChapter, 'status'>) => chapter.status !== 'healthy';

// D1 returns "YYYY-MM-DD HH:MM:SS" in UTC without a zone marker.
export function parseDate(value?: string | null): Date | null {
  if (!value) return null;
  const normalized = /^\d{4}-\d{2}-\d{2} /.test(value) ? `${value.replace(' ', 'T')}Z` : value;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
}

const jstDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' });

export function dayKey(value?: string | null): string {
  const date = parseDate(value);
  return date ? jstDay.format(date) : '';
}

const stripText = (value: string) => value.replace(/[\s\p{P}\p{S}]/gu, '');

// Generated notes often restate the title or summary; keep only text that adds something.
export function usefulNote(note: string, article: Pick<Article, 'title' | 'summary'>): string {
  const key = stripText(note).slice(0, 20);
  if (key.length < 8) return '';
  return stripText(article.summary).includes(key) || stripText(article.title).includes(key) ? '' : note;
}

const jstDateTime = new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tokyo' });

export function formatDate(value?: string | null) {
  const date = parseDate(value);
  return date ? jstDateTime.format(date) : '収集中';
}
