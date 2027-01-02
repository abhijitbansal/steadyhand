/**
 * The one place the local manager starts a headless `claude -p` run (Generate documents, Check email). A run edits the
 * owner's tracker, so it only starts when every containment precondition holds. The child leads its own process group
 * so that cancel, timeout and server shutdown reach the shell commands and helpers it started, not only `claude`.
 *
 * State lives on `globalThis` (see shared-state.ts): the page and each API route can be separate module copies, and
 * all of them must see one runner. A pid file in the runs directory outlives the process: if the server is killed
 * hard, the next start sees the old process group still alive and refuses to start a second run.
 * See docs/local/README.md, "Headless runs".
 * This file keeps the runner's public names (re-exported from runner-*.ts), its test hooks and its shutdown hooks, the tracker-write gate and Cancel; the code is in runner-state.ts, -pidfile.ts, -availability.ts, -status.ts,
 * -lanes.ts, -apply.ts, -run-io.ts, -start-rules.ts and -core.ts.
 */
import { localConfig } from "./config";
import { KILL_GRACE_MS } from "./runner-config";
import { drainLane, drainQueue, TRACKER_BUSY } from "./runner-core";
import { clearPlanFolder, dropLaneQueues, formPlanInFlight, laneDropped, rememberLane, runningEntry, waitingEntry } from "./runner-lanes";
import { EARLIER_RUN, earlierRun, runCleanups, signalGroup, terminate } from "./runner-pidfile";
import { removeFile } from "./runner-process";
import { cancelledStatus, dropQueue, entryDropped } from "./runner-start-rules";
import { type ActiveRun, allRuns, type BranchProbe, IDLE, LANE_KINDS, type LaneKind, type QueueEntry, recordFinished, type RunnerState, type RunStatus, state } from "./runner-state";
import { getRunStatus, publicStatus, queuedStatus, workingOn } from "./runner-status";

export { AVAILABILITY_TTL_MS, availability, cachedAvailability, claudeVersion, resolveClaude, workspaceRepoReal } from "./runner-availability";
export { startRun } from "./runner-core";
export { JF_FORM_PLAN_WITHHELD, JF_QUESTION_WITHHELD, answerRun, forgetAnswerRun, forgetFormPlanRun, formPlanInFlight, formPlanRun, rememberAnswerHeld, rememberFormPlanHeld } from "./runner-lanes";
export { type ApplyRequest, type ApplyRunStatus, applyRunStatus, applyRunSteps, applyStateMark, checkApplyRun, noteHold, onApplySite, startApplyRun, stopApplyRun, stopApplyRunOfJob, sweepEarlierApply } from "./runner-apply";
export { runCleanups } from "./runner-pidfile";
export { withDraftProgress, withoutDenialInputs } from "./runner-run-io";
export { type ApplyReason, APPLY_ACTIVE, APPLY_HOLDS_DOCUMENTS, applyActive, MAX_ANSWER_QUEUE, MAX_FINISHED_RUNS, MAX_FORM_PLAN_QUEUE, MAX_QUEUE, runLogDir } from "./runner-state";
export type { AnswerRunInfo, Availability, ErrorWord, FormPlanRunInfo, Outcome, RunState, RunStatus, RunVia, StartHooks, StartResult } from "./runner-state";
export { activeFindMode, activeRunInfo, busyMessage, dismissRun, extensionRunStatus, getRunStatus, isQueued, listRuns, publicStatus, runnerLoad } from "./runner-status";

/** Test seams. */
export function setRunnerTestHooks(hooks: { branch?: BranchProbe | null; timings?: Partial<RunnerState["timings"]> | null; clock?: (() => number) | null; autoScore?: boolean; autoLinks?: boolean } = {}): void {
  if (hooks.autoScore !== undefined) state.autoScore = hooks.autoScore;
  if (hooks.autoLinks !== undefined) state.autoLinks = hooks.autoLinks;
  if (hooks.branch !== undefined) state.branchProbe = hooks.branch;
  if (hooks.clock !== undefined) state.clock = hooks.clock;
  if (hooks.timings !== undefined) state.timings = { timeoutMs: null, graceMs: KILL_GRACE_MS, ...(hooks.timings ?? {}) };
}

