import { CLOSED_STATUSES, compareCardsByConcern, toCard, type AppliedCard } from "./applied";
import type { SharedJob } from "./types";

// Which section of mission control a job belongs to. Pure, so the grouping is tested without rendering anything.

export const IN_PROGRESS_STATUSES: ReadonlySet<string> = new Set(["screen", "interview", "offer"]);
export const PIPELINE_STATUSES: ReadonlySet<string> = new Set(["found", "scored", "pursue", "tailored"]);
/** Closed or quiet for good. "skip" is not here: skipped jobs stay hidden everywhere. */
export const PAST_STATUSES: ReadonlySet<string> = new Set(["accepted", "declined", "rejected", "ghosted", "withdrawn"]);

export interface Groups {
  needsAction: AppliedCard[];
  inProgress: AppliedCard[];
  applied: AppliedCard[];
  pipeline: SharedJob[];
  all: SharedJob[];
  past: SharedJob[];
  skipped: number;
}

const byScore = (a: SharedJob, b: SharedJob) => (b.score ?? -1) - (a.score ?? -1) || a.company.localeCompare(b.company);
const byRecent = (a: SharedJob, b: SharedJob) => (b.applied_on ?? b.found ?? "").localeCompare(a.applied_on ?? a.found ?? "") || a.company.localeCompare(b.company);

export function groupJobs(jobs: readonly SharedJob[], today: string): Groups {
  const open = jobs.filter((j) => j.status !== "skip");
  const cards = (keep: (job: SharedJob) => boolean) => open.filter(keep).map((j) => toCard(j, today)).sort(compareCardsByConcern);
  const needsAction = open
    .filter((j) => !CLOSED_STATUSES.has(j.status) && j.next_action_due !== null && j.next_action_due <= today)
    .map((j) => toCard(j, today))
    .sort((a, b) => (a.due ?? "").localeCompare(b.due ?? "") || a.company.localeCompare(b.company));
  return {
    needsAction,
    inProgress: cards((j) => IN_PROGRESS_STATUSES.has(j.status)),
    applied: cards((j) => j.status === "applied"),
    pipeline: open.filter((j) => PIPELINE_STATUSES.has(j.status)).sort(byScore),
    all: [...open].sort(byScore),
    past: open.filter((j) => PAST_STATUSES.has(j.status)).sort(byRecent),
    skipped: jobs.length - open.length,
  };
}
