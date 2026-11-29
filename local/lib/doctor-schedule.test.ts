/**
 * The daily Doctor check: when it may start, that the timer exists once per process, only in production and only when the owner has not switched it off,
 * and that a run that leaves no result cannot start again every 15 minutes, in this process or after a restart.
 */
import { mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DOCTOR_FUTURE_TOLERANCE_MS, DOCTOR_INTERVAL_MS, DOCTOR_MAX_AGE_MS, doctorScheduleSwitch, doctorTick, resetDoctorScheduleForTests, shouldStartDailyDoctor, startDoctorSchedule, type ScheduleDeps,
} from "./doctor-schedule";
import { DOCTOR_STARTED_FILE, readDoctorStarted, writeDoctorStarted } from "./runner-doctor";
import { runLogDir } from "./runner";
import { testConfig } from "./test-support";

const NOW = new Date("2026-10-26T12:00:00.000Z");
const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const GO = { lastAt: null, now: NOW, runnerIdle: true, writePending: false, available: true };
const PRODUCTION = { NODE_ENV: "production" };

beforeEach(() => resetDoctorScheduleForTests());
afterEach(() => {
  resetDoctorScheduleForTests();
  vi.restoreAllMocks();
});

describe("shouldStartDailyDoctor", () => {
  it("is true when there is no earlier result, or it is older than 24 hours, and everything else holds", () => {
    expect(shouldStartDailyDoctor(GO)).toBe(true);
    expect(shouldStartDailyDoctor({ ...GO, lastAt: ago(25 * HOUR) })).toBe(true);
    expect(shouldStartDailyDoctor({ ...GO, lastAt: ago(DOCTOR_MAX_AGE_MS + 1) })).toBe(true);
    expect(DOCTOR_MAX_AGE_MS).toBe(24 * HOUR);
  });

  it("shouldStartDailyDoctor is false while a write is pending, a run is active, or the last run is under 24 h", () => {
    expect(shouldStartDailyDoctor({ ...GO, writePending: true })).toBe(false);
    expect(shouldStartDailyDoctor({ ...GO, runnerIdle: false })).toBe(false);
    expect(shouldStartDailyDoctor({ ...GO, available: false })).toBe(false);
    expect(shouldStartDailyDoctor({ ...GO, lastAt: ago(HOUR) })).toBe(false);
    expect(shouldStartDailyDoctor({ ...GO, lastAt: ago(24 * HOUR - 1) })).toBe(false);
    expect(shouldStartDailyDoctor({ ...GO, lastAt: ago(DOCTOR_MAX_AGE_MS) })).toBe(false); // exactly 24 hours is not older than 24 hours
    expect(shouldStartDailyDoctor({ ...GO, lastAt: ago(0) })).toBe(false);
  });

  it("a time more than 5 minutes in the future is stale (a clock that was wrong once must not stop the check for good); a little skew is not", () => {
    expect(DOCTOR_FUTURE_TOLERANCE_MS).toBe(5 * MINUTE);
    expect(shouldStartDailyDoctor({ ...GO, lastAt: ago(-MINUTE) })).toBe(false);
    expect(shouldStartDailyDoctor({ ...GO, lastAt: ago(-5 * MINUTE) })).toBe(false); // exactly 5 minutes ahead is still skew
    expect(shouldStartDailyDoctor({ ...GO, lastAt: ago(-5 * MINUTE - 1) })).toBe(true);
    expect(shouldStartDailyDoctor({ ...GO, lastAt: ago(-HOUR) })).toBe(true);
    expect(shouldStartDailyDoctor({ ...GO, lastAt: ago(-365 * 24 * HOUR) })).toBe(true);
    expect(shouldStartDailyDoctor({ ...GO, lastAt: ago(-HOUR), runnerIdle: false })).toBe(false); // stale, but the other conditions still hold it back
  });

  it("every other condition keeps it false even when the last result is old (each one, alone)", () => {
    const old = ago(48 * HOUR);
    expect(shouldStartDailyDoctor({ ...GO, lastAt: old, writePending: true })).toBe(false);
    expect(shouldStartDailyDoctor({ ...GO, lastAt: old, runnerIdle: false })).toBe(false);
    expect(shouldStartDailyDoctor({ ...GO, lastAt: old, available: false })).toBe(false);
    expect(shouldStartDailyDoctor({ ...GO, lastAt: old })).toBe(true);
  });

  it("a stored time that is not a time counts as no result", () => {
    expect(shouldStartDailyDoctor({ ...GO, lastAt: "yesterday" })).toBe(true);
    expect(shouldStartDailyDoctor({ ...GO, lastAt: "" })).toBe(true);
  });
});

