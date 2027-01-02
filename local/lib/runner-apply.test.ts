/**
 * The apply run's life: one application at a time, with a status and a Stop of its own, in no list, gate or queue of the other runs. A fake `claude` and a fake `jf`, never the real ones.
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleAction } from "./action-route";
import { stopPlanOf } from "./actions";
import { csrfToken, uiCookieName } from "./auth";
import { resetDataCache } from "./data";
import { setJfRunner, type JfRunner } from "./jf";
import {
  APPLY_ACTIVE, applyRunStatus, beginWrite, busyMessage, checkApplyRun, getRunStatus, listRuns, noteHold, resetRunnerForTests, runLogDir, setRunnerTestHooks, shutdownRunner, startApplyRun, startRun, stopApplyRun, sweepEarlierApply,
} from "./runner";
import { processStart } from "./runner-process";
import { alive, applyJf, applyRecord, applyStarted, type ApplyJf, gone, JOB, resultJson, rig, streamOf, waitFor, writeApplyState, type Rig } from "./runner-test-support";
import { UI_TOKEN } from "./test-support";

const JOB_B = "2026-10-22-globex-cto";
const PORT = 4827;
let r: Rig;
let jf: ApplyJf;
let clock: number;

const request = (job = JOB) => ({
  urls: ["https://job-boards.greenhouse.io/acme/jobs/1"],
  files: ["Jordan-Example-Resume-Acme.pdf", "Jordan-Example-Cover-Letter-Acme.txt"].map((name) => path.join(r.cfg.root, "tracker", "jobs", job, name)),
});
const apply = (job = JOB) => startApplyRun(r.cfg, job, request(job), "extension");
const beside = (suffix: string, n = 1): string => path.join(runLogDir(r.cfg), `apply-${JOB}-${n}${suffix}`);
const fileState = (n = 1): { state: string } => JSON.parse(readFileSync(beside(".json", n), "utf8")) as { state: string };
const useJf = (options: Parameters<typeof applyJf>[1] = {}): void => {
  jf = applyJf(r, { jobs: [JOB, JOB_B], ...options });
  setJfRunner(jf.runner);
};
/** A started run whose tab is open and whose page 1 is sorted. */
async function working(): Promise<number> {
  expect(await apply()).toMatchObject({ ok: true });
  await waitFor(() => applyStarted(r, JOB, 1));
  writeFileSync(beside(".tab"), "");
  writeApplyState(r, JOB, 1, { page: 1, scan: "scan-1", tab: 7 });
  return applyRecord(r, JOB, 1).pid;
}
const ended = (): Promise<void> => waitFor(() => applyRunStatus()?.state === "ended");
const pass = (seconds: number): void => {
  clock += seconds * 1000;
  checkApplyRun();
};

beforeEach(() => {
  resetRunnerForTests();
  resetDataCache();
  r = rig();
  clock = Date.now();
  for (const name of ["jf-apply-headless.md", "jf-form-plan-headless.md"]) writeFileSync(path.join(r.cfg.repo, ".claude", "commands", name), "# stub\n");
  mkdirSync(path.join(r.cfg.root, "tracker", "jobs", JOB_B), { recursive: true });
  writeFileSync(path.join(r.cfg.root, "tracker", "jobs", JOB_B, "job.md"), "---\n---\n");
  useJf();
  setRunnerTestHooks({ branch: async () => "jobs/2026-10-25-local", clock: () => clock, timings: { graceMs: 300 } });
  Object.assign(process.env, { JF_ROOT: r.cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: String(PORT), JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: r.cfg.pairTokenFile, JF_LOCAL_REPO: r.cfg.repo });
  r.configure({ stdoutEarly: streamOf([{ type: "system", subtype: "init" }]), stdout: resultJson({ result: "APPLY_RUN_RESULT: ok" }), sleepMs: 30_000 });
});

afterEach(() => {
  resetRunnerForTests();
  setJfRunner(null);
  resetDataCache();
  delete process.env.JF_CLAUDE_BIN;
});

