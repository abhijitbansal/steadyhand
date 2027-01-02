/**
 * The answer run kind: a drafted answer to one application question. Its rules (runner-config.ts), the files it names, and the hook it is wired
 * through. Nothing here starts `claude`.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ANSWER_FILES, ANSWER_JOB_STATUSES, ANSWER_PARALLEL, ANSWER_SLOTS, ANSWER_TIMEOUT_MS, ALWAYS_DENIED, GMAIL_ALLOWED_TOOLS, GMAIL_OTHER_TOOLS, KINDS, RUN_KINDS, RUN_TIMEOUT_MS,
  budgetFor, buildArgv, buildPrompt, checkRunnerAnswerHooks, maxTurnsFor, runDenies, runOptionsProblem, timeoutFor,
} from "./runner-config";
import { pathRuleNames, valuesAfter } from "./runner-rules-support";

const JOB = "2026-10-21-acme-vp";
const REPO = "/work/job-finder";
const CONFIG_DIR = "/home/me/.config/jf-local";
const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");

const argv = (over: Partial<Parameters<typeof buildArgv>[0]> = {}) =>
  buildArgv({ kind: "answer", job: JOB, repo: REPO, configDir: CONFIG_DIR, settingsFile: `${REPO}/.claude/runner-settings.json`, budgetUsd: budgetFor("answer", {}), maxTurns: maxTurnsFor("answer", {}), options: { answer: 3 }, ...over });

const NINE = [
  ".claude/commands/jf-answer-headless.md", "profile/fact-sheet.md",
  `tracker/jobs/${JOB}/jd.md`, `tracker/jobs/${JOB}/case.yaml`, `tracker/jobs/${JOB}/resume.md`, `tracker/jobs/${JOB}/cover.md`,
  `tracker/jobs/${JOB}/answers/request-3.json`, `tracker/jobs/${JOB}/answers/draft-3.md`, `tracker/jobs/${JOB}/answers/draft-3.claims.yaml`,
];

describe("the answer kind", () => {
  it("is a run kind with its own command, a job, the five statuses and a small budget", () => {
    expect(RUN_KINDS).toEqual(["tailor", "check-email", "find-jobs", "doctor", "answer", "form-plan", "apply"]);
    expect(KINDS.answer).toMatchObject({ command: "jf-answer-headless", needsJob: true, budgetUsd: 1, maxTurns: 12, label: "Draft an answer" });
    expect(KINDS.answer.statuses).toEqual(["pursue", "tailored", "applied", "screen", "interview"]);
    expect(ANSWER_JOB_STATUSES).toEqual(["pursue", "tailored", "applied", "screen", "interview"]);
    expect(KINDS.answer.builtinTools()).toEqual(["Read", "Write", "Bash"]);
    expect(KINDS.answer.handCommand(JOB)).toBe("the manager's Answer a question box");
    expect(budgetFor("answer", {})).toBe(1);
    expect(maxTurnsFor("answer", {})).toBe(12);
    expect(ANSWER_SLOTS).toBe(99);
    expect(ANSWER_PARALLEL).toBe(2);
  });

  it("the command says case.yaml, resume.md and cover.md are read only when they exist, and a missing case.yaml (site off) is normal", () => {
    const command = readFileSync(path.join(REPO_ROOT, ".claude", "commands", "jf-answer-headless.md"), "utf8");
    expect(command).toMatch(/`tracker\/jobs\/<job>\/case\.yaml`[^\n]*only when they exist/);
    expect(command).toMatch(/case-study site is off[^\n]*missing one is normal[^\n]*never fail or stop because of it/);
  });

  it("JF_RUN_BUDGET_USD and JF_RUN_MAX_TURNS can only lower the answer run's budget and turns, as for the doctor", () => {
    expect(budgetFor("answer", { JF_RUN_BUDGET_USD: "10" })).toBe(1);
    expect(budgetFor("answer", { JF_RUN_BUDGET_USD: "0.25" })).toBe(0.25);
    expect(maxTurnsFor("answer", { JF_RUN_MAX_TURNS: "100" })).toBe(12);
    expect(maxTurnsFor("answer", { JF_RUN_MAX_TURNS: "5" })).toBe(5);
    expect(budgetFor("tailor", { JF_RUN_BUDGET_USD: "10" })).toBe(10); // the other kinds still take a raise
  });

  it("has its own five minute timeout; every other kind but the doctor keeps twenty", () => {
    expect(ANSWER_TIMEOUT_MS).toBe(5 * 60_000);
    expect(timeoutFor("answer")).toBe(ANSWER_TIMEOUT_MS);
    for (const kind of RUN_KINDS.filter((k) => k !== "answer" && k !== "doctor" && k !== "form-plan" && k !== "apply")) expect(timeoutFor(kind), kind).toBe(RUN_TIMEOUT_MS);
  });

  it("names its three answer files for a job and a number, repository-relative", () => {
    expect(ANSWER_FILES(JOB, 3)).toEqual([`tracker/jobs/${JOB}/answers/request-3.json`, `tracker/jobs/${JOB}/answers/draft-3.md`, `tracker/jobs/${JOB}/answers/draft-3.claims.yaml`]);
  });

  it("the prompt is the command, the job and the number and nothing the question said", () => {
    expect(buildPrompt("answer", JOB, { answer: 3 })).toBe(`/jf-answer-headless ${JOB} 3`);
    expect(buildPrompt("tailor", JOB)).toBe(`/jf-tailor-headless ${JOB}`);
    expect(argv().slice(0, 2)).toEqual(["-p", `/jf-answer-headless ${JOB} 3`]);
  });

  it("the argv has Read, Write and Bash, the small budget and turn cap, one Bash rule and exactly nine Read rules", () => {
    const args = argv();
    expect(valuesAfter(args, "--tools")).toEqual(["Read,Write,Bash"]);
    expect(valuesAfter(args, "--max-budget-usd")).toEqual(["1"]);
    expect(valuesAfter(args, "--max-turns")).toEqual(["12"]);
    const allowed = valuesAfter(args, "--allowedTools");
    for (const tool of ["WebFetch", "WebSearch", "Agent", "Glob", "Grep", "Skill"]) expect(allowed.some((rule) => rule === tool || rule.startsWith(`${tool}(`)), tool).toBe(false);
    expect(allowed.some((rule) => rule.startsWith("mcp__"))).toBe(false);
    for (const tool of GMAIL_ALLOWED_TOOLS) expect(allowed).not.toContain(tool);
    expect(allowed.filter((rule) => rule.startsWith("Bash("))).toEqual([`Bash(uv run jf answer-guard ${JOB} 3)`]);
    const reads = allowed.filter((rule) => rule.startsWith("Read("));
    expect(reads).toHaveLength(9);
    expect(reads).toEqual(NINE.map((relative) => `Read(//work/job-finder/${relative})`));
    const edits = allowed.filter((rule) => rule.startsWith("Edit("));
    expect(edits).toEqual([`Edit(//work/job-finder/tracker/jobs/${JOB}/answers/draft-3.md)`, `Edit(//work/job-finder/tracker/jobs/${JOB}/answers/draft-3.claims.yaml)`]);
    expect(allowed).toHaveLength(9 + 1 + 2);
  });

  it("the Read rules name no secret, the bank, the settings or another job's files", () => {
    const reads = valuesAfter(argv(), "--allowedTools").filter((rule) => rule.startsWith("Read("));
    for (const secret of ["profile/answer-bank.yaml", "profile/application-answers.md", "profile/private-comp.md", ".claude/runner-settings.json", "scripts/hooks/runner_bash_guard.py",
      `tracker/jobs/${JOB}/job.md`, `tracker/jobs/${JOB}/claims.md`, `tracker/jobs/${JOB}/messages/inbox-1.txt`, "tracker/jobs/2026-10-22-globex-cto/jd.md", `tracker/jobs/${JOB}/answers/draft-4.md`]) {
      expect(reads.some((rule) => pathRuleNames("Read", rule, REPO, path.join(REPO, secret))), secret).toBe(false);
    }
  });

  it("denies every Gmail tool, the job's job.md, jd.md, messages and request file for writing, and the other answer commands", () => {
    const denied = valuesAfter(argv(), "--disallowedTools");
    for (const tool of [...GMAIL_ALLOWED_TOOLS, ...GMAIL_OTHER_TOOLS]) expect(denied, tool).toContain(tool);
    for (const rule of ["Bash(uv run jf answer-request*)", "Bash(uv run jf answer-status*)", "Bash(uv run jf answer-edit*)", "WebFetch", "WebSearch"]) expect(denied, rule).toContain(rule);
    const job = (file: string) => `//work/job-finder/tracker/jobs/${JOB}/${file}`;
    for (const file of ["job.md", "jd.md", "messages/**", "answers/request-3.json"]) {
      expect(denied, file).toContain(`Write(${job(file)})`);
      expect(denied, file).toContain(`Edit(${job(file)})`);
    }
    expect(denied.some((rule) => rule.startsWith("Read(") && pathRuleNames("Read", rule, REPO, path.join(REPO, `tracker/jobs/${JOB}/jd.md`)))).toBe(false); // the posting stays readable
    for (const rule of KINDS.answer.allowedTools(JOB, REPO, [], { answer: 3 })) {
      expect(denied, rule).not.toContain(rule); // a deny beats an allow
      expect(ALWAYS_DENIED, rule).not.toContain(rule);
    }
    expect(denied).toEqual(runDenies(JOB, REPO, CONFIG_DIR, "answer", { answer: 3 }));
  });

  it("needs a whole answer number from 1 to 99, and no other kind takes one", () => {
    for (const bad of [0, 100, 1.5, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => argv({ options: { answer: bad } }), String(bad)).toThrow(/answer number/);
    expect(() => argv({ options: {} })).toThrow(/answer number/);
    for (const good of [1, 3, 99]) expect(() => argv({ options: { answer: good } }), String(good)).not.toThrow();
    expect(() => buildArgv({ kind: "tailor", job: JOB, repo: REPO, configDir: CONFIG_DIR, settingsFile: "/x/s.json", budgetUsd: 5, maxTurns: 40, options: { answer: 1 } })).toThrow(/answer/);
    expect(() => argv({ options: { answer: 3, mode: "free" } })).toThrow();
    expect(runOptionsProblem("find-jobs", "2026-10-26-find-0a1b2c3d", { mode: "boards", answer: 1 })).toMatch(/answer/);
    expect(runOptionsProblem("doctor", "2026-10-26-doctor-0a1b2c3d", { answer: 1 })).toMatch(/answer/);
    expect(runOptionsProblem("answer", JOB, { answer: 3 })).toBeNull();
  });

  it("refuses a job id that is not a job reference", () => {
    expect(() => argv({ job: "../x" })).toThrow();
  });

  it("the command file names no path the Read and Write rules lack", () => {
    const text = readFileSync(path.join(REPO_ROOT, ".claude", "commands", "jf-answer-headless.md"), "utf8");
    const named = [...text.matchAll(/`((?:profile|tracker|\.claude)\/[^`\s]+)`/g)].map((match) => match[1].replace("<job>", JOB).replace(/<n>/g, "3"));
    expect(named.length).toBeGreaterThan(0);
    const rules = KINDS.answer.allowedTools(JOB, REPO, [], { answer: 3 });
    for (const file of named) {
      const absolute = path.join(REPO, file);
      expect(rules.some((rule) => pathRuleNames("Read", rule, REPO, absolute) || pathRuleNames("Edit", rule, REPO, absolute)), file).toBe(true);
    }
  });

  it("the runner settings wire the hooks an answer run needs, and each command file the hook allows exists", () => {
    expect(checkRunnerAnswerHooks(path.join(REPO_ROOT, ".claude", "runner-settings.json"))).toEqual({ ok: true });
    expect(readdirSync(path.join(REPO_ROOT, ".claude", "commands"))).toContain("jf-answer-headless.md");
  });

  it("the hook and the config agree on the answer numbers, the command file and the Read list (drift)", () => {
    const hook = readFileSync(path.join(REPO_ROOT, "scripts", "hooks", "runner_bash_guard.py"), "utf8");
    expect(hook).toContain(`ANSWER_NUMBER = re.compile(r"[1-9][0-9]?")`);
    expect(hook).toContain(`ANSWER_COMMAND_FILE = ".claude/commands/jf-answer-headless.md"`);
    expect(hook).toContain(`ANSWER_JOB_READS = ("jd.md", "case.yaml", "resume.md", "cover.md")`);
  });
});
