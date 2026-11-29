/**
 * The find-jobs run's permission rules (local/lib/runner-config.ts) and the Python hook that judges every call under them
 * (scripts/hooks/runner_bash_guard.py) are two copies of one table. This file runs the real hook over what the rules allow, mode
 * by mode, and over what they do not, so a change to one that is not made to the other fails here. Nothing starts `claude`.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  FIND_CRITERIA_FILE, FIND_MAIL_SLOTS, FIND_POSTING_SLOTS, FIND_RUN_ID, FIND_WEB_MODES, HEADLESS_FIND_MODES, KINDS, SEARCH_TOOL, buildArgv, findNeedsCriteria, type FindMode, type RunOptions,
} from "./runner-config";
import { runPython, valuesAfter } from "./runner-rules-support";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
const HOOK = path.join(REPO_ROOT, "scripts", "hooks", "runner_bash_guard.py");
const PROJECT = realpathSync(mkdtempSync(path.join(tmpdir(), "jf-find-hook-")));
const RUN = "2026-10-26-find-0a1b2c3d";
const TARGET = "2026-10-25-find-deadbeef";
const ALERT_QUERY = "from:(jobalerts-noreply@linkedin.com OR jobs-listings@linkedin.com OR jobs-noreply@linkedin.com) newer_than:30d";
const modes = HEADLESS_FIND_MODES as readonly FindMode[];
mkdirSync(path.join(PROJECT, "tracker", "candidates", RUN), { recursive: true });

const optionsFor = (mode: FindMode): RunOptions => (mode === "score" ? { mode, target: TARGET } : { mode });
const rulesFor = (mode: FindMode): string[] =>
  valuesAfter(buildArgv({ kind: "find-jobs", job: RUN, repo: PROJECT, configDir: "/home/me/.config/jf-local", settingsFile: `${PROJECT}/.claude/runner-settings.json`, budgetUsd: 4, maxTurns: 60, options: optionsFor(mode) }), "--allowedTools");
const toolsOf = (mode: FindMode): string[] =>
  valuesAfter(buildArgv({ kind: "find-jobs", job: RUN, repo: PROJECT, configDir: "/home/me/.config/jf-local", settingsFile: `${PROJECT}/.claude/runner-settings.json`, budgetUsd: 4, maxTurns: 60, options: optionsFor(mode) }), "--tools")[0].split(",");

/** The environment the manager gives a run of this mode. */
const envFor = (mode: FindMode): Record<string, string> => ({
  JF_RUN_KIND: "find-jobs", JF_RUN_JOB: RUN, JF_RUN_MODE: mode, CLAUDE_PROJECT_DIR: PROJECT,
  ...(mode === "alerts" ? { JF_RUN_QUERY: ALERT_QUERY } : {}), ...(mode === "score" ? { JF_RUN_TARGET: TARGET } : {}),
});

/**
 * `Read(//abs/path)` becomes the path relative to the project; any other rule shape is not a path rule. The CLI judges a Write call by `Edit(path)`
 * rules (a path-scoped `Write(...)` rule never matches), so "the Write rules" of a mode are its `Edit(//...)` rules.
 */
const pathOfRule = (tool: "Read" | "Write", rule: string): string | null => {
  const ruleTool = tool === "Write" ? "Edit" : tool;
  if (!rule.startsWith(`${ruleTool}(//`) || !rule.endsWith(")")) return null;
  return path.relative(PROJECT, rule.slice(ruleTool.length + 2, -1));
};
const pathRules = (mode: FindMode, tool: "Read" | "Write"): string[] => rulesFor(mode).map((rule) => pathOfRule(tool, rule)).filter((p): p is string => p !== null);
const bashRules = (mode: FindMode): string[] => rulesFor(mode).filter((rule) => rule.startsWith("Bash(")).map((rule) => rule.slice(5, -1));

interface Call { tool: string; input: Record<string, unknown>; env: Record<string, string> }

/** Run the real Python hook over many tool calls in one process; the denial reason or null for each. */
function verdicts(calls: readonly Call[]): Array<string | null> {
  const script = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("hook", sys.argv[1])
hook = importlib.util.module_from_spec(spec); spec.loader.exec_module(hook)
print(json.dumps([hook.denial({"tool_name": c["tool"], "tool_input": c["input"]}, c["env"]) for c in json.load(open(sys.argv[-1]))]))
`;
  return JSON.parse(runPython(script, [HOOK], JSON.stringify(calls))) as Array<string | null>;
}

/** Python values the runner repeats, read from the hook by importing it. */
function hookValues(expression: string): unknown {
  const script = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("hook", sys.argv[1])
hook = importlib.util.module_from_spec(spec); spec.loader.exec_module(hook)
print(json.dumps(eval(sys.argv[2])))
`;
  return JSON.parse(runPython(script, [HOOK, expression]));
}

