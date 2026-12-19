/**
 * A form-plan run whose child emits 'error' after `spawn` returned (the run then ends failed with `could-not-start`, though the request was already accepted)
 * gives back what its caller reserved: the panel's daily slot. `spawn` is wrapped here to emit that event; every other child_process call is the real one. A fake `claude`.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>();
  return {
    ...real,
    spawn: ((...args: Parameters<typeof real.spawn>) => {
      const child = real.spawn(...args);
      setImmediate(() => child.emit("error", new Error("spawn failed"))); // after the runner has attached its listeners, with the pid already known
      return child;
    }) as typeof real.spawn,
  };
});

import { resetDataCache } from "./data";
import { setJfRunner } from "./jf";
import { formPlanRun, resetRunnerForTests, setRunnerTestHooks, startRun } from "./runner";
import { JOB, formPlanJf, rig, streamOf, waitFor, type Rig } from "./runner-test-support";
import { UI_TOKEN } from "./test-support";

let r: Rig;
const init = { type: "system", subtype: "init", session_id: "s1" };
const INVENTORY = JSON.stringify({ url: "https://boards.example/apply/1", fields: [{ id: "jf-1", label: "Email", widget: "text" }], slots: [] });

beforeEach(() => {
  resetRunnerForTests();
  resetDataCache();
  r = rig();
  writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-form-plan-headless.md"), "# stub\n");
  setJfRunner(formPlanJf({ jobs: [JOB] }).runner);
  setRunnerTestHooks({ branch: async () => "jobs/2026-10-25-local" });
  Object.assign(process.env, { JF_ROOT: r.cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: "4827", JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: r.cfg.pairTokenFile, JF_LOCAL_REPO: r.cfg.repo });
  r.configure({ stdoutEarly: streamOf([init]), stdout: "", sleepMs: 0, exitCode: 1 }); // a child that never started closes with a failure code
});

afterEach(() => {
  resetRunnerForTests();
  setJfRunner(null);
  resetDataCache();
  delete process.env.JF_CLAUDE_BIN;
});

describe("an async spawn error of a launched form-plan run", () => {
  it("ends the run failed with could-not-start and calls onDropped once, so the panel's slot goes back", async () => {
    const dropped = vi.fn();
    expect(await startRun(r.cfg, "form-plan", JOB, "extension", { inventory: INVENTORY }, { onDropped: dropped })).toMatchObject({ ok: true, status: { state: "running", formPlan: 1 } });
    await waitFor(() => formPlanRun(JOB, 1)?.state === "failed");
    expect(formPlanRun(JOB, 1)).toMatchObject({ state: "failed", error: "could-not-start" });
    expect(dropped).toHaveBeenCalledTimes(1);
  });

  it("a hook that throws does not stop the lane", async () => {
    const dropped = vi.fn(() => {
      throw new Error("ledger gone");
    });
    expect(await startRun(r.cfg, "form-plan", JOB, "extension", { inventory: INVENTORY }, { onDropped: dropped })).toMatchObject({ ok: true });
    await waitFor(() => formPlanRun(JOB, 1)?.state === "failed");
    expect(dropped).toHaveBeenCalledTimes(1);
    expect(formPlanRun(JOB, 1)).toMatchObject({ error: "could-not-start" });
  });
});
