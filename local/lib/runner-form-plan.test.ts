/**
 * Form-plan runs share the answer runs' side lane in the runner but have a place count, a waiting list and a number space of their own: two at a time and
 * five waiting, in memory only, no part in anything else the runner does (the tracker write gate, the busy message, the run status, the panel's list, the
 * tailor queue). A fake `claude`, never the real CLI.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDataCache } from "./data";
import { setJfRunner } from "./jf";
import {
  activeRunInfo, answerRun, availability, beginWrite, busyMessage, cancelAnswerRun, cancelFormPlanOfJob, cancelFormPlanRun, cancelRun, extensionRunStatus, forgetFormPlanRun, formPlanInFlight, formPlanRun,
  getRunStatus, JF_FORM_PLAN_WITHHELD, listRuns, resetRunnerForTests, runLogDir, runnerLoad, setRunnerTestHooks, shutdownRunner, startRun,
} from "./runner";
import { FORM_PLAN_PARALLEL } from "./runner-config";
import { JOB, answerJf, alive, formPlanJf, formPlanRecord, formPlanStarted, gone, resultJson, rig, settled, streamOf, waitFor, type Rig } from "./runner-test-support";
import { UI_TOKEN } from "./test-support";

let r: Rig;
const JOB_B = "2026-10-22-globex-cto";
const JOB_C = "2026-10-23-initech-vp";
const JOB_D = "2026-10-24-umbrella-vp";
const JOB_E = "2026-10-25-hooli-vp";
const JOB_F = "2026-10-26-wayne-vp";
const JOB_G = "2026-10-27-stark-vp";
const JOB_H = "2026-10-28-oscorp-vp";
const JOB_I = "2026-10-29-cyberdyne-vp";
const JOBS = [JOB, JOB_B, JOB_C, JOB_D, JOB_E, JOB_F, JOB_G, JOB_H, JOB_I];
const INVENTORY = JSON.stringify({ url: "https://boards.example/apply/1", ats: "greenhouse", fields: [{ id: "jf-1", label: "Why do you want this role at Brightwater Robotics?", widget: "textarea", required: true }], slots: [] });
const init = { type: "system", subtype: "init", session_id: "s1" };

const plan = (job: string = JOB, over: Record<string, unknown> = {}, via: "manager" | "extension" = "extension", hooks: { onDropped?: () => void; onWithheld?: () => void } = {}) =>
  startRun(r.cfg, "form-plan", job, via, { inventory: INVENTORY, ...over }, hooks);
const dir = (name: string) => path.join(runLogDir(r.cfg), name);

beforeEach(() => {
  resetRunnerForTests();
  resetDataCache();
  r = rig();
  for (const name of ["jf-form-plan-headless.md", "jf-answer-headless.md", "jf-check-email-job.md"]) writeFileSync(path.join(r.cfg.repo, ".claude", "commands", name), "# stub\n");
  mkdirSync(path.join(r.cfg.root, "tracker", "jobs", JOB_B), { recursive: true });
  writeFileSync(path.join(r.cfg.root, "tracker", "jobs", JOB_B, "job.md"), `---\nid: ${JOB_B}\ncompany: Acme\nstatus: applied\n---\n## Notes\n`);
  setJfRunner(formPlanJf({ jobs: JOBS }).runner);
  setRunnerTestHooks({ branch: async () => "jobs/2026-10-25-local" });
  Object.assign(process.env, { JF_ROOT: r.cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: "4827", JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: r.cfg.pairTokenFile, JF_LOCAL_REPO: r.cfg.repo });
  r.configure({ stdoutEarly: streamOf([init]), stdout: resultJson({ result: "Planned.\nFORM_PLAN_RESULT: ok" }), sleepMs: 30_000 });
});

afterEach(() => {
  resetRunnerForTests();
  setJfRunner(null);
  resetDataCache();
  delete process.env.JF_CLAUDE_BIN;
});

describe("a form-plan run is invisible to everything else", () => {
  it("form-plan invisible to tracker write gate: holds back no write, shows in no status or list, leaves the busy message and the load alone", async () => {
    expect(await plan()).toMatchObject({ ok: true, status: { kind: "form-plan", state: "running", formPlan: 1 } });
    await waitFor(() => formPlanStarted(r, JOB, 1));
    const gate = beginWrite();
    expect(gate.ok).toBe(true);
    if (gate.ok) gate.end();
    expect(busyMessage()).toBeNull();
    expect(getRunStatus().state).toBe("idle");
    expect(getRunStatus(JOB).state).toBe("idle");
    expect(extensionRunStatus().state).toBe("idle");
    expect(listRuns()).toEqual([]);
    expect(runnerLoad()).toEqual({ runActive: false, writePending: false });
    expect(activeRunInfo()).toBeNull();
    expect(activeRunInfo(JOB)).toBeNull();
    expect(formPlanRun(JOB, 1)).toMatchObject({ state: "running", error: null });
  });

  it("form-plan runs beside a tailor run (of another job), and a check-email run starts beside it too", async () => {
    setJfRunner(formPlanJf({ jobs: JOBS, other: async (args) => (args[0] === "email-seeds" ? { code: 0, stdout: JSON.stringify({ company: "Acme", domains: ["acme.ai"], addresses: [], relays: [], query: "(from:acme.ai OR to:acme.ai)" }), stderr: "" } : { code: 0, stdout: "", stderr: "" }) }).runner);
    expect(await plan()).toMatchObject({ ok: true });
    expect(await startRun(r.cfg, "tailor", JOB_C)).toMatchObject({ ok: true, status: { state: "running" } });
    await waitFor(() => listRuns().some((s) => s.state === "running"));
    expect(listRuns().filter((s) => s.state === "running")).toHaveLength(1); // the tailor run alone
    cancelRun({ job: JOB_C });
    await settled();
    resetDataCache();
    expect(await startRun(r.cfg, "check-email", JOB_B)).toMatchObject({ ok: true, status: { state: "running" } });
    expect(formPlanRun(JOB, 1)?.state).toBe("running");
  });

  it("with three tailor runs active and one queued, a form-plan request still starts at once", async () => {
    for (const job of [JOB_B, JOB_C, JOB_D]) expect(await startRun(r.cfg, "tailor", job)).toMatchObject({ ok: true, status: { state: "running" } });
    expect(await startRun(r.cfg, "tailor", JOB_E)).toMatchObject({ ok: true, status: { state: "queued" } });
    expect(await plan(JOB)).toMatchObject({ ok: true, status: { state: "running", formPlan: 1 } });
  });

  it("a Cancel with no target stops the one tailor run, never a form-plan run beside it", async () => {
    expect(await plan()).toMatchObject({ ok: true });
    expect(await startRun(r.cfg, "tailor", JOB_C)).toMatchObject({ ok: true });
    await waitFor(() => formPlanStarted(r, JOB, 1) && listRuns().length === 1);
    expect(cancelRun().state).not.toBe("idle");
    await settled();
    expect(getRunStatus(JOB_C).state).toBe("cancelled");
    expect(formPlanRun(JOB, 1)).toMatchObject({ state: "running" });
  });
});

describe("the form-plan lane: two at a time, then five waiting", () => {
  it("runs two at once and queues the third (third form-plan waits), which starts when one ends", async () => {
    expect(FORM_PLAN_PARALLEL).toBe(2);
    const first = await plan(JOB);
    const second = await plan(JOB_C);
    const third = await plan(JOB_D);
    expect(first).toMatchObject({ ok: true, status: { state: "running", formPlan: 1 } });
    expect(second).toMatchObject({ ok: true, status: { state: "running", formPlan: 1 } });
    expect(third).toMatchObject({ ok: true, status: { state: "queued", formPlan: 1, queue_position: 1 } });
    await waitFor(() => formPlanStarted(r, JOB, 1) && formPlanStarted(r, JOB_C, 1));
    expect(formPlanStarted(r, JOB_D, 1)).toBe(false);
    expect(formPlanRun(JOB_D, 1)).toMatchObject({ state: "queued", error: null });
    expect(cancelFormPlanRun(JOB, 1)).toBe(true);
    await waitFor(() => formPlanStarted(r, JOB_D, 1));
    expect(formPlanRun(JOB_D, 1)).toMatchObject({ state: "running" });
    expect(formPlanRun(JOB, 1)).toMatchObject({ state: "cancelled" });
  });

  it("sixth waiting form-plan refused: two run, five wait, the next is a 409 with a sentence and mints nothing", async () => {
    const jf = formPlanJf({ jobs: JOBS });
    setJfRunner(jf.runner);
    for (let i = 0; i < FORM_PLAN_PARALLEL + 5; i += 1) expect(await plan(JOBS[i]), String(i)).toMatchObject({ ok: true });
    const minted = jf.requests.length;
    const refused = await plan(JOB_H);
    expect(refused).toMatchObject({ ok: false, code: 409 });
    expect((refused as { error: string }).error).toMatch(/waiting/i);
    expect(jf.requests).toHaveLength(minted);
  });

  it("two requests at once for the last seat: one is taken, the other is a 409 and mints nothing", async () => {
    const jf = formPlanJf({ jobs: JOBS });
    setJfRunner(jf.runner);
    for (let i = 0; i < FORM_PLAN_PARALLEL + 4; i += 1) await plan(JOBS[i]);
    const [a, b] = await Promise.all([plan(JOB_G), plan(JOB_H)]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(jf.requests).toHaveLength(FORM_PLAN_PARALLEL + 4 + 1);
  });

  it("the answer lane and the form-plan lane do not take each other's places or seats", async () => {
    setJfRunner(answerJf({ jobs: JOBS, statusOf: () => "tailored", other: formPlanJf({ jobs: JOBS }).runner }).runner); // one jf for both lanes: answer-request mints answers, form-plan request mints plans
    const answer = (job: string) => startRun(r.cfg, "answer", job, "manager", { question: "Why this role?" });
    expect(await answer(JOB)).toMatchObject({ ok: true, status: { state: "running", answer: 1 } });
    expect(await answer(JOB_B)).toMatchObject({ ok: true, status: { state: "running" } });
    expect(await answer(JOB_C)).toMatchObject({ ok: true, status: { state: "queued" } });
    // both answer places are taken and one answer waits; a form-plan request still starts at once
    expect(await plan(JOB_D)).toMatchObject({ ok: true, status: { state: "running", formPlan: 1 } });
    expect(await plan(JOB_E)).toMatchObject({ ok: true, status: { state: "running", formPlan: 1 } });
    expect(await plan(JOB_F)).toMatchObject({ ok: true, status: { state: "queued" } });
    // an answer and a form-plan of one job and one number are two things
    expect(answerRun(JOB_C, 1)).toMatchObject({ state: "queued" });
    expect(formPlanRun(JOB_C, 1)).toBeNull();
    expect(cancelAnswerRun(JOB_D, 1)).toBe(false);
    expect(formPlanRun(JOB_D, 1)).toMatchObject({ state: "running" });
  });

  it("form-plan refused while same job's documents drafting, or waiting to be", async () => {
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: true });
    expect(await plan(JOB)).toMatchObject({ ok: false, code: 409 });
    for (const job of [JOB_B, JOB_C]) expect(await startRun(r.cfg, "tailor", job)).toMatchObject({ ok: true });
    expect(await startRun(r.cfg, "tailor", JOB_D)).toMatchObject({ ok: true, status: { state: "queued" } });
    expect(await plan(JOB_D)).toMatchObject({ ok: false, code: 409 }); // queued counts too
    expect(await plan(JOB_E)).toMatchObject({ ok: true });
  });

  it("a waiting request whose job has started drafting in the meantime does not run, and gives back what it reserved", async () => {
    const dropped = vi.fn();
    await plan(JOB);
    await plan(JOB_B);
    expect(await plan(JOB_C, {}, "extension", { onDropped: dropped })).toMatchObject({ ok: true, status: { state: "queued" } });
    expect(await startRun(r.cfg, "tailor", JOB_C)).toMatchObject({ ok: true });
    cancelFormPlanRun(JOB, 1);
    await waitFor(() => formPlanRun(JOB_C, 1)?.state === "failed");
    expect(formPlanRun(JOB_C, 1)).toMatchObject({ state: "failed", error: "could-not-start" });
    expect(dropped).toHaveBeenCalledTimes(1);
    expect(formPlanStarted(r, JOB_C, 1)).toBe(false);
  });

  it("formPlanInFlight names the plan of a job that waits or runs, and nothing once it has ended", async () => {
    await plan(JOB);
    await plan(JOB_B);
    await plan(JOB_C);
    expect(formPlanInFlight(JOB)).toBe(1);
    expect(formPlanInFlight(JOB_C)).toBe(1); // queued
    expect(formPlanInFlight(JOB_D)).toBeNull();
    cancelFormPlanRun(JOB_C, 1);
    expect(formPlanInFlight(JOB_C)).toBeNull();
  });
});

describe("cancelling a waiting plan", () => {
  it("does not give back what its caller reserved (a cancel must not be a free probe), and clears only that plan's folder with jf form-plan clear <job> <n>", async () => {
    const dropped = vi.fn();
    const clears: string[][] = [];
    setJfRunner(formPlanJf({ jobs: JOBS, other: async (args) => { if (args[1] === "clear") clears.push([...args]); return { code: 0, stdout: "", stderr: "" }; } }).runner);
    await plan(JOB);
    await plan(JOB_B);
    expect(await plan(JOB_C, {}, "extension", { onDropped: dropped })).toMatchObject({ ok: true, status: { state: "queued" } });
    expect(cancelFormPlanRun(JOB_C, 1)).toBe(true);
    await waitFor(() => clears.length === 1);
    expect(clears).toEqual([["form-plan", "clear", JOB_C, "1"]]);
    expect(dropped).not.toHaveBeenCalled();
    expect(formPlanRun(JOB_C, 1)).toMatchObject({ state: "cancelled" });
  });

  it("a waiting answer that is cancelled still gives its reservation back (only the plan lane changed)", async () => {
    const dropped = vi.fn();
    setJfRunner(answerJf({ jobs: JOBS, statusOf: () => "tailored" }).runner);
    const answer = (job: string, hooks = {}) => startRun(r.cfg, "answer", job, "manager", { question: "Why this role?" }, hooks);
    await answer(JOB);
    await answer(JOB_B);
    expect(await answer(JOB_C, { onDropped: dropped })).toMatchObject({ ok: true, status: { state: "queued" } });
    expect(cancelAnswerRun(JOB_C, 1)).toBe(true);
    expect(dropped).toHaveBeenCalledTimes(1);
  });
});

describe("cancelFormPlanOfJob: a job leaving tailored stops its plan, queued or running", () => {
  it("stops the running plan of the job and no other job's, and says nothing is there for a job with no plan", async () => {
    await plan(JOB);
    await plan(JOB_B);
    await waitFor(() => formPlanStarted(r, JOB, 1) && formPlanStarted(r, JOB_B, 1));
    expect(cancelFormPlanOfJob(JOB)).toBe(true);
    await waitFor(() => formPlanRun(JOB, 1)?.state === "cancelled");
    expect(formPlanRun(JOB_B, 1)).toMatchObject({ state: "running" });
    expect(cancelFormPlanOfJob(JOB)).toBe(false);
    expect(cancelFormPlanOfJob(JOB_D)).toBe(false);
  });

  it("takes a waiting plan out of the list too", async () => {
    await plan(JOB);
    await plan(JOB_B);
    await plan(JOB_C);
    expect(formPlanInFlight(JOB_C)).toBe(1);
    expect(cancelFormPlanOfJob(JOB_C)).toBe(true);
    expect(formPlanInFlight(JOB_C)).toBeNull();
    expect(formPlanRun(JOB_C, 1)).toMatchObject({ state: "cancelled" });
  });
});

describe("what a start checks, and what it mints", () => {
  it("passes the inventory to jf form-plan request on stdin and never to the argv or the environment of the child", async () => {
    const jf = formPlanJf({ jobs: JOBS });
    setJfRunner(jf.runner);
    expect(await plan(JOB)).toMatchObject({ ok: true, status: { formPlan: 1 } });
    expect(jf.requests).toEqual([{ args: ["form-plan", "request", JOB], stdin: INVENTORY, via: "panel" }]);
    await waitFor(() => formPlanStarted(r, JOB, 1));
    const seen = formPlanRecord(r, JOB, 1);
    expect(seen.argv.slice(0, 2)).toEqual(["-p", `/jf-form-plan-headless ${JOB} 1`]);
    expect(seen.env).toMatchObject({ JF_RUN_KIND: "form-plan", JF_RUN_JOB: JOB, JF_RUN_FORM_PLAN: "1" });
    expect(seen.env.JF_RUN_ANSWER).toBeUndefined();
    expect(seen.argv.join(" ")).not.toContain("Brightwater");
    expect(Object.values(seen.env).join("\n")).not.toContain("Brightwater");
    expect(seen.argv[seen.argv.indexOf("--tools") + 1]).toBe("Read,Write,Bash");
    expect(seen.argv[seen.argv.indexOf("--max-budget-usd") + 1]).toBe("1.5");
    expect(seen.argv[seen.argv.indexOf("--max-turns") + 1]).toBe("20");
  });

  it("the manager's door is the manager to jf, and each run gets the next number of its job", async () => {
    const jf = formPlanJf({ jobs: JOBS });
    setJfRunner(jf.runner);
    expect(await plan(JOB, {}, "manager")).toMatchObject({ ok: true, status: { via: "manager", formPlan: 1 } });
    expect(await plan(JOB, {}, "extension")).toMatchObject({ ok: true, status: { formPlan: 2 } });
    expect(jf.requests.map((request) => request.via)).toEqual(["manager", "panel"]);
    await waitFor(() => formPlanStarted(r, JOB, 1) && formPlanStarted(r, JOB, 2));
    expect(formPlanRecord(r, JOB, 2).argv[1]).toBe(`/jf-form-plan-headless ${JOB} 2`);
  });

  it("a job in a status other than tailored is a 422, and the unknown job a 404, with nothing minted", async () => {
    const jf = formPlanJf({ jobs: JOBS, statusOf: (job) => (job === JOB ? "pursue" : "tailored") });
    setJfRunner(jf.runner);
    expect(await plan(JOB)).toMatchObject({ ok: false, code: 422 });
    expect(await plan("2026-10-30-nobody-vp")).toMatchObject({ ok: false, code: 404 });
    expect(jf.requests).toHaveLength(0);
    expect(listRuns()).toEqual([]);
  });

  it.each(["found", "scored", "pursue", "applied", "screen", "interview", "dismissed", "rejected", "withdrawn", "skip"])("a job in %s may not take a plan", async (status) => {
    setJfRunner(formPlanJf({ jobs: JOBS, statusOf: () => status }).runner);
    expect(await plan(JOB)).toMatchObject({ ok: false, code: 422 });
  });

  it("a bad inventory or job is a 400 and nothing is minted", async () => {
    const jf = formPlanJf({ jobs: JOBS });
    setJfRunner(jf.runner);
    const bad: [string, Record<string, unknown>][] = [
      ["no inventory", { inventory: undefined }], ["not text", { inventory: 42 }], ["object", { inventory: { fields: [] } }], ["empty", { inventory: "" }], ["blank", { inventory: "  \n " }],
      ["over 512 KB", { inventory: "x".repeat(512 * 1024 + 1) }], ["over 512 KB in bytes", { inventory: "é".repeat(256 * 1024 + 1) }],
    ];
    for (const [name, over] of bad) expect(await plan(JOB, over), name).toMatchObject({ ok: false, code: 400 });
    expect(await startRun(r.cfg, "form-plan", "../x", "extension", { inventory: INVENTORY })).toMatchObject({ ok: false, code: 400 });
    expect(await startRun(r.cfg, "form-plan", undefined, "extension", { inventory: INVENTORY })).toMatchObject({ ok: false, code: 400 });
    expect(await startRun(r.cfg, "form-plan", JOB, "extension", {})).toMatchObject({ ok: false, code: 400 });
    expect(jf.requests).toHaveLength(0);
    expect(await plan(JOB, { inventory: "x".repeat(512 * 1024) })).toMatchObject({ ok: true }); // the largest inventory is fine
  });

  it("an inventory with a label that is withheld comes back as the withheld signal: onWithheld fires, the refusal is a 422 carrying jf's words, no run starts", async () => {
    const onWithheld = vi.fn();
    const onDropped = vi.fn();
    setJfRunner(formPlanJf({ jobs: JOBS, refuse: JF_FORM_PLAN_WITHHELD }).runner);
    const refused = await plan(JOB, {}, "extension", { onWithheld, onDropped });
    expect(refused).toMatchObject({ ok: false, code: 422 });
    expect((refused as { error: string }).error).toContain("may not be sent to a planning run");
    expect(onWithheld).toHaveBeenCalledTimes(1);
    expect(onDropped).not.toHaveBeenCalled();
    expect(existsSync(path.join(r.dir, "argv.json"))).toBe(false);
  });

  it("the withheld sentence with another exit code, or another sentence with exit 2, is not the withheld signal", async () => {
    const onWithheld = vi.fn();
    setJfRunner(formPlanJf({ jobs: JOBS, refuse: JF_FORM_PLAN_WITHHELD, code: 1 }).runner);
    expect(await plan(JOB, {}, "extension", { onWithheld })).toMatchObject({ ok: false, code: 422 });
    setJfRunner(formPlanJf({ jobs: JOBS, refuse: "the form has more than 150 fields" }).runner);
    const refused = await plan(JOB, {}, "extension", { onWithheld });
    expect(refused).toMatchObject({ ok: false, code: 422 });
    expect((refused as { error: string }).error).toContain("more than 150 fields");
    expect(onWithheld).not.toHaveBeenCalled();
  });

  it("a refusal jf words in its own way (a disk error that names a path) is a fixed sentence: no stderr reaches the caller, in either lane", async () => {
    const disk = "[Errno 28] No space left on device: '/Users/someone/projects/job-finder/tracker/jobs/x/form-plans/1/request.json'";
    setJfRunner(formPlanJf({ jobs: JOBS, refuse: disk }).runner);
    const refused = await plan(JOB);
    expect(refused).toEqual({ ok: false, code: 422, error: "Claude could not be started: the plan request could not be set up." });
    setJfRunner(answerJf({ jobs: JOBS, statusOf: () => "tailored", refuse: disk }).runner);
    const answer = await startRun(r.cfg, "answer", JOB, "manager", { question: "Why this role?" });
    expect(answer).toEqual({ ok: false, code: 422, error: "Claude could not be started: the answer request could not be set up." });
  });

  it.each([
    ["a plan", "the form has more than 150 fields", "the form has more than 150 fields"],
    ["a plan", "error: [Errno 13] Permission denied: '/Users/x/tracker' the form inventory is over 512 KB", "the form inventory is over 512 KB"],
    ["a plan", "error: all 99 plan numbers of this job are used", "all 99 plan numbers of this job are used"],
    ["a plan", "error: no such job", "no such job"],
    ["an answer", "error: the question is empty", "the question is empty"],
    ["an answer", "error: the job has no posting text (jd.md)", "the job has no posting text (jd.md)"],
    ["an answer", "error: all 99 answer numbers of this job are used", "all 99 answer numbers of this job are used"],
    ["an answer", "error: a job in status found takes no answer draft (allowed: pursue, tailored, applied, screen, interview)", "a job in status found takes no answer draft (allowed: pursue, tailored, applied, screen, interview)"],
  ] as const)("a known jf sentence for %s comes through as its own words and nothing around it: %s", async (kind, stderr, words) => {
    if (kind === "a plan") {
      setJfRunner(formPlanJf({ jobs: JOBS, refuse: stderr.replace(/^error: /, "") }).runner);
      expect(await plan(JOB)).toEqual({ ok: false, code: 422, error: `Claude could not be started: ${words}.` });
      return;
    }
    setJfRunner(answerJf({ jobs: JOBS, statusOf: () => "tailored", refuse: stderr.replace(/^error: /, "") }).runner);
    expect(await startRun(r.cfg, "answer", JOB, "manager", { question: "Why this role?" })).toEqual({ ok: false, code: 422, error: `Claude could not be started: ${words}.` });
  });

  it("an unavailable runner (a main branch, no command file) is a 422 before anything is minted", async () => {
    const jf = formPlanJf({ jobs: JOBS });
    setJfRunner(jf.runner);
    setRunnerTestHooks({ branch: async () => "main" });
    expect(await plan(JOB)).toMatchObject({ ok: false, code: 422 });
    expect(jf.requests).toHaveLength(0);
    expect((await availability("form-plan", r.cfg, JOB)).available).toBe(false);
    setRunnerTestHooks({ branch: async () => "jobs/2026-10-25-local" });
    expect((await availability("form-plan", r.cfg, JOB)).available).toBe(true);
  });

  it("a runner-settings file without the Write hook is a 422 before anything is minted", async () => {
    const jf = formPlanJf({ jobs: JOBS });
    setJfRunner(jf.runner);
    const file = path.join(r.cfg.repo, ".claude", "runner-settings.json");
    const settings = JSON.parse(readFileSync(file, "utf8")) as { hooks: { PreToolUse: { matcher: string }[] } };
    settings.hooks.PreToolUse = settings.hooks.PreToolUse.filter((entry) => entry.matcher !== "Write");
    writeFileSync(file, JSON.stringify(settings));
    expect(await plan(JOB)).toMatchObject({ ok: false, code: 422 });
    expect(jf.requests).toHaveLength(0);
  });
});

describe("how a form-plan run ends, as the runner remembers it", () => {
  const endsWith = async (config: Record<string, unknown>) => {
    r.configure({ stdoutEarly: streamOf([init]), sleepMs: 0, ...config });
    expect(await plan(JOB)).toMatchObject({ ok: true });
    await waitFor(() => formPlanRun(JOB, 1)?.state !== "running");
  };

  it("a clean run leaves nothing in memory: the files decide", async () => {
    await endsWith({ stdout: resultJson({ result: "Planned.\nFORM_PLAN_RESULT: ok" }) });
    await waitFor(() => !existsSync(path.join(runLogDir(r.cfg), "active.pid")));
    expect(formPlanRun(JOB, 1)).toBeNull();
  });

  it("a budget stop is failed with budget", async () => {
    await endsWith({ stdout: resultJson({ subtype: "error_max_budget_usd", is_error: true, result: "" }), exitCode: 1 });
    expect(formPlanRun(JOB, 1)).toMatchObject({ state: "failed", error: "budget" });
  });

  it("a run that says failed, one that says nothing, and one that crashed are told apart (ANSWER_RESULT is not its marker)", async () => {
    await endsWith({ stdout: resultJson({ result: "FORM_PLAN_RESULT: failed" }) });
    expect(formPlanRun(JOB, 1)).toMatchObject({ state: "failed", error: "reported-failure" });
    r.configure({ stdoutEarly: streamOf([init]), sleepMs: 0, stdout: resultJson({ result: "I wrote it." }) });
    await plan(JOB_B);
    await waitFor(() => formPlanRun(JOB_B, 1)?.state === "failed");
    expect(formPlanRun(JOB_B, 1)).toMatchObject({ error: "no-result" });
    r.configure({ stdoutEarly: streamOf([init]), sleepMs: 0, stdout: resultJson({ result: "ANSWER_RESULT: ok" }) });
    await plan(JOB_C);
    await waitFor(() => formPlanRun(JOB_C, 1)?.state === "failed");
    expect(formPlanRun(JOB_C, 1)).toMatchObject({ error: "no-result" });
    r.configure({ stdoutEarly: streamOf([init]), sleepMs: 0, stdout: "", exitCode: 3 });
    await plan(JOB_D);
    await waitFor(() => formPlanRun(JOB_D, 1)?.state === "failed");
    expect(formPlanRun(JOB_D, 1)).toMatchObject({ error: "claude-error" });
  });

  it("a timeout is failed with timeout", async () => {
    setRunnerTestHooks({ timings: { timeoutMs: 150, graceMs: 100 } });
    expect(await plan(JOB)).toMatchObject({ ok: true });
    await waitFor(() => formPlanRun(JOB, 1)?.state === "failed", 6000);
    expect(formPlanRun(JOB, 1)).toMatchObject({ state: "failed", error: "timeout" });
  });

  it("a cancelled run is cancelled, and a second cancel and a cancel of an unknown plan are false", async () => {
    expect(await plan(JOB)).toMatchObject({ ok: true });
    expect(cancelFormPlanRun(JOB, 1)).toBe(true);
    await waitFor(() => formPlanRun(JOB, 1)?.state === "cancelled");
    expect(cancelFormPlanRun(JOB, 1)).toBe(false);
    expect(cancelFormPlanRun(JOB, 77)).toBe(false);
  });

  it("only the last 50 failed or cancelled plans are remembered", async () => {
    r.configure({ stdoutEarly: streamOf([init]), sleepMs: 0, stdout: resultJson({ result: "FORM_PLAN_RESULT: failed" }) });
    for (let i = 0; i < 52; i += 1) {
      await plan(JOB_B);
      await waitFor(() => formPlanRun(JOB_B, i + 1)?.state === "failed");
    }
    expect(formPlanRun(JOB_B, 1)).toBeNull();
    expect(formPlanRun(JOB_B, 2)).toBeNull();
    expect(formPlanRun(JOB_B, 3)).toMatchObject({ state: "failed" });
    expect(formPlanRun(JOB_B, 52)).toMatchObject({ state: "failed" });
  }, 30_000);

  it("a failed plan is not mixed up with a failed answer of the same job and number", async () => {
    await endsWith({ stdout: resultJson({ result: "FORM_PLAN_RESULT: failed" }) });
    expect(formPlanRun(JOB, 1)).toMatchObject({ state: "failed" });
    expect(answerRun(JOB, 1)).toBeNull();
  });

  it("forgetFormPlanRun drops a failed run's memory and leaves a running one alone", async () => {
    await endsWith({ stdout: resultJson({ result: "FORM_PLAN_RESULT: failed" }) });
    forgetFormPlanRun(JOB, 1);
    expect(formPlanRun(JOB, 1)).toBeNull();
    r.configure({ stdoutEarly: streamOf([init]), stdout: resultJson({ result: "FORM_PLAN_RESULT: ok" }), sleepMs: 30_000 });
    await plan(JOB_B);
    forgetFormPlanRun(JOB_B, 1);
    expect(formPlanRun(JOB_B, 1)).toMatchObject({ state: "running" });
  });

  it("nothing is remembered after a reset (a manager restart): the files decide", async () => {
    await endsWith({ stdout: resultJson({ result: "FORM_PLAN_RESULT: failed" }) });
    resetRunnerForTests();
    expect(formPlanRun(JOB, 1)).toBeNull();
  });
});

describe("every form-plan run ends with one jf form-plan status, so a comp hit is held whether or not anyone polls", () => {
  const seen: string[][] = [];
  const watchStatus = (over: (args: readonly string[]) => Promise<never> | undefined = () => undefined) =>
    setJfRunner(formPlanJf({
      jobs: JOBS,
      other: async (args) => {
        if (args[0] === "form-plan" && args[1] === "status") {
          seen.push([...args]);
          await over(args);
        }
        return { code: 0, stdout: "", stderr: "" };
      },
    }).runner);
  beforeEach(() => {
    seen.length = 0;
    watchStatus();
  });

  it.each([
    ["ok", { stdout: resultJson({ result: "FORM_PLAN_RESULT: ok" }) }],
    ["failed", { stdout: resultJson({ result: "FORM_PLAN_RESULT: failed" }) }],
    ["no result line", { stdout: resultJson({ result: "I wrote it." }) }],
    ["budget", { stdout: resultJson({ subtype: "error_max_budget_usd", is_error: true, result: "" }), exitCode: 1 }],
    ["claude error", { stdout: "", exitCode: 3 }],
  ])("a run that ends %s", async (_name, config) => {
    r.configure({ stdoutEarly: streamOf([init]), sleepMs: 0, ...config });
    expect(await plan(JOB)).toMatchObject({ ok: true });
    await waitFor(() => seen.length > 0);
    expect(seen).toEqual([["form-plan", "status", JOB, "1"]]);
  });

  it("a cancelled run too, and never the answer check", async () => {
    const answerChecks: string[][] = [];
    setJfRunner(formPlanJf({ jobs: JOBS, other: async (args) => { if (args[0] === "answer-status") answerChecks.push([...args]); return { code: 0, stdout: "", stderr: "" }; } }).runner);
    expect(await plan(JOB)).toMatchObject({ ok: true });
    await waitFor(() => formPlanStarted(r, JOB, 1));
    expect(cancelFormPlanRun(JOB, 1)).toBe(true);
    await waitFor(() => formPlanRun(JOB, 1)?.state === "cancelled");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(answerChecks).toEqual([]);
  });

  it("a request that never ran (cancelled while waiting) has no plan to check", async () => {
    await plan(JOB);
    await plan(JOB_B);
    await plan(JOB_C);
    expect(cancelFormPlanRun(JOB_C, 1)).toBe(true);
    expect(seen).toEqual([]);
  });

  it("a check that fails or throws is never thrown: the lane goes on and the next waiting request starts", async () => {
    watchStatus(async () => {
      throw new Error("jf is gone at /Users/x/secret");
    });
    r.configure({ stdoutEarly: streamOf([init]), sleepMs: 0, stdout: resultJson({ result: "FORM_PLAN_RESULT: failed" }) });
    expect(await plan(JOB)).toMatchObject({ ok: true });
    await waitFor(() => seen.length > 0);
    expect(formPlanRun(JOB, 1)).toMatchObject({ state: "failed", error: "reported-failure" });
    expect(await plan(JOB_B)).toMatchObject({ ok: true });
    await waitFor(() => seen.length > 1);
  });
});

describe("the lane's own housekeeping", () => {
  it("lists a running form-plan run in the pid file, and removes the file when the last run leaves", async () => {
    expect(await plan(JOB)).toMatchObject({ ok: true });
    await waitFor(() => formPlanStarted(r, JOB, 1));
    const recorded = JSON.parse(readFileSync(dir("active.pid"), "utf8")) as { runs: { kind: string; job: string }[] };
    expect(recorded.runs).toMatchObject([{ kind: "form-plan", job: JOB }]);
    cancelFormPlanRun(JOB, 1);
    await waitFor(() => !existsSync(dir("active.pid")));
    expect(existsSync(dir("active.pid"))).toBe(false);
  });

  it("log name pattern: form-plan-<job>-<n>-<stamp>.log, so two runs of one job never meet in one file", async () => {
    expect(await plan(JOB)).toMatchObject({ ok: true });
    expect(await plan(JOB)).toMatchObject({ ok: true });
    await waitFor(() => readdirSync(runLogDir(r.cfg)).filter((name) => name.startsWith("form-plan-")).length === 2);
    const logs = readdirSync(runLogDir(r.cfg)).filter((name) => name.startsWith("form-plan-")).sort();
    expect(logs[0]).toMatch(new RegExp(`^form-plan-${JOB}-1-`));
    expect(logs[1]).toMatch(new RegExp(`^form-plan-${JOB}-2-`));
    expect(readFileSync(dir(logs[0]), "utf8")).toContain("# via: extension");
  });

  it("shutdown stops every form-plan child and gives back what each waiting request reserved", async () => {
    const dropped = vi.fn();
    await plan(JOB);
    await plan(JOB_B);
    expect(await plan(JOB_C, {}, "extension", { onDropped: dropped })).toMatchObject({ ok: true, status: { state: "queued" } });
    await waitFor(() => formPlanStarted(r, JOB, 1) && formPlanStarted(r, JOB_B, 1));
    const pids = [formPlanRecord(r, JOB, 1).pid, formPlanRecord(r, JOB_B, 1).pid];
    shutdownRunner();
    for (const pid of pids) expect(await gone(pid)).toBe(true);
    expect(dropped).toHaveBeenCalledTimes(1);
    expect(existsSync(dir("active.pid"))).toBe(false);
    expect(pids.every((pid) => !alive(pid))).toBe(true);
  });

  it("a request that is refused after its caller reserved a slot is not given back by the runner (its caller does that)", async () => {
    const dropped = vi.fn();
    setJfRunner(formPlanJf({ jobs: JOBS, statusOf: () => "pursue" }).runner);
    expect(await plan(JOB, {}, "extension", { onDropped: dropped })).toMatchObject({ ok: false });
    expect(dropped).not.toHaveBeenCalled();
  });

  it("a run that fails after it started does not give its slot back: it was billed", async () => {
    const dropped = vi.fn();
    r.configure({ stdoutEarly: streamOf([init]), sleepMs: 0, stdout: resultJson({ result: "FORM_PLAN_RESULT: failed" }) });
    expect(await plan(JOB, {}, "extension", { onDropped: dropped })).toMatchObject({ ok: true });
    await waitFor(() => formPlanRun(JOB, 1)?.state === "failed");
    expect(dropped).not.toHaveBeenCalled();
  });
});
