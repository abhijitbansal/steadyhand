import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as approveRoute from "../app/api/ext/approve/route";
import * as runRoute from "../app/api/ext/run/route";
import * as cancelRoute from "../app/api/ext/run-cancel/route";
import * as statusRoute from "../app/api/ext/run-status/route";
import { resetDataCache } from "./data";
import { DRAFT_COMPLETE } from "./documents-copy";
import { EXT_RUN_LEDGER, dayKey } from "./ext-ledger";
import { handleJobs } from "./ext";
import { extStatus, handleExtApprove, handleExtRun, handleExtRunCancel, handleExtRunStatus } from "./ext-run";
import { setJfRunner } from "./jf";
import { BASE, EXT_ORIGIN, ctx, drafted, fakeJf, headers, post, useExtRunRig } from "./ext-run-support";
import { cancelRun, getRunStatus, runLogDir, startRun } from "./runner";
import { JOB, localData, localDataJobs, resultJson, settled, streamOf, type Rig } from "./runner-test-support";
import { PAIR_TOKEN, PORT, UI_TOKEN } from "./test-support";

useExtRunRig();
let r: Rig;
let finalizeCalls: string[][];
beforeEach(() => {
  r = ctx.r;
  finalizeCalls = ctx.finalizeCalls;
});

type Handler = (req: Request, cfg: Rig["cfg"]) => Promise<Response>;
const ROUTES: [string, Handler, unknown][] = [
  ["/api/ext/run", handleExtRun, { job: JOB, confirm: true }],
  ["/api/ext/run-status", handleExtRunStatus, {}],
  ["/api/ext/run-cancel", handleExtRunCancel, { job: JOB }],
  ["/api/ext/approve", handleExtApprove, { job: JOB, confirm: true }],
];

const ledgerFile = () => path.join(runLogDir(r.cfg), EXT_RUN_LEDGER);
const seedLedger = (lines: string[]) => {
  mkdirSync(runLogDir(r.cfg), { recursive: true });
  writeFileSync(ledgerFile(), lines.map((l) => `${l}\n`).join(""));
};
const ledgerText = () => (existsSync(ledgerFile()) ? readFileSync(ledgerFile(), "utf8") : "");
const yesterday = () => dayKey(new Date(Date.now() - 36 * 3600 * 1000));

describe("the four routes are POST and preflight only", () => {
  it.each([["run", runRoute], ["run-status", statusRoute], ["run-cancel", cancelRoute], ["approve", approveRoute]] as const)("%s", (_name, route) => {
    expect(typeof route.POST).toBe("function");
    expect(typeof route.OPTIONS).toBe("function");
    expect((route as Record<string, unknown>).GET).toBeUndefined();
  });
});

describe("auth: the pair token and the extension's Origin, before anything starts", () => {
  it.each(ROUTES)("%s refuses no token, a wrong token, a foreign Origin, the manager Origin and a foreign Host", async (urlPath, handler, body) => {
    const variants: Request[] = [
      post(urlPath, body, { "x-jf-pair-token": "" }),
      post(urlPath, body, { "x-jf-pair-token": "wrong-wrong-wrong-wrong-wrong-wrong" }),
      post(urlPath, body, { origin: "http://evil.example" }),
      post(urlPath, body, { origin: `http://127.0.0.1:${PORT}` }),
      post(urlPath, body, { host: "evil.example:4827" }),
    ];
    for (const req of variants) {
      const res = await handler(req, r.cfg);
      expect(res.status).toBe(403);
    }
    expect(r.started()).toBe(false);
    expect(finalizeCalls).toEqual([]);
    expect(existsSync(ledgerFile())).toBe(false);
  });

  it.each(ROUTES)("%s answers a GET with 405 even with valid credentials", async (urlPath, handler) => {
    const res = await handler(new Request(`${BASE}${urlPath}`, { method: "GET", headers: headers() }), r.cfg);
    expect(res.status).toBe(405);
    expect(r.started()).toBe(false);
  });

  it.each(ROUTES)("%s refuses a UI cookie and CSRF in place of the pair token", async (urlPath, handler, body) => {
    const res = await handler(post(urlPath, body, { "x-jf-pair-token": "", origin: BASE, cookie: `jf_ui_${PORT}=${UI_TOKEN}` }), r.cfg);
    expect(res.status).toBe(403);
    expect(r.started()).toBe(false);
  });
});

