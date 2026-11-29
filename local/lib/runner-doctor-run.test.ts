/** A doctor run through the real runner with a fake `claude`: what it is started with, what it leaves, what it reports. Never the real CLI, never the network. */
import { mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDataCache } from "./data";
import { DOCTOR_LAST_FILE, readBilled } from "./doctor-route";
import { setJfRunner } from "./jf";
import { availability, beginWrite, busyMessage, cancelRun, getRunStatus, resetRunnerForTests, runLogDir, runnerLoad, setRunnerTestHooks, startRun } from "./runner";
import { DOCTOR_QUERY, DOCTOR_RUN_ID, DOCTOR_TIMEOUT_MS, RUN_TIMEOUT_MS } from "./runner-config";
import { JOB, gone, localData, resultJson, rig, settled, waitFor, type Rig } from "./runner-test-support";
import { UI_TOKEN } from "./test-support";

let r: Rig;
let jfCalls: string[][];

const OK = 'DOCTOR_RESULT: {"claude": true, "gmail": "ok"}';
const DOWN = 'DOCTOR_RESULT: {"claude": true, "gmail": "unavailable"}';
const lastFile = () => path.join(runLogDir(r.cfg), DOCTOR_LAST_FILE);
const argvOf = () => JSON.parse(r.read("argv.json")) as string[];
const envOf = () => JSON.parse(r.read("env.json")) as Record<string, string>;
const finishWith = async (text: string, over: Record<string, unknown> = {}) => {
  r.configure({ stdout: resultJson({ result: text, ...over }) });
  const started = await startRun(r.cfg, "doctor", null);
  expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
  await settled();
  return getRunStatus();
};

beforeEach(() => {
  resetRunnerForTests();
  resetDataCache();
  r = rig();
  jfCalls = [];
  setJfRunner(async (args) => {
    jfCalls.push([...args]);
    return { code: 0, stdout: args[0] === "local-data" ? localData() : "{}", stderr: "" }; // only the tailor runs of the lock tests ask for the owner data
  });
  writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-doctor.md"), "# stub\n");
  setRunnerTestHooks({ branch: async () => "jobs/2026-10-26-local" });
  Object.assign(process.env, { JF_ROOT: r.cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: "4827", JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: r.cfg.pairTokenFile, JF_LOCAL_REPO: r.cfg.repo });
});

afterEach(() => {
  resetRunnerForTests();
  setJfRunner(null);
  resetDataCache();
  delete process.env.JF_CLAUDE_BIN;
  delete process.env.JF_VIA;
});

