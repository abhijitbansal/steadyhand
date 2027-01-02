/**
 * The doctor run kind: the daily billed check of Claude and Gmail. Its rules (runner-config.ts), the Python hook that judges every call under
 * them (scripts/hooks/runner_bash_guard.py), the line it ends with and the file that line is saved in. Nothing here starts `claude`.
 */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { JOB_REF } from "./actions";
import { readBilled } from "./doctor-route";
import { DOCTOR_ERROR_TEXT, ERROR_TEXT } from "./documents-copy";
import {
  ALWAYS_DENIED, DOCTOR_PAGE_SIZE, DOCTOR_QUERY, DOCTOR_RUN_ID, DOCTOR_TIMEOUT_MS, GMAIL_ALLOWED_TOOLS, GMAIL_OTHER_TOOLS, KINDS, RUN_KINDS, RUN_TIMEOUT_MS, SEARCH_TOOL, budgetFor, buildArgv, buildPrompt,
  checkRunnerDoctorHooks, checkRunnerSettings, maxTurnsFor, runDenies, timeoutFor,
} from "./runner-config";
import { DOCTOR_LAST_FILE, DOCTOR_STARTED_FILE, newDoctorRunId, parseDoctorResult, readDoctorStarted, removeDoctorStarted, syncDirectory, writeDoctorLast, writeDoctorStarted } from "./runner-doctor";
import { pathRuleNames, runPython, valuesAfter } from "./runner-rules-support";
import { testConfig } from "./test-support";
import { runLogDir } from "./runner";

/** What each `fsync` of the writers was called on, in order: the same real call, recorded. */
const synced = vi.hoisted(() => [] as string[]);
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, fsyncSync: (fd: number) => { synced.push(actual.fstatSync(fd).isDirectory() ? "directory" : "file"); actual.fsyncSync(fd); } };
});

const RUN = "2026-10-26-doctor-0a1b2c3d";
const REPO = "/work/job-finder";
const CONFIG_DIR = "/home/me/.config/jf-local";
const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
const HOOK = path.join(REPO_ROOT, "scripts", "hooks", "runner_bash_guard.py");
const COMMAND_RULE = "Read(//work/job-finder/.claude/commands/jf-doctor.md)";

const argv = (over: Partial<Parameters<typeof buildArgv>[0]> = {}) =>
  buildArgv({ kind: "doctor", job: RUN, repo: REPO, configDir: CONFIG_DIR, settingsFile: `${REPO}/.claude/runner-settings.json`, budgetUsd: budgetFor("doctor", {}), maxTurns: maxTurnsFor("doctor", {}), ...over });

