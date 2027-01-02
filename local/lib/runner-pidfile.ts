/** The runner's pid file, process-group signals and the check for a run of an earlier server that may still be going. Like runner.ts it needs code-owner review. */
import path from "node:path";
import { type ChildProcess } from "node:child_process";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { type LocalConfig } from "./config";
import { groupAlive, makeStartCache, processAlive, processStart, removeFile, sameProcess } from "./runner-process";
import { type ActiveRun, allRuns, runsDir, state } from "./runner-state";

export const PID_FILE = "active.pid";

// A process id can be reused after the run ended, so the text asks for a look before any signal is sent. The pid file also records
// the process start time, so a reused id is usually recognised without help; when it is not, this is the way out.
export const EARLIER_RUN = (pid: number): string =>
  `A Claude run from an earlier session may still be running (process ${pid}). Check \`ps -p ${pid}\` first; if it is a claude process, stop it. `
  + `If it is not a claude process, or is gone, delete ${PID_FILE} in the runs folder and try again.`;

interface PidRecord { pid?: unknown; pgid?: unknown; server_pid?: unknown; server_start?: unknown; leader_start?: unknown; runs?: unknown }
interface PidEntry { kind?: unknown; pid?: unknown; pgid?: unknown; leader_start?: unknown }

const isProcessId = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 1;

/**
 * The file of a server that runs several children at once: `{ server_pid, server_start, runs: [{ run_id, kind, job, started_at, pid, pgid, leader_start }] }`.
 * A run listed with no `pid` yet is a reservation made just before its spawn. The earlier run is the first listed group that is alive with its recorded
 * start time, else the server itself while it holds a reservation (or lists no run yet) and is alive with its recorded start time.
 */
function earlierListedRun(recorded: PidRecord, runs: unknown[]): number | null {
  const serverPid = recorded.server_pid;
  if (isProcessId(serverPid) && serverPid === process.pid && sameProcess(serverPid, recorded.server_start)) return null; // this server's own file: state.runs covers it
  for (const entry of runs as Array<PidEntry | null>) {
    if (entry && isProcessId(entry.pgid) && groupAlive(entry.pgid) && sameProcess(entry.pgid, entry.leader_start)) return entry.pgid;
  }
  const reserved = runs.length === 0 || runs.some((entry) => (entry as PidEntry | null)?.pid == null);
  return reserved && isProcessId(serverPid) && processAlive(serverPid) && sameProcess(serverPid, recorded.server_start) ? serverPid : null;
}

/**
 * The id of an earlier run that may still be going, or null. Shapes of file that count: the current one (see `earlierListedRun`) and the older
 * single-run one, which is either a started run (its child's process group is alive and its leader has the recorded start time) or a
 * reservation another live server made just before it spawns.
 */
export function earlierRun(cfg: LocalConfig): number | null {
  try {
    const recorded = JSON.parse(readFileSync(path.join(runsDir(cfg), PID_FILE), "utf8")) as PidRecord;
    if (Array.isArray(recorded.runs)) return earlierListedRun(recorded, recorded.runs);
    const { pid, pgid, server_pid: serverPid } = recorded;
    if (pid === null && isProcessId(serverPid)) {
      if (serverPid === process.pid) return null; // this server's own reservation: state.runs covers it
      return processAlive(serverPid) && sameProcess(serverPid, recorded.server_start) ? serverPid : null;
    }
    if (typeof pid !== "number" || !isProcessId(pgid)) return null;
    if (allRuns().some((run) => run.child?.pid === pid)) return null; // this server's own run
    if (!groupAlive(pgid)) return null;
    return sameProcess(pgid, recorded.leader_start) ? pgid : null;
  } catch {
    return null; // no file, or one that is not ours to read
  }
}

