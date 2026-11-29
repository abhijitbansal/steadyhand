/**
 * The `links` find mode (the batch application-link lookup after an alerts search): what it may read, write, run and fetch, asserted exactly.
 * It is new containment, so the rule lists are pinned whole, and the command file's section is walked against them.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  FIND_MODES, FIND_SCRATCH_FILES, FIND_WEB_MODES, GMAIL_ALLOWED_TOOLS, GMAIL_OTHER_TOOLS, HEADLESS_FIND_MODES, KINDS, buildArgv, checkRunnerFindHooks, runDenies, type RunOptions,
} from "./runner-config";
import { bashRuleMatches, cliPathRuleNames, valuesAfter } from "./runner-rules-support";

const RUN = "2026-11-27-find-0a1b2c3d";
const TARGET = "2026-11-27-find-1f2e3d4c";
const REPO = "/work/job-finder";
const CONFIG_DIR = "/home/me/.config/jf-local";
const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
const abs = (relative: string) => `//work/job-finder/${relative}`;
const folder = `tracker/candidates/${RUN}`;
const options: RunOptions = { mode: "links" };
const argv = buildArgv({ kind: "find-jobs", job: RUN, repo: REPO, configDir: CONFIG_DIR, settingsFile: `${REPO}/.claude/runner-settings.json`, budgetUsd: 4, maxTurns: 60, options });
const allowed = valuesAfter(argv, "--allowedTools");
const denied = valuesAfter(argv, "--disallowedTools");
const tools = valuesAfter(argv, "--tools")[0].split(",");
const command = readFileSync(path.join(REPO_ROOT, ".claude", "commands", "jf-find-jobs-headless.md"), "utf8");
const section = /^## links\n([\s\S]*?)(?=^## )/m.exec(command)?.[1] ?? "";

describe("links is a headless web mode", () => {
  it("is in HEADLESS_FIND_MODES (after link) and FIND_WEB_MODES, and FIND_MODES keeps page last", () => {
    expect([...HEADLESS_FIND_MODES]).toEqual(["alerts", "boards", "free", "score", "link", "links"]);
    expect([...FIND_WEB_MODES]).toEqual(["free", "link", "links"]);
    expect([...FIND_MODES].at(-1)).toBe("page");
  });

  it("the web tools are offered, allowed and un-denied, and no Gmail tool is allowed (all four are denied)", () => {
    for (const tool of ["WebFetch", "WebSearch"]) {
      expect(tools, tool).toContain(tool);
      expect(allowed, tool).toContain(tool);
      expect(denied, tool).not.toContain(tool);
    }
    expect(tools).toEqual(["Read", "Write", "Bash", "WebFetch", "WebSearch"]); // no Edit tool: a Write call is allowed by the Edit(//...) rule below
    expect(allowed.filter((rule) => rule.startsWith("mcp__"))).toEqual([]);
    for (const tool of [...GMAIL_ALLOWED_TOOLS, ...GMAIL_OTHER_TOOLS]) expect(denied, tool).toContain(tool);
  });

  it("keeps the shell-around-the-web denies of the other web modes", () => {
    expect(denied).toEqual(expect.arrayContaining(["Bash(curl *)", "Bash(gh *)", "Bash(python *)", "Bash(uv run python*)"]));
  });

  it("needs the web hooks wired, like free and link", () => {
    const real = path.join(REPO_ROOT, ".claude", "runner-settings.json");
    expect(checkRunnerFindHooks(real, "links")).toEqual({ ok: true });
  });
});

describe("what a links run reads, writes and runs", () => {
  const reads = allowed.filter((rule) => rule.startsWith("Read("));
  const writes = allowed.filter((rule) => /^(Write|Edit)\(/.test(rule));
  const shell = allowed.filter((rule) => rule.startsWith("Bash("));

  it("reads its command file, its own request.json and its own links.json, and nothing else", () => {
    expect(reads).toEqual([
      `Read(${abs(".claude/commands/jf-find-jobs-headless.md")})`, `Read(${abs(`${folder}/request.json`)})`, `Read(${abs(`${folder}/links.json`)})`,
    ]);
    expect(reads.join("\n")).not.toMatch(/candidates\.json|search-criteria|profile\//);
  });

  it("never reads a candidates.json: the deny stays (only score drops it) and no criteria file is allowed", () => {
    expect(denied).toContain("Read(**/candidates.json)");
    for (const run of [RUN, TARGET]) expect(reads.some((rule) => cliPathRuleNames("Read", rule, REPO, path.join(REPO, `tracker/candidates/${run}/candidates.json`))), run).toBe(false);
    expect(reads.some((rule) => rule.includes("search-criteria"))).toBe(false);
  });

  it("writes links.json by exact name, as an Edit(//...) rule (a path-scoped Write rule never matches), and nothing else", () => {
    expect(writes).toEqual([`Edit(${abs(`${folder}/links.json`)})`]);
    expect(allowed.some((rule) => rule.startsWith("Write("))).toBe(false);
    const file = path.join(REPO, folder, "links.json");
    expect(allowed.some((rule) => cliPathRuleNames("Write", rule, REPO, file))).toBe(true);
    for (const name of ["request.json", "candidates.json", "link.txt", "posting-1.json", "mail-1.txt"]) {
      expect(allowed.some((rule) => cliPathRuleNames("Write", rule, REPO, path.join(REPO, folder, name))), name).toBe(false);
    }
  });

  it("request.json and candidates.json stay denied for Write and Edit, and no bare Edit or Write deny swallows the allow", () => {
    for (const name of ["request.json", "candidates.json"]) {
      const file = path.join(REPO, folder, name);
      expect(denied.some((rule) => cliPathRuleNames("Edit", rule, REPO, file)), name).toBe(true);
    }
    expect(denied).not.toContain("Edit");
    expect(denied).not.toContain("Write");
    const links = path.join(REPO, folder, "links.json");
    expect(denied.filter((rule) => cliPathRuleNames("Write", rule, REPO, links) || cliPathRuleNames("Edit", rule, REPO, links))).toEqual([]);
    expect(runDenies(RUN, REPO, CONFIG_DIR, "find-jobs", options).filter((rule) => cliPathRuleNames("Write", rule, REPO, links))).toEqual([]);
  });

  it("runs suggest-links for its own run and no other command", () => {
    expect(shell).toEqual([`Bash(uv run jf candidates suggest-links --run ${RUN})`]);
    expect(bashRuleMatches(shell[0], `uv run jf candidates suggest-links --run ${TARGET}`)).toBe(false);
    expect(bashRuleMatches(shell[0], `uv run jf candidates suggest-link --run ${RUN}`)).toBe(false);
    expect(denied).toEqual(expect.arrayContaining(["Bash(uv run jf candidates list*)", "Bash(uv run jf candidates accept*)", "Bash(uv run jf candidates new-run*)", "Bash(uv run jf upsert*)", "Bash(uv run jf link*)"]));
    for (const rule of shell) expect(denied.some((deny) => bashRuleMatches(deny, rule.slice(5, -1))), rule).toBe(false); // a deny beats an allow: none may name the one command
  });

  it("buildArgv refuses a target for a links run (the target rides in request.json, and only score reads another run's file)", () => {
    expect(() => buildArgv({ kind: "find-jobs", job: RUN, repo: REPO, configDir: CONFIG_DIR, settingsFile: `${REPO}/.claude/runner-settings.json`, budgetUsd: 4, maxTurns: 60, options: { mode: "links", target: TARGET } })).toThrow(/target/);
  });

  it("FIND_SCRATCH_FILES names links.json, so the manager's cleanup removes it", () => {
    expect(FIND_SCRATCH_FILES(RUN)).toContain(`${folder}/links.json`);
  });

  it("the find kind still offers Write and never Edit", () => {
    expect(KINDS["find-jobs"].builtinTools(options)).not.toContain("Edit");
  });
});

