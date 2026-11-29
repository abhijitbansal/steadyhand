import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ActionError, buildArgs, resetEnumsCache, runAction, type ActionRequest } from "./actions";
import { getData, resetDataCache } from "./data";
import { setJfRunner, type JfResult } from "./jf";
import { outcomeFor } from "./outcome";
import { ENUMS } from "./stages-fixture";

const JOB = "2026-10-21-acme-vp-engineering";
const REASON = "Got a rejection";
const request = (over: Record<string, unknown> = {}): ActionRequest =>
  ({ action: "dismiss-and-set-status", job: JOB, reason: REASON, status: "rejected", ...over }) as ActionRequest;

describe("dismiss-and-set-status", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "jf-dismiss-status-"));
    mkdirSync(path.join(root, "tracker", "jobs", JOB), { recursive: true });
    writeFileSync(path.join(root, "tracker", "jobs", JOB, "job.md"), "---\n---\n");
    Object.assign(process.env, { JF_ROOT: root, JF_PYTHON: "python3", JF_LOCAL_PORT: "4827", JF_LOCAL_UI_TOKEN: "t", JF_LOCAL_PAIR_TOKEN_FILE: "/x", JF_LOCAL_REPO: root });
    resetDataCache();
  });
  afterEach(() => {
    setJfRunner(null);
    resetEnumsCache();
    resetDataCache();
  });

  const ok = (stdout = ""): JfResult => ({ code: 0, stdout, stderr: "" });
  const data = (status: string) => JSON.stringify({
    generated_at: "2026-10-21T00:00:00Z", enums: ENUMS, contacts: [], bank: [], candidates: [], ignored: [],
    jobs: [{ id: JOB, company: "Acme", status, apply_url_suggested: null }],
  });

  let current = "applied";
  function recorder(status = "applied", overrides: Record<string, JfResult> = {}) {
    current = status;
    const calls: { args: readonly string[]; via?: string }[] = [];
    setJfRunner(async (args, opts) => {
      calls.push({ args, via: opts?.via });
      const key = String(args[0]);
      return overrides[key] ?? (key === "local-data" ? ok(data(current)) : key === "validate" ? ok("0 problem(s)\n") : ok(`${JOB}\n`));
    });
    return calls;
  }
  const writes = (calls: { args: readonly string[] }[]) => calls.map((c) => String(c.args[0])).filter((a) => a !== "local-data");

  it("dismisses the reminder, then sets the status with the reason as its note, then validates and indexes once", async () => {
    const calls = recorder();
    const res = await runAction(request());
    expect(res.ok).toBe(true);
    expect(res.validate).toBe(0);
    expect(writes(calls)).toEqual(["dismiss", "set-status", "validate", "index"]);
    expect(calls.find((c) => c.args[0] === "dismiss")?.args).toEqual(["dismiss", JOB, `--reason=${REASON}`]);
    expect(calls.find((c) => c.args[0] === "set-status")?.args).toEqual(["set-status", JOB, "rejected", `--note=${REASON}`]);
    expect(outcomeFor(200, res).tone).toBe("ok");
  });

  it("stamps both history entries with the caller's door", async () => {
    const calls = recorder();
    await runAction(request(), undefined, "manager");
    expect(calls.filter((c) => c.args[0] === "dismiss" || c.args[0] === "set-status").map((c) => c.via)).toEqual(["manager", "manager"]);
  });

  it("takes ghosted, rejected and withdrawn only", async () => {
    recorder();
    for (const status of ["offer", "accepted", "applied", "--field", ""]) {
      await expect(runAction(request({ status }))).rejects.toThrow(ActionError);
    }
    expect(() => buildArgs(request(), { statuses: [], channels: [], apply_methods: [] })).toThrow(ActionError); // buildArgs is for one command: this action is not its
  });

  it("needs a reason", async () => {
    recorder();
    await expect(runAction(request({ reason: "   " }))).rejects.toThrow("reason is required");
    await expect(runAction(request({ reason: undefined }))).rejects.toThrow(ActionError);
  });

  it("refuses a move the job's status does not allow before it writes anything", async () => {
    const calls = recorder("pursue"); // pursue -> rejected is not allowed
    await expect(runAction(request())).rejects.toThrow("cannot move from pursue to rejected");
    expect(writes(calls)).toEqual([]);
  });

  it("does not set the status when the dismissal fails, and reports the dismissal's own error", async () => {
    const calls = recorder("applied", { dismiss: { code: 2, stdout: "", stderr: "error: no reminder to dismiss" } });
    const res = await runAction(request());
    expect(res.ok).toBe(false);
    expect(res.validate).toBe(-1);
    expect(res.lines.join(" ")).toContain("no reminder to dismiss");
    expect(writes(calls)).toEqual(["dismiss"]);
  });

  it("says plainly that the reminder is dismissed but the status is not, when set-status fails; the tracker is still validated and indexed", async () => {
    const calls = recorder("applied", { "set-status": { code: 2, stdout: "", stderr: "error: cannot move to rejected" } });
    const res = await runAction(request());
    expect(writes(calls)).toEqual(["dismiss", "set-status", "validate", "index"]);
    expect(res.ok).toBe(false);
    expect(res.validate).toBe(-1); // the route answers non-2xx, so the form stays open and the page is not refreshed under the message
    const text = outcomeFor(502, res);
    expect(text.tone).toBe("error");
    expect(text.text.join(" ")).toMatch(/reminder was dismissed, but the status was not changed/i);
    expect(text.text.join(" ")).toContain("cannot move to rejected");
    expect(text.text.join(" ")).not.toMatch(/^Saved/);
  });

  it("refuses a reason with a line break, and carries a reason that starts with a dash as a value, never as a flag", async () => {
    const calls = recorder();
    for (const reason of ["two\nlines", "bell\u0007", "line\u2028break"]) await expect(runAction(request({ reason }))).rejects.toThrow(ActionError);
    expect(writes(calls)).toEqual([]);
    await runAction(request({ reason: "-rf and --force" }));
    expect(calls.find((c) => c.args[0] === "dismiss")?.args).toEqual(["dismiss", JOB, "--reason=-rf and --force"]);
    expect(calls.find((c) => c.args[0] === "set-status")?.args).toEqual(["set-status", JOB, "rejected", "--note=-rf and --force"]);
  });

  it("reads the job's status fresh, not from a cached read, before it moves it", async () => {
    const calls = recorder("applied");
    await getData(); // the page's own read: cached, and the tracker's files have not changed since
    current = "pursue"; // but the job is somewhere else now (pursue -> rejected is not allowed)
    await expect(runAction(request())).rejects.toThrow("cannot move from pursue to rejected");
    expect(writes(calls)).toEqual([]);
  });

  it("marks the partial failure so the form can lock Save, and carries the validate and index results", async () => {
    const calls = recorder("applied", { "set-status": { code: 2, stdout: "", stderr: "error: cannot move to rejected" }, index: { code: 1, stdout: "", stderr: "index failed: disk full" } });
    const res = await runAction(request());
    expect(res).toMatchObject({ ok: false, validate: -1, partial: true });
    expect(res.lines.join("\n")).toContain("0 problem(s)"); // validate ran after the dismissal
    expect(res.lines.join("\n")).toContain("index failed: disk full");
    expect(writes(calls)).toEqual(["dismiss", "set-status", "validate", "index"]);
    expect(outcomeFor(502, res)).toMatchObject({ tone: "error", partial: true });
    // a plain failure (the dismissal itself) is not partial
    recorder("applied", { dismiss: { code: 2, stdout: "", stderr: "error: no reminder to dismiss" } });
    expect((await runAction(request())).partial).toBeUndefined();
  });
});
