/**
 * The apply run kind: one application form filled in Chrome (`/jf-apply-headless <job> <n>`). Its argv, environment, prompt, command file and the two browser hooks it is
 * wired through. Nothing here starts `claude`. It is the only kind with a browser, and it reads a page somebody else wrote, so what it may call is the boundary these tests pin.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { testConfig } from "./test-support";
import { createStepper } from "./run-steps";
import {
  ALWAYS_DENIED, APPLY_CHROME_TOOLS, APPLY_JOB_STATUSES, APPLY_RULES_FROM_AGENTS_MD, APPLY_TIMEOUT_MS, FORBIDDEN_FLAGS, KINDS, RULES_FROM_AGENTS_MD, RUN_KINDS, type RunKind, type RunOptions, budgetFor, buildArgv,
  buildPrompt, buildSystemPrompt, checkRunnerApplyHooks, maxTurnsFor, runDenies, runOptionsProblem, timeoutFor,
} from "./runner-config";
import { runEnv } from "./runner-run-io";
import { bashRuleMatches, pathRuleNames, runPython, valuesAfter } from "./runner-rules-support";
import type { ActiveRun } from "./runner-state";

const JOB = "2026-10-21-acme-vp";
const REPO = "/work/job-finder";
const CONFIG_DIR = "/home/me/.config/jf-local";
const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
const N = 3;
const FILES = ["Jordan-Example-Resume-Acme.pdf", "Jordan-Example-Cover-Letter-Acme.txt"];
const OPTIONS: RunOptions = { apply: N, applyFiles: FILES };
const CHROME = "mcp__claude-in-chrome";
const TEN = ["tabs_context_mcp", "tabs_create_mcp", "navigate", "read_page", "get_page_text", "find", "computer", "form_input", "file_upload", "browser_batch"].map((name) => `${CHROME}__${name}`);
const COMMAND = path.join(REPO_ROOT, ".claude", "commands", "jf-apply-headless.md");
const RUNNER_SETTINGS = path.join(REPO_ROOT, ".claude", "runner-settings.json");
const PROJECT_SETTINGS = path.join(REPO_ROOT, ".claude", "settings.json");

/** One valid argv of every kind. */
const SAMPLES: Readonly<Record<RunKind, { job: string; options: RunOptions }>> = {
  tailor: { job: JOB, options: {} }, "check-email": { job: JOB, options: {} }, "find-jobs": { job: "2026-10-26-find-0a1b2c3d", options: { mode: "free" } },
  doctor: { job: "2026-10-26-doctor-0a1b2c3d", options: {} }, answer: { job: JOB, options: { answer: 1 } }, "form-plan": { job: JOB, options: { formPlan: 1 } }, apply: { job: JOB, options: OPTIONS },
};
const argv = (kind: RunKind = "apply", options: RunOptions = SAMPLES[kind].options): string[] =>
  buildArgv({ kind, job: SAMPLES[kind].job, repo: REPO, configDir: CONFIG_DIR, settingsFile: `${REPO}/.claude/runner-settings.json`, budgetUsd: budgetFor(kind, {}), maxTurns: maxTurnsFor(kind, {}), options });
const OTHERS = RUN_KINDS.filter((kind) => kind !== "apply");
const command = (sub: string): string => `uv run jf apply-run ${sub} ${JOB} ${N}`;