describe("the off switch", () => {
  it("JF_DOCTOR_SCHEDULE: unset, 1 and on are on; 0 and off are off; anything else is off", () => {
    expect(doctorScheduleSwitch(undefined)).toBe("on");
    expect(doctorScheduleSwitch("1")).toBe("on");
    expect(doctorScheduleSwitch("on")).toBe("on");
    expect(doctorScheduleSwitch("0")).toBe("off");
    expect(doctorScheduleSwitch("off")).toBe("off");
    for (const other of ["", " ", "yes", "true", "false", "ON", "Off", " 1", "1 ", "2", "-1", "enabled", "0\n"]) expect(doctorScheduleSwitch(other), JSON.stringify(other)).toBe("invalid");
  });

  it("the switch stops the interval from being registered", () => {
    const cfg = testConfig();
    const every = vi.fn((_tick: () => void, _ms: number) => ({ unref: () => undefined }));
    const log = vi.fn();
    for (const off of ["0", "off"]) {
      expect(startDoctorSchedule(cfg, { env: { ...PRODUCTION, JF_DOCTOR_SCHEDULE: off }, every, log }), off).toBe(false);
    }
    expect(every).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled(); // a switch that is plainly off says nothing
    for (const on of [undefined, "1", "on"]) {
      resetDoctorScheduleForTests();
      expect(startDoctorSchedule(cfg, { env: { ...PRODUCTION, ...(on === undefined ? {} : { JF_DOCTOR_SCHEDULE: on }) }, every, log }), String(on)).toBe(true);
    }
    expect(every).toHaveBeenCalledTimes(3);
  });

  it("a value that is not 1, on, 0 or off turns the check off and says so once on stderr, never echoing the value", () => {
    const cfg = testConfig();
    const every = vi.fn((_tick: () => void, _ms: number) => ({ unref: () => undefined }));
    const log = vi.fn();
    const env = { ...PRODUCTION, JF_DOCTOR_SCHEDULE: "SYNTHETIC-SWITCH-VALUE" };
    expect(startDoctorSchedule(cfg, { env, every, log })).toBe(false);
    expect(startDoctorSchedule(cfg, { env, every, log })).toBe(false);
    expect(startDoctorSchedule(cfg, { env: { ...env, JF_DOCTOR_SCHEDULE: "yes" }, every, log })).toBe(false);
    expect(every).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/^doctor schedule: JF_DOCTOR_SCHEDULE must be 1, on, 0 or off/);
    expect(log.mock.calls[0][0]).not.toContain("SYNTHETIC-SWITCH-VALUE");
  });

  it("the real log is one line on stderr", () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    expect(startDoctorSchedule(testConfig(), { env: { ...PRODUCTION, JF_DOCTOR_SCHEDULE: "maybe" } })).toBe(false);
    expect(write).toHaveBeenCalledTimes(1);
    expect(String(write.mock.calls[0][0])).toMatch(/^doctor schedule: .*\n$/);
  });

  it("the end-to-end servers are started with the switch off, so a long suite can never bill a run", () => {
    const setup = readFileSync(path.join(import.meta.dirname, "..", "e2e", "global-setup.ts"), "utf8");
    expect(setup).toMatch(/env: \{[^}]*JF_DOCTOR_SCHEDULE: "0"[^}]*\}/);
  });
});