describe("POST /api/ext/run", () => {
  it("starts a tailor run, marks it as started from the extension, counts it, and answers 202 with only the structured status", async () => {
    r.configure({ stdout: resultJson({ result: "SECRET-TAIL-TEXT\nTAILOR_RESULT: ok" }), sleepMs: 200 });
    const res = await handleExtRun(post("/api/ext/run", { job: JOB, confirm: true }), r.cfg);
    expect(res.status).toBe(202);
    const text = await res.text();
    const body = JSON.parse(text) as { ok: boolean; status: Record<string, unknown> };
    expect(body.ok).toBe(true);
    expect(Object.keys(body.status).sort()).toEqual(["cost_usd", "error", "job", "kind", "mode", "outcome", "started_at", "state", "via"]);
    expect(body.status).toMatchObject({ state: "running", kind: "tailor", job: JOB, via: "extension" });
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.headers.get("access-control-allow-origin")).toBe(EXT_ORIGIN);
    expect(getRunStatus().via).toBe("extension");
    const logs = readdirSync(runLogDir(r.cfg)).filter((n) => n.startsWith("tailor-"));
    expect(logs).toHaveLength(1);
    expect(readFileSync(path.join(runLogDir(r.cfg), logs[0]), "utf8").split("\n")[0]).toBe("# via: extension");
    expect(readFileSync(ledgerFile(), "utf8")).toBe(`${dayKey(new Date())}\n`);
    await settled();
    expect(text).not.toContain("SECRET-TAIL-TEXT");
  });

  it("refuses without confirm: true (missing, false, a string), and starts nothing", async () => {
    for (const body of [{ job: JOB }, { job: JOB, confirm: false }, { job: JOB, confirm: "true" }, { job: JOB, confirm: 1 }]) {
      const res = await handleExtRun(post("/api/ext/run", body), r.cfg);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { code?: string }).code).toBe("confirm-required");
    }
    expect(r.started()).toBe(false);
    expect(ledgerText()).toBe("");
  });

  it("is 400 for a bad job id, an extra key (kind, prompt), malformed JSON and a non-JSON body", async () => {
    for (const body of [{ job: "../x", confirm: true }, { job: JOB, confirm: true, kind: "check-email" }, { job: JOB, confirm: true, prompt: "more" }, "{nope", "[]", { confirm: true }]) {
      expect((await handleExtRun(post("/api/ext/run", body), r.cfg)).status).toBe(400);
    }
    expect((await handleExtRun(post("/api/ext/run", { job: JOB, confirm: true }, { "content-type": "text/plain" }), r.cfg)).status).toBe(415);
    expect(r.started()).toBe(false);
  });

  it("only ever starts the tailor kind", async () => {
    r.configure({ stdout: resultJson() });
    await handleExtRun(post("/api/ext/run", { job: JOB, confirm: true }), r.cfg);
    await settled();
    expect(getRunStatus().kind).toBe("tailor");
    expect(r.read("argv.json")).toContain("tailor");
  });

  it("is 422 with plain text for a job that is not in pursue or scored (a tailored job too: the manager redrafts it, the panel's routes do not), 404 for an unknown job, and counts neither", async () => {
    fakeJf(localData("tailored"));
    const refused = await handleExtRun(post("/api/ext/run", { job: JOB, confirm: true }), r.cfg);
    expect(refused.status).toBe(422);
    expect(((await refused.json()) as { error: string }).error).toContain("needs the job in pursue or scored; it is tailored");
    const missing = await handleExtRun(post("/api/ext/run", { job: "2026-10-21-nobody-here", confirm: true }), r.cfg);
    expect(missing.status).toBe(404);
    expect(r.started()).toBe(false);
    expect(ledgerText()).toBe("");
  });

  it("is a structured 422 for a job with no posting text, before any set-status, and takes no slot", async () => {
    const seen: string[] = [];
    setJfRunner(async (args) => {
      seen.push(args[0]);
      return { code: 0, stdout: args[0] === "local-data" ? localData("scored", { jd_empty: true }) : "", stderr: "" };
    });
    const refused = await handleExtRun(post("/api/ext/run", { job: JOB, confirm: true }), r.cfg);
    expect(refused.status).toBe(422);
    expect(await refused.json()).toEqual({ ok: false, error: "This job has no posting text yet: paste the posting into its jd.md (or run /jf-find-jobs linkedin), then press Generate." });
    expect(seen).not.toContain("set-status");
    expect(r.started()).toBe(false);
    expect(ledgerText()).toBe("");
  });

  it("accepts a scored job (owner ruling 2026-12-01): one set-status through the panel door first, one slot counted, the run starts", async () => {
    r.configure({ stdout: resultJson(), sleepMs: 600 });
    const seen: { args: string[]; via: string | undefined }[] = [];
    setJfRunner(async (args, opts) => {
      if (args[0] === "set-status") seen.push({ args: [...args], via: opts?.via });
      return { code: 0, stdout: args[0] === "local-data" ? localData("scored") : args[0] === "validate" ? "0 problem(s)\n" : `${JOB}\n`, stderr: "" };
    });
    const res = await handleExtRun(post("/api/ext/run", { job: JOB, confirm: true }), r.cfg);
    expect(res.status).toBe(202);
    expect(seen).toEqual([{ args: ["set-status", JOB, "pursue", "--note=auto: documents started"], via: "panel" }]);
    expect(ledgerText()).not.toBe("");
    cancelRun();
    await settled();
  });

  it("is 422 and starts nothing when the runner is unavailable, and the refused request is not counted", async () => {
    writeFileSync(path.join(r.cfg.repo, ".claude", "settings.json"), "{}");
    expect((await handleExtRun(post("/api/ext/run", { job: JOB, confirm: true }), r.cfg)).status).toBe(422);
    expect(r.started()).toBe(false);
    expect(ledgerText()).toBe("");
  });

  it("is 409 while another run is active, and the refused request is not counted", async () => {
    r.configure({ stdout: resultJson(), sleepMs: 5000 });
    expect((await handleExtRun(post("/api/ext/run", { job: JOB, confirm: true }), r.cfg)).status).toBe(202);
    const second = await handleExtRun(post("/api/ext/run", { job: JOB, confirm: true }), r.cfg);
    expect(second.status).toBe(409);
    expect(readFileSync(ledgerFile(), "utf8")).toBe(`${dayKey(new Date())}\n`);
  });

  it("refuses the ninth run of the day (default cap 8) with a plain message, before the runner is asked", async () => {
    seedLedger(Array.from({ length: 8 }, () => dayKey(new Date())));
    const res = await handleExtRun(post("/api/ext/run", { job: JOB, confirm: true }), r.cfg);
    expect(res.status).toBe(429);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe("daily-cap");
    expect(body.error).toContain("8");
    expect(body.error).toMatch(/manager/i);
    expect(r.started()).toBe(false);
  });

  it("the eighth run still starts; yesterday's runs do not count; JF_EXT_RUNS_PER_DAY changes the cap", async () => {
    r.configure({ stdout: resultJson() });
    seedLedger([...Array.from({ length: 7 }, () => dayKey(new Date())), ...Array.from({ length: 20 }, () => yesterday())]);
    expect((await handleExtRun(post("/api/ext/run", { job: JOB, confirm: true }), r.cfg)).status).toBe(202);
    await settled();
    process.env.JF_EXT_RUNS_PER_DAY = "2";
    seedLedger([dayKey(new Date()), dayKey(new Date())]);
    expect((await handleExtRun(post("/api/ext/run", { job: JOB, confirm: true }), r.cfg)).status).toBe(429);
  });

  it("the manager's own runs are not counted against the extension's cap", async () => {
    r.configure({ stdout: resultJson() });
    const { startRun } = await import("./runner");
    expect((await startRun(r.cfg, "tailor", JOB)).ok).toBe(true);
    await settled();
    expect(ledgerText()).toBe("");
    expect(getRunStatus().via).toBe("manager");
  });
});