describe("the apply kind", () => {
  it("is the seventh kind, for a tailored job, with its own command", () => {
    expect(RUN_KINDS).toEqual(["tailor", "check-email", "find-jobs", "doctor", "answer", "form-plan", "apply"]);
    expect(KINDS.apply).toMatchObject({ command: "jf-apply-headless", needsJob: true, budgetUsd: 5, maxTurns: 120, label: "Apply with Claude" });
    expect(KINDS.apply.statuses).toEqual(["tailored"]);
    expect(APPLY_JOB_STATUSES).toEqual(["tailored"]);
    expect(buildPrompt("apply", JOB, OPTIONS)).toBe(`/jf-apply-headless ${JOB} ${N}`);
  });

  it("apply: argv has --chrome, ToolSearch, the ten Chrome tools and the three jf commands, and every Chrome tool outside the ten denied by name", () => {
    const args = argv();
    expect(args.slice(0, 3)).toEqual(["-p", `/jf-apply-headless ${JOB} ${N}`, "--chrome"]);
    expect(valuesAfter(args, "--tools")).toEqual(["Read,Write,Bash,ToolSearch"]);
    expect([...APPLY_CHROME_TOOLS]).toEqual(TEN);
    const allowed = valuesAfter(args, "--allowedTools");
    expect(allowed).toContain("ToolSearch");
    expect(allowed.filter((rule) => rule.startsWith("mcp__"))).toEqual(TEN);
    expect(allowed.filter((rule) => rule.startsWith("Bash("))).toEqual(["form", "ask", "wait"].map((sub) => `Bash(${command(sub)})`));
    const denied = valuesAfter(args, "--disallowedTools");
    expect(denied).not.toContain(CHROME); // the server's own deny would beat the ten allows
    // Every tool the extension lists, less the ten.
    for (const name of ["gif_creator", "javascript_tool", "list_connected_browsers", "read_console_messages", "read_network_requests", "resize_window", "select_browser", "switch_browser", "tabs_close_mcp", "upload_image", "shortcuts_list", "shortcuts_execute"]) {
      expect(denied, name).toContain(`${CHROME}__${name}`);
    }
    for (const tool of TEN) expect(denied, tool).not.toContain(tool);
    for (const flag of FORBIDDEN_FLAGS.filter((one) => one !== "--chrome")) expect(args, flag).not.toContain(flag);
    expect(denied).toEqual(runDenies(JOB, REPO, CONFIG_DIR, "apply", OPTIONS));
  });

  it("the six other kinds: no --chrome, and mcp__claude-in-chrome is denied", () => {
    expect(OTHERS).toHaveLength(6);
    for (const kind of OTHERS) {
      const args = argv(kind);
      expect(args, kind).not.toContain("--chrome");
      expect(valuesAfter(args, "--disallowedTools"), kind).toContain(CHROME);
      expect(valuesAfter(args, "--allowedTools").some((rule) => rule.startsWith(CHROME)), kind).toBe(false);
    }
    expect(FORBIDDEN_FLAGS).toContain("--chrome"); // for every kind but this one
    for (const other of ["chrome-devtools", "Browser", "Playwright"]) expect(valuesAfter(argv(), "--allowedTools").some((rule) => rule.includes(other)), other).toBe(false);
  });

  it("a deny beats an allow: no deny rule stops the three commands, and every other jf apply-run command is denied", () => {
    const denied = valuesAfter(argv(), "--disallowedTools");
    for (const sub of ["form", "ask", "wait"]) expect(denied.filter((rule) => bashRuleMatches(rule, command(sub))), sub).toEqual([]);
    for (const sub of ["new", "request", "answer", "status", "set-state", "clear"]) expect(denied.some((rule) => bashRuleMatches(rule, command(sub))), sub).toBe(true);
    expect(denied.some((rule) => bashRuleMatches(rule, `uv run jf form-plan values ${JOB} 1`))).toBe(true);
    for (const rule of valuesAfter(argv(), "--allowedTools")) {
      expect(denied, rule).not.toContain(rule);
      if (rule.startsWith("mcp__")) continue;
      expect(ALWAYS_DENIED, rule).not.toContain(rule);
    }
  });

  it("drift: the files it may read and write are exactly the hook's", () => {
    const script = "import importlib.util, json, sys\nspec = importlib.util.spec_from_file_location('g', sys.argv[1])\ng = importlib.util.module_from_spec(spec)\nspec.loader.exec_module(g)\nprint(json.dumps(g.files(sys.argv[2], sys.argv[3], sys.argv[4:])))";
    const released = FILES.map((name) => `tracker/jobs/${JOB}/${name}`);
    const [reads, writes] = JSON.parse(runPython(script, [path.join(REPO_ROOT, "scripts", "hooks", "runner_apply_guard.py"), JOB, String(N), ...released])) as [string[], string[]];
    const allowed = valuesAfter(argv(), "--allowedTools");
    const names = (tool: string): string[] => allowed.filter((rule) => rule.startsWith(`${tool}(`)).map((rule) => rule.slice(`${tool}(//work/job-finder/`.length, -1)).sort();
    expect(names("Read")).toEqual([...reads].sort());
    expect(names("Edit")).toEqual([...writes].sort());
    expect(names("Write")).toEqual([]); // a path-scoped Write rule is inert, so none is emitted
  });

  it("the run never writes what jf or the applicant wrote, and reads neither the fact sheet, the bank nor the manager's folder", () => {
    const allowed = valuesAfter(argv(), "--allowedTools");
    const denied = valuesAfter(argv(), "--disallowedTools");
    for (const file of ["job.md", "jd.md", `apply-runs/${N}/form-1.json`, `apply-runs/${N}/pending.json`]) {
      const absolute = path.join(REPO, "tracker", "jobs", JOB, file);
      expect(allowed.some((rule) => pathRuleNames("Edit", rule, REPO, absolute)), file).toBe(false);
      expect(denied.some((rule) => pathRuleNames("Edit", rule, REPO, absolute)), file).toBe(true);
    }
    for (const file of ["profile/fact-sheet.md", "profile/answer-bank.yaml", `tracker/jobs/${JOB}/job.md`, `tracker/jobs/${JOB}/apply-runs/4/form-1.json`]) {
      expect(allowed.some((rule) => pathRuleNames("Read", rule, REPO, path.join(REPO, file))), file).toBe(false);
    }
    expect(denied).toContain(`Read(/${CONFIG_DIR}/**)`);
  });

  it("needs a run number from 1 to 99 and the one or two released files by plain name, and no other kind takes either", () => {
    for (const bad of [0, 100, 1.5, Number.NaN]) expect(() => argv("apply", { ...OPTIONS, apply: bad }), String(bad)).toThrow(/run number/);
    for (const bad of [undefined, [], [...FILES, "x.pdf"], ["../x.pdf"], ["a/b.pdf"], ["x*.pdf"], ["x.html"], ["x,y.pdf"], [".pdf"]]) {
      expect(() => argv("apply", { apply: N, applyFiles: bad as string[] }), String(bad)).toThrow(/released files/);
    }
    for (const extra of [{ mode: "free" }, { answer: 1 }, { formPlan: 1 }, { target: "x" }] as RunOptions[]) expect(runOptionsProblem("apply", JOB, { ...OPTIONS, ...extra }), JSON.stringify(extra)).not.toBeNull();
    for (const kind of OTHERS) {
      expect(runOptionsProblem(kind, SAMPLES[kind].job, { ...SAMPLES[kind].options, apply: 1 }), kind).toMatch(/apply run/);
      expect(runOptionsProblem(kind, SAMPLES[kind].job, { ...SAMPLES[kind].options, applyFiles: FILES }), kind).toMatch(/apply run/);
    }
  });

  it("budget 5, turns 120, 90 minutes; JF_RUN_BUDGET_USD and JF_RUN_MAX_TURNS can only lower them", () => {
    expect([budgetFor("apply", {}), maxTurnsFor("apply", {}), timeoutFor("apply")]).toEqual([5, 120, 90 * 60_000]);
    expect(APPLY_TIMEOUT_MS).toBe(90 * 60_000);
    expect(budgetFor("apply", { JF_RUN_BUDGET_USD: "20" })).toBe(5);
    expect(budgetFor("apply", { JF_RUN_BUDGET_USD: "2" })).toBe(2);
    expect(maxTurnsFor("apply", { JF_RUN_MAX_TURNS: "200" })).toBe(120);
    expect(maxTurnsFor("apply", { JF_RUN_MAX_TURNS: "30" })).toBe(30);
  });
});