export function resetRunnerForTests(): void {
  for (const run of allRuns()) if (run.child) signalGroup(run.child, "SIGKILL");
  if (state.pidFile) removeFile(state.pidFile);
  state.pidFile = null;
  dropQueue();
  dropLaneQueues();
  for (const kind of LANE_KINDS) {
    state.lanes[kind].runs = new Map();
    state.lanes[kind].history = new Map();
    state.lanes[kind].pending = 0;
  }
  if (state.apply.slot?.timer) clearInterval(state.apply.slot.timer);
  state.apply = { slot: null, runs: new Map() };
  state.draining = false;
  state.indexChain = Promise.resolve();
  state.pendingChains = new Set();
  state.reindexDue = false;
  state.ownWrites = 0;
  state.readying = new Set();
  state.runs = new Map();
  state.statuses = new Map();
  state.finished = [];
  state.claudeBin = undefined;
  state.pendingWrites = 0;
  state.startCleaned = false;
  state.availCache = new Map();
  setRunnerTestHooks({ branch: null, timings: null, clock: null, autoScore: false, autoLinks: false }); // a test of scoring or the link lookup after a search turns it on
}

/** A run recorded by an earlier server process that is still alive blocks tracker writes too: it may be writing. */
function earlierRunMessage(): string | null {
  let pgid: number | null;
  try {
    pgid = earlierRun(localConfig());
  } catch {
    return null; // not configured here: nothing to look for
  }
  return pgid === null ? null : EARLIER_RUN(pgid);
}

export type WriteGate = { ok: true; end: () => void } | { ok: false; message: string };

/**
 * Take the tracker-write side of the lock. It fails while a run is active (a doctor run excepted: it writes no tracker file), and while it is
 * held a run cannot start, so a write and a run never overlap. Checking and taking are one synchronous step, so two requests cannot both pass.
 * Writes do not block each other (they queue behind one another elsewhere).
 */
export function beginWrite(): WriteGate {
  // A doctor run writes nothing under the tracker (one Gmail search, one result file in the runs folder), so it does not hold a write back. Every other kind does.
  const working = [...state.runs.values()].find((run) => run.kind !== "doctor");
  const busy = (working ? workingOn(working) : null) ?? (state.ownWrites > 0 ? TRACKER_BUSY : null) ?? earlierRunMessage();
  if (busy) return { ok: false, message: busy };
  state.pendingWrites += 1;
  let ended = false;
  return {
    ok: true,
    end: () => {
      if (ended) return;
      ended = true;
      state.pendingWrites -= 1;
      if (state.pendingWrites === 0) drainQueue(); // a queue head the write held back may start now
    },
  };
}

/** Run a tracker write under the gate; `busy` builds the 409 answer. */
export async function withWriteGate<T>(work: () => Promise<T>, busy: (message: string) => T): Promise<T> {
  const gate = beginWrite();
  if (!gate.ok) return busy(gate.message);
  try {
    return await work();
  } finally {
    gate.end();
  }
}

/** The queued entry a cancel names, by run_id or by job; a cancel with no name never takes one. */
function queuedEntry(target: { run_id?: string; job?: string }): QueueEntry | undefined {
  if (target.run_id !== undefined) return state.queue.find((entry) => entry.runId === target.run_id);
  return target.job === undefined ? undefined : state.queue.find((entry) => entry.job === target.job);
}

/** Take an entry out of the queue (Remove, or the panel's Cancel): it ends as a cancelled run that never started, and its caller's reservation goes back. */
function removeQueued(entry: QueueEntry): RunStatus {
  state.queue = state.queue.filter((other) => other !== entry);
  const cancelled: RunStatus = { ...queuedStatus(entry, 0), state: "cancelled", queue_position: undefined };
  state.statuses.set(entry.runId, cancelled);
  recordFinished(entry.runId);
  entryDropped(entry);
  return cancelled;
}

/** The run a cancel names: by run_id, else the newest run of the job, else the one active run when exactly one exists (with two or more and no name, none). */
function runToCancel(target: { run_id?: string; job?: string }): ActiveRun | undefined {
  const runs = [...state.runs.values()];
  if (target.run_id !== undefined) return runs.find((run) => run.runId === target.run_id);
  if (target.job !== undefined) return runs.reverse().find((run) => run.job === target.job);
  return runs.length === 1 ? runs[0] : undefined;
}

/**
 * Cancel a run (SIGTERM to its group, then SIGKILL after the grace period). Cancelling while it is still starting stops it before launch.
 * Without a target it cancels the one active run; with several and no target nothing changes. The answer is the cancelled run's status, or the
 * runner's current one when nothing was cancelled.
 */