describe("the command file's links section", () => {
  it("exists, names the mode in the description, the first paragraph and step 1, and sits before the last step", () => {
    expect(section.length).toBeGreaterThan(200);
    expect(command.split("\n")[1]).toContain("link or links");
    expect(command).toContain("a `links` request carries `target_run` and `items`");
    expect(command.indexOf("## links")).toBeLessThan(command.indexOf("## last step"));
  });

  it("names the one file it writes in its absolute form, the one command it runs, and no file its rules do not admit", () => {
    expect(section).toContain("<working directory>/tracker/candidates/<run>/links.json");
    expect(section).toContain("uv run jf candidates suggest-links --run <run>");
    expect(section).toContain("`WebSearch`");
    expect(section).toContain("`WebFetch`");
    expect(section).not.toMatch(/candidates\.json|link\.txt|posting-|mail-|search-criteria|fact-sheet|jf candidates (add|score|list|accept)/);
    expect(section).toMatch(/never open or search LinkedIn/i);
    for (const named of section.match(/`?tracker\/[A-Za-z0-9<>_./-]+/g) ?? []) expect(named.replace("`", ""), named).toMatch(/^tracker\/candidates\/<run>\/(request|links)\.json$/);
  });

  it("limits what it asks of the web", () => {
    expect(section).toMatch(/at most 3 pages for one item and 40 pages in all/i);
    expect(section).toContain("`standard`");
  });
});
