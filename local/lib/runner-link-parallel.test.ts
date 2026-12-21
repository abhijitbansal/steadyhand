/** Link runs (one job's application link) beside tailor runs and each other. A fake `claude` and a fake `jf`, never the real ones. */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetDataCache } from "./data";
import { setJfRunner } from "./jf";
import { beginWrite, cancelRun, listRuns, resetRunnerForTests, setRunnerTestHooks, startRun } from "./runner";
import { RUN_PARALLEL, TAILOR_PARALLEL } from "./runner-config";
import { localDataJobs, resultJson, rig, settled, streamOf, waitFor, type Rig } from "./runner-test-support";
import { UI_TOKEN } from "./test-support";

let r: Rig;
let minted: number;
let scored: Set<string>;
let moves: string[];
const jobId = (n: number): string => `2026-10-10-co${n}-vp`;
const JOBS = Array.from({ length: 8 }, (_, i) => jobId(i + 1));
const link = (n: number) => startRun(r.cfg, "find-jobs", undefined, "manager", { mode: "link", job: jobId(n) });
const tailor = (n: number) => startRun(r.cfg, "tailor", jobId(n));
const running = () => listRuns().filter((run) => run.state === "running");
const cancel = (run: { ok: boolean; status?: { run_id: string | null } }) => cancelRun({ run_id: run.status?.run_id as string });
const spawned = () => running().every((run) => existsSync(path.join(r.dir, "jobs", `${run.job}.pid`)));

beforeEach(() => {
  resetRunnerForTests();
  resetDataCache();
  r = rig();
  minted = 0;
  scored = new Set();
  moves = [];
  setJfRunner(async (args) => {
    if (args[0] === "candidates" && args[1] === "new-run") {
      const run = `2026-10-26-find-0000000${++minted}`;
      mkdirSync(path.join(r.cfg.root, "tracker", "candidates", run), { recursive: true });
      return { code: 0, stdout: `${run}\n`, stderr: "" };
    }
    if (args[0] === "set-status") {
      moves.push(args[1]);
      scored.delete(args[1]);
    }
    return { code: 0, stdout: args[0] === "local-data" ? localDataJobs(JOBS.map((id) => ({ id, status: scored.has(id) ? "scored" : "pursue" }))) : "", stderr: "" };
  });
  for (const name of ["jf-find-jobs-headless", "jf-doctor", "jf-check-email-job"]) writeFileSync(path.join(r.cfg.repo, ".claude", "commands", `${name}.md`), "# stub\n");
  setRunnerTestHooks({ branch: async () => "jobs/2026-10-25-local" });
  Object.assign(process.env, { JF_ROOT: r.cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: "4827", JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: r.cfg.pairTokenFile, JF_LOCAL_REPO: r.cfg.repo });
  r.configure({ stdoutEarly: streamOf([{ type: "system", subtype: "init", session_id: "s1" }]), stdout: resultJson(), sleepMs: 30_000 });
});

afterEach(async () => {
  for (let round = 0; round < 6 && listRuns().some((run) => run.state === "running" || run.state === "queued"); round += 1) {
    for (const run of listRuns()) if (run.state === "running" || run.state === "queued") cancelRun({ run_id: run.run_id as string });
    await settled();
  }
  resetRunnerForTests();
  setJfRunner(null);
  resetDataCache();
  delete process.env.JF_CLAUDE_BIN;
});

describe("link runs share the runner", () => {
  it("two link runs and two drafts go at once, each its own run, and a tracker write waits for all of them", async () => {
    for (const started of [await link(1), await tailor(2), await link(3), await tailor(4)]) expect(started, JSON.stringify(started)).toMatchObject({ ok: true, status: { state: "running" } });
    expect(running()).toHaveLength(RUN_PARALLEL);
    expect(new Set(running().map((run) => run.run_id)).size).toBe(RUN_PARALLEL);
    await waitFor(spawned);
    expect(beginWrite()).toMatchObject({ ok: false });
    expect(await link(1)).toMatchObject({ ok: false, error: `Claude is working on the application link of ${jobId(1)}; wait or cancel.` });
  });

  it("a fifth run does not start: a link press is told so, and a Generate waits for a place", async () => {
    const first = await link(1);
    for (const n of [2, 3, 4]) expect(await link(n)).toMatchObject({ ok: true });
    expect(await link(5)).toEqual({ ok: false, code: 409, error: "Claude is already working on 4 jobs; wait or cancel one." });
    expect(await tailor(6)).toMatchObject({ ok: true, status: { state: "queued" } });
    cancel(first as never);
    await waitFor(() => running().some((run) => run.job === jobId(6)));
    expect(running()).toHaveLength(RUN_PARALLEL);
  });

  it("three drafts leave one place, and it is a link run's: a fourth draft still waits", async () => {
    for (const n of [1, 2, 3]) expect(await tailor(n)).toMatchObject({ ok: true });
    expect(running()).toHaveLength(TAILOR_PARALLEL);
    expect(await tailor(4)).toMatchObject({ ok: true, status: { state: "queued" } });
    expect(await link(5)).toMatchObject({ ok: true, status: { state: "running" } });
  });

  it("one job never has two runs: a second link press, and a link press beside its own draft, waiting or running, are 409s", async () => {
    const both = await Promise.all([link(1), link(1)]);
    expect(both.map((result) => result.ok).sort()).toEqual([false, true]);
    expect(await tailor(2)).toMatchObject({ ok: true });
    expect(await link(2)).toMatchObject({ ok: false, code: 409 });
    for (const n of [3, 4]) await tailor(n);
    expect(await tailor(5)).toMatchObject({ ok: true, status: { state: "queued" } });
    cancel(both.find((result) => result.ok) as never);
    await waitFor(() => running().length === 3);
    expect(await link(5)).toMatchObject({ ok: false, code: 409, error: `${jobId(5)} is already waiting in the queue.` });
  });

  it("a Generate for the job a link run is about waits for it, and does not hold up the one behind it", async () => {
    const looking = await link(1);
    expect(await tailor(1)).toMatchObject({ ok: true, status: { state: "queued" } });
    expect(await tailor(2)).toMatchObject({ ok: true });
    await waitFor(() => running().some((run) => run.job === jobId(2)));
    expect(listRuns().find((run) => run.job === jobId(1))).toMatchObject({ state: "queued", queue_position: 1 });
    cancel(looking as never);
    await waitFor(() => running().some((run) => run.job === jobId(1)));
  });

  it("a scored job a link run is about is not moved until that run ends: both write its job.md", async () => {
    scored.add(jobId(1));
    const looking = await link(1);
    expect(await tailor(1)).toMatchObject({ ok: true, status: { state: "queued" } });
    expect(moves).toEqual([]);
    cancel(looking as never);
    await waitFor(() => moves.length === 1);
    expect(moves).toEqual([jobId(1)]);
  });

  it.each([["doctor", null, {}], ["check-email", jobId(2), {}], ["find-jobs", undefined, { mode: "boards" }]] as const)("a %s run still needs the runner to itself, both ways", async (kind, job, options) => {
    const looking = await link(1);
    expect(await startRun(r.cfg, kind, job, "manager", options)).toMatchObject({ ok: false, code: 409 });
    cancel(looking as never);
    await settled();
    if (kind === "check-email") return; // it needs a mail setup this rig does not have; the other two show the other way round
    expect(await startRun(r.cfg, kind, job, "manager", options)).toMatchObject({ ok: true });
    expect(await link(1)).toMatchObject({ ok: false, code: 409 });
  });
});
