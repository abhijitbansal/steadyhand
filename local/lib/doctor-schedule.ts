/**
 * The daily Doctor check. A 15-minute timer in the manager's server process looks at the last result and, once it is more than 24 hours old
 * (or there is none), starts the billed Doctor run (`startRun(cfg, "doctor", ...)`: a few cents and one Gmail search) if nothing else is going on.
 * It never starts a check while a run is active, while a tracker write is in flight, or when the runner is unavailable. The timer is unref'd
 * (it never keeps the server alive), exists once per process whatever number of module copies load, exists only in production (not under test, not
 * under `next dev`), and is switched off by `JF_DOCTOR_SCHEDULE` (unset, `1` or `on`: on; `0` or `off`: off; anything else: off, said once on stderr).
 *
 * A run that ends without a valid result line saves no result, so the schedule also keeps the time of its last start, in memory and in
 * `<runs folder>/doctor-started.json`, and waits 24 hours from the newest of the three. Without that a restarted server would bill a check every 15 minutes.
 */
import type { LocalConfig } from "./config";
import { readBilled } from "./doctor-route";
import { availability, runLogDir, runnerLoad, startRun } from "./runner";
import { readDoctorStarted, removeDoctorStarted, writeDoctorStarted } from "./runner-doctor";
import { sharedState } from "./shared-state";

export const DOCTOR_INTERVAL_MS = 15 * 60_000;
/** A result older than this is stale: the next tick starts a new check. */
export const DOCTOR_MAX_AGE_MS = 24 * 60 * 60_000;
/** A time further ahead than this is not believed (a clock that was wrong once): it counts as stale. A little skew is not. */
export const DOCTOR_FUTURE_TOLERANCE_MS = 5 * 60_000;

export interface DailyDoctorInput {
  /** The time of the last result (or of the last start), or null when there is none. */
  lastAt: string | null;
  now: Date;
  /** No run is active or starting. */
  runnerIdle: boolean;
  /** A tracker write is in flight. */
  writePending: boolean;
  /** `availability("doctor")`: Claude, the command file, the safety settings and the branch are all fine. */
  available: boolean;
}

/**
 * True when the check is due and nothing stands in the way. A time that is not a time counts as no result, and so does one more than 5 minutes in
 * the future; one a little ahead (clock skew) is not older than 24 hours.
 */
export function shouldStartDailyDoctor({ lastAt, now, runnerIdle, writePending, available }: DailyDoctorInput): boolean {
  if (!runnerIdle || writePending || !available) return false;
  const last = lastAt === null ? Number.NaN : Date.parse(lastAt);
  if (Number.isNaN(last) || last - now.getTime() > DOCTOR_FUTURE_TOLERANCE_MS) return true;
  return now.getTime() - last > DOCTOR_MAX_AGE_MS;
}

/** `JF_DOCTOR_SCHEDULE`: unset, `1` and `on` are on; `0` and `off` are off; any other value is `invalid`, which also turns the check off. */
export function doctorScheduleSwitch(value: string | undefined): "on" | "off" | "invalid" {
  if (value === undefined || value === "1" || value === "on") return "on";
  return value === "0" || value === "off" ? "off" : "invalid";
}

/** Everything the schedule touches, so a test can stand in for the clock, the timer, the runner, the files and the log. */
export interface ScheduleDeps {
  env: Readonly<Record<string, string | undefined>>;
  now: () => Date;
  every: (tick: () => void, ms: number) => { unref: () => unknown };
  /** One line for the server's stderr. Fixed words only: never a run's output, a path or an error's text. */
  log: (line: string) => void;
  /** The time of the last result file. */
  lastAt: (cfg: LocalConfig) => string | null;
  /** The time of the last start the schedule saved. */
  startedAt: (cfg: LocalConfig) => string | null;
  /** Save the time of a start. Throws when it cannot. */
  markStarted: (cfg: LocalConfig, now: Date) => void;
  /** Put the marker back as it was before `markStarted` (`previous` is its time, or null when there was none): the runner refused the start. Throws when it cannot. */
  unmarkStarted: (cfg: LocalConfig, previous: string | null) => void;
  load: () => { runActive: boolean; writePending: boolean };
  available: (cfg: LocalConfig) => Promise<boolean>;
  start: (cfg: LocalConfig) => Promise<{ ok: boolean }>;
}

