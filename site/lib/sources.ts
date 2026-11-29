/**
 * How a job was found, in words. The keys are `SOURCES` in jobfinder/model.py (tests/test_sources_labels.py compares them).
 * How a job was found is owner data: the local manager's pages and the hosted owner view show it, and the shared tier never
 * does (its jobs carry no `sources`, and `sourcesFor` returns nothing for it). Keep this module free of "use client" imports.
 */
import type { Tier } from "./types";

export const SOURCE_LABELS: Readonly<Record<string, string>> = {
  "ats": "Auto search (company job board)",
  "linkedin-alert": "LinkedIn job alert",
  "linkedin-browse": "LinkedIn search",
  "recruiter-email": "Recruiter email",
  "manual": "Added by hand",
  "referral": "Referral",
  "web-search": "Web search",
};

/** A compact form for a card or row: the first source's label, then "+N" for the others; null when none is recorded. */
export function sourcesChip(sources: readonly string[] | undefined): string | null {
  if (!Array.isArray(sources) || sources.length === 0) return null;
  return sources.length === 1 ? sourceLabel(sources[0]) : `${sourceLabel(sources[0])} +${sources.length - 1}`;
}

/** The label for a source word, or the raw word when it has none (a hand-edited value shows as written). */
export function sourceLabel(source: string): string {
  return Object.hasOwn(SOURCE_LABELS, source) ? SOURCE_LABELS[source] : source;
}

/** job id -> sources for the owner tier (jobs with none are left out). `loadRows` is only called for the owner tier. */
export function sourcesFor(
  tier: Tier,
  loadRows: () => readonly { id: string; sources?: readonly string[] }[],
): Record<string, string[]> | undefined {
  if (tier !== "owner") return undefined;
  const withSources = loadRows().filter((row) => row.sources && row.sources.length > 0);
  return Object.fromEntries(withSources.map((row) => [row.id, [...(row.sources ?? [])]]));
}
