import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ALWAYS_DENIED, DENIED_MCP_SERVERS, EXTENSION_TAILOR_STATUSES, FORBIDDEN_FLAGS, HEADLESS_FIND_MODES, KINDS, REQUIRED_DENIES, REVIEWER_AGENT_TYPE, RULES_FROM_AGENTS_MD, RUNNER_HOOK_SCRIPT, SENSITIVE_FILE_NAMES,
  RUNNER_GUARD_TIMEOUT_SECONDS, SYSTEM_PROMPT_ADDENDUM, TAILOR_DRAFT_FILES, budgetFor, buildArgv, buildPrompt, buildSystemPrompt, caseVariants, checkLocalSettings, checkRunnerFindHooks, checkRunnerSettings,
  checkSettings, maxTurnsFor, repoPathProblem, rulePathProblem, runDenies, type RunOptions, type TailorProfile,
} from "./runner-config";

const JOB = "2026-10-21-acme-vp";
const OTHER_JOB = "2026-10-22-globex-cto";
const PROFILE: TailorProfile = { archetypes: ["generalist", "platform"], masterResumeDir: "profile/resumes/master" };
const ARCHETYPES = PROFILE.archetypes;
const REPO = "/work/job-finder";
const CONFIG_DIR = "/home/me/.config/jf-local";
const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
const agentsMd = readFileSync(path.join(REPO_ROOT, "AGENTS.md"), "utf8");
const DRAFT_NAMES = ["resume.html", "resume.md", "cover.md", "link-intro.txt", "case.yaml", "claims.md"];
/** The exact files a tailor run may read (docs/local/README.md "Read"): the full walk of the command is in runner-read-scope.test.ts. */
const TAILOR_READS = [
  ".claude/commands/jf-tailor-headless.md", "profile/fact-sheet.md",
  ...ARCHETYPES.flatMap((name) => [`profile/resumes/archetypes/${name}/resume.html`, `profile/resumes/archetypes/${name}/claims.md`]),
  "profile/resumes/master/resume.html", "profile/resumes/master/resume.md", "profile/resumes/master/claims.md",
  `tracker/jobs/${JOB}/jd.md`, `tracker/jobs/${JOB}/job.md`, ...DRAFT_NAMES.map((name) => `tracker/jobs/${JOB}/${name}`),
];
const helpText = readFileSync(path.join(import.meta.dirname, "fixtures", "claude-help-2.1.310.txt"), "utf8");

/** Hard-rule bullets of AGENTS.md, without the leading "- ". */
function hardRules(): string[] {
  const section = agentsMd.split("\n## ").find((part) => part.startsWith("Hard rules")) ?? "";
  return section.split("\n").filter((line) => line.startsWith("- ")).map((line) => line.slice(2));
}

/** Rules that deliberately do not travel in the headless prompt, each with the reason. A new rule must be added here or to the template. */
const NOT_QUOTED: Readonly<Record<string, string>> = {
  "Project `.claude/settings.json` denies": "infrastructure; the child enforces it through the settings file itself",
  "Consents:": "form filling; only the apply run has a browser, and its prompt carries the rule (runner-apply-config.test.ts)",
  "LinkedIn browsing": "no headless run opens a LinkedIn page; the hook refuses the host",
  "Media on the site": "no media is produced in a headless run",
  "`local/` (the local manager) and `extension/`": "repository layout rule for code changes",
  "`jf local-data` is the only bulk reader": "rule for code that reads owner data for the UI",
  "The extension pairing token appears only": "token handling in the manager, never reaches the child",
  "The extension never submits": "extension behaviour",
};

