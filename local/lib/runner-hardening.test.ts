/**
 * Fixes from the security review of the runner (queue, index, logs, shutdown, finished runs). A fake `claude`, never the real CLI.
 * Some of these reach into the runner's shared state on purpose: the cases they pin (a gap between a search and its scoring run, a
 * throwing cleanup) cannot be reached any other way from outside.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDataCache } from "./data";
import { setJfRunner } from "./jf";
import {
  MAX_FINISHED_RUNS, availability, beginWrite, cancelRun, dismissRun, getRunStatus, listRuns, resetRunnerForTests, runCleanups, runLogDir, setRunnerTestHooks, shutdownRunner, startRun, type RunStatus,
} from "./runner";
import { JOB, gone, localData, localDataJobs, resultJson, rig, settled, streamOf, waitFor, type Rig } from "./runner-test-support";
import { sharedState } from "./shared-state";
import { UI_TOKEN } from "./test-support";

let r: Rig;
const JOB_B = "2026-10-22-globex-cto";
const JOB_C = "2026-10-23-initech-vp";
const JOB_D = "2026-10-24-hooli-vp";
const jobId = (n: number): string => `2026-10-10-co${n}-vp`;
const init = { type: "system", subtype: "init", session_id: "s1" };
const pidOf = (job: string): number => Number(readFileSync(path.join(r.dir, "jobs", `${job}.pid`), "utf8"));
const pidFile = () => path.join(runLogDir(r.cfg), "active.pid");
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const data = (ids: readonly string[], applied: readonly string[] = []) => localDataJobs(ids.map((id) => ({ id, status: applied.includes(id) ? "applied" : "pursue" })));
const useData = (ids: readonly string[], applied: readonly string[] = []) => {
  setJfRunner(async () => ({ code: 0, stdout: data(ids, applied), stderr: "" }));
  resetDataCache();
};

interface InternalState { runs: Map<string, { cleanup: () => void }>; statuses: Map<string, RunStatus>; pendingChains: Set<string> }
const internals = (): InternalState => sharedState<InternalState>("runner", () => { throw new Error("the runner state does not exist yet"); });

beforeEach(() => {
  resetRunnerForTests();
  resetDataCache();
  r = rig();
  useData([JOB, JOB_B, JOB_C, JOB_D]);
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

async function startAll(jobs: readonly string[]): Promise<void> {
  for (const job of jobs) expect(await startRun(r.cfg, "tailor", job), job).toMatchObject({ ok: true });
  await waitFor(() => jobs.every((job) => existsSync(path.join(r.dir, "jobs", `${job}.pid`))));
}

/** A doctor run holds the runner for a moment, so a tailor request has to wait in the queue. */
async function busyWithDoctor(ms = 500): Promise<void> {
  r.configure({ stdoutEarly: streamOf([init]), stdout: resultJson(), sleepMs: ms });
  expect((await startRun(r.cfg, "doctor", null)).ok).toBe(true);
  await waitFor(() => r.started()); // the child reads its configuration as it boots: only then may the next runs be given another one
  r.configure({ stdoutEarly: streamOf([init]), stdout: resultJson(), sleepMs: 30_000 });
}

describe("the runner's own jf index (review 4)", () => {
  it("runs once when the last run ends, never while another run is active, and holds writers and new starts back while it runs", async () => {
    let indexCalls = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    setJfRunner(async (args) => {
      if (args[0] === "index") {
        indexCalls += 1;
        await gate;
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 0, stdout: data([JOB, JOB_B, JOB_C]), stderr: "" };
    });
    await startAll([JOB, JOB_B]);
    cancelRun({ job: JOB });
    await waitFor(() => getRunStatus(JOB).state === "cancelled");
    await sleep(150);
    expect(indexCalls).toBe(0); // another run is still active: writers are held back anyway, so the index waits
    cancelRun({ job: JOB_B });
    await waitFor(() => indexCalls === 1);
    expect(indexCalls).toBe(1);
    const writer = beginWrite(); // Commit and every other writer sees the index being written
    expect(writer.ok).toBe(false);
    if (writer.ok) writer.end();
    expect(await startRun(r.cfg, "tailor", JOB_C)).toMatchObject({ ok: true, status: { state: "queued" } }); // not started under it, and not a 409 either
    release();
    await waitFor(() => getRunStatus(JOB_C).state === "running");
    expect(getRunStatus(JOB_C).state).toBe("running");
    expect(indexCalls).toBe(1);
  });

  it("a writer is let in again once the index is done", async () => {
    let indexCalls = 0;
    setJfRunner(async (args) => {
      if (args[0] === "index") indexCalls += 1;
      return { code: 0, stdout: data([JOB]), stderr: "" };
    });
    await startAll([JOB]);
    cancelRun({ job: JOB });
    await waitFor(() => indexCalls === 1);
    await waitFor(() => { const gate = beginWrite(); if (gate.ok) gate.end(); return gate.ok; });
    const gate = beginWrite();
    expect(gate.ok).toBe(true);
    if (gate.ok) gate.end();
  });
});

