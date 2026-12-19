/**
 * The panel's five form-plan routes (`/api/ext/form-plan`, `-status`, `-edit`, `-values`, `-cancel`): the same gate as every pair-gated route, a confirmed start behind the whole upload
 * gate under a daily limit of its own, edits that spend the answer-check ledger, and answers that carry the structured status only. A fake `jf` and a fake `claude`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as cancelRoute from "../app/api/ext/form-plan-cancel/route";
import * as editRoute from "../app/api/ext/form-plan-edit/route";
import * as startRoute from "../app/api/ext/form-plan/route";
import * as statusRoute from "../app/api/ext/form-plan-status/route";
import * as valuesRoute from "../app/api/ext/form-plan-values/route";
import { resetDataCache } from "./data";
import { handleExtFormPlan, handleExtFormPlanCancel, handleExtFormPlanEdit, handleExtFormPlanStatus, handleExtFormPlanValues } from "./ext-form-plan";
import { ANSWER_CHECK_LEDGER, ANSWER_LEDGER, EXT_RUN_LEDGER, FORM_PLAN_LEDGER, dayKey, reserveRun, setLedgerTestHooks, slotsUsed } from "./ext-ledger";
import { BASE, ctx, headers, post, useExtRunRig } from "./ext-run-support";
import { JF_FORM_PLAN_WITHHELD, MSG_UNREADABLE } from "./form-plans";
import { setJfRunner, type JfResult, type JfRunner } from "./jf";
import { resetLinkLiveCache } from "./link-live";
import { cancelFormPlanRun, formPlanRun, runLogDir, startRun } from "./runner";
import { JOB, formPlanJf, resultJson, streamOf, waitFor, type Rig } from "./runner-test-support";
import { PORT, UI_TOKEN } from "./test-support";

useExtRunRig();
let r: Rig;
let calls: { args: string[]; stdin: string | undefined }[];
let requests: { stdin: string | undefined; used: number | null }[];
let clears: string[][];
let dataCalls: number;
let reply: (args: readonly string[]) => JfResult;
let jobRow: (id: string) => Record<string, unknown>;
const JOB_B = "2026-10-22-globex-cto";
const JOB_C = "2026-10-23-initech-vp";
const TOKEN = "tok-0123456789abcdefghijklmnopqrstuv";
const init = { type: "system", subtype: "init", session_id: "s1" };
const FIELD = { id: "jf-1", label: "Why this role at Brightwater Robotics?", widget: "textarea", required: true };
const START = { job: JOB, url: "https://jobs.lever.co/acme/123/apply", ats: "lever", fields: [FIELD], slots: [{ id: "jf-2", label: "Resume", accept: ".pdf", has_file: false }], confirm: true };
const today = () => dayKey(new Date());
const used = (ledger = FORM_PLAN_LEDGER) => slotsUsed(r.cfg, today(), ledger);
const ledgerFile = (ledger = FORM_PLAN_LEDGER) => path.join(runLogDir(r.cfg), ledger);
const ok = (body: unknown): JfResult => ({ code: 0, stdout: JSON.stringify(body), stderr: "" });
const USER = { answers: {}, approvals: {}, choices: {} };
const planJson = (over: Record<string, unknown> = {}): JfResult =>
  ok({ state: "ready", rows: [{ id: "jf-1", action: "draft", draft: 1, reason: "a long answer" }], findings: [], drafts: { 1: { state: "ready", findings: [], text: "I built a team to 31.", own: false } }, user: USER, ...over });
const bodyOf = async (res: Response) => (await res.json()) as Record<string, any>;
const live = () => vi.fn(async (url: string) => ({ status: 200, headers: { get: () => (url.includes("resume.pdf") ? "application/pdf" : "text/html") } }));

/** The fake `jf`: `local-data` lists three tailored jobs (the upload gate reads them), `form-plan request` mints a number, the rest of `form-plan` is `reply`. */
function runnerFor(refuse?: { text: string; code?: number }): JfRunner {
  const base = formPlanJf({ jobs: [JOB, JOB_B, JOB_C], ...(refuse === undefined ? {} : { refuse: refuse.text, ...(refuse.code === undefined ? {} : { code: refuse.code }) }) }).runner;
  return async (args, opts) => {
    if (args[0] === "local-data") {
      dataCalls += 1;
      return ok({
        generated_at: "x", enums: { statuses: [], channels: [], apply_methods: [] }, site_url: "https://site.example", contacts: [], bank: [], candidates: [], ignored: [],
        jobs: [JOB, JOB_B, JOB_C].map(jobRow),
      });
    }
    if (args[0] === "form-plan" && args[1] === "request") requests.push({ stdin: opts?.stdin, used: used() });
    if (args[0] === "form-plan" && args[1] === "clear") clears.push([...args]);
    if (args[0] === "form-plan" && ["status", "edit", "resolve"].includes(args[1])) {
      calls.push({ args: [...args], stdin: opts?.stdin });
      return reply(args);
    }
    return base(args, opts);
  };
}

