/** The recursive core of the runner: launching and watching a child, ending a run, a search's follow-on runs, starting a run, the tailor queue's drain, and the lane runs' launch, drain and end. These call each other (a run's end starts a follow-on, a start launches a run, a drain starts a queue head), so they live in one module; everything they only read is in the modules below. Like runner.ts it needs code-owner review. */
import path from "node:path";
import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, realpathSync, writeSync } from "node:fs";
import { JOB_REF } from "./actions";
import { type LocalConfig } from "./config";
import { getData } from "./data";
import { runJf } from "./jf";
import type { LocalJob } from "./types";
import { appendSteps, createStepper, isResultEvent, type RunStep } from "./run-steps";
import { createLineReader } from "./run-stream";
import { availability, resolveClaude } from "./runner-availability";
import { budgetFor, buildArgv, DEFAULT_TAILOR_PROFILE, FIND_LINK_STATUSES, FIND_RUN_ID, KINDS, maxTurnsFor, RUN_KINDS, runnerSettingsPath, type RunOptions, timeoutFor } from "./runner-config";
import { newDoctorRunId, parseDoctorResult } from "./runner-doctor";
import { cleanAllEmailScratch, cleanEmailScratch, createCounterFile, newRunNonce, parseEmailResult, readDraftsCreated, removeCounterFile, removeCounterFiles, snapshotEmail, summariseEmail } from "./runner-email";
import { cleanFindScratch, countLinkable, countUnscored, parseFindResult, summariseFind } from "./runner-find";
import { closeFindRun, findRequest, handOverLinks, prepareFind, type StartOptions } from "./runner-find-start";
import { answerRequest, checkAfterRun, COULD_NOT_START, documentsBeingDrafted, DRAFTING, failWaiting, formPlanRequest, laneDropped, placesUsed, rememberLane, seatsTaken, startFailure, stillAllowed } from "./runner-lanes";
import { PID_FILE, recordChild, reservePidFile, runCleanups, signalGroup, terminate, unlistRun } from "./runner-pidfile";
import { ensurePosting, needsPosting } from "./runner-posting";
import { ensurePursuing } from "./runner-pursuing";
import { applySaid, draftFiles, linkJobOf, openLog, parseResultEvent, RESULT_LINE, resultMarker, runEnv, saveDoctorResult, STDERR_TAIL_BYTES, tailOf, withoutDenialInputs } from "./runner-run-io";
import { cancelledStatus, chainOrigin, emailSeeds, entryDropped, failEntry, nextEntry, onlySharedRuns, queueBlock, startRefusal, tailorRefusal, takePanelSlot } from "./runner-start-rules";
import { type ActiveRun, type ErrorWord, forgetAvailability, IDLE, isLaneKind, isSideKind, type LaneEntry, type LaneKind, laneNumber, LANES, MAX_QUEUE, newRunId, type Outcome, type QueueEntry, recordFinished, type RunChain, runsDir, runsOf, type RunState, type RunStatus, type RunVia, type StartHooks, type StartResult, state } from "./runner-state";
import { queuedStatus, TAIL_HIDDEN } from "./runner-status";

/** How long a queue head held back only by a tracker write waits before it looks again (a write that ends drains the queue at once). */
const QUEUE_RETRY_MS = 2_000;

