import { shortDay } from "@/lib/applied";
import { historyLine, storedIndex, undoneIndexes } from "@/lib/history";
import { isDraftComplete } from "./documents-copy";
import { stageView } from "./stages";
import type { Enums, LocalJob } from "./types";

/**
 * The job page's timeline, derived from what the tracker already holds (no schema change): the job's own fields plus the
 * counts-and-dates summary `jf local-data` builds. Document dates are file modification days, so they are approximate
 * (a clone or a copy resets them). Nothing here ever sees an answer value.
 */

export type StepState = "done" | "current" | "not-yet" | "skipped";

export interface TimelineStep {
  id: "reviewed" | "documents" | "form" | "submitted" | "responses" | "follow-up";
  title: string;
  state: StepState;
  date: string | null;
  detail: string;
  /** The date comes from file modification times. */
  approximate?: boolean;
}

export type TimelineJob = Pick<LocalJob, "status" | "score" | "score_band" | "found" | "applied_on" | "apply_method" | "next_action_due" | "timeline" | "materials" | "history">;

// The few ids this file names. A test pins each one against the map `jf local-data` emits (timeline.test.ts, data.test.ts).
export const TAILORED_STATUS = "tailored";
export const PURSUE_STATUS = "pursue";
export const PRE_TAILOR_STAGE = "found";
export const CLOSED_STAGE = "closed";
export const APPLIED_STAGES: ReadonlySet<string> = new Set(["applied", "interviewing"]);
// "user" covers what the applicant typed and what the page held (a value the form parsed from the applicant's own resume).
const SOURCE_PHRASE: Record<string, string> = { bank: "from the bank", user: "entered on the page", generated: "generated", assumed: "assumed" };

type Base = "done" | "skipped" | "todo";
type Draft = Omit<TimelineStep, "state"> & { base: Base };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const later = (a: string | null, b: string | null) => (a && b ? (a > b ? a : b) : (a ?? b));

function documentsStep(job: TimelineJob, afterApply: boolean, closed: boolean, stageId: string | undefined, siteOn: boolean): Draft {
  const docs = job.timeline.documents;
  // A resume PDF left from an earlier tailoring does not make a job that is still being drafted "done": only the tailored
  // status (or a later stage, which was tailored first) does.
  const beforeApproval = stageId === PRE_TAILOR_STAGE || job.status === PURSUE_STATUS;
  const done = job.status === TAILORED_STATUS || (docs.resume_pdf && !beforeApproval);
  const base: Draft = { id: "documents", title: "Documents generated", date: docs.newest_on, detail: "", approximate: docs.newest_on !== null, base: "todo" };
  if (done) {
    const ready = docs.resume_pdf ? (docs.cover_text ? "Resume and cover letter ready" : "Resume ready") : "Marked tailored; no resume PDF found";
    return { ...base, base: "done", detail: docs.resume_version ? `${ready} · version ${docs.resume_version}` : ready };
  }
  if (afterApply || closed) return { ...base, base: "skipped", detail: "No generated documents", date: null, approximate: false };
  // The same rule as the Documents panel's Approve button: every draft file is in the folder (four of them with the site off).
  if (isDraftComplete(job.materials, siteOn)) return { ...base, detail: "Draft written, not approved yet" };
  if (docs.draft_files > 0) return { ...base, detail: "Draft incomplete: some files are missing, or Claude is still writing" };
  if (docs.resume_pdf) return { ...base, detail: "A resume PDF from an earlier run is in the folder; it is not approved for this job" };
  return { ...base, date: null, approximate: false, detail: stageId === PRE_TAILOR_STAGE ? "Not started. Move the job to Pursuing to generate them." : "Not generated yet" };
}