describe("a tailor run the panel starts while the runner cannot take it yet is queued", () => {
  /** A doctor run holds the runner for a moment, so the panel's request has to wait in the queue. */
  const busyWithDoctor = async () => {
    writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-doctor.md"), "# stub\n");
    r.configure({ stdout: resultJson(), sleepMs: 600 });
    expect((await startRun(r.cfg, "doctor", null)).ok).toBe(true);
  };

  it("is queued, takes one slot, and reports state running", async () => {
    await busyWithDoctor();
    const res = await handleExtRun(post("/api/ext/run", { job: JOB, confirm: true }), r.cfg);
    expect(res.status).toBe(202);
    const body = (await res.json()) as { ok: boolean; status: Record<string, unknown> };
    expect(body.status).toMatchObject({ state: "running", kind: "tailor", job: JOB }); // the extension never learns of the queue
    expect(Object.keys(body.status).sort()).toEqual(["cost_usd", "error", "job", "kind", "mode", "outcome", "started_at", "state", "via"]);
    expect(getRunStatus(JOB).state).toBe("queued");
    expect(readFileSync(ledgerFile(), "utf8")).toBe(`${dayKey(new Date())}\n`); // one slot, taken once
    const polled = (await (await handleExtRunStatus(post("/api/ext/run-status", {}), r.cfg)).json()) as { status: { state: string } };
    expect(polled.status.state).toBe("running");
    // the jobs poll's `run` object is the other way the panel learns the state: a queued run reads "running" there too (extension/README.md)
    const jobsPoll = (await (await handleJobs(new Request(`${BASE}/api/ext/jobs`, { method: "GET", headers: headers() }), r.cfg)).json()) as { run: { state: string; job: string } };
    expect(getRunStatus(JOB).state).toBe("queued");
    expect(jobsPoll.run).toMatchObject({ state: "running", job: JOB });
    await vi.waitFor(() => expect(getRunStatus(JOB).state).toMatch(/running|done|failed/), { timeout: 6000 });
    expect(readFileSync(ledgerFile(), "utf8")).toBe(`${dayKey(new Date())}\n`); // starting from the queue takes no second slot
    await settled();
  });

  it("gives the slot back when the queued entry is cancelled, and when it fails to start", async () => {
    await busyWithDoctor();
    expect((await handleExtRun(post("/api/ext/run", { job: JOB, confirm: true }), r.cfg)).status).toBe(202);
    expect(ledgerText()).toBe(`${dayKey(new Date())}\n`);
    expect(cancelRun({ job: JOB }).state).toBe("cancelled"); // removed from the queue
    expect(ledgerText()).toBe("");
    // a second request that fails at its turn: the job leaves pursue while it waits
    expect((await handleExtRun(post("/api/ext/run", { job: JOB, confirm: true }), r.cfg)).status).toBe(202);
    expect(ledgerText()).toBe(`${dayKey(new Date())}\n`);
    fakeJf(localData("applied"));
    resetDataCache();
    await vi.waitFor(() => expect(getRunStatus(JOB)).toMatchObject({ state: "failed", error: "could-not-start" }), { timeout: 6000 });
    expect(ledgerText()).toBe("");
  });

  it("run-cancel for a queued job removes it from the queue", async () => {
    await busyWithDoctor();
    await handleExtRun(post("/api/ext/run", { job: JOB, confirm: true }), r.cfg);
    expect(getRunStatus(JOB).state).toBe("queued");
    const res = await handleExtRunCancel(post("/api/ext/run-cancel", { job: JOB }), r.cfg);
    expect(res.status).toBe(200);
    expect(getRunStatus(JOB).state).toBe("cancelled");
    expect(ledgerText()).toBe("");
    await settled();
    expect(existsSync(path.join(r.dir, "jobs", `${JOB}.pid`))).toBe(false); // it never started
  });
});