function finish(run: ActiveRun, cfg: LocalConfig, started: string, code: number | null, resultEvent: Record<string, unknown> | null, stderr: string, spawnFailed: boolean): void {
  if (runsOf(run.kind).get(run.runId) !== run) return; // the runner was reset (tests) while this child was ending
  const { kind, job } = run;
  const result = parseResultEvent(resultEvent);
  const wasCancelled = run.cancelled;
  const timedOut = run.timedOut;
  const draftsCreated = readDraftsCreated(run.counter?.file ?? null, run.counter?.nonce ?? null); // the hook's own count, before the counter file goes
  run.cleanup(); // the child is gone: its scratch files and counter file go before anything is read back
  const ended = !wasCancelled && code === 0 && !result.isError;
  const block = kind === "check-email" && ended ? parseEmailResult(result.text) : null;
  const findBlock = kind === "find-jobs" && ended ? parseFindResult(result.text) : null;
  const doctorBlock = kind === "doctor" && ended ? parseDoctorResult(result.text) : null;
  const checkEmail = kind === "check-email" && run.before
    ? summariseEmail(cfg.root, job, run.before, block, block === null && result.text.includes("CHECK_EMAIL_RESULT:") ? "invalid" : "missing", draftsCreated)
    : null;
  // A Check email run that moved a tailored job on: `jf set-status` cleared that job's plan folder, so a plan run of it must not go on billing into a folder that is gone.
  // `cancelFormPlanOfJob` lives in runner.ts, which imports this module, so it is loaded when needed. The stop is at the run's end, not at the move (the run's own `jf` calls are outside this code).
  if (checkEmail?.status_change?.from === "tailored") void import("./runner").then((runner) => { runner.cancelFormPlanOfJob(job); runner.stopApplyRunOfJob(job); }, () => undefined);
  // The counts of a find run are the candidate file's, read after the run's scratch files are gone (the file stays); the model's line gives a flag and cleaned notes.
  const find = kind === "find-jobs" && run.options.mode
    ? summariseFind({
      root: cfg.root, run: job, mode: run.options.mode, target: run.options.mode === "links" ? run.origin?.run : run.options.target,
      scoredBefore: run.scoredBefore, suggestedBefore: run.suggestedBefore, block: findBlock,
    })
    : null;
  let outcome: Outcome = null;
  if (kind === "tailor" && !wasCancelled) outcome = resultMarker(result.text);
  else if (kind === "check-email" && ended) outcome = block ? "ok" : "failed";
  else if (kind === "find-jobs" && ended) outcome = findBlock ? "ok" : "failed";
  else if (kind === "doctor" && ended) outcome = saveDoctorResult(cfg, doctorBlock) ? "ok" : "failed";
  else if (kind === "answer" && ended) outcome = resultMarker(result.text, "ANSWER_RESULT");
  else if (kind === "form-plan" && ended) outcome = resultMarker(result.text, "FORM_PLAN_RESULT");
  else if (kind === "apply") {
    run.said = applySaid(result);
    outcome = ended && run.said === "finished" ? "ok" : "unknown";
  }
  let next: RunState = code === 0 && !result.isError ? "done" : "failed";
  let error: ErrorWord = null;
  if (spawnFailed) error = "could-not-start";
  else if (timedOut) error = "timeout";
  else if (/budget/i.test(result.subtype)) error = "budget";
  else if (next === "failed" && !wasCancelled) error = "claude-error";
  if (isSideKind(kind) && next === "done" && outcome !== "ok") {
    next = "failed"; // a run that says failed, or that says nothing the runner can read, has no draft or plan to trust (the files still decide what is shown)
    error = outcome === "failed" ? "reported-failure" : "no-result";
  }
  if (next === "done" && outcome === "failed") {
    next = "failed";
    error = kind === "tailor" ? "reported-failure" : "no-result";
  }
  if (wasCancelled) {
    next = "cancelled";
    error = null;
  }
  unlistRun(run);
  endRun(run, {
    state: next, kind, job, started_at: started, exit_code: code, cost_usd: result.cost, outcome, error,
    files: kind === "tailor" ? draftFiles(cfg, job) : [], tail: TAIL_HIDDEN.includes(kind) ? [] : tailOf((result.text || stderr).replace(RESULT_LINE, ""), cfg), check_email: checkEmail,
    find, via: run.via, find_mode: run.options.mode ?? null, search: run.handoff,
    steps: run.steps.steps, steps_dropped: run.steps.dropped, last_event_at: run.lastEventAt, run_id: run.runId, entry_id: run.entryId, target: run.target, ...linkJobOf(run),
  });
}

/** The run is over: its final status is kept with the newest finished ones, and the run leaves the map that holds the runner busy. */
function endRun(run: ActiveRun, status: RunStatus): void {
  if (run.onEnd !== undefined) return run.onEnd(status); // an apply run: runner-apply.ts
  if (isLaneKind(run.kind)) {
    endLaneRun(run, status.state, status.error); // a lane keeps no status, no finished entry and runs no index
    return;
  }
  state.statuses.set(run.runId, status);
  recordFinished(run.runId);
  state.runs.delete(run.runId);
  forgetAvailability();
  if (run.kind === "tailor") state.reindexDue = true;
  reindexWhenIdle();
}

export const TRACKER_BUSY = "The tracker is being updated; try again in a moment.";

/**
 * Parallel tailor runs each end with `jf index`, and one of them may write the index before another's `job.md` is final, so once no run is
 * active the runner runs it once more (a promise chain): the index is whole after the last run. Not before: while a run is active every
 * writer is held back, and this is a write too, so it counts as one (`pendingWrites`: no run starts and no queue entry starts under it) and
 * `beginWrite` refuses while it runs (Commit and the other writers never stage an INDEX.md that is then rewritten). A failure is not the run's.
 */
function reindexWhenIdle(): void {
  if (!state.reindexDue || state.runs.size > 0) return;
  state.reindexDue = false;
  const finished = beginOwnWrite();
  state.indexChain = state.indexChain.then(() => runJf(["index"]).then(() => undefined, () => undefined)).then(finished, finished);
}

/** A tracker write of the runner's own starts: until the function it returns is called, no run, queue entry or other write starts. */
function beginOwnWrite(): () => void {
  const held = state.statuses; // the maps are replaced when the runner is reset (tests): a write that ends after that is not the new state's
  state.ownWrites += 1;
  state.pendingWrites += 1;
  return () => {
    if (state.statuses !== held) return;
    state.ownWrites -= 1;
    state.pendingWrites -= 1;
    if (state.pendingWrites === 0) drainQueue(); // a queue head the write held back may start now
  };
}

/** Make a tailor job ready to start: its posting text first (a job without one stays where it is), then the move to pursue. Null, or the refusal sentence. */
async function readyJob(job: string, found: { status: string; jd_empty?: boolean; jd_fetchable?: boolean }, via: RunVia, cancelled: () => boolean = () => false): Promise<string | null> {
  const problem = await ensurePosting(job, found, via);
  return problem !== null || cancelled() ? problem : ensurePursuing(job, found.status, via);
}

/** The child has closed. A find run's folder is closed first (jf runs, so this waits), still holding the runner; then the status is set. */
async function settle(run: ActiveRun, cfg: LocalConfig, started: string, code: number | null, resultEvent: Record<string, unknown> | null, stderr: string, spawnFailed: boolean): Promise<void> {
  if (runsOf(run.kind).get(run.runId) !== run) return; // the runner was reset (tests) while this child was ending
  if (isSideKind(run.kind)) {
    finish(run, cfg, started, code, resultEvent, stderr, spawnFailed); // no folder to close, no chain, and the main queue is not its business
    return;
  }
  await handOverLinks(cfg, run, run.options.mode); // before the folder is closed: closing removes links.json
  await closeFindRun(cfg, run);
  finish(run, cfg, started, code, resultEvent, stderr, spawnFailed);
  try {
    // A chain comes before the queue: the scoring run starts first, then (when no scoring run started or after it) the link lookup, and only then is the queue looked at.
    if (!(await scoreAfterSearch(cfg, run))) await linksAfterSearch(cfg, run);
  } finally {
    drainQueue();
  }
}