describe("starting a doctor run", () => {
  it("mints its own run id, passes it as the job and the prompt, and asks jf for nothing", async () => {
    const status = await finishWith(OK);
    expect(status).toMatchObject({ state: "done", kind: "doctor", outcome: "ok", error: null, via: "manager" });
    expect(status.job).toMatch(DOCTOR_RUN_ID);
    expect(argvOf().slice(0, 2)).toEqual(["-p", `/jf-doctor ${status.job}`]);
    expect(envOf()).toMatchObject({ JF_RUN_KIND: "doctor", JF_RUN_JOB: status.job, JF_RUN_QUERY: DOCTOR_QUERY });
    expect(envOf().JF_RUN_MODE).toBeUndefined();
    expect(envOf().JF_RUN_COUNTER_FILE).toBeUndefined(); // no counters, seeds or company: this run files nothing
    expect(jfCalls).toEqual([]); // no job, no status gate, no candidate run to mint
    const args = argvOf();
    expect(args[args.indexOf("--max-budget-usd") + 1]).toBe("0.5");
    expect(args[args.indexOf("--max-turns") + 1]).toBe("8");
    expect(args[args.indexOf("--tools") + 1]).toBe("Read");
  });

  it("takes no job and no option: a job id or a find option is a 400 and nothing starts", async () => {
    expect(await startRun(r.cfg, "doctor", JOB)).toMatchObject({ ok: false, code: 400 });
    expect(await startRun(r.cfg, "doctor", undefined, "manager", { mode: "free" })).toMatchObject({ ok: false, code: 400 });
    expect(await startRun(r.cfg, "doctor", undefined, "manager", { target: "2026-10-25-find-deadbeef" })).toMatchObject({ ok: false, code: 400 });
    expect(r.started()).toBe(false);
    expect(getRunStatus().state).toBe("idle");
  });

  it("is unavailable without its command file or the Read hook, and refuses on main or a detached head like every other run", async () => {
    expect(await availability("doctor", r.cfg)).toEqual({ available: true, reason: null, hint: null });
    setRunnerTestHooks({ branch: async () => "main" });
    expect(await startRun(r.cfg, "doctor", null)).toMatchObject({ ok: false, code: 422 });
    setRunnerTestHooks({ branch: async () => null });
    expect(await startRun(r.cfg, "doctor", null)).toMatchObject({ ok: false, code: 422 });
    expect(r.started()).toBe(false);
    setRunnerTestHooks({ branch: async () => "jobs/2026-10-26-local" });
    const settings = path.join(r.cfg.repo, ".claude", "runner-settings.json");
    const original = readFileSync(settings, "utf8");
    const parsed = JSON.parse(original) as { hooks: { PreToolUse: { matcher: string }[] } };
    parsed.hooks.PreToolUse = parsed.hooks.PreToolUse.filter((entry) => entry.matcher !== "Read");
    writeFileSync(settings, JSON.stringify(parsed));
    const noRead = await availability("doctor", r.cfg);
    expect(noRead.available).toBe(false);
    expect(noRead.reason).toContain("Read");
    expect(await startRun(r.cfg, "doctor", null)).toMatchObject({ ok: false, code: 422 });
    writeFileSync(settings, original);
    expect((await availability("doctor", r.cfg)).available).toBe(true); // the control: the same workspace with the hook back
    unlinkSync(path.join(r.cfg.repo, ".claude", "commands", "jf-doctor.md"));
    const noCommand = await availability("doctor", r.cfg);
    expect(noCommand.available).toBe(false);
    expect(noCommand.reason).toContain("jf-doctor.md");
    expect(noCommand.hint).toBe("Or run it by hand in a Claude Code session in this repository: /jf-doctor");
  });

  it("shares the one-run-at-a-time rule: busy while another run is active or a tracker write is in flight", async () => {
    const gate = beginWrite();
    expect(gate.ok).toBe(true);
    expect(runnerLoad()).toEqual({ runActive: false, writePending: true });
    expect(await startRun(r.cfg, "doctor", null)).toMatchObject({ ok: false, code: 409 });
    if (gate.ok) gate.end();
    expect(runnerLoad()).toEqual({ runActive: false, writePending: false });
    r.configure({ sleepMs: 300, stdout: resultJson({ result: OK }) });
    expect(await startRun(r.cfg, "doctor", null)).toMatchObject({ ok: true });
    expect(runnerLoad()).toEqual({ runActive: true, writePending: false });
    expect(busyMessage()).toBe("Claude is working on the Doctor check; wait or cancel.");
    expect(await startRun(r.cfg, "doctor", null)).toMatchObject({ ok: false, code: 409 });
    await settled();
    expect(runnerLoad()).toEqual({ runActive: false, writePending: false });
  });

  it("a doctor run does not block a tracker write (it writes nothing under tracker/), and a write in flight still holds the next run back", async () => {
    r.configure({ sleepMs: 400, stdout: resultJson({ result: OK }) });
    expect(await startRun(r.cfg, "doctor", null)).toMatchObject({ ok: true });
    expect(getRunStatus()).toMatchObject({ state: "running", kind: "doctor" });
    const gate = beginWrite();
    expect(gate).toMatchObject({ ok: true });
    expect(runnerLoad()).toEqual({ runActive: true, writePending: true });
    const second = beginWrite(); // writes do not block each other either
    expect(second).toMatchObject({ ok: true });
    if (gate.ok) gate.end();
    if (second.ok) second.end();
    expect(runnerLoad()).toEqual({ runActive: true, writePending: false });
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: true, status: { state: "queued" } }); // the run slot is still the Doctor's: a Generate request waits
    cancelRun({ job: JOB }); // out of the queue, so it does not start when the Doctor check ends
    await settled();
    expect(getRunStatus()).toMatchObject({ state: "done", kind: "doctor", outcome: "ok" });
    const held = beginWrite();
    expect(held.ok).toBe(true);
    expect(await startRun(r.cfg, "doctor", null)).toMatchObject({ ok: false, code: 409 });
    if (held.ok) held.end();
  });

  it("every other kind of run still blocks a tracker write (a tailor run here; check-email and find runs are pinned in their own run tests)", async () => {
    r.configure({ sleepMs: 400, stdout: resultJson() });
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: true });
    expect(getRunStatus()).toMatchObject({ state: "running", kind: "tailor" });
    expect(beginWrite()).toMatchObject({ ok: false, message: expect.stringContaining(JOB) });
    await settled();
    expect(beginWrite()).toMatchObject({ ok: true });
  });
});