describe("startDoctorSchedule", () => {
  const timer = () => {
    const unref = vi.fn();
    const every = vi.fn((_tick: () => void, _ms: number) => ({ unref }));
    return { every, unref };
  };

  it("the schedule registers once per process and not in tests", () => {
    const cfg = testConfig();
    const { every, unref } = timer();
    expect(startDoctorSchedule(cfg, { env: { NODE_ENV: "test" }, every })).toBe(false);
    expect(every).not.toHaveBeenCalled();
    expect(startDoctorSchedule(cfg, { env: PRODUCTION, every })).toBe(true);
    expect(every).toHaveBeenCalledTimes(1);
    expect(every.mock.calls[0][1]).toBe(15 * MINUTE);
    expect(DOCTOR_INTERVAL_MS).toBe(15 * MINUTE);
    expect(unref).toHaveBeenCalledTimes(1); // the timer never keeps the server alive
    expect(startDoctorSchedule(cfg, { env: PRODUCTION, every })).toBe(false); // the page and each route can be a module copy of its own: still one timer
    expect(startDoctorSchedule(testConfig(), { env: PRODUCTION, every })).toBe(false);
    expect(every).toHaveBeenCalledTimes(1);
  });

  it("registers in production only: not in tests, not under `next dev`, not with no NODE_ENV at all", () => {
    const cfg = testConfig();
    const { every } = timer();
    for (const env of [{ NODE_ENV: "test" }, { NODE_ENV: "development" }, { NODE_ENV: "" }, { NODE_ENV: "Production" }, { NODE_ENV: "staging" }, {}]) {
      expect(startDoctorSchedule(cfg, { env, every }), JSON.stringify(env)).toBe(false);
    }
    expect(every).not.toHaveBeenCalled();
    expect(startDoctorSchedule(cfg, { env: PRODUCTION, every })).toBe(true); // the control: the same call in production, from fresh state
    expect(every).toHaveBeenCalledTimes(1);
  });

  it("with the real timer and the real environment, the test run starts no timer at all", () => {
    const spy = vi.spyOn(globalThis, "setInterval");
    expect(process.env.NODE_ENV).toBe("test");
    expect(startDoctorSchedule(testConfig())).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });

  it("the timer's tick looks at the runner and starts the check, and a tick after that does not start a second one", async () => {
    const start = vi.fn(async () => ({ ok: true }));
    let tick: () => void = () => undefined;
    const every = vi.fn((fn: () => void) => { tick = fn; return { unref: () => undefined }; });
    const deps = {
      env: PRODUCTION, every, now: () => NOW, lastAt: () => null, startedAt: () => null, markStarted: () => undefined, unmarkStarted: () => undefined, log: () => undefined,
      load: () => ({ runActive: false, writePending: false }), available: async () => true, start,
    };
    startDoctorSchedule(testConfig(), deps);
    tick();
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    tick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("the layout starts it, once per render, from the config the manager was started with", () => {
    const layout = readFileSync(path.join(import.meta.dirname, "..", "app", "layout.tsx"), "utf8");
    expect(layout).toContain('from "@local/lib/doctor-schedule"');
    expect(layout).toMatch(/startDoctorSchedule\(localConfig\(\)\)/);
  });
});

type Deps = Partial<ScheduleDeps> & { start: ReturnType<typeof vi.fn>; log: ReturnType<typeof vi.fn>; markStarted: ReturnType<typeof vi.fn>; unmarkStarted: ReturnType<typeof vi.fn> };
/** Every dependency of a tick stood in for: no result, no started marker, an idle and available runner, a start that works. */
const deps = (over: Partial<ScheduleDeps> = {}): Deps => {
  const start = vi.fn(async () => ({ ok: true }));
  return {
    now: () => NOW, lastAt: () => null, startedAt: () => null, markStarted: vi.fn(), unmarkStarted: vi.fn(), log: vi.fn(),
    load: () => ({ runActive: false, writePending: false }), available: async () => true, start, ...over,
  } as Deps;
};

describe("doctorTick", () => {
  const cfg = testConfig();

  it("starts the check when nothing has run, nothing is busy and the runner is available", async () => {
    const d = deps();
    expect(await doctorTick(cfg, d)).toBe(true);
    expect(d.start).toHaveBeenCalledTimes(1);
    expect(d.start).toHaveBeenCalledWith(cfg);
    expect(d.markStarted).toHaveBeenCalledWith(cfg, NOW);
  });

  it("starts nothing while a run is active, a write is pending, the runner is unavailable, or the last result is under 24 hours old", async () => {
    for (const over of [
      { load: () => ({ runActive: true, writePending: false }) }, { load: () => ({ runActive: false, writePending: true }) },
      { available: async () => false }, { lastAt: () => ago(2 * HOUR) },
    ]) {
      const d = deps(over);
      expect(await doctorTick(cfg, d), JSON.stringify(Object.keys(over))).toBe(false);
      expect(d.start).not.toHaveBeenCalled();
      expect(d.markStarted).not.toHaveBeenCalled();
    }
  });

  it("does not ask whether Claude is available while something else already rules the check out", async () => {
    const available = vi.fn(async () => true);
    expect(await doctorTick(cfg, deps({ available, load: () => ({ runActive: true, writePending: false }) }))).toBe(false);
    expect(await doctorTick(cfg, deps({ available, lastAt: () => ago(HOUR) }))).toBe(false);
    expect(available).not.toHaveBeenCalled();
  });

  it("a check that was started but left no result file is not started again for 24 hours (no bill every 15 minutes)", async () => {
    let now = NOW;
    const d = deps({ now: () => now, lastAt: () => null }); // the result file never appears, and the started marker is not read back either
    expect(await doctorTick(cfg, d)).toBe(true);
    for (let minutes = 15; minutes <= 23 * 60 + 45; minutes += 15) {
      now = new Date(NOW.getTime() + minutes * MINUTE);
      expect(await doctorTick(cfg, d), `after ${minutes} minutes`).toBe(false);
    }
    expect(d.start).toHaveBeenCalledTimes(1);
    now = new Date(NOW.getTime() + 24 * HOUR + 1);
    expect(await doctorTick(cfg, d)).toBe(true);
    expect(d.start).toHaveBeenCalledTimes(2);
  });

  it("a start the runner refused does not count: the next tick tries again", async () => {
    let answer = { ok: false };
    const d = deps({ start: vi.fn(async () => answer) });
    expect(await doctorTick(cfg, d)).toBe(false);
    expect(d.unmarkStarted).toHaveBeenCalledTimes(1); // the marker written for it was taken back
    answer = { ok: true };
    expect(await doctorTick(cfg, d)).toBe(true);
    expect(d.start).toHaveBeenCalledTimes(2);
  });

  it("never throws: a failing look or start is no check today, and the next tick tries again", async () => {
    expect(await doctorTick(cfg, deps({ available: async () => { throw new Error("ps failed"); } }))).toBe(false);
    expect(await doctorTick(cfg, deps({ start: vi.fn(async () => { throw new Error("spawn failed"); }) }))).toBe(false);
    expect(await doctorTick(cfg, deps({ lastAt: () => { throw new Error("unreadable"); } }))).toBe(false);
    expect(await doctorTick(cfg, deps({ startedAt: () => { throw new Error("unreadable"); } }))).toBe(false);
    const d = deps();
    expect(await doctorTick(cfg, d)).toBe(true);
  });
});

describe("the guard survives a restart (the started marker)", () => {
  const live = (over: Partial<ScheduleDeps> = {}) => {
    const start = vi.fn(async () => ({ ok: true }));
    const available = vi.fn(async () => true);
    return { now: () => NOW, lastAt: () => null, load: () => ({ runActive: false, writePending: false }), available, start, log: () => undefined, ...over };
  };

  it("fresh memo + a recent started file = no start; the real file is private, strict and written when the check starts", async () => {
    const cfg = testConfig();
    mkdirSync(runLogDir(cfg), { recursive: true, mode: 0o700 });
    const first = live();
    expect(await doctorTick(cfg, first)).toBe(true);
    const file = path.join(runLogDir(cfg), DOCTOR_STARTED_FILE);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ at: NOW.toISOString() });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(runLogDir(cfg))).toEqual([DOCTOR_STARTED_FILE]);
    // a restart: the process memory is gone, the result file never appeared, the started file is all that is left
    resetDoctorScheduleForTests();
    const second = live({ now: () => new Date(NOW.getTime() + 20 * MINUTE) });
    expect(await doctorTick(cfg, second)).toBe(false);
    expect(second.available).not.toHaveBeenCalled();
    expect(second.start).not.toHaveBeenCalled();
    // and after 24 hours it is due again, and the marker moves forward
    resetDoctorScheduleForTests();
    const later = new Date(NOW.getTime() + 24 * HOUR + MINUTE);
    const third = live({ now: () => later });
    expect(await doctorTick(cfg, third)).toBe(true);
    expect(readDoctorStarted(runLogDir(cfg))).toBe(later.toISOString());
  });

  it("uses the newest of the result file, the started file and the memory", async () => {
    const cfg = testConfig();
    const table: Array<{ last: string | null; started: string | null; starts: boolean }> = [
      { last: ago(30 * HOUR), started: ago(HOUR), starts: false }, // a start an hour ago hides an old result
      { last: ago(HOUR), started: ago(30 * HOUR), starts: false }, // a result an hour ago hides an old start
      { last: ago(30 * HOUR), started: ago(40 * HOUR), starts: true },
      { last: null, started: ago(HOUR), starts: false },
      { last: ago(HOUR), started: null, starts: false },
      { last: null, started: null, starts: true },
    ];
    for (const { last, started, starts } of table) {
      resetDoctorScheduleForTests();
      expect(await doctorTick(cfg, deps({ lastAt: () => last, startedAt: () => started })), `${last} / ${started}`).toBe(starts);
    }
  });

  it("a marker or result stamped far in the future is dropped, not believed: it neither blocks the check nor hides a recent real start", async () => {
    const cfg = testConfig();
    let now = NOW;
    const bogus = new Date(NOW.getTime() + 400 * 24 * HOUR).toISOString();
    const d = deps({ now: () => now, lastAt: () => bogus, startedAt: () => null });
    expect(await doctorTick(cfg, d)).toBe(true); // the future time is stale
    now = new Date(NOW.getTime() + 15 * MINUTE);
    expect(await doctorTick(cfg, d)).toBe(false); // and it did not hide the start just made
    expect(d.start).toHaveBeenCalledTimes(1);
    resetDoctorScheduleForTests();
    const e = deps({ lastAt: () => bogus, startedAt: () => ago(HOUR) }); // the real start of an hour ago, beside a bogus result
    expect(await doctorTick(cfg, e)).toBe(false);
  });

  it("a start time that cannot be saved is said once, and this process still waits 24 hours", async () => {
    const cfg = testConfig();
    let now = NOW;
    const markStarted = vi.fn(() => { throw new Error("EACCES /private/path/runs"); });
    const log = vi.fn();
    const d = deps({ now: () => now, markStarted, log });
    expect(await doctorTick(cfg, d)).toBe(true);
    expect(log.mock.calls.map((call) => call[0])).toEqual([expect.stringMatching(/started/), expect.stringMatching(/could not save the start time/)]);
    expect(JSON.stringify(log.mock.calls)).not.toContain("/private/path");
    now = new Date(NOW.getTime() + 15 * MINUTE);
    expect(await doctorTick(cfg, d)).toBe(false);
  });
});