describe("with several tailor runs active, the extension still sees one", () => {
  const OLDER = "2026-10-21-acme-vp";
  const NEWER = "2026-10-22-globex-cto";
  const MANAGER = "2026-10-23-initech-vp";
  const extGet = (urlPath: string) => new Request(`${BASE}${urlPath}`, { method: "GET", headers: headers() });
  const jobsRun = async () => ((await (await handleJobs(extGet("/api/ext/jobs"), r.cfg)).json()) as { run: Record<string, unknown> }).run;
  const runStatus = async () => ((await (await handleExtRunStatus(post("/api/ext/run-status", {}), r.cfg)).json()) as { status: Record<string, unknown> }).status;
  const setUp = async () => {
    fakeJf(localDataJobs([OLDER, NEWER, MANAGER].map((id) => ({ id }))));
    resetDataCache();
    r.configure({ stdoutEarly: streamOf([{ type: "system", subtype: "init", session_id: "s1" }]), stdout: resultJson(), sleepMs: 30_000 });
  };

  it("run-status and the jobs poll answer the one the extension started, not the newest run", async () => {
    await setUp();
    expect((await handleExtRun(post("/api/ext/run", { job: OLDER, confirm: true }), r.cfg)).status).toBe(202);
    expect((await startRun(r.cfg, "tailor", MANAGER)).ok).toBe(true); // newer, and the manager's
    expect(getRunStatus().job).toBe(MANAGER);
    expect(await runStatus()).toMatchObject({ job: OLDER, state: "running", via: "extension" });
    expect(await jobsRun()).toMatchObject({ job: OLDER, state: "running", via: "extension" });
    expect((await handleExtRun(post("/api/ext/run", { job: NEWER, confirm: true }), r.cfg)).status).toBe(202);
    expect(await runStatus()).toMatchObject({ job: NEWER }); // two of its own: the newest of them
    expect(await jobsRun()).toMatchObject({ job: NEWER });
  });

  it("a link run beside a draft is not the panel's business: it hides neither the draft while it works nor how it ended, and does not read as busy", async () => {
    await setUp();
    setJfRunner(async (args) => {
      if (args[0] !== "candidates") return { code: 0, stdout: args[0] === "local-data" ? localDataJobs([OLDER, NEWER].map((id) => ({ id }))) : "", stderr: "" };
      const run = "2026-10-26-find-00000001";
      mkdirSync(path.join(r.cfg.root, "tracker", "candidates", run), { recursive: true });
      return { code: 0, stdout: `${run}\n`, stderr: "" };
    });
    writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-find-jobs-headless.md"), "# stub\n");
    const link = () => startRun(r.cfg, "find-jobs", undefined, "manager", { mode: "link", job: NEWER });
    expect(await link()).toMatchObject({ ok: true });
    expect(await runStatus()).toMatchObject({ state: "idle" });
    expect(await jobsRun()).toMatchObject({ state: "idle" });
    cancelRun({ run_id: getRunStatus().run_id as string });
    await settled();
    expect((await startRun(r.cfg, "tailor", OLDER)).ok).toBe(true); // the manager's draft, so the panel sees it only as the newest run
    expect(await link()).toMatchObject({ ok: true });
    expect(await runStatus()).toMatchObject({ kind: "tailor", job: OLDER, state: "running" });
    cancelRun({ job: OLDER });
    await vi.waitFor(() => expect(getRunStatus(OLDER).state).toBe("cancelled"));
    expect(await runStatus()).toMatchObject({ kind: "tailor", job: OLDER, state: "cancelled" });
  });

  it("answers the newest run when the extension started none", async () => {
    await setUp();
    expect((await startRun(r.cfg, "tailor", OLDER)).ok).toBe(true);
    expect((await startRun(r.cfg, "tailor", MANAGER)).ok).toBe(true);
    expect(await runStatus()).toMatchObject({ job: MANAGER, via: "manager" });
    expect(await jobsRun()).toMatchObject({ job: MANAGER });
  });

  it("run-cancel for the older job stops that job's run and leaves the other", async () => {
    await setUp();
    await handleExtRun(post("/api/ext/run", { job: OLDER, confirm: true }), r.cfg);
    await handleExtRun(post("/api/ext/run", { job: NEWER, confirm: true }), r.cfg);
    const res = await handleExtRunCancel(post("/api/ext/run-cancel", { job: OLDER }), r.cfg);
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(getRunStatus(OLDER).state).toBe("cancelled"));
    expect(getRunStatus(NEWER).state).toBe("running");
  });

  it("the answers carry no steps, no run_id and no target", async () => {
    await setUp();
    await handleExtRun(post("/api/ext/run", { job: OLDER, confirm: true }), r.cfg);
    await vi.waitFor(() => expect(getRunStatus(OLDER).steps.length).toBeGreaterThan(0));
    for (const answer of [await runStatus(), await jobsRun()]) {
      for (const key of ["steps", "steps_dropped", "run_id", "entry_id", "target", "last_event_at", "tail", "queue_position"]) expect(Object.keys(answer), key).not.toContain(key);
    }
    expect(Object.keys(await runStatus()).sort()).toEqual(["cost_usd", "error", "job", "kind", "mode", "outcome", "started_at", "state", "via"]);
  });
});