const bash = (mode: FindMode, command: string): Call => ({ tool: "Bash", input: { command }, env: envFor(mode) });

describe("the hook's lists are the rules' lists, mode by mode", () => {
  it.each(modes)("%s: the files the hook lets a run read and write are the files its Read and Write rules name", (mode) => {
    const [reads, writes] = hookValues(`hook.find_guard.find_files("${RUN}", "${mode}", ${mode === "score" ? `"${TARGET}"` : "None"})`) as [string[], string[]];
    expect([...reads].sort()).toEqual(pathRules(mode, "Read").sort());
    expect([...writes].sort()).toEqual(pathRules(mode, "Write").sort());
  });

  it.each(modes)("%s: the hook accepts every concrete Bash command the rules allow", (mode) => {
    const commands = bashRules(mode);
    expect(commands.length).toBeGreaterThan(0);
    const results = verdicts(commands.map((command) => bash(mode, command)));
    commands.forEach((command, i) => expect(results[i], `${mode}: ${command}`).toBeNull());
  });

  it("and refuses, in every mode, every command that only another mode's rules allow", () => {
    for (const mode of modes) {
      const own = new Set(bashRules(mode));
      const foreign = [...new Set(modes.filter((m) => m !== mode).flatMap(bashRules))].filter((command) => !own.has(command));
      const results = verdicts(foreign.map((command) => bash(mode, command)));
      foreign.forEach((command, i) => expect(results[i], `${mode} must refuse: ${command}`).not.toBeNull());
    }
  });

  it("the hook adds no Bash command of its own: shapes one slot past the last, and the other run's id, are refused by it", () => {
    for (const mode of modes) {
      const near = bashRules(mode).flatMap((command) => [
        command.replace(/posting-25\.json/, "posting-26.json"), command.replace(/mail-10\.txt/, "mail-11.txt"), command.replace(RUN, TARGET), `${command} extra`, command.replace("uv run jf", "uv  run jf"),
      ]).filter((command) => !bashRules(mode).includes(command));
      const results = verdicts(near.map((command) => bash(mode, command)));
      near.forEach((command, i) => expect(results[i], `${mode}: ${command}`).not.toBeNull());
    }
  });

  it.each(modes)("%s: a Read or Write rule exists exactly where the hook lets that call through, for every file in the tree it knows", (mode) => {
    const reads = pathRules(mode, "Read");
    const writes = pathRules(mode, "Write");
    const calls: Call[] = [
      ...reads.map((p): Call => ({ tool: "Read", input: { file_path: path.join(PROJECT, p) }, env: envFor(mode) })),
      ...writes.map((p): Call => ({ tool: "Write", input: { file_path: path.join(PROJECT, p), content: "[]" }, env: envFor(mode) })),
    ];
    const results = verdicts(calls);
    calls.forEach((call, i) => expect(results[i], `${mode}: ${call.tool} ${String(call.input.file_path)}`).toBeNull());
    // and what the rules do not name is refused: another mode's scratch file, the run's own request for writing, the other runs' files
    const refused: Call[] = [
      ...modes.flatMap((m) => pathRules(m, "Write")).filter((p) => !writes.includes(p)).map((p): Call => ({ tool: "Write", input: { file_path: path.join(PROJECT, p), content: "x" }, env: envFor(mode) })),
      ...modes.flatMap((m) => pathRules(m, "Read")).filter((p) => !reads.includes(p)).map((p): Call => ({ tool: "Read", input: { file_path: path.join(PROJECT, p) }, env: envFor(mode) })),
      { tool: "Write", input: { file_path: path.join(PROJECT, "tracker/candidates", RUN, "request.json"), content: "x" }, env: envFor(mode) },
      { tool: "Write", input: { file_path: path.join(PROJECT, "tracker/candidates", RUN, "candidates.json"), content: "x" }, env: envFor(mode) },
      { tool: "Read", input: { file_path: path.join(PROJECT, "profile/fact-sheet.md") }, env: envFor(mode) },
    ];
    const refusedResults = verdicts(refused);
    refused.forEach((call, i) => expect(refusedResults[i], `${mode}: ${call.tool} ${String(call.input.file_path)}`).not.toBeNull());
  });

  it("Edit is not offered, has no bare allow, and is refused by the hook in every mode; its path rules are the Write files and nothing else", () => {
    for (const mode of modes) {
      expect(toolsOf(mode)).not.toContain("Edit");
      expect(rulesFor(mode)).not.toContain("Edit");
      expect(rulesFor(mode).some((rule) => rule.startsWith("Write("))).toBe(false); // a path-scoped Write rule never matches in the CLI
      const [, writes] = hookValues(`hook.find_guard.find_files("${RUN}", "${mode}", ${mode === "score" ? `"${TARGET}"` : "None"})`) as [string[], string[]];
      const editRules = rulesFor(mode).filter((rule) => rule.startsWith("Edit(")).map((rule) => pathOfRule("Write", rule));
      expect(editRules.sort()).toEqual([...writes].sort());
    }
    const calls = modes.map((mode): Call => ({ tool: "Edit", input: { file_path: path.join(PROJECT, "tracker/candidates", RUN, "posting-1.json"), old_string: "a", new_string: "b" }, env: envFor(mode) }));
    verdicts(calls).forEach((result, i) => expect(result, modes[i]).not.toBeNull());
  });

  it("the web: the rules hold WebFetch and WebSearch in exactly the modes where the hook lets a plain call through", () => {
    const calls = modes.flatMap((mode): Call[] => [
      { tool: "WebFetch", input: { url: "https://boards.example/jobs", prompt: "list the open roles" }, env: envFor(mode) },
      { tool: "WebSearch", input: { query: "vp engineering ai platform", mode: "standard" }, env: envFor(mode) },
    ]);
    const results = verdicts(calls);
    modes.forEach((mode, i) => {
      expect(rulesFor(mode).includes("WebFetch"), `${mode} rule WebFetch`).toBe(results[i * 2] === null);
      expect(rulesFor(mode).includes("WebSearch"), `${mode} rule WebSearch`).toBe(results[i * 2 + 1] === null);
      expect(results[i * 2] === null, `${mode} hook`).toBe(FIND_WEB_MODES.includes(mode));
    });
  });

  it("the Gmail search: the rules hold it in alerts mode only, and the hook accepts exactly that query there", () => {
    const calls = modes.map((mode): Call => ({ tool: SEARCH_TOOL, input: { query: ALERT_QUERY, pageSize: 20 }, env: envFor(mode) }));
    const results = verdicts(calls);
    modes.forEach((mode, i) => {
      expect(rulesFor(mode).includes(SEARCH_TOOL), mode).toBe(mode === "alerts");
      expect(results[i] === null, mode).toBe(mode === "alerts");
    });
    const draft = modes.map((mode): Call => ({ tool: "mcp__claude_ai_Gmail__create_draft", input: { to: ["a@example.com"], subject: "Re: x", body: "x", replyToMessageId: "abc" }, env: envFor(mode) }));
    verdicts(draft).forEach((result, i) => expect(result, modes[i]).not.toBeNull());
  });

  it("score mode names its target through JF_RUN_TARGET, and the hook refuses the whole run without it", () => {
    const withoutTarget = { ...envFor("score"), JF_RUN_TARGET: "" };
    const results = verdicts([
      { tool: "Read", input: { file_path: path.join(PROJECT, "tracker/candidates", TARGET, "candidates.json") }, env: envFor("score") },
      { tool: "Read", input: { file_path: path.join(PROJECT, "tracker/candidates", TARGET, "candidates.json") }, env: withoutTarget },
      { tool: "Read", input: { file_path: path.join(PROJECT, ".claude/commands/jf-find-jobs-headless.md") }, env: withoutTarget },
    ]);
    expect(results[0]).toBeNull();
    expect(results[1]).not.toBeNull();
    expect(results[2]).not.toBeNull();
  });
});

