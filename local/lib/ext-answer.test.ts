/**
 * The panel's three answer routes (`/api/ext/answer`, `/answer-status`, `/answer-check`): the same gate as every pair-gated route, a confirmed start under a daily limit of
 * their own, and answers that carry the structured status only. A fake `jf` and a fake `claude`.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import * as answerRoute from "../app/api/ext/answer/route";
import * as checkRoute from "../app/api/ext/answer-check/route";
import * as statusRoute from "../app/api/ext/answer-status/route";
import { JF_COMP_UNAVAILABLE, JF_NO_REQUEST, JF_QUESTION_WITHHELD } from "./answers";
import { handleJobs } from "./ext";
import { handleExtAnswer, handleExtAnswerCheck, handleExtAnswerStatus } from "./ext-answer";
import { ANSWER_CHECK_LEDGER, ANSWER_LEDGER, EXT_RUN_LEDGER, dayKey, reserveRun, setLedgerTestHooks, slotsUsed } from "./ext-ledger";
import { handleExtRunStatus } from "./ext-run";
import { BASE, ctx, headers, post, useExtRunRig } from "./ext-run-support";
import { setJfRunner, type JfResult, type JfRunner } from "./jf";
import { answerRun, cancelAnswerRun, runLogDir } from "./runner";
import { JOB, answerJf, resultJson, streamOf, waitFor, type Rig } from "./runner-test-support";
import { PORT, UI_TOKEN } from "./test-support";

useExtRunRig();
let r: Rig;
let calls: { args: string[]; stdin: string | undefined }[];
let reply: (args: readonly string[]) => JfResult;
const JOB_B = "2026-10-22-globex-cto";
const JOB_C = "2026-10-23-initech-vp";
const init = { type: "system", subtype: "init", session_id: "s1" };
const QUESTION = "Why this role at Brightwater Robotics?";
const START = { job: JOB, question: QUESTION, confirm: true };
const today = () => dayKey(new Date());
const used = (ledger = ANSWER_LEDGER) => slotsUsed(r.cfg, today(), ledger);
const ok = (body: unknown): JfResult => ({ code: 0, stdout: JSON.stringify(body), stderr: "" });
const jfAnswer = (over: Record<string, unknown> = {}): JfResult => ok({ state: "ready", findings: [], text: "I built a team to 27.", max_chars: 600, own: false, ...over });
const bodyOf = async (res: Response) => (await res.json()) as Record<string, any>;

const jfFor = (statusOf: (job: string) => string = () => "pursue", refuse?: string): JfRunner => {
  const base = answerJf({ jobs: [JOB, JOB_B, JOB_C], statusOf, ...(refuse === undefined ? {} : { refuse }) }).runner;
  return async (args, opts) => {
    if (args[0] === "answer-status" || args[0] === "answer-edit") {
      calls.push({ args: [...args], stdin: opts?.stdin });
      return reply(args);
    }
    return base(args, opts);
  };
};

beforeEach(() => {
  r = ctx.r;
  calls = [];
  reply = () => jfAnswer();
  delete process.env.JF_EXT_ANSWERS_PER_DAY;
  delete process.env.JF_EXT_ANSWER_CHECKS_PER_DAY;
  setLedgerTestHooks();
  setJfRunner(jfFor());
  writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-answer-headless.md"), "# stub\n");
  r.configure({ stdoutEarly: streamOf([init]), stdout: resultJson({ result: "ANSWER_RESULT: ok" }), sleepMs: 30_000 });
});

type Handler = (req: Request, cfg: Rig["cfg"]) => Promise<Response>;
const ROUTES: [string, Handler, unknown][] = [
  ["/api/ext/answer", handleExtAnswer, START],
  ["/api/ext/answer-status", handleExtAnswerStatus, { job: JOB, n: 1 }],
  ["/api/ext/answer-check", handleExtAnswerCheck, { job: JOB, n: 1, text: "Fixed." }],
];

describe("the three routes are POST and preflight only", () => {
  it.each([["answer", answerRoute], ["answer-status", statusRoute], ["answer-check", checkRoute]] as const)("%s", (_name, route) => {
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
    expect(used()).toBe(0);
  });

  it.each(ROUTES)("%s answers a GET with 405 and a UI cookie in place of the pair token with 403", async (urlPath, handler, body) => {
    expect((await handler(new Request(`${BASE}${urlPath}`, { method: "GET", headers: headers() }), r.cfg)).status).toBe(405);
    expect((await handler(post(urlPath, body, { "x-jf-pair-token": "", origin: BASE, cookie: `jf_ui_${PORT}=${UI_TOKEN}` }), r.cfg)).status).toBe(403);
    expect(r.started()).toBe(false);
  });

  it.each(ROUTES)("%s refuses a body with a key it does not know, and one that is not JSON", async (urlPath, handler, body) => {
    const unknown = await handler(post(urlPath, { ...(body as object), extra: 1 }), r.cfg);
    expect(unknown.status).toBe(400);
    expect(await bodyOf(unknown)).toEqual({ error: "request has an unknown key" });
    expect((await handler(post(urlPath, "{nope"), r.cfg)).status).toBe(400);
    expect(r.started()).toBe(false);
    expect(used()).toBe(0);
  });
});

describe("POST /api/ext/answer", () => {
  it("answers 202 with a running AnswerStatus, takes one slot of the answers ledger and none of the runs ledger", async () => {
    const res = await handleExtAnswer(post("/api/ext/answer", START), r.cfg);
    expect(res.status).toBe(202);
    expect(await bodyOf(res)).toEqual({ ok: true, answer: { job: JOB, n: 1, state: "running", text: null, findings: [], error: null, max_chars: 600, own: false } });
    expect(used()).toBe(1);
    expect(used(EXT_RUN_LEDGER)).toBe(0);
    expect(existsSync(path.join(runLogDir(r.cfg), EXT_RUN_LEDGER))).toBe(false);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("without confirm: true it is a 400 confirm-required, and no slot is used and nothing starts", async () => {
    for (const confirm of [undefined, false, "true", 1]) {
      const res = await handleExtAnswer(post("/api/ext/answer", { job: JOB, question: QUESTION, ...(confirm === undefined ? {} : { confirm }) }), r.cfg);
      expect(res.status).toBe(400);
      expect(await bodyOf(res)).toEqual({ ok: false, code: "confirm-required", error: "This needs your confirmation in the panel first." });
    }
    expect(used()).toBe(0);
    expect(r.started()).toBe(false);
  });

  it("a bad field is a 400 with the field's sentence, before the confirmation is judged", async () => {
    const res = await handleExtAnswer(post("/api/ext/answer", { job: JOB, question: "", confirm: true }), r.cfg);
    expect(res.status).toBe(400);
    expect(await bodyOf(res)).toEqual({ error: "question must not be empty" });
    expect((await handleExtAnswer(post("/api/ext/answer", { job: JOB, question: QUESTION, max_chars: 5, confirm: true }), r.cfg)).status).toBe(400);
    expect(used()).toBe(0);
  });

  it("takes the length asked for and the panel's door (the runner log says so)", async () => {
    const res = await handleExtAnswer(post("/api/ext/answer", { ...START, max_chars: 300 }), r.cfg);
    expect((await bodyOf(res)).answer.max_chars).toBe(300);
    await waitFor(() => answerRun(JOB, 1) !== null);
    expect(answerRun(JOB, 1)).toMatchObject({ state: "running", max_chars: 300 });
  });

  it("JF_EXT_ANSWERS_PER_DAY=1 lets one start and answers the second 429 daily-cap", async () => {
    process.env.JF_EXT_ANSWERS_PER_DAY = "1";
    expect((await handleExtAnswer(post("/api/ext/answer", START), r.cfg)).status).toBe(202);
    const second = await handleExtAnswer(post("/api/ext/answer", { ...START, job: JOB_B }), r.cfg);
    expect(second.status).toBe(429);
    expect(await bodyOf(second)).toMatchObject({ ok: false, code: "daily-cap" });
    expect(used()).toBe(1);
  });

  it("=0 is a 422 answers-disabled and a bad value a 422 answers-invalid; nothing starts and no ledger is made", async () => {
    process.env.JF_EXT_ANSWERS_PER_DAY = "0";
    const off = await handleExtAnswer(post("/api/ext/answer", START), r.cfg);
    expect(off.status).toBe(422);
    expect(await bodyOf(off)).toMatchObject({ ok: false, code: "answers-disabled" });
    process.env.JF_EXT_ANSWERS_PER_DAY = "lots";
    const bad = await handleExtAnswer(post("/api/ext/answer", START), r.cfg);
    expect(bad.status).toBe(422);
    expect(await bodyOf(bad)).toMatchObject({ ok: false, code: "answers-invalid" });
    expect(r.started()).toBe(false);
    expect(existsSync(path.join(runLogDir(r.cfg), ANSWER_LEDGER))).toBe(false);
  });

  it("a ledger that cannot be written is a 422 ledger-unavailable, and nothing starts", async () => {
    mkdirSync(path.join(runLogDir(r.cfg), ANSWER_LEDGER), { recursive: true }); // a directory where the ledger should be
    const res = await handleExtAnswer(post("/api/ext/answer", START), r.cfg);
    expect(res.status).toBe(422);
    expect(await bodyOf(res)).toMatchObject({ ok: false, code: "ledger-unavailable" });
    expect(r.started()).toBe(false);
    expect(calls).toEqual([]);
  });

  it("a start the runner refuses gives the slot back (a job in found: 422; an unknown job: 404)", async () => {
    setJfRunner(jfFor(() => "found"));
    const found = await handleExtAnswer(post("/api/ext/answer", START), r.cfg);
    expect(found.status).toBe(422);
    expect(await bodyOf(found)).toMatchObject({ ok: false });
    expect(used()).toBe(0);
    setJfRunner(jfFor());
    const unknown = await handleExtAnswer(post("/api/ext/answer", { ...START, job: "2026-10-30-nobody-vp" }), r.cfg);
    expect(unknown.status).toBe(404);
    expect(await bodyOf(unknown)).toEqual({ ok: false, error: "job not found" });
    expect(used()).toBe(0);
  });

  it("a question withheld whole is the same 422 as before and keeps its slot, so a guess at the figure is never free and is capped by the day", async () => {
    setJfRunner(jfFor(() => "pursue", JF_QUESTION_WITHHELD + "; reword it"));
    const first = await handleExtAnswer(post("/api/ext/answer", START), r.cfg);
    expect(first.status).toBe(422);
    expect(await bodyOf(first)).toEqual({ ok: false, error: `Claude could not be started: ${JF_QUESTION_WITHHELD}; reword it.` });
    expect(used()).toBe(1);
    expect((await handleExtAnswer(post("/api/ext/answer", START), r.cfg)).status).toBe(422);
    expect(used()).toBe(2);
    expect(r.started()).toBe(false);
    process.env.JF_EXT_ANSWERS_PER_DAY = "2";
    const capped = await handleExtAnswer(post("/api/ext/answer", START), r.cfg);
    expect(capped.status).toBe(429);
    expect(used()).toBe(2);
  });

  it("a refusal that is not exit 2, even with the withheld sentence in its stderr, is not the withheld one and gives the slot back", async () => {
    const base = jfFor();
    setJfRunner(async (args, opts) => (args[0] === "answer-request" ? { code: 1, stdout: "", stderr: `error: ${JF_QUESTION_WITHHELD}; reword it\n` } : base(args, opts)));
    expect((await handleExtAnswer(post("/api/ext/answer", START), r.cfg)).status).toBe(422);
    expect(used()).toBe(0);
  });

  it("any other refusal after the mint's own words (no posting text) still gives the slot back", async () => {
    setJfRunner(jfFor(() => "pursue", "the job has no posting text (jd.md)"));
    expect((await handleExtAnswer(post("/api/ext/answer", START), r.cfg)).status).toBe(422);
    expect(used()).toBe(0);
  });

  it("a job whose documents are being drafted is a 409 and the slot goes back", async () => {
    const { startRun } = await import("./runner");
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: true });
    const res = await handleExtAnswer(post("/api/ext/answer", START), r.cfg);
    expect(res.status).toBe(409);
    expect(await bodyOf(res)).toMatchObject({ ok: false });
    expect(used()).toBe(0);
  });

  it("a third request waits and keeps its slot; a waiting request that is cancelled gives it back, once", async () => {
    for (const job of [JOB, JOB_B]) expect((await handleExtAnswer(post("/api/ext/answer", { ...START, job }), r.cfg)).status).toBe(202);
    const third = await handleExtAnswer(post("/api/ext/answer", { ...START, job: JOB_C }), r.cfg);
    expect(third.status).toBe(202);
    expect((await bodyOf(third)).answer).toMatchObject({ n: 1, state: "queued" });
    expect(used()).toBe(3);
    expect(cancelAnswerRun(JOB_C, 1)).toBe(true);
    expect(used()).toBe(2);
    expect(cancelAnswerRun(JOB_C, 1)).toBe(false);
    expect(used()).toBe(2);
  });

  it("a full waiting list is a 409 with no code, and the slot goes back", async () => {
    const jobs = [JOB, JOB_B, JOB_C];
    for (let i = 0; i < 12; i += 1) expect((await handleExtAnswer(post("/api/ext/answer", { ...START, job: jobs[i % 3] }), r.cfg)).status, String(i)).toBe(202);
    const before = used();
    const res = await handleExtAnswer(post("/api/ext/answer", START), r.cfg);
    expect(res.status).toBe(409);
    const body = await bodyOf(res);
    expect(body.ok).toBe(false);
    expect(body.code).toBeUndefined();
    expect(used()).toBe(before);
  });

  it("the answer carries no log line and no path", async () => {
    const text = JSON.stringify(await bodyOf(await handleExtAnswer(post("/api/ext/answer", START), r.cfg)));
    expect(text).not.toContain(r.cfg.root);
    expect(text).not.toContain("tracker/");
    expect(Object.keys(JSON.parse(text).answer).sort()).toEqual(["error", "findings", "job", "max_chars", "n", "own", "state", "text"]);
  });

  it("an answer run is not what the panel's run poll or its job list report (kind answer never appears)", async () => {
    await handleExtAnswer(post("/api/ext/answer", START), r.cfg);
    await waitFor(() => answerRun(JOB, 1) !== null);
    const status = await bodyOf(await handleExtRunStatus(post("/api/ext/run-status", {}), r.cfg));
    expect(status.status.state).toBe("idle");
    expect(status.status.kind).toBeNull();
    const jobs = await bodyOf(await handleJobs(post("/api/ext/jobs", {}), r.cfg));
    expect(jobs.run.kind).toBeNull();
    expect(jobs.run.state).toBe("idle");
    expect(JSON.stringify(jobs.run)).not.toContain("answer");
  });
});

describe("POST /api/ext/answer-status", () => {
  it("a finished clean draft is ready with its text", async () => {
    const res = await handleExtAnswerStatus(post("/api/ext/answer-status", { job: JOB, n: 1 }), r.cfg);
    expect(res.status).toBe(200);
    expect(await bodyOf(res)).toEqual({ ok: true, answer: { job: JOB, n: 1, state: "ready", text: "I built a team to 27.", findings: [], error: null, max_chars: 600, own: false } });
    expect(calls).toEqual([{ args: ["answer-status", JOB, "1"], stdin: undefined }]);
  });

  it("a held answer has no text and no findings", async () => {
    reply = () => jfAnswer({ state: "held", text: null });
    expect((await bodyOf(await handleExtAnswerStatus(post("/api/ext/answer-status", { job: JOB, n: 2 }), r.cfg))).answer).toMatchObject({ state: "held", text: null, findings: [] });
  });

  it("an unknown answer is a 404 with the contract's words", async () => {
    reply = () => ({ code: 2, stdout: "", stderr: `error: ${JF_NO_REQUEST}\n` });
    const res = await handleExtAnswerStatus(post("/api/ext/answer-status", { job: JOB, n: 9 }), r.cfg);
    expect(res.status).toBe(404);
    expect(await bodyOf(res)).toEqual({ ok: false, error: "no such answer" });
  });

  it("a comp scan that could not run is a fixed 502 and shows no text", async () => {
    reply = () => ({ code: 2, stdout: "", stderr: `error: ${JF_COMP_UNAVAILABLE}, so the draft was not checked or shown; run jf validate\n` });
    const res = await handleExtAnswerStatus(post("/api/ext/answer-status", { job: JOB, n: 1 }), r.cfg);
    expect(res.status).toBe(502);
    expect(await bodyOf(res)).toEqual({ ok: false, error: "The draft could not be checked." });
  });

  it("a number outside 1 to 99 is a 400", async () => {
    for (const n of [0, 100, 1.5, "1"]) expect((await handleExtAnswerStatus(post("/api/ext/answer-status", { job: JOB, n }), r.cfg)).status, String(n)).toBe(400);
  });

  it("an answer that is running says so, and a poll never takes a slot", async () => {
    await handleExtAnswer(post("/api/ext/answer", START), r.cfg);
    const body = await bodyOf(await handleExtAnswerStatus(post("/api/ext/answer-status", { job: JOB, n: 1 }), r.cfg));
    expect(body.answer).toMatchObject({ state: "running", text: null, max_chars: 600 });
    expect(used()).toBe(1);
  });
});

describe("POST /api/ext/answer-check", () => {
  const check = (text: string, over: Record<string, unknown> = {}) => handleExtAnswerCheck(post("/api/ext/answer-check", { job: JOB, n: 1, text, ...over }), r.cfg);
  const usedChecks = () => used(ANSWER_CHECK_LEDGER);

  it("writes the edit through jf with the text on stdin, answers ready with the own flag, and takes one slot of the check ledger only", async () => {
    reply = () => jfAnswer({ text: "Fixed.", own: true });
    const res = await check("Fixed, for Brightwater.");
    expect(res.status).toBe(200);
    expect((await bodyOf(res)).answer).toMatchObject({ state: "ready", text: "Fixed.", own: true });
    expect(calls).toEqual([{ args: ["answer-edit", JOB, "1"], stdin: "Fixed, for Brightwater." }]);
    expect(calls[0].args.join(" ")).not.toContain("Brightwater");
    expect([usedChecks(), used(), used(EXT_RUN_LEDGER)]).toEqual([1, 0, 0]);
  });

  it("while that answer is running it is a 409 running, jf is not asked, and the slot stays used", async () => {
    await handleExtAnswer(post("/api/ext/answer", START), r.cfg);
    const res = await check("x");
    expect(res.status).toBe(409);
    expect(await bodyOf(res)).toMatchObject({ ok: false, code: "running" });
    expect(calls).toEqual([]);
    expect(usedChecks()).toBe(1);
  });

  it("an unknown answer is a 404; an empty, oversize or non-text body is a 400 that takes no slot", async () => {
    reply = () => ({ code: 2, stdout: "", stderr: `error: ${JF_NO_REQUEST}\n` });
    expect((await check("x", { n: 5 })).status).toBe(404);
    expect(usedChecks()).toBe(1);
    for (const text of ["", "x".repeat(4001), 5]) expect((await check(text as string, { n: 5 })).status).toBe(400);
    expect(usedChecks()).toBe(1);
  });

  it("a held edit and an edit with findings come back as the contract says", async () => {
    reply = () => jfAnswer({ state: "held", text: null });
    expect((await bodyOf(await check("x"))).answer).toMatchObject({ state: "held", text: null, own: false });
    reply = () => jfAnswer({ state: "needs-edits", findings: [{ rule: "pronoun", claims: [] }] });
    expect((await bodyOf(await check("x"))).answer).toMatchObject({ state: "needs-edits", findings: [{ rule: "pronoun", claims: [] }] });
  });

  it("every check takes one slot and none is given back, whatever jf answers: ready, needs-edits or held", async () => {
    await check("a");
    reply = () => jfAnswer({ state: "needs-edits", findings: [{ rule: "pronoun", claims: [] }] });
    await check("b");
    reply = () => jfAnswer({ state: "held", text: null });
    await check("c");
    expect(usedChecks()).toBe(3);
    expect(used()).toBe(0);
    expect(used(EXT_RUN_LEDGER)).toBe(0);
  });

  it("wrong guesses are not free: twice the limit of distinct checks that never come back held is a 429 for the rest, before jf runs", async () => {
    process.env.JF_EXT_ANSWER_CHECKS_PER_DAY = "4";
    const statuses: number[] = [];
    for (let guess = 240000; guess < 240008; guess += 1) statuses.push((await check(`I want ${guess}`)).status); // each one is a miss: jf says ready
    expect(statuses).toEqual([200, 200, 200, 200, 429, 429, 429, 429]);
    expect(calls).toHaveLength(4);
    expect(usedChecks()).toBe(4);
  });

  it("at the limit a held answer is never returned: the 429 says nothing of the text, and jf is not asked", async () => {
    process.env.JF_EXT_ANSWER_CHECKS_PER_DAY = "1";
    reply = () => jfAnswer({ state: "held", text: null });
    expect((await check("a")).status).toBe(200);
    const capped = await check("b");
    expect(capped.status).toBe(429);
    expect(await bodyOf(capped)).toMatchObject({ ok: false, code: "daily-cap" });
    expect(JSON.stringify(await bodyOf(await check("c")))).not.toContain("held");
    expect(calls).toHaveLength(1);
  });

  it("a burst of N+5 concurrent checks at a limit of N runs jf exactly N times and takes exactly N slots", async () => {
    process.env.JF_EXT_ANSWER_CHECKS_PER_DAY = "7";
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => check(`guess ${i}`)));
    expect(results.filter((res) => res.status === 200)).toHaveLength(7);
    expect(results.filter((res) => res.status === 429)).toHaveLength(5);
    expect(calls).toHaveLength(7);
    expect(usedChecks()).toBe(7);
  });

  it("a burst of concurrent held guesses at the limit returns held answers N times and no more", async () => {
    process.env.JF_EXT_ANSWER_CHECKS_PER_DAY = "3";
    reply = () => jfAnswer({ state: "held", text: null });
    const bodies = await Promise.all(Array.from({ length: 8 }, (_, i) => check(`guess ${i}`).then(bodyOf)));
    expect(bodies.filter((body) => body.answer?.state === "held")).toHaveLength(3);
    expect(calls).toHaveLength(3);
  });

  it("the drafts' limit and the checks' limit are separate: a full answers ledger does not stop a check, and a full check ledger does not stop a start", async () => {
    process.env.JF_EXT_ANSWERS_PER_DAY = "1";
    expect(reserveRun(r.cfg, today(), 1, ANSWER_LEDGER)).toBe("reserved");
    expect((await check("x")).status).toBe(200);
    process.env.JF_EXT_ANSWER_CHECKS_PER_DAY = "1";
    expect((await check("y")).status).toBe(429);
    delete process.env.JF_EXT_ANSWERS_PER_DAY;
    expect((await handleExtAnswer(post("/api/ext/answer", START), r.cfg)).status).toBe(202);
  });

  it("a limit of 0 or a bad value is a 422 like the other caps, and jf is not asked", async () => {
    process.env.JF_EXT_ANSWER_CHECKS_PER_DAY = "0";
    expect(await bodyOf(await check("x"))).toMatchObject({ ok: false, code: "answer-checks-disabled" });
    expect((await check("x")).status).toBe(422);
    process.env.JF_EXT_ANSWER_CHECKS_PER_DAY = "many";
    expect(await bodyOf(await check("x"))).toMatchObject({ ok: false, code: "answer-checks-invalid" });
    expect(calls).toEqual([]);
    expect(usedChecks()).toBe(0);
  });

  it("the drafts' own variable no longer reaches the checks", async () => {
    process.env.JF_EXT_ANSWERS_PER_DAY = "0";
    expect((await check("x")).status).toBe(200);
  });

  it("a ledger that cannot be read is a 422 ledger-unavailable, and jf is not asked", async () => {
    mkdirSync(path.join(runLogDir(r.cfg), ANSWER_CHECK_LEDGER), { recursive: true });
    const res = await check("x");
    expect(res.status).toBe(422);
    expect(await bodyOf(res)).toMatchObject({ ok: false, code: "ledger-unavailable" });
    expect(calls).toEqual([]);
  });

  it("a ledger that cannot be written is a 422 ledger-unavailable, and a held answer is not returned", async () => {
    setLedgerTestHooks({ append: () => { throw new Error("disk full"); } });
    reply = () => jfAnswer({ state: "held", text: null });
    const res = await check("x");
    expect(res.status).toBe(422);
    expect(JSON.stringify(await bodyOf(res))).not.toContain("held");
    expect(calls).toEqual([]);
  });
});