const realDeps = (): ScheduleDeps => ({
  env: process.env,
  now: () => new Date(),
  every: (tick, ms) => setInterval(tick, ms),
  log: (line) => { process.stderr.write(`${line}\n`); },
  lastAt: (cfg) => readBilled(cfg)?.at ?? null,
  startedAt: (cfg) => readDoctorStarted(runLogDir(cfg)),
  markStarted: (cfg, now) => writeDoctorStarted(runLogDir(cfg), now),
  unmarkStarted: (cfg, previous) => (previous === null ? removeDoctorStarted(runLogDir(cfg)) : writeDoctorStarted(runLogDir(cfg), new Date(previous))),
  load: runnerLoad,
  available: async (cfg) => (await availability("doctor", cfg)).available,
  start: (cfg) => startRun(cfg, "doctor", null, "manager"),
});

/** What a due check came to, one fixed line each. */
type Outcome = "started" | "unavailable" | "refused" | "failed";
const LINES: Readonly<Record<Outcome, string>> = {
  started: "doctor schedule: started the daily check",
  unavailable: "doctor schedule: the daily check is due, but Claude is not available here (the Doctor page says why)",
  refused: "doctor schedule: the runner refused to start the daily check; it will try again",
  failed: "doctor schedule: the daily check could not be started; it will try again",
};
const NOT_SAVED = "doctor schedule: could not save the start time; this server still waits 24 hours before the next check";
const NOT_UNDONE = "doctor schedule: could not undo the start time after a refused start; the next check waits until it is 24 hours old";
const BAD_SWITCH = "doctor schedule: JF_DOCTOR_SCHEDULE must be 1, on, 0 or off; the daily check is off";

interface ScheduleState {
  registered: boolean;
  /** When this process last started a check: the guard that holds even if the started file cannot be written. */
  lastStartedAt: string | null;
  /** The last outcome that was logged, so a state that stays the same is said once. */
  lastOutcome: Outcome | null;
  warnedSwitch: boolean;
  /** A tick is working (waiting for `availability`, or for the runner to start): the next one does nothing until it is done. */
  ticking: boolean;
}

const schedule = (): ScheduleState =>
  sharedState<ScheduleState>("doctor-schedule", () => ({ registered: false, lastStartedAt: null, lastOutcome: null, warnedSwitch: false, ticking: false }));

/** Tests start from a schedule that has not been registered, has said nothing and is not in the middle of a tick. */
export function resetDoctorScheduleForTests(): void {
  Object.assign(schedule(), { registered: false, lastStartedAt: null, lastOutcome: null, warnedSwitch: false, ticking: false });
}

/** The newest of these times that can be believed: a time that is not a time, or is more than 5 minutes ahead, is dropped before it can hide a real one. */
function newestUsable(times: readonly (string | null)[], now: Date): string | null {
  const usable = times.filter((time): time is string => time !== null && !Number.isNaN(Date.parse(time)) && Date.parse(time) - now.getTime() <= DOCTOR_FUTURE_TOLERANCE_MS);
  return usable.reduce<string | null>((newest, time) => (newest === null || Date.parse(time) > Date.parse(newest) ? time : newest), null);
}

/** Say what a due check came to: every start, and any other outcome when it differs from the last one said. */
function report(memo: ScheduleState, deps: ScheduleDeps, outcome: Outcome): void {
  if (outcome === "started" || outcome !== memo.lastOutcome) deps.log(LINES[outcome]);
  memo.lastOutcome = outcome;
}

