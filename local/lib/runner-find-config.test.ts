/**
 * The find-jobs run's rules, asserted exactly, per mode. This is the first headless kind with web access (free and link modes), so the
 * lists are pinned: what each mode may read, write, run and call, what stays denied, and that no deny rule can swallow an allowed tool.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { JOB_REF } from "./actions";
import {
  ALWAYS_DENIED, DRAFT_TOOL, FIND_LINK_STATUSES, FIND_MAIL_SLOTS, FIND_MODES, FIND_POSTING_SLOTS, FIND_RUN_ID, GMAIL_ALLOWED_TOOLS, GMAIL_OTHER_TOOLS, HEADLESS_FIND_MODES,
  KINDS, RUN_KINDS, SEARCH_TOOL, SENSITIVE_FILE_NAMES, buildArgv, buildPrompt, budgetFor, caseVariants, FIND_SCRATCH_FILES, maxTurnsFor, runDenies, type FindMode, type RunOptions,
} from "./runner-config";
import { bashRuleMatches, cliPathRuleNames, pathRuleNames, valuesAfter } from "./runner-rules-support";

const RUN = "2026-10-26-find-0a1b2c3d";
const TARGET = "2026-10-25-find-deadbeef";
const OTHER_RUN = "2026-10-24-find-cafe0123";
const REPO = "/work/job-finder";
const CONFIG_DIR = "/home/me/.config/jf-local";
const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
const abs = (relative: string) => `//work/job-finder/${relative}`;
const folder = (run = RUN) => `tracker/candidates/${run}`;
const slots = (count: number) => Array.from({ length: count }, (_, i) => i + 1);

const optionsFor = (mode: FindMode): RunOptions => (mode === "score" ? { mode, target: TARGET } : { mode });
const argvFor = (mode: FindMode, run = RUN) =>
  buildArgv({ kind: "find-jobs", job: run, repo: REPO, configDir: CONFIG_DIR, settingsFile: `${REPO}/.claude/runner-settings.json`, budgetUsd: 4, maxTurns: 60, options: optionsFor(mode) });
const allowedFor = (mode: FindMode, run = RUN) => valuesAfter(argvFor(mode, run), "--allowedTools");
const deniedFor = (mode: FindMode, run = RUN) => valuesAfter(argvFor(mode, run), "--disallowedTools");
const toolsFor = (mode: FindMode) => valuesAfter(argvFor(mode), "--tools")[0].split(",");
const WEB_MODES: FindMode[] = ["free", "link", "links"];
const hardModes = HEADLESS_FIND_MODES as readonly FindMode[];

const commandText = readFileSync(path.join(REPO_ROOT, ".claude", "commands", "jf-find-jobs-headless.md"), "utf8");
const pythonSchema = readFileSync(path.join(REPO_ROOT, "jobfinder", "candidates_schema.py"), "utf8");

describe("the vocabulary repeats the Python side (a drift test per number)", () => {
  it("kinds and modes", () => {
    expect(RUN_KINDS).toEqual(["tailor", "check-email", "find-jobs", "doctor", "answer", "form-plan", "apply"]);
    expect([...FIND_MODES]).toEqual(["alerts", "boards", "free", "score", "link", "links", "page"]);     expect(hardModes).toEqual(["alerts", "boards", "free", "score", "link", "links"]);
    const python = /^MODES = \(([^)]*)\)/m.exec(pythonSchema)?.[1].split(",").map((s) => s.trim().replaceAll('"', "")).filter(Boolean);
    expect(python).toEqual([...FIND_MODES]);
  });

  it("the posting and mail slots equal MAX_POSTING_FILES and MAX_MAIL_FILES", () => {
    expect(FIND_POSTING_SLOTS).toBe(25);
    expect(FIND_MAIL_SLOTS).toBe(10);
    expect(/^MAX_POSTING_FILES, MAX_MAIL_FILES = (\d+), (\d+)$/m.exec(pythonSchema)?.slice(1).map(Number)).toEqual([FIND_POSTING_SLOTS, FIND_MAIL_SLOTS]);
  });

  it("a run id is the Python RUN_ID shape and is also a valid job reference, so the runner and the hook take it as the run's job", () => {
    const python = /^RUN_ID = re\.compile\(r"(.+?)"\)/m.exec(pythonSchema)?.[1];
    expect(python).toBeDefined();
    expect(FIND_RUN_ID.source).toBe(python);
    for (const run of [RUN, TARGET, OTHER_RUN]) {
      expect(FIND_RUN_ID.test(run), run).toBe(true);
      expect(JOB_REF.test(run), run).toBe(true);
    }
    for (const bad of ["2026-10-26-find-0A1B2C3D", "2026-10-26-find-0a1b2c3", "2026-10-26-find-0a1b2c3d0", "2026-10-26-find-0a1b2c3d\n", "../2026-10-26-find-0a1b2c3d", "2026-10-26-acme-vp"]) {
      expect(FIND_RUN_ID.test(bad), bad).toBe(false);
    }
  });

  it("the job statuses a link run serves equal LINK_JOB_STATUSES", () => {
    const python = /^LINK_JOB_STATUSES = \(([^)]*)\)/m.exec(pythonSchema)?.[1].split(",").map((s) => s.trim().replaceAll('"', "")).filter(Boolean);
    expect([...FIND_LINK_STATUSES]).toEqual(python);
  });
});

describe("the kind", () => {
  it("needs no tracked job, runs on /jf-find-jobs-headless, with the caps of the brief", () => {
    const spec = KINDS["find-jobs"];
    expect(spec).toMatchObject({ command: "jf-find-jobs-headless", needsJob: false, statuses: null, budgetUsd: 4, maxTurns: 60, label: "Find jobs" });
    expect(spec.handCommand("anything")).toBe("/jf-find-jobs");
    expect(KINDS.tailor.needsJob).toBe(true);
    expect(KINDS["check-email"].needsJob).toBe(true);
    expect(budgetFor("find-jobs", {})).toBe(4);
    expect(maxTurnsFor("find-jobs", {})).toBe(60);
    expect(budgetFor("find-jobs", { JF_RUN_BUDGET_USD: "2" })).toBe(2);
  });

  it("the prompt is exactly the slash command and the run id: nothing of the request text", () => {
    expect(buildPrompt("find-jobs", RUN)).toBe(`/jf-find-jobs-headless ${RUN}`);
    const argv = argvFor("free");
    expect(argv[0]).toBe("-p");
    expect(argv[1]).toBe(`/jf-find-jobs-headless ${RUN}`);
  });

  it.each(hardModes)("%s: is pinned apart from the lists below: runner settings, dontAsk, caps and one tool flag", (mode) => {
    const argv = argvFor(mode);
    expect(argv.slice(0, 2)).toEqual(["-p", `/jf-find-jobs-headless ${RUN}`]);
    expect(argv.slice(2, 17)).toEqual([
      "--settings", `${REPO}/.claude/runner-settings.json`, "--setting-sources", "project", "--permission-mode", "dontAsk", "--permission-prompts", "none",
      "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--max-budget-usd", "4", "--max-turns",
    ]);
    expect(argv[17]).toBe("60");
  });
});

describe("web access: only free and link, and only through the per-kind exception", () => {
  it.each(hardModes)("%s: WebFetch and WebSearch are allowed, offered and un-denied exactly in free and link", (mode) => {
    const web = WEB_MODES.includes(mode);
    const allowed = allowedFor(mode);
    const denied = deniedFor(mode);
    for (const tool of ["WebFetch", "WebSearch"]) {
      expect(allowed.includes(tool), `${mode} allows ${tool}`).toBe(web);
      expect(toolsFor(mode).includes(tool), `${mode} offers ${tool}`).toBe(web);
      expect(denied.includes(tool), `${mode} denies ${tool}`).toBe(!web);
    }
  });

  it("every other kind keeps WebFetch and WebSearch denied, offered nowhere and allowed nowhere", () => {
    for (const kind of ["tailor", "check-email"] as const) {
      expect(runDenies("2026-10-21-acme-vp", REPO, CONFIG_DIR, kind), kind).toEqual(expect.arrayContaining(["WebFetch", "WebSearch"]));
      expect(KINDS[kind].builtinTools({})).not.toContain("WebFetch");
      expect(KINDS[kind].builtinTools({})).not.toContain("WebSearch");
      expect(KINDS[kind].allowedTools("2026-10-21-acme-vp", REPO, ["screen"], {})).not.toContain("WebFetch");
      expect(KINDS[kind].undenied({}).has("WebFetch")).toBe(false);
    }
    expect(ALWAYS_DENIED).toEqual(expect.arrayContaining(["WebFetch", "WebSearch"]));
  });

  it("the exception comes from the kind's undenied set, which is empty for the modes without the web", () => {
    for (const mode of hardModes) {
      const undenied = KINDS["find-jobs"].undenied(optionsFor(mode));
      expect([...undenied].filter((rule) => rule.startsWith("Web")).sort(), mode).toEqual(WEB_MODES.includes(mode) ? ["WebFetch", "WebSearch"] : []);
    }
  });

  it("score mode is egress-free: no web tool, no Gmail tool, no way to reach the network", () => {
    const allowed = allowedFor("score");
    expect(allowed.filter((rule) => /^Web|^mcp__/.test(rule))).toEqual([]);
    expect(toolsFor("score")).toEqual(["Read", "Write", "Bash"]);
    expect(deniedFor("score")).toEqual(expect.arrayContaining(["WebFetch", "WebSearch", ...GMAIL_ALLOWED_TOOLS, "Bash(curl *)", "Bash(gh *)"]));
  });

  it("no web fetch is allowed to bypass the sandbox with a shell: curl and gh stay denied in the web modes", () => {
    for (const mode of WEB_MODES) expect(deniedFor(mode), mode).toEqual(expect.arrayContaining(["Bash(curl *)", "Bash(gh *)", "Bash(python *)", "Bash(uv run python*)"]));
  });
});

describe("Gmail: the three read tools in alerts mode only, never a draft", () => {
  const READ_TOOLS = [SEARCH_TOOL, "mcp__claude_ai_Gmail__get_thread", "mcp__claude_ai_Gmail__get_message"];

  it("alerts allows search_threads, get_thread and get_message, and denies create_draft", () => {
    const allowed = allowedFor("alerts");
    for (const tool of READ_TOOLS) {
      expect(allowed, tool).toContain(tool);
      expect(deniedFor("alerts"), tool).not.toContain(tool);
    }
    expect(allowed).not.toContain(DRAFT_TOOL);
    expect(deniedFor("alerts")).toContain(DRAFT_TOOL);
  });

  it.each(["boards", "free", "score", "link"] as const)("%s: none of the four tools is allowed and all four are denied", (mode) => {
    expect(allowedFor(mode).filter((rule) => rule.startsWith("mcp__claude_ai_Gmail"))).toEqual([]);
    for (const tool of GMAIL_ALLOWED_TOOLS) expect(deniedFor(mode), tool).toContain(tool);
  });

  it.each(hardModes)("%s: every other Gmail tool and the send family are denied", (mode) => {
    const denied = deniedFor(mode);
    for (const tool of GMAIL_OTHER_TOOLS) expect(denied, tool).toContain(tool);
    for (const tool of ["send_message", "reply", "forward", "trash_message", "trash_thread"]) expect(denied).toContain(`mcp__claude_ai_Gmail__${tool}`);
  });

  it("the other kinds keep what they had: tailor all four denied, check-email none", () => {
    expect(runDenies("2026-10-21-acme-vp", REPO, CONFIG_DIR, "tailor")).toEqual(expect.arrayContaining([...GMAIL_ALLOWED_TOOLS]));
    const email = runDenies("2026-10-21-acme-vp", REPO, CONFIG_DIR, "check-email");
    for (const tool of GMAIL_ALLOWED_TOOLS) expect(email, tool).not.toContain(tool);
  });
});

describe("what a find run may read", () => {
  const readsOf = (mode: FindMode, run = RUN) => allowedFor(mode, run).filter((rule) => rule.startsWith("Read("));
  const admitted = (mode: FindMode, relative: string) => readsOf(mode).some((rule) => pathRuleNames("Read", rule, REPO, path.join(REPO, relative)));
  const readable = (mode: FindMode, relative: string) => admitted(mode, relative) && !deniedFor(mode).some((rule) => pathRuleNames("Read", rule, REPO, path.join(REPO, relative)));

  it.each(hardModes)("%s: is an exact-file list with no wildcard and no bare Read", (mode) => {
    expect(allowedFor(mode)).not.toContain("Read");
    for (const rule of readsOf(mode)) expect(rule, rule).not.toMatch(/[*?[\]{}]/);
  });

  it.each(hardModes)("%s: reads its command, its own request and the public criteria where it judges, and nothing else of the profile", (mode) => {
    const reads = readsOf(mode);
    expect(reads).toContain(`Read(${abs(".claude/commands/jf-find-jobs-headless.md")})`);
    expect(reads).toContain(`Read(${abs(`${folder()}/request.json`)})`);
    const judges = ["alerts", "free", "score"].includes(mode);
    expect(reads.includes(`Read(${abs("profile/search-criteria.public.md")})`), mode).toBe(judges);
    for (const rule of reads) expect(rule, rule).not.toMatch(/fact-sheet|search-criteria\.md|comp\.py|score\.md|answer-bank|application-answers|private-comp|ignored|links\.yaml/i);
  });

  it.each(hardModes)("%s: the fact sheet, the private criteria, comp.py, score.md, the bank, the rendered answers, the comp file and the ignore list are unreadable under every spelling", (mode) => {
    const never = [
      "profile/fact-sheet.md", "profile/search-criteria.md", "jobfinder/comp.py", ".agents/skills/jf-score/SKILL.md", "profile/answer-bank.yaml", "profile/application-answers.md",
      "profile/private-comp.md", "tracker/ignored.yaml", "tracker/links.yaml", "tracker/INDEX.md", "tracker/state.json", "AGENTS.md", ".env",
    ];
    for (const file of never) {
      const name = path.posix.basename(file);
      for (const variant of caseVariants(name)) {
        const spelled = path.posix.join(path.posix.dirname(file), variant);
        expect(admitted(mode, spelled), `${mode}: the allow list names ${file} as ${variant}`).toBe(false);
        expect(readable(mode, spelled), `${mode}: ${file} as ${variant}`).toBe(false);
      }
      expect(admitted(mode, file), `${mode}: the allow list names ${file}`).toBe(false);
      expect(readable(mode, file), `${mode}: ${file}`).toBe(false);
    }
  });

  it("the sensitive-name generator is not extended with the find-only names: Bash(*score*) would deny jf candidates score", () => {
    expect(SENSITIVE_FILE_NAMES).toEqual(["private-comp.md", "answer-bank.yaml", "application-answers.md", "private-answers.yaml"]);
    for (const rule of deniedFor("score")) expect(bashRuleMatches(rule, `uv run jf candidates score --run ${RUN} --json ${folder()}/posting-1.json`), rule).toBe(false);
  });

  it("score mode reads the TARGET run's candidates.json and no other run's, and the score run's own folder holds none", () => {
    expect(readable("score", `${folder(TARGET)}/candidates.json`)).toBe(true);
    expect(readable("score", `${folder(OTHER_RUN)}/candidates.json`)).toBe(false);
    expect(readable("score", `${folder()}/candidates.json`)).toBe(false);
    expect(readable("score", `${folder(TARGET)}/request.json`)).toBe(false);
    expect(readable("score", `${folder(TARGET)}/posting-1.json`)).toBe(false);
  });

  it.each(["alerts", "boards", "free", "link"] as const)("%s: reads no candidates.json of any run and no ignore list (a web or mail run learns nothing about what is tracked or decided)", (mode) => {
    for (const run of [RUN, TARGET, OTHER_RUN]) {
      expect(admitted(mode, `${folder(run)}/candidates.json`), `${mode} allows ${run}`).toBe(false);
      expect(readable(mode, `${folder(run)}/candidates.json`), `${mode} ${run}`).toBe(false);
    }
    expect(admitted(mode, "tracker/ignored.yaml")).toBe(false);
    expect(readable(mode, "tracker/ignored.yaml")).toBe(false);
    expect(deniedFor(mode)).toEqual(expect.arrayContaining(["Read(**/candidates.json)"]));
  });

  it.each(hardModes)("%s: the jf-score skill folder, which holds the pay floors, has an explicit Read deny under every case spelling (not only the allow list)", (mode) => {
    const denied = deniedFor(mode);
    for (const variant of caseVariants("jf-score")) expect(denied, `${mode} ${variant}`).toContain(`Read(**/${variant}/**)`);
    expect(denied.some((rule) => /score\.md/i.test(rule))).toBe(false);
  });

  it("no mode reads another run's request.json or scratch files", () => {
    for (const mode of hardModes) {
      for (const name of ["request.json", "posting-1.json", "mail-1.txt", "link.txt"]) expect(readable(mode, `${folder(OTHER_RUN)}/${name}`), `${mode} ${name}`).toBe(false);
    }
  });

  it("reads its own scratch files back (a Write over an existing file needs a prior Read), only the ones its mode writes", () => {
    expect(readable("free", `${folder()}/posting-1.json`)).toBe(true);
    expect(readable("free", `${folder()}/posting-25.json`)).toBe(true);
    expect(readable("free", `${folder()}/posting-26.json`)).toBe(false);
    expect(readable("free", `${folder()}/mail-1.txt`)).toBe(false);
    expect(readable("alerts", `${folder()}/mail-1.txt`)).toBe(true);
    expect(readable("alerts", `${folder()}/mail-10.txt`)).toBe(true);
    expect(readable("alerts", `${folder()}/mail-11.txt`)).toBe(false);
    expect(readable("link", `${folder()}/link.txt`)).toBe(true);
    expect(readable("boards", `${folder()}/posting-1.json`)).toBe(false);
  });
});