/**
 * Every search ends scored (owner request, 2026-11-06): a search that left unscored results starts the scoring run itself, with its own
 * budget and containment, as the manager's run. A refusal or a failure here costs nothing: the page keeps its Score button for that run.
 */
async function scoreAfterSearch(cfg: LocalConfig, run: ActiveRun): Promise<boolean> {
  const mode = run.options.mode;
  if (!state.autoScore || run.kind !== "find-jobs" || (mode !== "alerts" && mode !== "boards" && mode !== "free")) return false;
  const finished = state.statuses.get(run.runId);
  try {
    if (finished === undefined || finished.state !== "done" || state.runs.size > 0 || countUnscored(cfg.root, run.job) === 0) return false;
  } catch {
    return false;
  }
  // No gap a poll can land in: the page goes from the search straight to "scoring", before the first await. The placeholder is the scoring run's
  // own status entry (its run_id is minted here and handed to the run that starts), so the panel never lists a second, ghost entry.
  const search = { find: finished.find, cost_usd: finished.cost_usd };
  const entryId = finished.entry_id ?? run.runId;
  const chain: RunChain = { runId: newRunId(), entryId, handoff: search, origin: mode === "alerts" ? { run: run.job, via: run.via } : undefined }; // only an alerts search's chain ends in the link lookup
  state.statuses.set(chain.runId, { ...IDLE, state: "running", kind: "find-jobs", job: run.job, started_at: finished.started_at, via: "manager", find_mode: "score", search, run_id: chain.runId, entry_id: entryId });
  state.pendingChains.add(chain.runId); // direct starts wait for it, as the queue does
  let started = false;
  let slot: { release: () => void } | null = null;
  try {
    slot = run.via === "extension" ? await takePanelSlot(cfg) : null;
    if (run.via !== "extension" || slot !== null) started = (await startRunAs(cfg, "find-jobs", null, "manager", { mode: "score", target: run.job }, chain)).ok;
  } catch {
    // the Score button is still there
  } finally {
    state.pendingChains.delete(chain.runId); // started (it is in the runs map now) or not
  }
  if (!started) {
    if (slot !== null) slot.release();
    const placeholder = state.statuses.get(chain.runId);
    if (placeholder?.state === "running" && !state.runs.has(chain.runId)) state.statuses.delete(chain.runId); // not started: the search's own entry stands
  }
  return started;
}

/**
 * The chain of an alerts search ends with one link lookup (a `links` run, the manager's own): when the search itself leaves nothing to score, or
 * after its scoring run (whatever its outcome, unless the owner cancelled it), and some LinkedIn result still has no application link. It goes in the
 * same panel entry, with no gap a poll can land in (the placeholder is shown before the first await). A search the panel started takes a slot of the
 * panel's daily cap for it; no slot, no run. A refusal or a failure to start costs nothing: the finished sections stand.
 */
async function linksAfterSearch(cfg: LocalConfig, ended: ActiveRun): Promise<void> {
  const origin = chainOrigin(ended);
  if (!state.autoLinks || origin === null) return;
  const finished = state.statuses.get(ended.runId);
  try {
    if (finished === undefined || ended.cancelled || state.runs.size > 0) return;
    if (ended.options.mode === "alerts" && finished.state !== "done") return; // a search that failed has no results to look up
    if (countLinkable(cfg.root, origin.run) === 0) return;
  } catch {
    return;
  }
  const chain: RunChain = { runId: newRunId(), entryId: ended.entryId, handoff: null, origin };
  state.statuses.set(chain.runId, { ...IDLE, state: "running", kind: "find-jobs", job: origin.run, started_at: new Date().toISOString(), via: "manager", find_mode: "links", run_id: chain.runId, entry_id: ended.entryId });
  state.pendingChains.add(chain.runId);
  let started = false;
  let slot: { release: () => void } | null = null;
  try {
    slot = origin.via === "extension" ? await takePanelSlot(cfg) : null;
    if (origin.via !== "extension" || slot !== null) started = (await startRunAs(cfg, "find-jobs", null, "manager", { mode: "links", target: origin.run }, chain)).ok;
  } catch {
    // the finished sections stand
  } finally {
    state.pendingChains.delete(chain.runId);
  }
  if (!started) {
    if (slot !== null) slot.release();
    const placeholder = state.statuses.get(chain.runId);
    if (placeholder?.state === "running" && !state.runs.has(chain.runId)) state.statuses.delete(chain.runId);
  }
}

/** The ending threw: finish is tried once more, and if that throws too the runner is released with a plain failed status, so it can never stay busy. */
function retryEnd(run: ActiveRun, cfg: LocalConfig, started: string, code: number | null, resultEvent: Record<string, unknown> | null, stderr: string, spawnFailed: boolean): void {
  try {
    finish(run, cfg, started, code, resultEvent, stderr, spawnFailed);
    drainQueue();
  } catch {
    if (runsOf(run.kind).get(run.runId) !== run) return;
    try {
      run.cleanup(); // the scratch files still go (mail text must not stay for a `git add`) even when the ending itself keeps failing
    } catch {
      // `jf validate` reports a leftover run folder
    }
    try {
      unlistRun(run);
    } catch {
      // the pid file is the next start's to judge: a stale one names a group that is gone
    }
    endRun(run, {
      ...IDLE, state: "failed", kind: run.kind, job: run.job || null, started_at: started, exit_code: code, error: "claude-error", via: run.via,
      steps: run.steps.steps, steps_dropped: run.steps.dropped, last_event_at: run.lastEventAt, run_id: run.runId, entry_id: run.entryId, target: run.target, ...linkJobOf(run),
    });
    drainQueue();
  }
}