/** Take back what was written for a start that did not happen: the memory, and the marker (to its earlier time, or gone). A marker that cannot be taken back only delays the next check. */
function rollBack(memo: ScheduleState, deps: ScheduleDeps, cfg: LocalConfig, before: { memory: string | null; marker: string | null; written: boolean }): void {
  memo.lastStartedAt = before.memory;
  if (!before.written) return; // nothing of ours is on disk
  try {
    deps.unmarkStarted(cfg, before.marker);
  } catch {
    deps.log(NOT_UNDONE);
  }
}

/**
 * One look: start the check if it is due. True when it started one. Never throws: a failing look or start is no check this time and the next tick
 * tries again (a start that failed billed nothing). The cheap checks come first, so `availability` (it runs `ps` and `git`) is asked only when the rest holds.
 * Ticks never overlap: one that starts while another is still working (waiting for `availability` or for the runner) returns false at once.
 */
export async function doctorTick(cfg: LocalConfig, overrides: Partial<ScheduleDeps> = {}): Promise<boolean> {
  const memo = schedule();
  if (memo.ticking) return false;
  memo.ticking = true;
  try {
    return await lookAndStart(cfg, { ...realDeps(), ...overrides }, memo);
  } finally {
    memo.ticking = false;
  }
}

/**
 * The start time is written BEFORE the runner is asked to start (a crash between a start and a later write would leave no guard), and taken back
 * when the runner refuses or throws, so a check that never started does not hold the next one off for 24 hours.
 */
async function lookAndStart(cfg: LocalConfig, deps: ScheduleDeps, memo: ScheduleState): Promise<boolean> {
  try {
    const now = deps.now();
    const { runActive, writePending } = deps.load();
    const marker = deps.startedAt(cfg);
    const due = { lastAt: newestUsable([deps.lastAt(cfg), marker, memo.lastStartedAt], now), now, runnerIdle: !runActive, writePending };
    if (!shouldStartDailyDoctor({ ...due, available: true })) return false;
    if (!(await deps.available(cfg))) {
      report(memo, deps, "unavailable");
      return false;
    }
    const before = { memory: memo.lastStartedAt, marker, written: false };
    memo.lastStartedAt = now.toISOString();
    try {
      deps.markStarted(cfg, now);
      before.written = true;
    } catch {
      // said below if the check starts; the memory above still holds the guard for this process
    }
    let started: { ok: boolean };
    try {
      started = await deps.start(cfg);
    } catch (error) {
      rollBack(memo, deps, cfg, before);
      throw error;
    }
    if (!started.ok) {
      report(memo, deps, "refused");
      rollBack(memo, deps, cfg, before);
      return false;
    }
    report(memo, deps, "started");
    if (!before.written) deps.log(NOT_SAVED);
    return true;
  } catch {
    report(memo, deps, "failed");
    return false;
  }
}

/**
 * Register the timer, once per process. Returns true when this call registered it. Nothing is registered under test (NODE_ENV "test") or under
 * `next dev`, so no test and no end-to-end server of the suite starts a billed run, and nothing when `JF_DOCTOR_SCHEDULE` turns it off. The first
 * look is one interval after the server starts.
 */
export function startDoctorSchedule(cfg: LocalConfig, overrides: Partial<ScheduleDeps> = {}): boolean {
  const deps: ScheduleDeps = { ...realDeps(), ...overrides };
  const state = schedule();
  if (state.registered || deps.env.NODE_ENV !== "production") return false;
  const mode = doctorScheduleSwitch(deps.env.JF_DOCTOR_SCHEDULE);
  if (mode !== "on") {
    if (mode === "invalid" && !state.warnedSwitch) {
      state.warnedSwitch = true;
      deps.log(BAD_SWITCH);
    }
    return false;
  }
  state.registered = true;
  const timer = deps.every(() => void doctorTick(cfg, overrides), DOCTOR_INTERVAL_MS);
  timer.unref();
  return true;
}
