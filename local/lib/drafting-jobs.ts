import { isDraftComplete, siteIsOn } from "./documents-copy";
import type { RunStatus } from "./runner";
import type { LocalData } from "./types";

/** The job ids with a documents (tailor) run running or queued: those Pursuing cards say "Drafting documents". Pure; the page reads the runs. */
export function draftingJobIds(runs: readonly Pick<RunStatus, "kind" | "job" | "state">[]): Set<string> {
  const ids = new Set<string>();
  for (const run of runs) {
    if (run.kind === "tailor" && run.job !== null && (run.state === "running" || run.state === "queued")) ids.add(run.job);
  }
  return ids;
}

/** The pursued job ids whose draft is complete, so it waits for the owner's review: those Pursuing cards say "Draft ready". */
export const draftedJobIds = (data: { site_on?: boolean; jobs: readonly Pick<LocalData["jobs"][number], "id" | "status" | "materials">[] }): Set<string> =>
  new Set(data.jobs.filter((job) => job.status === "pursue" && isDraftComplete(job.materials, siteIsOn(data))).map((job) => job.id));