export function launch(run: ActiveRun, cfg: LocalConfig, bin: string): void {
  const { kind, job } = run;
  const started = new Date().toISOString();
  const argv = buildArgv({
    kind, job, repo: realpathSync(cfg.repo), configDir: path.dirname(cfg.pairTokenFile), settingsFile: runnerSettingsPath(cfg.repo),
    budgetUsd: budgetFor(kind), maxTurns: maxTurnsFor(kind), allowedNext: run.allowedNext, options: run.options, profile: run.profile,
  });
  let counter: { nonce: string; file: string } | null = null;
  if (kind === "check-email") {
    // Scratch files of every job go first (Write must never meet a file it has not read, and a leftover holds mail text), then the
    // tracker is looked at, so the result counts only this run. The counter file is made in the runs folder, which the run cannot touch.
    run.cleanup = () => {
      cleanEmailScratch(cfg.root, job);
      removeCounterFile(counter?.file ?? null);
    };
    cleanAllEmailScratch(cfg.root);
    run.before = snapshotEmail(cfg.root, job);
  }
  const log = openLog(cfg, kind, job, run.via, laneNumber(run));
  const logFd = log.fd;
  run.logName = log.name;
  if (kind === "check-email") {
    removeCounterFiles(runsDir(cfg)); // counter files of runs that were killed
    const nonce = newRunNonce();
    counter = { nonce, file: createCounterFile(runsDir(cfg), nonce) };
    run.counter = counter;
  }
  let logOpen = true;
  const closeLog = () => {
    if (logOpen) closeSync(logFd);
    logOpen = false;
  };
  let child: ChildProcess | null = null;
  try {
    reservePidFile(path.join(runsDir(cfg), PID_FILE), run, started, cfg); // before the spawn: a refusal here means no child exists
    // detached: the child gets its own process group (and session), so one signal reaches everything it started.
    // Server shutdown does not rely on the shared group any more: the signal handlers below kill this group.
    child = spawn(bin, argv, { cwd: cfg.repo, env: runEnv(cfg, run, counter) as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe"], detached: true });
    child.on("error", () => undefined); // a claude that cannot run has no pid, so the next line throws before `watch` listens: without a listener the event would end the server
    run.child = child;
    recordChild(child, run);
    watch(run, cfg, child, logFd, closeLog, started);
  } catch (error) {
    // Anything that fails once the child exists must not leave it running untracked: stop its group first, then let the caller clear the state.
    if (child) signalGroup(child, "SIGKILL");
    // Each step on its own: a pid-file rewrite that fails here (the error that got us here may repeat) must not leave the counter file or the log open.
    runCleanups([() => unlistRun(run), () => removeCounterFile(counter?.file ?? null), closeLog]);
    throw error;
  }
  if (isSideKind(kind)) return; // a side run keeps no status entry: nothing but `answerRun`, `formPlanRun` and `applyRunStatus` show it
  state.statuses.set(run.runId, {
    ...IDLE, state: "running", kind, job, started_at: started, via: run.via, find_mode: run.options.mode ?? null, search: run.handoff, run_id: run.runId, entry_id: run.entryId, target: run.target, ...linkJobOf(run),
  });
}

/**
 * Read the child's stream line by line, enforce the timeout and settle the run when the child ends. Each line is a JSON event: the
 * final `result` event is kept (the last one wins), every other event goes to the stepper, which gives masked labels from a fixed
 * table. Neither the stream nor the model's text is stored: the log gets the header (written at open), the result event as one line
 * (or `# no result event`) and the last 4096 bytes of stderr, all at the end.
 */
function watch(run: ActiveRun, cfg: LocalConfig, child: ChildProcess, logFd: number, closeLog: () => void, started: string): void {
  let stderr: Buffer = Buffer.alloc(0);
  let resultEvent: Record<string, unknown> | null = null;
  let spawnFailed = false;
  const startedMs = Date.parse(started);
  const stepper = createStepper({
    kind: run.kind, mode: run.options.mode ?? null, budgetUsd: budgetFor(run.kind), allowedTools: KINDS[run.kind].allowedTools(run.job, cfg.repo, run.allowedNext, run.options),
  });
  const onLine = (line: string): void => {
    const nowMs = Date.now();
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      event = undefined; // not JSON: no step, but the child is alive
    }
    let steps: RunStep[] = [];
    if (isResultEvent(event)) resultEvent = event;
    else if (event !== undefined) steps = stepper.push(event, Math.floor((nowMs - startedMs) / 1000));
    run.lastEventAt = new Date(nowMs).toISOString();
    if (steps.length > 0) run.steps = appendSteps(run.steps, steps);
    if (isSideKind(run.kind)) return; // no status entry to refresh
    const current = state.statuses.get(run.runId);
    if (state.runs.get(run.runId) !== run || current?.state !== "running") return;
    state.statuses.set(run.runId, { ...current, steps: run.steps.steps, steps_dropped: run.steps.dropped, last_event_at: run.lastEventAt });
  };
  const lines = createLineReader(onLine);
  const writeLogTail = (): void => {
    writeSync(logFd, `${resultEvent === null ? "# no result event" : JSON.stringify(withoutDenialInputs(resultEvent))}\n`);
    if (stderr.length > 0) writeSync(logFd, `${stderr.toString("utf8")}\n`);
  };
  child.stdout?.on("data", (c: Buffer) => lines.push(c));
  child.stderr?.on("data", (c: Buffer) => {
    stderr = Buffer.concat([stderr, c]).subarray(-STDERR_TAIL_BYTES);
  });
  const timer = setTimeout(() => {
    run.timedOut = true;
    terminate(child);
  }, state.timings.timeoutMs ?? timeoutFor(run.kind));
  timer.unref();
  child.once("error", () => {
    spawnFailed = true;
  });
  // When claude itself ends, whatever it left running in the group (a shell command, Chrome, an MCP server) goes too.
  child.once("exit", () => signalGroup(child, "SIGKILL"));
  child.once("close", (code) => {
    clearTimeout(timer);
    lines.end(); // a last line with no newline
    try {
      writeLogTail();
    } catch {
      // the log is a record, not the result: a write that fails must not keep the runner busy
    }
    closeLog();
    run.exited = true;
    const ended = [run, cfg, started, code, resultEvent, stderr.toString("utf8"), spawnFailed] as const;
    settle(...ended).catch(() => retryEnd(...ended));
  });
}

/** Start one run if every precondition holds. Tailor runs run up to three at once and, when they cannot start now for a reason that will pass, wait in a queue of up to 20; link runs go beside them, four runs in all, and are never queued; every other kind runs alone, and none starts while a tracker write is in flight. A find-jobs run takes no job: `jobRaw` is ignored and the run id comes from `jf`. A doctor run takes no job and no option (anything given is a 400) and mints its own run id. */
export const startRun = (cfg: LocalConfig, kindRaw: unknown, jobRaw: unknown, via: RunVia = "manager", startOptions: StartOptions = {}, hooks: StartHooks = {}): Promise<StartResult> =>
  startRunAs(cfg, kindRaw, jobRaw, via, startOptions, undefined, hooks);

/**
 * Queue a tailor request that cannot start now. It is checked as a start is (the job exists, is in scored, pursue or tailored and is not applied), then looked at again once that
 * answer is in, because a slot may have freed meanwhile (it then starts at once) and the same job may have been queued by a second request. A job with no posting text has it
 * fetched, and a scored job is moved to pursue, once the request is certain to wait for other tailor runs, so it shows in Pursuing while it waits; both are the runner's own
 * writes and hold the tracker (`beginOwnWrite`), and the queue is then looked at once more, because they took time. When the wait is for a run of another kind (or a write), both
 * wait for the entry's own start.
 */
async function enqueueTailor(cfg: LocalConfig, job: string, via: RunVia, hooks: StartHooks): Promise<StartResult> {
  const full = (): StartResult => ({ ok: false, code: 409, error: `The queue is full (${MAX_QUEUE} jobs).` });
  if (state.queue.length >= MAX_QUEUE) return full();
  let target: string;
  let found: LocalJob | undefined;
  try {
    found = (await getData()).jobs.find((j) => j.id === job);
    if (!found) return { ok: false, code: 404, error: "job not found" };
    const refusal = tailorRefusal(found, via);
    if (refusal !== null) return { ok: false, code: 422, error: refusal };
    target = `${found.company} · ${found.title}`;
  } catch {
    return { ok: false, code: 422, error: "Claude could not be started." };
  }
  // The same availability look as a start, before the request takes a place and its caller's slot: a run that cannot start must not wait for one.
  try {
    const avail = await availability("tailor", cfg, job);
    if (!avail.available) return { ok: false, code: 422, error: [avail.reason, avail.hint].filter(Boolean).join(" ") };
  } catch {
    return { ok: false, code: 422, error: "Claude could not be started." };
  }
  let again = startRefusal("tailor", job);
  if (again === null) return startRunAs(cfg, "tailor", job, via, {}, undefined, hooks); // a slot freed while the job was being checked
  if (!again.wait) return { ok: false, code: 409, error: again.message };
  if (state.queue.length >= MAX_QUEUE) return full();
  if ((found.status === "scored" || needsPosting(found)) && onlySharedRuns(job)) {
    const { readying } = state;
    const finished = beginOwnWrite();
    readying.add(job);
    const problem = await readyJob(job, found, via).finally(() => {
      readying.delete(job);
      finished();
    });
    if (problem !== null) return { ok: false, code: 422, error: problem };
    again = startRefusal("tailor", job); // the write took time: a slot may have freed, or a second request for the job may have got in
    if (again === null) return startRunAs(cfg, "tailor", job, via, {}, undefined, hooks);
    if (!again.wait) return { ok: false, code: 409, error: again.message };
    if (state.queue.length >= MAX_QUEUE) return full();
  }
  const entry: QueueEntry = { runId: newRunId(), cfg, job, via, target, hooks };
  state.queue.push(entry);
  state.statuses.set(entry.runId, queuedStatus(entry, state.queue.length));
  const status = queuedStatus(entry, state.queue.length);
  drainQueue();
  return { ok: true, status };
}

function armQueueRetry(): void {
  if (state.retryTimer !== null) return;
  state.retryTimer = setTimeout(() => {
    state.retryTimer = null;
    drainQueue();
  }, QUEUE_RETRY_MS);
  state.retryTimer.unref();
}

/** Start the head of the queue through the ordinary start path, as the entry's own run (it keeps the entry's run_id). A 409 keeps it queued; a 404 or 422 fails it. Returns true when it stays queued. */
async function startQueued(entry: QueueEntry): Promise<boolean> {
  const runs = state.runs;
  const result = await startRunAs(entry.cfg, "tailor", entry.job, entry.via, {}, { runId: entry.runId, entryId: entry.runId, handoff: null });
  if (state.runs !== runs) return false; // the runner was reset (tests) during the start: this entry belongs to the old state and must not touch the new one
  if (result.ok) return false;
  if (state.statuses.get(entry.runId)?.state === "cancelled") {
    entryDropped(entry); // cancelled while it was starting: it never ran
    return false;
  }
  if (result.code === 409) {
    state.queue.unshift(entry); // something else started first: it keeps its place at the front
    state.statuses.set(entry.runId, queuedStatus(entry, 1));
    return true;
  }
  failEntry(entry, result.error);
  return false;
}

/** Start queued entries while a slot is free, one at a time, the first that may start first. Called whenever a slot may have freed: a run ends or fails to start, the last pending write ends, an entry is added. */
export function drainQueue(): void {
  if (state.draining || state.queue.length === 0) return;
  const block = queueBlock();
  if (block === "run") return;
  if (block === "write") {
    armQueueRetry();
    return;
  }
  const entry = nextEntry();
  if (entry === undefined) return;
  state.queue = state.queue.filter((other) => other !== entry);
  state.draining = true;
  // shown as running from now: the start takes a few steps, and the entry must not vanish from the panel meanwhile
  state.statuses.delete(entry.runId);
  state.statuses.set(entry.runId, { ...queuedStatus(entry, 0), state: "running", queue_position: undefined, started_at: new Date().toISOString() });
  void startHead(entry);
}

/** One queue head's start, whatever happens in it: the drain flag is always released, and the next head or the retry always follows. */
async function startHead(entry: QueueEntry): Promise<void> {
  let held = false;
  const runs = state.runs;
  try {
    try {
      held = await startQueued(entry);
    } catch {
      if (state.runs === runs) failEntry(entry);
    }
  } catch {
    // failEntry itself threw: the entry is already out of the queue, and the queue goes on below
  } finally {
    if (state.runs === runs) {
      state.draining = false;
      if (held) armQueueRetry();
      else drainQueue();
    } // else the runner was reset (tests) while this start was going: the new state's drain flag and queue are not its business
  }
}

async function startRunAs(cfg: LocalConfig, kindRaw: unknown, jobRaw: unknown, via: RunVia, startOptions: StartOptions, chain?: RunChain, hooks: StartHooks = {}): Promise<StartResult> {
  const kind = RUN_KINDS.find((k) => k === kindRaw);
  if (!kind) return { ok: false, code: 400, error: "kind is not an allowed value" };
  if (kind === "apply") return { ok: false, code: 400, error: "an apply run is started by startApplyRun" };
  if (isLaneKind(kind)) return chain === undefined ? startLaneRun(kind, cfg, jobRaw, via, startOptions, hooks) : { ok: false, code: 400, error: `${kind === "answer" ? "an answer" : "a form-plan"} run is no follow-on` };
  const needsJob = KINDS[kind].needsJob;
  if (needsJob && (typeof jobRaw !== "string" || !JOB_REF.test(jobRaw))) return { ok: false, code: 400, error: "job is not a valid job reference" };
  if (kind === "doctor" && ((jobRaw !== undefined && jobRaw !== null) || Object.values(startOptions).some((value) => value !== undefined))) return { ok: false, code: 400, error: "the Doctor check takes no job and no options" };
  const request = kind === "find-jobs" ? findRequest(startOptions) : null;
  if (typeof request === "string") return { ok: false, code: 400, error: request };
  const job = needsJob ? (jobRaw as string) : kind === "doctor" ? newDoctorRunId() : ""; // a doctor run's id is made here; a find run's is minted by `jf`
  const linkJob = request?.mode === "link" ? request.job : undefined;
  const busy = startRefusal(kind, job, chain !== undefined, linkJob); // a chain (the queue head's own start, a search's scoring run) goes ahead of the queue
  if (busy) return kind === "tailor" && busy.wait && chain === undefined ? enqueueTailor(cfg, job, via, hooks) : { ok: false, code: 409, error: busy.message };
  // Only a score run's options carry its target (its rules read that run's candidates.json). A links run's target rides in its request.json, written by `jf`.
  const options: RunOptions = request ? { mode: request.mode, ...(request.mode === "score" ? { target: request.target } : {}) } : {};
  const runId = chain?.runId ?? newRunId();
  const run: ActiveRun = {
    runId, entryId: chain?.entryId ?? runId, target: null, ...(linkJob === undefined ? {} : { linkJob }), handoff: chain?.handoff ?? null, listed: false, pidInfo: null, startedAt: null,
    kind, maxChars: null, job, via, options, child: null, exited: false, cancelled: false, timedOut: false, allowedNext: [], profile: DEFAULT_TAILOR_PROFILE, seeds: null, before: null, counter: null, query: null, scoredBefore: null, suggestedBefore: null, origin: chain?.origin ?? null,
    logName: null, steps: { steps: [], dropped: 0 }, lastEventAt: null, cleanup: () => undefined,
  };
  // The synchronous twin of `jf candidates finish`, set before the id is minted (it reads the id when it runs): server shutdown calls it, the end of a run calls jf.
  if (request) run.cleanup = () => FIND_RUN_ID.test(run.job) && cleanFindScratch(cfg.root, run.job);
  state.runs.set(run.runId, run); // claimed before any await, so two quick requests cannot both start, and no write can slip in
  forgetAvailability();
  try {
    // The job the run is about: its own for tailor and check-email, the one a link run looks an application page up for.
    const tracked = needsJob ? job : request?.job;
    let tailored: LocalJob | null = null;
    if (tracked !== undefined) {
      const data = await getData();
      const found = data.jobs.find((j) => j.id === tracked);
      if (run.cancelled) return cancelledBeforeStart(run);
      if (!found) return refuse(run, 404, "job not found");
      run.target = `${found.company} · ${found.title}`;
      if (kind === "tailor") tailored = found;
      run.allowedNext = data.enums.transitions?.[found.status] ?? [];
      run.profile = { archetypes: data.owner?.archetypes ?? [], masterResumeDir: data.owner?.master_resume_dir ?? DEFAULT_TAILOR_PROFILE.masterResumeDir, siteOn: data.site_on !== false };
      const allowed = needsJob ? KINDS[kind].statuses : FIND_LINK_STATUSES;
      const what = needsJob ? KINDS[kind].label : "Finding an application link";
      const tailorProblem = kind === "tailor" ? tailorRefusal(found, via) : null;
      if (tailorProblem !== null) return refuse(run, 422, tailorProblem);
      if (kind !== "tailor" && allowed && !allowed.includes(found.status)) return refuse(run, 422, `${what} needs the job in ${allowed.join(" or ")}; it is ${found.status}.`);
    }
    const avail = await availability(kind, cfg, tracked, options);
    if (run.cancelled) return cancelledBeforeStart(run);
    if (!avail.available) return refuse(run, 422, [avail.reason, avail.hint].filter(Boolean).join(" "));
    if (tailored !== null && (tailored.status === "scored" || needsPosting(tailored))) {
      const problem = await readyJob(job, tailored, via, () => run.cancelled); // last step before launch: a start refused before the move leaves the job scored; once moved it stays pursue
      if (run.cancelled) return cancelledBeforeStart(run);
      if (problem !== null) return refuse(run, 422, problem);
      forgetAvailability();
    }
    if (kind === "check-email") {
      const seeds = await emailSeeds(job);
      if (run.cancelled) return cancelledBeforeStart(run);
      if (typeof seeds === "string") return refuse(run, 422, seeds);
      run.seeds = seeds;
    }
    if (request) {
      const problem = await prepareFind(cfg, run, request);
      if (run.cancelled || problem) {
        await closeFindRun(cfg, run); // the run id may be minted: its request file goes
        return run.cancelled ? cancelledBeforeStart(run) : refuse(run, 422, problem as string);
      }
    }
    if (state.runs.get(run.runId) !== run) return { ok: false, code: 409, error: "The runner was reset before Claude started." }; // reset (tests) during the awaits above: a launch now would spawn a child and put a `running` status into the new state, which holds the queue back
    launch(run, cfg, resolveClaude() as string);
    return { ok: true, status: state.statuses.get(run.runId) ?? IDLE };
  } catch {
    if (run.child) signalGroup(run.child, "SIGKILL"); // belt: launch already did, and the state is cleared only after
    await closeFindRun(cfg, run);
    return refuse(run, 422, "Claude could not be started.");
  }
}

/** The run did not start: it leaves the runs map (and only itself: other runs go on) and nothing is shown for it. */
function refuse(run: ActiveRun, code: 404 | 422, error: string): StartResult {
  state.runs.delete(run.runId);
  forgetAvailability();
  reindexWhenIdle(); // an earlier tailor run may have been waiting for this one to leave
  queueMicrotask(drainQueue); // the place it held may be what the queue was waiting for
  return { ok: false, code, error };
}

function cancelledBeforeStart(run: ActiveRun): StartResult {
  state.statuses.set(run.runId, cancelledStatus(run));
  recordFinished(run.runId);
  state.runs.delete(run.runId);
  forgetAvailability();
  reindexWhenIdle();
  queueMicrotask(drainQueue);
  return { ok: false, code: 409, error: "Cancelled before Claude started." };
}

/** A lane run is over (or was never started): it leaves the lane, a failure or a cancel is remembered, and the next waiting request may start. */
function endLaneRun(run: ActiveRun, outcome: RunState, error: ErrorWord): void {
  const kind = run.kind as LaneKind;
  state.lanes[kind].runs.delete(run.runId);
  const n = laneNumber(run);
  if (n !== undefined && (outcome === "failed" || outcome === "cancelled")) rememberLane(kind, run.job, n, { state: outcome, error, maxChars: run.maxChars });
  const entry = launchedLane.get(run);
  launchedLane.delete(run);
  if (n !== undefined && error === "could-not-start") {
    if (entry) laneDropped(entry); // the child never started and nothing was billed: what its caller reserved (the panel's daily slot) goes back
  } else if (n !== undefined) {
    checkAfterRun(kind, run.job, n, run.maxChars);
  }
  drainLane(kind);
}

/** Start one run of a lane now. False when it could not start (no claude, or the spawn failed); nothing is left in the lane then. */
function launchLane(entry: LaneEntry): { runId: string; startedAt: string } | null {
  const bin = resolveClaude();
  if (bin === null) return null;
  const runId = newRunId();
  const options: RunOptions = entry.kind === "answer" ? { answer: entry.n } : { formPlan: entry.n };
  const run: ActiveRun = {
    runId, entryId: runId, target: null, handoff: null, listed: false, pidInfo: null, startedAt: null,
    kind: entry.kind, maxChars: entry.maxChars, job: entry.job, via: entry.via, options, child: null, exited: false, cancelled: false, timedOut: false, allowedNext: [], profile: DEFAULT_TAILOR_PROFILE, seeds: null, before: null, counter: null,
    query: null, scoredBefore: null, suggestedBefore: null, origin: null, logName: null, steps: { steps: [], dropped: 0 }, lastEventAt: null, cleanup: () => undefined,
  };
  const lane = state.lanes[entry.kind];
  lane.runs.set(runId, run);
  launchedLane.set(run, entry);
  try {
    launch(run, entry.cfg, bin);
  } catch {
    lane.runs.delete(runId);
    return null;
  }
  return { runId, startedAt: run.startedAt ?? new Date().toISOString() };
}

/** What a launched run was asked by, so a child that fails to start after the request was accepted can hand back what its caller reserved. */
const launchedLane = new WeakMap<ActiveRun, LaneEntry>();

/** Check one waiting request again, then start it; a request that is no longer allowed ends failed and the next one gets the place. Never throws. */
async function launchWaiting(entry: LaneEntry): Promise<void> {
  const allowed = await stillAllowed(entry);
  if (!state.lanes[entry.kind].launching.delete(entry)) return; // dropped while it was checked (shutdown, tests): its caller already has its reservation back
  if (allowed && !documentsBeingDrafted(entry.job) && launchLane(entry) !== null) return;
  failWaiting(entry);
  drainLane(entry.kind);
}

/**
 * Start waiting requests of a lane while a place is free, first in, first out. Each is checked again first (the owner may have left the branch, or the job closed, since it was queued),
 * and holds its place while it is. One whose job began drafting meanwhile, that is no longer allowed or that cannot start ends failed and gives back what it reserved.
 */
export function drainLane(kind: LaneKind): void {
  const lane = state.lanes[kind];
  while (lane.queue.length > 0 && placesUsed(kind) < LANES[kind].parallel) {
    const entry = lane.queue.shift() as LaneEntry;
    if (documentsBeingDrafted(entry.job)) {
      failWaiting(entry);
      continue;
    }
    lane.launching.add(entry);
    launchWaiting(entry).catch(() => undefined);
  }
}

/**
 * Start one run of a side lane, or queue it. Each lane is its own: answers two at once with ten waiting, form plans two at once with five waiting, and nothing here asks or changes anything the
 * other kinds use. Every refusal that can be known is made before `jf` mints a number (one of the job's 99, which a refusal after the mint would burn), and the seat is
 * taken before the first await, so two requests cannot both take the last one. A refusal after the mint is rare (the job began drafting) and leaves a request file with no draft or plan.
 * `hooks.onDropped` fires only for a request that was queued (the caller got a 202 and its slot) and then never ran (failed to start, or shutdown; a waiting answer that is cancelled
 * too, a waiting plan that is cancelled does not: its slot stays used); a request refused here is its caller's to give back.
 */
async function startLaneRun(kind: LaneKind, cfg: LocalConfig, jobRaw: unknown, via: RunVia, options: StartOptions, hooks: StartHooks): Promise<StartResult> {
  if (typeof jobRaw !== "string" || !JOB_REF.test(jobRaw)) return startFailure(400, "job is not a valid job reference");
  const job = jobRaw;
  const request = kind === "answer" ? answerRequest(job, options, via, hooks) : formPlanRequest(job, options, via, hooks);
  if ("ok" in request) return request;
  const spec = LANES[kind];
  if (seatsTaken(kind) >= spec.parallel + spec.maxQueue) return startFailure(409, spec.full);
  if (documentsBeingDrafted(job)) return startFailure(409, DRAFTING);
  const lane = state.lanes[kind];
  lane.pending += 1; // the seat is held until this call has run or queued the request
  try {
    let found: { status: string };
    try {
      const jobs = (await getData()).jobs;
      const match = jobs.find((j) => j.id === job);
      if (!match) return startFailure(404, "job not found");
      found = match;
    } catch {
      return startFailure(422, COULD_NOT_START);
    }
    if (!spec.statuses.includes(found.status)) return startFailure(422, `${KINDS[kind].label} needs the job in ${spec.statuses.join(", ")}; it is ${found.status}.`);
    const avail = await availability(kind, cfg, job);
    if (!avail.available) return startFailure(422, [avail.reason, avail.hint].filter(Boolean).join(" "));
    const minted = await request.mint();
    if (typeof minted === "string") return startFailure(422, minted);
    if (documentsBeingDrafted(job)) return startFailure(409, DRAFTING);
    const entry: LaneEntry = { kind, cfg, job, n: minted, via, maxChars: request.maxChars, hooks };
    const numbered = kind === "answer" ? { answer: minted } : { formPlan: minted };
    const base: RunStatus = { ...IDLE, kind, job, via, ...numbered, state: "running", started_at: new Date().toISOString(), target: null };
    if (lane.queue.length === 0 && placesUsed(kind) < spec.parallel) {
      const launched = launchLane(entry);
      if (launched === null) return startFailure(422, COULD_NOT_START);
      return { ok: true, status: { ...base, run_id: launched.runId, entry_id: launched.runId, started_at: launched.startedAt } };
    }
    lane.queue.push(entry);
    return { ok: true, status: { ...base, state: "queued", started_at: null, queue_position: lane.queue.length } };
  } finally {
    lane.pending -= 1;
  }
}
