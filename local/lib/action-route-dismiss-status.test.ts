import { writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleAction } from "./action-route";
import { resetEnumsCache } from "./actions";
import { csrfToken, uiCookieName } from "./auth";
import { resetDataCache } from "./data";
import { setJfRunner, type JfResult } from "./jf";
import { handleRun } from "./run-route";
import { cancelRun, resetRunnerForTests, setRunnerTestHooks } from "./runner";
import { JOB, localData, resultJson, rig, type Rig } from "./runner-test-support";
import { PORT, UI_TOKEN } from "./test-support";

const BASE = `http://127.0.0.1:${PORT}`;
const ok = (stdout = ""): JfResult => ({ code: 0, stdout, stderr: "" });
const SEEDS_JSON = JSON.stringify({ company: "Acme", domains: ["acme.ai"], addresses: [], relays: [], query: "(from:acme.ai OR to:acme.ai)" });

describe("POST /api/action dismiss-and-set-status while Claude runs", () => {
  let r: Rig;
  let cfg: Rig["cfg"];
  let calls: { args: readonly string[]; via?: string }[];

  beforeEach(() => {
    r = rig();
    cfg = r.cfg;
    Object.assign(process.env, { JF_ROOT: cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: String(PORT), JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: cfg.pairTokenFile, JF_LOCAL_REPO: cfg.root });
    resetRunnerForTests();
    resetEnumsCache();
    resetDataCache();
    setRunnerTestHooks({ branch: async () => "jobs/2026-10-25-local" });
    writeFileSync(path.join(cfg.repo, ".claude", "commands", "jf-check-email-job.md"), "# stub\n");
    writeFileSync(path.join(cfg.root, "tracker", "jobs", JOB, "job.md"), `---\nid: ${JOB}\ncompany: Acme\nstatus: applied\n---\n`);
    calls = [];
    setJfRunner(async (args, opts) => {
      calls.push({ args, via: opts?.via });
      if (args[0] === "email-seeds") return ok(SEEDS_JSON);
      if (args[0] === "local-data") return ok(localData("applied", {}, { applied: ["ghosted", "rejected", "withdrawn", "screen", "interview"] }));
      return args[0] === "validate" ? ok("0 problem(s)\n") : ok(`${JOB}\n`);
    });
  });
  afterEach(() => {
    cancelRun();
    setJfRunner(null);
    resetRunnerForTests();
    resetEnumsCache();
    resetDataCache();
  });

  const headers = (): Record<string, string> => ({
    host: `127.0.0.1:${PORT}`, origin: BASE, "content-type": "application/json", cookie: `${uiCookieName(PORT)}=${UI_TOKEN}`, "x-jf-csrf": csrfToken(cfg),
  });
  const post = (url: string, body: unknown) => new Request(`${BASE}${url}`, { method: "POST", body: JSON.stringify(body), headers: headers() });
  const combined = { action: "dismiss-and-set-status", job: JOB, reason: "Got a rejection", status: "rejected" };
  const writes = () => calls.filter((c) => ["dismiss", "set-status"].includes(String(c.args[0])));

  it("answers 409 and runs no jf write while a check-email run is active", async () => {
    r.configure({ stdout: resultJson(), sleepMs: 5000 });
    expect((await handleRun(post("/api/run", { kind: "check-email", job: JOB }), cfg)).status).toBe(202);
    calls.length = 0;
    const res = await handleAction(post("/api/action", combined), cfg);
    expect(res.status).toBe(409);
    expect(writes()).toEqual([]);
  });

  it("answers 200 and writes through the manager door when nothing is running", async () => {
    const res = await handleAction(post("/api/action", combined), cfg);
    expect(res.status).toBe(200);
    expect(writes().map((c) => [c.args[0], c.via])).toEqual([["dismiss", "manager"], ["set-status", "manager"]]);
  });

  it("answers 502 with the partial flag when the move fails after the dismissal", async () => {
    setJfRunner(async (args) => {
      if (args[0] === "local-data") return ok(localData("applied", {}, { applied: ["rejected"] }));
      if (args[0] === "set-status") return { code: 2, stdout: "", stderr: "error: refused" };
      return args[0] === "validate" ? ok("0 problem(s)\n") : ok(`${JOB}\n`);
    });
    const res = await handleAction(post("/api/action", combined), cfg);
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ ok: false, partial: true });
  });
});