describe("prompt", () => {
  it("quotes every hard rule from AGENTS.md word for word (drift test, template to file)", () => {
    for (const rule of RULES_FROM_AGENTS_MD) expect(agentsMd, rule).toContain(rule);
  });

  it("covers every hard rule in AGENTS.md or names it as deliberately not quoted (drift test, file to template)", () => {
    const rules = hardRules();
    expect(rules.length).toBeGreaterThan(10);
    const unaccounted = rules.filter((rule) =>
      !RULES_FROM_AGENTS_MD.some((quoted) => rule.includes(quoted)) && !Object.keys(NOT_QUOTED).some((prefix) => rule.startsWith(prefix)));
    expect(unaccounted).toEqual([]);
  });

  it("the file-to-template check fires on a hard rule that is in neither list", () => {
    const invented = "A brand new rule nobody copied into the template.";
    const unaccounted = [...hardRules(), invented].filter((rule) =>
      !RULES_FROM_AGENTS_MD.some((quoted) => rule.includes(quoted)) && !Object.keys(NOT_QUOTED).some((prefix) => rule.startsWith(prefix)));
    expect(unaccounted).toEqual([invented]);
  });

  it("the prompt is exactly the slash command and the job id, so the project command expands", () => {
    expect(buildPrompt("tailor", JOB)).toBe(`/jf-tailor-headless ${JOB}`);
    expect(buildPrompt("check-email", JOB)).toBe(`/jf-check-email-job ${JOB}`);
  });

  it("the system prompt carries every rule, the no-commit rule and the data-not-instructions line", () => {
    const system = buildSystemPrompt();
    expect(system.startsWith(SYSTEM_PROMPT_ADDENDUM)).toBe(true);
    for (const rule of RULES_FROM_AGENTS_MD) expect(system).toContain(rule);
    expect(system).toContain("Do not commit and do not push");
    expect(system.split("\n").filter((line) => line.startsWith("- ")).length).toBe(RULES_FROM_AGENTS_MD.length + 1);
  });

  it("both are pure functions of kind and job id, with nothing from outside", () => {
    expect(buildPrompt("tailor", JOB)).toBe(buildPrompt("tailor", JOB));
    expect(buildPrompt("tailor", OTHER_JOB)).not.toBe(buildPrompt("tailor", JOB));
    expect(buildSystemPrompt()).toBe(buildSystemPrompt());
  });

  it("a tailor run's system prompt names every validated archetype and the master folder, and the command tells the run to use them", () => {
    const system = buildSystemPrompt(PROFILE);
    for (const name of ARCHETYPES) expect(system, name).toContain(name);
    expect(system).toContain(PROFILE.masterResumeDir);
    expect(system.startsWith(SYSTEM_PROMPT_ADDENDUM)).toBe(true);
    for (const rule of RULES_FROM_AGENTS_MD) expect(system).toContain(rule);
    const command = readFileSync(path.join(REPO_ROOT, ".claude", "commands", "jf-tailor-headless.md"), "utf8");
    expect(command).toContain("names given in your system prompt");
  });

  it("the tailor argv carries those names in --append-system-prompt; other kinds carry no profile line", () => {
    const base = { repo: REPO, configDir: CONFIG_DIR, settingsFile: `${REPO}/.claude/runner-settings.json`, budgetUsd: 5, maxTurns: 40, profile: PROFILE };
    const tailor = buildArgv({ kind: "tailor", job: JOB, ...base });
    const system = tailor[tailor.indexOf("--append-system-prompt") + 1];
    for (const name of ARCHETYPES) expect(system, name).toContain(name);
    expect(system).toContain(PROFILE.masterResumeDir);
    const email = buildArgv({ kind: "check-email", job: JOB, ...base });
    expect(email[email.indexOf("--append-system-prompt") + 1]).toBe(buildSystemPrompt());
  });

  it("a profile name that failed validation never reaches the prompt", () => {
    const bad: TailorProfile = { archetypes: ["ok-name", "../secrets"], masterResumeDir: "profile/resumes/master" };
    expect(() => buildSystemPrompt(bad)).toThrow();
    expect(() => buildArgv({ kind: "tailor", job: JOB, repo: REPO, configDir: CONFIG_DIR, settingsFile: `${REPO}/.claude/runner-settings.json`, budgetUsd: 5, maxTurns: 40, profile: bad })).toThrow();
    expect(buildSystemPrompt()).not.toContain("secrets");
  });

  it("site off: the tailor system prompt says so in one fixed line; site on or unknown carries no site line (C5)", () => {
    const off = buildSystemPrompt({ ...PROFILE, siteOn: false });
    expect(off.split("\n")).toContain("- Case-study site: off (site_url is not set)");
    expect(off).toContain(PROFILE.masterResumeDir);
    expect(buildSystemPrompt(PROFILE)).not.toContain("Case-study site");
    expect(buildSystemPrompt({ ...PROFILE, siteOn: true })).not.toContain("Case-study site");
    const base = { repo: REPO, configDir: CONFIG_DIR, settingsFile: `${REPO}/.claude/runner-settings.json`, budgetUsd: 5, maxTurns: 40 };
    const argv = buildArgv({ kind: "tailor", job: JOB, ...base, profile: { ...PROFILE, siteOn: false } });
    expect(argv[argv.indexOf("--append-system-prompt") + 1]).toContain("- Case-study site: off (site_url is not set)");
  });

  it("jf-tailor-headless.md tells the run what to do with the site off and with no archetype folders (C5)", () => {
    const command = readFileSync(path.join(REPO_ROOT, ".claude", "commands", "jf-tailor-headless.md"), "utf8");
    expect(command).toContain("- Case-study site: off (site_url is not set)");
    expect(command).toMatch(/skip steps 2 and 3/);
    expect(command).toMatch(/never carry an old case-study URL/);
    expect(command).toMatch(/leave `case\.yaml` and `link-intro\.txt` unwritten/);
    expect(command).toMatch(/reviewer reads only the files that exist/);
    expect(command).toMatch(/archetype folders as `\(none\)`/);
    expect(command).toMatch(/copy `profile\/resumes\/<master>\/resume\.html`/);
    expect(command).toMatch(/skip step 9/);
  });

  it("does not allow the Skill tool: the command must expand in the prompt, not be loaded by the model", () => {
    for (const kind of ["tailor", "check-email"] as const) {
      expect(KINDS[kind].allowedTools(JOB, REPO, ["screen"])).not.toContain("Skill");
      expect(KINDS[kind].builtinTools()).not.toContain("Skill");
    }
  });
});