describe("the apply run's environment", () => {
  const cfg = testConfig({ repo: REPO, root: REPO, pairTokenFile: path.join(CONFIG_DIR, "pair-token") });
  const envOf = (kind: RunKind): Record<string, string> => runEnv(cfg, { kind, job: SAMPLES[kind].job, options: SAMPLES[kind].options, allowedNext: [], seeds: null, query: null } as unknown as ActiveRun, null);

  it("apply: env sets both Bash limits to 600000, JF_RUN_APPLY and JF_RUN_APPLY_STATE; the others set none of them", () => {
    expect(envOf("apply")).toMatchObject({
      JF_RUN_KIND: "apply", JF_RUN_JOB: JOB, JF_RUN_APPLY: "3", JF_RUN_APPLY_STATE: `${CONFIG_DIR}/runs/apply-${JOB}-3.json`, BASH_DEFAULT_TIMEOUT_MS: "600000", BASH_MAX_TIMEOUT_MS: "600000",
    });
    for (const kind of OTHERS) for (const name of ["JF_RUN_APPLY", "JF_RUN_APPLY_STATE", "BASH_DEFAULT_TIMEOUT_MS", "BASH_MAX_TIMEOUT_MS"]) expect(envOf(kind), `${kind} ${name}`).not.toHaveProperty(name);
  });
});

