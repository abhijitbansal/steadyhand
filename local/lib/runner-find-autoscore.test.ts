/** Every search ends scored: when a search leaves unscored results, the runner starts the scoring run itself. */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDataCache } from "./data";
import { setJfRunner } from "./jf";
import { getRunStatus, resetRunnerForTests, setRunnerTestHooks, startRun } from "./runner";
import { localData, resultJson, rig, type Rig } from "./runner-test-support";
import { UI_TOKEN } from "./test-support";

const SEARCH = "2026-10-26-find-0a1b2c3d";
const SCORING = "2026-10-26-find-0a1b2c3e";
const RESULT = 'Done.\nFIND_JOBS_RESULT: {"candidates": 0, "skipped": 0, "gmail_unavailable": false, "notes": []}';
let r: Rig;
let newRuns: string[][];
let items: Record<string, unknown>[];

const scoringStarted = () => newRuns.some((args) => args.includes("score") && args.includes(SEARCH));

beforeEach(() => {
  resetRunnerForTests();
  resetDataCache();
  r = rig();
  newRuns = [];
  items = [{ id: "c1", status: "new", subscores: null }];
  writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-find-jobs-headless.md"), "# stub\n");
  mkdirSync(path.join(r.cfg.root, "profile"), { recursive: true });
  writeFileSync(path.join(r.cfg.root, "profile", "search-criteria.public.md"), "## Titles\nDirector\n");
  setJfRunner(async (args) => {
    if (args[0] === "candidates" && args[1] === "new-run") {
      newRuns.push([...args]);
      const id = newRuns.length === 1 ? SEARCH : SCORING;
      const folder = path.join(r.cfg.root, "tracker", "candidates", id);
      mkdirSync(folder, { recursive: true });
      writeFileSync(path.join(folder, "candidates.json"), JSON.stringify({ run: id, mode: "boards", via: "manager", started: null, received: 1, items: id === SEARCH ? items : [] }));
      return { code: 0, stdout: `${id}\n`, stderr: "" };
    }
    if (args[0] === "candidates") return { code: 0, stdout: "", stderr: "" };
    return { code: 0, stdout: localData(), stderr: "" };
  });
  r.configure({ stdout: resultJson({ result: RESULT }) });
  setRunnerTestHooks({ branch: async () => "jobs/2026-10-25-local", autoScore: true });
  Object.assign(process.env, { JF_ROOT: r.cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: "4827", JF_LOCAL_UI_TOKEN: UI_TOKEN });
});

afterEach(() => {
  resetRunnerForTests();
  setJfRunner(null);
  resetDataCache();
  delete process.env.JF_CLAUDE_BIN;
});

describe("the scoring run after a search", () => {
  it("starts by itself when the search left unscored results, and is the manager's run", async () => {
    expect(await startRun(r.cfg, "find-jobs", undefined, "extension", { mode: "boards" })).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(scoringStarted()).toBe(true), { timeout: 4000 });
    await vi.waitFor(() => expect(getRunStatus()).toMatchObject({ state: "done", job: SCORING, via: "manager" }), { timeout: 4000 });
    expect(newRuns).toHaveLength(2); // the scoring run does not start another one
  });

  it("does not start when every result already has scores", async () => {
    items = [{ id: "c1", status: "new", subscores: { function: 1 } }];
    await startRun(r.cfg, "find-jobs", undefined, "manager", { mode: "boards" });
    await vi.waitFor(() => expect(getRunStatus()).toMatchObject({ state: "done", job: SEARCH }), { timeout: 4000 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(scoringStarted()).toBe(false);
  });

  it("ignores results already decided", async () => {
    items = [{ id: "c1", status: "accepted", subscores: null }];
    await startRun(r.cfg, "find-jobs", undefined, "manager", { mode: "boards" });
    await vi.waitFor(() => expect(getRunStatus()).toMatchObject({ state: "done", job: SEARCH }), { timeout: 4000 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(scoringStarted()).toBe(false);
  });

  it("does not bill for rows the title filter dropped", async () => {
    items = [{ id: "c1", status: "new", subscores: null, filtered: "title filter" }];
    await startRun(r.cfg, "find-jobs", undefined, "manager", { mode: "boards" });
    await vi.waitFor(() => expect(getRunStatus()).toMatchObject({ state: "done", job: SEARCH }), { timeout: 4000 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(scoringStarted()).toBe(false);
  });

  it("keeps what the search found on the scoring run's status", async () => {
    await startRun(r.cfg, "find-jobs", undefined, "manager", { mode: "boards" });
    await vi.waitFor(() => expect(getRunStatus()).toMatchObject({ state: "done", job: SCORING }), { timeout: 4000 });
    expect(getRunStatus().search?.find?.candidates).toBe(1);
    expect(getRunStatus().find_mode).toBe("score");
  });

  it("takes a panel slot for a panel search, and skips scoring when none is left", async () => {
    const before = process.env.JF_EXT_RUNS_PER_DAY;
    process.env.JF_EXT_RUNS_PER_DAY = "0";
    try {
      await startRun(r.cfg, "find-jobs", undefined, "extension", { mode: "boards" });
      await vi.waitFor(() => expect(getRunStatus()).toMatchObject({ state: "done", job: SEARCH }), { timeout: 4000 });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(scoringStarted()).toBe(false);
    } finally {
      if (before === undefined) delete process.env.JF_EXT_RUNS_PER_DAY;
      else process.env.JF_EXT_RUNS_PER_DAY = before;
    }
  });

  it("does not start after a search that failed", async () => {
    r.configure({ exitCode: 1, stdout: "" });
    await startRun(r.cfg, "find-jobs", undefined, "manager", { mode: "boards" });
    await vi.waitFor(() => expect(getRunStatus()).toMatchObject({ state: "failed", job: SEARCH }), { timeout: 4000 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(scoringStarted()).toBe(false);
  });
});
