/**
 * A job that leaves `tailored` has no use for its form plan: `jf set-status` and `jf apply-record` clear the plan folder, so a live plan run would go on (and bill) into a folder that is
 * gone. Every manager path that moves a job on stops the job's waiting or running plan (`cancelFormPlanOfJob`) once `jf` has written the move; a move that is refused leaves the plan alone.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetEnumsCache, runAction, type ActionRequest } from "./actions";
import { resetDataCache } from "./data";
import { setJfRunner, type JfResult } from "./jf";
import { ENUMS } from "./stages-fixture";

const events: string[] = [];
vi.mock("./runner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./runner")>();
  return { ...actual, cancelFormPlanOfJob: (job: string) => { events.push(`cancel ${job}`); return false; } };
});

const JOB = "2026-10-21-acme-vp-engineering";
const ok = (stdout = ""): JfResult => ({ code: 0, stdout, stderr: "" });

describe("a status move stops the job's plan once jf has written it", () => {
  let root: string;
  let failing: string | null;
  beforeEach(() => {
    events.length = 0;
    failing = null;
    root = mkdtempSync(path.join(tmpdir(), "jf-plan-cancel-"));
    mkdirSync(path.join(root, "tracker", "jobs", JOB), { recursive: true });
    writeFileSync(path.join(root, "tracker", "jobs", JOB, "job.md"), "---\n---\n");
    Object.assign(process.env, { JF_ROOT: root, JF_PYTHON: "python3", JF_LOCAL_PORT: "4827", JF_LOCAL_UI_TOKEN: "t", JF_LOCAL_PAIR_TOKEN_FILE: "/x", JF_LOCAL_REPO: root });
    resetDataCache();
    const data = JSON.stringify({ generated_at: "x", enums: ENUMS, contacts: [], bank: [], candidates: [], ignored: [], jobs: [{ id: JOB, company: "Acme", status: "tailored", apply_url_suggested: null }] });
    setJfRunner(async (args) => {
      const name = String(args[0]);
      if (name === "set-status" || name === "dismiss") events.push(`jf ${name}`);
      if (name === failing) return { code: 2, stdout: "", stderr: "error: nope\n" };
      return name === "local-data" ? ok(data) : name === "validate" ? ok("0 problem(s)\n") : ok(`${JOB}\n`);
    });
  });
  afterEach(() => {
    setJfRunner(null);
    resetEnumsCache();
    resetDataCache();
  });

  it("set-status, once the move has landed", async () => {
    const res = await runAction({ action: "set-status", job: JOB, status: "applied" } as ActionRequest);
    expect(res.ok).toBe(true);
    expect(events).toEqual(["jf set-status", `cancel ${JOB}`]);
  });

  it("a set-status that jf refuses leaves the plan alone", async () => {
    failing = "set-status";
    const res = await runAction({ action: "set-status", job: JOB, status: "applied" } as ActionRequest);
    expect(res.ok).toBe(false);
    expect(events).toEqual(["jf set-status"]);
  });

  it("dismiss-and-set-status, after the status has moved", async () => {
    const res = await runAction({ action: "dismiss-and-set-status", job: JOB, reason: "Got a rejection", status: "withdrawn" } as ActionRequest);
    expect(res.ok).toBe(true);
    expect(events.indexOf(`cancel ${JOB}`)).toBeGreaterThan(events.indexOf("jf set-status"));
  });

  it("a dismiss-and-set-status whose status move jf refuses leaves the plan alone", async () => {
    failing = "set-status";
    const res = await runAction({ action: "dismiss-and-set-status", job: JOB, reason: "Got a rejection", status: "withdrawn" } as ActionRequest);
    expect(res.ok).toBe(false);
    expect(events).not.toContain(`cancel ${JOB}`);
  });

  it("an action that does not move the status leaves the plan alone", async () => {
    await runAction({ action: "update-next-action", job: JOB, nextAction: "Follow up", due: "2026-12-10" } as ActionRequest);
    expect(events).toEqual([]);
  });
});