describe("the queue drain (review 5)", () => {
  it("a throw while an entry is failed does not wedge the queue", async () => {
    await busyWithDoctor();
    const broken = vi.fn(() => { throw new Error("a caller's cleanup threw"); });
    expect(await startRun(r.cfg, "tailor", JOB, "manager", {}, { onDropped: broken })).toMatchObject({ ok: true, status: { state: "queued" } });
    expect(await startRun(r.cfg, "tailor", JOB_B)).toMatchObject({ ok: true, status: { state: "queued" } });
    useData([JOB, JOB_B, JOB_C], [JOB]); // the first entry's job leaves pursue while it waits: it fails at its turn
    await waitFor(() => getRunStatus(JOB_B).state === "running", 6000);
    expect(getRunStatus(JOB)).toMatchObject({ state: "failed", error: "could-not-start" });
    expect(getRunStatus(JOB_B).state).toBe("running");
    expect(broken).toHaveBeenCalled();
  }, 15_000);

  it("a tailored job queues from the manager (a redraft) and is refused for the extension's door, which takes only pursue, or scored (moved to pursue first)", async () => {
    await busyWithDoctor();
    setJfRunner(async () => ({ code: 0, stdout: localDataJobs([{ id: JOB, status: "tailored" }]), stderr: "" }));
    resetDataCache();
    expect(await startRun(r.cfg, "tailor", JOB, "extension")).toMatchObject({ ok: false, code: 422 });
    expect(await startRun(r.cfg, "tailor", JOB, "manager")).toMatchObject({ ok: true, status: { state: "queued" } });
  });

  it("a queued tailored job whose applied_on gets set while it waits fails at its turn", async () => {
    await busyWithDoctor();
    setJfRunner(async () => ({ code: 0, stdout: localData("tailored"), stderr: "" }));
    resetDataCache();
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: true, status: { state: "queued" } });
    setJfRunner(async () => ({ code: 0, stdout: localData("tailored", { applied_on: "2026-11-02" }), stderr: "" }));
    resetDataCache();
    await waitFor(() => getRunStatus(JOB).state === "failed", 6000);
    expect(getRunStatus(JOB)).toMatchObject({ state: "failed", error: "could-not-start" });
  }, 15_000);
});

describe("log trimming (review 8)", () => {
  it("never removes the log of a run that is still active", async () => {
    await startAll([JOB, JOB_B]);
    const dir = runLogDir(r.cfg);
    const active = readdirSync(dir).filter((name) => name.endsWith(".log"));
    expect(active).toHaveLength(2);
    // twelve newer logs of finished runs: by modification time the two active logs are now the oldest
    const future = new Date(Date.now() + 60_000);
    for (let n = 0; n < 12; n += 1) {
      const file = path.join(dir, `tailor-${jobId(n)}-2026-10-10T00-00-00-000Z.log`);
      writeFileSync(file, "# via: manager\n");
      utimesSync(file, future, future);
    }
    expect(await startRun(r.cfg, "tailor", JOB_C)).toMatchObject({ ok: true });
    const left = readdirSync(dir).filter((name) => name.endsWith(".log"));
    for (const name of active) expect(left, name).toContain(name);
  });
});

describe("a placeholder between a search and its scoring run (review 9)", () => {
  const PLACEHOLDER = "a".repeat(16);
  const placeholder = (): RunStatus => ({ ...getRunStatus(), state: "running", kind: "find-jobs", job: "2026-10-26-find-0a1b2c3d", find_mode: "score", run_id: PLACEHOLDER, entry_id: PLACEHOLDER, via: "manager", started_at: new Date().toISOString() });

  it("holds a direct start back as the queue is held back: a tailor request waits, any other kind is a 409", async () => {
    internals().statuses.set(PLACEHOLDER, placeholder());
    internals().pendingChains.add(PLACEHOLDER); // what scoreAfterSearch does while it waits for the panel's slot
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: true, status: { state: "queued" } });
    expect(await startRun(r.cfg, "doctor", null)).toMatchObject({ ok: false, code: 409 });
    expect(existsSync(path.join(r.dir, "jobs", `${JOB}.pid`))).toBe(false);
  });
});

describe("a queued request is checked like a start (review 10)", () => {
  it("is refused with the start's own reason, takes no place in the queue and is not handed to the caller's cleanup", async () => {
    await busyWithDoctor();
    unlinkSync(path.join(r.cfg.repo, ".claude", "commands", "jf-tailor-headless.md")); // the start would be refused: no instructions for the run
    const onDropped = vi.fn();
    const result = await startRun(r.cfg, "tailor", JOB, "manager", {}, { onDropped });
    expect(result).toMatchObject({ ok: false, code: 422 });
    expect(result.ok ? "" : result.error).toContain("jf-tailor-headless.md");
    expect(listRuns().filter((s) => s.state === "queued")).toHaveLength(0);
    expect(onDropped).not.toHaveBeenCalled();
  });
});

