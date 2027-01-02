import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleAction } from "./action-route";
import { handleBankAction } from "./bank-route";
import { resetEnumsCache } from "./actions";
import { csrfToken, uiCookieName } from "./auth";
import { resetDataCache } from "./data";
import { readBilled } from "./doctor-route";
import { handleBind, handleRecord } from "./ext";
import { EXTENSION_ID } from "./extension-id";
import { setJfRunner } from "./jf";
import { resetLinkLiveCache } from "./link-live";
import { handleLinkCheck, handleRun, handleRunCancel, handleRunDismiss, handleRunQueue, handleRunStatus } from "./run-route";
import { AVAILABILITY_TTL_MS, cancelRun, getRunStatus, resetRunnerForTests, setRunnerTestHooks } from "./runner";
import { JOB, localData, localDataJobs, resultJson, rig, settled, streamOf, type Rig } from "./runner-test-support";
import { PAIR_TOKEN, PORT, UI_TOKEN } from "./test-support";

const BASE = `http://127.0.0.1:${PORT}`;
const ORIGINAL_PATH = process.env.PATH;
let r: Rig;

const creds = (cfg: Rig["cfg"]) => ({
  host: `127.0.0.1:${PORT}`, origin: BASE, "content-type": "application/json",
  cookie: `${uiCookieName(PORT)}=${UI_TOKEN}`, "x-jf-csrf": csrfToken(cfg),
});
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${BASE}${path}`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { ...creds(r.cfg), ...headers } });
const get = (path: string, headers: Record<string, string> = {}) =>
  new Request(`${BASE}${path}`, { method: "GET", headers: { host: `127.0.0.1:${PORT}`, cookie: `${uiCookieName(PORT)}=${UI_TOKEN}`, ...headers } });

beforeEach(() => {
  resetRunnerForTests();
  resetDataCache();
  resetEnumsCache();
  resetLinkLiveCache();
  r = rig();
  setJfRunner(async (args) => ({
    code: 0,
    stdout: args[0] === "local-data" ? localData() : args[0] === "validate" ? "0 problem(s)\n"
      : args[0] === "email-seeds" ? JSON.stringify({ company: "Acme", domains: ["acme.ai"], addresses: [], relays: [], query: "(from:acme.ai OR to:acme.ai)" }) : `${JOB}\n`,
    stderr: "",
  }));
  setRunnerTestHooks({ branch: async () => "jobs/2026-10-25-local" });
  Object.assign(process.env, { JF_ROOT: r.cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: String(PORT), JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: r.cfg.pairTokenFile, JF_LOCAL_REPO: r.cfg.repo });
});

afterEach(() => {
  cancelRun();
  resetRunnerForTests();
  setJfRunner(null);
  resetDataCache();
  resetEnumsCache();
  vi.unstubAllGlobals();
  delete process.env.JF_CLAUDE_BIN;
  process.env.PATH = ORIGINAL_PATH;
});

const ROUTES: [string, (req: Request, cfg: Rig["cfg"]) => Promise<Response>, string, unknown][] = [
  ["POST /api/run", handleRun, "POST", { kind: "tailor", job: JOB }],
  ["POST /api/run/cancel", handleRunCancel, "POST", {}],
  ["POST /api/run/queue", handleRunQueue, "POST", { jobs: [JOB] }],
  ["POST /api/run/dismiss", handleRunDismiss, "POST", { run_id: "0123456789abcdef" }],
  ["POST /api/link-check", handleLinkCheck, "POST", { job: JOB }],
];

describe("auth: the same gate as /api/action", () => {
  it.each(ROUTES)("%s is a bare 403 without credentials, before anything starts", async (name, handler, _method, body) => {
    const path = name.split(" ")[1];
    const bare = new Request(`${BASE}${path}`, { method: "POST", body: JSON.stringify(body), headers: { host: `127.0.0.1:${PORT}` } });
    expect((await handler(bare, r.cfg)).status).toBe(403);
    expect(r.started()).toBe(false);
  });

  it.each(ROUTES)("%s refuses a cookie without the CSRF value, a wrong Host and a foreign Origin", async (name, handler, _method, body) => {
    const path = name.split(" ")[1];
    const noCsrf = { ...creds(r.cfg) } as Record<string, string>;
    delete noCsrf["x-jf-csrf"];
    const variants: Record<string, string>[] = [noCsrf, { ...creds(r.cfg), host: "evil.example:4827" }, { ...creds(r.cfg), origin: "http://evil.example" }, { ...creds(r.cfg), "x-jf-csrf": "wrong" }];
    for (const headers of variants) {
      const res = await handler(new Request(`${BASE}${path}`, { method: "POST", body: JSON.stringify(body), headers }), r.cfg);
      expect(res.status).toBe(403);
    }
    expect(r.started()).toBe(false);
  });

  it("the status route needs the cookie or the token header", async () => {
    expect((await handleRunStatus(new Request(`${BASE}/api/run/status`, { headers: { host: `127.0.0.1:${PORT}` } }), r.cfg)).status).toBe(403);
    expect((await handleRunStatus(get("/api/run/status", { host: "evil.example:4827" }), r.cfg)).status).toBe(403);
    expect((await handleRunStatus(get("/api/run/status"), r.cfg)).status).toBe(200);
  });

  it("the pairing token does not authorize the UI routes", async () => {
    const res = await handleRun(post("/api/run", { kind: "tailor", job: JOB }, { cookie: "", "x-jf-csrf": "", "x-jf-pair-token": PAIR_TOKEN }), r.cfg);
    expect(res.status).toBe(403);
  });
});

describe("POST /api/run", () => {
  it("starts a run: 202 with the shared status shape", async () => {
    r.configure({ stdout: resultJson(), sleepMs: 300 });
    const res = await handleRun(post("/api/run", { kind: "tailor", job: JOB }), r.cfg);
    expect(res.status).toBe(202);
    const body = (await res.json()) as { ok: boolean; status: Record<string, unknown> };
    expect(body.ok).toBe(true);
    expect(Object.keys(body.status).sort()).toEqual(["check_email", "cost_usd", "entry_id", "error", "exit_code", "files", "find", "find_mode", "job", "kind", "last_event_at", "outcome", "run_id", "search", "started_at", "state", "steps", "steps_dropped", "tail", "target", "via"]);
    expect(body.status).toMatchObject({ state: "running", kind: "tailor", job: JOB });
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    await settled();
    expect(getRunStatus()).toMatchObject({ state: "done", outcome: "ok" });
  });

  it("is 400 for a bad job id, an unknown kind, unknown keys, malformed JSON and an oversized body", async () => {
    for (const body of [{ kind: "tailor", job: "../x" }, { kind: "sweep", job: JOB }, { kind: "find-jobs", job: JOB } /* a find run needs its mode */, { kind: "tailor", job: JOB, extra: 1 }, "{nope", "[]", "null", { kind: "tailor", job: JOB, pad: "a".repeat(200_000) }]) {
      expect((await handleRun(post("/api/run", body), r.cfg)).status).toBe(400);
    }
    expect(r.started()).toBe(false);
  });

  it("is 422 with plain text when the job is not in pursue or tailored, 404 for an unknown job", async () => {
    setJfRunner(async () => ({ code: 0, stdout: localData("applied"), stderr: "" }));
    const refused = await handleRun(post("/api/run", { kind: "tailor", job: JOB }), r.cfg);
    expect(refused.status).toBe(422);
    expect(((await refused.json()) as { error: string }).error).toContain("pursue or tailored");
    const missing = await handleRun(post("/api/run", { kind: "tailor", job: "2026-10-21-nobody-here" }), r.cfg);
    expect(missing.status).toBe(404);
  });

  it("is 422 and starts nothing when the settings lack the deny rules", async () => {
    const { writeFileSync } = await import("node:fs");
    const path = await import("node:path");
    writeFileSync(path.join(r.cfg.repo, ".claude", "settings.json"), "{}");
    const res = await handleRun(post("/api/run", { kind: "tailor", job: JOB }), r.cfg);
    expect(res.status).toBe(422);
    expect(r.started()).toBe(false);
  });

  it("is 409 while another run is active", async () => {
    r.configure({ stdout: resultJson(), sleepMs: 5000 });
    expect((await handleRun(post("/api/run", { kind: "tailor", job: JOB }), r.cfg)).status).toBe(202);
    const second = await handleRun(post("/api/run", { kind: "tailor", job: JOB }), r.cfg);
    expect(second.status).toBe(409);
    expect(((await second.json()) as { error: string }).error).toBe(`Claude is working on ${JOB}; wait or cancel.`);
  });

  it("no response carries a token, a settings path or a comp-like number", async () => {
    r.configure({ stdout: resultJson({ result: "Salary 250000 for token abcdefghijklmnopqrstuvwxyz0123456789\nTAILOR_RESULT: ok" }) });
    const started = await handleRun(post("/api/run", { kind: "tailor", job: JOB }), r.cfg);
    await settled();
    const status = await handleRunStatus(get(`/api/run/status?job=${JOB}`), r.cfg);
    const text = (await started.text()) + (await status.text());
    for (const secret of [UI_TOKEN, PAIR_TOKEN, r.cfg.pairTokenFile, "250000", "abcdefghijklmnopqrstuvwxyz0123456789", r.cfg.repo]) expect(text).not.toContain(secret);
  });
});

describe("POST /api/run for check-email", () => {
  const withCommand = () => writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-check-email-job.md"), "# stub\n");

  it("is unavailable without the command file, 422 with the file name, and nothing starts", async () => {
    const res = await handleRun(post("/api/run", { kind: "check-email", job: JOB }), r.cfg);
    expect(res.status).toBe(422);
    expect(JSON.stringify(await res.json())).toContain("jf-check-email-job.md");
    expect(r.started()).toBe(false);
  });

  it("starts with the kind allowlist, reports the structured result and carries no token, path or message text", async () => {
    withCommand();
    const line = JSON.stringify({ messages_filed: 0, drafts: [], status_changes: [], contacts_added: 0, gmail_unavailable: true, needs_attention: [], notes: ["secret-note-text"] });
    r.configure({ stdout: resultJson({ result: `Gmail is not connected.\nCHECK_EMAIL_RESULT: ${line}` }) });
    const started = await handleRun(post("/api/run", { kind: "check-email", job: JOB }), r.cfg);
    expect(started.status).toBe(202);
    await settled();
    const status = await handleRunStatus(get(`/api/run/status?job=${JOB}`), r.cfg);
    const text = await status.text();
    const body = JSON.parse(text) as { status: { state: string; kind: string; check_email: Record<string, unknown> } };
    expect(body.status).toMatchObject({ state: "done", kind: "check-email" });
    expect(body.status.check_email).toMatchObject({ gmail_unavailable: true, messages_filed: 0, block: "ok", notes: 1 });
    for (const secret of [UI_TOKEN, PAIR_TOKEN, r.cfg.pairTokenFile, "secret-note-text", r.cfg.repo]) expect(text).not.toContain(secret);
  });

  it("answers 422 in plain words, and starts nothing, when the job has no company domain or contact to search for", async () => {
    withCommand();
    setJfRunner(async (args) => (args[0] === "email-seeds" ? { code: 1, stdout: "", stderr: "" } : { code: 0, stdout: localData(), stderr: "" }));
    const res = await handleRun(post("/api/run", { kind: "check-email", job: JOB }), r.cfg);
    expect(res.status).toBe(422);
    expect(JSON.stringify(await res.json())).toContain("nothing safe to search");
    expect(r.started()).toBe(false);
  });

  it("the status payload of a finished check-email run has no lines of the run in it", async () => {
    withCommand();
    r.configure({ stdout: resultJson({ result: `A recruiter wrote that the salary is open.\nCHECK_EMAIL_RESULT: ${JSON.stringify({ messages_filed: 0, drafts: [], status_changes: [], contacts_added: 0, gmail_unavailable: false, needs_attention: [], notes: [] })}` }) });
    await handleRun(post("/api/run", { kind: "check-email", job: JOB }), r.cfg);
    await settled();
    const text = await (await handleRunStatus(get(`/api/run/status?job=${JOB}`), r.cfg)).text();
    expect(text).not.toContain("recruiter wrote");
    expect((JSON.parse(text) as { status: { tail: string[] } }).status.tail).toEqual([]);
  });

  it("refuses an apply run, which has its own route, and offers it nowhere", async () => {
    const res = await handleRun(post("/api/run", { kind: "apply", job: JOB }), r.cfg);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("/api/ext/apply-run");
    const { availability } = (await (await handleRunStatus(get("/api/run/status"), r.cfg)).json()) as { availability: Record<string, unknown> };
    expect(Object.keys(availability).sort()).toEqual(["check-email", "doctor", "find-jobs", "tailor"]);
  });

  it("refuses kinds outside the allowlist and extra keys", async () => {
    withCommand();
    for (const body of [{ kind: "sweep", job: JOB }, { kind: "check-email", job: JOB, prompt: "do more" }, { kind: "check-email", job: "../x" }, { kind: "check-email" }]) {
      expect((await handleRun(post("/api/run", body), r.cfg)).status).toBe(400);
    }
    expect(r.started()).toBe(false);
  });
});

describe("GET /api/run/status and POST /api/run/cancel", () => {
  it("is idle at first, with what can start", async () => {
    const res = await handleRunStatus(get(`/api/run/status?job=${JOB}`), r.cfg);
    const body = (await res.json()) as { status: { state: string }; availability: Record<string, { available: boolean }> };
    expect(body.status.state).toBe("idle");
    expect(body.availability.tailor.available).toBe(true);
    expect(body.availability["check-email"].available).toBe(false); // the rig has no jf-check-email-job.md
  });

  it("explains an unavailable runner on main", async () => {
    setRunnerTestHooks({ branch: async () => "main" });
    const body = (await (await handleRunStatus(get("/api/run/status"), r.cfg)).json()) as { availability: Record<string, { reason: string }> };
    expect(body.availability.tailor.reason).toContain("branch first");
  });

  it("cancel stops the run and reports it", async () => {
    r.configure({ stdout: resultJson(), sleepMs: 30_000 });
    await handleRun(post("/api/run", { kind: "tailor", job: JOB }), r.cfg);
    const res = await handleRunCancel(post("/api/run/cancel", {}), r.cfg);
    expect(res.status).toBe(200);
    await settled();
    expect(getRunStatus().state).toBe("cancelled");
    const again = await handleRunCancel(post("/api/run/cancel", {}), r.cfg); // nothing running: not an error
    expect(again.status).toBe(200);
  });
});

describe("several runs: status, cancel by run id and the batch queue", () => {
  const JOB_B = "2026-10-22-globex-cto";
  const JOB_C = "2026-10-23-initech-vp";
  const JOBS = [JOB, JOB_B, JOB_C, "2026-10-24-hooli-vp", "2026-10-25-pied-vp"];
  const init = { type: "system", subtype: "init", session_id: "s1" };
  type RunBody = { run_id: string; job: string; kind: string; state: string; steps: { label: string }[]; last_event_at: string | null; target: string | null; tail: string[]; queue_position?: number };
  type StatusBody = { ok: boolean; status: RunBody; runs: RunBody[]; availability?: unknown; find_modes?: unknown };
  const useJobs = (ids: readonly string[]) => {
    setJfRunner(async (args) => ({ code: 0, stdout: args[0] === "local-data" ? localDataJobs(ids.map((id) => ({ id }))) : "0 problem(s)\n", stderr: "" }));
    resetDataCache();
  };
  const startTwo = async () => {
    useJobs(JOBS);
    r.configure({ stdoutEarly: streamOf([init]), stdout: resultJson(), sleepMs: 30_000 });
    expect((await handleRun(post("/api/run", { kind: "tailor", job: JOB }), r.cfg)).status).toBe(202);
    expect((await handleRun(post("/api/run", { kind: "tailor", job: JOB_B }), r.cfg)).status).toBe(202);
  };
  const statusOf = async (query = "") => (await (await handleRunStatus(get(`/api/run/status${query}`), r.cfg)).json()) as StatusBody;

  it("status carries runs with run_id, steps, last_event_at and target, and status stays the single run", async () => {
    await startTwo();
    await vi.waitFor(async () => expect((await statusOf()).runs.every((run) => run.steps.length > 0)).toBe(true));
    const body = await statusOf();
    expect(body.runs).toHaveLength(2);
    for (const run of body.runs) {
      expect(run.run_id).toMatch(/^[0-9a-f]{16}$/);
      expect(run.steps.map((s) => s.label)).toEqual(["started (Generate documents, budget $5)"]);
      expect(run.last_event_at).toMatch(/^\d{4}-/);
      expect(run.target).toBe("Acme · VP");
    }
    expect(body.status).toMatchObject({ job: JOB_B, state: "running" }); // the single run: the newest active
    expect(body.runs[0].run_id).toBe(body.status.run_id);
    expect(body.availability).toBeNull(); // as before: nothing is looked at while a run is running
    expect(body.find_modes).toBeNull();
  });

  describe("the weight of a poll: full steps for a running run, the last 20 for a finished one", () => {
    const uses = (count: number) => Array.from({ length: count }, (_, n) => ({ type: "assistant", message: { content: [{ type: "tool_use", id: `t${n}`, name: "Bash", input: { command: "uv run jf validate" } }] } }));
    type Counted = { runs: { state: string; steps: { label: string }[]; steps_dropped: number; outcome: string | null; cost_usd: number | null }[] };
    const counted = async () => (await (await handleRunStatus(get("/api/run/status?status_only=1"), r.cfg)).json()) as Counted;

    it("a running run carries every step it has", async () => {
      useJobs(JOBS);
      r.configure({ stdoutEarly: streamOf([init, ...uses(40)]), stdout: resultJson(), sleepMs: 30_000 });
      expect((await handleRun(post("/api/run", { kind: "tailor", job: JOB }), r.cfg)).status).toBe(202);
      await vi.waitFor(async () => expect((await counted()).runs[0].steps.length).toBe(41));
      expect((await counted()).runs[0]).toMatchObject({ state: "running", steps_dropped: 0 });
    });

    it("a finished run carries at most its last 20 steps, the count of the rest, its outcome and its cost", async () => {
      useJobs(JOBS);
      r.configure({ stdout: streamOf([init, ...uses(40)], "Drafted.\nTAILOR_RESULT: ok") });
      expect((await handleRun(post("/api/run", { kind: "tailor", job: JOB }), r.cfg)).status).toBe(202);
      await vi.waitFor(async () => expect((await counted()).runs[0].state).toBe("done"));
      const [run] = (await counted()).runs;
      expect(run.steps).toHaveLength(20);
      expect(run.steps_dropped).toBe(21); // 41 steps in all: the start line and forty tool uses
      expect(run).toMatchObject({ outcome: "ok" });
      expect(run.cost_usd).not.toBeNull();
    });
  });

  it("status?job= answers for that job while another job's run is also active", async () => {
    await startTwo();
    expect((await statusOf(`?job=${JOB}`)).status).toMatchObject({ job: JOB, state: "running" });
    expect((await statusOf(`?job=${JOB_B}`)).status).toMatchObject({ job: JOB_B, state: "running" });
    expect((await statusOf(`?job=${JOB_C}`)).status.state).toBe("idle");
    expect((await statusOf("?job=not a job")).runs).toHaveLength(2); // a bad job reference only drops the filter
  });

  it("status_only=1 runs no availability check and still carries runs", async () => {
    let looks = 0;
    setRunnerTestHooks({ branch: async () => { looks += 1; return "jobs/2026-10-25-local"; } });
    useJobs([JOB]);
    r.configure({ stdout: resultJson(), sleepMs: 30_000 });
    expect((await handleRun(post("/api/run", { kind: "tailor", job: JOB }), r.cfg)).status).toBe(202);
    const before = looks;
    cancelRun();
    await settled();
    const body = await statusOf("?status_only=1");
    expect(looks).toBe(before); // no git look for the status
    expect(Object.keys(body).sort()).toEqual(["ok", "runs", "status"]);
    expect(body.runs).toHaveLength(1);
    expect(body.runs[0].state).toBe("cancelled");
  });

  it("no run in runs carries a tail for find-jobs, check-email or doctor", async () => {
    writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-doctor.md"), "# stub\n");
    r.configure({ stdout: resultJson({ result: "SECRET-QUOTED-MAIL-TEXT\nDOCTOR_RESULT: {\"claude\": true, \"gmail\": \"ok\"}" }) });
    expect((await handleRun(post("/api/run", { kind: "doctor" }), r.cfg)).status).toBe(202);
    await settled();
    r.configure({ stdout: resultJson({ result: "Drafted.\nSECRET-TAILOR-LINE\nTAILOR_RESULT: ok" }) });
    expect((await handleRun(post("/api/run", { kind: "tailor", job: JOB }), r.cfg)).status).toBe(202);
    await settled();
    const text = JSON.stringify(await statusOf("?status_only=1"));
    expect(text).not.toContain("SECRET-QUOTED-MAIL-TEXT");
    const runs = (await statusOf("?status_only=1")).runs;
    expect(runs.find((run) => run.kind === "doctor")?.tail).toEqual([]);
    expect(runs.find((run) => run.kind === "tailor")?.tail.length).toBeGreaterThan(0); // a tailor run keeps its lines, as before
  });

  it("cancel with a run_id stops that run; with two active and no run_id it is a 409", async () => {
    await startTwo();
    const [newest, older] = (await statusOf()).runs;
    const unnamed = await handleRunCancel(post("/api/run/cancel", {}), r.cfg);
    expect(unnamed.status).toBe(409);
    expect(((await unnamed.json()) as { error: string }).error).toBe("Name the run to cancel.");
    expect((await statusOf()).runs.every((run) => run.state === "running")).toBe(true);
    const res = await handleRunCancel(post("/api/run/cancel", { run_id: older.run_id }), r.cfg);
    expect(res.status).toBe(200);
    await vi.waitFor(async () => expect((await statusOf()).runs.find((run) => run.run_id === older.run_id)?.state).toBe("cancelled"));
    expect((await statusOf()).runs.find((run) => run.run_id === newest.run_id)?.state).toBe("running");
    expect((await handleRunCancel(post("/api/run/cancel", {}), r.cfg)).status).toBe(200); // one active run left: no name needed
  });

  it("cancel refuses a body with any other key and a run_id that is not 16 hex", async () => {
    await startTwo();
    for (const body of [{ job: JOB }, { run_id: "abc" }, { run_id: "0123456789ABCDEF" }, { run_id: "0123456789abcdef0" }, { run_id: 5 }, { run_id: JOB }, { run_id: "0123456789abcdef", extra: 1 }]) {
      expect((await handleRunCancel(post("/api/run/cancel", body), r.cfg)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await statusOf()).runs.every((run) => run.state === "running")).toBe(true);
  });

  it("queue starts up to three and queues the rest, in order", async () => {
    useJobs(JOBS);
    r.configure({ stdout: resultJson(), sleepMs: 30_000 });
    const res = await handleRunQueue(post("/api/run/queue", { jobs: JOBS }), r.cfg);
    expect(res.status).toBe(202);
    const body = (await res.json()) as { ok: boolean; results: { job: string; state: string; error?: string }[] };
    expect(body.results).toEqual(JOBS.map((job, i) => ({ job, state: i < 3 ? "running" : "queued" })));
    const runs = (await statusOf("?status_only=1")).runs;
    expect(runs.filter((run) => run.state === "queued").map((run) => [run.job, run.queue_position])).toEqual([[JOBS[3], 1], [JOBS[4], 2]]);
  });

  it("queue reports a refused job and goes on with the next", async () => {
    setJfRunner(async (args) => ({ code: 0, stdout: args[0] === "local-data" ? localDataJobs([{ id: JOB }, { id: "2026-10-22-applied-vp", status: "applied" }, { id: JOB_B }]) : "", stderr: "" }));
    resetDataCache();
    r.configure({ stdout: resultJson(), sleepMs: 30_000 });
    const res = await handleRunQueue(post("/api/run/queue", { jobs: [JOB, "2026-10-22-applied-vp", JOB_B] }), r.cfg);
    const body = (await res.json()) as { results: { job: string; state: string; error?: string }[] };
    expect(body.results.map((x) => [x.job, x.state])).toEqual([[JOB, "running"], ["2026-10-22-applied-vp", "refused"], [JOB_B, "running"]]);
    expect(body.results[1].error).toContain("pursue or tailored");
  });

  it("queue reports a job with no posting text as refused with the no-posting-text message and goes on with the next", async () => {
    const jobs = [{ id: JOB, status: "pursue", company: "Acme", title: "VP", link_token: null, jd_empty: true }, { id: JOB_B, status: "pursue", company: "Acme", title: "VP", link_token: null, jd_empty: false }];
    setJfRunner(async (args) => ({ code: 0, stdout: args[0] === "local-data" ? JSON.stringify({ generated_at: "2026-10-25T00:00:00+00:00", enums: { statuses: [], channels: [], apply_methods: [] }, site_url: null, jobs, contacts: [], bank: [], candidates: [], ignored: [] }) : "", stderr: "" }));
    resetDataCache();
    r.configure({ stdout: resultJson(), sleepMs: 30_000 });
    const res = await handleRunQueue(post("/api/run/queue", { jobs: [JOB, JOB_B] }), r.cfg);
    const body = (await res.json()) as { results: { job: string; state: string; error?: string }[] };
    expect(body.results).toEqual([
      { job: JOB, state: "refused", error: "This job has no posting text yet: paste the posting into its jd.md (or run /jf-find-jobs linkedin), then press Generate." },
      { job: JOB_B, state: "running" },
    ]);
  });

  it("dismiss forgets a finished run, and leaves an active run, an unknown id and a second dismiss alone", async () => {
    await startTwo();
    const [newest, older] = (await statusOf()).runs;
    const dismiss = async (run_id: string) => (await (await handleRunDismiss(post("/api/run/dismiss", { run_id }), r.cfg)).json()) as { ok: boolean; dismissed: boolean };
    expect(await dismiss(older.run_id)).toEqual({ ok: true, dismissed: false }); // still running
    expect(await dismiss("0".repeat(16))).toEqual({ ok: true, dismissed: false }); // unknown
    cancelRun({ run_id: older.run_id });
    await vi.waitFor(async () => expect((await statusOf()).runs.find((run) => run.run_id === older.run_id)?.state).toBe("cancelled"));
    expect(await dismiss(older.run_id)).toEqual({ ok: true, dismissed: true });
    expect((await statusOf()).runs.map((run) => run.run_id)).toEqual([newest.run_id]); // gone from the list every page polls
    expect(await dismiss(older.run_id)).toEqual({ ok: true, dismissed: false });
  });

  it("dismiss refuses a body with any other key and a run_id that is missing or not 16 hex", async () => {
    await startTwo();
    for (const body of [{}, { job: JOB }, { run_id: "abc" }, { run_id: "0123456789ABCDEF" }, { run_id: 5 }, { run_id: JOB }, { run_id: "0123456789abcdef", extra: 1 }, "[]"]) {
      expect((await handleRunDismiss(post("/api/run/dismiss", body), r.cfg)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await statusOf()).runs.every((run) => run.state === "running")).toBe(true);
  });

  it("queue refuses an empty list, 21 jobs, a repeat, a bad job reference, and any other key", async () => {
    const many = Array.from({ length: 21 }, (_, i) => `2026-10-10-co${i}-vp`);
    const bad: unknown[] = [
      { jobs: [] }, { jobs: many }, { jobs: [JOB, JOB] }, { jobs: ["../x"] }, { jobs: [5] }, { jobs: "x" }, { jobs: [JOB], kind: "tailor" }, {}, { job: JOB }, "[]",
    ];
    for (const body of bad) expect((await handleRunQueue(post("/api/run/queue", body), r.cfg)).status, JSON.stringify(body)).toBe(400);
    expect(r.started()).toBe(false);
  });
});

describe("tracker writes wait for a running Claude", () => {
  async function startLongRun() {
    r.configure({ stdout: resultJson(), sleepMs: 5000 });
    expect((await handleRun(post("/api/run", { kind: "tailor", job: JOB }), r.cfg)).status).toBe(202);
  }

  it("/api/action answers 409 and runs no jf write", async () => {
    await startLongRun();
    const calls: string[] = [];
    setJfRunner(async (args) => {
      calls.push(args[0]);
      return { code: 0, stdout: localData(), stderr: "" };
    });
    const res = await handleAction(post("/api/action", { action: "set-status", job: JOB, status: "skip" }), r.cfg);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("Claude is working on");
    expect(calls).toEqual([]);
  });

  it("dismiss, snooze, undo and Mark followed up answer 409 too, and run no jf write", async () => {
    await startLongRun();
    const calls: string[] = [];
    setJfRunner(async (args) => {
      calls.push(args[0]);
      return { code: 0, stdout: localData(), stderr: "" };
    });
    for (const body of [
      { action: "dismiss", job: JOB, reason: "closed" },
      { action: "snooze", job: JOB, to: "2026-11-02" },
      { action: "undo-history", job: JOB, ref: 0 },
      { action: "mark-followed-up", job: JOB, due: "2026-11-02" },
    ]) {
      const res = await handleAction(post("/api/action", body), r.cfg);
      expect(res.status, body.action).toBe(409);
    }
    expect(calls).toEqual([]);
  });

  it("/api/bank/action answers 409 and runs no jf bank command", async () => {
    await startLongRun();
    const calls: string[] = [];
    setJfRunner(async (args) => {
      calls.push(args[0]);
      return { code: 0, stdout: localData(), stderr: "" };
    });
    const res = await handleBankAction(post("/api/bank/action", { action: "remove", key: "street" }), r.cfg);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("Claude is working on");
    expect(calls).toEqual([]);
  });

  it("the extension's bind and record routes answer 409 too", async () => {
    await startLongRun();
    const ext = (path: string, body: unknown) =>
      new Request(`${BASE}${path}`, { method: "POST", body: JSON.stringify(body), headers: { host: `127.0.0.1:${PORT}`, origin: `chrome-extension://${EXTENSION_ID}`, "x-jf-pair-token": PAIR_TOKEN, "content-type": "application/json" } });
    for (const [handler, path, body] of [[handleBind, "/api/ext/bind", { job: JOB, url: "https://x.example/a" }], [handleRecord, "/api/ext/record", { job: JOB }]] as const) {
      const res = await handler(ext(path, body), r.cfg);
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toContain("Claude is working on");
    }
  });
});