describe("POST /api/ext/run-status", () => {
  it("asked about one job, answers for that job although another run has started since", async () => {
    const other = "2026-10-23-initech-vp";
    fakeJf(localDataJobs([JOB, other].map((id) => ({ id }))));
    resetDataCache();
    await handleExtRun(post("/api/ext/run", { job: JOB, confirm: true }), r.cfg);
    await settled();
    r.configure({ stdout: resultJson(), sleepMs: 30_000 });
    await handleExtRun(post("/api/ext/run", { job: other, confirm: true }), r.cfg);
    const ask = async (body: object) => ((await (await handleExtRunStatus(post("/api/ext/run-status", body), r.cfg)).json()) as { status: Record<string, unknown> }).status;
    expect(await ask({})).toMatchObject({ job: other, state: "running" });
    expect(await ask({ job: JOB })).toMatchObject({ job: JOB, state: "done" });
    expect((await handleExtRunStatus(post("/api/ext/run-status", { job: "../x" }), r.cfg)).status).toBe(400);
    cancelRun({ job: other });
    await settled();
  });

  it("says why a queued run never started, when there is a reason", () => {
    const status = { ...getRunStatus(), state: "failed" as const, kind: "tailor" as const, error: "could-not-start" as const };
    expect(extStatus({ ...status, refusal: "This job has no posting text." })).toMatchObject({ error: "could-not-start", refusal: "This job has no posting text." });
    expect(extStatus(status)).not.toHaveProperty("refusal");
  });

  it("returns only the structured status, never tail text, a path, a token, the repository path or a figure from the run's output", async () => {
    r.configure({ stdout: resultJson({ result: `Salary 250000 for token abcdefghijklmnopqrstuvwxyz0123456789 in ${r.cfg.repo}\nTAILOR_RESULT: ok` }) });
    await handleExtRun(post("/api/ext/run", { job: JOB, confirm: true }), r.cfg);
    await settled();
    const res = await handleExtRunStatus(post("/api/ext/run-status", {}), r.cfg);
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text) as { status: Record<string, unknown> };
    expect(Object.keys(body.status).sort()).toEqual(["cost_usd", "error", "job", "kind", "mode", "outcome", "started_at", "state", "via"]);
    expect(body.status).toMatchObject({ state: "done", outcome: "ok", via: "extension", cost_usd: 0.0123 });
    for (const secret of [UI_TOKEN, PAIR_TOKEN, r.cfg.pairTokenFile, "250000", "abcdefghijklmnopqrstuvwxyz0123456789", r.cfg.repo, "\"tail\""]) expect(text).not.toContain(secret);
  });

  it("is idle before any run, and rejects a body with keys it does not know", async () => {
    const idle = await handleExtRunStatus(post("/api/ext/run-status", {}), r.cfg);
    expect(((await idle.json()) as { status: { state: string } }).status.state).toBe("idle");
    expect((await handleExtRunStatus(post("/api/ext/run-status", { job: JOB, extra: 1 }), r.cfg)).status).toBe(400);
  });
});