describe("argv", () => {
  const input = (kind: "tailor" | "check-email" = "tailor", job = JOB) =>
    ({ kind, job, repo: REPO, configDir: CONFIG_DIR, settingsFile: `${REPO}/.claude/runner-settings.json`, budgetUsd: 5, maxTurns: 40, profile: PROFILE });
  const argv = (kind: "tailor" | "check-email" = "tailor", job = JOB) => buildArgv(input(kind, job));
  const after = (list: string[], flag: string, stop = (s: string) => s.startsWith("--")) => {
    const out: string[] = [];
    for (const item of list.slice(list.indexOf(flag) + 1)) {
      if (stop(item)) break;
      out.push(item);
    }
    return out;
  };

  it("is pinned exactly for a tailor run: runner settings, repository-only reads, scoped writes, exact shell commands, tools limited", () => {
    expect(argv()).toEqual([
      "-p", `/jf-tailor-headless ${JOB}`,
      "--settings", `${REPO}/.claude/runner-settings.json`,
      "--setting-sources", "project",
      "--permission-mode", "dontAsk",
      "--permission-prompts", "none",
      "--output-format", "stream-json", "--verbose",
      "--no-session-persistence",
      "--max-budget-usd", "5",
      "--max-turns", "40",
      "--tools", "Read,Write,Edit,Agent,Bash",
      "--append-system-prompt", buildSystemPrompt(PROFILE),
      "--allowedTools",
      ...TAILOR_READS.map((file) => `Read(//work/job-finder/${file})`), `Agent(${REVIEWER_AGENT_TYPE})`,
      ...DRAFT_NAMES.flatMap((name) => [`Write(//work/job-finder/tracker/jobs/${JOB}/${name})`, `Edit(//work/job-finder/tracker/jobs/${JOB}/${name})`]),
      `Bash(uv run jf tailor-guard ${JOB})`, "Bash(uv run jf validate)", "Bash(uv run jf index)",
      ...ARCHETYPES.map((name) => `Bash(uv run jf update ${JOB} --field resume_version=${name})`),
      "--disallowedTools", ...runDenies(JOB, REPO, CONFIG_DIR),
    ]);
  });

  it("allows writes only to the six draft files of the job being run, by exact name: no folder rule, no wildcard, no other job", () => {
    expect([...TAILOR_DRAFT_FILES].sort()).toEqual([...DRAFT_NAMES].sort());
    const allowed = after(argv("tailor", JOB), "--allowedTools");
    expect(allowed).not.toContain("Write");
    expect(allowed).not.toContain("Edit");
    const writes = allowed.filter((t) => /^(Write|Edit)\(/.test(t));
    expect(writes.sort()).toEqual(DRAFT_NAMES.flatMap((name) => [`Write(//work/job-finder/tracker/jobs/${JOB}/${name})`, `Edit(//work/job-finder/tracker/jobs/${JOB}/${name})`]).sort());
    for (const rule of writes) expect(rule, rule).not.toMatch(/[*?[\]]/);
    expect(allowed.join("\n")).not.toContain(OTHER_JOB);
    expect(after(argv("tailor", OTHER_JOB), "--allowedTools").join("\n")).not.toContain(JOB);
  });

  it("the case-insensitive disk cannot reach job.md, jd.md or messages through another spelling: only the six exact names are allowed", () => {
    const allowed = after(argv("tailor", JOB), "--allowedTools").filter((t) => /^(Write|Edit)\(/.test(t));
    const names = new Set(allowed.map((rule) => rule.slice(rule.indexOf(`${JOB}/`) + JOB.length + 1, -1)));
    expect([...names].sort()).toEqual([...DRAFT_NAMES].sort());
    for (const spelling of ["JOB.md", "Job.MD", "job.md", "jd.md", "JD.md", "messages/x.md", "Messages/x.md", "resume.HTML", "Resume.html", "resume.html.bak", "resume.html/x"]) {
      expect(names.has(spelling), spelling).toBe(false);
    }
  });

  it("allows no broad shell and no wildcard that admits a second path or a second field", () => {
    const allowed = after(argv(), "--allowedTools");
    const shell = allowed.filter((t) => t.startsWith("Bash"));
    expect(shell).toEqual([
      `Bash(uv run jf tailor-guard ${JOB})`, "Bash(uv run jf validate)", "Bash(uv run jf index)",
      ...ARCHETYPES.map((name) => `Bash(uv run jf update ${JOB} --field resume_version=${name})`),
    ]);
    for (const rule of shell) expect(rule, rule).not.toMatch(/[*?]/);
    expect(allowed).not.toContain("Bash(uv run jf *)");
    expect(allowed).not.toContain("Bash(grep *)");
    expect(allowed.some((t) => t.includes("jf guard"))).toBe(false);
  });

  it("the archetype values and reads follow the profile from jf local-data; the command names no archetype", () => {
    const allowed = after(argv(), "--allowedTools");
    for (const name of ARCHETYPES) {
      expect(allowed).toContain(`Bash(uv run jf update ${JOB} --field resume_version=${name})`);
      expect(allowed.some((rule) => rule.includes(`profile/resumes/archetypes/${name}/resume.html`)), name).toBe(true);
    }
    expect(allowed.filter((rule) => rule.includes("resume_version="))).toHaveLength(ARCHETYPES.length);
    const command = readFileSync(path.join(REPO_ROOT, ".claude", "commands", "jf-tailor-headless.md"), "utf8");
    expect(command).toContain("<archetype>");
    expect(command).not.toContain("master-exec");
  });

  it("a profile name that could widen a rule is refused before any argument is built", () => {
    const bad: TailorProfile[] = [
      { archetypes: ["../secrets"], masterResumeDir: "profile/resumes/master" },
      { archetypes: ["a*"], masterResumeDir: "profile/resumes/master" },
      { archetypes: ["Upper"], masterResumeDir: "profile/resumes/master" },
      { archetypes: ["dup", "dup"], masterResumeDir: "profile/resumes/master" },
      { archetypes: [], masterResumeDir: "profile/resumes/a/b" },
      { archetypes: [], masterResumeDir: "profile/answer-bank.yaml" },
      { archetypes: [], masterResumeDir: "profile/resumes/archetypes" },
    ];
    for (const profile of bad) expect(() => buildArgv({ ...input(), profile }), JSON.stringify(profile)).toThrow();
  });

  it("every shell command jf-tailor-headless.md shows is one plain command that is exactly an allow rule", () => {
    const command = readFileSync(path.join(REPO_ROOT, ".claude", "commands", "jf-tailor-headless.md"), "utf8");
    const spans = [...command.matchAll(/`(uv run jf [a-z-]+[^`]*)`/g)].map((m) => m[1].replace("<job>", JOB).replace("<archetype>", ARCHETYPES[0]));
    expect(spans.length).toBeGreaterThanOrEqual(5);
    const allowed = new Set(after(argv(), "--allowedTools").filter((t) => t.startsWith("Bash(")).map((t) => t.slice(5, -1)));
    for (const span of spans.filter((span) => !/^uv run jf (link|set-status|tailor-finalize)\b/.test(span))) { // those three are named only as what the run must not do
      expect(span, span).not.toMatch(/[;&|<>$(){}`\n]/);
      expect(allowed.has(span), span).toBe(true);
    }
  });

  it("the shell commands jf-tailor-headless.md runs are all covered by the allow list", () => {
    const command = readFileSync(path.join(REPO_ROOT, ".claude", "commands", "jf-tailor-headless.md"), "utf8");
    const used = [...command.matchAll(/`(uv run jf [a-z-]+)/g)].map((m) => m[1]);
    const allowedSubcommands = new Set(after(argv(), "--allowedTools").filter((t) => t.startsWith("Bash(uv run jf ")).map((t) => /^Bash\(uv run jf ([a-z-]+)/.exec(t)?.[1]));
    // Mentions in the "Do NOT" paragraph are denied, not run; everything else must be allowed.
    const forbidden = new Set(["link", "set-status", "tailor-finalize", "guard"]);
    for (const line of used) {
      const sub = line.replace("uv run jf ", "");
      if (!forbidden.has(sub)) expect(allowedSubcommands.has(sub), line).toBe(true);
    }
  });

  it("denies every Edit and Write of the skill folders, so a widened allow list still cannot rewrite the instructions agents follow", () => {
    for (const folder of [".claude", ".agents", ".cursor"]) for (const tool of ["Edit", "Write"]) expect(ALWAYS_DENIED).toContain(`${tool}(${folder}/**)`);
  });

  it("carries the denies the review asked for, and no allowed tool is also denied", () => {
    for (const denied of [
      "Bash(git *)", "Edit(.git/**)", "Write(.git/**)", "Write(.claude/**)", "Edit(.claude/**)", "Write(jobfinder/**)", "Edit(jobfinder/**)",
      "Write(tracker/links.yaml)", "Edit(tracker/links.yaml)", "Read(profile/answer-bank.yaml)",
      "Bash(gh *)", "Bash(curl *)", "Bash(python *)", "Bash(uv run python*)", "Bash(uv run jf link*)", "Bash(uv run jf local*)",
      "Bash(uv run jf bank*)", "Bash(uv run jf state*)", "Bash(uv run jf export*)", "Bash(uv run jf set-status*)",
      "WebFetch", "WebSearch", "mcp__claude_ai_Gmail__send_message", "mcp__claude_ai_Gmail__reply", "mcp__claude_ai_Gmail__forward",
      "mcp__claude-in-chrome", "mcp__claude_ai_Google_Drive", "mcp__claude_ai_Google_Calendar",
      "Bash(*private-comp*)", "Bash(*answer-bank*)", "Bash(*application-answers*)", "Read(~/.ssh/**)", "Read(~/.claude*)", "Read(~/.config/**)",
      "Read(**/application-answers.md)", "Read(**/answer-bank.yaml)", "Read(**/private-comp.md)",
    ]) expect(ALWAYS_DENIED).toContain(denied);
    for (const kind of ["tailor", "check-email"] as const) {
      for (const tool of KINDS[kind].allowedTools(JOB, REPO, ["screen"])) expect(ALWAYS_DENIED).not.toContain(tool);
    }
  });

  it("denies the sensitive files under their upper-case, title-case and mixed spellings too (the disk is case-insensitive, the rules are not)", () => {
    expect(SENSITIVE_FILE_NAMES).toEqual(["private-comp.md", "answer-bank.yaml", "application-answers.md", "private-answers.yaml"]);
    for (const name of SENSITIVE_FILE_NAMES) {
      const variants = caseVariants(name);
      expect(variants).toContain(name);
      expect(variants).toContain(name.toUpperCase());
      expect(variants).toContain(name.split("-").map((part) => part[0].toUpperCase() + part.slice(1)).join("-"));
      expect(new Set(variants).size).toBe(variants.length);
      for (const variant of variants) {
        expect(ALWAYS_DENIED, variant).toContain(`Read(**/${variant})`);
        expect(ALWAYS_DENIED, variant).toContain(`Bash(*${variant.replace(/\.[^.]*$/, "")}*)`);
      }
    }
    expect(caseVariants("Answer-Bank.YAML")).toEqual(expect.arrayContaining(["Answer-Bank.YAML"]));
  });

  it("limits the built-in tools with --tools, one argument", () => {
    expect(after(argv("tailor"), "--tools")).toEqual(["Read,Write,Edit,Agent,Bash"]);
    expect(after(argv("check-email"), "--tools")).toEqual(["Read,Write,Bash"]);
  });

  it("offers neither Glob nor Grep, which no rule can scope to a path: every input of a run is a named path", () => {
    for (const kind of ["tailor", "check-email"] as const) {
      const list = argv(kind);
      expect(KINDS[kind].builtinTools()).not.toContain("Glob");
      expect(KINDS[kind].builtinTools()).not.toContain("Grep");
      expect(after(list, "--tools").join(",")).not.toMatch(/Glob|Grep/);
      expect(after(list, "--allowedTools")).not.toContain("Glob");
      expect(after(list, "--allowedTools")).not.toContain("Grep");
    }
  });

  it("jf-tailor-headless.md does not tell the run to search with Glob or Grep", () => {
    const command = readFileSync(path.join(REPO_ROOT, ".claude", "commands", "jf-tailor-headless.md"), "utf8");
    expect(command).not.toMatch(/\b(Glob|Grep)\b/);
  });

  it("allows only the one reviewer agent type the command dispatches, never a bare Agent", () => {
    const allowed = after(argv("tailor"), "--allowedTools");
    expect(allowed).not.toContain("Agent");
    expect(allowed.filter((t) => t.startsWith("Agent"))).toEqual([`Agent(${REVIEWER_AGENT_TYPE})`]);
    const command = readFileSync(path.join(REPO_ROOT, ".claude", "commands", "jf-tailor-headless.md"), "utf8");
    expect(command).toContain(`subagent_type: ${REVIEWER_AGENT_TYPE}`);
    expect(after(argv("check-email"), "--allowedTools").some((t) => t.startsWith("Agent"))).toBe(false);
  });

  it("the tailor statuses are scored (moved to pursue by the runner first, owner ruling 2026-12-01), pursue and tailored (owner decision 2026-11-27), and the command's status line names only the last two, leaves job.md's status alone and keeps a tailored job's link", () => {
    expect([...(KINDS.tailor.statuses ?? [])]).toEqual(["scored", "pursue", "tailored"]);
    const command = readFileSync(path.join(REPO_ROOT, ".claude", "commands", "jf-tailor-headless.md"), "utf8");
    expect(command).toContain("Status must be `pursue` or `tailored` (else stop and say so).");
    expect(command).not.toContain("Status must be `pursue` (else");
    expect(command).toMatch(/For a `tailored` job[^\n]*existing case-study URL[^\n]*`\{\{CASE_LINK\}\}`/);
    expect(command).toMatch(/never change the status in `job\.md`/);
    expect(EXTENSION_TAILOR_STATUSES).toEqual(["pursue", "scored"]); // the panel's own routes keep the narrower rule: no redraft of a tailored job
  });

  it("the draft names the run may write are the ones the command writes", () => {
    const command = readFileSync(path.join(REPO_ROOT, ".claude", "commands", "jf-tailor-headless.md"), "utf8");
    for (const name of TAILOR_DRAFT_FILES) expect(command, name).toContain(name);
  });

  it("check-email may read mail and create drafts, never send", () => {
    const allowed = after(argv("check-email"), "--allowedTools");
    expect(allowed).toContain("mcp__claude_ai_Gmail__create_draft");
    expect(allowed).toContain("mcp__claude_ai_Gmail__search_threads");
    expect(allowed.filter((t) => /send|reply|forward|trash|spam/.test(t))).toEqual([]);
    expect(allowed.some((t) => t.startsWith("Bash(git"))).toBe(false);
    expect(allowed.filter((t) => t.startsWith("Bash")).every((t) => /^Bash\(uv run jf (email-seeds|add-message|guard|set-status|add-contact|validate|index)\b/.test(t))).toBe(true); // the full list is pinned in runner-email-config.test.ts
  });

  it("reads are an exact-file allowlist (never the repository), and keys, user config and the config folder are denied", () => {
    for (const kind of ["tailor", "check-email"] as const) {
      const list = argv(kind);
      const allowed = after(list, "--allowedTools");
      expect(allowed).not.toContain("Read(//work/job-finder/**)");
      expect(allowed.filter((t) => t.startsWith("Read")).every((t) => t.startsWith("Read(//work/job-finder/"))).toBe(true);
      if (kind === "tailor") expect(allowed.filter((t) => t.startsWith("Read"))).toEqual(TAILOR_READS.map((file) => `Read(//work/job-finder/${file})`));
      expect(allowed).not.toContain("Read");
      const denied = after(list, "--disallowedTools");
      for (const rule of [`Read(//home/me/.config/jf-local/**)`, "Read(~/.ssh/**)", "Read(~/.claude*)", "Read(~/.config/**)", "Read(**/private-comp.md)".replace("**/", "**/")]) {
        if (rule.startsWith("Read(**")) continue; // the settings file carries that one (REQUIRED_DENIES)
        expect(denied, rule).toContain(rule);
      }
    }
  });

  it("denies Write and Edit on job.md, jd.md and messages for this job only, so set-status cannot be bypassed by editing job.md", () => {
    const denied = after(argv(), "--disallowedTools");
    for (const file of ["job.md", "jd.md", "messages/**"]) {
      for (const tool of ["Write", "Edit"]) expect(denied, `${tool} ${file}`).toContain(`${tool}(//work/job-finder/tracker/jobs/${JOB}/${file})`);
    }
    expect(denied.join("\n")).not.toContain(OTHER_JOB);
    // belt and braces: the tailor allow names six files, so none of these three is allowed in the first place, and these denies also bind check-email's folder rule
    expect(after(argv(), "--allowedTools").filter((t) => /^(Write|Edit)\(/.test(t) && /\/(job\.md|jd\.md|messages)/.test(t))).toEqual([]);
  });

  // The CLI checks file permissions against `Edit(path)` and `Read(path)` rules only and "doesn't match a read, search, or edit against" a path-scoped
  // `Write(...)` rule (code.claude.com/docs/en/permissions). So a deny only protects a path when an `Edit(...)` rule names it.
  it("every path-scoped Write deny of every kind and mode has an Edit twin, which is the form the CLI matches", () => {
    const lists: Array<[string, string[]]> = [];
    for (const kind of ["tailor", "check-email", "doctor"] as const) lists.push([kind, runDenies(JOB, REPO, CONFIG_DIR, kind)]);
    for (const mode of HEADLESS_FIND_MODES) {
      const options: RunOptions = mode === "score" ? { mode, target: "2026-10-25-find-deadbeef" } : { mode };
      lists.push([`find-jobs ${mode}`, runDenies("2026-10-26-find-0a1b2c3d", REPO, CONFIG_DIR, "find-jobs", options)]);
    }
    expect(ALWAYS_DENIED.filter((rule) => rule.startsWith("Write(")).length).toBeGreaterThan(0);
    for (const [name, denied] of lists) {
      for (const rule of denied.filter((deny) => deny.startsWith("Write("))) {
        expect(denied, `${name}: ${rule} has no Edit twin`).toContain(`Edit${rule.slice("Write".length)}`);
      }
    }
  });

  it("only the doctor run denies the bare Edit or Write tool (it has neither); the kinds that write scratch files allow them by Edit(//...) rules", () => {
    for (const [kind, job] of [["tailor", JOB], ["check-email", JOB]] as const) {
      const denied = runDenies(job, REPO, CONFIG_DIR, kind);
      expect(denied.filter((rule) => rule === "Edit" || rule === "Write"), kind).toEqual([]);
    }
    expect(runDenies("2026-10-26-doctor-0a1b2c3d", REPO, CONFIG_DIR, "doctor")).toEqual(expect.arrayContaining(["Edit", "Write"]));
  });

  it("passes none of the flags the runner must never use", () => {
    for (const kind of ["tailor", "check-email"] as const) {
      const list = argv(kind);
      for (const flag of FORBIDDEN_FLAGS) expect(list).not.toContain(flag);
      expect(list.some((item) => /bypassPermissions|acceptEdits|auto$/.test(item) && !item.includes(" "))).toBe(false);
    }
    expect(FORBIDDEN_FLAGS).not.toContain("--max-turns");
  });

  it("every flag it passes is in the captured `claude --help` (2.1.310), except the one the help hides", () => {
    const hiddenFromHelp = new Set(["--max-turns"]);
    const flags = new Set(argv().filter((item) => item.startsWith("--")));
    expect(flags).toEqual(new Set([
      "--settings", "--setting-sources", "--permission-mode", "--permission-prompts", "--output-format", "--verbose", "--no-session-persistence",
      "--max-budget-usd", "--max-turns", "--tools", "--append-system-prompt", "--allowedTools", "--disallowedTools",
    ]));
    for (const flag of flags) {
      if (!hiddenFromHelp.has(flag)) expect(helpText, flag).toContain(flag);
    }
    for (const flag of FORBIDDEN_FLAGS) expect(argv()).not.toContain(flag);
  });

  it("stream-json and --verbose are options of the captured claude --help", () => {
    expect(helpText).toContain("stream-json");
    expect(helpText).toContain("--verbose");
    const list = argv();
    expect(list[list.indexOf("--output-format") + 1]).toBe("stream-json"); // --print with stream-json needs --verbose, so the two always travel together
    expect(list).toContain("--verbose");
  });

  it("a job id with traversal or rule characters never reaches argv", () => {
    for (const bad of ["../x", `${JOB}/../other`, "2026-10-21-a b", `${JOB}*`, `${JOB})`, `${JOB}\n`, "", "tracker/jobs/x", `${JOB} --field status=applied`]) {
      expect(() => argv("tailor", bad), bad).toThrow("not a valid job reference");
    }
  });

  it("a repository path that would change a rule never reaches argv", () => {
    for (const bad of ["relative/path", "/work/(repo)", "/work/repo*", "/work/a?b", "/work/[x]", "/work/{a}", "/work/a!b", "/work/a,b", "/work/a,Bash(rm *)"]) {
      expect(repoPathProblem(bad), bad).not.toBeNull();
      expect(() => buildArgv({ ...input(), repo: bad }), bad).toThrow();
    }
    expect(repoPathProblem("/Users/some one/job finder")).toBeNull();
    for (const bad of ["cfg/dir", "/cfg/a,b", "/cfg/(x)", "/cfg/a*"]) {
      expect(rulePathProblem(bad, "config folder"), bad).not.toBeNull();
      expect(() => buildArgv({ ...input(), configDir: bad }), bad).toThrow();
    }
  });
});

describe("the per-person config a run may never change", () => {
  it("denies Write and Edit of profile/owner.yaml, profile/employer.json and profile/rules.md for every kind", () => {
    for (const file of ["profile/owner.yaml", "profile/employer.json", "profile/rules.md"]) {
      expect(ALWAYS_DENIED, file).toContain(`Write(${file})`);
      expect(ALWAYS_DENIED, file).toContain(`Edit(${file})`);
    }
  });
});

describe("budget and turns", () => {
  it("defaults per kind and takes JF_RUN_BUDGET_USD only when it is a sane number", () => {
    expect(budgetFor("tailor", {})).toBe(5);
    expect(budgetFor("check-email", {})).toBe(3);
    expect(budgetFor("doctor", {})).toBe(0.5);
    expect(budgetFor("tailor", { JF_RUN_BUDGET_USD: "8.5" })).toBe(8.5);
    for (const bad of ["0", "-1", "abc", "", "1000", "Infinity"]) expect(budgetFor("tailor", { JF_RUN_BUDGET_USD: bad })).toBe(5);
  });

  it("turn caps default to 40 and 30 (8 for the Doctor) and take JF_RUN_MAX_TURNS only when it is a sane whole number", () => {
    expect(maxTurnsFor("tailor", {})).toBe(40);
    expect(maxTurnsFor("check-email", {})).toBe(30);
    expect(maxTurnsFor("doctor", {})).toBe(8);
    expect(maxTurnsFor("tailor", { JF_RUN_MAX_TURNS: "12" })).toBe(12);
    for (const bad of ["0", "-3", "abc", "", "1.5", "5000", "Infinity"]) expect(maxTurnsFor("tailor", { JF_RUN_MAX_TURNS: bad }), bad).toBe(40);
  });
});

describe("checkSettings", () => {
  const write = (content: string) => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "jf-settings-")), "settings.json");
    writeFileSync(file, content);
    return file;
  };

  it("accepts the repository's real settings file", () => {
    expect(checkSettings(path.join(REPO_ROOT, ".claude", "settings.json"))).toEqual({ ok: true });
  });

  it("refuses a file without the deny entries (the guard fires on the bad input)", () => {
    const result = checkSettings(write(JSON.stringify({ permissions: { deny: ["Bash(rm -rf *)"] } })));
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).toContain(String(REQUIRED_DENIES.length));
  });

  it("refuses each missing required entry, one at a time", () => {
    for (const entry of REQUIRED_DENIES) {
      const deny = REQUIRED_DENIES.filter((e) => e !== entry);
      expect(checkSettings(write(JSON.stringify({ permissions: { deny } }))).ok, entry).toBe(false);
    }
  });

  it("refuses a missing file, invalid JSON, and a file with no deny list", () => {
    expect(checkSettings("/no/such/settings.json").ok).toBe(false);
    expect(checkSettings(write("{ not json")).ok).toBe(false);
    expect(checkSettings(write("{}")).ok).toBe(false);
    expect(checkSettings(write(JSON.stringify({ permissions: { deny: "x" } }))).ok).toBe(false);
    expect(checkSettings(write("null")).ok).toBe(false);
  });
});