const useRunner = (refuse?: { text: string; code?: number }) => {
  setJfRunner(runnerFor(refuse));
  resetDataCache();
};

beforeEach(() => {
  r = ctx.r;
  calls = [];
  requests = [];
  clears = [];
  dataCalls = 0;
  reply = () => planJson();
  jobRow = (id) => ({ id, status: "tailored", company: "Acme", title: "VP", link_token: TOKEN, materials: [], record_missing: [], record_missing_no_cover: [] });
  for (const name of ["JF_EXT_FORM_PLANS_PER_DAY", "JF_EXT_ANSWER_CHECKS_PER_DAY", "JF_EXT_ANSWERS_PER_DAY"]) delete process.env[name];
  setLedgerTestHooks();
  resetLinkLiveCache();
  vi.stubGlobal("fetch", live());
  useRunner();
  writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-form-plan-headless.md"), "# stub\n");
  r.configure({ stdoutEarly: streamOf([init]), stdout: resultJson({ result: "FORM_PLAN_RESULT: ok" }), sleepMs: 30_000 });
});

type Handler = (req: Request, cfg: Rig["cfg"]) => Promise<Response>;
const ROUTES: [string, Handler, unknown][] = [
  ["/api/ext/form-plan", handleExtFormPlan, START],
  ["/api/ext/form-plan-status", handleExtFormPlanStatus, { job: JOB, n: 1 }],
  ["/api/ext/form-plan-edit", handleExtFormPlanEdit, { job: JOB, n: 1, kind: "answer", id: "jf-1", text: "Boston", confirm: true }],
  ["/api/ext/form-plan-values", handleExtFormPlanValues, { job: JOB, n: 1, confirm: true }],
  ["/api/ext/form-plan-cancel", handleExtFormPlanCancel, { job: JOB, n: 1 }],
];
const start = (over: Record<string, unknown> = {}) => handleExtFormPlan(post("/api/ext/form-plan", { ...START, ...over }), r.cfg);

describe("the five routes are POST and preflight only", () => {
  it.each([["form-plan", startRoute], ["form-plan-status", statusRoute], ["form-plan-edit", editRoute], ["form-plan-values", valuesRoute], ["form-plan-cancel", cancelRoute]] as const)("%s", (_name, route) => {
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
    for (const req of variants) expect((await handler(req, r.cfg)).status).toBe(403);
    expect(r.started()).toBe(false);
    expect(calls).toEqual([]);
    expect(requests).toEqual([]);
    expect(dataCalls).toBe(0);
    expect(existsSync(ledgerFile())).toBe(false);
    expect(existsSync(ledgerFile(ANSWER_CHECK_LEDGER))).toBe(false);
  });

  it.each(ROUTES)("%s answers a GET with 405 and a UI cookie in place of the pair token with 403", async (urlPath, handler, body) => {
    expect((await handler(new Request(`${BASE}${urlPath}`, { method: "GET", headers: headers() }), r.cfg)).status).toBe(405);
    expect((await handler(post(urlPath, body, { "x-jf-pair-token": "", origin: BASE, cookie: `jf_ui_${PORT}=${UI_TOKEN}` }), r.cfg)).status).toBe(403);
    expect(r.started()).toBe(false);
  });

  it.each(ROUTES)("%s refuses a body with a key it does not know, and one that is not JSON, and takes no slot", async (urlPath, handler, body) => {
    const unknown = await handler(post(urlPath, { ...(body as object), extra: 1 }), r.cfg);
    expect(unknown.status).toBe(400);
    expect(await bodyOf(unknown)).toEqual({ error: "request has an unknown key" });
    expect((await handler(post(urlPath, "{nope"), r.cfg)).status).toBe(400);
    expect(r.started()).toBe(false);
    expect(existsSync(ledgerFile())).toBe(false);
    expect(existsSync(ledgerFile(ANSWER_CHECK_LEDGER))).toBe(false);
  });
});