describe("the doctor kind", () => {
  it("is a run kind with its own command, no job, no status gate and the small budget", () => {
    expect(RUN_KINDS).toContain("doctor");
    expect(KINDS.doctor).toMatchObject({ command: "jf-doctor", needsJob: false, statuses: null, budgetUsd: 0.5, maxTurns: 8, label: "Check Gmail and Claude" });
    expect(KINDS.doctor.handCommand("ignored")).toBe("/jf-doctor");
    expect(KINDS.doctor.builtinTools()).toEqual(["Read"]);
    expect(KINDS.doctor.undenied().size).toBe(0);
    expect(budgetFor("doctor", {})).toBe(0.5);
    expect(maxTurnsFor("doctor", {})).toBe(8);
  });

  it("the overrides can only lower the Doctor's budget and turns, never raise them: min(override, 0.5 USD) and min(override, 8)", () => {
    expect(budgetFor("doctor", { JF_RUN_BUDGET_USD: "0.2" })).toBe(0.2);
    expect(budgetFor("doctor", { JF_RUN_BUDGET_USD: "0.5" })).toBe(0.5);
    for (const high of ["0.51", "1.5", "5", "50"]) expect(budgetFor("doctor", { JF_RUN_BUDGET_USD: high }), high).toBe(0.5);
    for (const bad of ["0", "-1", "abc", "", "1000", "Infinity"]) expect(budgetFor("doctor", { JF_RUN_BUDGET_USD: bad }), bad).toBe(0.5);
    expect(maxTurnsFor("doctor", { JF_RUN_MAX_TURNS: "3" })).toBe(3);
    expect(maxTurnsFor("doctor", { JF_RUN_MAX_TURNS: "8" })).toBe(8);
    for (const high of ["9", "30", "200"]) expect(maxTurnsFor("doctor", { JF_RUN_MAX_TURNS: high }), high).toBe(8);
    for (const bad of ["0", "-3", "abc", "", "1.5", "5000"]) expect(maxTurnsFor("doctor", { JF_RUN_MAX_TURNS: bad }), bad).toBe(8);
    // the other kinds still take a raise (the cap is the Doctor's alone)
    expect(budgetFor("tailor", { JF_RUN_BUDGET_USD: "8.5" })).toBe(8.5);
    expect(maxTurnsFor("check-email", { JF_RUN_MAX_TURNS: "60" })).toBe(60);
  });

  it("the Doctor has its own run timeout of 3 minutes; every other kind keeps RUN_TIMEOUT_MS (20 minutes)", () => {
    expect(DOCTOR_TIMEOUT_MS).toBe(3 * 60_000);
    expect(timeoutFor("doctor")).toBe(180_000);
    for (const kind of RUN_KINDS.filter((k) => k !== "doctor" && k !== "answer" && k !== "form-plan" && k !== "apply")) expect(timeoutFor(kind), kind).toBe(RUN_TIMEOUT_MS);
    expect(RUN_TIMEOUT_MS).toBe(20 * 60_000);
    expect(DOCTOR_TIMEOUT_MS).toBeLessThan(RUN_TIMEOUT_MS);
    // the page's words for a timeout name the minutes the run really had
    expect(DOCTOR_ERROR_TEXT.timeout).toBe(`Claude took longer than ${DOCTOR_TIMEOUT_MS / 60_000} minutes and was stopped.`);
    expect(ERROR_TEXT.timeout).toBe(`Claude took longer than ${RUN_TIMEOUT_MS / 60_000} minutes and was stopped.`);
  });

  it("a run is started with the capped values even when the owner's environment asks for more", () => {
    const args = argv({ budgetUsd: budgetFor("doctor", { JF_RUN_BUDGET_USD: "40" }), maxTurns: maxTurnsFor("doctor", { JF_RUN_MAX_TURNS: "150" }) });
    expect(valuesAfter(args, "--max-budget-usd")).toEqual(["0.5"]);
    expect(valuesAfter(args, "--max-turns")).toEqual(["8"]);
  });

  it("the doctor argv has Read only, one Gmail tool, no Write Edit Bash or create_draft", () => {
    const args = argv();
    expect(valuesAfter(args, "--tools")).toEqual(["Read"]);
    const allowed = valuesAfter(args, "--allowedTools");
    expect(allowed).toEqual([COMMAND_RULE, SEARCH_TOOL]);
    for (const tool of ["Write", "Edit", "Bash", "Agent", "WebFetch", "WebSearch", "Glob", "Grep", "Skill"]) {
      expect(allowed.some((rule) => rule === tool || rule.startsWith(`${tool}(`)), tool).toBe(false);
    }
    expect(allowed).not.toContain("mcp__claude_ai_Gmail__create_draft");
    expect(allowed).not.toContain("mcp__claude_ai_Gmail__get_thread");
    expect(allowed).not.toContain("mcp__claude_ai_Gmail__get_message");
    expect(args.slice(0, 2)).toEqual(["-p", `/jf-doctor ${RUN}`]);
    expect(valuesAfter(args, "--max-budget-usd")).toEqual(["0.5"]);
    expect(valuesAfter(args, "--max-turns")).toEqual(["8"]);
    expect(buildPrompt("doctor", RUN)).toBe(`/jf-doctor ${RUN}`);
  });

  it("denies every other Gmail tool, Bash, Write, Edit and the web, and no allowed rule is also denied (a deny beats an allow)", () => {
    const denied = valuesAfter(argv(), "--disallowedTools");
    for (const tool of GMAIL_ALLOWED_TOOLS.filter((t) => t !== SEARCH_TOOL)) expect(denied, tool).toContain(tool); // get_thread, get_message and create_draft
    for (const tool of GMAIL_OTHER_TOOLS) expect(denied, tool).toContain(tool);
    for (const tool of ["Bash", "Write", "Edit", "WebFetch", "WebSearch", "mcp__claude_ai_Gmail__send_message", "mcp__claude_ai_Gmail__reply", "mcp__claude_ai_Gmail__forward"]) expect(denied, tool).toContain(tool);
    expect(denied).not.toContain(SEARCH_TOOL);
    for (const rule of KINDS.doctor.allowedTools(RUN, REPO, [])) {
      expect(denied, rule).not.toContain(rule);
      expect(ALWAYS_DENIED, rule).not.toContain(rule);
    }
    const commandFile = path.join(REPO, ".claude/commands/jf-doctor.md");
    expect(denied.some((rule) => pathRuleNames("Read", rule, REPO, commandFile)), "no Read deny names the command file").toBe(false);
    expect(denied).toEqual(runDenies(RUN, REPO, CONFIG_DIR, "doctor"));
  });

  it("the one Read rule names the command file and no secret, the settings or the hook scripts", () => {
    const rules = KINDS.doctor.allowedTools(RUN, REPO, []).filter((rule) => rule.startsWith("Read("));
    expect(rules).toEqual([COMMAND_RULE]);
    for (const secret of ["profile/fact-sheet.md", "profile/answer-bank.yaml", "profile/application-answers.md", "profile/private-comp.md", ".claude/runner-settings.json", "scripts/hooks/runner_bash_guard.py", "tracker/INDEX.md"]) {
      expect(rules.some((rule) => pathRuleNames("Read", rule, REPO, path.join(REPO, secret))), secret).toBe(false);
    }
    expect(rules.some((rule) => pathRuleNames("Read", rule, REPO, path.join(REPO, ".claude/commands/jf-doctor.md")))).toBe(true);
  });

  it("refuses an argv for a run id that is not a doctor run id, or for a find option, before anything starts", () => {
    expect(() => argv({ job: "2026-10-21-acme-vp" })).toThrow(/doctor run id/);
    expect(() => argv({ job: "2026-10-26-find-0a1b2c3d" })).toThrow();
    expect(() => argv({ job: "2026-10-26-doctor-0A1B2C3D" })).toThrow();
    expect(() => argv({ job: `${RUN}/..` })).toThrow();
    expect(() => argv({ options: { mode: "free" } })).toThrow(/find-jobs/);
  });

  it("the run id is a job reference the hook and the runner take, and each one is new", () => {
    const id = newDoctorRunId(new Date(2026, 9, 26, 10, 30));
    expect(id).toMatch(DOCTOR_RUN_ID);
    expect(id.startsWith("2026-10-26-doctor-")).toBe(true);
    expect(JOB_REF.test(id)).toBe(true);
    expect(JOB_REF.test(RUN)).toBe(true);
    expect(new Set(Array.from({ length: 20 }, () => newDoctorRunId())).size).toBe(20);
  });
});

