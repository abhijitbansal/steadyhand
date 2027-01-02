/**
 * The panel's six apply-run routes (`/api/ext/apply-run`, `-status`, `-scan`, `-answer`, `-state`, `-cancel`) and the manager's own (`/api/apply-run`): the gates, what a start needs and
 * costs, and that no answer carries a value, a path or log text. A fake `jf` and a fake `claude`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as answerRoute from "../app/api/ext/apply-run-answer/route";
import * as cancelRoute from "../app/api/ext/apply-run-cancel/route";
import * as scanRoute from "../app/api/ext/apply-run-scan/route";
import * as stateRoute from "../app/api/ext/apply-run-state/route";
import * as statusRoute from "../app/api/ext/apply-run-status/route";
import * as startRoute from "../app/api/ext/apply-run/route";
import * as uiRoute from "../app/api/apply-run/route";
import { csrfToken, uiCookieName } from "./auth";
import { resetDataCache } from "./data";
import { handleApplyRun, handleExtApplyRun, handleExtApplyRunAnswer, handleExtApplyRunCancel, handleExtApplyRunScan, handleExtApplyRunState, handleExtApplyRunStatus } from "./ext-apply-run";
import { ANSWER_CHECK_LEDGER, APPLY_LEDGER, appliesPerDay, dayKey, reserveRun, setLedgerTestHooks, slotsUsed } from "./ext-ledger";
import { BASE, ctx, headers, post, useExtRunRig } from "./ext-run-support";
import { setJfRunner, type JfResult } from "./jf";
import { resetLinkLiveCache } from "./link-live";
import { applyRunStatus, runLogDir, stopApplyRun } from "./runner";
import { applyJf, applyStarted, type ApplyJf, JOB, resultJson, streamOf, waitFor, writeApplyState, type Rig } from "./runner-test-support";
import { PORT, UI_TOKEN } from "./test-support";

useExtRunRig();
const JOB_B = "2026-10-22-globex-cto";
const TOKEN = "tok-0123456789abcdefghijklmnopqrstuv";
const RESUME = "Jordan-Example-Resume-Acme.pdf";
const COVER = "Jordan-Example-Cover-Letter-Acme.txt";
const FORM = "https://job-boards.greenhouse.io/acme/jobs/1";
const FIELD = { id: "jf-1", label: "City", widget: "text", required: true, options: null, maxLength: null, context: null, cut: false };
const SCAN = { job: JOB, n: 1, page: 1, url: FORM, ats: "greenhouse", fields: [FIELD], slots: [{ id: "jf-9", label: "Resume", accept: ".pdf", hints: [], has_file: false }] };
const SECRET = "VALUE-THAT-MUST-NOT-LEAVE";
let r: Rig;
let jf: ApplyJf;
let row: (id: string) => Record<string, unknown>;
let reply: (sub: string, args: readonly string[]) => JfResult;
const ok = (body: unknown): JfResult => ({ code: 0, stdout: typeof body === "string" ? body : JSON.stringify(body), stderr: "" });
const refused = (sentence: string): JfResult => ({ code: 2, stdout: "", stderr: `error: ${sentence}\n` });
const bodyOf = async (res: Response) => (await res.json()) as Record<string, any>;
const today = () => dayKey(new Date());
const used = (ledger = APPLY_LEDGER) => slotsUsed(r.cfg, today(), ledger);
const sub = (name: string) => jf.calls.filter((call) => call.args[1] === name);
const QUESTION = { id: "jf-1", kind: "choice", label: "City", text: "Which city?", options: ["Boston", "Detroit"] };
const jfStatus = (over: Record<string, unknown> = {}) => ({
  n: 1, state: "working", reason: null, page: 1, rev: 1, scan: "scan-1", tab: 7, pending: null,
  rows: [{ id: "jf-1", label: "City", widget: "text", required: true, options: null, kind: "fill", why: "saved answer", key: "city", value: SECRET, texts: [SECRET], note: SECRET }],
  slots: [{ id: "jf-9", label: "Resume", file: `/Users/x/${RESUME}`, note: SECRET }], answers: { 1: SECRET }, ...over,
});

beforeEach(() => {
  r = ctx.r;
  row = (id) => ({
    id, status: "tailored", company: "Acme", title: "VP", link_token: TOKEN, materials: [RESUME, COVER, "jd.md"], record_missing: [], record_missing_no_cover: [], apply_url: null,
    urls: ["https://www.linkedin.com/jobs/view/1", `${FORM}#app`],
  });
  reply = (name) => (name === "status" ? ok(jfStatus()) : ok(""));
  for (const job of [JOB, JOB_B]) {
    mkdirSync(path.join(r.cfg.root, "tracker", "jobs", job), { recursive: true });
    writeFileSync(path.join(r.cfg.root, "tracker", "jobs", job, RESUME), "%PDF-1.7\n");
    writeFileSync(path.join(r.cfg.root, "tracker", "jobs", job, COVER), "Dear team\n");
  }
  jf = applyJf(r, { other: async (args) => (args[0] === "apply-run" ? reply(args[1], args) : ok("")) });
  setJfRunner(async (args, opts) => args[0] === "local-data"
    ? ok({ generated_at: "x", enums: { statuses: [], channels: [], apply_methods: [] }, site_url: "https://site.example", owner: { file_stem: "Jordan-Example" }, contacts: [], bank: [], candidates: [], ignored: [], jobs: [JOB, JOB_B].map((id) => row(id)) })
    : jf.runner(args, opts));
  resetDataCache();
  delete process.env.JF_EXT_APPLIES_PER_DAY;
  delete process.env.JF_EXT_ANSWER_CHECKS_PER_DAY;
  setLedgerTestHooks();
  resetLinkLiveCache();
  vi.stubGlobal("fetch", vi.fn(async (url: string) => ({ status: 200, headers: { get: () => (url.includes("resume.pdf") ? "application/pdf" : "text/html") } })));
  writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-apply-headless.md"), "# stub\n");
  r.configure({ stdoutEarly: streamOf([{ type: "system", subtype: "init" }]), stdout: resultJson({ result: "APPLY_RUN_RESULT: ok" }), sleepMs: 30_000 });
});

type Handler = (req: Request, cfg: Rig["cfg"]) => Promise<Response>;
const ROUTES: [string, Handler, Record<string, unknown>][] = [
  ["/api/ext/apply-run", handleExtApplyRun, { job: JOB, confirm: true }],
  ["/api/ext/apply-run-status", handleExtApplyRunStatus, {}],
  ["/api/ext/apply-run-scan", handleExtApplyRunScan, SCAN],
  ["/api/ext/apply-run-answer", handleExtApplyRunAnswer, { job: JOB, n: 1, k: 1, answers: [{ id: "jf-1", option: "Boston" }] }],
  ["/api/ext/apply-run-state", handleExtApplyRunState, { job: JOB, n: 1, state: "working", tab: 7, hold: "scan-1" }],
  ["/api/ext/apply-run-cancel", handleExtApplyRunCancel, { job: JOB, n: 1 }],
];
const NUMBERED = ROUTES.slice(2);
const call = (index: number, body: unknown) => ROUTES[index][1](post(ROUTES[index][0], body), r.cfg);
const start = (over: Record<string, unknown> = {}) => call(0, { job: JOB, confirm: true, ...over });
const status = async () => bodyOf(await call(1, {}));
const scan = (over: Record<string, unknown> = {}) => call(2, { ...SCAN, ...over });
const answer = (answers: unknown[], k: unknown = 1) => call(3, { job: JOB, n: 1, k, answers });
const setState = (body: Record<string, unknown>) => call(4, { job: JOB, n: 1, ...body });
async function started(): Promise<void> {
  expect((await start()).status).toBe(202);
  await waitFor(() => applyStarted(r, JOB, 1));
  writeApplyState(r, JOB, 1, { page: 1, scan: "scan-1" });
  writeFileSync(path.join(runLogDir(r.cfg), `apply-${JOB}-1.tab`), "");
}

describe("the gates", () => {
  it.each([["apply-run", startRoute], ["-status", statusRoute], ["-scan", scanRoute], ["-answer", answerRoute], ["-state", stateRoute], ["-cancel", cancelRoute]] as const)("%s is POST and preflight only", (_name, route) => {
    expect([typeof route.POST, typeof route.OPTIONS, (route as Record<string, unknown>).GET]).toEqual(["function", "function", undefined]);
  });

  it.each(ROUTES)("every route refuses a missing pair token, a foreign Origin, GET, an unknown key and a wrong run number: %s", async (urlPath, handler, body) => {
    const refusedHeaders: Record<string, string>[] = [{ "x-jf-pair-token": "" }, { "x-jf-pair-token": "wrong-wrong-wrong-wrong-wrong-wrong" }, { origin: "http://evil.example" }, { origin: BASE }, { host: "evil.example:4827" }];
    for (const over of refusedHeaders) {
      expect((await handler(post(urlPath, body, over), r.cfg)).status).toBe(403);
    }
    expect((await handler(new Request(`${BASE}${urlPath}`, { method: "GET", headers: headers() }), r.cfg)).status).toBe(405);
    const unknown = await handler(post(urlPath, { ...body, extra: 1 }), r.cfg);
    expect([unknown.status, await bodyOf(unknown)]).toEqual([400, { error: "request has an unknown key" }]);
    expect((await handler(post(urlPath, "{nope"), r.cfg)).status).toBe(400);
    expect([jf.calls, r.started(), used()]).toEqual([[], false, 0]);
  });

  it.each(NUMBERED)("%s takes the number of the run that is there, and no other", async (urlPath, handler, body) => {
    expect((await handler(post(urlPath, body), r.cfg)).status).toBe(409); // none yet
    await started();
    const before = jf.calls.length;
    for (const n of [0, 100, 1.5, "1", undefined]) expect((await handler(post(urlPath, { ...body, n }), r.cfg)).status, String(n)).toBe(400);
    for (const wrong of [{ n: 2 }, { job: JOB_B }]) {
      const res = await handler(post(urlPath, { ...body, ...wrong }), r.cfg);
      expect([res.status, (await bodyOf(res)).code]).toEqual([409, "no-run"]);
    }
    expect(jf.calls).toHaveLength(before);
    expect(applyRunStatus()).toMatchObject({ reason: null });
  });
});

describe("the start", () => {
  it("gives the run the form's address and the two released files, and answers with its number", async () => {
    const res = await start();
    expect([res.status, await bodyOf(res)]).toEqual([202, { ok: true, job: JOB, n: 1 }]);
    const folder = path.join(r.cfg.root, "tracker", "jobs", JOB);
    expect(JSON.parse(sub("new")[0].stdin as string)).toEqual({ urls: [FORM], files: [path.join(folder, RESUME), path.join(folder, COVER)] });
    expect(used()).toBe(1);
  });

  it("gives a Workday run its fixed entry address too", async () => {
    row = (id) => ({ id, status: "tailored", company: "Acme", title: "VP", link_token: TOKEN, materials: [RESUME], record_missing: [], record_missing_no_cover: [], urls: [], apply_url: "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/VP_R1/apply?src=x" });
    await start();
    expect(JSON.parse(sub("new")[0].stdin as string).urls).toEqual(["https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/VP_R1/apply?src=x", "https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Remote/VP_R1/apply/applyManually"]);
  });

  it("start runs the whole upload gate before it takes a day slot, and gives the slot back when nothing started", async () => {
    const base = row;
    const gates: [Record<string, unknown>, string][] = [[{ record_missing_no_cover: ["resume.md"] }, "not-ready"], [{ link_token: null }, "link-not-live"], [{ materials: ["jd.md"] }, "not-ready"]];
    for (const [change, code] of gates) {
      row = (id) => ({ ...base(id), ...change });
      resetDataCache();
      const res = await start();
      expect([res.status, (await bodyOf(res)).code]).toEqual([409, code]);
    }
    row = base;
    resetDataCache();
    writeFileSync(path.join(r.cfg.root, "tracker", "jobs", JOB, RESUME), "not a pdf");
    expect((await start()).status).toBe(409);
    writeFileSync(path.join(r.cfg.root, "tracker", "jobs", JOB, RESUME), "%PDF-1.7\n");
    expect(existsSync(path.join(runLogDir(r.cfg), APPLY_LEDGER))).toBe(false);
    writeFileSync(path.join(r.cfg.repo, ".claude", "runner-settings.json"), "{}"); // now the gate is clear, and the runner refuses
    const res = await start();
    expect([res.status, used(), r.started()]).toEqual([422, 0, false]);
  });

  it("a LinkedIn link, an untailored job and a second run are refused with their own sentences", async () => {
    const base = row;
    const said = async (change: Record<string, unknown>) => {
      row = (id) => ({ ...base(id), ...change });
      resetDataCache();
      const res = await start();
      const body = await bodyOf(res);
      return [res.status, body.code, body.error];
    };
    expect(await said({ apply_url: "https://www.linkedin.com/jobs/view/1" })).toEqual([422, "linkedin", expect.stringContaining("LinkedIn")]);
    expect(await said({ urls: ["https://www.linkedin.com/jobs/view/1"] })).toEqual([422, "linkedin", expect.stringContaining("LinkedIn")]);
    expect(await said({ urls: [] })).toEqual([422, "no-link", expect.stringContaining("application link")]);
    expect(await said({ apply_url: "http://careers.acme.example/1" })).toEqual([422, "no-link", expect.stringContaining("https")]);
    expect(await said({ status: "pursue" })).toEqual([409, "not-tailored", expect.stringContaining("not tailored")]);
    expect(used()).toBe(0);
    expect((await said({}))[0]).toBe(202);
    expect(await said({})).toEqual([409, "running", "Claude is already filling an application; finish or stop that one first."]);
    expect(used()).toBe(1);
  });

  it("needs confirm: true, and keeps to the day's limit: 10 by default, at most 50, off at 0 or a bad value", async () => {
    expect([appliesPerDay({}), appliesPerDay({ JF_EXT_APPLIES_PER_DAY: "999" }), appliesPerDay({ JF_EXT_APPLIES_PER_DAY: "x" })]).toEqual([{ limit: 10, invalid: false }, { limit: 50, invalid: false }, { limit: 0, invalid: true }]);
    for (const confirm of [undefined, false, "true"]) expect((await bodyOf(await start({ confirm }))).code).toBe("confirm-required");
    for (const [value, code] of [["0", "applies-disabled"], ["-1", "applies-invalid"]]) {
      process.env.JF_EXT_APPLIES_PER_DAY = value;
      expect((await bodyOf(await start())).code).toBe(code);
    }
    process.env.JF_EXT_APPLIES_PER_DAY = "1";
    reserveRun(r.cfg, today(), 5, APPLY_LEDGER);
    const full = await start();
    expect([full.status, (await bodyOf(full)).code]).toEqual([429, "daily-cap"]);
    setLedgerTestHooks({ append: () => { throw new Error("disk full"); } });
    process.env.JF_EXT_APPLIES_PER_DAY = "5";
    expect((await bodyOf(await start())).code).toBe("ledger-unavailable");
    expect([r.started(), sub("new")]).toEqual([false, []]);
  });
});

describe("the status", () => {
  it("status answers hold labels, kinds and states, and no value, path or log text", async () => {
    expect(await status()).toEqual({ ok: true, run: null });
    await started();
    const pending = { kind: "ask", k: 1, questions: [{ ...QUESTION, answer: SECRET }], note: SECRET };
    writeApplyState(r, JOB, 1, { pending: { kind: "ask", k: 1 } });
    reply = () => ok(jfStatus({ pending }));
    const body = await status();
    expect(body).toEqual({
      ok: true,
      run: {
        job: JOB, n: 1, state: "waiting", reason: null, started_at: expect.any(String),
        form: {
          page: 1, scan: "scan-1", tab: 7, pending: { kind: "ask", k: 1, questions: [QUESTION] },
          rows: [{ id: "jf-1", label: "City", widget: "text", required: true, options: null, kind: "fill", why: "saved answer", key: "city" }], slots: [{ id: "jf-9", label: "Resume", file: RESUME }],
        },
      },
    });
    expect(JSON.stringify(body)).not.toMatch(new RegExp(`${SECRET}|/Users|${r.cfg.root}|jf-local`));
  });

  it("asks jf again only when the run's state changed, and says so when jf cannot tell", async () => {
    await started();
    await status();
    await status();
    expect(sub("status")).toHaveLength(1);
    writeApplyState(r, JOB, 1, { scan: "scan-2", rev: 2 });
    reply = () => ({ code: 2, stdout: "", stderr: "error: /Users/x/secret is not readable\n" });
    const body = await status();
    expect(body.run).toMatchObject({ state: "working", form: null });
    expect(JSON.stringify(body)).not.toContain("/Users");
    reply = () => ok(jfStatus());
    expect((await status()).run.form).not.toBeNull(); // a failure is not remembered
  });
});

describe("a scan", () => {
  it("hands the page to jf with its number and the keys jf knows, and answers with what jf made of it", async () => {
    await started();
    const res = await scan({ fields: [{ ...FIELD, cut: true }] });
    expect([res.status, (await bodyOf(res)).run.form.scan]).toEqual([200, "scan-1"]);
    const [asked] = sub("request");
    expect(asked.args).toEqual(["apply-run", "request", JOB, "1", "--state-dir", runLogDir(r.cfg), "--page", "1"]);
    expect(JSON.parse(asked.stdin as string)).toEqual({ url: FORM, ats: "greenhouse", fields: [{ ...FIELD, cut: true }], slots: SCAN.slots });
    for (const bad of [{ page: 0 }, { page: 11 }, { fields: [], slots: [] }, { fields: [{ ...FIELD, html: "x" }] }, { fields: [{ ...FIELD, cut: 1 }] }]) expect((await scan(bad)).status, JSON.stringify(bad)).toBe(400);
  });

  it("scan refuses a page on another site than the run's", async () => {
    await started();
    for (const url of ["https://evil.example/acme/jobs/1", "https://job-boards.greenhouse.io.evil.example/", "https://boards.greenhouse.io/acme/jobs/1", "http://job-boards.greenhouse.io/acme/jobs/1"]) {
      const res = await scan({ url });
      expect([res.status, (await bodyOf(res)).code], url).toEqual([409, "other-site"]);
    }
    expect((await scan({ url: "https://www.linkedin.com/jobs/view/1" })).status).toBe(422);
    expect(sub("request")).toEqual([]);
    expect((await scan({ url: `${FORM}/page-2?x=1` })).status).toBe(200);
  });

  it("a page that shows the pay figure ends the run: each look at it costs a start", async () => {
    await started();
    reply = (name) => (name === "request" ? refused("the page holds text that may not be written for a run; it was not sorted") : ok(jfStatus()));
    const res = await scan();
    expect([res.status, (await bodyOf(res)).code]).toEqual([409, "pay-shown"]);
    await waitFor(() => applyRunStatus()?.state === "ended");
    expect(applyRunStatus()).toMatchObject({ reason: "pay-shown" });
  });

  it("passes on a sentence of jf's that is known, and nothing else", async () => {
    await started();
    reply = () => refused("the page number must be the current page or the one after it");
    expect(await bodyOf(await scan())).toEqual({ ok: false, error: "the page number must be the current page or the one after it" });
    reply = () => refused("[Errno 2] No such file: '/Users/x/form-1.json'");
    const res = await scan();
    expect([res.status, JSON.stringify(await bodyOf(res))]).toEqual([502, expect.not.stringContaining("/Users")]);
  });
});

describe("an answer", () => {
  it("goes to jf on stdin; each typed text takes one answer check, an option or a skip none", async () => {
    await started();
    expect(await bodyOf(await answer([{ id: "jf-1", option: "Boston" }, { id: "jf-2", skip: true }]))).toMatchObject({ ok: true });
    expect(used(ANSWER_CHECK_LEDGER)).toBe(0);
    await answer([{ id: "jf-1", text: "Boston" }, { id: "jf-2", text: "Detroit" }]);
    expect(used(ANSWER_CHECK_LEDGER)).toBe(2);
    expect(sub("answer")[1]).toMatchObject({ args: ["apply-run", "answer", JOB, "1", "--state-dir", runLogDir(r.cfg)], stdin: JSON.stringify({ k: 1, answers: [{ id: "jf-1", text: "Boston" }, { id: "jf-2", text: "Detroit" }] }) });
    process.env.JF_EXT_ANSWER_CHECKS_PER_DAY = "3";
    const full = await answer([{ id: "jf-1", text: "a" }, { id: "jf-2", text: "b" }]);
    expect([full.status, (await bodyOf(full)).code, used(ANSWER_CHECK_LEDGER)]).toEqual([429, "daily-cap", 2]); // all or none
    expect(sub("answer")).toHaveLength(2);
  });

  it("is refused when it is not one answer per question, and never repeats what was typed", async () => {
    await started();
    const long = "x".repeat(5001);
    for (const answers of [[], [{ id: "jf-1" }], [{ id: "jf-1", text: "a", option: "b" }], [{ id: "jf-1", skip: false }], [{ id: "jf-1", text: " " }], [{ id: "jf-1", text: long }], [{ id: "jf-1", yours: true }], [{ id: "jf-1", skip: true }, { id: "jf-1", skip: true }], Array.from({ length: 11 }, (_, i) => ({ id: `jf-${i}`, skip: true }))]) {
      expect((await answer(answers)).status, JSON.stringify(answers).slice(0, 80)).toBe(400);
    }
    for (const k of [0, 21, "1"]) expect((await answer([{ id: "jf-1", skip: true }], k)).status).toBe(400);
    expect(sub("answer")).toEqual([]);
    reply = (name) => (name === "answer" ? refused("the answer does not fit the question that is open") : ok(jfStatus()));
    const res = await answer([{ id: "jf-1", text: SECRET }]);
    expect([res.status, await bodyOf(res)]).toEqual([409, { ok: false, error: "the answer does not fit the question that is open" }]);
  });
});

describe("the state", () => {
  it("sets the tab and the state through jf, then takes the hold report for the scan it names", async () => {
    await started();
    expect(await bodyOf(await setState({ state: "working", tab: 7, hold: "scan-1" }))).toEqual({ ok: true, held: true });
    expect(sub("set-state")[0].args).toEqual(["apply-run", "set-state", JOB, "1", "working", "--state-dir", runLogDir(r.cfg), "--tab", "7"]);
    expect(readFileSync(path.join(runLogDir(r.cfg), `apply-${JOB}-1.hold`), "utf8")).toBe("scan-1");
    expect(await bodyOf(await setState({ hold: "scan-0" }))).toEqual({ ok: true, held: false });
    expect(await bodyOf(await setState({ hold: "scan-1" }))).toEqual({ ok: true, held: true });
    expect(await bodyOf(await setState({ hold: null }))).toEqual({ ok: true, held: false });
    expect(sub("set-state")).toHaveLength(1); // a plain report starts no process
  });

  it("a pause is answered only once it is written, and leaves no hold report", async () => {
    await started();
    await setState({ hold: "scan-1" });
    expect(await bodyOf(await setState({ state: "paused", hold: "scan-1" }))).toEqual({ ok: true, held: false });
    expect([applyRunStatus()?.state, existsSync(path.join(runLogDir(r.cfg), `apply-${JOB}-1.hold`))]).toEqual(["paused", false]);
  });

  it("does not end a run, and refuses a tab without a state and a report that is not a scan's name", async () => {
    await started();
    for (const body of [{}, { state: "ended" }, { state: "x" }, { tab: 7 }, { state: "working", tab: 0 }, { state: "working", tab: "7" }, { hold: true }, { hold: "a b" }, { hold: "x".repeat(65) }]) {
      expect((await setState(body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(sub("set-state")).toEqual([]);
  });
});

describe("the end", () => {
  it("Stop ends the run with the reason the panel gives; once ended, every later report says so", async () => {
    await started();
    expect((await call(5, { job: JOB, n: 1, reason: "made up" })).status).toBe(400);
    expect(await bodyOf(await call(5, { job: JOB, n: 1, reason: "tab-closed" }))).toEqual({ ok: true });
    await waitFor(() => applyRunStatus()?.state === "ended");
    expect((await status()).run).toMatchObject({ state: "ended", reason: "tab-closed" });
    expect(await bodyOf(await call(5, { job: JOB, n: 1 }))).toEqual({ ok: true }); // a second press is not an error
    for (const late of [await scan(), await answer([{ id: "jf-1", skip: true }]), await setState({ hold: "scan-1" })]) expect([late.status, (await bodyOf(late)).code]).toEqual([409, "no-run"]);
  });
});

describe("the manager's own route", () => {
  const ui = (method: string, body?: unknown, over: Record<string, string> = {}) => new Request(`${BASE}/api/apply-run`, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { host: `127.0.0.1:${PORT}`, origin: BASE, "content-type": "application/json", cookie: `${uiCookieName(PORT)}=${UI_TOKEN}`, "x-jf-csrf": csrfToken(r.cfg), ...over },
  });

  it("the manager's own route gives progress and Stop, and takes no answer", async () => {
    expect([typeof uiRoute.GET, typeof uiRoute.POST]).toEqual(["function", "function"]);
    expect(await bodyOf(await handleApplyRun(ui("GET"), r.cfg))).toEqual({ ok: true, run: null });
    await started();
    writeApplyState(r, JOB, 1, { pending: { kind: "ask", k: 1 } });
    reply = () => ok(jfStatus({ pending: { kind: "ask", k: 1, questions: [QUESTION, { ...QUESTION, id: "jf-2" }] } }));
    const body = await bodyOf(await handleApplyRun(ui("GET"), r.cfg));
    expect(body.run).toEqual({ job: JOB, n: 1, state: "waiting", reason: null, started_at: expect.any(String), page: 1, questions: 1, open: 2, steps: expect.any(Array) });
    for (const wrong of [{ job: JOB, stop: true, answers: [] }, { job: JOB, k: 1, answers: [] }, { job: JOB }, { job: JOB, stop: "true" }, { stop: true }]) expect((await handleApplyRun(ui("POST", wrong), r.cfg)).status, JSON.stringify(wrong)).toBe(400);
    expect((await handleApplyRun(ui("POST", { job: JOB_B, stop: true }), r.cfg)).status).toBe(409);
    expect(applyRunStatus()).toMatchObject({ reason: null });
    expect(await bodyOf(await handleApplyRun(ui("POST", { job: JOB, stop: true }), r.cfg))).toEqual({ ok: true });
    await waitFor(() => applyRunStatus()?.state === "ended");
    expect(applyRunStatus()).toMatchObject({ reason: "stopped" });
  });

  it("needs the manager's own session: no pair token, foreign Origin or missing CSRF opens it", async () => {
    for (const req of [ui("GET", undefined, { cookie: "" }), ui("POST", { job: JOB, stop: true }, { "x-jf-csrf": "" }), ui("POST", { job: JOB, stop: true }, { origin: "http://evil.example" }), post("/api/apply-run", { job: JOB, stop: true })]) {
      expect((await handleApplyRun(req, r.cfg)).status).toBe(403);
    }
  });
});

it("a run that is stopped while it starts gives its slot back", async () => {
  const inner = jf.runner;
  jf.runner = async (args, opts) => {
    if (args[1] === "new") void stopApplyRun("stopped");
    return inner(args, opts);
  };
  const res = await start();
  expect([res.status, used(), r.started()]).toEqual([409, 0, false]);
});
