/**
 * The manager's three answer routes (`/api/answer`, `/api/answer/status`, `/api/answer/check`): the same bodies and answers as the panel's, behind the UI session
 * and its CSRF token, with no `confirm` and no daily limit (the owner's own page, like the manager's Generate button). A fake `jf` and a fake `claude`.
 */
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as answerRoute from "../app/api/answer/route";
import * as checkRoute from "../app/api/answer/check/route";
import * as statusRoute from "../app/api/answer/status/route";
import { handleAnswer, handleAnswerCheck, handleAnswerStatus } from "./answer-route";
import { JF_COMP_UNAVAILABLE, JF_NO_REQUEST } from "./answers";
import { csrfToken, uiCookieName } from "./auth";
import { resetDataCache } from "./data";
import { ANSWER_CHECK_LEDGER, ANSWER_LEDGER, EXT_RUN_LEDGER, dayKey, slotsUsed } from "./ext-ledger";
import { setJfRunner, type JfResult, type JfRunner } from "./jf";
import { handleRun, handleRunStatus } from "./run-route";
import { answerRun, cancelRun, resetRunnerForTests, runLogDir, setRunnerTestHooks } from "./runner";
import { JOB, answerJf, resultJson, rig, streamOf, waitFor, type Rig } from "./runner-test-support";
import { PORT, UI_TOKEN } from "./test-support";

const BASE = `http://127.0.0.1:${PORT}`;
const QUESTION = "Why this role at Brightwater Robotics?";
const init = { type: "system", subtype: "init", session_id: "s1" };
let r: Rig;
let calls: { args: string[]; stdin: string | undefined }[];
let reply: (args: readonly string[]) => JfResult;