describe("the run's time limit", () => {
  /** The delays of the timers the runner sets while a run starts (the child's time limit is the long one). */
  async function delaysOf(kind: "doctor" | "tailor"): Promise<number[]> {
    const spy = vi.spyOn(globalThis, "setTimeout");
    try {
      r.configure({ stdout: resultJson({ result: OK }) });
      expect(await startRun(r.cfg, kind, kind === "tailor" ? JOB : null)).toMatchObject({ ok: true });
      await settled();
      return spy.mock.calls.map((call) => Number(call[1])).filter((ms) => ms >= 60_000);
    } finally {
      spy.mockRestore();
    }
  }

  it("a doctor run is stopped after 3 minutes, a tailor run after 20", async () => {
    expect(await delaysOf("doctor")).toEqual([DOCTOR_TIMEOUT_MS]);
    resetRunnerForTests();
    setRunnerTestHooks({ branch: async () => "jobs/2026-10-26-local" });
    expect(await delaysOf("tailor")).toEqual([RUN_TIMEOUT_MS]);
  });

  it("a doctor run that outlives its limit is killed, fails with the timeout word and saves nothing", async () => {
    setRunnerTestHooks({ timings: { timeoutMs: 400, graceMs: 200 } }); // the test's own short limit, for every kind
    r.configure({ sleepMs: 5000, stdout: resultJson({ result: OK }) });
    expect(await startRun(r.cfg, "doctor", null)).toMatchObject({ ok: true });
    await settled();
    expect(getRunStatus()).toMatchObject({ state: "failed", kind: "doctor", error: "timeout" });
    expect(readBilled(r.cfg)).toBeNull();
    await gone(Number(r.read("pid.txt")));
  });
});

describe("the logs of the daily check", () => {
  const seed = (name: string, ageSeconds: number) => {
    const dir = runLogDir(r.cfg);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, name), "old");
    const at = Date.now() / 1000 - ageSeconds;
    utimesSync(path.join(dir, name), at, at);
  };
  const logs = (kind: string) => readdirSync(runLogDir(r.cfg)).filter((name) => name.startsWith(`${kind}-`) && name.endsWith(".log")).sort();

  it("keeps only the newest 2 doctor logs, the new one included", async () => {
    for (let i = 0; i < 5; i += 1) seed(`doctor-2026-10-2${i}-doctor-0a1b2c3${i}-stamp.log`, 5000 - i * 100); // the last is the newest
    await finishWith(OK);
    const left = logs("doctor");
    expect(left).toHaveLength(2);
    expect(left).toContain("doctor-2026-10-24-doctor-0a1b2c34-stamp.log"); // the newest old one stays beside the new one
    for (const i of [0, 1, 2, 3]) expect(left).not.toContain(`doctor-2026-10-2${i}-doctor-0a1b2c3${i}-stamp.log`);
  });

  it("doctor logs do not use up the other kinds' ten slots, and any run trims them to the newest 2", async () => {
    for (let i = 0; i < 9; i += 1) seed(`tailor-2026-10-21-acme-vp-${i}-stamp.log`, 9000 - i * 100); // nine older logs of another kind
    for (let i = 0; i < 5; i += 1) seed(`doctor-2026-10-2${i}-doctor-0a1b2c3${i}-stamp.log`, 500 - i * 10); // newer than all of them: the old shared count would have evicted tailor logs
    r.configure({ stdout: resultJson() });
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: true });
    await settled();
    expect(logs("tailor")).toHaveLength(10); // the nine old ones and the new one
    expect(logs("doctor")).toEqual(["doctor-2026-10-23-doctor-0a1b2c33-stamp.log", "doctor-2026-10-24-doctor-0a1b2c34-stamp.log"]);
  });

  it("a doctor run takes no slot from the other kinds either: their ten stay", async () => {
    for (let i = 0; i < 10; i += 1) seed(`tailor-2026-10-21-acme-vp-${i}-stamp.log`, 9000 - i * 100);
    await finishWith(OK);
    expect(logs("tailor")).toHaveLength(10);
    expect(logs("doctor")).toHaveLength(1);
  });
});