describe("ticks never overlap", () => {
  const cfg = testConfig();
  const held = () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    return { gate, release: () => release() };
  };

  it("a tick that starts while one is in flight returns at once and looks at nothing, and the first still finishes its work", async () => {
    const { gate, release } = held();
    const d = deps({ available: async () => { await gate; return true; } });
    const load = vi.fn(() => ({ runActive: false, writePending: false }));
    d.load = load;
    const first = doctorTick(cfg, d); // runs up to its wait for availability
    expect(await doctorTick(cfg, d)).toBe(false);
    expect(await doctorTick(cfg, d)).toBe(false);
    expect(load).toHaveBeenCalledTimes(1); // the two that found one in flight did not even look
    expect(d.start).not.toHaveBeenCalled();
    release();
    expect(await first).toBe(true);
    expect(d.start).toHaveBeenCalledTimes(1);
    expect(d.markStarted).toHaveBeenCalledTimes(1);
  });

  it("a slow start holds the next tick off too, so two checks are never started from two ticks", async () => {
    const { gate, release } = held();
    const d = deps({ start: vi.fn(async () => { await gate; return { ok: true }; }) });
    const first = doctorTick(cfg, d);
    await vi.waitFor(() => expect(d.start).toHaveBeenCalledTimes(1)); // the first is inside the runner's start
    expect(await doctorTick(cfg, d)).toBe(false);
    expect(d.start).toHaveBeenCalledTimes(1);
    release();
    expect(await first).toBe(true);
  });

  it("the timer's ticks are the same: a tick fired while the last is still working does nothing", async () => {
    const { gate, release } = held();
    const start = vi.fn(async () => ({ ok: true }));
    let tick: () => void = () => undefined;
    const every = vi.fn((fn: () => void) => { tick = fn; return { unref: () => undefined }; });
    const d = deps({ env: PRODUCTION, every, start, available: async () => { await gate; return true; } });
    expect(startDoctorSchedule(cfg, d)).toBe(true);
    tick();
    tick();
    tick();
    release();
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("the flag is freed when a tick ends in any way: success, not due, unavailable, refusal, an error", async () => {
    const outcomes: Array<Partial<ScheduleDeps>> = [
      {}, { lastAt: () => ago(HOUR) }, { available: async () => false }, { start: vi.fn(async () => ({ ok: false })) },
      { start: vi.fn(async () => { throw new Error("spawn failed"); }) }, { lastAt: () => { throw new Error("unreadable"); } },
    ];
    for (const over of outcomes) {
      resetDoctorScheduleForTests();
      await doctorTick(cfg, deps(over));
      const next = deps({ now: () => new Date(NOW.getTime() + 25 * HOUR) }); // a following tick (due again, whatever the first did) is not turned away
      expect(await doctorTick(cfg, next), JSON.stringify(Object.keys(over))).toBe(true);
    }
  });
});

describe("the started marker is written before the start and rolled back when the runner refuses", () => {
  const cfg = testConfig();

  it("is written first: by the time the runner is asked to start, the marker is already down", async () => {
    const order: string[] = [];
    const d = deps({
      start: vi.fn(async () => { order.push("start"); return { ok: true }; }),
      markStarted: vi.fn(() => { order.push("mark"); }),
    });
    expect(await doctorTick(cfg, d)).toBe(true);
    expect(order).toEqual(["mark", "start"]);
    expect(d.unmarkStarted).not.toHaveBeenCalled(); // a success keeps it
  });

  it("a refusal puts the previous marker back, or removes the file when there was none, and the next tick may try again", async () => {
    const none = deps({ start: vi.fn(async () => ({ ok: false })) });
    expect(await doctorTick(cfg, none)).toBe(false);
    expect(none.markStarted).toHaveBeenCalledWith(cfg, NOW);
    expect(none.unmarkStarted).toHaveBeenCalledWith(cfg, null);
    resetDoctorScheduleForTests();
    const before = ago(30 * HOUR); // stale, so the check is due; its marker must come back as it was
    const had = deps({ startedAt: () => before, start: vi.fn(async () => ({ ok: false })) });
    expect(await doctorTick(cfg, had)).toBe(false);
    expect(had.unmarkStarted).toHaveBeenCalledWith(cfg, before);
    // the memory was rolled back too: a tick right after is due again
    had.start.mockResolvedValue({ ok: true });
    expect(await doctorTick(cfg, had)).toBe(true);
  });

  it("a start that throws is rolled back the same way", async () => {
    const d = deps({ start: vi.fn(async () => { throw new Error("spawn failed"); }) });
    expect(await doctorTick(cfg, d)).toBe(false);
    expect(d.unmarkStarted).toHaveBeenCalledWith(cfg, null);
    d.start.mockResolvedValue({ ok: true });
    expect(await doctorTick(cfg, d)).toBe(true);
  });

  it("nothing is written, or rolled back, when the check is not going to be asked for", async () => {
    for (const over of [{ available: async () => false }, { load: () => ({ runActive: true, writePending: false }) }, { lastAt: () => ago(HOUR) }]) {
      const d = deps(over);
      await doctorTick(cfg, d);
      expect(d.markStarted).not.toHaveBeenCalled();
      expect(d.unmarkStarted).not.toHaveBeenCalled();
    }
  });

  it("a marker that could not be written is not rolled back (there is nothing of ours to undo), and the memory still guards the process", async () => {
    const d = deps({ markStarted: vi.fn(() => { throw new Error("EACCES"); }), start: vi.fn(async () => ({ ok: false })) });
    expect(await doctorTick(cfg, d)).toBe(false);
    expect(d.unmarkStarted).not.toHaveBeenCalled();
  });

  it("a rollback that fails is said in one fixed line, without the error text", async () => {
    const d = deps({ start: vi.fn(async () => ({ ok: false })), unmarkStarted: vi.fn(() => { throw new Error("EACCES /private/path/runs"); }) });
    expect(await doctorTick(cfg, d)).toBe(false);
    const said = d.log.mock.calls.map((call) => String(call[0]));
    expect(said).toHaveLength(2);
    expect(said[0]).toMatch(/refused/);
    expect(said[1]).toMatch(/could not undo the start time/);
    expect(said.join("\n")).not.toContain("/private/path");
  });

  it("with the real files: a refusal restores the earlier marker exactly, removes a marker that was new, and a success leaves the new time", async () => {
    const real = testConfig();
    const dir = runLogDir(real);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, DOCTOR_STARTED_FILE);
    const refuse = { now: () => NOW, lastAt: () => null, load: () => ({ runActive: false, writePending: false }), available: async () => true, log: () => undefined, start: async () => ({ ok: false }) };
    // no marker before: the refusal leaves none
    expect(await doctorTick(real, refuse)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
    // a stale marker before: the refusal leaves exactly that time
    writeDoctorStarted(dir, new Date(NOW.getTime() - 30 * HOUR));
    resetDoctorScheduleForTests();
    expect(await doctorTick(real, refuse)).toBe(false);
    expect(readDoctorStarted(dir)).toBe(new Date(NOW.getTime() - 30 * HOUR).toISOString());
    expect(readdirSync(dir)).toEqual([DOCTOR_STARTED_FILE]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    // a success moves it to now
    resetDoctorScheduleForTests();
    expect(await doctorTick(real, { ...refuse, start: async () => ({ ok: true }) })).toBe(true);
    expect(readDoctorStarted(dir)).toBe(NOW.toISOString());
  });
});

describe("the log: one line per change of state, never with run output", () => {
  const cfg = testConfig();
  const lines = (log: ReturnType<typeof vi.fn>): string[] => log.mock.calls.map((call) => String(call[0]));
  const base = (over: Partial<ScheduleDeps> = {}) => {
    const log = vi.fn();
    return { log, deps: { now: () => NOW, lastAt: () => null, startedAt: () => null, markStarted: () => undefined, unmarkStarted: () => undefined, load: () => ({ runActive: false, writePending: false }), available: async () => true, start: async () => ({ ok: true }), ...over, log } as Partial<ScheduleDeps> };
  };

  it("started: one line each time a check starts", async () => {
    let now = NOW;
    const { log, deps } = base({ now: () => now });
    await doctorTick(cfg, deps);
    now = new Date(NOW.getTime() + 25 * HOUR);
    await doctorTick(cfg, deps);
    expect(lines(log)).toHaveLength(2);
    for (const line of lines(log)) expect(line).toMatch(/^doctor schedule: started the daily check/);
  });

  it("skipped because Claude is unavailable: one line, not one every 15 minutes, and a new line when it changes", async () => {
    let available = false;
    const { log, deps } = base({ available: async () => available });
    for (let i = 0; i < 5; i += 1) await doctorTick(cfg, deps);
    expect(lines(log)).toHaveLength(1);
    expect(lines(log)[0]).toMatch(/^doctor schedule: the daily check is due, but Claude is not available here/);
    available = true;
    await doctorTick(cfg, deps);
    expect(lines(log)).toHaveLength(2);
    expect(lines(log)[1]).toMatch(/started/);
  });

  it("refused by the runner, and failed with an error: one line each per change, with fixed words only", async () => {
    const answer: { ok: boolean; error?: string } = { ok: false, error: "SYNTHETIC-RUN-OUTPUT /secret/path" };
    let thrown = false;
    const { log, deps } = base({ start: async () => { if (thrown) throw new Error("SYNTHETIC-RUN-OUTPUT /secret/path"); return answer; } });
    await doctorTick(cfg, deps);
    await doctorTick(cfg, deps);
    expect(lines(log)).toHaveLength(1);
    expect(lines(log)[0]).toMatch(/^doctor schedule: the runner refused to start the daily check/);
    thrown = true;
    await doctorTick(cfg, deps);
    await doctorTick(cfg, deps);
    expect(lines(log)).toHaveLength(2);
    expect(lines(log)[1]).toMatch(/^doctor schedule: the daily check could not be started/);
    expect(lines(log).join("\n")).not.toContain("SYNTHETIC-RUN-OUTPUT");
    expect(lines(log).join("\n")).not.toContain("/secret/path");
  });

  it("says nothing when the check is simply not due or the runner is busy", async () => {
    const quiet = [base({ lastAt: () => ago(HOUR) }), base({ load: () => ({ runActive: true, writePending: false }) }), base({ load: () => ({ runActive: false, writePending: true }) })];
    for (const { log, deps } of quiet) {
      await doctorTick(cfg, deps);
      expect(log).not.toHaveBeenCalled();
    }
  });
});
