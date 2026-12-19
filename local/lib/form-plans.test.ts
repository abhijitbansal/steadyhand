/**
 * The form-plan service: the contract's lists, the request bodies, and how a state is read (the runner's memory first, then `jf form-plan status`). A fake `jf` and a fake `claude`; the
 * real ones are never run.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JF_COMP_UNAVAILABLE } from "./answers";
import { resetDataCache } from "./data";
import { ExtError } from "./ext-input";
import { inventoryText, parseFormPlanEdit, parseFormPlanRef, parseFormPlanRequest, parseFormPlanValues } from "./form-plan-input";
import {
  EXEC_ACTIONS, EXEC_SOURCES, FORM_PLAN_STATES, JF_FORM_PLAN_WITHHELD, JF_NOT_TAILORED, JF_NO_JOB, JF_NO_PLAN, JF_NO_PLAN_FILE, JF_NO_ROW, JF_PLAN_UNREADABLE, MSG_CHECK_FAILED, MSG_NOT_FOUND, MSG_UNREADABLE, PLAN_ACTIONS,
  cancelFormPlan, editFormPlan, readFormPlan, resolveFormPlan, startFormPlan,
} from "./form-plans";
import { setJfRunner, type JfResult, type JfRunner } from "./jf";
import { forgetFormPlanRun, formPlanRun, resetRunnerForTests, setRunnerTestHooks } from "./runner";
import { JOB, formPlanJf, resultJson, rig, streamOf, waitFor, type Rig } from "./runner-test-support";
import { UI_TOKEN } from "./test-support";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
const py = (name: string): string => readFileSync(path.join(REPO_ROOT, "jobfinder", name), "utf8");
const init = { type: "system", subtype: "init", session_id: "s1" };
const URL_OK = "https://jobs.lever.co/acme/123/apply";
const FIELD = { id: "jf-1", label: "Why this role?", widget: "textarea" };
const START = { job: JOB, url: URL_OK, ats: "lever", fields: [FIELD], slots: [] };
let r: Rig;
let calls: { args: string[]; stdin: string | undefined }[];
let reply: (args: readonly string[]) => JfResult;

const ok = (body: unknown): JfResult => ({ code: 0, stdout: JSON.stringify(body), stderr: "" });
const USER = { answers: {}, approvals: {}, choices: {} };
const status = (over: Record<string, unknown> = {}): JfResult => ok({ state: "ready", rows: [{ id: "jf-1", action: "draft", draft: 1, reason: "a long answer" }], findings: [], drafts: { 1: { state: "ready", findings: [], text: "I built a team to 31.", own: false } }, user: USER, ...over });
const refusal = (stderr: string, code = 2): JfResult => ({ code, stdout: "", stderr: `error: ${stderr}\n` });

beforeEach(() => {
  resetRunnerForTests();
  resetDataCache();
  r = rig();
  calls = [];
  reply = () => status();
  const base = formPlanJf({ jobs: [JOB] }).runner;
  const runner: JfRunner = async (args, opts) => {
    if (args[0] === "form-plan" && ["status", "edit", "resolve"].includes(args[1])) {
      calls.push({ args: [...args], stdin: opts?.stdin });
      return reply(args);
    }
    return base(args, opts);
  };
  setJfRunner(runner);
  writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-form-plan-headless.md"), "# stub\n");
  setRunnerTestHooks({ branch: async () => "jobs/2026-10-25-local" });
  Object.assign(process.env, { JF_ROOT: r.cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: "4827", JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: r.cfg.pairTokenFile, JF_LOCAL_REPO: r.cfg.repo });
  r.configure({ stdoutEarly: streamOf([init]), stdout: resultJson({ result: "FORM_PLAN_RESULT: ok" }), sleepMs: 30_000 });
});

afterEach(() => {
  resetRunnerForTests();
  setJfRunner(null);
  resetDataCache();
  delete process.env.JF_CLAUDE_BIN;
});

const literal = (file: string, name: string): string[] => {
  const match = new RegExp(`^${name} = \\(([^)]*)\\)`, "ms").exec(py(file));
  return match === null ? [] : [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
};

describe("the lists and sentences agree with the jf side (drift)", () => {
  it("the plan actions are the ones formplan_check.py names", () => {
    expect([...PLAN_ACTIONS]).toEqual(literal("formplan_check.py", "PLAN_ACTIONS"));
  });

  it("the words the service tells a refusal apart by are the ones jf says", () => {
    expect(py("formplan.py")).toContain(`"${JF_NO_JOB}"`);
    expect(py("formplan_check.py")).toContain(`"${JF_NO_PLAN}"`);
    expect(py("formplan.py")).toContain(JF_NOT_TAILORED);
    expect(py("formplan_user.py")).toContain(`"${JF_NO_ROW}"`);
    expect(py("formplan_user.py")).toContain(`"${JF_NO_PLAN_FILE}"`);
    expect(py("answers.py")).toContain(JF_COMP_UNAVAILABLE);
    expect(py("formplan_request.py")).toContain(JF_FORM_PLAN_WITHHELD); // the runner keeps the panel's slot for exactly this refusal
  });

  it("an executable row's actions and sources are the ones formplan_user.py writes", () => {
    for (const word of [...EXEC_SOURCES, ...EXEC_ACTIONS]) expect(py("formplan_user.py")).toContain(`"${word}"`);
  });

  it("the states are the ones the contract names, in order", () => {
    expect([...FORM_PLAN_STATES]).toEqual(["queued", "running", "ready", "needs-edits", "held", "failed", "cancelled"]);
  });
});

describe("a start body", () => {
  it("takes a job, a page address, the vendor, fields and slots, and rebuilds each key by key", () => {
    const parsed = parseFormPlanRequest({ ...START, confirm: true, slots: [{ id: "jf-2", label: "Resume", has_file: false }] });
    expect(parsed).toMatchObject({ job: JOB, ats: "lever", confirmed: true });
    expect(parsed.fields[0]).toEqual({ id: "jf-1", label: "Why this role?", widget: "textarea", required: false, options: null, maxLength: null, context: null });
    expect(parsed.slots[0]).toEqual({ id: "jf-2", label: "Resume", accept: null, hints: [], has_file: false });
    expect(JSON.parse(inventoryText(parsed))).toEqual({ url: URL_OK, ats: "lever", fields: parsed.fields, slots: parsed.slots });
  });

  it("only exactly true confirms", () => {
    for (const other of [undefined, false, "true", 1, null]) expect(parseFormPlanRequest({ ...START, confirm: other }).confirmed, String(other)).toBe(false);
  });

  it("a LinkedIn address (any spelling of the host) is a 422 and credentials or a non-http scheme a 400", () => {
    for (const url of ["https://www.linkedin.com/jobs/view/1", "https://de.linkedin.com/x", "https://media.licdn.com/x", "https://lnkd.in/x"]) {
      expect(() => parseFormPlanRequest({ ...START, url }), url).toThrow(expect.objectContaining({ status: 422 }));
    }
    for (const url of ["ftp://x.example/a", "https://user:pw@x.example/a", "not a url", 5]) {
      expect(() => parseFormPlanRequest({ ...START, url }), String(url)).toThrow(expect.objectContaining({ status: 400 }));
    }
  });

  it("refuses a key it does not know, at the top and in a field or a slot", () => {
    expect(() => parseFormPlanRequest({ ...START, extra: 1 })).toThrow(/unknown key/);
    expect(() => parseFormPlanRequest({ ...START, fields: [{ ...FIELD, value: "Ada" }] })).toThrow(/unknown key/);
    expect(() => parseFormPlanRequest({ ...START, slots: [{ id: "s", label: "x", path: "/tmp/x" }] })).toThrow(/unknown key/);
  });

  it("holds the caps jf holds: 150 fields, 20 slots, 1000-character labels, 200 options of 200, 300-character context", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `f${i}`, label: "x", widget: "text" }));
    expect(parseFormPlanRequest({ ...START, fields: many(150) }).fields).toHaveLength(150);
    expect(() => parseFormPlanRequest({ ...START, fields: many(151) })).toThrow(/too many/);
    const slot = (i: number) => ({ id: `s${i}`, label: "Resume" });
    expect(() => parseFormPlanRequest({ ...START, slots: Array.from({ length: 21 }, (_, i) => slot(i)) })).toThrow(/too many/);
    expect(() => parseFormPlanRequest({ ...START, fields: [{ ...FIELD, label: "x".repeat(1001) }] })).toThrow(/too long/);
    expect(() => parseFormPlanRequest({ ...START, fields: [{ ...FIELD, options: Array.from({ length: 201 }, () => "a") }] })).toThrow(/too many/);
    expect(() => parseFormPlanRequest({ ...START, fields: [{ ...FIELD, options: ["a".repeat(201)] }] })).toThrow(/too long/);
    expect(() => parseFormPlanRequest({ ...START, fields: [{ ...FIELD, context: "c".repeat(301) }] })).toThrow(/too long/);
  });

  it("refuses a repeated id (fields and slots share them), an id with white space, a widget it does not know, and a form with nothing in it", () => {
    expect(() => parseFormPlanRequest({ ...START, fields: [FIELD, FIELD] })).toThrow(/unique/);
    expect(() => parseFormPlanRequest({ ...START, slots: [{ id: "jf-1", label: "Resume" }] })).toThrow(/unique/);
    expect(() => parseFormPlanRequest({ ...START, fields: [{ ...FIELD, id: "a b" }] })).toThrow(/white space/);
    expect(() => parseFormPlanRequest({ ...START, fields: [{ ...FIELD, widget: "slider" }] })).toThrow(/widget/);
    expect(() => parseFormPlanRequest({ ...START, fields: [], slots: [] })).toThrow(/no fields/);
  });

  it("a label may be empty (an unlabelled box is planned) and text with a NUL is refused", () => {
    expect(parseFormPlanRequest({ ...START, fields: [{ ...FIELD, label: "" }] }).fields[0].label).toBe("");
    expect(() => parseFormPlanRequest({ ...START, fields: [{ ...FIELD, label: "a\0b" }] })).toThrow(ExtError);
  });
});

describe("a poll, an edit and a values body", () => {
  it("a ref is a job and a plan number from 1 to 99", () => {
    expect(parseFormPlanRef({ job: JOB, n: 99 })).toEqual({ job: JOB, n: 99 });
    for (const n of [0, 100, 1.5, "1", null]) expect(() => parseFormPlanRef({ job: JOB, n }), String(n)).toThrow(/whole number/);
    expect(() => parseFormPlanRef({ job: JOB, n: 1, confirm: true })).toThrow(/unknown key/);
  });

  it("values takes a job, a number and confirm", () => {
    expect(parseFormPlanValues({ job: JOB, n: 2, confirm: true })).toEqual({ job: JOB, n: 2, confirmed: true });
    expect(parseFormPlanValues({ job: JOB, n: 2 }).confirmed).toBe(false);
  });

  it("an answer or a draft takes text (2000 and 4000 characters) and no value; an approval a boolean and a choice bank or claude, with no text", () => {
    const base = { job: JOB, n: 1, id: "jf-1", confirm: true };
    expect(parseFormPlanEdit({ ...base, kind: "answer", text: "Boston" }).edit).toEqual({ kind: "answer", id: "jf-1", text: "Boston" });
    expect(parseFormPlanEdit({ ...base, kind: "draft", text: "x".repeat(4000) }).edit.kind).toBe("draft");
    expect(parseFormPlanEdit({ ...base, kind: "approve", value: false }).edit).toEqual({ kind: "approve", id: "jf-1", value: false });
    expect(parseFormPlanEdit({ ...base, kind: "choice", value: "claude" }).edit).toEqual({ kind: "choice", id: "jf-1", value: "claude" });
    for (const bad of [
      { kind: "answer", text: "x".repeat(2001) }, { kind: "draft", text: "x".repeat(4001) }, { kind: "answer", text: " " }, { kind: "answer" }, { kind: "answer", text: "a", value: true },
      { kind: "approve", value: "yes" }, { kind: "approve", value: true, text: "a" }, { kind: "choice", value: "both" }, { kind: "bogus", text: "a" },
    ]) expect(() => parseFormPlanEdit({ ...base, ...bad }), JSON.stringify(bad)).toThrow(ExtError);
    expect(parseFormPlanEdit({ job: JOB, n: 1, kind: "approve", id: "jf-1", value: true }).confirmed).toBe(false);
  });
});

describe("reading one plan", () => {
  const read = () => readFormPlan(r.cfg, JOB, 1);

  it("a plan that jf calls ready comes back whole, with the applicant's stored answers", async () => {
    reply = () => status({ user: { answers: { "jf-9": "Boston" }, approvals: { "jf-1": true }, choices: { "jf-3": "claude" } } });
    const result = await read();
    expect(result).toMatchObject({ ok: true, plan: { n: 1, state: "ready", rows: [{ id: "jf-1", action: "draft", draft: 1 }], findings: [] } });
    expect(result.ok && result.plan.user).toEqual({ answers: { "jf-9": "Boston" }, approvals: { "jf-1": true }, choices: { "jf-3": "claude" } });
    expect(calls).toEqual([{ args: ["form-plan", "status", JOB, "1"], stdin: undefined }]);
  });

  it("a row is rebuilt key by key: a value, a path or proposals that slipped into jf's answer never come out, and a conflict is normalised", async () => {
    reply = () => status({
      rows: [{ id: "jf-2", action: "bank", key: "home-city", reason: "r", value: "Ada Example", proposals: ["Ada Example"], path: "/Users/x/tracker", conflict: { hint_key: "city", extra: 1 } }],
      path: "/Users/x/tracker/jobs",
    });
    const result = await read();
    expect(result.ok && result.plan.rows).toEqual([{ id: "jf-2", action: "bank", key: "home-city", reason: "r", conflict: { hint_key: "city", hint_option: null } }]);
    const text = JSON.stringify(result);
    for (const leak of ["Ada Example", "/Users", "proposals", "extra"]) expect(text).not.toContain(leak);
  });

  it("a plan with findings is needs-edits with them, a draft with its findings and own flag", async () => {
    reply = () => status({
      state: "needs-edits", findings: [{ rule: "missing-row", rows: ["jf-4"] }, { rule: "draft-1:pronoun", rows: ["jf-1"] }],
      drafts: { 1: { state: "needs-edits", findings: [{ rule: "pronoun", claims: [] }], text: "x", own: true } },
    });
    const result = await read();
    expect(result.ok && result.plan).toMatchObject({ state: "needs-edits", findings: [{ rule: "missing-row", rows: ["jf-4"] }, { rule: "draft-1:pronoun", rows: ["jf-1"] }], drafts: { 1: { own: true, text: "x" } } });
  });

  it("held is held and nothing else: a row, a rule or a draft beside it is not a plan", async () => {
    reply = () => ok({ state: "held", rows: [], findings: [], drafts: {}, user: USER });
    expect(await read()).toEqual({ ok: true, plan: { n: 1, state: "held", rows: [], findings: [], drafts: {}, user: USER } });
    for (const over of [{ rows: [{ id: "a", action: "yours", reason: "I want 150000" }] }, { findings: [{ rule: "x", rows: [] }] }, { drafts: { 1: { state: "ready", findings: [], text: "t", own: false } } }]) {
      reply = () => ok({ state: "held", rows: [], findings: [], drafts: {}, user: USER, ...over });
      expect(await read()).toEqual({ ok: false, status: 502, error: MSG_UNREADABLE });
    }
  });

  it.each([
    ["not JSON", { code: 0, stdout: "plan?", stderr: "" }],
    ["an unknown state", status({ state: "maybe" })],
    ["ready with findings", status({ findings: [{ rule: "missing-row", rows: ["a"] }] })],
    ["needs-edits with none", status({ state: "needs-edits" })],
    ["a rule that is not a word", status({ state: "needs-edits", findings: [{ rule: "Bad Rule: 150000", rows: ["a"] }] })],
    ["a row with an unknown action", status({ rows: [{ id: "a", action: "fill", reason: "r" }] })],
    ["a row key of the wrong type", status({ rows: [{ id: "a", action: "yours", reason: 5 }] })],
    ["a draft rule that is not an answer rule", status({ drafts: { 1: { state: "needs-edits", findings: [{ rule: "pay", claims: [] }], text: "t", own: false } } })],
    ["a draft number outside 1 to 10", status({ drafts: { 11: { state: "ready", findings: [], text: "t", own: false } } })],
    ["no user", ok({ state: "ready", rows: [], findings: [], drafts: {} })],
    ["a choice that is neither bank nor claude", status({ user: { answers: {}, approvals: {}, choices: { a: "both" } } })],
  ] as [string, JfResult][])("%s is a fixed 502 and none of its words", async (_name, result) => {
    reply = () => result;
    expect(await read()).toEqual({ ok: false, status: 502, error: MSG_UNREADABLE });
  });

  it("jf never truncates a draft or a reason, so a 6000-character draft and a 300-character reason read fine, and so does a long stored answer", async () => {
    const draft = "I built a team to 31. ".repeat(300).slice(0, 6000);
    reply = () => status({
      state: "needs-edits", rows: [{ id: "jf-1", action: "draft", draft: 1, reason: "r".repeat(300) }],
      findings: [{ rule: "draft-1:too-long", rows: ["jf-1"] }], drafts: { 1: { state: "needs-edits", findings: [{ rule: "too-long", claims: [] }], text: draft, own: false } },
      user: { answers: { "jf-9": "a".repeat(2000) }, approvals: {}, choices: {} },
    });
    const result = await read();
    expect(result.ok && result.plan.drafts["1"].text).toBe(draft);
    expect(result.ok && result.plan.rows[0].reason).toHaveLength(300);
    expect(result.ok && result.plan.user.answers["jf-9"]).toHaveLength(2000);
  });

  it("what jf prints is bounded as a whole (2 MB), a fixed 502 above that", async () => {
    reply = () => status({ state: "needs-edits", findings: [{ rule: "draft-1:too-long", rows: ["jf-1"] }], drafts: { 1: { state: "needs-edits", findings: [{ rule: "too-long", claims: [] }], text: "x".repeat(2 * 1024 * 1024), own: false } } });
    expect(await read()).toEqual({ ok: false, status: 502, error: MSG_UNREADABLE });
    reply = () => ok({ rows: [{ id: "a", widget: "textarea", action: "draft", text: "x".repeat(2 * 1024 * 1024), source: "generated" }] });
    expect(await resolveFormPlan(r.cfg, JOB, 1)).toEqual({ ok: false, status: 502, error: MSG_UNREADABLE });
  });

  it("a draft that is missing has text null", async () => {
    reply = () => status({ state: "needs-edits", findings: [{ rule: "draft-1:empty", rows: ["jf-1"] }], drafts: { 1: { state: "needs-edits", findings: [{ rule: "empty", claims: [] }], text: null, own: false } } });
    const result = await read();
    expect(result.ok && result.plan.drafts["1"].text).toBeNull();
  });

  it("a request jf does not know is a 404 with the contract's words; a comp scan that could not run a fixed 502 with no text; a job that left tailored a 409", async () => {
    reply = () => refusal(`${JF_NO_PLAN}`);
    expect(await read()).toEqual({ ok: false, status: 404, error: MSG_NOT_FOUND });
    reply = () => refusal(`${JF_COMP_UNAVAILABLE}, so the draft was not checked or shown; run jf validate`);
    expect(await read()).toEqual({ ok: false, status: 502, error: MSG_CHECK_FAILED });
    reply = () => refusal(`a job in status applied ${JF_NOT_TAILORED} (allowed: tailored)`);
    expect(await read()).toMatchObject({ ok: false, status: 409, code: "not-tailored" });
    reply = () => refusal("something with /Users/someone/tracker in it");
    expect(await read()).toEqual({ ok: false, status: 502, error: MSG_UNREADABLE });
  });

  it("a plan.json jf cannot read (jf's own sentence for it, exit 2) is a failed plan, never a permanent 502; the runner's memory of a cancel still wins", async () => {
    expect(py("formplan_check.py")).toContain(`"${JF_PLAN_UNREADABLE}"`);
    reply = () => refusal(JF_PLAN_UNREADABLE);
    expect(await read()).toEqual({ ok: true, plan: { n: 1, state: "failed", rows: [], findings: [], drafts: {}, user: USER } });
    reply = () => refusal(JF_PLAN_UNREADABLE, 1); // another exit code is not that sentence
    expect(await read()).toEqual({ ok: false, status: 502, error: MSG_UNREADABLE });
    await startFormPlan(r.cfg, parseFormPlanRequest(START), "extension");
    await waitFor(() => formPlanRun(JOB, 1) !== null);
    expect(cancelFormPlan(JOB, 1)).toBe(true);
    await waitFor(() => formPlanRun(JOB, 1)?.state === "cancelled");
    reply = () => refusal(JF_PLAN_UNREADABLE);
    expect(await read()).toMatchObject({ ok: true, plan: { state: "cancelled" } });
  });

  it("a cancelled plan whose folder is already cleared (jf: request.json is missing) is cancelled, not a 404; a plan the runner knows nothing of is still a 404", async () => {
    await startFormPlan(r.cfg, parseFormPlanRequest(START), "extension");
    await waitFor(() => formPlanRun(JOB, 1) !== null);
    expect(cancelFormPlan(JOB, 1)).toBe(true);
    await waitFor(() => formPlanRun(JOB, 1)?.state === "cancelled");
    reply = () => refusal(JF_NO_PLAN);
    expect(await read()).toEqual({ ok: true, plan: { n: 1, state: "cancelled", rows: [], findings: [], drafts: {}, user: USER } });
    reply = () => refusal(JF_NO_JOB); // a job that is gone is still a 404, whatever the runner remembers
    expect(await read()).toEqual({ ok: false, status: 404, error: MSG_NOT_FOUND });
    forgetFormPlanRun(JOB, 1);
    reply = () => refusal(JF_NO_PLAN);
    expect(await read()).toEqual({ ok: false, status: 404, error: MSG_NOT_FOUND });
  });

  it("a conflict whose hint option is long (the option text of a bank entry is not capped by jf) is read, not a 502", async () => {
    const option = "United States of America (the long form that an ATS lists) ".repeat(8);
    expect(option.length).toBeGreaterThan(200);
    reply = () => status({ rows: [{ id: "jf-2", action: "bank", key: "country", reason: "r", option: "USA", conflict: { hint_key: "country", hint_option: option } }], drafts: {} });
    const result = await read();
    expect(result.ok && result.plan.rows[0].conflict).toEqual({ hint_key: "country", hint_option: option });
  });

  it("a plan the end-of-run check held (jf deleted its files) is still held on the next poll, not a failed run", async () => {
    let asked = 0;
    reply = () => (asked++ === 0 ? ok({ state: "held", rows: [], findings: [], drafts: {}, user: USER }) : status({ state: "none", rows: [], drafts: {} })); // the first ask is the runner's own end-of-run check
    r.configure({ stdoutEarly: streamOf([init]), sleepMs: 0, stdout: resultJson({ result: "FORM_PLAN_RESULT: ok" }) });
    await startFormPlan(r.cfg, parseFormPlanRequest(START), "extension");
    await waitFor(() => formPlanRun(JOB, 1)?.state === "held");
    expect(await read()).toEqual({ ok: true, plan: { n: 1, state: "held", rows: [], findings: [], drafts: {}, user: USER } });
    expect(calls).toHaveLength(2);
    // an edit afterwards reads the files again: the memory of the hold goes
    reply = () => status();
    expect(await editFormPlan(r.cfg, JOB, 1, { kind: "approve", id: "jf-1", value: true })).toMatchObject({ ok: true, plan: { state: "ready" } });
    expect(formPlanRun(JOB, 1)).toBeNull();
  });

  it("a poll that gets held from jf remembers it, so the next poll (the files are gone) is held and not a failed run", async () => {
    reply = () => ok({ state: "held", rows: [], findings: [], drafts: {}, user: USER });
    expect(await read()).toMatchObject({ ok: true, plan: { state: "held" } });
    reply = () => status({ state: "none", rows: [], drafts: {} });
    expect(await read()).toMatchObject({ ok: true, plan: { state: "held" } });
    expect(formPlanRun(JOB, 1)).toMatchObject({ state: "held" });
  });

  it("no plan.json and nothing in the runner's memory is failed", async () => {
    reply = () => status({ state: "none", rows: [], drafts: {} });
    expect(await read()).toMatchObject({ ok: true, plan: { n: 1, state: "failed", rows: [] } });
  });

  it("a plan that waits or runs is the runner's word, and jf is not asked", async () => {
    expect(await startFormPlan(r.cfg, parseFormPlanRequest(START), "extension")).toMatchObject({ ok: true, plan: { n: 1, state: "running" } });
    await waitFor(() => formPlanRun(JOB, 1) !== null);
    expect(await read()).toEqual({ ok: true, plan: { n: 1, state: "running", rows: [], findings: [], drafts: {}, user: USER } });
    expect(calls).toEqual([]);
  });

  it("a cancelled plan with no plan.json is cancelled, a run that ended failed is failed, and a file that says ready beats both", async () => {
    await startFormPlan(r.cfg, parseFormPlanRequest(START), "extension");
    await waitFor(() => formPlanRun(JOB, 1) !== null);
    expect(cancelFormPlan(JOB, 1)).toBe(true);
    await waitFor(() => formPlanRun(JOB, 1)?.state === "cancelled");
    reply = () => status({ state: "none", rows: [], drafts: {} });
    expect(await read()).toMatchObject({ ok: true, plan: { state: "cancelled" } });
    reply = () => status();
    expect(await read()).toMatchObject({ ok: true, plan: { state: "ready" } });
  });
});

describe("editing and resolving", () => {
  it("an edit goes to jf as JSON on stdin (never a command line) and answers as a status; a revert is not needed", async () => {
    reply = () => status({ user: { answers: { "jf-9": "Boston office" }, approvals: {}, choices: {} } });
    const result = await editFormPlan(r.cfg, JOB, 1, { kind: "answer", id: "jf-9", text: "Boston office" });
    expect(result.ok && result.plan.user.answers).toEqual({ "jf-9": "Boston office" });
    expect(calls).toEqual([{ args: ["form-plan", "edit", JOB, "1"], stdin: JSON.stringify({ kind: "answer", id: "jf-9", text: "Boston office" }) }]);
    expect(calls[0].args.join(" ")).not.toContain("Boston");
    await editFormPlan(r.cfg, JOB, 1, { kind: "approve", id: "jf-1", value: true });
    expect(calls[1].stdin).toBe(JSON.stringify({ kind: "approve", id: "jf-1", value: true }));
  });

  it("an edit that holds the plan (jf deleted its files) is remembered as held, so the next poll is held and not a failed run", async () => {
    reply = () => ok({ state: "held", rows: [], findings: [], drafts: {}, user: USER });
    expect(await editFormPlan(r.cfg, JOB, 1, { kind: "answer", id: "jf-1", text: "x" })).toMatchObject({ ok: true, plan: { state: "held" } });
    reply = () => status({ state: "none", rows: [], drafts: {} });
    expect(await readFormPlan(r.cfg, JOB, 1)).toMatchObject({ ok: true, plan: { state: "held" } });
  });

  it("jf's refusals are the fixed sentences: a row that does not fit is a 422 and a plan with no plan.json a 409", async () => {
    reply = () => refusal(JF_NO_ROW);
    expect(await editFormPlan(r.cfg, JOB, 1, { kind: "answer", id: "x", text: "a" })).toMatchObject({ ok: false, status: 422, code: "bad-row" });
    reply = () => refusal(JF_NO_PLAN_FILE);
    expect(await editFormPlan(r.cfg, JOB, 1, { kind: "answer", id: "x", text: "a" })).toMatchObject({ ok: false, status: 409, code: "no-plan" });
    reply = () => status({ state: "none", rows: [], drafts: {} });
    expect(await editFormPlan(r.cfg, JOB, 1, { kind: "answer", id: "x", text: "a" })).toEqual({ ok: false, status: 502, error: MSG_UNREADABLE });
  });

  it("while the plan is waiting or running an edit is a 409 running and jf is not asked", async () => {
    await startFormPlan(r.cfg, parseFormPlanRequest(START), "extension");
    await waitFor(() => formPlanRun(JOB, 1) !== null);
    expect(await editFormPlan(r.cfg, JOB, 1, { kind: "answer", id: "x", text: "a" })).toMatchObject({ ok: false, status: 409, code: "running" });
    expect(await resolveFormPlan(r.cfg, JOB, 1)).toMatchObject({ ok: false, status: 409, code: "running" });
    expect(calls).toEqual([]);
  });

  const EXEC = { id: "jf-1", widget: "text", action: "bank", key: "name", value: "Ada Example", source: "bank" };

  it("resolve returns the executable rows, rebuilt key by key", async () => {
    reply = () => ok({ rows: [EXEC, { id: "jf-2", widget: "react-select", action: "bank", key: "city", value: "Boston", option_texts: ["Boston", "Boston, MA"], source: "claude-option", extra: 1 }, { id: "jf-3", widget: "file", action: "attach", file: "Jordan-Example-Resume-Acme.pdf", source: "file" }] });
    const result = await resolveFormPlan(r.cfg, JOB, 1);
    expect(result.ok && result.rows).toEqual([EXEC, { id: "jf-2", widget: "react-select", action: "bank", key: "city", value: "Boston", option_texts: ["Boston", "Boston, MA"], source: "claude-option" }, { id: "jf-3", widget: "file", action: "attach", file: "Jordan-Example-Resume-Acme.pdf", source: "file" }]);
    expect(calls).toEqual([{ args: ["form-plan", "resolve", JOB, "1"], stdin: undefined }]);
  });

  it("a plan that is not ready (exit 1, with its status on stdout) is a 409 not-ready and none of the output", async () => {
    reply = () => ({ code: 1, stdout: JSON.stringify({ state: "needs-edits", rows: [{ id: "a", action: "ask", question: "Why?", reason: "r" }], findings: [], drafts: {}, user: USER }), stderr: "" });
    const result = await resolveFormPlan(r.cfg, JOB, 1);
    expect(result).toMatchObject({ ok: false, status: 409, code: "not-ready" });
    expect(JSON.stringify(result)).not.toContain("Why?");
  });

  it.each([
    ["an unknown source", { ...EXEC, source: "claude" }],
    ["an unknown action", { ...EXEC, action: "copy" }],
    ["an unknown widget", { ...EXEC, widget: "slider" }],
    ["a path as the file", { id: "f", widget: "file", action: "attach", file: "/Users/x/Jordan-Example-Resume-Acme.pdf", source: "file" }],
    ["a file that is not an upload name", { id: "f", widget: "file", action: "attach", file: "fields.yaml", source: "file" }],
    ["nine option texts", { ...EXEC, widget: "react-select", option_texts: Array.from({ length: 9 }, (_, i) => `o${i}`) }],
    ["a value of the wrong type", { ...EXEC, value: 5 }],
  ])("%s is a fixed 502", async (_name, row) => {
    reply = () => ok({ rows: [row] });
    expect(await resolveFormPlan(r.cfg, JOB, 1)).toEqual({ ok: false, status: 502, error: MSG_UNREADABLE });
  });
});