describe("the end of a doctor run", () => {
  it("a valid line saves the result file: at, claude and gmail ok, private, and the Doctor page's reader accepts it", async () => {
    const before = Date.now();
    const status = await finishWith(OK);
    expect(status).toMatchObject({ state: "done", outcome: "ok", check_email: null, find: null });
    const saved = readBilled(r.cfg);
    expect(saved).toEqual({ at: expect.any(String), claude: true, gmail: "ok" });
    expect(Date.parse(saved?.at ?? "")).toBeGreaterThanOrEqual(before - 1000);
    expect(Object.keys(JSON.parse(readFileSync(lastFile(), "utf8")) as object)).toEqual(["at", "claude", "gmail"]);
    expect(statSync(lastFile()).mode & 0o777).toBe(0o600);
    expect(readdirSync(runLogDir(r.cfg)).filter((name) => name.includes("doctor-last"))).toEqual([DOCTOR_LAST_FILE]);
  });

  it("Gmail unavailable is a finding, not a failed run: the file says unavailable and the run is done", async () => {
    const status = await finishWith(DOWN);
    expect(status).toMatchObject({ state: "done", outcome: "ok", error: null });
    expect(readBilled(r.cfg)).toMatchObject({ claude: true, gmail: "unavailable" });
  });

  it("a result that is not exactly one of the two lines fails the run and writes nothing (an earlier result stays)", async () => {
    await finishWith(OK);
    const earlier = readFileSync(lastFile(), "utf8");
    for (const text of [
      'DOCTOR_RESULT: {"claude": true, "gmail": "ok", "count": 12}', "All good: 12 threads, newest from a recruiter.", `Checked.\n${OK}`, `${OK}\nThanks`,
      'DOCTOR_RESULT: {"claude": false, "gmail": "ok"}', 'DOCTOR_RESULT: {"claude": true, "gmail": "unknown"}', "",
    ]) {
      const status = await finishWith(text);
      expect(status, JSON.stringify(text)).toMatchObject({ state: "failed", outcome: "failed", error: "no-result" });
      expect(readFileSync(lastFile(), "utf8"), JSON.stringify(text)).toBe(earlier);
    }
  });

  it("a run that fails, is cancelled or hits the budget saves nothing, even if its text holds a valid line", async () => {
    const failed = await finishWith(OK, { is_error: true });
    expect(failed).toMatchObject({ state: "failed", error: "claude-error" });
    expect(readBilled(r.cfg)).toBeNull();
    r.configure({ stdout: resultJson({ result: OK }), exitCode: 1 });
    expect(await startRun(r.cfg, "doctor", null)).toMatchObject({ ok: true });
    await settled();
    expect(getRunStatus()).toMatchObject({ state: "failed" });
    expect(readBilled(r.cfg)).toBeNull();
    const budget = await finishWith(OK, { is_error: true, subtype: "error_max_budget_usd" });
    expect(budget).toMatchObject({ state: "failed", error: "budget" });
    expect(readBilled(r.cfg)).toBeNull();
    r.configure({ sleepMs: 5000, stdout: resultJson({ result: OK }) });
    expect(await startRun(r.cfg, "doctor", null)).toMatchObject({ ok: true });
    await waitFor(() => r.started());
    cancelRun();
    await settled();
    expect(getRunStatus()).toMatchObject({ state: "cancelled", kind: "doctor" });
    expect(readBilled(r.cfg)).toBeNull();
    await gone(Number(r.read("pid.txt")));
  });

  it("a result file that cannot be saved fails the run instead of claiming a check that left no trace", async () => {
    mkdirSync(runLogDir(r.cfg), { recursive: true });
    mkdirSync(lastFile()); // a folder where the file belongs: the rename cannot replace it
    const status = await finishWith(OK);
    expect(status).toMatchObject({ state: "failed", outcome: "failed", error: "no-result" });
    expect(readdirSync(runLogDir(r.cfg)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("shows no last lines of the run (it could quote an email subject), and keeps its log under the doctor name", async () => {
    const status = await finishWith(`Found 12 threads. Subject: Offer details\n${OK}`);
    expect(status.state).toBe("failed");
    expect(getRunStatus().tail).toEqual([]);
    expect(readdirSync(runLogDir(r.cfg)).some((name) => name.startsWith("doctor-") && name.endsWith(".log"))).toBe(true);
  });

  it("touches nothing in the tracker", async () => {
    await finishWith(OK);
    expect(readdirSync(path.join(r.cfg.root, "tracker"))).toEqual(["jobs"]);
    expect(readdirSync(path.join(r.cfg.root, "tracker", "jobs"))).toEqual([JOB]);
  });
});
