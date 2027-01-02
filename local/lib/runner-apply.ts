/**
 * The apply run: one application form filled in Chrome, one at a time. It is a lane of its own with a single place and no waiting list. Like a side lane it is in none of the runner's lists
 * and holds no tracker write back; unlike one it has a status and a Stop. Like runner.ts it needs code-owner review.
 *
 * Two places say what is going on. The state file (written by `jf apply-run`, read by the hook before every browser call) says whether Claude may act: here it is only read, and ended through
 * `jf`. The slot in memory says whether a process is there. `ended` is reported only when that process and everything it started is gone, because the extension then lets go of the page.
 */
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { JOB_REF } from "./actions";
import { type LocalConfig, localConfig } from "./config";
import { getData } from "./data";
import { runJf } from "./jf";
import { APPLY_REFUSALS, knownRefusal } from "./lane-refusals";
import { availability, resolveClaude } from "./runner-availability";
import { APPLY_JOB_STATUSES, DEFAULT_TAILOR_PROFILE, KINDS } from "./runner-config";
import { launch } from "./runner-core";
import { jfVia } from "./runner-find-start";
import { COULD_NOT_START, documentsBeingDrafted, DRAFTING, startFailure } from "./runner-lanes";
import { earlierApplyGroup, terminate } from "./runner-pidfile";
import { groupAlive, removeFile } from "./runner-process";
import { WRITE_PENDING } from "./runner-start-rules";
import { type ActiveRun, APPLY_ACTIVE, applyActive, type ApplyReason, type ApplySlot, applyStateFile, IDLE, isFile, newRunId, runsDir, type RunStatus, type RunVia, type StartResult, state } from "./runner-state";

/** How long Claude may be at work with no good hold report and nothing asked. The hook already refuses to act after seven seconds of it. */
const HOLD_LOST_MS = 120_000;
const CHECK_EVERY_MS = 5_000;
const JF_STATE_TIMEOUT_MS = 5_000; // a Stop never waits longer than this for `jf`
const GONE_EVERY_MS = 50;
const SWEEP_MS = 3_000;
const SETUP_FAILED = "Claude could not be started: the apply run could not be set up.";
const CANCELLED = "Stopped before Claude started.";

export interface ApplyRequest { urls: readonly string[]; files: readonly string[] }
export interface ApplyRunStatus { job: string; n: number | null; state: "starting" | "working" | "waiting" | "paused" | "ended"; reason: ApplyReason | null; started_at: string }

const clock = (): number => (state.clock ?? Date.now)();
const beside = (slot: ApplySlot, suffix: ".hold" | ".tab"): string => applyStateFile(slot.cfg, slot.job, slot.n as number).replace(/\.json$/, suffix);

/** What the state file says now, or null when it cannot be read (the hook then refuses everything, so nothing can go wrong in the page). */
function fileState(slot: ApplySlot): { state?: unknown; reason?: unknown; scan?: unknown; pending?: unknown } | null {
  if (slot.n === null) return null;
  try {
    const data: unknown = JSON.parse(readFileSync(applyStateFile(slot.cfg, slot.job, slot.n), "utf8"));
    return typeof data === "object" && data !== null ? data : null;
  } catch {
    return null;
  }
}

/** Why `jf` itself ended the run (the words of jobfinder/applyrun.py), or null: it did not, or only on the manager's own order. */
const JF_ENDED: Readonly<Record<string, ApplyReason>> = { "stopped waiting": "stopped-waiting", "pay asked": "pay-asked", "page changes": "page-changes" };
function jfReason(slot: ApplySlot): ApplyReason | null {
  const now = fileState(slot);
  return now?.state === "ended" && typeof now.reason === "string" ? (JF_ENDED[now.reason] ?? null) : null;
}

// ---- starting --------------------------------------------------------------------------------------------------------------