export function cancelRun(target: { run_id?: string; job?: string } = {}): RunStatus {
  const waiting = queuedEntry(target);
  if (waiting) return removeQueued(waiting);
  const run = runToCancel(target);
  if (!run || run.exited) return run ? (state.statuses.get(run.runId) ?? getRunStatus()) : getRunStatus(target.job); // a run whose child has closed (a find run closing its folder) has ended: its outcome stands
  run.cancelled = true;
  if (run.child) {
    terminate(run.child);
    return publicStatus(state.statuses.get(run.runId) ?? IDLE);
  }
  const cancelled = cancelledStatus(run);
  state.statuses.set(run.runId, cancelled);
  recordFinished(run.runId);
  return cancelled;
}

/**
 * Stop one run of a lane: a waiting request leaves the list (it ends cancelled), a running one is stopped as any run is. False when there is none to stop.
 * An answer's waiting request gives its caller's reservation back. A plan's does not: `jf form-plan request` has already run the withheld test on the form, so a refund here would
 * let a cancel turn the slot into a free probe for the comp figure; its folder is cleared instead.
 */
function cancelLaneRun(kind: LaneKind, job: string, n: number): boolean {
  const lane = state.lanes[kind];
  const waiting = waitingEntry(kind, job, n);
  if (waiting) {
    lane.queue = lane.queue.filter((entry) => entry !== waiting);
    const wasLaunching = lane.launching.delete(waiting); // launchWaiting sees the delete and does not launch
    rememberLane(kind, job, n, { state: "cancelled", error: null, maxChars: waiting.maxChars });
    if (kind === "form-plan") clearPlanFolder(job, n);
    else laneDropped(waiting);
    if (wasLaunching) drainLane(kind); // the place it held is free
    return true;
  }
  const run = runningEntry(kind, job, n);
  if (!run || run.exited) return false;
  run.cancelled = true;
  if (run.child) terminate(run.child);
  return true;
}

/** Stop one answer. No route calls this today; shutdown and the tests do. */
export const cancelAnswerRun = (job: string, n: number): boolean => cancelLaneRun("answer", job, n);

/** Stop one form plan: a waiting request leaves the list, a running one is stopped. */
export const cancelFormPlanRun = (job: string, n: number): boolean => cancelLaneRun("form-plan", job, n);

/**
 * Stop the plan this job has waiting or running, if any: a job that leaves `tailored` (a status move, a recorded application) takes no plan, `jf` clears its plan folder, and a run that
 * went on would bill into a folder that is gone. False when the job has none.
 */
export function cancelFormPlanOfJob(job: string): boolean {
  const n = formPlanInFlight(job);
  return n === null ? false : cancelFormPlanRun(job, n);
}

/** Called when the server is going down: every child and everything it started must not outlive it. */
export function shutdownRunner(): void {
  const runs = allRuns();
  for (const run of runs) {
    run.cancelled = true; // a start still under way stops at its next step
    if (run.child) signalGroup(run.child, "SIGKILL");
  }
  // Every child is down before any cleanup runs, and each cleanup is its own try: one that throws leaves neither another child nor the queue nor the pid file behind.
  runCleanups([
    ...runs.map((run) => run.cleanup), // a find run's files go even before its child exists (the id may already be minted)
    dropQueue, // a queued request never runs: what its caller reserved goes back
    dropLaneQueues, // and so does a waiting answer or form-plan request
    () => { if (state.pidFile !== null) removeFile(state.pidFile); },
  ]);
  state.pidFile = null;
}

/** A listener replaces Node's default action for a signal, so when this handler is the only one it re-raises the signal. */
export const shouldReraise = (listenerCount: number): boolean => listenerCount === 1;

const SHUTDOWN_SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"] as const;

export function onShutdownSignal(signal: (typeof SHUTDOWN_SIGNALS)[number]): void {
  shutdownRunner();
  if (!shouldReraise(process.listenerCount(signal))) return;
  process.off(signal, signalHandlers[signal]);
  process.kill(process.pid, signal);
}

export const signalHandlers = {
  SIGTERM: () => onShutdownSignal("SIGTERM"),
  SIGINT: () => onShutdownSignal("SIGINT"),
  SIGHUP: () => onShutdownSignal("SIGHUP"),
};

/**
 * The child is in its own process group, so a stop signal to the server's group no longer reaches it by itself:
 * these handlers kill the child's group first. Registered once per process, whatever number of module copies load.
 * A hard kill of the server skips them; the pid file is how the next start finds the leftover.
 */
export function hookShutdown(): void {
  if (state.hooked) return;
  state.hooked = true;
  for (const signal of SHUTDOWN_SIGNALS) process.on(signal, signalHandlers[signal]);
  process.on("exit", shutdownRunner);
}
hookShutdown();