describe("a run waits for tracker writes too", () => {
  const ext = (path: string, body: unknown) =>
    new Request(`${BASE}${path}`, { method: "POST", body: JSON.stringify(body), headers: { host: `127.0.0.1:${PORT}`, origin: `chrome-extension://${EXTENSION_ID}`, "x-jf-pair-token": PAIR_TOKEN, "content-type": "application/json" } });

  /**
   * A jf runner whose writes hang until released, so a write can be held in flight. `entered` resolves once a write has
   * reached the runner (the gate is held by then), so a test waits on that instead of a fixed sleep that load can outrun.
   */
  function slowWrites() {
    let release: () => void = () => undefined;
    let enter: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const entered = new Promise<void>((resolve) => { enter = resolve; });
    setJfRunner(async (args) => {
      if (args[0] === "local-data") return { code: 0, stdout: localData(), stderr: "" };
      if (args[0] === "tailor-finalize" || args[0] === "set-status" || args[0] === "update") {
        enter();
        await held;
      }
      return { code: 0, stdout: `${JOB}\n`, stderr: "" };
    });
    return { release, entered };
  }

  it("Approve documents in flight: Generate answers 409 and nothing is spawned", async () => {
    const { release, entered } = slowWrites();
    const approve = handleAction(post("/api/action", { action: "tailor-finalize", job: JOB }), r.cfg);
    await entered;
    const res = await handleRun(post("/api/run", { kind: "tailor", job: JOB }), r.cfg);
    expect(res.status).toBe(409);
    expect(r.started()).toBe(false);
    release();
    expect((await approve).status).toBe(200);
    expect((await handleRun(post("/api/run", { kind: "tailor", job: JOB }), r.cfg)).status).toBe(202); // the write finished: a run may start
    cancelRun();
    await settled();
  });

  it("a next-action write in flight also blocks Generate", async () => {
    const { release, entered } = slowWrites();
    const write = handleAction(post("/api/action", { action: "update-next-action", job: JOB, nextAction: "call", due: "2026-10-30" }), r.cfg);
    await entered;
    expect((await handleRun(post("/api/run", { kind: "tailor", job: JOB }), r.cfg)).status).toBe(409);
    release();
    await write;
  });

  it("the extension's bind in flight blocks Generate", async () => {
    const { release, entered } = slowWrites();
    const bind = handleBind(ext("/api/ext/bind", { job: JOB, url: "https://x.example/a" }), r.cfg);
    await entered;
    expect((await handleRun(post("/api/run", { kind: "tailor", job: JOB }), r.cfg)).status).toBe(409);
    release();
    await bind;
  });

  it("Generate running: Approve documents answers 409 and runs no jf write", async () => {
    r.configure({ stdout: resultJson(), sleepMs: 5000 });
    expect((await handleRun(post("/api/run", { kind: "tailor", job: JOB }), r.cfg)).status).toBe(202);
    const calls: string[] = [];
    setJfRunner(async (args) => {
      calls.push(args[0]);
      return { code: 0, stdout: localData(), stderr: "" };
    });
    const res = await handleAction(post("/api/action", { action: "tailor-finalize", job: JOB }), r.cfg);
    expect(res.status).toBe(409);
    expect(calls).toEqual([]);
  });

  it("a write that fails or is refused releases the gate (it does not wedge Generate)", async () => {
    setJfRunner(async (args) => (args[0] === "local-data" ? { code: 0, stdout: localData(), stderr: "" } : { code: 2, stdout: "", stderr: "boom" }));
    await handleAction(post("/api/action", { action: "update-next-action", job: JOB, nextAction: "call", due: "2026-10-30" }), r.cfg);
    await handleAction(post("/api/action", "{ not json"), r.cfg);
    expect((await handleRun(post("/api/run", { kind: "tailor", job: JOB }), r.cfg)).status).toBe(202);
    cancelRun();
    await settled();
  });
});