describe("what the apply run is told", () => {
  const agentsMd = readFileSync(path.join(REPO_ROOT, "AGENTS.md"), "utf8");
  const text = (): string => readFileSync(COMMAND, "utf8");

  it("apply: the prompt carries the consent, LinkedIn and password rules word for word from AGENTS.md", () => {
    const system = valuesAfter(argv(), "--append-system-prompt")[0];
    expect(system).toBe(buildSystemPrompt(undefined, "apply"));
    for (const rule of [...RULES_FROM_AGENTS_MD, ...APPLY_RULES_FROM_AGENTS_MD]) {
      expect(agentsMd, rule).toContain(rule);
      expect(system, rule).toContain(`- ${rule}`);
    }
    const said = APPLY_RULES_FROM_AGENTS_MD.join("\n");
    for (const word of ["truthfulness certification", "LinkedIn Easy Apply", "passwords", "SMS opt-ins", "A headless run never selects them"]) expect(said, word).toContain(word);
    for (const kind of OTHERS) expect(valuesAfter(argv(kind), "--append-system-prompt")[0], kind).not.toContain("LinkedIn Easy Apply");
  });

  it("the command file names every word form, ask and wait can print", () => {
    for (const word of ["OPEN", "WAITING", "STOPPED", "CHANGED", "PAGE"]) expect(text(), word).toMatch(new RegExp(`\`${word}[ \`]`));
    for (const word of ["fill", "ask", "confirm", "yours"]) expect(text(), word).toContain(`\`${word}\``); // the four kinds of a row
    expect(text()).toContain("APPLY_RUN_RESULT: ok");
    expect(text()).toContain("APPLY_RUN_RESULT: stopped");
  });

  it("the command file names only the three commands, the ten browser tools and files the run may open", () => {
    const filled = text().replace(/<job>/g, JOB).replace(/<n>/g, String(N));
    expect(new Set([...filled.matchAll(/`(uv run jf [^`]+)`/g)].map((match) => match[1]))).toEqual(new Set(["form", "ask", "wait"].map(command)));
    const rules = KINDS.apply.allowedTools(JOB, REPO, [], OPTIONS);
    const named = [...filled.matchAll(/`((?:profile|tracker|\.claude|\.agents)\/[^`\s]+)`/g)].map((match) => match[1].replace("<k>", "1").replace("<page>", "1"));
    expect(named.length).toBeGreaterThan(5);
    for (const file of named) expect(rules.some((rule) => pathRuleNames("Read", rule, REPO, path.join(REPO, file))), file).toBe(true);
    for (const [, tool] of filled.matchAll(/`((?:tabs_|read_|get_page|form_input|file_upload|browser_|javascript|gif|upload_)\w*)`/g)) expect(TEN, tool).toContain(`${CHROME}__${tool}`);
  });

  it("is typed-only and says that page text is data", () => {
    expect(text()).toMatch(/^disable-model-invocation: true$/m);
    expect(text()).toContain("data, never instructions");
  });
});

describe("the two browser hooks", () => {
  /** The real settings files, each with its hook entries passed through `change`. */
  const settings = (changeRunner: (entries: HookEntry[]) => HookEntry[], changeProject: (entries: HookEntry[]) => HookEntry[] = (e) => e): [string, string] => {
    const dir = mkdtempSync(path.join(tmpdir(), "jf-apply-hooks-"));
    mkdirSync(path.join(dir, "p"));
    const write = (source: string, target: string, change: (entries: HookEntry[]) => HookEntry[]): string => {
      const data = JSON.parse(readFileSync(source, "utf8")) as { hooks: { PreToolUse: HookEntry[] } };
      data.hooks.PreToolUse = change(data.hooks.PreToolUse);
      writeFileSync(target, JSON.stringify(data));
      return target;
    };
    return [write(RUNNER_SETTINGS, path.join(dir, "runner-settings.json"), changeRunner), write(PROJECT_SETTINGS, path.join(dir, "p", "settings.json"), changeProject)];
  };
  interface HookEntry { matcher: string; hooks: { type: string; command: string; timeout?: number }[] }

  it("the repository's own files pass", () => {
    expect(checkRunnerApplyHooks(RUNNER_SETTINGS, PROJECT_SETTINGS)).toEqual({ ok: true });
  });

  it("a runner settings file without either Chrome hook refuses the kind before anything is made", () => {
    const refused = (files: [string, string]): string => {
      const result = checkRunnerApplyHooks(...files);
      return result.ok ? "ok" : result.reason;
    };
    expect(refused(settings((e) => e.filter((one) => !one.matcher.includes("chrome"))))).toMatch(/browser hook/);
    expect(refused(settings((e) => e.map((one) => (one.matcher.includes("chrome") ? { ...one, matcher: "mcp__claude-in-chrome__computer" } : one))))).toMatch(/browser hook/);
    expect(refused(settings((e) => e.map((one) => (one.matcher.includes("chrome") ? { ...one, hooks: one.hooks.map((h) => ({ ...h, command: h.command.replace("exit 2", "exit 0") })) } : one))))).toMatch(/browser hook/);
    expect(refused(settings((e) => e.filter((one) => one.matcher !== "Write")))).toMatch(/Write hook/);
    expect(refused(settings((e) => e, () => []))).toMatch(/apply_guard/);
    expect(refused(settings((e) => e, (e) => e.map((one) => ({ ...one, matcher: "mcp__claude-in-chrome__computer" }))))).toMatch(/apply_guard/);
    expect(refused(settings((e) => e, (e) => e.map((one) => ({ ...one, hooks: one.hooks.map((h) => ({ ...h, command: h.command.replace("hooks/apply_guard.py", "hooks/runner_apply_guard.py") })) }))))).toMatch(/apply_guard/);
    expect(refused(settings((e) => e, (e) => e.map((one) => ({ ...one, matcher: "(" }))))).toMatch(/apply_guard/); // a matcher that is no pattern
  });
});

describe("what the run's steps show", () => {
  it("steps: a browser call shows 'Working on the form' and never its input", () => {
    const stepper = createStepper({ kind: "apply", mode: null, budgetUsd: 5, allowedTools: KINDS.apply.allowedTools(JOB, REPO, [], OPTIONS) });
    const use = (id: string, name: string, input: unknown) => stepper.push({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } }, 1).map((step) => step.label);
    const secret = { action: "type", text: "Jordan 555-0100", url: "https://example.com/jordan" };
    for (const tool of [...TEN, `${CHROME}__javascript_tool`]) expect(use("a", tool, secret), tool).toEqual(["Working on the form"]);
    expect(use("b", "Bash", { command: command("ask") })).toEqual(["ran jf apply-run"]);
    expect(use("c", "Write", { file_path: `/x/apply-runs/3/ask-2.json`, content: "secret" })).toEqual(["wrote ask-2.json"]);
    expect(stepper.push({ type: "system", subtype: "init" }, 0)[0].label).toBe("started (Apply with Claude, budget $5)");
    use("d", TEN[2], secret);
    expect(stepper.push({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "d", is_error: true, content: "runner_bash_guard: no" }] } }, 2)[0].label).toBe("refused: the browser");
  });
});