describe("POST /api/ext/form-plan", () => {
  it("answers 202 with a running FormPlanStatus, takes one slot of the form-plan ledger and none of the others, and hands jf the inventory on stdin", async () => {
    const res = await start();
    expect(res.status).toBe(202);
    expect(await bodyOf(res)).toEqual({ ok: true, plan: { n: 1, state: "running", rows: [], findings: [], drafts: {}, user: USER } });
    expect([used(), used(EXT_RUN_LEDGER), used(ANSWER_LEDGER), used(ANSWER_CHECK_LEDGER)]).toEqual([1, 0, 0, 0]);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(requests).toHaveLength(1);
    const inventory = JSON.parse(requests[0].stdin as string);
    expect(inventory).toMatchObject({ url: START.url, ats: "lever", slots: [{ id: "jf-2", label: "Resume" }] });
    expect(inventory.fields[0]).toMatchObject({ id: "jf-1", widget: "textarea", required: true });
  });

  it("start reserves slot before jf runs: the slot is already taken when `jf form-plan request` is asked", async () => {
    await start();
    expect(requests[0].used).toBe(1);
  });

  it("without confirm: true it is a 400 confirm-required, and no slot is used and nothing starts; a bad field is judged before the confirmation", async () => {
    for (const confirm of [undefined, false, "true", 1]) {
      const res = await start(confirm === undefined ? { confirm: undefined } : { confirm });
      expect(res.status).toBe(400);
      expect(await bodyOf(res)).toEqual({ ok: false, code: "confirm-required", error: "This needs your confirmation in the panel first." });
    }
    const bad = await start({ fields: [{ ...FIELD, widget: "slider" }], confirm: false });
    expect(bad.status).toBe(400);
    expect(await bodyOf(bad)).toEqual({ error: "field widget is not an allowed value" });
    expect(existsSync(ledgerFile())).toBe(false);
    expect(r.started()).toBe(false);
    expect(dataCalls).toBe(0);
  });

  it("start refuses LinkedIn url (422) before the tracker is read, a slot is taken or anything starts", async () => {
    const res = await start({ url: "https://www.linkedin.com/jobs/view/12345" });
    expect(res.status).toBe(422);
    expect((await bodyOf(res)).error).toMatch(/LinkedIn/);
    expect(dataCalls).toBe(0);
    expect(existsSync(ledgerFile())).toBe(false);
    expect(requests).toEqual([]);
    expect(r.started()).toBe(false);
  });

  it("start refuses job not tailored (409) and an unknown job (404), with no slot taken", async () => {
    jobRow = (id) => ({ id, status: "pursue", company: "Acme", title: "VP", link_token: null, materials: [], record_missing: [], record_missing_no_cover: [] });
    useRunner();
    const pursue = await start();
    expect(pursue.status).toBe(409);
    expect(await bodyOf(pursue)).toMatchObject({ ok: false, code: "not-tailored" });
    const unknown = await start({ job: "2026-10-30-nobody-vp" });
    expect(unknown.status).toBe(404);
    expect(await bodyOf(unknown)).toEqual({ ok: false, error: "job not found" });
    expect(existsSync(ledgerFile())).toBe(false);
    expect(requests).toEqual([]);
  });

  it("start refuses when the upload gate is closed (readiness, or the link not live), before any slot is reserved", async () => {
    jobRow = (id) => ({ id, status: "tailored", company: "Acme", title: "VP", link_token: TOKEN, materials: [], record_missing: [], record_missing_no_cover: ["resume PDF"] });
    useRunner();
    const notReady = await start();
    expect(notReady.status).toBe(409);
    expect(await bodyOf(notReady)).toMatchObject({ ok: false, code: "not-ready", missing: ["resume PDF"] });
    jobRow = (id) => ({ id, status: "tailored", company: "Acme", title: "VP", link_token: TOKEN, materials: [], record_missing: [], record_missing_no_cover: [] });
    useRunner();
    resetLinkLiveCache();
    vi.stubGlobal("fetch", vi.fn(async () => ({ status: 404, headers: { get: () => null } })));
    const noLink = await start();
    expect(noLink.status).toBe(409);
    expect(await bodyOf(noLink)).toMatchObject({ ok: false, code: "link-not-live" });
    expect(existsSync(ledgerFile())).toBe(false);
    expect(requests).toEqual([]);
    expect(r.started()).toBe(false);
  });

  it("JF_EXT_FORM_PLANS_PER_DAY=1 lets one start and answers the second 429 daily-cap", async () => {
    process.env.JF_EXT_FORM_PLANS_PER_DAY = "1";
    expect((await start()).status).toBe(202);
    const second = await start({ job: JOB_B });
    expect(second.status).toBe(429);
    expect(await bodyOf(second)).toMatchObject({ ok: false, code: "daily-cap" });
    expect(used()).toBe(1);
  });

  it("=0 is a 422 form-plans-disabled and a bad value a 422 form-plans-invalid; nothing starts and no ledger is made", async () => {
    process.env.JF_EXT_FORM_PLANS_PER_DAY = "0";
    const off = await start();
    expect(off.status).toBe(422);
    expect(await bodyOf(off)).toMatchObject({ ok: false, code: "form-plans-disabled" });
    process.env.JF_EXT_FORM_PLANS_PER_DAY = "lots";
    const bad = await start();
    expect(bad.status).toBe(422);
    expect(await bodyOf(bad)).toMatchObject({ ok: false, code: "form-plans-invalid" });
    expect(r.started()).toBe(false);
    expect(existsSync(ledgerFile())).toBe(false);
  });

  it("a ledger that cannot be written is a 422 ledger-unavailable, and jf is never asked", async () => {
    mkdirSync(ledgerFile(), { recursive: true }); // a directory where the ledger should be
    const res = await start();
    expect(res.status).toBe(422);
    expect(await bodyOf(res)).toMatchObject({ ok: false, code: "ledger-unavailable" });
    expect(requests).toEqual([]);
    expect(r.started()).toBe(false);
  });

  it("slot returned when run never starts: a request jf refuses (not the withheld one) gives it back", async () => {
    useRunner({ text: "the form has more than 150 fields" });
    const res = await start();
    expect(res.status).toBe(422);
    expect(await bodyOf(res)).toMatchObject({ ok: false });
    expect(used()).toBe(0);
    useRunner({ text: JF_FORM_PLAN_WITHHELD, code: 1 }); // the withheld sentence at another exit code is not the withheld refusal
    expect((await start()).status).toBe(422);
    expect(used()).toBe(0);
  });

  it("slot kept when a label is withheld (the whole form is refused): the same 422 as any refusal, and the slot stays used, so a guess at the figure is never free", async () => {
    useRunner({ text: JF_FORM_PLAN_WITHHELD });
    const first = await start();
    expect(first.status).toBe(422);
    expect(await bodyOf(first)).toEqual({ ok: false, error: `Claude could not be started: ${JF_FORM_PLAN_WITHHELD}.` });
    expect(used()).toBe(1);
    expect((await start()).status).toBe(422);
    expect(used()).toBe(2);
    process.env.JF_EXT_FORM_PLANS_PER_DAY = "2";
    expect((await start()).status).toBe(429);
    expect(used()).toBe(2);
    expect(r.started()).toBe(false);
  });

  it("the sentence `jf form-plan request` gives for a label or an id the mask would change (read from the Python source) keeps the slot too: every mask refusal is that one sentence", async () => {
    const source = readFileSync(path.join(import.meta.dirname, "..", "..", "jobfinder", "formplan_request.py"), "utf8");
    const sentence = /"withheld": "([^"]+)"/.exec(source)?.[1];
    expect(sentence).toBe(JF_FORM_PLAN_WITHHELD);
    useRunner({ text: sentence as string });
    expect((await start()).status).toBe(422);
    expect(used()).toBe(1);
  });

  it("slot kept when the run failed: a plan that started and then ended failed has used its slot", async () => {
    r.configure({ stdoutEarly: streamOf([init]), stdout: resultJson({ result: "FORM_PLAN_RESULT: failed" }), sleepMs: 50 });
    expect((await start()).status).toBe(202);
    await waitFor(() => formPlanRun(JOB, 1)?.state === "failed");
    expect(formPlanRun(JOB, 1)).toMatchObject({ state: "failed" });
    expect(used()).toBe(1);
  });

  it("a plan the runner queues keeps its slot, and a waiting plan that is cancelled keeps it too (a cancel is not a free probe), and its request folder is cleared", async () => {
    for (const job of [JOB, JOB_B]) expect((await start({ job })).status).toBe(202);
    const third = await start({ job: JOB_C });
    expect(third.status).toBe(202);
    expect((await bodyOf(third)).plan).toMatchObject({ n: 1, state: "queued" });
    expect(used()).toBe(3);
    expect(cancelFormPlanRun(JOB_C, 1)).toBe(true);
    expect(used()).toBe(3);
    await waitFor(() => clears.length === 1);
    expect(clears).toEqual([["form-plan", "clear", JOB_C, "1"]]);
    expect(cancelFormPlanRun(JOB_C, 1)).toBe(false);
    expect(used()).toBe(3);
  });

  it("second start while running 409 running, names the plan, and takes no slot", async () => {
    expect((await start()).status).toBe(202);
    const again = await start();
    expect(again.status).toBe(409);
    expect(await bodyOf(again)).toMatchObject({ ok: false, code: "running", n: 1 });
    expect(used()).toBe(1);
    expect(requests).toHaveLength(1);
  });

  it("three concurrent starts for one job: one 202, two 409 running, one slot, one request", async () => {
    const results = await Promise.all([start(), start(), start()]);
    expect(results.map((res) => res.status).sort()).toEqual([202, 409, 409]);
    expect(used()).toBe(1);
    expect(requests).toHaveLength(1);
  });

  it("after a plan was cancelled another may start for the job", async () => {
    expect((await start()).status).toBe(202);
    await waitFor(() => formPlanRun(JOB, 1) !== null);
    expect(cancelFormPlanRun(JOB, 1)).toBe(true);
    await waitFor(() => formPlanRun(JOB, 1)?.state === "cancelled");
    const next = await start();
    expect(next.status).toBe(202);
    expect((await bodyOf(next)).plan.n).toBe(2);
  });

  it("a job whose documents are being drafted is a 409 and the slot goes back", async () => {
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: true });
    const res = await start();
    expect(res.status).toBe(409);
    expect(used()).toBe(0);
  });

  it("the answer carries no log line and no path, and is not what the run poll or the job list report", async () => {
    const text = JSON.stringify(await bodyOf(await start()));
    expect(text).not.toContain(r.cfg.root);
    expect(text).not.toContain("tracker/");
    await waitFor(() => formPlanRun(JOB, 1) !== null);
    const { handleExtRunStatus } = await import("./ext-run");
    const status = await bodyOf(await handleExtRunStatus(post("/api/ext/run-status", {}), r.cfg));
    expect(status.status.state).toBe("idle");
    expect(status.status.kind).toBeNull();
  });
});

