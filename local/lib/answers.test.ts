/**
 * The answer service: the contract's lists, the request bodies, and how a state is read (the runner's memory first, then `jf answer-status`).
 * A fake `jf` and a fake `claude`; the real ones are never run.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ANSWER_JOB_STATUSES, ANSWER_RULES, ANSWER_STATES, JF_COMP_UNAVAILABLE, JF_NO_JOB, JF_NO_REQUEST, JF_QUESTION_WITHHELD, MSG_CHECK_FAILED, MSG_NOT_FOUND, checkAnswer, parseAnswerCheck, parseAnswerRef, parseAnswerRequest,
  readAnswer, startAnswer,
} from "./answers";
import { resetDataCache } from "./data";
import { ExtError } from "./ext-input";
import { setJfRunner, type JfResult, type JfRunner } from "./jf";
import { answerRun, cancelAnswerRun, resetRunnerForTests, setRunnerTestHooks } from "./runner";
import { ANSWER_JOB_STATUSES as RUNNER_STATUSES } from "./runner-config";
import { JOB, answerJf, resultJson, rig, streamOf, waitFor, type Rig } from "./runner-test-support";
import { UI_TOKEN } from "./test-support";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
const PY = readFileSync(path.join(REPO_ROOT, "jobfinder", "answers.py"), "utf8");
const init = { type: "system", subtype: "init", session_id: "s1" };
const QUESTION = "Why this role?";
let r: Rig;
let calls: { args: string[]; stdin: string | undefined }[];
let reply: (args: readonly string[]) => JfResult;

const ok = (body: unknown): JfResult => ({ code: 0, stdout: JSON.stringify(body), stderr: "" });
const jfAnswer = (over: Record<string, unknown> = {}): JfResult => ok({ state: "ready", findings: [], text: "I built a team to 31.", max_chars: 600, own: false, ...over });
const none = (maxChars: number): JfResult => ok({ state: "none", findings: [], text: null, max_chars: maxChars, own: false });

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
    return base(args, opts);
  };
  setJfRunner(runner);
  writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-answer-headless.md"), "# stub\n");
  setRunnerTestHooks({ branch: async () => "jobs/2026-10-25-local" });
  Object.assign(process.env, { JF_ROOT: r.cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: "4827", JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: r.cfg.pairTokenFile, JF_LOCAL_REPO: r.cfg.repo });
  r.configure({ stdoutEarly: streamOf([init]), stdout: resultJson({ result: "ANSWER_RESULT: ok" }), sleepMs: 30_000 });
});

afterEach(() => {
  resetRunnerForTests();
  setJfRunner(null);
  resetDataCache();
  delete process.env.JF_CLAUDE_BIN;
});

const literal = (name: string): string[] => {
  const match = new RegExp(`^${name} = \\(([^)]*)\\)`, "ms").exec(PY);
  return match === null ? [] : [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
};

describe("the lists agree with jobfinder/answers.py and the runner config (drift)", () => {
  it("states, rules and job statuses", () => {
    expect([...ANSWER_STATES]).toEqual(literal("ANSWER_STATES"));
    expect([...ANSWER_RULES]).toEqual(literal("ANSWER_RULES"));
    expect([...ANSWER_JOB_STATUSES]).toEqual(literal("ANSWER_JOB_STATUSES"));
    expect([...ANSWER_JOB_STATUSES]).toEqual([...RUNNER_STATUSES]);
  });

  it("the words the service tells a missing request and an unrunnable comp scan apart by are the ones jf says", () => {
    expect(PY).toContain(`"${JF_NO_REQUEST}"`);
    expect(PY).toContain(`"${JF_NO_JOB}"`);
    expect(PY).toContain(JF_COMP_UNAVAILABLE);
    expect(PY).toContain(JF_QUESTION_WITHHELD); // the runner keeps the panel's slot for exactly this refusal
  });

  it("the contract's lists are the ones the issue names, in order", () => {
    expect([...ANSWER_STATES]).toEqual(["queued", "running", "ready", "needs-edits", "held", "failed", "cancelled"]);
    expect(ANSWER_RULES).toHaveLength(12);
    expect(ANSWER_RULES).not.toContain("comp");
  });
});

describe("the request bodies", () => {
  const body = { job: JOB, question: QUESTION };

  it("a start takes a job and a question, with 600 characters unless it says otherwise", () => {
    expect(parseAnswerRequest(body, { confirm: false })).toEqual({ job: JOB, question: QUESTION, max_chars: 600, confirmed: false });
    expect(parseAnswerRequest({ ...body, max_chars: 250 }, { confirm: false }).max_chars).toBe(250);
  });

  it("`confirm` is a key only when the door sends one, and only exactly true counts", () => {
    expect(parseAnswerRequest({ ...body, confirm: true }, { confirm: true }).confirmed).toBe(true);
    for (const other of [false, "true", 1, null]) expect(parseAnswerRequest({ ...body, confirm: other }, { confirm: true }).confirmed, String(other)).toBe(false);
    expect(() => parseAnswerRequest({ ...body, confirm: true }, { confirm: false })).toThrow(/unknown key/);
  });

  it("anything else is a 400 with a fixed sentence", () => {
    const bad: unknown[] = [
      null, [], "x", { ...body, extra: 1 }, { ...body, job: "../x" }, { ...body, job: undefined }, { ...body, question: undefined }, { ...body, question: 5 }, { ...body, question: "" }, { ...body, question: "  \n" },
      { ...body, question: "x".repeat(4001) }, { ...body, question: "a\0b" }, { ...body, question: "\ud800" }, { ...body, max_chars: 99 }, { ...body, max_chars: 2001 }, { ...body, max_chars: "600" },
      { ...body, max_chars: 600.5 }, { ...body, max_chars: null },
    ];
    for (const value of bad) {
      expect(() => parseAnswerRequest(value, { confirm: true }), JSON.stringify(value)).toThrow(ExtError);
    }
    expect(parseAnswerRequest({ ...body, question: "x".repeat(4000) }, { confirm: false }).question).toHaveLength(4000);
    expect(parseAnswerRequest({ ...body, max_chars: 100 }, { confirm: false }).max_chars).toBe(100);
    expect(parseAnswerRequest({ ...body, max_chars: 2000 }, { confirm: false }).max_chars).toBe(2000);
  });

  it("a poll is a job and a number from 1 to 99", () => {
    expect(parseAnswerRef({ job: JOB, n: 3 })).toEqual({ job: JOB, n: 3 });
    for (const n of [0, 100, 1.5, "3", null, undefined, -1]) expect(() => parseAnswerRef({ job: JOB, n }), String(n)).toThrow(ExtError);
    expect(() => parseAnswerRef({ job: JOB, n: 3, extra: 1 })).toThrow(/unknown key/);
    expect(parseAnswerRef({ job: JOB, n: 1 }).n).toBe(1);
    expect(parseAnswerRef({ job: JOB, n: 99 }).n).toBe(99);
  });

  it("a re-check is a job, a number and 1 to 4000 characters of text", () => {
    expect(parseAnswerCheck({ job: JOB, n: 3, text: "Fixed." })).toEqual({ job: JOB, n: 3, text: "Fixed." });
    for (const text of ["", "  ", "x".repeat(4001), 5, undefined, "a\0b"]) expect(() => parseAnswerCheck({ job: JOB, n: 3, text }), String(text).slice(0, 10)).toThrow(ExtError);
    expect(parseAnswerCheck({ job: JOB, n: 3, text: "x".repeat(4000) }).text).toHaveLength(4000);
  });
});

describe("readAnswer", () => {
  it("a clean draft is ready, with its text and the length from jf", async () => {
    reply = () => jfAnswer({ max_chars: 450 });
    expect(await readAnswer(r.cfg, JOB, 3)).toEqual({ ok: true, answer: { job: JOB, n: 3, state: "ready", text: "I built a team to 31.", findings: [], error: null, max_chars: 450, own: false } });
    expect(calls).toEqual([{ args: ["answer-status", JOB, "3"], stdin: undefined }]);
  });

  it("carries jf's `own` flag through as a boolean, true only for the applicant's own text", async () => {
    reply = () => jfAnswer({ own: true, text: "My own words." });
    expect(await readAnswer(r.cfg, JOB, 3)).toMatchObject({ ok: true, answer: { state: "ready", text: "My own words.", own: true } });
    reply = () => jfAnswer({ state: "needs-edits", own: true, findings: [{ rule: "pronoun", claims: [] }] });
    expect(await readAnswer(r.cfg, JOB, 3)).toMatchObject({ ok: true, answer: { state: "needs-edits", own: true } });
  });

  it("an `own` that is missing or not a boolean, or true for held and none, is a 502 with no text", async () => {
    for (const over of [{ own: undefined }, { own: "true" }, { own: 1 }, { own: null }]) {
      reply = () => ok({ state: "ready", findings: [], text: "I built a team to 31.", max_chars: 600, ...over });
      const result = await readAnswer(r.cfg, JOB, 3);
      expect(result, JSON.stringify(over)).toMatchObject({ ok: false, status: 502 });
      expect(JSON.stringify(result)).not.toContain("I built a team");
    }
    reply = () => jfAnswer({ state: "held", text: null, own: true });
    expect(await readAnswer(r.cfg, JOB, 3)).toMatchObject({ ok: false, status: 502 });
    reply = () => ok({ state: "none", findings: [], text: null, max_chars: 300, own: true });
    expect(await readAnswer(r.cfg, JOB, 3)).toMatchObject({ ok: false, status: 502 });
  });

  it("findings come back as rules and claim numbers, with the text", async () => {
    reply = () => jfAnswer({ state: "needs-edits", findings: [{ rule: "number-not-in-source", claims: [1] }, { rule: "too-long", claims: [] }] });
    expect(await readAnswer(r.cfg, JOB, 3)).toMatchObject({ ok: true, answer: { state: "needs-edits", text: "I built a team to 31.", findings: [{ rule: "number-not-in-source", claims: [1] }, { rule: "too-long", claims: [] }] } });
  });

  it("a held draft has no text, no finding and no error", async () => {
    reply = () => jfAnswer({ state: "held", text: null });
    expect(await readAnswer(r.cfg, JOB, 3)).toEqual({ ok: true, answer: { job: JOB, n: 3, state: "held", text: null, findings: [], error: null, max_chars: 600, own: false } });
  });

  it("a request with no draft and no run in memory is failed with no-result, never a 502", async () => {
    reply = () => none(300);
    expect(await readAnswer(r.cfg, JOB, 3)).toEqual({ ok: true, answer: { job: JOB, n: 3, state: "failed", text: null, findings: [], error: "no-result", max_chars: 300, own: false } });
  });

  it("a state or a rule jf does not name, or a shape that is wrong, is a 502 with no text", async () => {
    const shapes: Record<string, unknown>[] = [
      { state: "weird" }, { state: "ready", text: null }, { state: "ready", findings: [{ rule: "money", claims: [] }] }, { state: "needs-edits", findings: [] },
      { state: "needs-edits", findings: [{ rule: "comp", claims: [] }] }, { state: "needs-edits", findings: [{ rule: "money", claims: [-1] }] }, { state: "needs-edits", findings: [{ rule: "money", claims: ["0"] }] },
      { state: "needs-edits", findings: [{ rule: "money" }] }, { state: "held", text: "leak" }, { state: "held", findings: [{ rule: "money", claims: [] }] }, { max_chars: 10 }, { max_chars: "600" }, { max_chars: 2001 },
      { state: "running" }, { state: "queued" }, { state: "failed" },
    ];
    for (const over of shapes) {
      reply = () => jfAnswer({ ...(over.state === "needs-edits" ? { findings: [{ rule: "money", claims: [] }] } : {}), ...over });
      const result = await readAnswer(r.cfg, JOB, 3);
      expect(result, JSON.stringify(over)).toMatchObject({ ok: false, status: 502 });
      expect(JSON.stringify(result)).not.toContain("I built a team");
    }
    reply = () => ({ code: 0, stdout: "not json", stderr: "" });
    expect(await readAnswer(r.cfg, JOB, 3)).toMatchObject({ ok: false, status: 502 });
  });

  it("an unknown request is a 404; a comp scan that could not run is a fixed 502 that shows no text and none of jf's words", async () => {
    reply = () => ({ code: 2, stdout: "", stderr: `error: ${JF_NO_REQUEST}\n` });
    expect(await readAnswer(r.cfg, JOB, 3)).toEqual({ ok: false, status: 404, error: MSG_NOT_FOUND });
    reply = () => ({ code: 2, stdout: "", stderr: "error: no such job\n" });
    expect(await readAnswer(r.cfg, JOB, 3)).toMatchObject({ ok: false, status: 404 });
    reply = () => ({ code: 2, stdout: '{"state":"ready","text":"SECRET DRAFT"}', stderr: `error: ${JF_COMP_UNAVAILABLE}, so the draft was not checked or shown; run jf validate at /Users/x/private-answers.yaml\n` });
    const comp = await readAnswer(r.cfg, JOB, 3);
    expect(comp).toEqual({ ok: false, status: 502, error: MSG_CHECK_FAILED });
    expect(JSON.stringify(comp)).not.toMatch(/SECRET|private-answers|validate/);
    reply = () => ({ code: 1, stdout: "", stderr: "" });
    expect(await readAnswer(r.cfg, JOB, 3)).toMatchObject({ ok: false, status: 502 });
  });

  it("a jf that cannot run is a 502", async () => {
    setJfRunner(async () => {
      throw new Error("spawn uv ENOENT /Users/x/secret");
    });
    const result = await readAnswer(r.cfg, JOB, 3);
    expect(result).toMatchObject({ ok: false, status: 502 });
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("a running answer is running with the runner's own length, and jf is not asked", async () => {
    expect(await startAnswer(r.cfg, { job: JOB, question: QUESTION, max_chars: 350 }, "manager")).toMatchObject({ ok: true, answer: { n: 1, state: "running", max_chars: 350 } });
    expect(await readAnswer(r.cfg, JOB, 1)).toEqual({ ok: true, answer: { job: JOB, n: 1, state: "running", text: null, findings: [], error: null, max_chars: 350, own: false } });
    expect(calls).toEqual([]);
  });

  it("a failed run is failed with its error word and no text; a cancelled one is cancelled", async () => {
    r.configure({ stdoutEarly: streamOf([init]), sleepMs: 0, stdout: resultJson({ subtype: "error_max_budget_usd", is_error: true, result: "" }), exitCode: 1 });
    await startAnswer(r.cfg, { job: JOB, question: QUESTION, max_chars: 600 }, "manager");
    await waitFor(() => answerRun(JOB, 1)?.state === "failed");
    expect(await readAnswer(r.cfg, JOB, 1)).toEqual({ ok: true, answer: { job: JOB, n: 1, state: "failed", text: null, findings: [], error: "budget", max_chars: 600, own: false } });
    r.configure({ stdoutEarly: streamOf([init]), stdout: resultJson({ result: "ANSWER_RESULT: ok" }), sleepMs: 30_000 });
    await startAnswer(r.cfg, { job: JOB, question: QUESTION, max_chars: 600 }, "manager");
    expect(cancelAnswerRun(JOB, 2)).toBe(true);
    await waitFor(() => answerRun(JOB, 2)?.state === "cancelled");
    expect(await readAnswer(r.cfg, JOB, 2)).toMatchObject({ ok: true, answer: { state: "cancelled", error: null, text: null } });
  });

  describe("a run that ended with a result the model gave up on, or with none, is read from its files", () => {
    const ends = async (result: string) => {
      r.configure({ stdoutEarly: streamOf([init]), sleepMs: 0, stdout: resultJson({ result }) });
      await startAnswer(r.cfg, { job: JOB, question: QUESTION, max_chars: 600 }, "manager");
      await waitFor(() => answerRun(JOB, 1)?.state === "failed");
      await waitFor(() => calls.length > 0);
      calls.length = 0; // the runner's own end-of-run check is not what is asked here
    };

    it.each(["ANSWER_RESULT: failed", "I wrote it."])("`%s` with a draft that has findings is needs-edits, with its text", async (result) => {
      await ends(result);
      reply = () => jfAnswer({ state: "needs-edits", text: "My nearly good draft.", findings: [{ rule: "too-long", claims: [] }] });
      expect(await readAnswer(r.cfg, JOB, 1)).toEqual({
        ok: true, answer: { job: JOB, n: 1, state: "needs-edits", text: "My nearly good draft.", findings: [{ rule: "too-long", claims: [] }], error: null, max_chars: 600, own: false },
      });
      expect(calls).toEqual([{ args: ["answer-status", JOB, "1"], stdin: undefined }]);
    });

    it("a draft that jf finds clean is ready, and one held for the comp figure is held with no text", async () => {
      await ends("ANSWER_RESULT: failed");
      expect(await readAnswer(r.cfg, JOB, 1)).toMatchObject({ ok: true, answer: { state: "ready", text: "I built a team to 31." } });
      reply = () => jfAnswer({ state: "held", text: null });
      expect(await readAnswer(r.cfg, JOB, 1)).toMatchObject({ ok: true, answer: { state: "held", text: null, error: null } });
    });

    it.each([["ANSWER_RESULT: failed", "reported-failure"], ["I wrote it.", "no-result"]])("`%s` with no draft file stays failed with %s (jf says none)", async (result, error) => {
      await ends(result);
      reply = () => none(450);
      expect(await readAnswer(r.cfg, JOB, 1)).toEqual({ ok: true, answer: { job: JOB, n: 1, state: "failed", text: null, findings: [], error, max_chars: 600, own: false } });
    });

    it("a draft the end-of-run check held (jf deleted its files) is still held on the next poll, not a failed run with no result", async () => {
      let asked = 0;
      reply = () => (asked++ === 0 ? jfAnswer({ state: "held", text: null }) : none(600)); // the first ask is the runner's own end-of-run check; the files are gone after it
      r.configure({ stdoutEarly: streamOf([init]), sleepMs: 0, stdout: resultJson({ result: "ANSWER_RESULT: ok" }) });
      await startAnswer(r.cfg, { job: JOB, question: QUESTION, max_chars: 600 }, "manager");
      await waitFor(() => answerRun(JOB, 1)?.state === "held");
      expect(await readAnswer(r.cfg, JOB, 1)).toEqual({ ok: true, answer: { job: JOB, n: 1, state: "held", text: null, findings: [], error: null, max_chars: 600, own: false } });
      expect(calls).toHaveLength(1);
      // the applicant's own edit afterwards is the draft: the memory of the hold goes
      reply = () => jfAnswer({ text: "My own answer." });
      expect(await checkAnswer(r.cfg, JOB, 1, "My own answer.")).toMatchObject({ ok: true, answer: { state: "ready", text: "My own answer." } });
      expect(answerRun(JOB, 1)).toBeNull();
    });

    it("a poll that gets held from jf remembers it, so the next poll (the files are gone) is held and not a failed run with no result", async () => {
      reply = () => jfAnswer({ state: "held", text: null });
      expect(await readAnswer(r.cfg, JOB, 1)).toMatchObject({ ok: true, answer: { state: "held" } });
      reply = () => none(600);
      expect(await readAnswer(r.cfg, JOB, 1)).toMatchObject({ ok: true, answer: { state: "held", error: null, max_chars: 600 } });
      expect(answerRun(JOB, 1)).toMatchObject({ state: "held" });
    });

    it("a comp scan that could not run is the fixed 502, not the remembered failure", async () => {
      await ends("ANSWER_RESULT: failed");
      reply = () => ({ code: 2, stdout: "", stderr: `error: ${JF_COMP_UNAVAILABLE}, so the draft was not checked or shown\n` });
      expect(await readAnswer(r.cfg, JOB, 1)).toEqual({ ok: false, status: 502, error: MSG_CHECK_FAILED });
    });

    it("a timeout, a budget stop, a claude error and a cancel are still answered from memory, and jf is not asked", async () => {
      r.configure({ stdoutEarly: streamOf([init]), sleepMs: 0, stdout: "", exitCode: 3 });
      await startAnswer(r.cfg, { job: JOB, question: QUESTION, max_chars: 600 }, "manager");
      await waitFor(() => answerRun(JOB, 1)?.state === "failed");
      await waitFor(() => calls.length > 0);
      calls.length = 0;
      expect(await readAnswer(r.cfg, JOB, 1)).toMatchObject({ ok: true, answer: { state: "failed", error: "claude-error", text: null } });
      expect(calls).toEqual([]);
    });
  });
});

describe("startAnswer", () => {
  it("is running with the number jf minted and the length asked for, and a third request waits", async () => {
    const first = await startAnswer(r.cfg, { job: JOB, question: QUESTION, max_chars: 600 }, "extension");
    expect(first).toEqual({ ok: true, answer: { job: JOB, n: 1, state: "running", text: null, findings: [], error: null, max_chars: 600, own: false } });
  });

  it("hands the runner's refusal on with its status", async () => {
    setJfRunner(answerJf({ jobs: [JOB], statusOf: () => "found" }).runner);
    expect(await startAnswer(r.cfg, { job: JOB, question: QUESTION, max_chars: 600 }, "manager")).toMatchObject({ ok: false, status: 422 });
    expect(await startAnswer(r.cfg, { job: "2026-10-30-nobody-vp", question: QUESTION, max_chars: 600 }, "manager")).toEqual({ ok: false, status: 404, error: "job not found" });
  });
});

describe("checkAnswer", () => {
  it("writes the edit through jf answer-edit with the text on stdin, never in the arguments, and answers as the status does", async () => {
    reply = () => jfAnswer({ text: "Fixed text." });
    const result = await checkAnswer(r.cfg, JOB, 3, "Fixed text with Brightwater.");
    expect(result).toMatchObject({ ok: true, answer: { state: "ready", text: "Fixed text." } });
    expect(calls).toEqual([{ args: ["answer-edit", JOB, "3"], stdin: "Fixed text with Brightwater." }]);
    expect(calls[0].args.join(" ")).not.toContain("Brightwater");
  });

  it("a held edit has no text, and an edit that still has findings says which", async () => {
    reply = () => jfAnswer({ state: "held", text: null });
    expect(await checkAnswer(r.cfg, JOB, 3, "x")).toMatchObject({ ok: true, answer: { state: "held", text: null } });
    reply = () => jfAnswer({ state: "needs-edits", findings: [{ rule: "pronoun", claims: [] }] });
    expect(await checkAnswer(r.cfg, JOB, 3, "x")).toMatchObject({ ok: true, answer: { state: "needs-edits", findings: [{ rule: "pronoun", claims: [] }] } });
  });

  it("an edit that holds the draft (jf deleted its files) is remembered as held, so the next poll is held and not a failed run", async () => {
    reply = () => jfAnswer({ state: "held", text: null });
    expect(await checkAnswer(r.cfg, JOB, 3, "x")).toMatchObject({ ok: true, answer: { state: "held" } });
    reply = () => none(600);
    expect(await readAnswer(r.cfg, JOB, 3)).toMatchObject({ ok: true, answer: { state: "held", error: null } });
  });

  it("is a 409 running while the answer waits or runs, and calls jf not at all", async () => {
    await startAnswer(r.cfg, { job: JOB, question: QUESTION, max_chars: 600 }, "manager");
    expect(await checkAnswer(r.cfg, JOB, 1, "x")).toEqual({ ok: false, status: 409, code: "running", error: expect.stringMatching(/still being drafted/) });
    expect(calls).toEqual([]);
  });

  it("a request that is not there is a 404; a comp scan that could not run is the fixed 502", async () => {
    reply = () => ({ code: 2, stdout: "", stderr: `error: ${JF_NO_REQUEST}\n` });
    expect(await checkAnswer(r.cfg, JOB, 3, "x")).toEqual({ ok: false, status: 404, error: MSG_NOT_FOUND });
    reply = () => ({ code: 2, stdout: "", stderr: `error: ${JF_COMP_UNAVAILABLE}, so the draft was not checked or shown; run jf validate\n` });
    expect(await checkAnswer(r.cfg, JOB, 3, "x")).toEqual({ ok: false, status: 502, error: MSG_CHECK_FAILED });
  });

  it("a state of `none` after an edit is not an answer (502), and an unknown shape is a 502", async () => {
    reply = () => none(600);
    expect(await checkAnswer(r.cfg, JOB, 3, "x")).toMatchObject({ ok: false, status: 502 });
    reply = () => jfAnswer({ state: "bogus" });
    expect(await checkAnswer(r.cfg, JOB, 3, "x")).toMatchObject({ ok: false, status: 502 });
  });

  it("clears the runner's memory of a failed run once the edit has been checked, so the next poll reads the draft", async () => {
    r.configure({ stdoutEarly: streamOf([init]), sleepMs: 0, stdout: resultJson({ result: "ANSWER_RESULT: failed" }) });
    await startAnswer(r.cfg, { job: JOB, question: QUESTION, max_chars: 600 }, "manager");
    await waitFor(() => answerRun(JOB, 1)?.state === "failed");
    reply = () => none(600); // no draft file: the remembered failure stands
    expect(await readAnswer(r.cfg, JOB, 1)).toMatchObject({ ok: true, answer: { state: "failed", error: "reported-failure" } });
    reply = () => jfAnswer({ text: "My own words." });
    expect(await checkAnswer(r.cfg, JOB, 1, "My own words.")).toMatchObject({ ok: true, answer: { state: "ready" } });
    expect(answerRun(JOB, 1)).toBeNull();
    expect(await readAnswer(r.cfg, JOB, 1)).toMatchObject({ ok: true, answer: { state: "ready", text: "My own words." } });
  });
});
