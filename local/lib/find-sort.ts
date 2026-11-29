/** The orders the /find page offers for its results. Pure, so a test can check each; the page only keeps the choice. */
import { sourceLabel } from "@/lib/sources";
import type { CandidateItem, CandidateRun } from "./types";

export const CANDIDATE_SORTS = [
  ["score", "Score, highest first"],
  ["company", "Company, A to Z"],
  ["title", "Title, A to Z"],
  ["found", "Found, newest first"],
  ["source", "Source, A to Z"],
] as const;

export type CandidateSort = (typeof CANDIDATE_SORTS)[number][0];
export const isCandidateSort = (value: string): value is CandidateSort => CANDIDATE_SORTS.some(([key]) => key === value);

export interface CandidateRow {
  run: string;
  item: CandidateItem;
}

/** The day a run found its results: the date its id starts with, the same day the run's heading shows. */
export const foundDay = (run: string): string => run.slice(0, 10);

/** Every source of a row with its day; an older `jf` sends only the one. */
export const rowSources = (run: string, item: CandidateItem): { source: string; found: string }[] => item.sources ?? [{ source: item.source, found: foundDay(run) }];

const byText = (a: string, b: string): number => a.localeCompare(b, undefined, { sensitivity: "base" });
const byCompany = (a: CandidateRow, b: CandidateRow): number => byText(a.item.company, b.item.company) || byText(a.item.title, b.item.title);

const ORDER: Record<CandidateSort, (a: CandidateRow, b: CandidateRow) => number> = {
  score: (a, b) => (b.item.score ?? -1) - (a.item.score ?? -1) || byCompany(a, b),
  company: byCompany,
  title: (a, b) => byText(a.item.title, b.item.title) || byCompany(a, b),
  found: (a, b) => byText(foundDay(b.run), foundDay(a.run)) || byCompany(a, b),
  source: (a, b) => byText(sourceLabel(a.item.source), sourceLabel(b.item.source)) || byCompany(a, b),
};

/** Every run's open rows as one list in the chosen order. A row the title filter dropped stays in its run's own section. */
export function sortedRows(runs: readonly CandidateRun[], sort: CandidateSort): CandidateRow[] {
  return runs
    .flatMap((run) => run.items.filter((item) => item.filtered === null).map((item) => ({ run: run.run, item })))
    .sort(ORDER[sort]);
}