describe("POST /api/ext/form-plan-status", () => {
  const poll = (n = 1) => handleExtFormPlanStatus(post("/api/ext/form-plan-status", { job: JOB, n }), r.cfg);

  it("a checked plan is ready with its rows, and a poll takes no slot", async () => {
    const res = await poll();
    expect(res.status).toBe(200);
    expect(await bodyOf(res)).toMatchObject({ ok: true, plan: { n: 1, state: "ready", rows: [{ id: "jf-1", action: "draft", draft: 1 }], user: USER } });
    expect(calls).toEqual([{ args: ["form-plan", "status", JOB, "1"], stdin: undefined }]);
    expect(existsSync(ledgerFile())).toBe(false);
    expect(existsSync(ledgerFile(ANSWER_CHECK_LEDGER))).toBe(false);
  });

  it("status never carries value or path: a bank value, a proposal or a path in jf's answer does not come out", async () => {
    reply = () => planJson({ rows: [{ id: "jf-2", action: "bank", key: "home-city", reason: "r", value: "Ada Example", proposals: ["Ada Example"], path: `${r.cfg.root}/tracker/jobs/x` }], drafts: {}, path: r.cfg.root });
    const text = JSON.stringify(await bodyOf(await poll()));
    for (const leak of ["Ada Example", "proposals", r.cfg.root, "tracker/"]) expect(text).not.toContain(leak);
    expect(text).toContain("home-city");
  });

  it("held answers fixed sentence no text: a held plan has nothing in it, and one that carries text beside held is a fixed 502", async () => {
    reply = () => ok({ state: "held", rows: [], findings: [], drafts: {}, user: USER });
    expect((await bodyOf(await poll())).plan).toEqual({ n: 1, state: "held", rows: [], findings: [], drafts: {}, user: USER });
    reply = () => ok({ state: "held", rows: [{ id: "a", action: "ask", question: "I want 150000", reason: "r" }], findings: [], drafts: {}, user: USER });
    const res = await poll();
    expect(res.status).toBe(502);
    expect(await bodyOf(res)).toEqual({ ok: false, error: MSG_UNREADABLE });
  });

  it("a plan that is running or queued is the runner's word, with no jf call", async () => {
    await start();
    await waitFor(() => formPlanRun(JOB, 1) !== null);
    calls.length = 0;
    expect((await bodyOf(await poll())).plan).toMatchObject({ state: "running", rows: [] });
    expect(calls).toEqual([]);
  });

  it("none with no run in memory is failed; none after a cancel is cancelled", async () => {
    reply = () => planJson({ state: "none", rows: [], drafts: {} });
    expect((await bodyOf(await poll(7))).plan).toMatchObject({ n: 7, state: "failed" });
    await start();
    await waitFor(() => formPlanRun(JOB, 1) !== null);
    cancelFormPlanRun(JOB, 1);
    await waitFor(() => formPlanRun(JOB, 1)?.state === "cancelled");
    expect((await bodyOf(await poll(1))).plan.state).toBe("cancelled");
  });

  it("an unknown plan is a 404 and a number outside 1 to 99 a 400", async () => {
    reply = () => ({ code: 2, stdout: "", stderr: "error: request.json is missing or not readable\n" });
    const res = await poll(9);
    expect(res.status).toBe(404);
    expect(await bodyOf(res)).toEqual({ ok: false, error: "no such plan" });
    for (const n of [0, 100, 1.5, "1"]) expect((await handleExtFormPlanStatus(post("/api/ext/form-plan-status", { job: JOB, n }), r.cfg)).status, String(n)).toBe(400);
  });
});