function formStep(job: TimelineJob, afterApply: boolean, closed: boolean): Draft {
  const form = job.timeline.form;
  const base: Draft = { id: "form", title: "Form filled", date: form.recorded_on, detail: "", base: "todo" };
  if (form.rows > 0) {
    const parts = Object.entries(form.by_source).filter(([source, n]) => n > 0 && SOURCE_PHRASE[source]).map(([source, n]) => `${n} ${SOURCE_PHRASE[source]}`);
    const sources = parts.length > 0 ? `: ${parts.join(", ")}` : "";
    return { ...base, base: "done", detail: `${plural(form.rows, "answer")} recorded${sources} · ${form.read_back} read back` };
  }
  if (afterApply || closed) return { ...base, base: "skipped", date: null, detail: "No application record" };
  return { ...base, detail: "Recorded from the panel once you have filled the form." };
}

function submittedStep(job: TimelineJob, afterApply: boolean, closed: boolean): Draft {
  const base: Draft = { id: "submitted", title: "Submitted", date: job.applied_on, detail: "", base: "todo" };
  if (job.applied_on) return { ...base, base: "done", detail: job.apply_method ? `Applied by ${job.apply_method}` : "Applied" };
  if (afterApply || closed) return { ...base, base: "skipped", detail: "No application recorded" };
  return { ...base, detail: "Not submitted" };
}

function responsesStep(job: TimelineJob, closed: boolean): Draft {
  const r = job.timeline.responses;
  const base: Draft = { id: "responses", title: "Responses", date: later(r.last_received_on, r.last_sent_on), detail: "", base: "todo" };
  if (r.received + r.sent > 0) return { ...base, base: "done", detail: `${r.received} received, ${r.sent} sent` };
  return { ...base, base: closed ? "skipped" : "todo", detail: "No messages yet" };
}

function followUpStep(job: TimelineJob, today: string, closed: boolean): Draft {
  const due = job.next_action_due;
  const base: Draft = { id: "follow-up", title: "Follow-up", date: due, detail: "", base: closed ? "skipped" : "todo" };
  const state = !due ? "No reminder set" : due < today ? "Reminder overdue" : "Reminder due";
  const last = lastReminderChange(job);
  return { ...base, detail: last ? `${state} · last change: ${last}` : state };
}

const REMINDER_KINDS: ReadonlySet<string> = new Set(["followed-up", "snoozed", "dismissed"]);

/** The newest follow-up, snooze or dismissal that was not undone, in words and with its day; null when there is none. */
function lastReminderChange(job: TimelineJob): string | null {
  const undone = undoneIndexes(job.history);
  for (let at = job.history.length - 1; at >= 0; at -= 1) {
    const entry = job.history[at];
    if (REMINDER_KINDS.has(entry.kind) && !undone.has(storedIndex(entry, at))) return `${historyLine(entry)}, on ${shortDay(entry.date)}`;
  }
  return null;
}

function reviewedStep(job: TimelineJob, scoredOrPast: boolean): Draft {
  const score = job.score === null ? null : `Score ${job.score}${job.score_band ? ` (${job.score_band})` : ""}`;
  return {
    id: "reviewed", title: "Reviewed", date: job.found, base: score !== null || scoredOrPast ? "done" : "todo",
    detail: score ?? (scoredOrPast ? "Reviewed" : "Found, not scored yet"),
  };
}

/** The six timeline steps for a job. Exactly one is `current` while the job is open; a closed job has none. */
export function timelineSteps(job: TimelineJob, enums: Pick<Enums, "stages" | "status_labels">, today: string, siteOn = true): TimelineStep[] {
  const view = stageView(job.status, enums);
  const stageId = view.unknown ? undefined : view.stage?.id;
  const closed = stageId === CLOSED_STAGE;
  const afterApply = stageId !== undefined && APPLIED_STAGES.has(stageId);
  const drafts: Draft[] = [
    reviewedStep(job, !view.unknown && view.index > 0),
    documentsStep(job, afterApply, closed, stageId, siteOn),
    formStep(job, afterApply, closed),
    submittedStep(job, afterApply, closed),
    responsesStep(job, closed),
    followUpStep(job, today, closed),
  ];
  let currentTaken = closed;
  return drafts.map(({ base, ...step }) => {
    if (base !== "todo") return { ...step, state: base };
    if (currentTaken) return { ...step, state: "not-yet" };
    currentTaken = true;
    return { ...step, state: "current" };
  });
}
