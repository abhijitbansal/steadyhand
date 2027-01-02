/** What the runner says about its runs: the statuses the browser may see, the busy text, and which runs are active or queued. Like runner.ts it needs code-owner review. */
import { type RunKind } from "./runner-config";
import { type ActiveRun, IDLE, type QueueEntry, type RunStatus, state } from "./runner-state";

/** Kinds whose last lines are never shown: they can quote an email, a posting or a question, and every job page carries this payload. */
export const TAIL_HIDDEN: readonly RunKind[] = ["check-email", "find-jobs", "doctor", "answer", "form-plan", "apply"];
/** The status for the browser. A check-email, find-jobs, doctor, answer, form-plan or apply run never shows its last lines. */
export const publicStatus = (status: RunStatus): RunStatus => (status.kind !== null && TAIL_HIDDEN.includes(status.kind) && status.tail.length > 0 ? { ...status, tail: [] } : status);

/** A queued entry's status: waiting, with its place in the queue (from 1). */
export const queuedStatus = (entry: QueueEntry, position: number): RunStatus => ({
  ...IDLE, state: "queued", kind: "tailor", job: entry.job, via: entry.via, run_id: entry.runId, entry_id: entry.runId, target: entry.target, queue_position: position,
});

/**
 * The statuses of the runs that are running, newest first, then the queued ones in queue order. A finished run is not here; a placeholder the
 * runner shows between a search and its scoring run, or for a queue head that is being started, is (it is running, with no ActiveRun yet).
 */
function activeStatuses(): RunStatus[] {
  const done = new Set(state.finished);
  const running = [...state.statuses.entries()].filter(([id, status]) => !done.has(id) && status.state === "running").map(([, status]) => status).reverse();
  return [...running, ...state.queue.map((entry, index) => queuedStatus(entry, index + 1))];
}

/** The finished runs the manager still holds, newest first. */
const finishedStatuses = (): RunStatus[] =>
  [...state.finished].reverse().map((id) => state.statuses.get(id)).filter((status): status is RunStatus => status !== undefined);

/**
 * One run's status. With a job: that job's active run, else its newest finished run, else idle. Without one: the newest active run, else the
 * newest finished run, else idle. A check-email, find-jobs or doctor run never shows its last lines (`publicStatus`).
 */
export function getRunStatus(job?: string): RunStatus {
  const matches = (status: RunStatus): boolean => job === undefined || status.job === job;
  return publicStatus(activeStatuses().find(matches) ?? finishedStatuses().find(matches) ?? IDLE);
}

/**
 * The one run the browser extension sees. With a job, that job's own newest run; else the newest active or queued run that the extension started, else the
 * newest active run, else the newest finished. A link run (one job's application link) is left out: the panel starts none, and it goes beside a
 * draft, so it must neither hide a draft or how it ended nor read as a busy runner.
 */
export function extensionRunStatus(job?: string): RunStatus {
  if (job !== undefined) return getRunStatus(job); // the job the panel is waiting for: another run that started meanwhile must not hide how this one ended
  const active = activeStatuses().filter((status) => status.link_job === undefined);
  return publicStatus(active.find((status) => status.via === "extension") ?? active[0] ?? finishedStatuses().find((status) => status.link_job === undefined) ?? IDLE);
}

/** Every run the manager shows: the active ones first (newest first), then the finished ones (newest first), each as the browser may see it. */
export const listRuns = (): RunStatus[] => [...activeStatuses(), ...finishedStatuses()].map(publicStatus);

/** The panel's Dismiss: forget one finished run. An active, queued or unknown run is left alone (false); a run is dismissed once. */
export function dismissRun(runId: string): boolean {
  if (!state.finished.includes(runId)) return false;
  state.finished = state.finished.filter((id) => id !== runId);
  state.statuses.delete(runId);
  return true;
}

const describeRun = (run: Pick<ActiveRun, "kind" | "job" | "linkJob">): string => (run.linkJob !== undefined ? `the application link of ${run.linkJob}` : run.kind === "find-jobs" ? "a job search" : run.kind === "doctor" ? "the Doctor check" : run.job);
export const workingOn = (run: Pick<ActiveRun, "kind" | "job" | "linkJob">): string => `Claude is working on ${describeRun(run)}; wait or cancel.`;

/** The run that holds the others back, a doctor run last: the one whose name the 409 carries. */
function blockingRun(): ActiveRun | undefined {
  const runs = [...state.runs.values()];
  return runs.find((run) => run.kind !== "doctor") ?? runs[0];
}

/** Set while a run is starting or running: the tracker-writing routes answer 409 with this text (it names one run). */
export function busyMessage(): string | null {
  const run = blockingRun();
  return run ? workingOn(run) : null;
}

/**
 * What the daily Doctor check waits on: whether a run is active (or starting) and whether a tracker write (Approve documents, set-status, bind,
 * record) has started and not finished. `startRun` refuses in both cases; the schedule looks first, so it does not ask for a run it knows is refused.
 */
export const runnerLoad = (): { runActive: boolean; writePending: boolean } => ({ runActive: state.runs.size > 0, writePending: state.pendingWrites > 0 });

/** The newest run that is starting or running (with a job: the newest one about that job), including one whose child does not exist yet. */
export function activeRunInfo(job?: string): { kind: RunKind; job: string; mode: string | null; run_id: string } | null {
  const run = [...state.runs.values()].reverse().find((candidate) => job === undefined || candidate.job === job);
  return run ? { kind: run.kind, job: run.job, mode: run.options.mode ?? null, run_id: run.runId } : null;
}

/** The find mode of the run the status describes while that run is active (alerts, boards, free, score, link); null for any other run, and once it has ended. */
export function activeFindMode(status: Pick<RunStatus, "kind" | "job">): string | null {
  const active = status.kind === "find-jobs" && status.job !== null ? activeRunInfo(status.job) : null;
  return active?.kind === "find-jobs" ? active.mode : null;
}

/** Whether this job is waiting in the queue. */
export const isQueued = (job: string): boolean => state.queue.some((entry) => entry.job === job);
