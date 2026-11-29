/**
 * Answer runs have their own lane in the runner: two at a time, a waiting list of their own, and no part in anything else the runner does
 * (the tracker write gate, the busy message, the run status, the panel's list, the tailor queue). A fake `claude`, never the real CLI.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDataCache } from "./data";
import { setJfRunner } from "./jf";
import {
  activeRunInfo, answerRun, availability, beginWrite, busyMessage, cancelAnswerRun, cancelRun, extensionRunStatus, forgetAnswerRun, getRunStatus, listRuns, resetRunnerForTests, runLogDir, runnerLoad,
  setRunnerTestHooks, shutdownRunner, startRun,
} from "./runner";
import { ANSWER_PARALLEL } from "./runner-config";
import { JOB, alive, answerJf, answerRecord, answerStarted, gone, localData, resultJson, rig, settled, streamOf, waitFor, type Rig } from "./runner-test-support";
import { UI_TOKEN } from "./test-support";

let r: Rig;
const JOB_B = "2026-10-22-globex-cto";
const JOB_C = "2026-10-23-initech-vp";
const JOB_D = "2026-10-24-umbrella-vp";
const JOB_E = "2026-10-25-hooli-vp";
const JOBS = [JOB, JOB_B, JOB_C, JOB_D, JOB_E];
const QUESTION = "Why do you want this role at Brightwater Robotics? Mention the fleet.";
const init = { type: "system", subtype: "init", session_id: "s1" };
const SEEDS_JSON = JSON.stringify({ company: "Acme", domains: ["acme.ai"], addresses: [], relays: [], query: "(from:acme.ai OR to:acme.ai)" });
const jobMd = `---\nid: ${JOB_B}\ncompany: Acme\nstatus: applied\n---\n## Notes\n`;

const ask = (job: string = JOB, over: Record<string, unknown> = {}, via: "manager" | "extension" = "manager", hooks: { onDropped?: () => void } = {}) =>
  startRun(r.cfg, "answer", job, via, { question: QUESTION, ...over }, hooks);
const dir = (name: string) => path.join(runLogDir(r.cfg), name);

beforeEach(() => {
  resetRunnerForTests();
  resetDataCache();
  r = rig();
  writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-answer-headless.md"), "# stub\n");
  writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-check-email-job.md"), "# stub\n");
  mkdirSync(path.join(r.cfg.root, "tracker", "jobs", JOB_B), { recursive: true });
  writeFileSync(path.join(r.cfg.root, "tracker", "jobs", JOB_B, "job.md"), jobMd);
  setJfRunner(answerJf({ jobs: JOBS }).runner);
  setRunnerTestHooks({ branch: async () => "jobs/2026-10-25-local" });
  Object.assign(process.env, { JF_ROOT: r.cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: "4827", JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: r.cfg.pairTokenFile, JF_LOCAL_REPO: r.cfg.repo });
  r.configure({ stdoutEarly: streamOf([init]), stdout: resultJson({ result: "Drafted.\nANSWER_RESULT: ok" }), sleepMs: 30_000 });
});

afterEach(() => {
  resetRunnerForTests();
  setJfRunner(null);
  resetDataCache();
  delete process.env.JF_CLAUDE_BIN;
});

describe("an answer run is invisible to everything else", () => {
  it("holds back no tracker write, shows in no status or list, and leaves the busy message and the load alone", async () => {
    expect(await ask()).toMatchObject({ ok: true, status: { state: "running", answer: 1 } });
    await waitFor(() => answerStarted(r, JOB, 1));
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
    expect(answerRun(JOB, 1)).toMatchObject({ state: "running", error: null, max_chars: 600 });
  });

  it("a tailor run of another job and a check-email run both start beside it", async () => {
    setJfRunner(answerJf({ jobs: JOBS, other: async (args) => (args[0] === "email-seeds" ? { code: 0, stdout: SEEDS_JSON, stderr: "" } : { code: 0, stdout: "", stderr: "" }) }).runner);
    expect(await ask()).toMatchObject({ ok: true });
    expect(await startRun(r.cfg, "tailor", JOB_C)).toMatchObject({ ok: true, status: { state: "running" } });
    await waitFor(() => listRuns().some((s) => s.state === "running"));
    expect(listRuns().filter((s) => s.state === "running")).toHaveLength(1); // the tailor run alone
    cancelRun({ job: JOB_C });
    await settled();
    resetDataCache();
    expect(await startRun(r.cfg, "check-email", JOB_B)).toMatchObject({ ok: true, status: { state: "running" } });
    expect(answerRun(JOB, 1)?.state).toBe("running");
  });

  it("an answer run of another job starts while a tailor run or a check-email run is active", async () => {
    setJfRunner(answerJf({ jobs: JOBS, other: async (args) => (args[0] === "email-seeds" ? { code: 0, stdout: SEEDS_JSON, stderr: "" } : { code: 0, stdout: "", stderr: "" }) }).runner);
    expect(await startRun(r.cfg, "tailor", JOB_C)).toMatchObject({ ok: true });
    expect(await ask(JOB)).toMatchObject({ ok: true, status: { state: "running" } });
    cancelRun({ job: JOB_C });
    await settled();
    resetDataCache();
    expect(await startRun(r.cfg, "check-email", JOB_B)).toMatchObject({ ok: true });
    expect(await ask(JOB_D)).toMatchObject({ ok: true, status: { state: "running" } });
  });

  it("a Cancel with no target stops the one tailor run, never an answer run beside it, and a lone answer run is not what Cancel finds", async () => {
    expect(await ask()).toMatchObject({ ok: true });
    expect(await startRun(r.cfg, "tailor", JOB_C)).toMatchObject({ ok: true });
    await waitFor(() => answerStarted(r, JOB, 1) && listRuns().length === 1);
    expect(cancelRun().state).not.toBe("idle");
    await settled();
    expect(getRunStatus(JOB_C).state).toBe("cancelled");
    expect(answerRun(JOB, 1)).toMatchObject({ state: "running" });
    expect(cancelRun().state).toBe("cancelled"); // the finished tailor run is the newest finished run; nothing was cancelled by this call
    expect(answerRun(JOB, 1)).toMatchObject({ state: "running" });
  });

  it("with three tailor runs active and one queued, an answer request still starts at once", async () => {
    for (const job of [JOB_B, JOB_C, JOB_D]) expect(await startRun(r.cfg, "tailor", job)).toMatchObject({ ok: true, status: { state: "running" } });
    expect(await startRun(r.cfg, "tailor", JOB_E)).toMatchObject({ ok: true, status: { state: "queued" } });
    expect(await ask(JOB)).toMatchObject({ ok: true, status: { state: "running", answer: 1 } });
  });

  it("a search that ends while an answer run is active still starts its scoring run", async () => {
    const SEARCH = "2026-10-26-find-0a1b2c3d";
    const SCORING = "2026-10-26-find-0a1b2c3e";
    const newRuns: string[][] = [];
    writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-find-jobs-headless.md"), "# stub\n");
    mkdirSync(path.join(r.cfg.root, "profile"), { recursive: true });
    writeFileSync(path.join(r.cfg.root, "profile", "search-criteria.public.md"), "## Titles\nDirector\n");
    setJfRunner(answerJf({
      jobs: JOBS,
      other: async (args) => {
        if (args[0] === "candidates" && args[1] === "new-run") {
          newRuns.push([...args]);
          const id = newRuns.length === 1 ? SEARCH : SCORING;
          const folder = path.join(r.cfg.root, "tracker", "candidates", id);
          mkdirSync(folder, { recursive: true });
          writeFileSync(path.join(folder, "candidates.json"), JSON.stringify({ run: id, mode: "boards", via: "manager", started: null, received: 1, items: id === SEARCH ? [{ id: "c1", status: "new", subscores: null }] : [] }));
          return { code: 0, stdout: `${id}\n`, stderr: "" };
        }
        return { code: 0, stdout: "", stderr: "" };
      },
    }).runner);
    setRunnerTestHooks({ autoScore: true });
    expect(await ask()).toMatchObject({ ok: true });
    await waitFor(() => answerStarted(r, JOB, 1));
    r.configure({ stdout: resultJson({ result: 'Done.\nFIND_JOBS_RESULT: {"candidates": 0, "skipped": 0, "gmail_unavailable": false, "notes": []}' }) });
    expect(await startRun(r.cfg, "find-jobs", undefined, "manager", { mode: "boards" })).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(newRuns.some((args) => args.includes("score") && args.includes(SEARCH))).toBe(true), { timeout: 4000 });
    expect(answerRun(JOB, 1)?.state).toBe("running");
  });
});

describe("the answer lane: two at a time, then a list of its own", () => {
  it("runs two at once and queues the third, which starts when one ends", async () => {
    expect(ANSWER_PARALLEL).toBe(2);
    const first = await ask(JOB);
    const second = await ask(JOB_B);
    const third = await ask(JOB_C);
    expect(first).toMatchObject({ ok: true, status: { state: "running", answer: 1 } });
    expect(second).toMatchObject({ ok: true, status: { state: "running", answer: 1 } });
    expect(third).toMatchObject({ ok: true, status: { state: "queued", answer: 1 } });
    await waitFor(() => answerStarted(r, JOB, 1) && answerStarted(r, JOB_B, 1));
    expect(answerStarted(r, JOB_C, 1)).toBe(false);
    expect(answerRun(JOB_C, 1)).toMatchObject({ state: "queued", error: null });
    expect(cancelAnswerRun(JOB, 1)).toBe(true);
    await waitFor(() => answerStarted(r, JOB_C, 1));
    expect(answerRun(JOB_C, 1)).toMatchObject({ state: "running" });
    expect(answerRun(JOB, 1)).toMatchObject({ state: "cancelled" });
  });

  it("a full waiting list is a 409 with a sentence, and nothing is minted for the refused request", async () => {
    const jf = answerJf({ jobs: JOBS });
    setJfRunner(jf.runner);
    const jobs = [JOB, JOB_B, JOB_C, JOB_D, JOB_E];
    for (let i = 0; i < ANSWER_PARALLEL + 10; i += 1) expect(await ask(jobs[i % jobs.length]), String(i)).toMatchObject({ ok: true });
    const minted = jf.requests.length;
    const refused = await ask(JOB_C);
    expect(refused).toMatchObject({ ok: false, code: 409 });
    expect((refused as { error: string }).error).toMatch(/waiting/i);
    expect(jf.requests).toHaveLength(minted);
  });

  it("two requests at once for the last seat: one is taken, the other is a 409 and mints nothing", async () => {
    const jf = answerJf({ jobs: JOBS });
    setJfRunner(jf.runner);
    for (let i = 0; i < ANSWER_PARALLEL + 9; i += 1) await ask(JOBS[i % JOBS.length]);
    const [a, b] = await Promise.all([ask(JOB_C), ask(JOB_D)]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(jf.requests).toHaveLength(ANSWER_PARALLEL + 9 + 1);
  });

  it("refuses to start for a job whose documents are being drafted, or waiting to be", async () => {
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: true });
    expect(await ask(JOB)).toMatchObject({ ok: false, code: 409 });
    for (const job of [JOB_B, JOB_C]) expect(await startRun(r.cfg, "tailor", job)).toMatchObject({ ok: true });
    expect(await startRun(r.cfg, "tailor", JOB_D)).toMatchObject({ ok: true, status: { state: "queued" } });
    expect(await ask(JOB_D)).toMatchObject({ ok: false, code: 409 }); // queued counts too
    expect(await ask(JOB_E)).toMatchObject({ ok: true });
  });

  it("a waiting request whose job has started drafting in the meantime does not run, and gives back what it reserved", async () => {
    const dropped = vi.fn();
    await ask(JOB);
    await ask(JOB_B);
    expect(await ask(JOB_C, {}, "manager", { onDropped: dropped })).toMatchObject({ ok: true, status: { state: "queued" } });
    expect(await startRun(r.cfg, "tailor", JOB_C)).toMatchObject({ ok: true });
    cancelAnswerRun(JOB, 1);
    await waitFor(() => answerRun(JOB_C, 1)?.state === "failed");
    expect(answerRun(JOB_C, 1)).toMatchObject({ state: "failed", error: "could-not-start" });
    expect(dropped).toHaveBeenCalledTimes(1);
    expect(answerStarted(r, JOB_C, 1)).toBe(false);
  });
});

describe("what a start checks, and what it mints", () => {
  it("passes the question to jf answer-request on stdin and never to the argv or the environment of the child", async () => {
    const jf = answerJf({ jobs: JOBS });
    setJfRunner(jf.runner);
    expect(await ask(JOB, { maxChars: 450 })).toMatchObject({ ok: true, status: { answer: 1 } });
    expect(jf.requests).toEqual([{ args: ["answer-request", JOB, "--max-chars", "450"], stdin: QUESTION, via: "manager" }]);
    await waitFor(() => answerStarted(r, JOB, 1));
    const seen = answerRecord(r, JOB, 1);
    expect(seen.argv.slice(0, 2)).toEqual(["-p", `/jf-answer-headless ${JOB} 1`]);
    expect(seen.env).toMatchObject({ JF_RUN_KIND: "answer", JF_RUN_JOB: JOB, JF_RUN_ANSWER: "1" });
    expect(seen.argv.join(" ")).not.toContain("Brightwater");
    expect(Object.values(seen.env).join("\n")).not.toContain("Brightwater");
    expect(seen.argv[seen.argv.indexOf("--tools") + 1]).toBe("Read,Write,Bash");
  });

  it("the panel's door is the panel to jf, and the default length is 600", async () => {
    const jf = answerJf({ jobs: JOBS });
    setJfRunner(jf.runner);
    expect(await ask(JOB, {}, "extension")).toMatchObject({ ok: true, status: { via: "extension" } });
    expect(jf.requests[0]).toMatchObject({ args: ["answer-request", JOB, "--max-chars", "600"], via: "panel" });
  });

  it("each run gets the next number of its job", async () => {
    expect(await ask(JOB)).toMatchObject({ status: { answer: 1 } });
    expect(await ask(JOB)).toMatchObject({ status: { answer: 2 } });
    await waitFor(() => answerStarted(r, JOB, 1) && answerStarted(r, JOB, 2));
    expect(answerRecord(r, JOB, 2).argv[1]).toBe(`/jf-answer-headless ${JOB} 2`);
  });

  it("a job in a status that takes no answer is a 422, and the unknown job a 404, with nothing minted", async () => {
    const jf = answerJf({ jobs: JOBS, statusOf: (job) => (job === JOB ? "found" : "pursue") });
    setJfRunner(jf.runner);
    expect(await ask(JOB)).toMatchObject({ ok: false, code: 422 });
    expect(await ask("2026-10-30-nobody-vp")).toMatchObject({ ok: false, code: 404 });
    expect(jf.requests).toHaveLength(0);
    expect(listRuns()).toEqual([]);
  });

  it.each(["pursue", "tailored", "applied", "screen", "interview"])("a job in %s may take an answer", async (status) => {
    setJfRunner(answerJf({ jobs: JOBS, statusOf: () => status }).runner);
    expect(await ask(JOB)).toMatchObject({ ok: true });
  });

  it.each(["dismissed", "rejected", "withdrawn", "declined", "accepted", "ghosted", "skip", "scored", "found"])("a job in %s may not", async (status) => {
    setJfRunner(answerJf({ jobs: JOBS, statusOf: () => status }).runner);
    expect(await ask(JOB)).toMatchObject({ ok: false, code: 422 });
  });

  it("a bad question, length or job is a 400 and nothing is minted", async () => {
    const jf = answerJf({ jobs: JOBS });
    setJfRunner(jf.runner);
    const bad: [string, Record<string, unknown>][] = [
      ["no question", { question: undefined }], ["not text", { question: 42 }], ["empty", { question: "" }], ["blank", { question: "  \n " }],
      ["over 4000", { question: "x".repeat(4001) }], ["length low", { maxChars: 99 }], ["length high", { maxChars: 2001 }], ["length text", { maxChars: "600" }], ["length fraction", { maxChars: 600.5 }],
    ];
    for (const [name, over] of bad) expect(await ask(JOB, over), name).toMatchObject({ ok: false, code: 400 });
    expect(await startRun(r.cfg, "answer", "../x", "manager", { question: QUESTION })).toMatchObject({ ok: false, code: 400 });
    expect(await startRun(r.cfg, "answer", undefined, "manager", { question: QUESTION })).toMatchObject({ ok: false, code: 400 });
    expect(await startRun(r.cfg, "answer", JOB, "extension", {})).toMatchObject({ ok: false, code: 400 });
    expect(jf.requests).toHaveLength(0);
    expect(await ask(JOB, { question: "x".repeat(4000) })).toMatchObject({ ok: true }); // the longest question is fine
  });

  it("jf's own refusal (no posting text, all numbers used) is a 422 carrying its words, and no run starts", async () => {
    setJfRunner(answerJf({ jobs: JOBS, refuse: "the job has no posting text (jd.md)" }).runner);
    const refused = await ask(JOB);
    expect(refused).toMatchObject({ ok: false, code: 422 });
    expect((refused as { error: string }).error).toContain("no posting text");
    expect(existsSync(path.join(r.dir, "argv.json"))).toBe(false);
  });

  it("an unavailable runner (no settings hook, a main branch) is a 422 before anything is minted", async () => {
    const jf = answerJf({ jobs: JOBS });
    setJfRunner(jf.runner);
    setRunnerTestHooks({ branch: async () => "main" });
    expect(await ask(JOB)).toMatchObject({ ok: false, code: 422 });
    expect(jf.requests).toHaveLength(0);
    expect((await availability("answer", r.cfg, JOB)).available).toBe(false);
    setRunnerTestHooks({ branch: async () => "jobs/2026-10-25-local" });
    expect((await availability("answer", r.cfg, JOB)).available).toBe(true);
  });

  it("a local settings file with allow rules refuses the run before anything is minted", async () => {
    const jf = answerJf({ jobs: JOBS });
    setJfRunner(jf.runner);
    writeFileSync(path.join(r.cfg.repo, ".claude", "settings.local.json"), JSON.stringify({ permissions: { allow: ["Bash(ls)"] } })); // the local settings check refuses a run
    expect(await ask(JOB)).toMatchObject({ ok: false, code: 422 });
    expect(jf.requests).toHaveLength(0); // refused before the mint
  });
});

describe("how an answer run ends, as the runner remembers it", () => {
  const endsWith = async (config: Record<string, unknown>) => {
    r.configure({ stdoutEarly: streamOf([init]), sleepMs: 0, ...config });
    expect(await ask(JOB)).toMatchObject({ ok: true });
    await waitFor(() => answerRun(JOB, 1)?.state !== "running");
  };

  it("a clean run leaves nothing in memory: the files decide", async () => {
    await endsWith({ stdout: resultJson({ result: "Drafted.\nANSWER_RESULT: ok" }) });
    await waitFor(() => !existsSync(path.join(runLogDir(r.cfg), "active.pid")));
    expect(answerRun(JOB, 1)).toBeNull();
  });

  it("a budget stop is failed with budget", async () => {
    await endsWith({ stdout: resultJson({ subtype: "error_max_budget_usd", is_error: true, result: "" }), exitCode: 1 });
    expect(answerRun(JOB, 1)).toMatchObject({ state: "failed", error: "budget", max_chars: 600 });
  });

  it("a run that says failed, one that says nothing, and one that crashed are told apart", async () => {
    await endsWith({ stdout: resultJson({ result: "ANSWER_RESULT: failed" }) });
    expect(answerRun(JOB, 1)).toMatchObject({ state: "failed", error: "reported-failure" });
    r.configure({ stdoutEarly: streamOf([init]), sleepMs: 0, stdout: resultJson({ result: "I wrote it." }) });
    await ask(JOB_B);
    await waitFor(() => answerRun(JOB_B, 1)?.state === "failed");
    expect(answerRun(JOB_B, 1)).toMatchObject({ error: "no-result" });
    r.configure({ stdoutEarly: streamOf([init]), sleepMs: 0, stdout: "", exitCode: 3 });
    await ask(JOB_C);
    await waitFor(() => answerRun(JOB_C, 1)?.state === "failed");
    expect(answerRun(JOB_C, 1)).toMatchObject({ error: "claude-error" });
  });

  it("a timeout is failed with timeout", async () => {
    setRunnerTestHooks({ timings: { timeoutMs: 150, graceMs: 100 } });
    expect(await ask(JOB)).toMatchObject({ ok: true });
    await waitFor(() => answerRun(JOB, 1)?.state === "failed", 6000);
    expect(answerRun(JOB, 1)).toMatchObject({ state: "failed", error: "timeout" });
  });

  it("a cancelled run is cancelled, and only the last 50 failed or cancelled runs are remembered", async () => {
    expect(await ask(JOB)).toMatchObject({ ok: true });
    expect(cancelAnswerRun(JOB, 1)).toBe(true);
    await waitFor(() => answerRun(JOB, 1)?.state === "cancelled");
    expect(cancelAnswerRun(JOB, 1)).toBe(false);
    expect(cancelAnswerRun(JOB, 77)).toBe(false);
    r.configure({ stdoutEarly: streamOf([init]), sleepMs: 0, stdout: resultJson({ result: "ANSWER_RESULT: failed" }) });
    for (let i = 0; i < 52; i += 1) {
      await ask(JOB_B);
      await waitFor(() => answerRun(JOB_B, i + 1)?.state === "failed");
    }
    expect(answerRun(JOB, 1)).toBeNull(); // pushed out by the newer ones
    expect(answerRun(JOB_B, 52)).toMatchObject({ state: "failed" });
    expect(answerRun(JOB_B, 2)).toBeNull();
    expect(answerRun(JOB_B, 3)).toMatchObject({ state: "failed" });
  }, 30_000);

  it("forgetAnswerRun drops a failed run's memory and leaves a running one alone", async () => {
    await endsWith({ stdout: resultJson({ result: "ANSWER_RESULT: failed" }) });
    expect(answerRun(JOB, 1)).toMatchObject({ state: "failed" });
    forgetAnswerRun(JOB, 1);
    expect(answerRun(JOB, 1)).toBeNull();
    r.configure({ stdoutEarly: streamOf([init]), stdout: resultJson({ result: "ANSWER_RESULT: ok" }), sleepMs: 30_000 });
    await ask(JOB_B);
    forgetAnswerRun(JOB_B, 1);
    expect(answerRun(JOB_B, 1)).toMatchObject({ state: "running" });
  });

  it("nothing is remembered after a reset (a manager restart): the files decide", async () => {
    await endsWith({ stdout: resultJson({ result: "ANSWER_RESULT: failed" }) });
    resetRunnerForTests();
    expect(answerRun(JOB, 1)).toBeNull();
  });
});

describe("every answer run ends with one jf answer-status, so a comp hit is deleted whether or not anyone polls", () => {
  const seen: string[][] = [];
  const watchStatus = (over: (args: readonly string[]) => Promise<never> | undefined = () => undefined) =>
    setJfRunner(answerJf({
      jobs: JOBS,
      other: async (args) => {
        if (args[0] === "answer-status") {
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
    ["ok", { stdout: resultJson({ result: "ANSWER_RESULT: ok" }) }],
    ["failed", { stdout: resultJson({ result: "ANSWER_RESULT: failed" }) }],
    ["no result line", { stdout: resultJson({ result: "I wrote it." }) }],
    ["budget", { stdout: resultJson({ subtype: "error_max_budget_usd", is_error: true, result: "" }), exitCode: 1 }],
    ["claude error", { stdout: "", exitCode: 3 }],
  ])("a run that ends %s", async (_name, config) => {
    r.configure({ stdoutEarly: streamOf([init]), sleepMs: 0, ...config });
    expect(await ask(JOB)).toMatchObject({ ok: true });
    await waitFor(() => seen.length > 0);
    expect(seen).toEqual([["answer-status", JOB, "1"]]);
  });

  it("a cancelled run and a timed-out run too", async () => {
    expect(await ask(JOB)).toMatchObject({ ok: true });
    await waitFor(() => answerStarted(r, JOB, 1));
    expect(cancelAnswerRun(JOB, 1)).toBe(true);
    await waitFor(() => seen.length === 1);
    expect(seen).toEqual([["answer-status", JOB, "1"]]);
    setRunnerTestHooks({ timings: { timeoutMs: 150, graceMs: 100 } });
    expect(await ask(JOB_B)).toMatchObject({ ok: true });
    await waitFor(() => seen.length === 2, 6000);
    expect(seen[1]).toEqual(["answer-status", JOB_B, "1"]);
  });

  it("a request that never ran (cancelled while waiting) has no draft to check", async () => {
    await ask(JOB);
    await ask(JOB_B);
    await ask(JOB_C);
    expect(cancelAnswerRun(JOB_C, 1)).toBe(true);
    expect(seen).toEqual([]);
  });

  it("a check that fails or throws is never thrown: the lane goes on and the next waiting request starts", async () => {
    watchStatus(async () => {
      throw new Error("jf is gone at /Users/x/secret");
    });
    r.configure({ stdoutEarly: streamOf([init]), sleepMs: 0, stdout: resultJson({ result: "ANSWER_RESULT: failed" }) });
    expect(await ask(JOB)).toMatchObject({ ok: true });
    await waitFor(() => seen.length > 0);
    expect(answerRun(JOB, 1)).toMatchObject({ state: "failed", error: "reported-failure" });
    expect(await ask(JOB_B)).toMatchObject({ ok: true });
    await waitFor(() => seen.length > 1);
  });
});

describe("a waiting request is checked again before it starts", () => {
  const fill = async (dropped: () => void) => {
    await ask(JOB);
    await ask(JOB_B);
    expect(await ask(JOB_C, {}, "manager", { onDropped: dropped })).toMatchObject({ ok: true, status: { state: "queued" } });
    await waitFor(() => answerStarted(r, JOB, 1) && answerStarted(r, JOB_B, 1));
  };

  it("one that was queued on a branch the owner has since left for main does not run, ends could-not-start and gives back what it reserved", async () => {
    const dropped = vi.fn();
    await fill(dropped);
    setRunnerTestHooks({ branch: async () => "main" });
    cancelAnswerRun(JOB, 1);
    await waitFor(() => answerRun(JOB_C, 1)?.state === "failed");
    expect(answerRun(JOB_C, 1)).toMatchObject({ state: "failed", error: "could-not-start" });
    expect(dropped).toHaveBeenCalledTimes(1);
    expect(answerStarted(r, JOB_C, 1)).toBe(false);
  });

  it("one whose job has since been dismissed does not run either", async () => {
    const dropped = vi.fn();
    let status = "pursue";
    setJfRunner(answerJf({ jobs: JOBS, statusOf: (job) => (job === JOB_C ? status : "pursue") }).runner);
    await fill(dropped);
    status = "dismissed";
    resetDataCache();
    cancelAnswerRun(JOB, 1);
    await waitFor(() => answerRun(JOB_C, 1)?.state === "failed");
    expect(answerRun(JOB_C, 1)).toMatchObject({ state: "failed", error: "could-not-start" });
    expect(dropped).toHaveBeenCalledTimes(1);
    expect(answerStarted(r, JOB_C, 1)).toBe(false);
  });

  it("one that is still allowed runs, and a request that arrives meanwhile waits behind it", async () => {
    const dropped = vi.fn();
    await fill(dropped);
    cancelAnswerRun(JOB, 1);
    await waitFor(() => answerRun(JOB, 1)?.state === "cancelled");
    expect(await ask(JOB_D)).toMatchObject({ ok: true, status: { state: "queued" } }); // the head took the place that cancel freed
    await waitFor(() => answerStarted(r, JOB_C, 1));
    expect(answerStarted(r, JOB_D, 1)).toBe(false);
    expect(answerRun(JOB_C, 1)).toMatchObject({ state: "running" });
    expect(dropped).not.toHaveBeenCalled();
  });
});

describe("a request being checked again before it starts is still a waiting request", () => {
  /** Fills the lane (two running, JOB_C waiting), then makes the next re-check hang until `release()` so a poll can land inside it. */
  const holdTheRecheck = async (dropped: () => void) => {
    await ask(JOB);
    await ask(JOB_B);
    expect(await ask(JOB_C, {}, "extension", { onDropped: dropped })).toMatchObject({ ok: true, status: { state: "queued" } });
    await waitFor(() => answerStarted(r, JOB, 1) && answerStarted(r, JOB_B, 1));
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    setRunnerTestHooks({ branch: async () => { await gate; return "jobs/2026-10-25-local"; } });
    cancelAnswerRun(JOB, 1); // frees a place when the child is gone: JOB_C then leaves the list and is checked again
    await waitFor(() => answerRun(JOB, 1)?.state === "cancelled");
    return release;
  };

  it("is reported queued, with its length, and not as nothing in memory", async () => {
    const release = await holdTheRecheck(vi.fn());
    expect(answerRun(JOB_C, 1)).toEqual({ state: "queued", error: null, max_chars: 600 });
    release();
    await waitFor(() => answerStarted(r, JOB_C, 1));
  });

  it("the answer service reads it as queued (never failed with no-result) and refuses an edit while it waits", async () => {
    const { checkAnswer, readAnswer } = await import("./answers");
    const release = await holdTheRecheck(vi.fn());
    expect(await readAnswer(r.cfg, JOB_C, 1)).toMatchObject({ ok: true, answer: { state: "queued", error: null } });
    expect(await checkAnswer(r.cfg, JOB_C, 1, "My own words.")).toMatchObject({ ok: false, status: 409, code: "running" });
    release();
    await waitFor(() => answerStarted(r, JOB_C, 1));
  });

  it("can be cancelled: it never launches, ends cancelled, gives back what it reserved once, and the next waiting request gets the place", async () => {
    const dropped = vi.fn();
    const release = await holdTheRecheck(dropped);
    expect(cancelAnswerRun(JOB_C, 1)).toBe(true);
    expect(answerRun(JOB_C, 1)).toMatchObject({ state: "cancelled" });
    expect(dropped).toHaveBeenCalledTimes(1);
    release();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(answerStarted(r, JOB_C, 1)).toBe(false);
    expect(dropped).toHaveBeenCalledTimes(1);
    expect(await ask(JOB_D)).toMatchObject({ ok: true }); // the place the cancelled request held is free again
    await waitFor(() => answerStarted(r, JOB_D, 1));
  });
});