describe("starting one", () => {
  it("mints the run from the addresses and files, starts Claude with its number and shows a status of its own only", async () => {
    expect(applyRunStatus()).toBeNull();
    expect(await apply()).toMatchObject({ ok: true, status: { kind: "apply", state: "running", job: JOB, apply: 1, via: "extension" } });
    expect(jf.calls[0]).toEqual({ args: ["apply-run", "new", JOB, "--state-dir", runLogDir(r.cfg)], stdin: JSON.stringify(request()), via: "panel" });
    await waitFor(() => applyStarted(r, JOB, 1));
    const seen = applyRecord(r, JOB, 1);
    expect(seen.argv.slice(0, 3)).toEqual(["-p", `/jf-apply-headless ${JOB} 1`, "--chrome"]);
    expect(seen.env).toMatchObject({ JF_RUN_APPLY: "1", JF_RUN_APPLY_STATE: beside(".json") });
    expect(seen.argv.join(" ")).not.toContain("greenhouse.io"); // the address reaches it through `jf apply-run form` only
    expect(applyRunStatus()).toMatchObject({ job: JOB, n: 1, state: "starting", reason: null });
    writeFileSync(beside(".tab"), "");
    expect(applyRunStatus()).toMatchObject({ state: "working" });
    writeApplyState(r, JOB, 1, { pending: { kind: "ask" } });
    expect(applyRunStatus()).toMatchObject({ state: "waiting" });
    writeApplyState(r, JOB, 1, { state: "paused" });
    expect(applyRunStatus()).toMatchObject({ state: "paused" }); // the applicant has the page: that comes first
    // No other part of the runner sees it: not the lists, not the busy message, not the tracker's write gate.
    expect([listRuns(), busyMessage(), getRunStatus().state]).toEqual([[], null, "idle"]);
    const gate = beginWrite();
    expect(gate.ok).toBe(true);
    if (gate.ok) gate.end();
  });

  it("a second start while one is starting, working or waiting is refused with one sentence", async () => {
    const first = apply(); // not awaited: the first is still starting
    expect(applyRunStatus()).toMatchObject({ job: JOB, n: null, state: "starting" });
    expect(await apply(JOB_B)).toEqual({ ok: false, code: 409, error: APPLY_ACTIVE });
    expect(await first).toMatchObject({ ok: true });
    await waitFor(() => applyStarted(r, JOB, 1));
    expect(await apply()).toEqual({ ok: false, code: 409, error: APPLY_ACTIVE });
    writeApplyState(r, JOB, 1, { pending: { kind: "ask" } });
    expect(await apply(JOB_B)).toEqual({ ok: false, code: 409, error: APPLY_ACTIVE });
    expect(jf.calls.filter((call) => call.args[1] === "new")).toHaveLength(1);
  });

  it("is refused for a job that is not tailored or not there, without a browser hook, and with jf's own sentence; nothing stays behind", async () => {
    useJf({ statusOf: () => "pursue" });
    expect(await apply()).toMatchObject({ ok: false, code: 422, error: expect.stringContaining("tailored") });
    expect(await apply("2026-10-23-nobody-here")).toMatchObject({ ok: false, code: 404 });
    resetDataCache();
    useJf({ refuse: "an address must be a plain https address, and never a LinkedIn one" });
    expect(await apply()).toMatchObject({ ok: false, code: 422, error: "Claude could not be started: an address must be a plain https address, and never a LinkedIn one." });
    resetDataCache();
    useJf({ refuse: "[Errno 28] No space left on device: '/Users/x/y'" });
    expect(JSON.stringify(await apply())).not.toContain("/Users/x");
    const settings = path.join(r.cfg.repo, ".claude", "runner-settings.json");
    writeFileSync(settings, readFileSync(settings, "utf8").replace("mcp__claude-in-chrome__.*", "mcp__none__.*"));
    resetDataCache();
    useJf();
    expect(await apply()).toMatchObject({ ok: false, code: 422, error: expect.stringContaining("browser hook") });
    expect(jf.calls).toEqual([]); // before anything is made
    expect([applyRunStatus(), r.started()]).toEqual([null, false]);
    expect(await startRun(r.cfg, "apply", JOB)).toMatchObject({ ok: false, code: 400 }); // no other door
  });

  it("a start that fails after the number was made clears that run, and the next press works", async () => {
    const bad = { ...request(), files: [path.join(r.cfg.root, "tracker", "jobs", JOB, "a b*.pdf")] };
    expect(await startApplyRun(r.cfg, JOB, bad, "extension")).toMatchObject({ ok: false, code: 422 });
    expect(jf.calls.map((call) => call.args[1])).toEqual(["new", "clear"]);
    expect(applyRunStatus()).toBeNull();
    expect(await apply()).toMatchObject({ ok: true });
  });
});