/** Take the one place. Synchronous: the second of two quick presses finds it taken. */
function claim(cfg: LocalConfig, job: string, hosts: readonly string[], via: RunVia): ApplySlot {
  const runId = newRunId();
  const run: ActiveRun = {
    runId, entryId: runId, target: null, handoff: null, listed: false, pidInfo: null, startedAt: null, kind: "apply", maxChars: null, job, via, options: {}, child: null, exited: false, cancelled: false, timedOut: false,
    allowedNext: [], profile: DEFAULT_TAILOR_PROFILE, seeds: null, before: null, counter: null, query: null, scoredBefore: null, suggestedBefore: null, origin: null, logName: null, steps: { steps: [], dropped: 0 }, lastEventAt: null,
    cleanup: () => dropHold(slot), onEnd: (status) => ended(slot, status),
  };
  const slot: ApplySlot = { cfg, job, n: null, hosts, run, startedAt: new Date().toISOString(), reason: null, ended: false, calmSince: clock(), stopping: null, timer: null };
  state.apply.slot = slot;
  state.apply.runs.set(runId, run);
  return slot;
}

/** `jf apply-run new`: the state file, the run folder and the number, or why not in words for the caller. */
async function mint(slot: ApplySlot, request: ApplyRequest): Promise<number | string> {
  try {
    const dir = runsDir(slot.cfg);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const done = await runJf(["apply-run", "new", slot.job, "--state-dir", dir], { stdin: JSON.stringify({ urls: request.urls, files: request.files }), via: jfVia(slot.run) });
    const number = done.code === 0 ? /^([1-9][0-9]?)\s*$/.exec(done.stdout) : null;
    if (number !== null) return Number(number[1]);
    const why = done.code === 0 ? null : knownRefusal(done.stderr, APPLY_REFUSALS);
    return why === null ? SETUP_FAILED : `Claude could not be started: ${why}.`;
  } catch {
    return SETUP_FAILED;
  }
}

/** Everything between the claim and the running child; the failure, or null. */
async function prepare(slot: ApplySlot, request: ApplyRequest): Promise<Extract<StartResult, { ok: false }> | null> {
  const { cfg, job, run } = slot;
  const found = (await getData()).jobs.find((one) => one.id === job);
  if (!found) return startFailure(404, "job not found");
  if (!APPLY_JOB_STATUSES.includes(found.status)) return startFailure(422, `${KINDS.apply.label} needs the job in ${APPLY_JOB_STATUSES.join(" or ")}; it is ${found.status}.`);
  const avail = await availability("apply", cfg, job);
  if (!avail.available) return startFailure(422, [avail.reason, avail.hint].filter(Boolean).join(" "));
  if (run.cancelled) return startFailure(409, CANCELLED);
  const minted = await mint(slot, request);
  if (typeof minted === "string") return startFailure(422, minted);
  slot.n = minted;
  if (run.cancelled) return startFailure(409, CANCELLED);
  run.options = { apply: minted, applyFiles: request.files.map((file) => path.basename(file)) };
  slot.calmSince = clock();
  launch(run, cfg, resolveClaude() as string);
  return null;
}

/** Nothing was started: the place is free again, and a run that was numbered is removed, so its number and folder are too. A start that was stopped stays visible as ended. */
async function release(slot: ApplySlot): Promise<void> {
  state.apply.runs.delete(slot.run.runId);
  if (slot.n !== null) await runJf(["apply-run", "clear", slot.job, String(slot.n), "--state-dir", runsDir(slot.cfg)], { timeoutMs: JF_STATE_TIMEOUT_MS }).catch(() => undefined);
  slot.ended = true;
  if (slot.reason === null && state.apply.slot === slot) state.apply.slot = null;
}

/** Start the run, or say why not. The caller (the panel's route) has checked the documents, the address and the day's limit. */
export async function startApplyRun(cfg: LocalConfig, jobRaw: unknown, request: ApplyRequest, via: RunVia): Promise<StartResult> {
  if (typeof jobRaw !== "string" || !JOB_REF.test(jobRaw)) return startFailure(400, "job is not a valid job reference");
  if (applyActive()) return startFailure(409, APPLY_ACTIVE);
  if (documentsBeingDrafted(jobRaw)) return startFailure(409, DRAFTING);
  if (state.pendingWrites > 0) return startFailure(409, WRITE_PENDING); // Approve is such a write: it makes the very files this run uploads
  const hosts = request.urls.filter((url) => URL.canParse(url)).map((url) => new URL(url).host); // one that does not parse is refused by `jf`
  const slot = claim(cfg, jobRaw, hosts, via);
  const failure = await prepare(slot, request).catch(() => startFailure(422, COULD_NOT_START));
  if (failure !== null) {
    await release(slot);
    return failure;
  }
  slot.timer = setInterval(checkApplyRun, CHECK_EVERY_MS);
  slot.timer.unref();
  const status: RunStatus = { ...IDLE, state: "running", kind: "apply", job: jobRaw, via, apply: slot.n as number, started_at: slot.startedAt, run_id: slot.run.runId, entry_id: slot.run.runId };
  return { ok: true, status };
}