describe("what a find run may write", () => {
  const writesOf = (mode: FindMode) => allowedFor(mode).filter((rule) => /^(Write|Edit)\(/.test(rule));

  // The CLI judges a Write or Edit call on a file by `Edit(path)` rules only (code.claude.com/docs/en/permissions); a path-scoped `Write(...)` rule
  // never matches. So the model's scratch files are allowed as `Edit(//...)` rules, by exact name, per mode.
  it("the model's own output files are allowed as Edit(//...) rules by exact name, per mode, and no rule is a path-scoped Write", () => {
    const postings = slots(FIND_POSTING_SLOTS).map((n) => `Edit(${abs(`${folder()}/posting-${n}.json`)})`);
    const mails = slots(FIND_MAIL_SLOTS).map((n) => `Edit(${abs(`${folder()}/mail-${n}.txt`)})`);
    expect(writesOf("alerts")).toEqual([...postings, ...mails]);
    expect(writesOf("free")).toEqual(postings);
    expect(writesOf("score")).toEqual(postings);
    expect(writesOf("link")).toEqual([`Edit(${abs(`${folder()}/link.txt`)})`]);
    expect(writesOf("boards")).toEqual([]);
    for (const mode of hardModes) {
      expect(allowedFor(mode), mode).not.toContain("Write");
      expect(allowedFor(mode), mode).not.toContain("Edit");
      expect(allowedFor(mode).some((rule) => rule.startsWith("Write(")), `${mode}: an inert Write(path) allow`).toBe(false);
    }
  });

  it("no find mode denies the bare Edit or Write tool: a bare deny would swallow every Edit(//...) allow above it", () => {
    for (const mode of hardModes) {
      const denied = deniedFor(mode);
      expect(denied, mode).not.toContain("Edit");
      expect(denied, mode).not.toContain("Write");
      expect(denied.filter((rule) => !rule.includes("(") && /^(Edit|Write)/.test(rule)), mode).toEqual([]);
      // the tools the run is offered carry no Edit, so the scratch Edit rules never admit an Edit call by themselves
      expect(toolsFor(mode), mode).not.toContain("Edit");
    }
  });

  // The link-run diagnosis (docs/superpowers/plans/2026-11-26-run-activity-panel.md, Task 1): the owner's denial entry was a Write of an absolute
  // `<repo>/tracker/candidates/<run>/link.txt`; the cause is the rule spelling (confirmed from the permissions page, 2026-11-27).
  it("link run: a Write call on the link file is allowed by an Edit rule although the file does not exist yet (H2)", () => {
    const linkFile = path.join(REPO, folder(), "link.txt");
    expect(existsSync(linkFile)).toBe(false); // REPO is a made-up path: the file is absent, as it is when the model writes it
    expect(allowedFor("link").some((rule) => cliPathRuleNames("Write", rule, REPO, linkFile))).toBe(true);
    // the posting files of free mode are new files in the same form, and the rule form is the same for both
    expect(allowedFor("free").some((rule) => cliPathRuleNames("Write", rule, REPO, path.join(REPO, folder(), "posting-1.json")))).toBe(true);
    // the rule is the exact file in the `//` absolute spelling, with no wildcard in it
    expect(allowedFor("link").filter((rule) => /^(Write|Edit)\(/.test(rule))).toEqual([`Edit(${abs(`${folder()}/link.txt`)})`]);
  });

  it("link run: no deny rule names the link file for a Write or Edit call (H3)", () => {
    const linkFile = path.join(REPO, folder(), "link.txt");
    const denied = deniedFor("link");
    expect(denied.filter((rule) => cliPathRuleNames("Write", rule, REPO, linkFile))).toEqual([]);
    expect(denied.filter((rule) => cliPathRuleNames("Edit", rule, REPO, linkFile))).toEqual([]);
    expect(denied).not.toContain("Write"); // a bare Write would swallow the allow rule
    expect(denied).not.toContain("Edit"); // and so would a bare Edit, which the CLI applies to every tool that edits a file
    expect(runDenies(RUN, REPO, CONFIG_DIR, "find-jobs", { mode: "link" }).filter((rule) => cliPathRuleNames("Write", rule, REPO, linkFile))).toEqual([]);
  });

  it("request.json, candidates.json and ignored.yaml are never writable: not allowed, and denied as well", () => {
    for (const mode of hardModes) {
      for (const rule of writesOf(mode)) expect(rule, `${mode} ${rule}`).not.toMatch(/request\.json|candidates\.json|ignored/);
      for (const relative of [`${folder()}/request.json`, `${folder()}/candidates.json`, `${folder(TARGET)}/candidates.json`, "tracker/ignored.yaml", "tracker/state.json", "tracker/links.yaml"]) {
        for (const tool of ["Write", "Edit"] as const) {
          const absolute = path.join(REPO, relative);
          expect(allowedFor(mode).some((rule) => cliPathRuleNames(tool, rule, REPO, absolute)), `${mode} allows ${tool} ${relative}`).toBe(false);
          expect(deniedFor(mode).some((rule) => cliPathRuleNames(tool, rule, REPO, absolute)), `${mode} denies ${tool} ${relative}`).toBe(true);
        }
      }
    }
  });

  it("another run's folder, the jobs, the contacts and the index are denied for Write and Edit", () => {
    for (const relative of ["tracker/jobs/2026-10-21-acme-vp/job.md", "tracker/contacts/jane.md", "tracker/INDEX.md", `${folder(OTHER_RUN)}/request.json`]) {
      for (const tool of ["Write", "Edit"] as const) {
        expect(deniedFor("free").some((rule) => cliPathRuleNames(tool, rule, REPO, path.join(REPO, relative))), `${tool} ${relative}`).toBe(true);
      }
    }
  });

  it("FIND_SCRATCH_FILES names every file a run's folder may hold from the model, request.json apart", () => {
    const names = FIND_SCRATCH_FILES(RUN);
    expect(names).toContain(`${folder()}/posting-1.json`);
    expect(names).toContain(`${folder()}/posting-25.json`);
    expect(names).toContain(`${folder()}/mail-10.txt`);
    expect(names).toContain(`${folder()}/link.txt`);
    expect(names).toContain(`${folder()}/links.json`);
    expect(names.some((name) => /request|candidates\.json|ignored/.test(name))).toBe(false);
    expect(names).toHaveLength(FIND_POSTING_SLOTS + FIND_MAIL_SLOTS + 2);
  });
});

describe("what a find run may run", () => {
  const shellOf = (mode: FindMode, run = RUN) => allowedFor(mode, run).filter((rule) => rule.startsWith("Bash("));
  const add = (n: number) => `Bash(uv run jf candidates add --run ${RUN} --json ${folder()}/posting-${n}.json)`;
  const score = (n: number) => `Bash(uv run jf candidates score --run ${RUN} --json ${folder()}/posting-${n}.json)`;
  const ids = (n: number) => `Bash(uv run jf linkedin-ids ${folder()}/mail-${n}.txt)`;

  it("boards runs the one capped fetch into its own run", () => {
    expect(shellOf("boards")).toEqual([`Bash(uv run jf fetch-ats --candidates ${RUN})`]);
  });

  it("alerts reads the alert query, extracts ids from its mail files and adds from its posting files", () => {
    expect(shellOf("alerts")).toEqual(["Bash(uv run jf gmail-query alerts)", ...slots(FIND_POSTING_SLOTS).map(add), ...slots(FIND_MAIL_SLOTS).map(ids)]);
  });

  it("free adds from its posting files", () => {
    expect(shellOf("free")).toEqual(slots(FIND_POSTING_SLOTS).map(add));
  });

  it("score scores its own run from its posting files, and takes the target only as a read", () => {
    expect(shellOf("score")).toEqual(slots(FIND_POSTING_SLOTS).map(score));
    expect(shellOf("score").join("\n")).not.toContain(TARGET);
  });

  it("link stores the run's own link file as the suggestion, and the rule has no --job (the run's request names the job)", () => {
    expect(shellOf("link")).toEqual([`Bash(uv run jf candidates suggest-link --run ${RUN})`]);
    expect(shellOf("link").join("\n")).not.toContain("--job");
  });

  it.each(hardModes)("%s: exact commands only: no wildcard, no metacharacter, no jf list/accept/ignore/new-run/finish/validate/index/state/upsert/update", (mode) => {
    for (const rule of shellOf(mode)) {
      const body = rule.slice("Bash(".length, -1);
      expect(body, rule).toMatch(/^[A-Za-z0-9 ._/=-]+$/); // no * ? ; & | < > $ ( ) { } ` quote backslash ~ # [ ]
      expect(body, rule).toMatch(/^uv run jf (fetch-ats --candidates|candidates (add|score|suggest-links?) --run|linkedin-ids tracker\/|gmail-query alerts$)/);
      expect(body, rule).not.toMatch(/candidates (list|accept|ignore|new-run|finish)|jf (validate|index|state|upsert|update|ignore|bank|link |set-status|export|local)/);
    }
    expect(allowedFor(mode)).not.toContain("Bash(uv run jf *)");
  });

  it("each mode runs only its own commands (a mode's commands only)", () => {
    expect(shellOf("alerts").some((rule) => rule.includes("fetch-ats"))).toBe(false);
    expect(shellOf("boards").some((rule) => rule.includes("linkedin-ids"))).toBe(false);
    expect(shellOf("free").some((rule) => rule.includes("score") || rule.includes("linkedin-ids") || rule.includes("fetch-ats"))).toBe(false);
    expect(shellOf("score").some((rule) => rule.includes("candidates add"))).toBe(false);
    expect(shellOf("link").some((rule) => rule.includes("candidates add") || rule.includes("score --run"))).toBe(false);
  });

  it("explicitly denies the candidate commands a run must not have, the ignore list and everything that changes a job", () => {
    for (const mode of hardModes) {
      const denied = deniedFor(mode);
      for (const rule of ["Bash(uv run jf candidates list*)", "Bash(uv run jf candidates accept*)", "Bash(uv run jf candidates ignore*)", "Bash(uv run jf candidates new-run*)", "Bash(uv run jf candidates finish*)", "Bash(uv run jf ignore*)", "Bash(uv run jf upsert*)", "Bash(uv run jf update*)", "Bash(uv run jf tailor*)"]) {
        expect(denied, `${mode}: ${rule}`).toContain(rule);
      }
    }
  });

  it("jf linkedin-ids is not swallowed by the deny on jf link (alerts un-denies the broad rule and denies the real subcommand instead)", () => {
    const alerts = deniedFor("alerts");
    expect(alerts).not.toContain("Bash(uv run jf link*)");
    expect(alerts).toEqual(expect.arrayContaining(["Bash(uv run jf link)", "Bash(uv run jf link *)"]));
    for (const sub of ["create", "revoke", "list", "sql", "pdfs"]) expect(alerts.some((rule) => bashRuleMatches(rule, `uv run jf link ${sub}`)), sub).toBe(true);
    for (const mode of hardModes.filter((m) => m !== "alerts")) expect(deniedFor(mode), mode).toContain("Bash(uv run jf link*)");
  });

  it.each(hardModes)("%s: no allowed tool is matched by any deny rule (a deny beats an allow, so a match would silently remove the tool)", (mode) => {
    const denied = deniedFor(mode);
    for (const rule of allowedFor(mode)) {
      const hit = (() => {
        if (rule.startsWith("Bash(")) return denied.filter((deny) => bashRuleMatches(deny, rule.slice(5, -1)));
        const tool = /^(Read|Write|Edit)\(/.exec(rule)?.[1];
        if (tool) {
          const absolute = rule.slice(tool.length + 1, -1).slice(1);
          return denied.filter((deny) => pathRuleNames(tool, deny, REPO, absolute));
        }
        return denied.filter((deny) => deny === rule || (deny.endsWith("*") && !deny.includes("(") && rule.startsWith(deny.slice(0, -1))) || (deny.startsWith("mcp__") && !deny.includes("*") && rule.startsWith(`${deny}__`)));
      })();
      expect(hit, `${mode}: ${rule}`).toEqual([]);
    }
  });
});

describe("no pay floor is in the command file or in any file a run may read", () => {
  /**
   * Screening floors in every spelling a reader could carry out: 180000, 180,000, 180_000, 180k, $180K. The real floors live
   * only in the owner's private answers file, which only jf may read (AGENTS.md), so this test checks the shape with the
   * fictional floors of tests/fixtures/floors.answers.yaml; `uv run jf floors scan <files>` checks the real ones on the
   * owner's machine (profile/checks/golden.py).
   */
  function floorForms(): string[] {
    const fixture = readFileSync(path.join(REPO_ROOT, "tests", "fixtures", "floors.answers.yaml"), "utf8");
    const values = ["_floor_pass", "_floor_review"].map((name) => new RegExp(`^${name}:\\s*'?([0-9]+)'?\\s*$`, "m").exec(fixture)?.[1]);
    expect(values.every((value) => value !== undefined && /^\d{6}$/.test(value))).toBe(true);
    return (values as string[]).flatMap((digits) => {
      const thousands = digits.slice(0, -3);
      return [digits, `${thousands},${digits.slice(-3)}`, `${thousands}_${digits.slice(-3)}`, `${thousands}k`, `${thousands}K`, `${thousands} k`, `${thousands}.000`, `${thousands}.0`];
    });
  }

  // A fresh template copy has no profile/ until onboarding writes the criteria; the command file always exists.
  const readable = ["profile/search-criteria.public.md", ".claude/commands/jf-find-jobs-headless.md"].filter((file) => existsSync(path.join(REPO_ROOT, file)));

  const containsFloor = (text: string): boolean => floorForms().some((form) => text.includes(form));

  it("the forms are derived from the floors fixture (a control: the check finds a floor in each spelling and not in plain text)", () => {
    const forms = floorForms();
    expect(forms.length).toBeGreaterThanOrEqual(10);
    for (const form of forms) expect(containsFloor(`a base of ${form} or more`), form).toBe(true);
    expect(containsFloor("a base that clears the posted range")).toBe(false);
  });

  it.each(readable)("%s holds no floor in any spelling", (file) => {
    expect(containsFloor(readFileSync(path.join(REPO_ROOT, file), "utf8")), file).toBe(false);
  });

  it("the command file never names a file that holds a floor, as something to read", () => {
    for (const name of ["jobfinder/comp.py", ".agents/skills/jf-score/SKILL.md", "profile/search-criteria.md", "profile/private-comp.md", "profile/fact-sheet.md", "answer-bank", "application-answers"]) {
      const lines = commandText.split("\n").filter((line) => line.includes(name));
      for (const line of lines) expect(line, `${name} may be named only as something the run must not read`).toMatch(/(never|not|no) /i);
    }
  });

  it("the command file contains no compensation judgement and no dollar figure", () => {
    expect(commandText).not.toMatch(/\$\s?\d/);
    expect(commandText).not.toMatch(/\b\d{2,3}\s?[kK]\b/);
  });
});

describe("options the runner refuses before anything reaches argv", () => {
  const build = (job: string, options: RunOptions | undefined) =>
    buildArgv({ kind: "find-jobs", job, repo: REPO, configDir: CONFIG_DIR, settingsFile: `${REPO}/.claude/runner-settings.json`, budgetUsd: 4, maxTurns: 60, options });

  it("needs a mode; page is the manager's, never a headless mode", () => {
    expect(() => build(RUN, undefined)).toThrow(/mode/);
    expect(() => build(RUN, {})).toThrow(/mode/);
    expect(() => build(RUN, { mode: "page" })).toThrow(/mode/);
    expect(() => build(RUN, { mode: "everything" as FindMode })).toThrow(/mode/);
  });

  it("the run id must be a find run id: a job id, a traversal or rule characters never reach a rule", () => {
    for (const bad of ["2026-10-21-acme-vp", "../x", `${RUN}/../other`, `${RUN}*`, `${RUN})`, `${RUN}\n`, "", "tracker/candidates/x", `${RUN} --json x`]) {
      expect(() => build(bad, { mode: "free" }), bad).toThrow();
    }
  });

  it("score needs a target run id; no other mode takes one", () => {
    expect(() => build(RUN, { mode: "score" })).toThrow(/target/);
    for (const bad of ["2026-10-21-acme-vp", "../x", `${TARGET}*`, `${TARGET})`, `${TARGET}\n`, ""]) expect(() => build(RUN, { mode: "score", target: bad }), bad).toThrow();
    for (const mode of ["alerts", "boards", "free", "link"] as const) expect(() => build(RUN, { mode, target: TARGET }), mode).toThrow(/target/);
  });

  it("a find run cannot be given a job's id and a job run cannot be given a mode", () => {
    expect(() => buildArgv({ kind: "tailor", job: "2026-10-21-acme-vp", repo: REPO, configDir: CONFIG_DIR, settingsFile: "x", budgetUsd: 5, maxTurns: 40, options: { mode: "free" } })).toThrow(/mode/);
  });
});

describe("the web, file and Gmail tools a find run holds each have a hook entry in the runner settings", () => {
  const settings = JSON.parse(readFileSync(path.join(REPO_ROOT, ".claude", "runner-settings.json"), "utf8")) as { hooks: { PreToolUse: Array<{ matcher: string }> } };
  const matchers = settings.hooks.PreToolUse.map((entry) => entry.matcher);

  it("WebFetch, WebSearch, Read, Write, Edit, the Gmail search and the draft tool are wired to the hook, as is Bash", () => {
    for (const tool of ["Bash", "WebFetch", "WebSearch", "Read", "Write", "Edit", SEARCH_TOOL, DRAFT_TOOL]) expect(matchers, tool).toContain(tool);
    expect(new Set(matchers).size).toBe(matchers.length); // one entry per tool: the hook runs once per call
  });

  it("every tool any mode allows (a rule that names a tool, a path or a command) has a matcher for that tool, but the two read-only Gmail tools of alerts mode (accepted, W5.10)", () => {
    const unhooked = ["mcp__claude_ai_Gmail__get_thread", "mcp__claude_ai_Gmail__get_message"];
    for (const mode of hardModes) {
      for (const rule of allowedFor(mode).filter((r) => !unhooked.includes(r))) {
        const tool = /^([A-Za-z_]+)(?:\(|$)/.exec(rule)?.[1] ?? rule;
        expect(matchers, `${mode}: ${rule}`).toContain(tool);
      }
    }
  });

  it("every built-in tool a mode is offered has a matcher, so no path to a file or the network goes unjudged", () => {
    for (const mode of hardModes) for (const tool of toolsFor(mode)) expect(matchers, `${mode}: ${tool}`).toContain(tool);
  });
});
