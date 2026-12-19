/** The tailor queue: a request past the cap of three, or while another kind of run is active, waits in memory and starts first in, first out. A fake `claude`, never the real CLI. */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDataCache } from "./data";
import { setJfRunner } from "./jf";
import { MAX_QUEUE, beginWrite, cancelRun, getRunStatus, listRuns, resetRunnerForTests, setRunnerTestHooks, shutdownRunner, startRun } from "./runner";
import { JOB, localData, localDataJobs, resultJson, rig, settled, streamOf, waitFor, type Rig } from "./runner-test-support";
import { UI_TOKEN } from "./test-support";

let r: Rig;
const jobId = (n: number): string => `2026-10-10-co${n}-vp`;
const ids = (count: number): string[] => Array.from({ length: count }, (_, n) => jobId(n + 1));
const init = { type: "system", subtype: "init", session_id: "s1" };
const running = () => listRuns().filter((s) => s.state === "running");
const stateOf = (job: string) => getRunStatus(job);
const pidFileOf = (job: string) => path.join(r.dir, "jobs", `${job}.pid`);
let jobs: string[];

beforeEach(() => {
  resetRunnerForTests();
  resetDataCache();
  r = rig();
  jobs = ids(24);
  setJfRunner(async () => ({ code: 0, stdout: localDataJobs(jobs.map((id) => ({ id }))), stderr: "" }));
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

async function fillSlots(): Promise<void> {
  for (const job of ids(3)) expect(await startRun(r.cfg, "tailor", job), job).toMatchObject({ ok: true, status: { state: "running" } });
  await waitFor(() => ids(3).every((job) => existsSync(pidFileOf(job))));
}

describe("the tailor queue", () => {
  it("a fourth tailor request is queued at position 1 and starts when a slot frees", async () => {
    await fillSlots();
    const queued = await startRun(r.cfg, "tailor", jobId(4));
    expect(queued).toMatchObject({ ok: true, status: { state: "queued", kind: "tailor", job: jobId(4), queue_position: 1 } });
    const runId = queued.ok ? (queued.status.run_id as string) : "";
    expect(runId).toMatch(/^[0-9a-f]{16}$/);
    expect(listRuns().map((s) => s.state)).toEqual(["running", "running", "running", "queued"]);
    expect(existsSync(pidFileOf(jobId(4)))).toBe(false);
    cancelRun({ job: jobId(1) });
    await waitFor(() => stateOf(jobId(4)).state === "running");
    expect(stateOf(jobId(4))).toMatchObject({ state: "running", run_id: runId, entry_id: runId }); // the run keeps the entry's id
    expect(running()).toHaveLength(3);
  });

  it("a tailor request while a doctor run is active is queued and starts when it ends", async () => {
    r.configure({ stdoutEarly: streamOf([init]), stdout: resultJson(), sleepMs: 500 });
    expect(await startRun(r.cfg, "doctor", null)).toMatchObject({ ok: true });
    expect(await startRun(r.cfg, "tailor", jobId(1))).toMatchObject({ ok: true, status: { state: "queued", queue_position: 1 } });
    expect(existsSync(pidFileOf(jobId(1)))).toBe(false); // not while the doctor run is going
    await waitFor(() => stateOf(jobId(1)).state === "running", 6000);
    expect(stateOf(jobId(1))).toMatchObject({ state: "running", kind: "tailor" });
    expect(listRuns().filter((s) => s.kind === "doctor")[0]).toMatchObject({ state: expect.stringMatching(/done|failed/) });
  });

  it("the queue is first in, first out", async () => {
    await fillSlots();
    await startRun(r.cfg, "tailor", jobId(4));
    await startRun(r.cfg, "tailor", jobId(5));
    expect(stateOf(jobId(5))).toMatchObject({ state: "queued", queue_position: 2 });
    cancelRun({ job: jobId(1) });
    await waitFor(() => stateOf(jobId(4)).state === "running");
    expect(stateOf(jobId(5))).toMatchObject({ state: "queued", queue_position: 1 }); // the second waits for the next slot
    cancelRun({ job: jobId(2) });
    await waitFor(() => stateOf(jobId(5)).state === "running");
    expect(running().map((s) => s.job).sort()).toEqual([jobId(3), jobId(4), jobId(5)].sort());
  });

  it("a queued job whose status changed before its turn becomes a failed entry and is not started", async () => {
    await fillSlots();
    const onDropped = vi.fn();
    await startRun(r.cfg, "tailor", jobId(4), "manager", {}, { onDropped });
    setJfRunner(async () => ({ code: 0, stdout: localDataJobs(jobs.map((id) => ({ id, status: id === jobId(4) ? "applied" : "pursue" }))), stderr: "" }));
    resetDataCache();
    cancelRun({ job: jobId(1) });
    await waitFor(() => stateOf(jobId(4)).state === "failed");
    expect(stateOf(jobId(4))).toMatchObject({ state: "failed", error: "could-not-start", kind: "tailor", job: jobId(4) });
    expect(existsSync(pidFileOf(jobId(4)))).toBe(false);
    expect(onDropped).toHaveBeenCalledTimes(1);
  });

  it("a start still in flight when the runner is reset launches nothing and leaves no running status behind", async () => {
    // The tests above return as soon as a head shows `running`, which is before its start has finished: the next test's reset used to meet that start still awaiting.
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    setRunnerTestHooks({ branch: async () => { await gate; return "jobs/2026-10-25-local"; } });
    const pending = startRun(r.cfg, "tailor", jobId(1));
    await new Promise((resolve) => setTimeout(resolve, 100)); // the start is now waiting in its branch probe
    resetRunnerForTests();
    release();
    await pending;
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(listRuns()).toEqual([]); // no ghost `running` entry for the new state to wait on
    expect(existsSync(pidFileOf(jobId(1)))).toBe(false); // and no child was spawned
  });

  it("a queued job whose turn comes during a tracker write stays queued and starts after the write", async () => {
    r.configure({ stdoutEarly: streamOf([init]), stdout: resultJson(), sleepMs: 400 });
    expect(await startRun(r.cfg, "doctor", null)).toMatchObject({ ok: true });
    expect(await startRun(r.cfg, "tailor", jobId(1))).toMatchObject({ ok: true, status: { state: "queued" } });
    const gate = beginWrite(); // a doctor run holds no write back
    expect(gate.ok).toBe(true);
    await waitFor(() => listRuns().every((s) => s.kind !== "doctor" || s.state !== "running"), 6000); // the doctor run ends
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(stateOf(jobId(1)).state).toBe("queued"); // the write holds it back
    r.configure({ stdoutEarly: streamOf([init]), stdout: resultJson(), sleepMs: 30_000 });
    if (gate.ok) gate.end();
    await waitFor(() => stateOf(jobId(1)).state === "running", 6000);
    expect(stateOf(jobId(1)).state).toBe("running");
  });

  it("the same job cannot be queued twice, and the 21st entry is refused", async () => {
    expect(MAX_QUEUE).toBe(20);
    await fillSlots();
    expect(await startRun(r.cfg, "tailor", jobId(4))).toMatchObject({ ok: true, status: { state: "queued" } });
    expect(await startRun(r.cfg, "tailor", jobId(4))).toMatchObject({ ok: false, code: 409 });
    expect(await startRun(r.cfg, "tailor", jobId(1))).toMatchObject({ ok: false, code: 409 }); // already running
    for (let n = 5; n <= 23; n += 1) expect(await startRun(r.cfg, "tailor", jobId(n)), jobId(n)).toMatchObject({ ok: true, status: { state: "queued" } });
    expect(listRuns().filter((s) => s.state === "queued")).toHaveLength(20);
    expect(await startRun(r.cfg, "tailor", jobId(24))).toMatchObject({ ok: false, code: 409, error: "The queue is full (20 jobs)." });
  });

  it("two requests for one job at once queue it once", async () => {
    await fillSlots();
    const [a, b] = await Promise.all([startRun(r.cfg, "tailor", jobId(4)), startRun(r.cfg, "tailor", jobId(4))]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(listRuns().filter((s) => s.state === "queued")).toHaveLength(1);
  });

  it("a queued request is checked when it is queued: a job that is not there or not in pursue is refused", async () => {
    await fillSlots();
    jobs = [...jobs];
    setJfRunner(async () => ({ code: 0, stdout: localDataJobs([...ids(24).map((id) => ({ id })), { id: "2026-10-10-applied-vp", status: "applied" }]), stderr: "" }));
    resetDataCache();
    expect(await startRun(r.cfg, "tailor", "2026-10-10-applied-vp")).toMatchObject({ ok: false, code: 422 });
    expect(await startRun(r.cfg, "tailor", "2026-10-10-nobody-vp")).toMatchObject({ ok: false, code: 404 });
    expect(await startRun(r.cfg, "tailor", "not a job")).toMatchObject({ ok: false, code: 400 });
    expect(listRuns().filter((s) => s.state === "queued")).toHaveLength(0);
  });

  it("cancelRun({ run_id }) of a queued entry removes it and renumbers the rest", async () => {
    await fillSlots();
    const onDropped = vi.fn();
    const first = await startRun(r.cfg, "tailor", jobId(4), "manager", {}, { onDropped });
    await startRun(r.cfg, "tailor", jobId(5));
    await startRun(r.cfg, "tailor", jobId(6));
    const runId = first.ok ? (first.status.run_id as string) : "";
    expect(cancelRun({ run_id: runId })).toMatchObject({ state: "cancelled", job: jobId(4), run_id: runId });
    expect(onDropped).toHaveBeenCalledTimes(1);
    expect(stateOf(jobId(5))).toMatchObject({ state: "queued", queue_position: 1 });
    expect(stateOf(jobId(6))).toMatchObject({ state: "queued", queue_position: 2 });
    expect(stateOf(jobId(4)).state).toBe("cancelled");
    expect(running()).toHaveLength(3); // the running three are untouched
    expect(cancelRun({ job: jobId(6) })).toMatchObject({ state: "cancelled", job: jobId(6) }); // by job too
    expect(stateOf(jobId(5))).toMatchObject({ state: "queued", queue_position: 1 });
  });

  it("a find, check-email or doctor request is a 409 while jobs are queued", async () => {
    await fillSlots();
    await startRun(r.cfg, "tailor", jobId(4));
    expect(await startRun(r.cfg, "doctor", null)).toMatchObject({ ok: false, code: 409 });
    expect(await startRun(r.cfg, "check-email", jobId(4))).toMatchObject({ ok: false, code: 409 });
    expect(await startRun(r.cfg, "find-jobs", undefined, "manager", { mode: "boards" })).toMatchObject({ ok: false, code: 409 });
  });

  it("the runner runs jf index once, when the last of the tailor runs ends, never two at a time (timing and the write gate: runner-hardening.test.ts)", async () => {
    let calls = 0;
    let inFlight = 0;
    let most = 0;
    setJfRunner(async (args) => {
      if (args[0] === "index") {
        calls += 1;
        inFlight += 1;
        most = Math.max(most, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 80));
        inFlight -= 1;
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 0, stdout: localDataJobs(jobs.map((id) => ({ id }))), stderr: "" };
    });
    r.configure({ stdout: resultJson(), sleepMs: 60 });
    for (const job of ids(3)) expect(await startRun(r.cfg, "tailor", job)).toMatchObject({ ok: true });
    await settled();
    await waitFor(() => calls >= 1 && inFlight === 0, 6000);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(calls).toBe(1); // not one per run: the index is written once nothing is running
    expect(most).toBe(1);
  });

  it("shutdown empties the queue and calls each onDropped", async () => {
    await fillSlots();
    const dropped = [vi.fn(), vi.fn()];
    await startRun(r.cfg, "tailor", jobId(4), "manager", {}, { onDropped: dropped[0] });
    await startRun(r.cfg, "tailor", jobId(5), "manager", {}, { onDropped: dropped[1] });
    shutdownRunner();
    expect(dropped[0]).toHaveBeenCalledTimes(1);
    expect(dropped[1]).toHaveBeenCalledTimes(1);
    expect(listRuns().filter((s) => s.state === "queued")).toHaveLength(0);
  });
});

describe("a chain comes before the queue", () => {
  const SEARCH = "2026-10-26-find-0a1b2c3d";
  const SCORING = "2026-10-26-find-0a1b2c3e";
  const RESULT = 'Done.\nFIND_JOBS_RESULT: {"candidates": 0, "skipped": 0, "gmail_unavailable": false, "notes": []}';

  it("a queued tailor run waits until a search's scoring run has ended, and the search ends scored", async () => {
    const newRuns: string[][] = [];
    writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-find-jobs-headless.md"), "# stub\n");
    mkdirSync(path.join(r.cfg.root, "profile"), { recursive: true });
    writeFileSync(path.join(r.cfg.root, "profile", "search-criteria.public.md"), "## Titles\nDirector\n");
    setJfRunner(async (args) => {
      if (args[0] === "candidates" && args[1] === "new-run") {
        newRuns.push([...args]);
        const id = newRuns.length === 1 ? SEARCH : SCORING;
        const folder = path.join(r.cfg.root, "tracker", "candidates", id);
        mkdirSync(folder, { recursive: true });
        writeFileSync(path.join(folder, "candidates.json"), JSON.stringify({ run: id, mode: "boards", via: "manager", started: null, received: 1, items: id === SEARCH ? [{ id: "c1", status: "new", subscores: null }] : [] }));
        return { code: 0, stdout: `${id}\n`, stderr: "" };
      }
      if (args[0] === "candidates") return { code: 0, stdout: "", stderr: "" };
      return { code: 0, stdout: localData(), stderr: "" };
    });
    r.configure({ stdout: resultJson({ result: RESULT }), sleepMs: 400 });
    setRunnerTestHooks({ autoScore: true });
    expect(await startRun(r.cfg, "find-jobs", undefined, "manager", { mode: "boards" })).toMatchObject({ ok: true });
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: true, status: { state: "queued" } });
    await vi.waitFor(() => expect(newRuns).toHaveLength(2), { timeout: 6000 }); // the search ended and started its scoring run
    expect(getRunStatus(JOB).state).toBe("queued"); // the chain goes first
    await vi.waitFor(() => expect(listRuns().find((s) => s.job === SCORING)?.state).toBe("done"), { timeout: 6000 });
    await vi.waitFor(() => expect(getRunStatus(JOB).state).toMatch(/running|done|failed/), { timeout: 6000 });
    const states = listRuns().filter((s) => s.kind === "find-jobs").map((s) => `${s.find_mode}:${s.state}`);
    expect(states.sort()).toEqual(["boards:done", "score:done"]); // the search ended scored
    await settled();
  }, 20_000);
});