const ok = (body: unknown): JfResult => ({ code: 0, stdout: JSON.stringify(body), stderr: "" });
const jfAnswer = (over: Record<string, unknown> = {}): JfResult => ok({ state: "ready", findings: [], text: "I built a team to 27.", max_chars: 600, own: false, ...over });
const creds = (cfg: Rig["cfg"]) => ({ host: `127.0.0.1:${PORT}`, origin: BASE, "content-type": "application/json", cookie: `${uiCookieName(PORT)}=${UI_TOKEN}`, "x-jf-csrf": csrfToken(cfg) });
const post = (urlPath: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${BASE}${urlPath}`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { ...creds(r.cfg), ...headers } });
const get = (urlPath: string) => new Request(`${BASE}${urlPath}`, { method: "GET", headers: { host: `127.0.0.1:${PORT}`, cookie: `${uiCookieName(PORT)}=${UI_TOKEN}` } });
const bodyOf = async (res: Response) => (await res.json()) as Record<string, any>;
const used = (ledger = ANSWER_LEDGER) => slotsUsed(r.cfg, dayKey(new Date()), ledger);

beforeEach(() => {
  resetRunnerForTests();
  resetDataCache();
  r = rig();
  calls = [];
  reply = () => jfAnswer();
  const base = answerJf({ jobs: [JOB] }).runner;
  const runner: JfRunner = async (args, opts) => {
    if (args[0] === "answer-status" || args[0] === "answer-edit") {
      calls.push({ args: [...args], stdin: opts?.stdin });
      return reply(args);
    }
    if (args[0] === "email-seeds") return { code: 0, stdout: "{}", stderr: "" };
    return base(args, opts);
  };
  setJfRunner(runner);
  writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-answer-headless.md"), "# stub\n");
  setRunnerTestHooks({ branch: async () => "jobs/2026-10-25-local" });
  Object.assign(process.env, { JF_ROOT: r.cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: String(PORT), JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: r.cfg.pairTokenFile, JF_LOCAL_REPO: r.cfg.repo });
  delete process.env.JF_EXT_ANSWERS_PER_DAY;
  r.configure({ stdoutEarly: streamOf([init]), stdout: resultJson({ result: "ANSWER_RESULT: ok" }), sleepMs: 30_000 });
});

afterEach(() => {
  cancelRun();
  resetRunnerForTests();
  setJfRunner(null);
  resetDataCache();
  vi.unstubAllGlobals();
  delete process.env.JF_CLAUDE_BIN;
});

type Handler = (req: Request, cfg: Rig["cfg"]) => Promise<Response>;
const ROUTES: [string, Handler, unknown][] = [
  ["/api/answer", handleAnswer, { job: JOB, question: QUESTION }],
  ["/api/answer/status", handleAnswerStatus, { job: JOB, n: 1 }],
  ["/api/answer/check", handleAnswerCheck, { job: JOB, n: 1, text: "Fixed." }],
];

describe("the gate: the UI session and its CSRF token", () => {
  it.each([["answer", answerRoute], ["status", statusRoute], ["check", checkRoute]] as const)("%s is a POST route only", (_name, route) => {
    expect(typeof route.POST).toBe("function");
    expect((route as Record<string, unknown>).GET).toBeUndefined();
  });

  it.each(ROUTES)("%s is a bare 403 without credentials, without the CSRF token, with a foreign Origin and with the pair token alone; nothing starts", async (urlPath, handler, body) => {
    const noCsrf = { ...creds(r.cfg) } as Record<string, string>;
    delete noCsrf["x-jf-csrf"];
    const variants: Request[] = [
      new Request(`${BASE}${urlPath}`, { method: "POST", body: JSON.stringify(body), headers: { host: `127.0.0.1:${PORT}` } }),
      new Request(`${BASE}${urlPath}`, { method: "POST", body: JSON.stringify(body), headers: noCsrf }),
      post(urlPath, body, { origin: "http://evil.example" }),
      post(urlPath, body, { cookie: "", "x-jf-pair-token": "pair-token-0123456789abcdefghijklmnop" }),
    ];
    for (const req of variants) expect((await handler(req, r.cfg)).status).toBe(403);
    expect(r.started()).toBe(false);
    expect(calls).toEqual([]);
    expect(used()).toBe(0);
  });
});

describe("POST /api/answer", () => {
  it("starts without a confirm and takes no slot of the daily limit, and answers like the panel's route", async () => {
    const res = await handleAnswer(post("/api/answer", { job: JOB, question: QUESTION }), r.cfg);
    expect(res.status).toBe(202);
    expect(await bodyOf(res)).toEqual({ ok: true, answer: { job: JOB, n: 1, state: "running", text: null, findings: [], error: null, max_chars: 600, own: false } });
    expect(used()).toBe(0);
    expect(used(EXT_RUN_LEDGER)).toBe(0);
    expect(existsSync(path.join(runLogDir(r.cfg), ANSWER_LEDGER))).toBe(false);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("is not stopped by a limit of 0 for the panel", async () => {
    process.env.JF_EXT_ANSWERS_PER_DAY = "0";
    expect((await handleAnswer(post("/api/answer", { job: JOB, question: QUESTION }), r.cfg)).status).toBe(202);
    delete process.env.JF_EXT_ANSWERS_PER_DAY;
  });

  it("refuses a `confirm` key (the page sends none), an unknown key, and a bad field, as ok:false with a sentence", async () => {
    for (const body of [{ job: JOB, question: QUESTION, confirm: true }, { job: JOB, question: QUESTION, extra: 1 }, { job: JOB, question: "" }, { job: "../x", question: QUESTION }, { job: JOB, question: QUESTION, max_chars: 5 }]) {
      const res = await handleAnswer(post("/api/answer", body), r.cfg);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await bodyOf(res)).toMatchObject({ ok: false, error: expect.any(String) });
    }
    expect((await handleAnswer(post("/api/answer", "{nope"), r.cfg)).status).toBe(400);
    expect(r.started()).toBe(false);
  });

  it("a job in a status that takes no answer is a 422, an unknown job a 404", async () => {
    setJfRunner(answerJf({ jobs: [JOB], statusOf: () => "found" }).runner);
    expect((await handleAnswer(post("/api/answer", { job: JOB, question: QUESTION }), r.cfg)).status).toBe(422);
    expect((await handleAnswer(post("/api/answer", { job: "2026-10-30-nobody-vp", question: QUESTION }), r.cfg)).status).toBe(404);
  });
});

describe("POST /api/answer/status and /api/answer/check", () => {
  it("status reads one answer and check re-checks an edit, with the same bodies and answers as the panel's routes", async () => {
    const status = await handleAnswerStatus(post("/api/answer/status", { job: JOB, n: 1 }), r.cfg);
    expect(status.status).toBe(200);
    expect(await bodyOf(status)).toEqual({ ok: true, answer: { job: JOB, n: 1, state: "ready", text: "I built a team to 27.", findings: [], error: null, max_chars: 600, own: false } });
    reply = () => jfAnswer({ text: "Fixed.", own: true });
    const check = await handleAnswerCheck(post("/api/answer/check", { job: JOB, n: 1, text: "Fixed, for Brightwater." }), r.cfg);
    expect((await bodyOf(check)).answer).toMatchObject({ state: "ready", text: "Fixed.", own: true });
    expect(calls.at(-1)).toEqual({ args: ["answer-edit", JOB, "1"], stdin: "Fixed, for Brightwater." });
    expect(used()).toBe(0);
  });

  it("a check from the manager's own page is never counted or stopped by the panel's check limit", async () => {
    process.env.JF_EXT_ANSWER_CHECKS_PER_DAY = "1";
    for (const text of ["a", "b", "c"]) expect((await handleAnswerCheck(post("/api/answer/check", { job: JOB, n: 1, text }), r.cfg)).status).toBe(200);
    process.env.JF_EXT_ANSWER_CHECKS_PER_DAY = "0";
    expect((await handleAnswerCheck(post("/api/answer/check", { job: JOB, n: 1, text: "d" }), r.cfg)).status).toBe(200);
    delete process.env.JF_EXT_ANSWER_CHECKS_PER_DAY;
    expect(used(ANSWER_CHECK_LEDGER)).toBe(0);
    expect(existsSync(path.join(runLogDir(r.cfg), ANSWER_CHECK_LEDGER))).toBe(false);
  });

  it("a poll of an unknown answer is a 404, a comp scan that could not run a fixed 502, and a check while running a 409 running", async () => {
    reply = () => ({ code: 2, stdout: "", stderr: `error: ${JF_NO_REQUEST}\n` });
    const missing = await handleAnswerStatus(post("/api/answer/status", { job: JOB, n: 4 }), r.cfg);
    expect(missing.status).toBe(404);
    expect(await bodyOf(missing)).toEqual({ ok: false, error: "no such answer" });
    reply = () => ({ code: 2, stdout: "", stderr: `error: ${JF_COMP_UNAVAILABLE}, so the draft was not checked or shown\n` });
    const comp = await handleAnswerStatus(post("/api/answer/status", { job: JOB, n: 1 }), r.cfg);
    expect(comp.status).toBe(502);
    expect(await bodyOf(comp)).toEqual({ ok: false, error: "The draft could not be checked." });
    await handleAnswer(post("/api/answer", { job: JOB, question: QUESTION }), r.cfg);
    await waitFor(() => answerRun(JOB, 1) !== null);
    const running = await handleAnswerCheck(post("/api/answer/check", { job: JOB, n: 1, text: "x" }), r.cfg);
    expect(running.status).toBe(409);
    expect(await bodyOf(running)).toMatchObject({ ok: false, code: "running" });
  });

  it("a bad number or text is a 400", async () => {
    expect((await handleAnswerStatus(post("/api/answer/status", { job: JOB, n: 0 }), r.cfg)).status).toBe(400);
    expect((await handleAnswerCheck(post("/api/answer/check", { job: JOB, n: 1, text: "" }), r.cfg)).status).toBe(400);
  });
});

describe("the answer kind has its own route", () => {
  it("POST /api/run with kind answer is a 400 and starts nothing", async () => {
    const res = await handleRun(post("/api/run", { kind: "answer", job: JOB }), r.cfg);
    expect(res.status).toBe(400);
    expect(await bodyOf(res)).toMatchObject({ ok: false });
    expect(r.started()).toBe(false);
    expect(calls).toEqual([]);
  });

  it("the run status route lists no availability for the answer kind and never a run of it", async () => {
    await handleAnswer(post("/api/answer", { job: JOB, question: QUESTION }), r.cfg);
    await waitFor(() => answerRun(JOB, 1) !== null);
    const body = await bodyOf(await handleRunStatus(get("/api/run/status"), r.cfg));
    expect(Object.keys(body.availability)).not.toContain("answer");
    expect(body.runs).toEqual([]);
    expect(body.status.state).toBe("idle");
  });
});