describe("POST /api/ext/form-plan-edit", () => {
  const edit = (over: Record<string, unknown> = {}) =>
    handleExtFormPlanEdit(post("/api/ext/form-plan-edit", { job: JOB, n: 1, kind: "answer", id: "jf-1", text: "The Boston office", confirm: true, ...over }), r.cfg);
  const usedChecks = () => used(ANSWER_CHECK_LEDGER);

  it("an answer edit takes one slot of the check ledger BEFORE jf runs, sends the text on stdin and answers as a status", async () => {
    let slotWhenAsked: number | null = null;
    const base = runnerFor();
    setJfRunner(async (args, opts) => {
      if (args[1] === "edit") slotWhenAsked = usedChecks();
      return base(args, opts);
    });
    reply = () => planJson({ user: { answers: { "jf-1": "The Boston office" }, approvals: {}, choices: {} } });
    const res = await edit();
    expect(res.status).toBe(200);
    expect((await bodyOf(res)).plan.user.answers).toEqual({ "jf-1": "The Boston office" });
    expect(slotWhenAsked).toBe(1);
    expect(calls).toEqual([{ args: ["form-plan", "edit", JOB, "1"], stdin: JSON.stringify({ kind: "answer", id: "jf-1", text: "The Boston office" }) }]);
    expect(calls[0].args.join(" ")).not.toContain("Boston");
    expect([usedChecks(), used(), used(EXT_RUN_LEDGER), used(ANSWER_LEDGER)]).toEqual([1, 0, 0, 0]);
  });

  it("draft edit takes answer-check slot; answer edit takes one too (every text edit does); approve and choice take none", async () => {
    await edit({ kind: "draft", text: "Fixed." });
    expect(usedChecks()).toBe(1);
    await edit({ kind: "answer" });
    expect(usedChecks()).toBe(2);
    await edit({ kind: "approve", value: true, text: undefined });
    await edit({ kind: "choice", value: "claude", text: undefined });
    expect(usedChecks()).toBe(2);
    expect(calls.map((call) => JSON.parse(call.stdin as string).kind)).toEqual(["draft", "answer", "approve", "choice"]);
  });

  it("every text edit takes one slot and none is given back, whatever jf answers: ready, held or a refusal", async () => {
    await edit();
    reply = () => ok({ state: "held", rows: [], findings: [], drafts: {}, user: USER });
    await edit();
    reply = () => ({ code: 2, stdout: "", stderr: "error: the plan has no such row for that kind of edit\n" });
    expect((await edit()).status).toBe(422);
    expect(usedChecks()).toBe(3);
  });

  it("a held edit comes back held with no text, and at the limit a held answer is never returned: jf is not asked", async () => {
    process.env.JF_EXT_ANSWER_CHECKS_PER_DAY = "1";
    reply = () => ok({ state: "held", rows: [], findings: [], drafts: {}, user: USER });
    const held = await bodyOf(await edit({ text: "I want 150000" }));
    expect(held.plan).toEqual({ n: 1, state: "held", rows: [], findings: [], drafts: {}, user: USER });
    expect(JSON.stringify(held)).not.toContain("150000");
    const capped = await edit({ text: "I want 160000" });
    expect(capped.status).toBe(429);
    expect(await bodyOf(capped)).toMatchObject({ ok: false, code: "daily-cap" });
    expect(calls).toHaveLength(1);
  });

  it("a burst of N+5 concurrent text edits at a limit of N runs jf exactly N times", async () => {
    process.env.JF_EXT_ANSWER_CHECKS_PER_DAY = "4";
    const results = await Promise.all(Array.from({ length: 9 }, (_, i) => edit({ text: `guess ${i}` })));
    expect(results.filter((res) => res.status === 200)).toHaveLength(4);
    expect(results.filter((res) => res.status === 429)).toHaveLength(5);
    expect(calls).toHaveLength(4);
    expect(usedChecks()).toBe(4);
  });

  it("a limit of 0 or a bad value is a 422 like the other caps, an approval still goes through, and jf is not asked for text", async () => {
    process.env.JF_EXT_ANSWER_CHECKS_PER_DAY = "0";
    expect(await bodyOf(await edit())).toMatchObject({ ok: false, code: "answer-checks-disabled" });
    process.env.JF_EXT_ANSWER_CHECKS_PER_DAY = "many";
    expect(await bodyOf(await edit())).toMatchObject({ ok: false, code: "answer-checks-invalid" });
    expect(calls).toEqual([]);
    expect((await edit({ kind: "approve", value: true, text: undefined })).status).toBe(200);
  });

  it("a ledger that cannot be written is a 422 ledger-unavailable, and jf is not asked", async () => {
    setLedgerTestHooks({ append: () => { throw new Error("disk full"); } });
    const res = await edit();
    expect(res.status).toBe(422);
    expect(await bodyOf(res)).toMatchObject({ ok: false, code: "ledger-unavailable" });
    expect(calls).toEqual([]);
  });

  it("a body that is not valid takes no slot and asks nothing of jf: no confirm, empty or oversize text, a value on an answer", async () => {
    expect((await edit({ confirm: undefined })).status).toBe(400);
    for (const over of [{ text: "" }, { text: "x".repeat(2001) }, { kind: "draft", text: "x".repeat(4001) }, { value: true }, { kind: "approve", text: undefined, value: "yes" }, { kind: "nope" }]) {
      expect((await edit(over)).status, JSON.stringify(over)).toBe(400);
    }
    expect(usedChecks()).toBe(0);
    expect(calls).toEqual([]);
  });

  it("without confirm: true it is a 400 confirm-required", async () => {
    const res = await edit({ confirm: false });
    expect(res.status).toBe(400);
    expect(await bodyOf(res)).toMatchObject({ ok: false, code: "confirm-required" });
  });

  it("while the plan is running it is a 409 running, jf is not asked, and the slot of a text edit stays used", async () => {
    await start();
    await waitFor(() => formPlanRun(JOB, 1) !== null);
    const res = await edit();
    expect(res.status).toBe(409);
    expect(await bodyOf(res)).toMatchObject({ ok: false, code: "running" });
    expect(calls).toEqual([]);
    expect(usedChecks()).toBe(1);
  });
});