describe("a run that fails after it started", () => {
  it("does not give its panel slot back: it was billed (only a child that never started does, runner-answer-spawn.test.ts)", async () => {
    const dropped = vi.fn();
    r.configure({ stdoutEarly: streamOf([init]), sleepMs: 0, stdout: resultJson({ result: "ANSWER_RESULT: failed" }) });
    expect(await ask(JOB, {}, "extension", { onDropped: dropped })).toMatchObject({ ok: true });
    await waitFor(() => answerRun(JOB, 1)?.state === "failed");
    expect(dropped).not.toHaveBeenCalled();
  });
});

describe("the lane's own housekeeping", () => {
  it("lists a running answer run in the pid file, and removes the file when the last run leaves", async () => {
    expect(await ask(JOB)).toMatchObject({ ok: true });
    await waitFor(() => answerStarted(r, JOB, 1));
    const recorded = JSON.parse(readFileSync(dir("active.pid"), "utf8")) as { runs: { kind: string; job: string }[] };
    expect(recorded.runs).toMatchObject([{ kind: "answer", job: JOB }]);
    cancelAnswerRun(JOB, 1);
    await waitFor(() => !existsSync(dir("active.pid")));
    expect(existsSync(dir("active.pid"))).toBe(false);
  });

  it("names each log with the answer number, so two runs of one job never meet in one file", async () => {
    expect(await ask(JOB)).toMatchObject({ ok: true });
    expect(await ask(JOB)).toMatchObject({ ok: true });
    await waitFor(() => readdirSync(runLogDir(r.cfg)).filter((name) => name.startsWith("answer-")).length === 2);
    const logs = readdirSync(runLogDir(r.cfg)).filter((name) => name.startsWith("answer-")).sort();
    expect(logs[0]).toMatch(new RegExp(`^answer-${JOB}-1-`));
    expect(logs[1]).toMatch(new RegExp(`^answer-${JOB}-2-`));
    expect(readFileSync(dir(logs[0]), "utf8")).toContain("# via: manager");
  });

  it("trims answer logs in a group of their own: twenty a day must not push a tailor or find log out", async () => {
    mkdirSync(runLogDir(r.cfg), { recursive: true, mode: 0o700 });
    const old = (name: string, hours: number) => {
      writeFileSync(dir(name), "x");
      const at = new Date(Date.now() - hours * 3_600_000);
      utimesSync(dir(name), at, at);
    };
    for (let i = 0; i < 9; i += 1) old(`tailor-${JOB}-2026-01-0${i + 1}.log`, 100 + i);
    for (let i = 0; i < 14; i += 1) old(`answer-${JOB}-${i + 1}-2026-01-01.log`, 50 + i);
    expect(await ask(JOB_B)).toMatchObject({ ok: true });
    await waitFor(() => readdirSync(runLogDir(r.cfg)).some((name) => name.startsWith(`answer-${JOB_B}-`)));
    const names = readdirSync(runLogDir(r.cfg));
    expect(names.filter((name) => name.startsWith("tailor-"))).toHaveLength(9);
    expect(names.filter((name) => name.startsWith("answer-")).length).toBeLessThanOrEqual(10);
  });

  it("shutdown stops every answer child and gives back what each waiting request reserved", async () => {
    const dropped = vi.fn();
    await ask(JOB);
    await ask(JOB_B);
    expect(await ask(JOB_C, {}, "manager", { onDropped: dropped })).toMatchObject({ ok: true, status: { state: "queued" } });
    await waitFor(() => answerStarted(r, JOB, 1) && answerStarted(r, JOB_B, 1));
    const pids = [answerRecord(r, JOB, 1).pid, answerRecord(r, JOB_B, 1).pid];
    shutdownRunner();
    for (const pid of pids) expect(await gone(pid)).toBe(true);
    expect(dropped).toHaveBeenCalledTimes(1);
    expect(existsSync(dir("active.pid"))).toBe(false);
    expect(pids.every((pid) => !alive(pid))).toBe(true);
  });

  it("a cancelled waiting request gives back what it reserved, once", async () => {
    const dropped = vi.fn();
    await ask(JOB);
    await ask(JOB_B);
    await ask(JOB_C, {}, "manager", { onDropped: dropped });
    expect(cancelAnswerRun(JOB_C, 1)).toBe(true);
    expect(dropped).toHaveBeenCalledTimes(1);
    expect(answerRun(JOB_C, 1)).toMatchObject({ state: "cancelled" });
    shutdownRunner();
    expect(dropped).toHaveBeenCalledTimes(1);
  });

  it("a request that is refused after its caller reserved a slot is not given back by the runner (its caller does that)", async () => {
    const dropped = vi.fn();
    setJfRunner(answerJf({ jobs: JOBS, statusOf: () => "found" }).runner);
    expect(await ask(JOB, {}, "manager", { onDropped: dropped })).toMatchObject({ ok: false });
    expect(dropped).not.toHaveBeenCalled();
  });

  it("the tailor runs' own tests still see an idle runner after an answer run ends", async () => {
    r.configure({ stdoutEarly: streamOf([init]), sleepMs: 0, stdout: resultJson({ result: "ANSWER_RESULT: ok" }) });
    expect(await ask(JOB)).toMatchObject({ ok: true });
    await waitFor(() => existsSync(path.join(r.dir, "pid.txt")) && !existsSync(dir("active.pid")));
    expect(listRuns()).toEqual([]);
    expect(getRunStatus().state).toBe("idle");
    expect(localData()).toContain("jobs");
  });
});