/** The process group of an apply run a dead manager left behind, or null. Stricter than `earlierRun`, because it is stopped without asking: the start time must be on record and the same. */
export function earlierApplyGroup(cfg: LocalConfig): number | null {
  try {
    const recorded = JSON.parse(readFileSync(path.join(runsDir(cfg), PID_FILE), "utf8")) as PidRecord;
    const serverPid = recorded.server_pid;
    if (!Array.isArray(recorded.runs) || !isProcessId(serverPid) || serverPid === process.pid || (processAlive(serverPid) && sameProcess(serverPid, recorded.server_start))) return null;
    const entry = (recorded.runs as Array<PidEntry | null>).find((one) => one?.kind === "apply" && isProcessId(one.pgid) && typeof one.leader_start === "string" && processStart(one.pgid) === one.leader_start);
    return (entry?.pgid as number | undefined) ?? null;
  } catch {
    return null; // no file, or one that is not ours to read
  }
}

/** Run every step, one at a time, each in its own try: one that throws never skips the ones after it. True when none threw. */
export function runCleanups(steps: ReadonlyArray<() => void>): boolean {
  let clean = true;
  for (const step of steps) {
    try {
      step();
    } catch {
      clean = false;
    }
  }
  return clean;
}

/** Signal the child's whole process group (the child leads it). A group with nobody left in it is not an error. */
export function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  const pid = child.pid;
  if (pid === undefined) return;
  try {
    process.kill(-pid, signal);
  } catch {
    // nothing left in the group
  }
}

export function terminate(child: ChildProcess): void {
  signalGroup(child, "SIGTERM");
  const hard = setTimeout(() => signalGroup(child, "SIGKILL"), state.timings.graceMs);
  hard.unref();
  child.once("close", () => clearTimeout(hard));
}

/** When this server started, as `ps` prints it (looked up until it answers, then kept). */
const thisServerStart = makeStartCache(process.pid);

/** The pid file's text: this server, and every run listed in it (a run with no `pid` yet is a reservation made before its spawn). */
function pidFileBody(): string {
  const runs = allRuns().filter((run) => run.listed).map((run) => ({
    run_id: run.runId, kind: run.kind, job: run.job, started_at: run.startedAt,
    pid: run.pidInfo?.pid ?? null, pgid: run.pidInfo?.pid ?? null, leader_start: run.pidInfo?.leaderStart ?? null,
  }));
  return JSON.stringify({ server_pid: process.pid, server_start: thisServerStart(), runs });
}

/** Rewrite the pid file this server holds through a temp file and a rename, so a reader never sees half of it. */
function rewritePidFile(): void {
  const file = state.pidFile;
  if (file === null) return;
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, pidFileBody(), { mode: 0o600 });
  renameSync(temp, file);
}

/**
 * List the run in the pid file before its child is spawned. The first run creates the file exclusively: one that is already there is either
 * a live run of an earlier server (this run must not start, and no child is made) or a leftover from a dead one (removed, then created). A
 * later run, while this server already holds the file, is added to it. The run is listed with no child yet; `recordChild` fills it in right
 * after the spawn.
 */
export function reservePidFile(file: string, run: ActiveRun, started: string, cfg: LocalConfig): void {
  run.startedAt = started;
  run.listed = true;
  if (state.pidFile === file) {
    try {
      rewritePidFile();
    } catch (error) {
      run.listed = false;
      throw error;
    }
    return;
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFileSync(file, pidFileBody(), { mode: 0o600, flag: "wx" });
      chmodSync(file, 0o600);
      state.pidFile = file;
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt === 1) {
        run.listed = false;
        throw error;
      }
      if (earlierRun(cfg) !== null) {
        run.listed = false;
        throw new Error("an earlier Claude run is still alive");
      }
      removeFile(file); // a leftover from a run that is gone
    }
  }
}

/** Fill the run's entry in with its child's process group and the time it started, so a reused id is not mistaken for it. */
export function recordChild(child: ChildProcess, run: ActiveRun): void {
  const pid = child.pid;
  if (pid === undefined) throw new Error("the child has no pid");
  run.pidInfo = { pid, leaderStart: processStart(pid) };
  rewritePidFile();
}

/** Take the run out of the pid file; the last run to leave removes the file. */
export function unlistRun(run: ActiveRun): void {
  if (!run.listed) return;
  run.listed = false;
  const file = state.pidFile;
  if (file === null) return;
  if (allRuns().some((other) => other.listed)) {
    rewritePidFile();
    return;
  }
  removeFile(file);
  state.pidFile = null;
}
