/** Up to three tailor runs at once: runs are keyed by run_id, each with its own child, log, steps and status. A fake `claude`, never the real CLI. */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetDataCache } from "./data";
import { setJfRunner } from "./jf";
import {
  MAX_FINISHED_RUNS, activeRunInfo, availability, beginWrite, cancelRun, getRunStatus, listRuns, resetRunnerForTests, runLogDir, runnerLoad, setRunnerTestHooks, shutdownRunner, startRun,
} from "./runner";
import { TAILOR_PARALLEL } from "./runner-config";
import { JOB, alive, gone, localDataJobs, resultJson, rig, settled, streamOf, waitFor, type Rig } from "./runner-test-support";
import { UI_TOKEN } from "./test-support";

let r: Rig;
const JOB_B = "2026-10-22-globex-cto";
const JOB_C = "2026-10-23-initech-vp";
const JOBS = [JOB, JOB_B, JOB_C];
const init = { type: "system", subtype: "init", session_id: "s1" };
const pidOf = (job: string): number => Number(readFileSync(path.join(r.dir, "jobs", `${job}.pid`), "utf8"));
const pidFile = () => path.join(runLogDir(r.cfg), "active.pid");
const running = () => listRuns().filter((s) => s.state === "running");

beforeEach(() => {
  resetRunnerForTests();
  resetDataCache();
  r = rig();
  setJfRunner(async () => ({ code: 0, stdout: localDataJobs([...JOBS.map((id) => ({ id })), { id: "2026-10-24-solo-vp", status: "applied" }]), stderr: "" }));
  writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-doctor.md"), "# stub\n");
  setRunnerTestHooks({ branch: async () => "jobs/2026-10-25-local" });
  Object.assign(process.env, { JF_ROOT: r.cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: "4827", JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: r.cfg.pairTokenFile, JF_LOCAL_REPO: r.cfg.repo });
  r.configure({ stdoutEarly: streamOf([init]), stdout: resultJson(), sleepMs: 30_000 });
});

afterEach(() => {
  resetRunnerForTests();
  setJfRunner(null);
  resetDataCache();
  delete process.env.JF_CLAUDE_BIN;
});

async function startAll(jobs: readonly string[] = JOBS): Promise<void> {
  for (const job of jobs) expect(await startRun(r.cfg, "tailor", job), job).toMatchObject({ ok: true });
  await waitFor(() => jobs.every((job) => existsSync(path.join(r.dir, "jobs", `${job}.pid`))));
}