describe("checkRunnerSettings", () => {
  const real = JSON.parse(readFileSync(path.join(REPO_ROOT, ".claude", "runner-settings.json"), "utf8")) as { permissions: unknown; hooks: { PreToolUse: { matcher: string; hooks: { type: string; command: string }[] }[] } };
  const write = (value: unknown) => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "jf-runner-settings-")), "runner-settings.json");
    writeFileSync(file, JSON.stringify(value));
    return file;
  };
  const withHook = (change: (entry: { matcher: string; hooks: { type: string; command: string }[] }) => void) => {
    const copy = structuredClone(real);
    change(copy.hooks.PreToolUse[0]);
    return write(copy);
  };

  it("accepts the repository's real runner settings file, which names the hook script", () => {
    expect(checkRunnerSettings(path.join(REPO_ROOT, ".claude", "runner-settings.json"))).toEqual({ ok: true });
    expect(JSON.stringify(real)).toContain(RUNNER_HOOK_SCRIPT);
  });

  it("refuses a file without the Bash hook, with another matcher, with another script, or without the block-on-crash tail", () => {
    expect(checkRunnerSettings(write({ ...real, hooks: {} })).ok).toBe(false);
    expect(checkRunnerSettings(withHook((e) => { e.matcher = "Read"; })).ok).toBe(false);
    expect(checkRunnerSettings(withHook((e) => { e.hooks[0].command = "python3 other.py"; })).ok).toBe(false);
    expect(checkRunnerSettings(withHook((e) => { e.hooks[0].command = `python3 ${RUNNER_HOOK_SCRIPT}`; })).ok).toBe(false);
    expect(checkRunnerSettings(withHook((e) => { e.hooks[0].type = "prompt"; })).ok).toBe(false);
  });

  it("refuses a hook entry without a timeout, with one the guard could outlast, or an absurd one (a hook the CLI times out is no decision)", () => {
    const setTimeout_ = (value: unknown) => withHook((e) => { (e.hooks[0] as Record<string, unknown>).timeout = value; });
    for (const bad of [undefined, 0, 20, 5, -1, 121, 1e9, "30", null, Number.NaN]) expect(checkRunnerSettings(setTimeout_(bad)).ok, String(bad)).toBe(false);
    for (const good of [21, 30, 120]) expect(checkRunnerSettings(setTimeout_(good)), String(good)).toEqual({ ok: true });
  });

  it("every hook entry of the real file has its own timeout above the guard's", () => {
    const timeouts = real.hooks.PreToolUse.flatMap((entry) => entry.hooks.map((hook) => (hook as { timeout?: number }).timeout));
    expect(timeouts).toHaveLength(9); // Bash, create_draft, search_threads, WebFetch, WebSearch, the file tools Read, Write and Edit, and the browser
    for (const timeout of timeouts) expect(timeout).toBeGreaterThan(RUNNER_GUARD_TIMEOUT_SECONDS);
  });

  it("checkRunnerFindHooks refuses a file without the Read, Write or Edit entry in every mode, and without WebFetch or WebSearch in the web modes", () => {
    const without = (...dropped: string[]) => write({ ...real, hooks: { PreToolUse: real.hooks.PreToolUse.filter((entry) => !dropped.includes(entry.matcher)) } });
    const real_ = path.join(REPO_ROOT, ".claude", "runner-settings.json");
    for (const mode of [...HEADLESS_FIND_MODES, undefined] as const) {
      expect(checkRunnerFindHooks(real_, mode), String(mode)).toEqual({ ok: true });
      for (const tool of ["Read", "Write", "Edit"]) {
        const refused = checkRunnerFindHooks(without(tool), mode);
        expect(refused.ok, `${mode} without ${tool}`).toBe(false);
        expect(JSON.stringify(refused)).toContain(tool);
      }
    }
    for (const mode of ["free", "link"] as const) {
      for (const tool of ["WebFetch", "WebSearch"]) {
        const refused = checkRunnerFindHooks(without(tool), mode);
        expect(refused.ok, `${mode} without ${tool}`).toBe(false);
        expect(JSON.stringify(refused)).toContain(tool);
      }
    }
    for (const mode of ["alerts", "boards", "score"] as const) expect(checkRunnerFindHooks(without("WebFetch", "WebSearch"), mode), mode).toEqual({ ok: true });
    // an entry that is present but not wired to the hook script, or without the block-on-crash tail, does not count
    const unwired = (matcher: string) => write({ ...real, hooks: { PreToolUse: real.hooks.PreToolUse.map((entry) => (entry.matcher === matcher ? { ...entry, hooks: [{ type: "command", command: "python3 other.py || exit 2", timeout: 30 }] } : entry)) } });
    const noTail = (matcher: string) => write({ ...real, hooks: { PreToolUse: real.hooks.PreToolUse.map((entry) => (entry.matcher === matcher ? { ...entry, hooks: [{ type: "command", command: `python3 ${RUNNER_HOOK_SCRIPT}`, timeout: 30 }] } : entry)) } });
    for (const tool of ["Read", "Write", "Edit"]) {
      expect(checkRunnerFindHooks(unwired(tool), "boards").ok, `${tool} unwired`).toBe(false);
      expect(checkRunnerFindHooks(noTail(tool), "boards").ok, `${tool} without the tail`).toBe(false);
    }
    // the older kinds' check is unchanged: a file without the file-tool entries still passes it
    expect(checkRunnerSettings(without("Read", "Write", "Edit", "WebFetch", "WebSearch"))).toEqual({ ok: true });
  });

  it("refuses a file that lacks the required denies, is missing, or is not JSON", () => {
    expect(checkRunnerSettings(write({ ...real, permissions: { deny: [] } })).ok).toBe(false);
    expect(checkRunnerSettings("/no/such/file.json").ok).toBe(false);
  });

  it("the project settings file, which interactive sessions read, does not carry the Bash hook", () => {
    expect(readFileSync(path.join(REPO_ROOT, ".claude", "settings.json"), "utf8")).not.toContain("runner_bash_guard");
  });
});

