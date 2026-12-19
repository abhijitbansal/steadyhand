import type { RunStatus } from "./runner";

/** The job ids with a documents (tailor) run running or queued: those Pursuing cards say "Drafting documents". Pure; the page reads the runs. */
export function draftingJobIds(runs: readonly Pick<RunStatus, "kind" | "job" | "state">[]): Set<string> {
  const ids = new Set<string>();
  for (const run of runs) {
    if (run.kind === "tailor" && run.job !== null && (run.state === "running" || run.state === "queued")) ids.add(run.job);
  }
  return ids;
}