describe("check-email's file hooks are required at start (review 1)", () => {
  it("availability refuses a check-email run whose runner settings lack the Write or Edit hook, and leaves the other kinds alone", async () => {
    const file = path.join(r.cfg.repo, ".claude", "runner-settings.json");
    const real = JSON.parse(readFileSync(file, "utf8")) as { hooks: { PreToolUse: Array<{ matcher: string }> } };
    writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-check-email-job.md"), "# stub\n");
    expect((await availability("check-email", r.cfg, JOB)).reason ?? "").not.toContain("hook");
    for (const tool of ["Write", "Edit"]) {
      writeFileSync(file, JSON.stringify({ ...real, hooks: { PreToolUse: real.hooks.PreToolUse.filter((e) => e.matcher !== tool) } }));
      const refused = await availability("check-email", r.cfg, JOB);
      expect(refused.available, tool).toBe(false);
      expect(refused.reason, tool).toContain(`the runner settings file does not wire the ${tool} hook`);
      expect((await availability("tailor", r.cfg, JOB)).available, `tailor without ${tool}`).toBe(true); // tailor's files are left to its permission rules
    }
  });
});

describe("shutdown (review 12)", () => {
  it("kills every child, empties the queue and removes the pid file even when one run's cleanup throws", async () => {
    await startAll([JOB, JOB_B, JOB_C]);
    const pids = [JOB, JOB_B, JOB_C].map(pidOf);
    const dropped = vi.fn();
    expect(await startRun(r.cfg, "tailor", JOB_D, "manager", {}, { onDropped: dropped })).toMatchObject({ ok: true, status: { state: "queued" } });
    const [first] = [...internals().runs.values()];
    first.cleanup = () => { throw new Error("cleanup failed"); };
    expect(() => shutdownRunner()).not.toThrow();
    for (const pid of pids) expect(await gone(pid), String(pid)).toBe(true);
    expect(dropped).toHaveBeenCalledTimes(1);
    expect(existsSync(pidFile())).toBe(false);
  });

  it("runCleanups runs every step even when one throws, and says whether all went well", () => {
    const done: string[] = [];
    expect(runCleanups([() => done.push("a"), () => { throw new Error("boom"); }, () => done.push("c")])).toBe(false);
    expect(done).toEqual(["a", "c"]);
    expect(runCleanups([() => done.push("d")])).toBe(true);
    expect(runCleanups([])).toBe(true);
  });
});

describe("finished runs stay until they are dismissed (review 14)", () => {
  it("keeps a batch of twenty queued-then-cancelled entries, which the old cap of eight would have cut", async () => {
    expect(MAX_FINISHED_RUNS).toBeGreaterThanOrEqual(23); // the batch picker's 20 plus the 3 that run at once
    const ids = Array.from({ length: 20 }, (_, n) => jobId(n + 1));
    useData(ids);
    await busyWithDoctor(4000);
    for (const id of ids) expect(await startRun(r.cfg, "tailor", id), id).toMatchObject({ ok: true, status: { state: "queued" } });
    for (const id of ids) expect(cancelRun({ job: id }).state).toBe("cancelled");
    const finished = listRuns().filter((s) => s.state === "cancelled");
    expect(finished.map((s) => s.job).sort()).toEqual([...ids].sort());
  }, 20_000);

  it("is bounded: past the cap the oldest finished runs go first", async () => {
    const ids = Array.from({ length: 20 }, (_, n) => jobId(n + 1));
    useData(ids);
    await busyWithDoctor(8000);
    const firstId: string[] = [];
    for (let round = 0; round < 2; round += 1) {
      for (const id of ids) {
        const queued = await startRun(r.cfg, "tailor", id);
        if (firstId.length === 0 && queued.ok) firstId.push(queued.status.run_id as string);
        expect(queued, id).toMatchObject({ ok: true, status: { state: "queued" } });
      }
      for (const id of ids) cancelRun({ job: id });
    }
    const cancelled = listRuns().filter((s) => s.state === "cancelled");
    expect(cancelled).toHaveLength(MAX_FINISHED_RUNS);
    expect(cancelled.map((s) => s.run_id)).not.toContain(firstId[0]); // the very first one was dropped
  }, 30_000);

  it("dismissRun removes a finished run, and nothing that is active, queued or unknown", async () => {
    await busyWithDoctor(2000);
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: true, status: { state: "queued" } });
    const queuedId = getRunStatus(JOB).run_id as string;
    const doctorId = listRuns().find((s) => s.kind === "doctor")?.run_id as string;
    expect(dismissRun(queuedId)).toBe(false); // still waiting
    expect(dismissRun(doctorId)).toBe(false); // still running
    expect(dismissRun("0".repeat(16))).toBe(false);
    cancelRun({ job: JOB });
    expect(listRuns().find((s) => s.run_id === queuedId)?.state).toBe("cancelled");
    expect(dismissRun(queuedId)).toBe(true);
    expect(listRuns().find((s) => s.run_id === queuedId)).toBeUndefined();
    expect(dismissRun(queuedId)).toBe(false); // once
    await settled(6000);
  }, 20_000);
});