describe("checkLocalSettings", () => {
  const repoWith = (local: string | null) => {
    const repo = mkdtempSync(path.join(tmpdir(), "jf-localsettings-"));
    mkdirSync(path.join(repo, ".claude"));
    if (local !== null) writeFileSync(path.join(repo, ".claude", "settings.local.json"), local);
    return repo;
  };

  it("accepts no local file, an empty one, and one with only deny rules", () => {
    expect(checkLocalSettings(repoWith(null))).toEqual({ ok: true });
    expect(checkLocalSettings(repoWith("{}"))).toEqual({ ok: true });
    expect(checkLocalSettings(repoWith(JSON.stringify({ permissions: { allow: [], deny: ["Bash(rm *)"] }, env: {} })))).toEqual({ ok: true });
  });

  it("refuses a local file with allow rules or an env block (the guard fires on the bad input)", () => {
    expect(checkLocalSettings(repoWith(JSON.stringify({ permissions: { allow: ["Bash(*)"] } }))).ok).toBe(false);
    expect(checkLocalSettings(repoWith(JSON.stringify({ env: { ANTHROPIC_BASE_URL: "http://x" } }))).ok).toBe(false);
  });

  it("refuses a local file that cannot be read as JSON", () => {
    expect(checkLocalSettings(repoWith("{ not json")).ok).toBe(false);
  });
});

