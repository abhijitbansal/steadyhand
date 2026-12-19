import { CLOSED_STATUSES, compareCardsByConcern, needsActionNow, toCard, type AppliedCard } from "./applied";
import type { SharedJob } from "./types";

// Which section of mission control a job belongs to. Pure, so the grouping is tested without rendering anything.

export const IN_PROGRESS_STATUSES: ReadonlySet<string> = new Set(["screen", "interview", "offer"]);
/** Jobs the owner is working toward an application: documents wanted (pursue) or ready (tailored). */
export const PURSUING_STATUSES: ReadonlySet<string> = new Set(["pursue", "tailored"]);
/** Not pursuing yet: found, or scored and waiting for a decision. */
export const PIPELINE_STATUSES: ReadonlySet<string> = new Set(["found", "scored"]);
/** Closed or quiet for good. "skip" is not here: skipped jobs stay hidden everywhere. */
export const PAST_STATUSES: ReadonlySet<string> = new Set(["accepted", "declined", "rejected", "ghosted", "withdrawn"]);

export interface Groups {
  needsAction: AppliedCard[];
  inProgress: AppliedCard[];
  applied: AppliedCard[];
  pursuing: AppliedCard[];
  pipeline: SharedJob[];
  all: SharedJob[];
  past: SharedJob[];
  skipped: number;
}

const byScore = (a: SharedJob, b: SharedJob) => (b.score ?? -1) - (a.score ?? -1) || a.company.localeCompare(b.company);
const byRecent = (a: SharedJob, b: SharedJob) => (b.applied_on ?? b.found ?? "").localeCompare(a.applied_on ?? a.found ?? "") || a.company.localeCompare(b.company);

/** A pursue or tailored job that already has an applied date: it was sent, so it is an Applied card whatever its status says. */
const isSentWhilePursuing = (job: SharedJob): boolean => PURSUING_STATUSES.has(job.status) && job.applied_on !== null;

/** Overdue or due today first (most days late first), then Docs ready before Needs documents, then best score, then company. */
function pursuingCards(jobs: readonly SharedJob[], today: string): AppliedCard[] {
  const stageRank = (status: string) => (status === "tailored" ? 0 : 1);
  const concern = (card: AppliedCard) => (needsActionNow(card) ? 0 : 1);
  return jobs
    .filter((j) => PURSUING_STATUSES.has(j.status) && j.applied_on === null)
    .map((job) => ({ job, card: toCard(job, today) }))
    .sort((a, b) => concern(a.card) - concern(b.card) || b.card.daysOverdue - a.card.daysOverdue || stageRank(a.job.status) - stageRank(b.job.status) || byScore(a.job, b.job))
    .map(({ card }) => card);
}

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
    applied: cards((j) => j.status === "applied" || isSentWhilePursuing(j)),
    pursuing: pursuingCards(open, today),
    pipeline: open.filter((j) => PIPELINE_STATUSES.has(j.status)).sort(byScore),
    all: [...open].sort(byScore),
    past: open.filter((j) => PAST_STATUSES.has(j.status)).sort(byRecent),
    skipped: jobs.length - open.length,
  };
}
