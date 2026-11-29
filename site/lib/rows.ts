// Pure helpers for the expandable job lists: the filter box and the "Show 10 more" paging. No React, so they are unit-tested.

export const PAGE_SIZE = 10;

export interface RowItem<T> {
  id: string;
  /** Lower-case text the filter box searches (company, title, status). */
  haystack: string;
  /** The job's score, for the score filter; null or absent when it has none. */
  score?: number | null;
  node: T;
}

/** The floors the score filter offers. 0 is "any score", and is the only one that keeps a job with no score. */
export const SCORE_FLOORS = [0, 60, 70, 80, 90] as const;

export const meetsFloor = (score: number | null | undefined, floor: number): boolean => floor <= 0 || (typeof score === "number" && score >= floor);

/** Every whitespace-separated word of the query must appear in the haystack. An empty query matches everything. */
export function matchesQuery(haystack: string, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return words.every((word) => haystack.includes(word));
}

export interface Page<T> {
  shown: RowItem<T>[];
  /** Rows that match the query, shown or not. */
  total: number;
  remaining: number;
}

export function pageOf<T>(rows: readonly RowItem<T>[], query: string, limit: number, floor = 0): Page<T> {
  const matching = rows.filter((row) => matchesQuery(row.haystack, query) && meetsFloor(row.score, floor));
  const shown = matching.slice(0, Math.max(0, limit));
  return { shown, total: matching.length, remaining: matching.length - shown.length };
}

export const showMore = (limit: number, pageSize: number = PAGE_SIZE): number => limit + pageSize;

/** The text under a list: "Showing 10 of 42." or "No jobs match." */
export function countText(page: Pick<Page<unknown>, "shown" | "total">, noun: string): string {
  if (page.total === 0) return `No ${noun} match.`;
  return page.shown.length === page.total ? `Showing all ${page.total}.` : `Showing ${page.shown.length} of ${page.total}.`;
}