describe("the job's documents", () => {
  it("Generate, redraft and Approve for that job are refused while it is active; other jobs are not", async () => {
    await working();
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: false, code: 409, error: expect.stringContaining("application") });
    const approve = (job: string) => handleAction(new Request(`http://127.0.0.1:${PORT}/api/action`, {
      method: "POST", body: JSON.stringify({ action: "tailor-finalize", job, alias: "Acme" }),
      headers: { host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}`, "content-type": "application/json", cookie: `${uiCookieName(PORT)}=${UI_TOKEN}`, "x-jf-csrf": csrfToken(r.cfg) },
    }), r.cfg);
    const refused = await approve(JOB);
    expect([refused.status, ((await refused.json()) as { error: string }).error]).toEqual([409, expect.stringContaining("application")]);
    expect((await approve(JOB_B)).status).toBe(200);
    expect(await startRun(r.cfg, "tailor", JOB_B)).toMatchObject({ ok: true });
  });

  it("it is refused while that job's documents are being made, and while a change is being saved", async () => {
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: true });
    expect(await apply()).toMatchObject({ ok: false, code: 409, error: expect.stringContaining("documents are being drafted") });
    resetRunnerForTests();
    setRunnerTestHooks({ branch: async () => "jobs/2026-10-25-local" });
    const gate = beginWrite(); // Approve runs under this gate
    expect(await apply()).toMatchObject({ ok: false, code: 409, error: expect.stringContaining("still being saved") });
    if (gate.ok) gate.end();
    expect(await apply()).toMatchObject({ ok: true });
  });

  it("a job that leaves tailored stops its run; another job's move does not", async () => {
    const pid = await working();
    await stopPlanOf(JOB_B);
    expect(applyRunStatus()).toMatchObject({ state: "working", reason: null });
    await stopPlanOf(JOB);
    await ended();
    expect(applyRunStatus()).toMatchObject({ state: "ended", reason: "job-moved" });
    expect(await gone(pid)).toBe(true);
    await waitFor(() => jf.calls.some((call) => call.args[1] === "clear")); // its files go in the background: not into the next test
  });
});

describe("the answers of a run that is over", () => {
  const cleared = (): string[] => jf.calls.filter((call) => call.args[0] === "apply-run" && call.args[1] === "clear").map((call) => call.args.slice(2, 4).join(" "));

  it("its state files go when the job leaves tailored, once the run has ended; another job's stay", async () => {
    await working();
    for (const [job, n] of [[JOB, 2], [JOB_B, 1]] as const) writeFileSync(path.join(runLogDir(r.cfg), `apply-${job}-${n}.json`), "{}");
    await stopPlanOf(JOB);
    await ended();
    await waitFor(() => cleared().length === 2);
    expect(cleared().sort()).toEqual([`${JOB} 1`, `${JOB} 2`]);
  });

  it("nothing is cleared while the job is still tailored", async () => {
    await working();
    await stopApplyRun("stopped");
    await ended();
    expect(cleared()).toEqual([]);
  });
});

describe("the hold report", () => {
  it("counts only for the questions it was made for, and a bad one takes the last good one away at once", async () => {
    await working();
    expect(noteHold("scan-1")).toBe(true);
    expect(readFileSync(beside(".hold"), "utf8")).toBe("scan-1");
    expect(statSync(beside(".hold")).mode & 0o777).toBe(0o600);
    expect(noteHold("scan-0")).toBe(false);
    expect(existsSync(beside(".hold"))).toBe(false);
    noteHold("scan-1");
    expect(noteHold(null)).toBe(false);
    expect(existsSync(beside(".hold"))).toBe(false);
    writeApplyState(r, JOB, 1, { state: "paused" });
    expect(noteHold("scan-1")).toBe(false); // the applicant has the page
    expect(noteHold("")).toBe(false);
  });

  it("no good hold report for 120 seconds while working with nothing pending stops the run with reason hold-lost", async () => {
    await working();
    pass(100);
    noteHold("scan-1");
    pass(119);
    expect(applyRunStatus()).toMatchObject({ state: "working", reason: null });
    pass(2);
    await ended();
    expect(applyRunStatus()).toMatchObject({ state: "ended", reason: "hold-lost" });
  });

  it("with a question pending and the panel closed for ten minutes, the run is still there", async () => {
    const pid = await working();
    writeApplyState(r, JOB, 1, { pending: { kind: "ask", k: 1 } });
    for (let i = 0; i < 120; i += 1) pass(5);
    expect(applyRunStatus()).toMatchObject({ state: "waiting", reason: null });
    writeApplyState(r, JOB, 1, { pending: null }); // answered: two full minutes from here
    pass(100);
    expect(applyRunStatus()).toMatchObject({ state: "working", reason: null });
    writeApplyState(r, JOB, 1, { state: "paused" });
    for (let i = 0; i < 120; i += 1) pass(5);
    expect(applyRunStatus()).toMatchObject({ state: "paused", reason: null });
    expect(alive(pid)).toBe(true);
  });
});

describe("the end", () => {
  it("Stop kills the process group, and the state file says ended before the kill", async () => {
    r.configure({ sleepMs: 30_000, grandchild: true });
    const seen: [boolean, boolean][] = [];
    useJf();
    const inner = jf.runner;
    let pid = 0;
    setJfRunner(async (args, opts) => {
      if (args[1] === "set-state") seen.push([alive(pid), existsSync(beside(".hold"))]); // still alive, and already unable to act
      return inner(args, opts);
    });
    pid = await working();
    await waitFor(() => existsSync(path.join(r.dir, "grandchild.txt")));
    noteHold("scan-1");
    expect(await stopApplyRun("stopped")).toBe(true);
    expect(fileState().state).toBe("ended");
    await ended();
    expect(seen).toEqual([[true, false]]);
    expect([alive(pid), alive(Number(r.read("grandchild.txt")))]).toEqual([false, false]);
    expect(applyRunStatus()).toMatchObject({ job: JOB, n: 1, state: "ended", reason: "stopped" });
    expect(await stopApplyRun("stopped")).toBe(false); // nothing left to stop
    expect(await apply(JOB_B)).toMatchObject({ ok: true }); // the place is free
  });

  it("Stop still kills when jf cannot write the state", async () => {
    const pid = await working();
    const inner = jf.runner;
    setJfRunner((args, opts) => (args[1] === "set-state" ? Promise.reject(new Error("jf timed out")) : inner(args, opts)));
    expect(await stopApplyRun("stopped")).toBe(true);
    await ended();
    expect(alive(pid)).toBe(false);
  });

  it("Stop while it is still starting: Claude never starts", async () => {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const inner = jf.runner;
    const slow: JfRunner = async (args, opts) => {
      if (args[1] === "new") await held;
      return inner(args, opts);
    };
    setJfRunner(slow);
    const first = apply();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const stopping = stopApplyRun("stopped");
    release();
    expect(await first).toMatchObject({ ok: false, code: 409 });
    expect(await stopping).toBe(true);
    await ended();
    expect([applyRunStatus()?.reason, r.started()]).toEqual(["stopped", false]);
    expect(jf.calls.map((call) => call.args[1])).toEqual(["new", "clear"]);
  });

  it("ended is reported only after the group is gone", async () => {
    r.configure({ sleepMs: 30_000, grandchild: true });
    const pid = await working();
    await waitFor(() => existsSync(path.join(r.dir, "grandchild.txt")));
    const stopping = stopApplyRun("stopped");
    for (let now = applyRunStatus(); now?.state !== "ended"; now = applyRunStatus()) {
      expect(now).toMatchObject({ state: "working", reason: "stopped" }); // never "paused": that would hand the page over
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect([alive(pid), alive(Number(r.read("grandchild.txt")))]).toEqual([false, false]);
    await stopping;
  });

  it.each([
    ["finished", { stdout: resultJson({ result: "APPLY_RUN_RESULT: ok" }) }], ["closed", { stdout: resultJson({ result: "x\nAPPLY_RUN_RESULT: stopped closed" }) }],
    ["claude-error", { stdout: resultJson({ result: "APPLY_RUN_RESULT: stopped <b>made up</b>" }) }], ["claude-error", { stdout: resultJson({ result: "I am done." }) }],
    ["limit", { stdout: resultJson({ subtype: "error_max_turns", is_error: true, result: undefined }), exitCode: 1 }], ["limit", { stdout: resultJson({ subtype: "error_max_budget_usd", is_error: true }), exitCode: 1 }],
    ["claude-error", { stdout: "", exitCode: 1 }],
  ])("a run that ends by itself says %s, and its state file says ended", async (reason, fake) => {
    r.configure(fake);
    expect(await apply()).toMatchObject({ ok: true });
    await ended();
    expect(applyRunStatus()).toMatchObject({ state: "ended", reason });
    expect(fileState().state).toBe("ended");
    expect(existsSync(path.join(runLogDir(r.cfg), "active.pid"))).toBe(false);
  });

  it("the 90 minutes are up: timeout; and a run that jf ended for waiting too long is stopped", async () => {
    setRunnerTestHooks({ timings: { timeoutMs: 400, graceMs: 200 } });
    await working();
    await ended();
    expect(applyRunStatus()).toMatchObject({ reason: "timeout" });
    setRunnerTestHooks({ timings: null });
    expect(await apply()).toMatchObject({ ok: true });
    await waitFor(() => applyStarted(r, JOB, 2));
    writeApplyState(r, JOB, 2, { state: "ended", reason: "stopped waiting" });
    checkApplyRun();
    await ended();
    expect(applyRunStatus()).toMatchObject({ n: 2, reason: "stopped-waiting" });
  });

  it.each([["pay asked", "pay-asked"], ["page changes", "page-changes"]])("a run that jf ended (%s) says why, whatever Claude said last", async (said, reason) => {
    await working();
    writeApplyState(r, JOB, 1, { state: "ended", reason: said });
    checkApplyRun();
    await ended();
    expect(applyRunStatus()).toMatchObject({ n: 1, reason });
  });

  it("is refused, with nothing left behind, when Claude turns out not to start", async () => {
    writeFileSync(process.env.JF_CLAUDE_BIN as string, "#!/nonexistent/interpreter\n"); // executable, and no child can come of it
    expect(await apply()).toMatchObject({ ok: false, code: 422, error: "Claude could not be started." });
    expect(jf.calls.map((call) => call.args[1])).toEqual(["new", "clear"]);
    expect([applyRunStatus(), existsSync(path.join(runLogDir(r.cfg), "active.pid"))]).toEqual([null, false]);
  });
});

describe("a manager restart", () => {
  /** A process group left by a manager that was killed hard, and the pid file that manager wrote. */
  function leftover(change: (entry: Record<string, unknown>) => Record<string, unknown> = (entry) => entry, serverPid = 2 ** 22 + 1): number {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
    const pid = child.pid as number;
    mkdirSync(runLogDir(r.cfg), { recursive: true });
    const entry = change({ run_id: "a", kind: "apply", job: JOB, started_at: "x", pid, pgid: pid, leader_start: processStart(pid) });
    writeFileSync(path.join(runLogDir(r.cfg), "active.pid"), JSON.stringify({ server_pid: serverPid, server_start: processStart(serverPid), runs: [entry] }));
    return pid;
  }

  it("a manager restart reports no active run and the old process group is killed", async () => {
    const pid = leftover();
    expect(await sweepEarlierApply(r.cfg)).toBe(true);
    expect([alive(pid), applyRunStatus()]).toEqual([false, null]);
    expect(await apply()).toMatchObject({ ok: true }); // and its leftover pid file does not block a new one
  });

  it("leaves alone another kind of run, a process that only reuses the number, and a run of a manager that is still up", async () => {
    const pids = [leftover((entry) => ({ ...entry, kind: "tailor" }))];
    expect(await sweepEarlierApply(r.cfg)).toBe(true);
    for (const start of ["Thu Jan  1 00:00:00 2026", null]) {
      pids.push(leftover((entry) => ({ ...entry, leader_start: start })));
      expect(await sweepEarlierApply(r.cfg)).toBe(true);
    }
    pids.push(leftover((entry) => entry, process.ppid));
    expect(await sweepEarlierApply(r.cfg)).toBe(true);
    for (const pid of pids) {
      expect(alive(pid)).toBe(true);
      process.kill(pid, "SIGKILL");
    }
  });

  it("a server that goes down takes the run with it", async () => {
    const pid = await working();
    noteHold("scan-1");
    shutdownRunner();
    expect(await gone(pid)).toBe(true);
    expect(existsSync(beside(".hold"))).toBe(false);
  });
});
