import type { SharedJob } from "./types";

export const ACTIVE_APPLIED = ["applied", "screen", "interview", "offer"] as const;

// Statuses where no follow-up is owed; shared by Needs action and the overdue count. A ghosted job is in Past: its
// old reminder is not a task, so it never sits in Needs action now and Past at once.
export const CLOSED_STATUSES: ReadonlySet<string> = new Set(["skip", "accepted", "declined", "rejected", "withdrawn", "ghosted"]);

export type FollowUp = "overdue" | "due" | "none";

export type AppliedCard = {
  id: string;
  company: string;
  title: string;
  status: string;
  appliedOn: string | null;
  nextAction: string | null;
  due: string | null;
  followUp: FollowUp;
  daysOverdue: number;
  /** The reminder is due today (followUp is "due", zero days away). */
  dueToday: boolean;
};

const MS_PER_DAY = 86_400_000;
const DUE_SOON_DAYS = 2;

function dayNumber(day: string): number {
  return Math.floor(Date.parse(`${day}T00:00:00Z`) / MS_PER_DAY);
}

function followUpFor(due: string | null, today: string): { followUp: FollowUp; daysOverdue: number; dueToday: boolean } {
  const none = { followUp: "none" as const, daysOverdue: 0, dueToday: false };
  if (!due) return none;
  const diff = dayNumber(due) - dayNumber(today);
  if (Number.isNaN(diff)) return none;
  if (diff < 0) return { followUp: "overdue", daysOverdue: -diff, dueToday: false };
  if (diff <= DUE_SOON_DAYS) return { followUp: "due", daysOverdue: 0, dueToday: diff === 0 };
  return none;
}

/** The card is also listed in Needs action now (overdue or due today). */
export const needsActionNow = (card: AppliedCard): boolean => card.followUp === "overdue" || card.dueToday;

const isActiveApplied = (status: string) => (ACTIVE_APPLIED as readonly string[]).includes(status);

// Most days overdue first, then newest application, then company; missing applied_on sorts last.
function compareCards(a: AppliedCard, b: AppliedCard): number {
  return (
    b.daysOverdue - a.daysOverdue ||
    (b.appliedOn ?? "").localeCompare(a.appliedOn ?? "") ||
    a.company.localeCompare(b.company)
  );
}

/** One job as a card: the follow-up state is worked out against `today`. */
export function toCard(job: SharedJob, today: string): AppliedCard {
  return {
    id: job.id,
    company: job.company,
    title: job.title,
    status: job.status,
    appliedOn: job.applied_on,
    nextAction: job.next_action,
    due: job.next_action_due,
    ...followUpFor(job.next_action_due, today),
  };
}

export function appliedCards(jobs: SharedJob[], today: string): AppliedCard[] {
  return jobs.filter((j) => isActiveApplied(j.status)).map((j) => toCard(j, today)).sort(compareCards);
}

export const compareCardsByConcern = compareCards;

export function overdueCount(jobs: SharedJob[], today: string): number {
  return jobs.filter((j) => !CLOSED_STATUSES.has(j.status) && j.next_action_due !== null && j.next_action_due < today).length;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-10-19" -> "19 Oct"; anything unparseable comes back unchanged. */
export function shortDay(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return day;
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}`;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "2026-10-21" -> "Wednesday 21 October 2026"; anything unparseable comes back unchanged. */
export function weekdayDate(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return day;
  const weekday = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay();
  return `${WEEKDAYS[weekday]} ${Number(m[3])} ${MONTH_NAMES[Number(m[2]) - 1]} ${m[1]}`;
}

/** "2026-10-21T06:37:51+00:00" -> "21 Oct 2026" (the date part as written, no zone shift). */
export function longDay(stamp: string): string {
  const m = /^(\d{4})/.exec(stamp);
  return m ? `${shortDay(stamp)} ${m[1]}` : stamp;
}
