/**
 * The form-plan run kind: a plan for one application form (`/jf-form-plan-headless <job> <n>`). Its rules (runner-config.ts), the files it names and the
 * hook it is wired through. Nothing here starts `claude`. The run reads page text through its request file, so what it may read, write and run is the
 * security boundary these tests pin.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ALWAYS_DENIED, FORM_PLAN_DRAFTS, FORM_PLAN_FILES, FORM_PLAN_JOB_STATUSES, FORM_PLAN_PARALLEL, FORM_PLAN_SLOTS, FORM_PLAN_TIMEOUT_MS, GMAIL_ALLOWED_TOOLS, GMAIL_OTHER_TOOLS, KINDS,
  RUN_KINDS, RUN_TIMEOUT_MS, budgetFor, buildArgv, buildPrompt, checkRunnerFormPlanHooks, maxTurnsFor, runDenies, runOptionsProblem, timeoutFor,
} from "./runner-config";
import { JF_FORM_PLAN_WITHHELD } from "./runner";
import { bashRuleMatches, pathRuleNames, valuesAfter } from "./runner-rules-support";

const JOB = "2026-10-21-acme-vp";
const REPO = "/work/job-finder";
const CONFIG_DIR = "/home/me/.config/jf-local";
const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
const N = 3;

const argv = (over: Partial<Parameters<typeof buildArgv>[0]> = {}) =>
  buildArgv({ kind: "form-plan", job: JOB, repo: REPO, configDir: CONFIG_DIR, settingsFile: `${REPO}/.claude/runner-settings.json`, budgetUsd: budgetFor("form-plan", {}), maxTurns: maxTurnsFor("form-plan", {}), options: { formPlan: N }, ...over });

const folder = `tracker/jobs/${JOB}/form-plans/${N}`;
const FIXED = ["request.json", "hint.json", "bank-index.json", "values.json", "plan.json"].map((name) => `${folder}/${name}`);
const DRAFT_FILES = Array.from({ length: 10 }, (_, i) => [`${folder}/draft-${i + 1}.md`, `${folder}/draft-${i + 1}.claims.yaml`]).flat();
const READS = [
  ".claude/commands/jf-form-plan-headless.md", "profile/fact-sheet.md", ...["jd.md", "case.yaml", "resume.md", "cover.md"].map((name) => `tracker/jobs/${JOB}/${name}`), ...FIXED, ...DRAFT_FILES,
];
const WRITES = [`${folder}/plan.json`, ...DRAFT_FILES];

const sub = (name: string) => `uv run jf form-plan ${name} ${JOB} ${N}`;

describe("the form-plan kind", () => {
  it("is a run kind with its own command, a job, the tailored status only and its own budget", () => {
    expect(RUN_KINDS).toEqual(["tailor", "check-email", "find-jobs", "doctor", "answer", "form-plan", "apply"]);
    expect(KINDS["form-plan"]).toMatchObject({ command: "jf-form-plan-headless", needsJob: true, budgetUsd: 1.5, maxTurns: 20, label: "Plan a form" });
    expect(KINDS["form-plan"].statuses).toEqual(["tailored"]);
    expect(FORM_PLAN_JOB_STATUSES).toEqual(["tailored"]);
    expect(KINDS["form-plan"].builtinTools()).toEqual(["Read", "Write", "Bash"]);
    expect(KINDS["form-plan"].handCommand(JOB)).toBe("the panel's Plan with Claude button");
    expect(FORM_PLAN_SLOTS).toBe(99);
    expect(FORM_PLAN_PARALLEL).toBe(2);
    expect(FORM_PLAN_DRAFTS).toBe(10);
  });

  it("budget defaults to 1.5 and env only lowers it; turns default 20 and env only lowers them", () => {
    expect(budgetFor("form-plan", {})).toBe(1.5);
    expect(budgetFor("form-plan", { JF_RUN_BUDGET_USD: "10" })).toBe(1.5);
    expect(budgetFor("form-plan", { JF_RUN_BUDGET_USD: "0.25" })).toBe(0.25);
    expect(budgetFor("form-plan", { JF_RUN_BUDGET_USD: "nonsense" })).toBe(1.5);
    expect(maxTurnsFor("form-plan", {})).toBe(20);
    expect(maxTurnsFor("form-plan", { JF_RUN_MAX_TURNS: "100" })).toBe(20);
    expect(maxTurnsFor("form-plan", { JF_RUN_MAX_TURNS: "5" })).toBe(5);
    expect(budgetFor("tailor", { JF_RUN_BUDGET_USD: "10" })).toBe(10); // the other kinds still take a raise
  });

  it("has its own timeout; the answer run and the doctor keep theirs and every other kind keeps twenty minutes", () => {
    expect(timeoutFor("form-plan")).toBe(FORM_PLAN_TIMEOUT_MS);
    expect(FORM_PLAN_TIMEOUT_MS).toBeLessThan(RUN_TIMEOUT_MS);
    for (const kind of RUN_KINDS.filter((k) => k !== "answer" && k !== "doctor" && k !== "form-plan" && k !== "apply")) expect(timeoutFor(kind), kind).toBe(RUN_TIMEOUT_MS);
  });

  it("names the five fixed files of a plan folder for a job and a number, repository-relative", () => {
    expect(FORM_PLAN_FILES(JOB, N)).toEqual(FIXED);
  });

  it("the prompt is the command, the job and the number and nothing the form said", () => {
    expect(buildPrompt("form-plan", JOB, { formPlan: N })).toBe(`/jf-form-plan-headless ${JOB} ${N}`);
    expect(argv().slice(0, 2)).toEqual(["-p", `/jf-form-plan-headless ${JOB} ${N}`]);
  });

  it("allow list is exactly the files above: Read, Write (as Edit rules) and the two Bash commands", () => {
    const args = argv();
    expect(valuesAfter(args, "--tools")).toEqual(["Read,Write,Bash"]);
    expect(valuesAfter(args, "--max-budget-usd")).toEqual(["1.5"]);
    expect(valuesAfter(args, "--max-turns")).toEqual(["20"]);
    const allowed = valuesAfter(args, "--allowedTools");
    for (const tool of ["WebFetch", "WebSearch", "Agent", "Glob", "Grep", "Skill"]) expect(allowed.some((rule) => rule === tool || rule.startsWith(`${tool}(`)), tool).toBe(false);
    expect(allowed.some((rule) => rule.startsWith("mcp__"))).toBe(false);
    for (const tool of GMAIL_ALLOWED_TOOLS) expect(allowed).not.toContain(tool);
    expect(allowed.filter((rule) => rule.startsWith("Read("))).toEqual(READS.map((relative) => `Read(//work/job-finder/${relative})`));
    expect(allowed.filter((rule) => rule.startsWith("Edit("))).toEqual(WRITES.map((relative) => `Edit(//work/job-finder/${relative})`));
    expect(allowed.some((rule) => rule.startsWith("Write("))).toBe(false); // a path-scoped Write rule is inert, so none is emitted
    expect(allowed).toHaveLength(READS.length + WRITES.length + 2);
    expect(READS).toHaveLength(31);
    expect(WRITES).toHaveLength(21);
  });

  it("writes are only plan.json and draft files 1..10", () => {
    const edits = valuesAfter(argv(), "--allowedTools").filter((rule) => rule.startsWith("Edit("));
    for (const relative of WRITES) expect(edits.some((rule) => pathRuleNames("Edit", rule, REPO, path.join(REPO, relative))), relative).toBe(true);
    for (const relative of [
      `${folder}/draft-11.md`, `${folder}/draft-11.claims.yaml`, `${folder}/draft-0.md`, `${folder}/draft-1.user.md`, `${folder}/draft-1.txt`, `${folder}/plan.json.bak`,
      `tracker/jobs/${JOB}/form-plans/${N + 1}/plan.json`, `tracker/jobs/${JOB}/form-plans/${N + 1}/draft-1.md`, `tracker/jobs/2026-10-22-globex-cto/form-plans/${N}/plan.json`,
      `tracker/jobs/${JOB}/job.md`, `tracker/jobs/${JOB}/resume.md`, `tracker/jobs/${JOB}/answers/draft-${N}.md`, "profile/fact-sheet.md", "tracker/INDEX.md",
    ]) {
      expect(edits.some((rule) => pathRuleNames("Edit", rule, REPO, path.join(REPO, relative))), relative).toBe(false);
    }
  });

  it("bash is exactly values and check for this job and n", () => {
    const bash = valuesAfter(argv(), "--allowedTools").filter((rule) => rule.startsWith("Bash("));
    expect(bash).toEqual([`Bash(${sub("values")})`, `Bash(${sub("check")})`]);
  });

  it("the Read rules name no secret, the bank, the settings, another job's files or the applicant's files", () => {
    const reads = valuesAfter(argv(), "--allowedTools").filter((rule) => rule.startsWith("Read("));
    for (const secret of [
      "profile/answer-bank.yaml", "profile/application-answers.md", "profile/private-comp.md", ".claude/runner-settings.json", "scripts/hooks/runner_bash_guard.py", ".claude/commands/jf-answer-headless.md",
      `tracker/jobs/${JOB}/job.md`, `tracker/jobs/${JOB}/claims.md`, `tracker/jobs/${JOB}/messages/inbox-1.txt`, "tracker/jobs/2026-10-22-globex-cto/jd.md",
      `${folder}/user.json`, `${folder}/draft-1.user.md`, `${folder}/draft-11.md`, `tracker/jobs/${JOB}/form-plans/${N + 1}/request.json`, `tracker/jobs/${JOB}/answers/request-1.json`,
    ]) {
      expect(reads.some((rule) => pathRuleNames("Read", rule, REPO, path.join(REPO, secret))), secret).toBe(false);
    }
  });

  it("user.json, request.json and values.json are not writable (nor hint.json, bank-index.json or the applicant's draft files), and user files are not readable", () => {
    const denied = valuesAfter(argv(), "--disallowedTools");
    const job = (file: string) => `//work/job-finder/tracker/jobs/${JOB}/${file}`;
    for (const file of ["job.md", "jd.md", "messages/**", `form-plans/${N}/request.json`, `form-plans/${N}/hint.json`, `form-plans/${N}/bank-index.json`, `form-plans/${N}/values.json`, `form-plans/${N}/user.json`, `form-plans/${N}/*.user.md`]) {
      expect(denied, file).toContain(`Write(${job(file)})`);
      expect(denied, file).toContain(`Edit(${job(file)})`);
    }
    for (const file of [`form-plans/${N}/user.json`, `form-plans/${N}/*.user.md`]) expect(denied, file).toContain(`Read(${job(file)})`);
    expect(denied.some((rule) => rule.startsWith("Read(") && pathRuleNames("Read", rule, REPO, path.join(REPO, `tracker/jobs/${JOB}/jd.md`)))).toBe(false); // the posting stays readable
    expect(denied.some((rule) => rule.startsWith("Read(") && pathRuleNames("Read", rule, REPO, path.join(REPO, `${folder}/request.json`)))).toBe(false); // the request stays readable
  });

  it("denies every Gmail tool, the web, the other jf form-plan commands, the answer commands and the bank", () => {
    const denied = valuesAfter(argv(), "--disallowedTools");
    for (const tool of [...GMAIL_ALLOWED_TOOLS, ...GMAIL_OTHER_TOOLS]) expect(denied, tool).toContain(tool);
    for (const rule of [
      "Bash(uv run jf form-plan request*)", "Bash(uv run jf form-plan status*)", "Bash(uv run jf form-plan edit*)", "Bash(uv run jf form-plan resolve*)", "Bash(uv run jf form-plan clear*)",
      "Bash(uv run jf answer-*)", "Bash(uv run jf bank*)", "WebFetch", "WebSearch",
    ]) expect(denied, rule).toContain(rule);
    for (const rule of KINDS["form-plan"].allowedTools(JOB, REPO, [], { formPlan: N })) {
      expect(denied, rule).not.toContain(rule); // a deny beats an allow
      expect(ALWAYS_DENIED, rule).not.toContain(rule);
    }
    expect(denied).toEqual(runDenies(JOB, REPO, CONFIG_DIR, "form-plan", { formPlan: N }));
  });

  it("no deny rule matches the two commands the run may run (a deny beats an allow, so one that did would stop the run)", () => {
    const denied = valuesAfter(argv(), "--disallowedTools").filter((rule) => rule.startsWith("Bash("));
    for (const command of [sub("values"), sub("check")]) {
      for (const rule of denied) expect(bashRuleMatches(rule, command), `${rule} vs ${command}`).toBe(false);
    }
    for (const command of [`uv run jf form-plan request ${JOB}`, `uv run jf form-plan status ${JOB} ${N}`, `uv run jf form-plan edit ${JOB} ${N}`, `uv run jf form-plan resolve ${JOB} ${N}`, `uv run jf form-plan clear ${JOB}`, `uv run jf answer-guard ${JOB} ${N}`]) {
      expect(denied.some((rule) => bashRuleMatches(rule, command)), command).toBe(true);
    }
  });

  it("answer bank and private files denied", () => {
    const denied = valuesAfter(argv(), "--disallowedTools");
    for (const name of ["answer-bank.yaml", "private-comp.md", "application-answers.md", "private-answers.yaml"]) {
      expect(denied.some((rule) => rule.startsWith("Read(") && rule.includes(name)), name).toBe(true);
    }
    expect(denied).toContain(`Read(/${CONFIG_DIR}/**)`);
  });

  it("needs a whole plan number from 1 to 99, and no other kind takes one", () => {
    for (const bad of [0, 100, 1.5, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => argv({ options: { formPlan: bad } }), String(bad)).toThrow(/plan number/);
    expect(() => argv({ options: {} })).toThrow(/plan number/);
    for (const good of [1, 3, 99]) expect(() => argv({ options: { formPlan: good } }), String(good)).not.toThrow();
    expect(() => buildArgv({ kind: "tailor", job: JOB, repo: REPO, configDir: CONFIG_DIR, settingsFile: "/x/s.json", budgetUsd: 5, maxTurns: 40, options: { formPlan: 1 } })).toThrow(/plan/);
    expect(() => argv({ options: { formPlan: 3, mode: "free" } })).toThrow();
    expect(() => argv({ options: { formPlan: 3, answer: 3 } })).toThrow();
    expect(runOptionsProblem("answer", JOB, { answer: 1, formPlan: 1 })).toMatch(/plan/);
    expect(runOptionsProblem("find-jobs", "2026-10-26-find-0a1b2c3d", { mode: "boards", formPlan: 1 })).toMatch(/plan/);
    expect(runOptionsProblem("doctor", "2026-10-26-doctor-0a1b2c3d", { formPlan: 1 })).toMatch(/plan/);
    expect(runOptionsProblem("form-plan", JOB, { formPlan: 3 })).toBeNull();
  });

  it("refuses a job id that is not a job reference", () => {
    expect(() => argv({ job: "../x" })).toThrow();
  });

  it("the command file names no path the Read and Write rules lack", () => {
    const text = readFileSync(path.join(REPO_ROOT, ".claude", "commands", "jf-form-plan-headless.md"), "utf8");
    const named = [...text.matchAll(/`((?:profile|tracker|\.claude)\/[^`\s]+)`/g)].map((match) => match[1].replace("<job>", JOB).replace(/<n>/g, String(N)));
    expect(named.length).toBeGreaterThan(0);
    const rules = KINDS["form-plan"].allowedTools(JOB, REPO, [], { formPlan: N });
    for (const file of named.flatMap((name) => (name.includes("<k>") ? Array.from({ length: 10 }, (_, i) => name.replace("<k>", String(i + 1))) : [name]))) {
      const absolute = path.join(REPO, file);
      expect(rules.some((rule) => pathRuleNames("Read", rule, REPO, absolute) || pathRuleNames("Edit", rule, REPO, absolute)), file).toBe(true);
    }
  });

  it("the command file names the two commands the run may run and no other jf command", () => {
    const text = readFileSync(path.join(REPO_ROOT, ".claude", "commands", "jf-form-plan-headless.md"), "utf8");
    const commands = new Set([...text.matchAll(/`(uv run jf [^`]+)`/g)].map((match) => match[1].replace("<job>", JOB).replace("<n>", String(N))));
    expect(commands).toEqual(new Set([sub("values"), sub("check")]));
  });

  it("the runner settings wire the hooks a form-plan run needs, and the command file the hook allows exists", () => {
    expect(checkRunnerFormPlanHooks(path.join(REPO_ROOT, ".claude", "runner-settings.json"))).toEqual({ ok: true });
    expect(readdirSync(path.join(REPO_ROOT, ".claude", "commands"))).toContain("jf-form-plan-headless.md");
  });

  it("drift: the withheld sentence the runner keys on is the one jf form-plan request prints, and it is the SENTENCES entry for the refusal", () => {
    const py = readFileSync(path.join(REPO_ROOT, "jobfinder", "formplan_request.py"), "utf8");
    expect(py).toContain(`"withheld": "${JF_FORM_PLAN_WITHHELD}"`);
  });

  it("drift: TS file lists equal runner_form_plan_guard.py lists", () => {
    const hook = readFileSync(path.join(REPO_ROOT, "scripts", "hooks", "runner_form_plan_guard.py"), "utf8");
    expect(hook).toContain(`FORM_PLAN_NUMBER = re.compile(r"[1-9][0-9]?")`);
    expect(hook).toContain(`FORM_PLAN_COMMAND_FILE = ".claude/commands/jf-form-plan-headless.md"`);
    expect(hook).toContain(`FORM_PLAN_JOB_READS = ("jd.md", "case.yaml", "resume.md", "cover.md")`);
    expect(hook).toContain(`FORM_PLAN_FIXED_FILES = ("request.json", "hint.json", "bank-index.json", "values.json", "plan.json")`);
    expect(hook).toContain(`FORM_PLAN_DRAFTS = ${FORM_PLAN_DRAFTS}`);
    expect(FORM_PLAN_FILES(JOB, N).map((file) => path.posix.basename(file))).toEqual(["request.json", "hint.json", "bank-index.json", "values.json", "plan.json"]);
    expect(hook).toContain(`FORM_PLAN_SUBCOMMANDS = ("values", "check")`);
  });
});