describe("DOCTOR_RESULT", () => {
  const line = (body: string) => `DOCTOR_RESULT: ${body}`;

  it("DOCTOR_RESULT is parsed and anything else is unknown", () => {
    expect(parseDoctorResult(line('{"claude": true, "gmail": "ok"}'))).toEqual({ gmail: "ok" });
    expect(parseDoctorResult(line('{"claude": true, "gmail": "unavailable"}'))).toEqual({ gmail: "unavailable" });
    expect(parseDoctorResult(`${line('{"claude":true,"gmail":"ok"}')}\n`)).toEqual({ gmail: "ok" }); // spacing of the JSON and a trailing line break do not matter
    expect(parseDoctorResult(`  ${line('{"gmail": "ok", "claude": true}')}  `)).toEqual({ gmail: "ok" }); // nor does the order of the keys
    for (const bad of [
      line('{"claude": true, "gmail": "ok", "count": 3}'), line('{"claude": true, "gmail": "ok", "notes": []}'), line('{"claude": true, "gmail": "ok", "threads": 1}'),
      line('{"claude": true}'), line('{"gmail": "ok"}'), line("{}"), line('{"claude": false, "gmail": "ok"}'), line('{"claude": "true", "gmail": "ok"}'), line('{"claude": 1, "gmail": "ok"}'),
      line('{"claude": true, "gmail": "unknown"}'), line('{"claude": true, "gmail": "OK"}'), line('{"claude": true, "gmail": true}'), line('{"claude": true, "gmail": null}'),
      line('{"claude": true, "gmail": "ok", "claude": true}'), line('{"claude": true, "gmail": "unavailable", "gmail": "ok"}'),
      line("[]"), line('"ok"'), line("null"), line("{"), line(""), line('{"claude": true, "gmail": "ok"} trailing'), line('{"claude": true, "gmail": "ok"}{"x": 1}'),
      `Checked.\n${line('{"claude": true, "gmail": "ok"}')}`, `${line('{"claude": true, "gmail": "ok"}')}\nThanks.`, `${line('{"claude": true, "gmail": "ok"}')}\n${line('{"claude": true, "gmail": "ok"}')}`,
      `${line('{"claude": true, "gmail": "ok"}')}\n${line('{"claude": true, "gmail": "unavailable"}')}`,
      `note ${line('{"claude": true, "gmail": "ok"}')}`, `doctor_result: {"claude": true, "gmail": "ok"}`, `DOCTOR_RESULT:{"claude": true, "gmail": "ok"}`, `DOCTOR_RESULT {"claude": true, "gmail": "ok"}`,
      "", "   ", "all fine", "The inbox has 12 threads and the newest is from a recruiter.", "claude: true gmail: ok",
    ]) {
      expect(parseDoctorResult(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it("a message that quotes the line inside other words, or a code block, does not count", () => {
    expect(parseDoctorResult("```\nDOCTOR_RESULT: {\"claude\": true, \"gmail\": \"ok\"}\n```")).toBeNull();
    expect(parseDoctorResult("> DOCTOR_RESULT: {\"claude\": true, \"gmail\": \"ok\"}")).toBeNull();
  });
});

describe("jf-doctor.md", () => {
  const command = readFileSync(path.join(REPO_ROOT, ".claude", "commands", "jf-doctor.md"), "utf8");

  it("tells the run exactly the query, the page size and the two result lines that the hook and the parser accept", () => {
    expect(command).toContain(`\`query\` exactly \`${DOCTOR_QUERY}\` and \`pageSize\` ${DOCTOR_PAGE_SIZE} and no other field`);
    const lines = [...command.matchAll(/`(DOCTOR_RESULT: [^`]+)`/g)].map((match) => match[1]);
    expect(lines).toHaveLength(2);
    expect(lines.map((line) => parseDoctorResult(line))).toEqual([{ gmail: "ok" }, { gmail: "unavailable" }]);
    expect(command).toContain("$ARGUMENTS");
  });

  it("names no shell command, no file and no tool the run does not have", () => {
    expect(command).not.toMatch(/uv run|\bjf [a-z]|\bBash\b|\bgit\b/);
    expect(command).toMatch(/never call `get_thread` or `get_message`, and never create a draft/);
    expect(command).toContain("reads no message, writes no file, runs no shell command");
    expect(command).not.toMatch(/profile\/|tracker\//);
  });
});

describe("the last result file", () => {
  const fresh = () => {
    const cfg = testConfig();
    const dir = runLogDir(cfg);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return { cfg, dir };
  };

  it("the last result file holds at, claude and gmail only, as a private plain file", () => {
    const { dir } = fresh();
    writeDoctorLast(dir, "ok", new Date("2026-10-26T14:30:00.123Z"));
    const file = path.join(dir, DOCTOR_LAST_FILE);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ at: "2026-10-26T14:30:00.123Z", claude: true, gmail: "ok" });
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")) as object)).toEqual(["at", "claude", "gmail"]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(lstatSync(file).isFile()).toBe(true);
    expect(readFileSync(file, "utf8").length).toBeLessThan(200);
  });

  it("is written to a temporary name and renamed: no temporary file is left, the earlier file is replaced whole", () => {
    const { dir } = fresh();
    writeDoctorLast(dir, "ok", new Date("2026-10-25T09:00:00.000Z"));
    writeDoctorLast(dir, "unavailable", new Date("2026-10-26T09:00:00.000Z"));
    expect(readdirSync(dir)).toEqual([DOCTOR_LAST_FILE]);
    expect(JSON.parse(readFileSync(path.join(dir, DOCTOR_LAST_FILE), "utf8"))).toEqual({ at: "2026-10-26T09:00:00.000Z", claude: true, gmail: "unavailable" });
  });

  it("round trip: what the writer saves is what the Doctor page's reader accepts, field for field", () => {
    const { cfg, dir } = fresh();
    expect(readBilled(cfg)).toBeNull();
    writeDoctorLast(dir, "ok", new Date("2026-10-26T14:30:00.123Z"));
    expect(readBilled(cfg)).toEqual({ at: "2026-10-26T14:30:00.123Z", claude: true, gmail: "ok" });
    writeDoctorLast(dir, "unavailable", new Date("2026-10-27T01:02:03.000Z"));
    expect(readBilled(cfg)).toEqual({ at: "2026-10-27T01:02:03.000Z", claude: true, gmail: "unavailable" });
    writeDoctorLast(dir, "ok"); // the clock by default
    expect(readBilled(cfg)).toMatchObject({ claude: true, gmail: "ok" });
  });

  it("replaces a link planted at the file's name instead of writing through it", () => {
    const { cfg, dir } = fresh();
    const elsewhere = path.join(mkdtempSync(path.join(tmpdir(), "jf-doctor-link-")), "target.txt");
    writeFileSync(elsewhere, "owner text that must not change");
    symlinkSync(elsewhere, path.join(dir, DOCTOR_LAST_FILE));
    writeDoctorLast(dir, "ok", new Date("2026-10-26T14:30:00.000Z"));
    expect(readFileSync(elsewhere, "utf8")).toBe("owner text that must not change");
    expect(lstatSync(path.join(dir, DOCTOR_LAST_FILE)).isFile()).toBe(true);
    expect(readBilled(cfg)).toMatchObject({ gmail: "ok" });
  });

  it("a runs folder that does not exist yet is made, private (0700), and the file is written in it", () => {
    const missing = path.join(mkdtempSync(path.join(tmpdir(), "jf-doctor-missing-")), "no", "such", "runs");
    expect(existsSync(missing)).toBe(false);
    writeDoctorLast(missing, "ok", new Date("2026-10-26T14:30:00.123Z"));
    expect(statSync(missing).mode & 0o777).toBe(0o700);
    expect(readdirSync(missing)).toEqual([DOCTOR_LAST_FILE]);
    expect(JSON.parse(readFileSync(path.join(missing, DOCTOR_LAST_FILE), "utf8"))).toEqual({ at: "2026-10-26T14:30:00.123Z", claude: true, gmail: "ok" });
  });

  it("a folder that cannot be made or written is an error the caller sees, and leaves nothing behind", () => {
    const base = mkdtempSync(path.join(tmpdir(), "jf-doctor-blocked-"));
    writeFileSync(path.join(base, "runs"), "a file where the folder belongs");
    expect(() => writeDoctorLast(path.join(base, "runs"), "ok")).toThrow();
    expect(() => writeDoctorLast(path.join(base, "runs", "deeper"), "ok")).toThrow();
    expect(readdirSync(base)).toEqual(["runs"]);
    expect(readFileSync(path.join(base, "runs"), "utf8")).toBe("a file where the folder belongs");
  });
});

describe("the started marker", () => {
  const fresh = () => {
    const cfg = testConfig();
    const dir = runLogDir(cfg);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return { cfg, dir };
  };
  const put = (dir: string, text: string) => writeFileSync(path.join(dir, DOCTOR_STARTED_FILE), text);

  it("holds one time, as a private plain file, written to a temporary name and renamed", () => {
    const { dir } = fresh();
    writeDoctorStarted(dir, new Date("2026-10-26T14:30:00.123Z"));
    const file = path.join(dir, DOCTOR_STARTED_FILE);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ at: "2026-10-26T14:30:00.123Z" });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual([DOCTOR_STARTED_FILE]);
    writeDoctorStarted(dir, new Date("2026-10-27T01:00:00.000Z"));
    expect(readDoctorStarted(dir)).toBe("2026-10-27T01:00:00.000Z");
    expect(readdirSync(dir)).toEqual([DOCTOR_STARTED_FILE]);
  });

  it("is read back as the time, or null for anything that is not exactly {at: strict ISO time}", () => {
    const { dir } = fresh();
    expect(readDoctorStarted(dir)).toBeNull(); // no file
    put(dir, '{"at":"2026-10-26T14:30:00Z"}');
    expect(readDoctorStarted(dir)).toBe("2026-10-26T14:30:00Z");
    for (const bad of [
      '{"at":"2026-10-26T14:30:00.000Z","extra":1}', "{}", '{"at":1}', '{"at":null}', '{"at":"yesterday"}', '{"at":"2026-10-26"}', '{"at":"2026-10-26T14:30:00+02:00"}',
      '{"at":"Oct 26 2026 SECRET"}', '{"at":"2026-10-26T14:30:00.000Z","at":"2026-10-26T14:30:00.000Z"}', "[]", '"2026-10-26T14:30:00.000Z"', "null", "{not json", "", `{"at":"2026-10-26T14:30:00.000Z","pad":"${"a".repeat(5000)}"}`,
    ]) {
      put(dir, bad);
      expect(readDoctorStarted(dir), bad.slice(0, 60)).toBeNull();
    }
  });

  it("a link at its name is not followed when read, and is replaced when written", () => {
    const { dir } = fresh();
    const elsewhere = path.join(mkdtempSync(path.join(tmpdir(), "jf-doctor-started-")), "target.json");
    writeFileSync(elsewhere, '{"at":"2026-10-26T14:30:00.000Z"}');
    symlinkSync(elsewhere, path.join(dir, DOCTOR_STARTED_FILE));
    expect(readDoctorStarted(dir)).toBeNull();
    writeDoctorStarted(dir, new Date("2026-10-27T00:00:00.000Z"));
    expect(readFileSync(elsewhere, "utf8")).toBe('{"at":"2026-10-26T14:30:00.000Z"}');
    expect(lstatSync(path.join(dir, DOCTOR_STARTED_FILE)).isFile()).toBe(true);
    expect(readDoctorStarted(dir)).toBe("2026-10-27T00:00:00.000Z");
  });

  it("can be taken back: removed when it is there, no error when it is not, an error when it cannot be removed", () => {
    const { dir } = fresh();
    writeDoctorStarted(dir);
    removeDoctorStarted(dir);
    expect(readdirSync(dir)).toEqual([]);
    expect(() => removeDoctorStarted(dir)).not.toThrow(); // already gone
    mkdirSync(path.join(dir, DOCTOR_STARTED_FILE));
    expect(() => removeDoctorStarted(dir)).toThrow(); // a folder at the name is not ours to remove
  });

  it("a folder at its name reads as no time", () => {
    const { dir } = fresh();
    mkdirSync(path.join(dir, DOCTOR_STARTED_FILE));
    expect(readDoctorStarted(dir)).toBeNull();
  });

  it("is written from a runs folder that does not exist yet (made 0700), and a folder that cannot be made is an error the caller sees", () => {
    const missing = path.join(mkdtempSync(path.join(tmpdir(), "jf-doctor-started-missing-")), "no", "runs");
    writeDoctorStarted(missing, new Date("2026-10-26T14:30:00.000Z"));
    expect(statSync(missing).mode & 0o777).toBe(0o700);
    expect(readDoctorStarted(missing)).toBe("2026-10-26T14:30:00.000Z");
    const base = mkdtempSync(path.join(tmpdir(), "jf-doctor-started-blocked-"));
    writeFileSync(path.join(base, "runs"), "a file");
    expect(() => writeDoctorStarted(path.join(base, "runs"))).toThrow();
  });
});

describe("the directory is synced after each rename", () => {
  const folder = () => {
    const dir = path.join(mkdtempSync(path.join(tmpdir(), "jf-doctor-sync-")), "runs");
    mkdirSync(dir, { recursive: true });
    return dir;
  };

  it("both files: the file first, then the folder that holds its new name", () => {
    const dir = folder();
    synced.length = 0;
    writeDoctorLast(dir, "ok");
    expect(synced).toEqual(["file", "directory"]);
    synced.length = 0;
    writeDoctorStarted(dir);
    expect(synced).toEqual(["file", "directory"]);
  });

  it("is best effort: a folder that cannot be opened is no error, and a writer whose rename failed syncs no folder", () => {
    expect(syncDirectory(folder())).toBe(true);
    expect(syncDirectory(path.join(folder(), "gone"))).toBe(false);
    const dir = folder();
    mkdirSync(path.join(dir, DOCTOR_LAST_FILE)); // a folder where the file belongs: the rename fails
    synced.length = 0;
    expect(() => writeDoctorLast(dir, "ok")).toThrow();
    expect(synced).toEqual(["file"]);
  });
});

describe("the Doctor hook rules are the runner's rules", () => {
  const PROJECT = realpathSync(mkdtempSync(path.join(tmpdir(), "jf-doctor-hook-")));
  const envFor = (over: Record<string, string> = {}): Record<string, string> => ({ JF_RUN_KIND: "doctor", JF_RUN_JOB: RUN, JF_RUN_QUERY: DOCTOR_QUERY, CLAUDE_PROJECT_DIR: PROJECT, ...over });
  interface Call { tool: string; input: Record<string, unknown>; env?: Record<string, string> }
  const verdicts = (calls: readonly Call[]): Array<string | null> => {
    const script = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("hook", sys.argv[1])
hook = importlib.util.module_from_spec(spec); spec.loader.exec_module(hook)
print(json.dumps([hook.denial({"tool_name": c["tool"], "tool_input": c["input"]}, c["env"]) for c in json.load(open(sys.argv[-1]))]))
`;
    return JSON.parse(runPython(script, [HOOK], JSON.stringify(calls.map((call) => ({ ...call, env: call.env ?? envFor() }))))) as Array<string | null>;
  };
  const hookValues = (expression: string): unknown => {
    const script = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("hook", sys.argv[1])
hook = importlib.util.module_from_spec(spec); spec.loader.exec_module(hook)
print(json.dumps(eval(sys.argv[2])))
`;
    return JSON.parse(runPython(script, [HOOK, expression]));
  };
  const rules = KINDS.doctor.allowedTools(RUN, PROJECT, []);
  const readFiles = rules.filter((rule) => rule.startsWith("Read(//")).map((rule) => rule.slice("Read(".length, -1).slice(1));

  it("the hook repeats the query, the page size, the run id and the command file, and says so in the same words", () => {
    expect(hookValues("hook.DOCTOR_QUERY")).toBe(DOCTOR_QUERY);
    expect(DOCTOR_QUERY).toBe("newer_than:1d");
    expect(hookValues("hook.DOCTOR_PAGE_SIZE")).toBe(DOCTOR_PAGE_SIZE);
    expect(DOCTOR_PAGE_SIZE).toBe(1);
    expect(hookValues("hook.DOCTOR_RUN_ID.pattern")).toBe(DOCTOR_RUN_ID.source.replace(/^\^|\$$/g, "").replaceAll("\\d", "[0-9]"));
    expect(hookValues("hook.DOCTOR_COMMAND_FILE")).toBe(`.claude/commands/${KINDS.doctor.command}.md`);
    expect(hookValues("sorted(hook.DOCTOR_SEARCH_FIELDS)")).toEqual(["includeTrash", "pageSize", "query"]); // includeTrash only as false
  });

  it("the hook lets through exactly what the rules allow: the command file by absolute path and the one search", () => {
    expect(readFiles).toEqual([path.join(PROJECT, ".claude/commands/jf-doctor.md")]);
    const calls: Call[] = [
      ...readFiles.map((file): Call => ({ tool: "Read", input: { file_path: file } })),
      { tool: SEARCH_TOOL, input: { query: DOCTOR_QUERY, pageSize: DOCTOR_PAGE_SIZE } },
      { tool: SEARCH_TOOL, input: { query: DOCTOR_QUERY, pageSize: DOCTOR_PAGE_SIZE, includeTrash: false } },
    ];
    verdicts(calls).forEach((verdict, i) => expect(verdict, JSON.stringify(calls[i])).toBeNull());
  });

  it("and refuses what the rules do not name: get_thread, get_message, create_draft, every Bash command, Write, Edit, the web, any other file", () => {
    const thread = { threadId: "18f2a3b4c5d6e7f8", messageFormat: "PLAIN_TEXT" };
    const refused: Call[] = [
      { tool: "mcp__claude_ai_Gmail__get_thread", input: thread },
      { tool: "mcp__claude_ai_Gmail__get_message", input: { messageId: "18f2a3b4c5d6e7f8" } },
      { tool: "mcp__claude_ai_Gmail__create_draft", input: { to: ["a@example.com"], subject: "Re: x", body: "x", replyToMessageId: "abc" } },
      { tool: "Bash", input: { command: "uv run jf validate" } },
      { tool: "Bash", input: { command: "uv run jf index" } },
      { tool: "Bash", input: { command: "pwd" } },
      { tool: "Write", input: { file_path: path.join(PROJECT, "doctor-last.json"), content: "{}" } },
      { tool: "Write", input: { file_path: path.join(PROJECT, ".claude/commands/jf-doctor.md"), content: "x" } },
      { tool: "Edit", input: { file_path: path.join(PROJECT, ".claude/commands/jf-doctor.md"), old_string: "a", new_string: "b" } },
      { tool: "WebFetch", input: { url: "https://example.com", prompt: "x" } },
      { tool: "WebSearch", input: { query: "x", mode: "standard" } },
      { tool: "Read", input: { file_path: path.join(PROJECT, "profile/fact-sheet.md") } },
      { tool: "Read", input: { file_path: path.join(PROJECT, ".claude/commands/jf-tailor-headless.md") } },
      { tool: "Read", input: { file_path: path.join(PROJECT, ".claude/runner-settings.json") } },
      { tool: SEARCH_TOOL, input: { query: DOCTOR_QUERY, pageSize: 2 } },
      { tool: SEARCH_TOOL, input: { query: DOCTOR_QUERY } },
      { tool: SEARCH_TOOL, input: { query: "in:inbox", pageSize: 1 } },
      { tool: SEARCH_TOOL, input: { query: DOCTOR_QUERY, pageSize: 1, includeTrash: true } },
      { tool: SEARCH_TOOL, input: { query: DOCTOR_QUERY, pageSize: 1, pageToken: "abc" } },
    ];
    verdicts(refused).forEach((verdict, i) => expect(verdict, JSON.stringify(refused[i])).not.toBeNull());
  });

  it("a run whose environment is not the manager's (another query, another kind's run id) is refused whole, even for the allowed calls", () => {
    const allowedCalls = (env: Record<string, string>): Call[] => [
      { tool: "Read", input: { file_path: path.join(PROJECT, ".claude/commands/jf-doctor.md") }, env },
      { tool: SEARCH_TOOL, input: { query: DOCTOR_QUERY, pageSize: 1 }, env },
    ];
    for (const env of [envFor({ JF_RUN_QUERY: "newer_than:7d" }), envFor({ JF_RUN_QUERY: "" }), envFor({ JF_RUN_JOB: "2026-10-21-acme-vp" }), envFor({ JF_RUN_JOB: "2026-10-26-find-0a1b2c3d" })]) {
      verdicts(allowedCalls(env)).forEach((verdict) => expect(verdict).not.toBeNull());
    }
  });
});

describe("the runner settings the Doctor needs", () => {
  const real = JSON.parse(readFileSync(path.join(REPO_ROOT, ".claude", "runner-settings.json"), "utf8")) as { permissions: unknown; hooks: { PreToolUse: { matcher: string }[] } };
  const write = (value: unknown) => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "jf-doctor-settings-")), "runner-settings.json");
    writeFileSync(file, JSON.stringify(value));
    return file;
  };

  it("accepts the repository's file and refuses one without the Read hook (the Doctor's only file call is judged by it), shown on the bad input", () => {
    expect(checkRunnerDoctorHooks(path.join(REPO_ROOT, ".claude", "runner-settings.json"))).toEqual({ ok: true });
    const withoutRead = write({ ...real, hooks: { PreToolUse: real.hooks.PreToolUse.filter((entry) => entry.matcher !== "Read") } });
    expect(checkRunnerSettings(withoutRead)).toEqual({ ok: true }); // the older kinds' check does not look at it
    const refused = checkRunnerDoctorHooks(withoutRead);
    expect(refused.ok).toBe(false);
    expect(JSON.stringify(refused)).toContain("Read");
    const withoutSearch = write({ ...real, hooks: { PreToolUse: real.hooks.PreToolUse.filter((entry) => entry.matcher !== SEARCH_TOOL) } });
    expect(checkRunnerDoctorHooks(withoutSearch).ok).toBe(false);
  });
});