// ---- status and the hold report --------------------------------------------------------------------------------------------

/**
 * The run as it is now, the last one once it has ended, or null (none since this manager started). While a run is being stopped it stays `working`, with the reason: `paused` would tell the
 * panel that the page is the applicant's.
 */
export function applyRunStatus(): ApplyRunStatus | null {
  const slot = state.apply.slot;
  if (slot === null) return null;
  const base = { job: slot.job, n: slot.n, reason: slot.reason, started_at: slot.startedAt };
  if (slot.ended) return { ...base, state: "ended" };
  if (slot.reason !== null) return { ...base, state: "working" };
  const now = fileState(slot);
  if (now?.state === "paused") return { ...base, state: "paused" };
  if (now?.pending) return { ...base, state: "waiting" };
  return { ...base, state: slot.run.child === null || !isFile(beside(slot, ".tab")) ? "starting" : "working" };
}

/** Whether an address is on the run's own site: https, and the very host it was given. */
export function onApplySite(url: string): boolean {
  const parsed = new URL(url);
  return parsed.protocol === "https:" && (state.apply.slot?.hosts.includes(parsed.host) ?? false);
}

/** Names the state file as it is now (it is replaced whole at every change), or null: a caller asks `jf` again only when this changed. */
export function applyStateMark(): string | null {
  const slot = state.apply.slot;
  const info = slot === null || slot.n === null ? undefined : statSync(applyStateFile(slot.cfg, slot.job, slot.n), { bigint: true, throwIfNoEntry: false });
  return slot === null || info === undefined ? null : `${slot.run.runId}:${info.ino}:${info.mtimeNs}:${info.size}`;
}

/** The steps the run has shown so far, from the fixed table of run-steps.ts. */
export const applyRunSteps = (): ActiveRun["steps"] => state.apply.slot?.run.steps ?? { steps: [], dropped: 0 };

function dropHold(slot: ApplySlot): void {
  if (slot.n !== null) removeFile(beside(slot, ".hold"));
}

/**
 * The panel's report on the page: the `scan` it holds the page for, or null when the page is not held. A good one, for the questions as they are sorted now and while Claude may act, is written
 * for the hook, which reads the scan in it. Any other takes the last good one away at once. True when Claude may act on it.
 */
export function noteHold(scan: string | null): boolean {
  const slot = state.apply.slot;
  if (!applyActive() || slot === null || slot.n === null) return false;
  const now = fileState(slot);
  if (slot.reason !== null || scan === null || scan === "" || now?.state !== "working" || now.scan !== scan) {
    dropHold(slot);
    return false;
  }
  const file = beside(slot, ".hold");
  writeFileSync(`${file}.tmp`, scan, { mode: 0o600 });
  renameSync(`${file}.tmp`, file); // the hook never meets half a report
  slot.calmSince = clock();
  return true;
}

/** Looked at every few seconds: a run whose page nobody holds any more is stopped, and so is one that `jf` ended because the applicant did not come back. A question or a page turn may wait. */
export function checkApplyRun(): void {
  const slot = state.apply.slot;
  if (!applyActive() || slot === null || slot.run.child === null || slot.reason !== null) return;
  const now = fileState(slot);
  if (now?.state === "ended") void stopApplyRun(jfReason(slot) ?? "stopped-waiting");
  else if (now?.state === "paused" || now?.pending) slot.calmSince = clock();
  else if (clock() - slot.calmSince >= HOLD_LOST_MS) void stopApplyRun("hold-lost");
}