describe("POST /api/ext/form-plan-values", () => {
  const values = (over: Record<string, unknown> = {}) => handleExtFormPlanValues(post("/api/ext/form-plan-values", { job: JOB, n: 1, confirm: true, ...over }), r.cfg);
  const EXEC = { id: "jf-1", widget: "text", action: "bank", key: "name", value: "Ada Example", source: "bank" };

  it("returns the executable rows of a ready plan, no-store, and takes no slot", async () => {
    reply = () => ok({ rows: [EXEC] });
    const res = await values();
    expect(res.status).toBe(200);
    expect(await bodyOf(res)).toEqual({ ok: true, rows: [EXEC] });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(calls).toEqual([{ args: ["form-plan", "resolve", JOB, "1"], stdin: undefined }]);
    expect(existsSync(ledgerFile(ANSWER_CHECK_LEDGER))).toBe(false);
  });

  it("values requires upload gate: not tailored, records not ready or a link that is not live is a 409 and jf is never asked", async () => {
    jobRow = (id) => ({ id, status: "applied", company: "Acme", title: "VP", link_token: TOKEN, materials: [], record_missing: [], record_missing_no_cover: [] });
    useRunner();
    expect(await bodyOf(await values())).toMatchObject({ ok: false, code: "not-tailored" });
    jobRow = (id) => ({ id, status: "tailored", company: "Acme", title: "VP", link_token: TOKEN, materials: [], record_missing: [], record_missing_no_cover: ["resume PDF"] });
    useRunner();
    expect(await bodyOf(await values())).toMatchObject({ ok: false, code: "not-ready" });
    jobRow = (id) => ({ id, status: "tailored", company: "Acme", title: "VP", link_token: null, materials: [], record_missing: [], record_missing_no_cover: [] });
    useRunner();
    expect(await bodyOf(await values())).toMatchObject({ ok: false, code: "link-not-live" });
    expect((await values({ job: "2026-10-30-nobody-vp" })).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it("values refuses unless ready: a plan that is not ready is a 409 not-ready with none of its output", async () => {
    reply = () => ({ code: 1, stdout: JSON.stringify({ state: "needs-edits", rows: [{ id: "a", action: "ask", question: "Why?", reason: "r" }], findings: [], drafts: {}, user: USER }), stderr: "" });
    const res = await values();
    expect(res.status).toBe(409);
    const body = await bodyOf(res);
    expect(body).toMatchObject({ ok: false, code: "not-ready" });
    expect(JSON.stringify(body)).not.toContain("Why?");
  });

  it("without confirm: true it is a 400 confirm-required, and neither the gate nor jf is asked", async () => {
    const res = await values({ confirm: false });
    expect(res.status).toBe(400);
    expect(await bodyOf(res)).toMatchObject({ ok: false, code: "confirm-required" });
    expect(calls).toEqual([]);
    expect(dataCalls).toBe(0);
  });

  it("while the plan is running it is a 409 running", async () => {
    await start();
    await waitFor(() => formPlanRun(JOB, 1) !== null);
    calls.length = 0;
    expect(await bodyOf(await values())).toMatchObject({ ok: false, code: "running" });
    expect(calls).toEqual([]);
  });

  it("a row jf should never write (an upload name that is a path) is a fixed 502", async () => {
    reply = () => ok({ rows: [{ id: "f", widget: "file", action: "attach", file: "/tmp/Jordan-Example-Resume-Acme.pdf", source: "file" }] });
    const res = await values();
    expect(res.status).toBe(502);
    expect(await bodyOf(res)).toEqual({ ok: false, error: MSG_UNREADABLE });
  });
});

describe("POST /api/ext/form-plan-cancel", () => {
  const cancel = (job = JOB, n = 1) => handleExtFormPlanCancel(post("/api/ext/form-plan-cancel", { job, n }), r.cfg);

  it("cancel stops queued and running: a waiting plan leaves the list and keeps its slot (and its folder is cleared), a running one is stopped and keeps its slot", async () => {
    for (const job of [JOB, JOB_B]) await start({ job });
    expect((await start({ job: JOB_C })).status).toBe(202);
    expect(used()).toBe(3);
    expect(await bodyOf(await cancel(JOB_C))).toEqual({ ok: true });
    expect(formPlanRun(JOB_C, 1)).toMatchObject({ state: "cancelled" });
    expect(used()).toBe(3); // a refund here would make a cancel a free probe for the comp figure
    await waitFor(() => clears.length === 1);
    expect(clears).toEqual([["form-plan", "clear", JOB_C, "1"]]);
    await waitFor(() => formPlanRun(JOB, 1) !== null);
    expect(await bodyOf(await cancel(JOB))).toEqual({ ok: true });
    await waitFor(() => formPlanRun(JOB, 1)?.state === "cancelled");
    expect(formPlanRun(JOB, 1)).toMatchObject({ state: "cancelled" });
    expect(used()).toBe(3); // a run that was stopped keeps the slot it used
  });

  it("a plan that is not there is still ok, and a bad body is a 400", async () => {
    expect(await bodyOf(await cancel(JOB, 5))).toEqual({ ok: true });
    expect((await cancel(JOB, 0)).status).toBe(400);
  });
});