describe("POST /api/ext/run-cancel", () => {
  it("cancels the active tailor run of the named job; a run of another job is left alone", async () => {
    r.configure({ stdout: resultJson(), sleepMs: 8000 });
    await handleExtRun(post("/api/ext/run", { job: JOB, confirm: true }), r.cfg);
    const other = await handleExtRunCancel(post("/api/ext/run-cancel", { job: "2026-10-21-nobody-here" }), r.cfg);
    expect(((await other.json()) as { status: { state: string } }).status.state).toBe("running");
    const res = await handleExtRunCancel(post("/api/ext/run-cancel", { job: JOB }), r.cfg);
    expect(res.status).toBe(200);
    await settled();
    expect(getRunStatus().state).toBe("cancelled");
  });

  it("nothing to cancel is not an error; bad bodies are 400", async () => {
    expect((await handleExtRunCancel(post("/api/ext/run-cancel", { job: JOB }), r.cfg)).status).toBe(200);
    for (const body of [{}, { job: "../x" }, { job: JOB, extra: 1 }]) expect((await handleExtRunCancel(post("/api/ext/run-cancel", body), r.cfg)).status).toBe(400);
  });
});

describe("POST /api/ext/approve", () => {
  it("runs Approve documents (the manager's tailor-finalize action, alias from the job's company) and answers only ok and validate", async () => {
    fakeJf(drafted());
    const res = await handleExtApprove(post("/api/ext/approve", { job: JOB, confirm: true }), r.cfg);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ ok: true, validate: 0 });
    expect(finalizeCalls).toEqual([["tailor-finalize", JOB, "--alias=Acme"]]);
    expect(text).not.toContain("TOKEN-SECRET");
  });

  it("refuses without confirm: true, with extra keys, and with a bad job id", async () => {
    fakeJf(drafted());
    expect((await handleExtApprove(post("/api/ext/approve", { job: JOB }), r.cfg)).status).toBe(400);
    expect(((await (await handleExtApprove(post("/api/ext/approve", { job: JOB, confirm: false }), r.cfg)).json()) as { code: string }).code).toBe("confirm-required");
    expect((await handleExtApprove(post("/api/ext/approve", { job: JOB, confirm: true, alias: "Evil" }), r.cfg)).status).toBe(400);
    expect((await handleExtApprove(post("/api/ext/approve", { job: "../x", confirm: true }), r.cfg)).status).toBe(400);
    expect(finalizeCalls).toEqual([]);
  });

  it("refuses a job that is not in pursue, a draft that is not complete, and an unknown job", async () => {
    fakeJf(localData("tailored", { materials: [...DRAFT_COMPLETE] }));
    expect((await handleExtApprove(post("/api/ext/approve", { job: JOB, confirm: true }), r.cfg)).status).toBe(422);
    resetDataCache();
    fakeJf(localData("pursue", { materials: ["jd.md", "resume.md"] }));
    const partial = await handleExtApprove(post("/api/ext/approve", { job: JOB, confirm: true }), r.cfg);
    expect(partial.status).toBe(422);
    expect(((await partial.json()) as { code: string }).code).toBe("draft-incomplete");
    resetDataCache();
    fakeJf(drafted());
    expect((await handleExtApprove(post("/api/ext/approve", { job: "2026-10-21-nobody-here", confirm: true }), r.cfg)).status).toBe(404);
    expect(finalizeCalls).toEqual([]);
  });

  it("is 409 while a Claude run is active (the write gate), and reports a failed finalize without jf text", async () => {
    fakeJf(drafted());
    r.configure({ stdout: resultJson(), sleepMs: 5000 });
    expect((await handleExtRun(post("/api/ext/run", { job: JOB, confirm: true }), r.cfg)).status).toBe(202);
    expect((await handleExtApprove(post("/api/ext/approve", { job: JOB, confirm: true }), r.cfg)).status).toBe(409);
    cancelRun();
    await settled();
    resetDataCache();
    fakeJf(drafted(), { code: 1, stdout: "", stderr: "guard: salary 250000 at /Users/someone/secret" });
    const failed = await handleExtApprove(post("/api/ext/approve", { job: JOB, confirm: true }), r.cfg);
    const text = await failed.text();
    expect(JSON.parse(text)).toMatchObject({ ok: false });
    expect(text).not.toContain("250000");
    expect(text).not.toContain("/Users/someone");
  });
});