describe("POST /api/link-check", () => {
  it("runs a forced check and returns only live and a reason", async () => {
    const token = "tok-0123456789abcdefghijklmnopqrstuv";
    setJfRunner(async () => ({ code: 0, stdout: localData("tailored", { link_token: token }).replace('"site_url":null', '"site_url":"https://site.example"'), stderr: "" }));
    const fetchMock = vi.fn(async (url: string, _init?: unknown) => ({ status: 200, headers: { get: () => (String(url).includes("resume.pdf") ? "application/pdf" : "text/html") } }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await handleLinkCheck(post("/api/link-check", { job: JOB }), r.cfg);
    expect(await res.json()).toEqual({ ok: true, live: true, reason: "live" });
    await handleLinkCheck(post("/api/link-check", { job: JOB }), r.cfg);
    expect(fetchMock).toHaveBeenCalledTimes(4); // Check again bypasses the cache
    expect(JSON.stringify(fetchMock.mock.calls.map((c) => c[1]))).toContain("HEAD");
  });

  it("site off: says the site is off and makes no request, even for a job that still has a link", async () => {
    const token = "tok-0123456789abcdefghijklmnopqrstuv";
    const data = JSON.stringify({ ...JSON.parse(localData("tailored", { link_token: token })), site_on: false });
    setJfRunner(async () => ({ code: 0, stdout: data, stderr: "" }));
    const fetchMock = vi.fn(async () => ({ status: 200, headers: { get: () => "text/html" } }));
    vi.stubGlobal("fetch", fetchMock);
    resetDataCache();
    const res = await handleLinkCheck(post("/api/link-check", { job: JOB }), r.cfg);
    expect(await res.json()).toEqual({ ok: true, live: false, reason: "the case-study site is off" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says no link yet for a job without one, and 404 for an unknown job", async () => {
    const none = await handleLinkCheck(post("/api/link-check", { job: JOB }), r.cfg);
    expect(await none.json()).toEqual({ ok: true, live: false, reason: "no case-study link yet" });
    expect((await handleLinkCheck(post("/api/link-check", { job: "2026-10-21-nobody-here" }), r.cfg)).status).toBe(404);
    expect((await handleLinkCheck(post("/api/link-check", { job: "../x" }), r.cfg)).status).toBe(400);
  });
});

describe("POST /api/run for find-jobs", () => {
  const RUN = "2026-10-26-find-0a1b2c3d";
  const TARGET = "2026-10-25-find-deadbeef";
  let jfCalls: string[][];

  beforeEach(() => {
    jfCalls = [];
    mkdirSync(path.join(r.cfg.repo, "profile"), { recursive: true });
    writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-find-jobs-headless.md"), "# stub\n");
    writeFileSync(path.join(r.cfg.repo, "profile", "search-criteria.public.md"), "# Search criteria\n");
    r.configure({ stdout: resultJson({ result: 'Done.\nFIND_JOBS_RESULT: {"candidates":0,"skipped":0,"gmail_unavailable":false,"notes":[]}' }), sleepMs: 300 });
    setJfRunner(async (args) => {
      jfCalls.push([...args]);
      if (args[0] === "candidates" && args[1] === "new-run") {
        mkdirSync(path.join(r.cfg.root, "tracker", "candidates", RUN), { recursive: true });
        return { code: 0, stdout: `${RUN}\n`, stderr: "" };
      }
      if (args[0] === "gmail-query") return { code: 0, stdout: "from:(jobalerts-noreply@linkedin.com) after:2026/10/19\n", stderr: "" };
      return { code: 0, stdout: args[0] === "local-data" ? localData() : "", stderr: "" };
    });
  });

  const newRun = () => jfCalls.find((c) => c[0] === "candidates" && c[1] === "new-run");

  it("accepts a request for each mode and hands it to jf candidates new-run", async () => {
    const cases: [Record<string, unknown>, string[]][] = [
      [{ mode: "boards" }, ["candidates", "new-run", "--mode", "boards"]],
      [{ mode: "alerts" }, ["candidates", "new-run", "--mode", "alerts"]],
      [{ mode: "free", text: "  CTO roles in fintech  " }, ["candidates", "new-run", "--mode", "free", "--text=CTO roles in fintech"]],
      [{ mode: "link", job: JOB }, ["candidates", "new-run", "--mode", "link", "--job", JOB]],
      [{ mode: "score", target: TARGET }, ["candidates", "new-run", "--mode", "score", "--target-run", TARGET]],
    ];
    for (const [request, argv] of cases) {
      jfCalls.length = 0;
      const res = await handleRun(post("/api/run", { kind: "find-jobs", ...request }), r.cfg);
      expect(res.status, JSON.stringify(request)).toBe(202);
      expect(((await res.json()) as { status: { kind: string } }).status.kind).toBe("find-jobs");
      expect(newRun()).toEqual(argv);
      cancelRun();
      await settled();
    }
  });

  it("refuses the fields of a find request on any other kind, before anything starts", async () => {
    for (const extra of [{ mode: "alerts" }, { text: "x" }, { target: TARGET }, { mode: "boards", text: "x" }]) {
      expect((await handleRun(post("/api/run", { kind: "tailor", job: JOB, ...extra }), r.cfg)).status, JSON.stringify(extra)).toBe(400);
      expect((await handleRun(post("/api/run", { kind: "check-email", job: JOB, ...extra }), r.cfg)).status, JSON.stringify(extra)).toBe(400);
    }
    expect(r.started()).toBe(false);
    expect(jfCalls.filter((c) => c[0] === "candidates")).toEqual([]);
  });

  it("is 400 for a find request that is not valid, and mints no run", async () => {
    const bad: Record<string, unknown>[] = [
      {}, { mode: "page" }, { mode: "evil" }, { mode: 5 },
      { mode: "boards", job: JOB }, { mode: "boards", target: TARGET }, { mode: "link" }, { mode: "link", job: "../x" }, { mode: "link", job: JOB, target: TARGET },
      { mode: "score" }, { mode: "score", target: "../x" }, { mode: "score", target: TARGET, job: JOB },
      { mode: "free" }, { mode: "free", text: "  " }, { mode: "boards", text: "fintech" }, { mode: "free", text: "two\nlines" }, { mode: "free", text: "x".repeat(501) }, { mode: "free", text: 5 }, { mode: "boards", extra: 1 },
    ];
    for (const request of bad) {
      expect((await handleRun(post("/api/run", { kind: "find-jobs", ...request }), r.cfg)).status, JSON.stringify(request)).toBe(400);
    }
    expect(jfCalls.filter((c) => c[0] === "candidates")).toEqual([]);
    expect(r.started()).toBe(false);
  });

  it("takes a web search text of exactly 500 characters", async () => {
    const res = await handleRun(post("/api/run", { kind: "find-jobs", mode: "free", text: "x".repeat(500) }), r.cfg);
    expect(res.status).toBe(202);
  });
});

describe("GET /api/run/status for find-jobs", () => {
  beforeEach(() => {
    mkdirSync(path.join(r.cfg.repo, "profile"), { recursive: true });
    writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-find-jobs-headless.md"), "# stub\n");
  });

  type ByMode = Record<string, { available: boolean; reason: string | null }>;
  const modes = async (query = "") => ((await (await handleRunStatus(get(`/api/run/status${query}`), r.cfg)).json()) as { find_modes: ByMode | null }).find_modes;

  it("reports whether each mode could start, one answer per mode a person can start (the batch link lookup has no button, so no answer)", async () => {
    const found = await modes();
    expect(Object.keys(found ?? {}).sort()).toEqual(["alerts", "boards", "free", "link", "score"]);
  });

  it("POST /api/run refuses mode links: the link lookup starts by itself after an alerts search", async () => {
    for (const body of [{ kind: "find-jobs", mode: "links" }, { kind: "find-jobs", mode: "links", target: "2026-11-27-find-0a1b2c3d" }]) {
      const res = await handleRun(post("/api/run", body), r.cfg);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe("The link lookup starts by itself after an alerts search.");
    }
    expect(r.started()).toBe(false);
  });

  it("answers per mode: a mode that judges by the criteria file is unavailable without it, boards is not", async () => {
    const without = await modes();
    expect(without?.boards.available).toBe(true);
    for (const mode of ["alerts", "free", "score"]) {
      expect(without?.[mode].available, mode).toBe(false);
      expect(without?.[mode].reason, mode).toContain("search-criteria.public.md");
    }
    writeFileSync(path.join(r.cfg.repo, "profile", "search-criteria.public.md"), "# Search criteria\n");
    const withFile = await modes();
    for (const mode of ["alerts", "boards", "free", "score", "link"]) expect(withFile?.[mode].available, mode).toBe(true);
  });

  it("explains an unavailable runner on main for every mode", async () => {
    writeFileSync(path.join(r.cfg.repo, "profile", "search-criteria.public.md"), "# Search criteria\n");
    setRunnerTestHooks({ branch: async () => "main" });
    const found = await modes();
    for (const mode of ["alerts", "boards", "free", "score", "link"]) expect(found?.[mode].reason, mode).toContain("branch first");
  });

  it("is null while a run is active", async () => {
    r.configure({ stdout: resultJson(), sleepMs: 5000 });
    expect((await handleRun(post("/api/run", { kind: "tailor", job: JOB }), r.cfg)).status).toBe(202);
    expect(await modes()).toBeNull();
  });
});

describe("POST /api/run for doctor", () => {
  const withCommand = () => writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-doctor.md"), "# stub\n");

  it("starts the check by hand: 202, the doctor kind and its own run id, and the result is saved", async () => {
    withCommand();
    r.configure({ stdout: resultJson({ result: 'DOCTOR_RESULT: {"claude": true, "gmail": "ok"}' }), sleepMs: 200 });
    const res = await handleRun(post("/api/run", { kind: "doctor" }), r.cfg);
    expect(res.status).toBe(202);
    const body = (await res.json()) as { status: { state: string; kind: string; job: string; via: string } };
    expect(body.status).toMatchObject({ state: "running", kind: "doctor", via: "manager" });
    expect(body.status.job).toMatch(/^\d{4}-\d{2}-\d{2}-doctor-[0-9a-f]{8}$/);
    await settled();
    expect(getRunStatus()).toMatchObject({ state: "done", kind: "doctor", outcome: "ok", tail: [] });
    expect(readBilled(r.cfg)).toMatchObject({ claude: true, gmail: "ok" });
  });

  it("takes no job and no find field: a 400 before anything starts", async () => {
    withCommand();
    for (const body of [{ kind: "doctor", job: JOB }, { kind: "doctor", mode: "free" }, { kind: "doctor", text: "x" }, { kind: "doctor", target: "2026-10-25-find-deadbeef" }]) {
      expect((await handleRun(post("/api/run", body), r.cfg)).status, JSON.stringify(body)).toBe(400);
    }
    expect(r.started()).toBe(false);
  });

  it("is unavailable without its command file (422 naming it) and is listed in the status payload's availability", async () => {
    const res = await handleRun(post("/api/run", { kind: "doctor" }), r.cfg);
    expect(res.status).toBe(422);
    expect(JSON.stringify(await res.json())).toContain("jf-doctor.md");
    expect(r.started()).toBe(false);
    let now = 5_000_000;
    setRunnerTestHooks({ clock: () => now });
    const poll = async () => ((await (await handleRunStatus(get("/api/run/status"), r.cfg)).json()) as { availability: Record<string, { available: boolean }> }).availability;
    expect((await poll()).doctor.available).toBe(false);
    withCommand();
    expect((await poll()).doctor.available).toBe(false); // the status poll reuses the Doctor's answer for a few seconds (its look runs ps and git)
    expect((await poll()).tailor.available).toBe(true); // while the other kinds are looked at every time
    now += AVAILABILITY_TTL_MS + 1;
    expect((await poll()).doctor.available).toBe(true);
  });

  it("the cached answer is forgotten when a run starts or ends", async () => {
    withCommand();
    r.configure({ stdout: resultJson({ result: 'DOCTOR_RESULT: {"claude": true, "gmail": "ok"}' }), sleepMs: 100 });
    const poll = async () => ((await (await handleRunStatus(get("/api/run/status"), r.cfg)).json()) as { availability: Record<string, { available: boolean }> | null }).availability;
    setRunnerTestHooks({ clock: () => 5_000_000 });
    expect((await poll())?.doctor.available).toBe(true);
    expect((await handleRun(post("/api/run", { kind: "doctor" }), r.cfg)).status).toBe(202);
    expect(await poll()).toBeNull(); // running: the payload says nothing can start
    await settled();
    unlinkSync(path.join(r.cfg.repo, ".claude", "commands", "jf-doctor.md"));
    expect((await poll())?.doctor.available).toBe(false); // the run's end forgot the kept answer, though the clock did not move
  });
});