describe("the numbers and names the hook repeats", () => {
  it("slots, modes, the run id, the command file and the criteria file", () => {
    expect(hookValues("[hook.find_guard.FIND_POSTING_SLOTS, hook.find_guard.FIND_MAIL_SLOTS]")).toEqual([FIND_POSTING_SLOTS, FIND_MAIL_SLOTS]);
    expect(hookValues("list(hook.find_guard.FIND_MODES)")).toEqual([...modes]);
    expect(hookValues("list(hook.find_guard.FIND_WEB_MODES)")).toEqual([...FIND_WEB_MODES]);
    expect(hookValues("hook.find_guard.FIND_RUN_ID.pattern")).toBe(FIND_RUN_ID.source.replace(/^\^|\$$/g, "").replaceAll("\\d", "[0-9]"));
    expect(hookValues("hook.find_guard.FIND_COMMAND_FILE")).toBe(`.claude/commands/${KINDS["find-jobs"].command}.md`);
    expect(hookValues("hook.find_guard.FIND_CRITERIA_FILE")).toBe(FIND_CRITERIA_FILE);
    expect(hookValues("list(hook.find_guard.FIND_CRITERIA_MODES)")).toEqual(modes.filter((mode) => findNeedsCriteria(mode)));
  });

  it("the web search mode the hook allows is the one the command file tells the model to use, in both web sections", () => {
    const command = readFileSync(path.join(REPO_ROOT, ".claude", "commands", "jf-find-jobs-headless.md"), "utf8");
    const mode = hookValues("hook.find_guard.SEARCH_MODE") as string;
    expect(mode).toBe("standard");
    const sections = command.split(/^## /m).filter((section) => /^(free|link)\n/.test(section));
    expect(sections).toHaveLength(2);
    for (const section of sections) expect(section, section.split("\n")[0]).toContain(`\`mode\` \`${mode}\``);
  });

  it("the command file says Read and Write take an absolute path (the working directory plus the path it names), the one form the hook allows", () => {
    const command = readFileSync(path.join(REPO_ROOT, ".claude", "commands", "jf-find-jobs-headless.md"), "utf8");
    expect(command).toContain("the `file_path` of every Read and Write is absolute: your working directory joined to the path named in this file");
    expect(command).toContain("`uv run jf` commands keep the relative path");
    const named = "tracker/candidates/2026-10-26-find-0a1b2c3d/request.json";
    const [absolute, relative, home] = verdicts([
      { tool: "Read", input: { file_path: path.join(PROJECT, named) }, env: envFor("free") },
      { tool: "Read", input: { file_path: named }, env: envFor("free") },
      { tool: "Write", input: { file_path: `~/${named}`, content: "x" }, env: envFor("free") },
    ]);
    expect(absolute).toBeNull();
    expect(relative).toMatch(/absolute path/);
    expect(home).not.toBeNull();
  });

  it("link run: the hook lets the absolute link.txt Write through, with a URL and a newline as content, and refuses its relative spelling (H1: a pin, not a check)", () => {
    const named = `tracker/candidates/${RUN}/link.txt`;
    const content = "https://careers.example.com/jobs/1234\n";
    const [absolute, relative] = verdicts([
      { tool: "Write", input: { file_path: path.join(PROJECT, named), content }, env: envFor("link") },
      { tool: "Write", input: { file_path: named, content }, env: envFor("link") },
    ]);
    expect(absolute).toBeNull();
    expect(relative).toMatch(/absolute path/);
  });

  it("Read may carry allow_large (the Read schema has it) and a score run reads its target's candidates.json with it", () => {
    const file = path.join(PROJECT, "tracker/candidates", TARGET, "candidates.json");
    const [allowed, refused] = verdicts([
      { tool: "Read", input: { file_path: file, allow_large: true }, env: envFor("score") },
      { tool: "Read", input: { file_path: file, allow_large: true }, env: envFor("free") },
    ]);
    expect(allowed).toBeNull();
    expect(refused).not.toBeNull();
  });

  it("the alert query is the one jobfinder/sources/gmail.py builds", () => {
    const python = readFileSync(path.join(REPO_ROOT, "jobfinder", "sources", "gmail.py"), "utf8");
    const query = /^ALERT_QUERY = "(.+)"$/m.exec(python)?.[1];
    expect(query).toBeDefined();
    expect(hookValues("hook.find_guard.ALERT_QUERY")).toBe(query);
    expect(hookValues(`bool(hook.find_guard.alert_query_ok(${JSON.stringify(`${query} newer_than:30d`)}))`)).toBe(true);
    expect(hookValues(`bool(hook.find_guard.alert_query_ok(${JSON.stringify(`${query} after:2026/10/20`)}))`)).toBe(true);
  });
});