describe("parallel tailor runs", () => {
  it("three tailor runs on three jobs run at once, each with its own run_id, child, log and steps", async () => {
    expect(TAILOR_PARALLEL).toBe(3);
    await startAll();
    const live = running();
    expect(live).toHaveLength(3);
    expect(new Set(live.map((s) => s.run_id)).size).toBe(3);
    for (const s of live) {
      expect(s.run_id).toMatch(/^[0-9a-f]{16}$/);
      expect(s.entry_id).toBe(s.run_id); // a run that is not a follow-on is the first of its own entry
      expect(s.kind).toBe("tailor");
    }
    const pids = JOBS.map(pidOf);
    expect(new Set(pids).size).toBe(3);
    for (const pid of pids) expect(alive(pid)).toBe(true);
    const logs = readdirSync(runLogDir(r.cfg)).filter((name) => name.endsWith(".log"));
    expect(logs).toHaveLength(3);
    for (const job of JOBS) expect(logs.some((name) => name.includes(job)), job).toBe(true);
    await waitFor(() => running().every((s) => s.steps.length >= 1));
    for (const s of running()) expect(s.steps.map((step) => step.label)).toEqual(["started (Generate documents, budget $5)"]);
    for (const s of live) cancelRun({ run_id: s.run_id as string });
    await settled();
    for (const pid of pids) expect(await gone(pid)).toBe(true);
  });

  it("two requests for one job at once start one run, and a second request for it afterwards is a 409", async () => {
    const [a, b] = await Promise.all([startRun(r.cfg, "tailor", JOB), startRun(r.cfg, "tailor", JOB)]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: false, code: 409 });
    expect(await startRun(r.cfg, "tailor", JOB_B)).toMatchObject({ ok: true }); // another job is still welcome
    expect(running()).toHaveLength(2);
  });

  it("a fourth tailor run waits in the queue while three are active (runner-queue.test.ts covers the queue)", async () => {
    await startAll();
    setJfRunner(async () => ({ code: 0, stdout: localDataJobs([...JOBS, "2026-10-24-solo-vp"].map((id) => ({ id }))), stderr: "" }));
    resetDataCache();
    expect(await startRun(r.cfg, "tailor", "2026-10-24-solo-vp")).toMatchObject({ ok: true, status: { state: "queued", queue_position: 1 } });
    expect(running()).toHaveLength(3);
  });

  it("a doctor run is a 409 while a tailor run is active, and a tailor run waits in the queue while the doctor run is", async () => {
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: true });
    expect(await startRun(r.cfg, "doctor", null)).toMatchObject({ ok: false, code: 409 });
    cancelRun({ run_id: running()[0].run_id as string });
    await settled();
    expect(await startRun(r.cfg, "doctor", null)).toMatchObject({ ok: true });
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: true, status: { state: "queued" } });
    cancelRun({ job: JOB }); // out of the queue, so it does not start when the doctor run ends
    cancelRun();
    await settled();
  });

  it("runnerLoad().runActive is true while any run is active, and a tracker write is refused until the last one ends", async () => {
    await startAll([JOB, JOB_B]);
    expect(runnerLoad()).toEqual({ runActive: true, writePending: false });
    const [first, second] = running();
    cancelRun({ run_id: first.run_id as string });
    await waitFor(() => running().length === 1);
    expect(runnerLoad().runActive).toBe(true);
    expect(beginWrite()).toMatchObject({ ok: false });
    cancelRun({ run_id: second.run_id as string });
    await settled();
    expect(runnerLoad().runActive).toBe(false);
    const gate = beginWrite();
    expect(gate.ok).toBe(true);
    if (gate.ok) gate.end();
  });

  it("cancelRun({ run_id }) stops that run only; cancelRun() with two active changes nothing", async () => {
    await startAll([JOB, JOB_B]);
    const [a, b] = running();
    cancelRun(); // two are active: nothing changes
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(running()).toHaveLength(2);
    expect([pidOf(JOB), pidOf(JOB_B)].every(alive)).toBe(true);
    const stopped = cancelRun({ run_id: a.run_id as string });
    expect(stopped).toMatchObject({ run_id: a.run_id }); // the answer names the run it stopped; it reads "cancelled" once its child has gone
    await waitFor(() => running().length === 1);
    expect(running()[0].run_id).toBe(b.run_id);
    expect(alive(pidOf(b.job as string))).toBe(true);
    expect(cancelRun({ job: b.job as string })).toMatchObject({ run_id: b.run_id });
    await settled();
    expect(listRuns().map((s) => s.state)).toEqual(["cancelled", "cancelled"]);
  });

  it("getRunStatus(job) answers for that job; getRunStatus() answers the newest active run", async () => {
    await startAll([JOB, JOB_B]);
    expect(getRunStatus(JOB)).toMatchObject({ job: JOB, state: "running" });
    expect(getRunStatus(JOB_B)).toMatchObject({ job: JOB_B, state: "running" });
    expect(getRunStatus()).toMatchObject({ job: JOB_B }); // the newest
    expect(getRunStatus(JOB_C).state).toBe("idle"); // a job with no run
    expect(activeRunInfo(JOB)).toMatchObject({ kind: "tailor", job: JOB, mode: null });
    expect(activeRunInfo()).toMatchObject({ job: JOB_B });
    expect(activeRunInfo(JOB_C)).toBeNull();
    cancelRun({ job: JOB_B });
    await waitFor(() => running().length === 1);
    expect(getRunStatus()).toMatchObject({ job: JOB, state: "running" }); // the only active run now
    expect(getRunStatus(JOB_B)).toMatchObject({ state: "cancelled" }); // else the job's newest finished run
  });

  it("listRuns keeps every finished run up to the cap (30) with their steps, active runs first", async () => {
    expect(MAX_FINISHED_RUNS).toBe(30); // the batch picker's 20 plus the 3 at once, with room: nothing goes before Dismiss (the cap itself is pinned in runner-hardening.test.ts)
    r.configure({ stdout: streamOf([init], "Drafted.\nTAILOR_RESULT: ok") });
    const ids: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      const started = await startRun(r.cfg, "tailor", JOB);
      expect(started).toMatchObject({ ok: true });
      if (started.ok) ids.push(started.status.run_id as string);
      await settled();
    }
    r.configure({ stdoutEarly: streamOf([init]), stdout: resultJson(), sleepMs: 30_000 });
    expect(await startRun(r.cfg, "tailor", JOB_B)).toMatchObject({ ok: true });
    const listed = listRuns();
    expect(listed[0]).toMatchObject({ state: "running", job: JOB_B }); // active first
    expect(listed.slice(1).map((s) => s.run_id)).toEqual([...ids].reverse()); // then the finished, newest first; none of the ten is gone
    for (const s of listed.slice(1)) expect(s.steps.map((step) => step.label)).toEqual(["started (Generate documents, budget $5)"]);
  });

  it("active.pid lists every child and is removed when the last run ends", async () => {
    await startAll();
    const recorded = JSON.parse(readFileSync(pidFile(), "utf8")) as { server_pid: number; server_start: string; runs: Array<Record<string, unknown>> };
    expect(recorded.server_pid).toBe(process.pid);
    expect(typeof recorded.server_start).toBe("string");
    expect(recorded.runs).toHaveLength(3);
    for (const job of JOBS) {
      const entry = recorded.runs.find((e) => e.job === job);
      expect(entry, job).toMatchObject({ kind: "tailor", pid: pidOf(job), pgid: pidOf(job) });
      expect(typeof entry?.leader_start).toBe("string");
      expect(entry?.run_id).toMatch(/^[0-9a-f]{16}$/);
    }
    cancelRun({ job: JOB });
    await waitFor(() => running().length === 2);
    await waitFor(() => (JSON.parse(readFileSync(pidFile(), "utf8")) as { runs: unknown[] }).runs.length === 2);
    cancelRun({ job: JOB_B });
    cancelRun({ job: JOB_C });
    await settled();
    expect(existsSync(pidFile())).toBe(false);
  });

  it("shutdown with three children kills every process group and removes active.pid", async () => {
    await startAll();
    const pids = JOBS.map(pidOf);
    expect(existsSync(pidFile())).toBe(true);
    shutdownRunner();
    for (const pid of pids) expect(await gone(pid), String(pid)).toBe(true);
    expect(existsSync(pidFile())).toBe(false);
  });

  it("an earlier server's file with one live group refuses a start; one whose groups are gone does not", async () => {
    const dir = runLogDir(r.cfg);
    mkdirSync(dir, { recursive: true });
    const sleeper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
    const sleeperPid = sleeper.pid as number;
    const entry = (pid: number, job: string) => ({ run_id: "0123456789abcdef", kind: "tailor", job, started_at: "2026-10-25T00:00:00Z", pid, pgid: pid });
    try {
      // the file of another server (a pid that is not this process): one of its two runs is gone, the other is alive
      writeFileSync(pidFile(), JSON.stringify({ server_pid: 999999, server_start: "x", runs: [entry(999998, JOB), entry(sleeperPid, JOB_B)] }));
      const result = await availability("tailor", r.cfg, JOB_C);
      expect(result.available).toBe(false);
      expect(result.reason).toContain(`ps -p ${sleeperPid}`);
      expect(await startRun(r.cfg, "tailor", JOB_C)).toMatchObject({ ok: false, code: 422 });
      expect(r.started()).toBe(false);
    } finally {
      process.kill(-sleeperPid, "SIGKILL");
      await gone(sleeperPid);
    }
    expect((await availability("tailor", r.cfg, JOB_C)).available).toBe(true); // no group is left: the file is stale
    expect(await startRun(r.cfg, "tailor", JOB_C)).toMatchObject({ ok: true });
  });

  it("a run's status carries target as company and title", async () => {
    setJfRunner(async () => ({ code: 0, stdout: localDataJobs([{ id: JOB, company: "Globex", title: "CTO" }]), stderr: "" }));
    const started = await startRun(r.cfg, "tailor", JOB);
    expect(started).toMatchObject({ ok: true, status: { target: "Globex · CTO" } });
    expect(getRunStatus(JOB).target).toBe("Globex · CTO");
  });
});