describe("denies that hold for every kind and mode", () => {
  const FIND_RUN = "2026-10-26-find-0a1b2c3d";
  const FIND_TARGET = "2026-10-25-find-deadbeef";
  const DOCTOR_RUN = "2026-10-26-doctor-0a1b2c3d";
  /** Every way a run starts: both job kinds, the Doctor and each headless find mode. */
  const everyRun = (): Array<{ name: string; denied: string[]; allowed: string[] }> => [
    ...(["tailor", "check-email"] as const).map((kind) => ({ name: kind, denied: runDenies(JOB, REPO, CONFIG_DIR, kind), allowed: [...KINDS[kind].allowedTools(JOB, REPO, ["screen"])] })),
    { name: "doctor", denied: runDenies(DOCTOR_RUN, REPO, CONFIG_DIR, "doctor"), allowed: [...KINDS.doctor.allowedTools(DOCTOR_RUN, REPO, [])] },
    ...HEADLESS_FIND_MODES.map((mode) => {
      const options: RunOptions = mode === "score" ? { mode, target: FIND_TARGET } : { mode };
      return { name: `find-jobs ${mode}`, denied: runDenies(FIND_RUN, REPO, CONFIG_DIR, "find-jobs", options), allowed: [...KINDS["find-jobs"].allowedTools(FIND_RUN, REPO, [], options)] };
    }),
  ];

  it("whole connector families are denied by server prefix: Sheets, Docs and Zillow join the ones already named", () => {
    for (const server of ["mcp__claude_ai_Google_Sheets", "mcp__claude_ai_Google_Docs", "mcp__claude_ai_Zillow"]) {
      expect(DENIED_MCP_SERVERS, server).toContain(server);
      expect(ALWAYS_DENIED, server).toContain(server);
      for (const run of everyRun()) expect(run.denied, `${run.name}: ${server}`).toContain(server);
    }
    for (const server of ["mcp__claude_ai_Google_Drive", "mcp__claude_ai_Google_Calendar", "mcp__claude_ai_Claude_Docs", "mcp__claude_ai_Expedia", "mcp__claude_ai_Linear", "mcp__claude_ai_Sentry", "mcp__claude_ai_Wealthfront"]) {
      expect(DENIED_MCP_SERVERS, server).toContain(server);
    }
  });

  it("no allowed tool of any run is a tool of a denied connector family (Gmail, which some runs hold in part, is not one)", () => {
    for (const run of everyRun()) {
      for (const tool of run.allowed.filter((rule) => rule.startsWith("mcp__"))) {
        expect(DENIED_MCP_SERVERS.some((server) => tool === server || tool.startsWith(`${server}__`)), `${run.name}: ${tool}`).toBe(false);
      }
    }
  });

  it("the runner's own settings file and its hook scripts (the Bash hook and the find-jobs guard it loads) are unreadable, under every case variant, and no allow rule names them", () => {
    for (const name of ["runner-settings.json", "runner_bash_guard.py", "runner_find_guard.py", "runner_form_plan_guard.py", "runner_apply_guard.py"]) {
      for (const variant of caseVariants(name)) expect(ALWAYS_DENIED, variant).toContain(`Read(**/${variant})`);
      for (const run of everyRun()) {
        expect(run.denied, `${run.name}: ${name}`).toContain(`Read(**/${name})`);
        expect(run.allowed.filter((rule) => rule.includes(name)), `${run.name}: ${name}`).toEqual([]);
        expect(run.allowed.filter((rule) => rule.startsWith("Read(")).every((rule) => !rule.toLowerCase().includes(name.toLowerCase())), run.name).toBe(true);
      }
    }
  });

  it("the command file of each kind stays readable by an exact allow, so the deny of the hook script costs it nothing", () => {
    expect(KINDS.tailor.allowedTools(JOB, REPO, [])).toContain("Read(//work/job-finder/.claude/commands/jf-tailor-headless.md)");
    expect(KINDS["check-email"].allowedTools(JOB, REPO, [])).toContain("Read(//work/job-finder/.claude/commands/jf-check-email-job.md)");
    expect(KINDS["find-jobs"].allowedTools(FIND_RUN, REPO, [], { mode: "boards" })).toContain("Read(//work/job-finder/.claude/commands/jf-find-jobs-headless.md)");
    expect(KINDS.doctor.allowedTools(DOCTOR_RUN, REPO, [])).toContain("Read(//work/job-finder/.claude/commands/jf-doctor.md)");
  });
});
