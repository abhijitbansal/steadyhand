/** The end of a find run must never leave the runner busy: if closing it throws, it is tried again, and if that throws too the runner is released. */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDataCache } from "./data";
import { setJfRunner } from "./jf";
import { beginWrite, busyMessage, getRunStatus, resetRunnerForTests, setRunnerTestHooks, startRun } from "./runner";
import * as find from "./runner-find";
import { localData, resultJson, rig, settled, type Rig } from "./runner-test-support";
import { UI_TOKEN } from "./test-support";

vi.mock("./runner-find", async (original) => {
  const actual = await original<typeof import("./runner-find")>();
  return { ...actual, summariseFind: vi.fn(actual.summariseFind), cleanFindScratch: vi.fn(actual.cleanFindScratch) };
});

const RUN = "2026-10-26-find-0a1b2c3d";
const actual = await vi.importActual<typeof import("./runner-find")>("./runner-find");
let r: Rig;

beforeEach(() => {
  resetRunnerForTests();
  resetDataCache();
  r = rig();
  writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-find-jobs-headless.md"), "# stub\n");
  setJfRunner(async (args) => {
    if (args[0] === "candidates" && args[1] === "new-run") {
      mkdirSync(path.join(r.cfg.root, "tracker", "candidates", RUN), { recursive: true });
      return { code: 0, stdout: `${RUN}\n`, stderr: "" };
    }
    if (args[0] === "candidates") return { code: 0, stdout: "", stderr: "" };
    return { code: 0, stdout: localData(), stderr: "" };
  });
  r.configure({ stdout: resultJson({ result: 'Done.\nFIND_JOBS_RESULT: {"candidates": 0, "skipped": 0, "gmail_unavailable": false, "notes": []}' }) });
  setRunnerTestHooks({ branch: async () => "jobs/2026-10-25-local" });
  vi.mocked(find.summariseFind).mockImplementation(actual.summariseFind);
  vi.mocked(find.cleanFindScratch).mockImplementation(actual.cleanFindScratch);
  Object.assign(process.env, { JF_ROOT: r.cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: "4827", JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: r.cfg.pairTokenFile, JF_LOCAL_REPO: r.cfg.repo });
});

afterEach(() => {
  resetRunnerForTests();
  setJfRunner(null);
  resetDataCache();
  delete process.env.JF_CLAUDE_BIN;
});

describe("a find run whose ending throws", () => {
  it("is tried once more, and then ends normally", async () => {
    vi.mocked(find.summariseFind).mockImplementationOnce(() => {
      throw new Error("the summary failed once");
    });
    expect(await startRun(r.cfg, "find-jobs", undefined, "manager", { mode: "boards" })).toMatchObject({ ok: true });
    await settled();
    await new Promise((resolve) => setTimeout(resolve, 100)); // the retry runs after the first attempt rejects
    expect(vi.mocked(find.summariseFind)).toHaveBeenCalledTimes(2);
    expect(getRunStatus()).toMatchObject({ state: "done", kind: "find-jobs", job: RUN, outcome: "ok" });
    expect(busyMessage()).toBeNull();
  });

  it("releases the runner when it keeps throwing: the status says failed, a write can start, and nothing is left unhandled", async () => {
    vi.mocked(find.summariseFind).mockImplementation(() => {
      throw new Error("the summary always fails");
    });
    expect(await startRun(r.cfg, "find-jobs", undefined, "manager", { mode: "boards" })).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(busyMessage()).toBeNull(), { timeout: 4000 });
    expect(getRunStatus()).toMatchObject({ state: "failed", kind: "find-jobs", job: RUN, error: "claude-error", find: null });
    const gate = beginWrite();
    expect(gate.ok).toBe(true);
    if (gate.ok) gate.end();
    // and a new run can start
    vi.mocked(find.summariseFind).mockImplementation(actual.summariseFind);
    expect(await startRun(r.cfg, "find-jobs", undefined, "manager", { mode: "boards" })).toMatchObject({ ok: true });
    await settled();
    expect(getRunStatus().state).toBe("done");
  });

  it("still removes the run's scratch files when the ending throws twice (the fallback runs the cleanup inside a try)", async () => {
    const files = [`posting-1.json`, `mail-1.txt`].map((name) => path.join(r.cfg.root, "tracker", "candidates", RUN, name));
    setJfRunner(async (args) => {
      if (args[0] === "candidates" && args[1] === "new-run") {
        mkdirSync(path.join(r.cfg.root, "tracker", "candidates", RUN), { recursive: true });
        for (const file of files) writeFileSync(file, "mail text that must not stay for a git add\n");
        return { code: 0, stdout: `${RUN}\n`, stderr: "" };
      }
      if (args[0] === "candidates") return { code: 0, stdout: "", stderr: "" };
      return { code: 0, stdout: localData(), stderr: "" };
    });
    // the cleanup itself throws in both attempts of the ending, and works in the fallback
    vi.mocked(find.cleanFindScratch).mockImplementationOnce(() => { throw new Error("cleanup failed once"); });
    vi.mocked(find.cleanFindScratch).mockImplementationOnce(() => { throw new Error("cleanup failed twice"); });
    expect(await startRun(r.cfg, "find-jobs", undefined, "manager", { mode: "boards" })).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(busyMessage()).toBeNull(), { timeout: 4000 });
    expect(getRunStatus()).toMatchObject({ state: "failed", kind: "find-jobs", job: RUN, error: "claude-error" });
    for (const file of files) expect(existsSync(file), file).toBe(false);
  });

  it("and a cleanup that also throws in the fallback does not keep the runner busy or leave an unhandled rejection", async () => {
    vi.mocked(find.cleanFindScratch).mockImplementation(() => { throw new Error("cleanup always fails"); });
    expect(await startRun(r.cfg, "find-jobs", undefined, "manager", { mode: "boards" })).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(busyMessage()).toBeNull(), { timeout: 4000 });
    expect(getRunStatus()).toMatchObject({ state: "failed", kind: "find-jobs", error: "claude-error" });
  });
});