// ---- ending ----------------------------------------------------------------------------------------------------------------

/** The state file says ended: every later browser call is refused and every waiting command answers STOPPED. When `jf` cannot write it, the hold report is gone and the kill comes anyway. */
async function endState(slot: ApplySlot): Promise<void> {
  dropHold(slot);
  if (slot.n === null || fileState(slot)?.state === "ended") return;
  try {
    await runJf(["apply-run", "set-state", slot.job, String(slot.n), "ended", "--state-dir", runsDir(slot.cfg)], { timeoutMs: JF_STATE_TIMEOUT_MS });
  } catch {
    // the process goes all the same
  }
}

async function stop(slot: ApplySlot): Promise<void> {
  await endState(slot);
  if (slot.run.child !== null && !slot.run.exited) terminate(slot.run.child);
}

/** Stop the run: the state file first, then the process group. False when there is none. The first reason given is the one shown. */
export async function stopApplyRun(reason: ApplyReason): Promise<boolean> {
  const slot = state.apply.slot;
  if (!applyActive() || slot === null) return false;
  slot.reason ??= reason;
  slot.run.cancelled = true; // a start still under way stops at its next step
  slot.stopping ??= stop(slot);
  await slot.stopping;
  return true;
}

/**
 * Stop the run when it is this job's: a job that leaves `tailored` takes none, and `jf` has just removed its run folder. Then its state files go too: they hold the answers of its forms, and
 * nobody needs them once the application is recorded or dropped. A file that cannot be removed stays private (0600, outside the repository) until the job's next move.
 */
export function stopApplyRunOfJob(job: string): void {
  void (async () => {
    const cfg = localConfig();
    if (applyActive(job)) await stopApplyRun("job-moved");
    while (applyActive(job)) await pause(GONE_EVERY_MS); // the run's last write is the word "ended" in that file
    for (const n of stateNumbers(cfg, job)) await runJf(["apply-run", "clear", job, String(n), "--state-dir", runsDir(cfg)], { timeoutMs: JF_STATE_TIMEOUT_MS });
  })().catch(() => undefined); // the write that moved the job has landed: this tidy-up must not fail it
}

/** The numbers of the runs of this job that left a state file (`apply-<job>-<n>.json`). */
function stateNumbers(cfg: LocalConfig, job: string): number[] {
  const prefix = `apply-${job}-`;
  try {
    return readdirSync(runsDir(cfg)).filter((name) => name.startsWith(prefix) && /^[1-9][0-9]?\.json$/.test(name.slice(prefix.length))).map((name) => Number.parseInt(name.slice(prefix.length), 10));
  } catch {
    return []; // no run was ever started here
  }
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms).unref(); });

/** The child has closed (`finish` in runner-core.ts has read its result). The run is over once the state says so and nothing of its group is left. */
function ended(slot: ApplySlot, status: RunStatus): void {
  slot.reason ??= jfReason(slot) ?? (status.error === "timeout" ? "timeout" : (slot.run.said ?? "claude-error"));
  const pid = slot.run.child?.pid;
  if (slot.timer !== null) clearInterval(slot.timer);
  void (async () => {
    await endState(slot);
    while (pid !== undefined && groupAlive(pid)) await pause(GONE_EVERY_MS);
    state.apply.runs.delete(slot.run.runId);
    slot.ended = true;
  })();
}

/**
 * A manager that was killed hard leaves its apply run behind. Nobody reports the page as held for it any more, so it can only look; it is stopped here, before this manager says that none is
 * active. Only a group the pid file names as an apply run, with the very start time it recorded, of a server that is gone. False when it is still there after three seconds.
 */
export async function sweepEarlierApply(cfg: LocalConfig): Promise<boolean> {
  const group = earlierApplyGroup(cfg);
  if (group === null) return true;
  try {
    process.kill(-group, "SIGKILL");
  } catch {
    // gone meanwhile
  }
  for (let waited = 0; groupAlive(group) && waited < SWEEP_MS; waited += GONE_EVERY_MS) await pause(GONE_EVERY_MS);
  return !groupAlive(group);
}
