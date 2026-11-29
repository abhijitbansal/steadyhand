import { bandBars, toBars, type Bar } from "@/lib/dashboard";
import { toShared } from "./data";
import type { LocalData } from "./types";

const NOT_YET_PURSUED = new Set(["found", "scored", "skip"]);

/** The four chart series, computed from the tracker itself (there is no export step locally). */
export function chartsFor(data: LocalData): { funnel: Bar[]; bands: Bar[]; byStatus: Bar[]; bySource: Bar[] } {
  const jobs = data.jobs;
  const counts: Record<string, number> = {};
  for (const job of jobs) counts[job.status] = (counts[job.status] ?? 0) + 1;
  // The same count the export makes for the hosted page: one for every source word on every job.
  const found: Record<string, number> = {};
  for (const job of jobs) for (const source of job.sources ?? []) found[source] = (found[source] ?? 0) + 1;
  return {
    funnel: [
      { label: "Found", value: jobs.length },
      { label: "Scored", value: jobs.filter((j) => j.score !== null).length },
      { label: "Pursued", value: jobs.filter((j) => !NOT_YET_PURSUED.has(j.status)).length },
      { label: "Applied", value: jobs.filter((j) => j.applied_on !== null).length },
    ],
    bands: bandBars(toShared(data).jobs),
    byStatus: toBars(counts),
    bySource: toBars(found),
  };
}
