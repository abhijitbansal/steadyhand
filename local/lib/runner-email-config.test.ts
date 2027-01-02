/**
 * The check-email run's rules, asserted exactly. A rule list for a sample job is pinned in every status; the command file is walked
 * (its shell lines and the files it names) and checked against the allow rules and against the real Python hook, so a change to
 * any one of the three has to reach the others.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ALWAYS_DENIED, DENIED_MCP_SERVERS, DRAFT_TOOL, EMAIL_BODY_FILES, EMAIL_CONTACT_KINDS, EMAIL_DRAFT_FILES, EMAIL_DRAFT_SLOTS, EMAIL_MESSAGE_SLOTS, EMAIL_SCRATCH_FILES, EMAIL_STATUS_TARGETS,
  EMAIL_CONTACT_LIMIT, EMAIL_STATUS_LIMIT, MAX_QUERY_ADDRESSES, MAX_QUERY_DOMAINS, MAX_QUERY_RELAYS, SEARCH_TOOL, GMAIL_ALLOWED_TOOLS, GMAIL_OTHER_TOOLS, KINDS, SENSITIVE_FILE_NAMES, buildArgv, caseVariants, emailStatusTargets, runDenies, checkRunnerEmailHooks, checkRunnerSettings,
} from "./runner-config";
import { buildEmailQuery } from "./runner-email";
import { bashRuleMatches, braceExpand, cliPathRuleNames, pathRuleNames, runPython, valuesAfter } from "./runner-rules-support";
import { ENUMS } from "./stages-fixture";

const JOB = "2026-10-21-acme-vp";
const OTHER_JOB = "2026-10-22-globex-cto";
const REPO = "/work/job-finder";
const CONFIG_DIR = "/home/me/.config/jf-local";
const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
const HOOK = path.join(REPO_ROOT, "scripts", "hooks", "runner_bash_guard.py");
const command = readFileSync(path.join(REPO_ROOT, ".claude", "commands", "jf-check-email-job.md"), "utf8");
const hookSource = readFileSync(HOOK, "utf8");
const abs = (relative: string) => `//work/job-finder/${relative}`;
const jobPath = (name: string) => `tracker/jobs/${JOB}/${name}`;

const argvFor = (allowedNext: readonly string[], job = JOB) =>
  buildArgv({ kind: "check-email", job, repo: REPO, configDir: CONFIG_DIR, settingsFile: `${REPO}/.claude/runner-settings.json`, budgetUsd: 3, maxTurns: 30, allowedNext });
const allowedFor = (allowedNext: readonly string[], job = JOB) => valuesAfter(argvFor(allowedNext, job), "--allowedTools");
const deniedFor = (allowedNext: readonly string[], job = JOB) => valuesAfter(argvFor(allowedNext, job), "--disallowedTools");

/** What the status table of ENUMS (a copy of `jf local-data`, checked against the real command in data.test.ts) allows next. */
const NEXT: Record<string, string[]> = ENUMS.transitions;
const EXPECTED_TARGETS: Record<string, string[]> = {
  found: [], scored: [], skip: [], pursue: ["screen"], tailored: ["screen"], applied: ["screen", "interview"], screen: ["interview"],
  interview: ["interview"], offer: [], ghosted: ["screen", "interview"], accepted: [], declined: [], rejected: [], withdrawn: [],
};

/** Realistic values for every wildcard of a check-email shell rule. */
function concrete(rule: string): string {
  const fill: Record<string, string> = { date: "2026-10-14", counterpart: "recruiter@acme.ai", "gmail-id": "18f2a3b4c5d6e7f8", "thread-id": "18f2a3b4c5d6e7f0", name: "Jane Doe", company: "Acme AI", email: "jane@acme.ai" };
  const body = rule.slice("Bash(".length, -1);
  return body.replace(/--([a-z-]+) \*/g, (_m, flag: string) => `--${flag} ${fill[flag]}`);
}

describe("the rule list of a check-email run, in every status", () => {
  it("pins the status table the expectations below are built on", () => {
    expect(Object.keys(EXPECTED_TARGETS).sort()).toEqual([...ENUMS.statuses].sort());
    for (const [status, next] of Object.entries(NEXT)) expect(emailStatusTargets(next), status).toEqual(EXPECTED_TARGETS[status]);
  });

  it.each(Object.keys(EXPECTED_TARGETS))("is exactly this list for a job in %s", (status) => {
    const targets = EXPECTED_TARGETS[status];
    expect(allowedFor(NEXT[status])).toEqual([
      `Read(${abs(".claude/commands/jf-check-email-job.md")})`, `Read(${abs("profile/fact-sheet.md")})`, `Read(${abs(jobPath("job.md"))})`,
      ...EMAIL_DRAFT_FILES.map((file) => `Read(${abs(jobPath(`messages/${file}`))})`),
      ...EMAIL_SCRATCH_FILES.map((file) => `Edit(${abs(jobPath(file))})`),
      `Bash(uv run jf email-seeds ${JOB})`,
      ...EMAIL_BODY_FILES.map((file) => `Bash(uv run jf add-message ${JOB} --direction in --channel email --date * --counterpart * --subject-first-line --body-file ${jobPath(`messages/${file}`)} --gmail-id * --thread-id *)`),
      ...EMAIL_DRAFT_FILES.map((file) => `Bash(uv run jf guard --quiet-terms ${jobPath(`messages/${file}`)})`),
      ...targets.map((target) => `Bash(uv run jf set-status ${JOB} ${target})`),
      ...EMAIL_CONTACT_KINDS.map((kind) => `Bash(uv run jf add-contact --new-only --name * --kind ${kind} --company * --email * --job ${JOB})`),
      "Bash(uv run jf validate)", "Bash(uv run jf index)",
      "mcp__claude_ai_Gmail__search_threads", "mcp__claude_ai_Gmail__get_thread", "mcp__claude_ai_Gmail__get_message", "mcp__claude_ai_Gmail__create_draft",
    ]);
  });

  it("offers a set-status rule only for screen and interview: never offer, rejected, accepted, declined, withdrawn, ghosted or applied", () => {
    for (const [status, next] of Object.entries(NEXT)) {
      const rules = allowedFor(next).filter((rule) => rule.startsWith("Bash(uv run jf set-status"));
      for (const rule of rules) expect(rule, `${status}: ${rule}`).toMatch(new RegExp(`^Bash\\(uv run jf set-status ${JOB} (screen|interview)\\)$`));
      expect(rules.length, status).toBe(EXPECTED_TARGETS[status].length);
    }
    expect(EMAIL_STATUS_TARGETS).toEqual(["screen", "interview"]);
    expect(emailStatusTargets(["accepted", "declined", "withdrawn", "ghosted", "applied", "tailored", "offer", "rejected", "screen"])).toEqual(["screen"]);
    expect(emailStatusTargets(["offer", "rejected"])).toEqual([]);
  });

  it("every status the table reaches, other than screen and interview, is never settable by a run (the owner applies it)", () => {
    const reachable = new Set(Object.values(NEXT).flat());
    const reported = [...reachable].filter((status) => !EMAIL_STATUS_TARGETS.includes(status));
    expect(reported).toEqual(expect.arrayContaining(["offer", "rejected", "accepted", "declined", "withdrawn", "ghosted", "applied"]));
    for (const next of Object.values(NEXT)) {
      for (const status of reported) expect(emailStatusTargets(next)).not.toContain(status);
    }
  });

  it("a job id for another job never appears, and the rules of one job do not name the other", () => {
    expect(allowedFor(NEXT.applied, OTHER_JOB).join("\n")).not.toContain(JOB);
    expect(allowedFor(NEXT.applied).join("\n")).not.toContain(OTHER_JOB);
    expect(deniedFor(NEXT.applied).join("\n")).not.toContain(OTHER_JOB);
  });

  it("is made of fixed words: wildcards stand only for the values of add-message and add-contact, in fixed flag order", () => {
    for (const rule of allowedFor(NEXT.applied)) {
      if (!rule.includes("*")) continue;
      expect(rule, rule).toMatch(/^Bash\(uv run jf (add-message|add-contact) /);
      expect(rule.match(/\*/g)!.length).toBeLessThanOrEqual(5);
      expect(rule, rule).not.toMatch(/\* \*|\*\*/);
    }
    const free = allowedFor(NEXT.applied).filter((rule) => rule.includes("*"));
    expect(free.length).toBe(EMAIL_MESSAGE_SLOTS + EMAIL_CONTACT_KINDS.length);
  });

  // The CLI judges a Write call on a file by `Edit(path)` rules only (code.claude.com/docs/en/permissions); a path-scoped `Write(...)` rule never matches.
  it("has no Glob, no Grep, no Agent, no bare tool, no folder rule, no path-scoped Write rule and no write outside the numbered scratch names", () => {
    const allowed = allowedFor(NEXT.applied);
    for (const bare of ["Read", "Write", "Edit", "Bash", "Glob", "Grep", "Agent", "Skill"]) expect(allowed).not.toContain(bare);
    expect(allowed.filter((rule) => /^(Glob|Grep|Agent|Skill)/.test(rule))).toEqual([]);
    expect(allowed.filter((rule) => rule.startsWith("Write(")), "an inert Write(path) allow").toEqual([]);
    const writes = allowed.filter((rule) => rule.startsWith("Edit("));
    expect(writes).toHaveLength(EMAIL_MESSAGE_SLOTS + EMAIL_DRAFT_SLOTS);
    for (const rule of writes) expect(rule, rule).toMatch(new RegExp(`^Edit\\(//work/job-finder/tracker/jobs/${JOB}/messages/(inbox|draft)-[0-9]+\\.txt\\)$`));
    // a Write call on each scratch file is allowed by an Edit rule and named by no deny rule
    for (const file of EMAIL_SCRATCH_FILES) {
      const absolute = path.join(REPO, jobPath(file));
      expect(allowed.some((rule) => cliPathRuleNames("Write", rule, REPO, absolute)), `allow ${file}`).toBe(true);
      expect(deniedFor(NEXT.applied).filter((rule) => cliPathRuleNames("Write", rule, REPO, absolute)), `deny ${file}`).toEqual([]);
    }
    expect(argvFor(NEXT.applied)[argvFor(NEXT.applied).indexOf("--tools") + 1]).toBe("Read,Write,Bash");
  });

  it("runs with the prompt, caps and flags of the other kind", () => {
    const argv = argvFor(NEXT.applied);
    expect(argv.slice(0, 2)).toEqual(["-p", `/jf-check-email-job ${JOB}`]);
    expect(argv[argv.indexOf("--max-budget-usd") + 1]).toBe("3");
    expect(argv[argv.indexOf("--max-turns") + 1]).toBe("30");
    expect(argv[argv.indexOf("--permission-mode") + 1]).toBe("dontAsk");
  });

  it("defaults to no set-status rule when the caller gives no status", () => {
    const argv = buildArgv({ kind: "check-email", job: JOB, repo: REPO, configDir: CONFIG_DIR, settingsFile: "/x/s.json", budgetUsd: 3, maxTurns: 30 });
    expect(valuesAfter(argv, "--allowedTools").some((rule) => rule.includes("set-status"))).toBe(false);
  });
});

describe("what a check-email run is denied", () => {
  it("denies neither the bare Edit nor the bare Write tool: a bare deny would swallow the Edit(//...) scratch allows", () => {
    const denied = deniedFor(NEXT.applied);
    expect(denied).not.toContain("Edit");
    expect(denied).not.toContain("Write");
  });

  it("drops only the set-status deny from the fixed list, and adds upsert, update and tailor", () => {
    const denied = deniedFor(NEXT.applied);
    expect(denied).not.toContain("Bash(uv run jf set-status*)");
    expect(ALWAYS_DENIED).toContain("Bash(uv run jf set-status*)");
    expect(ALWAYS_DENIED.filter((rule) => !denied.includes(rule))).toEqual(["Bash(uv run jf set-status*)"]);
    for (const rule of ["Bash(uv run jf upsert*)", "Bash(uv run jf update*)", "Bash(uv run jf state*)", "Bash(uv run jf link*)", "Bash(uv run jf bank*)", "Bash(git *)", "Bash(gh *)", "Bash(curl *)"]) {
      expect(denied, rule).toContain(rule);
    }
  });

  it("keeps the tailor kind's deny list as it was, with set-status denied and every Gmail tool denied", () => {
    const tailor = runDenies(JOB, REPO, CONFIG_DIR);
    expect(tailor).toContain("Bash(uv run jf set-status*)");
    for (const tool of [...GMAIL_ALLOWED_TOOLS, ...GMAIL_OTHER_TOOLS]) expect(tailor, tool).toContain(tool);
  });

  it("denies protected files by name for this job: job.md, jd.md, and the .md messages jf files", () => {
    const denied = deniedFor(NEXT.applied);
    for (const file of ["job.md", "jd.md", "messages/*.md"]) for (const tool of ["Write", "Edit"]) expect(denied, `${tool} ${file}`).toContain(`${tool}(${abs(jobPath(file))})`);
    // The scratch names are not .md, so the .md protection and the scratch allow do not collide (a deny beats an allow).
    for (const file of EMAIL_SCRATCH_FILES) expect(file).not.toMatch(/\.md$/);
  });

  it("no allowed rule is matched by a deny rule (a deny beats an allow, so a clash would silently disable a command)", () => {
    for (const [status, next] of Object.entries(NEXT)) {
      const denied = deniedFor(next);
      for (const rule of allowedFor(next)) {
        if (rule.startsWith("Bash(")) {
          const sample = concrete(rule);
          for (const deny of denied.filter((d) => d.startsWith("Bash("))) expect(bashRuleMatches(deny, sample), `${status}: ${deny} matches ${sample}`).toBe(false);
        } else if (/^(Read|Write|Edit)\(/.test(rule)) {
          const tool = rule.slice(0, rule.indexOf("("));
          const file = rule.slice(tool.length + 2, -1); // `Tool(//abs/path)`: the absolute path keeps its one leading slash
          for (const deny of denied) expect(pathRuleNames(tool, deny, REPO, file), `${status}: ${deny} names ${file}`).toBe(false);
        } else {
          expect(denied, `${status}: ${rule}`).not.toContain(rule);
        }
      }
    }
  });

  // The Gmail connector's tools in a Claude session on 2026-10-25, plus the three send tools it does not list.
  const CONNECTOR = [
    "apply_sensitive_message_label", "apply_sensitive_thread_label", "create_draft", "create_label", "delete_draft", "delete_label", "get_draft", "get_message", "get_thread",
    "label_message", "label_thread", "list_drafts", "list_labels", "mark_message_spam", "mark_thread_spam", "search_threads", "trash_message", "trash_thread", "unlabel_message",
    "unlabel_thread", "unmark_message_spam", "unmark_thread_spam", "untrash_message", "untrash_thread", "update_draft", "update_label", "update_message_labels",
    "send_message", "reply", "forward",
  ].map((name) => `mcp__claude_ai_Gmail__${name}`);

  it("allows exactly four of the connector's tools and denies every other one, for check-email and for tailor", () => {
    expect(CONNECTOR).toHaveLength(30);
    const denied = deniedFor(NEXT.applied);
    const allowed = allowedFor(NEXT.applied).filter((rule) => rule.startsWith("mcp__"));
    expect(allowed.sort()).toEqual(["mcp__claude_ai_Gmail__create_draft", "mcp__claude_ai_Gmail__get_message", "mcp__claude_ai_Gmail__get_thread", "mcp__claude_ai_Gmail__search_threads"]);
    for (const tool of CONNECTOR) {
      if (allowed.includes(tool)) expect(denied, tool).not.toContain(tool);
      else expect(denied, tool).toContain(tool);
    }
    const tailor = runDenies(JOB, REPO, CONFIG_DIR, "tailor");
    for (const tool of CONNECTOR) expect(tailor, tool).toContain(tool);
    expect(GMAIL_ALLOWED_TOOLS).toContain(DRAFT_TOOL);
  });

  it("denies Chrome, Drive, Calendar, iMessage, web fetch and search, and no allowed rule names them", () => {
    const denied = deniedFor(NEXT.applied);
    for (const rule of ["mcp__claude-in-chrome", "mcp__plugin_ecc_chrome-devtools", "mcp__claude_ai_Google_Drive", "mcp__claude_ai_Google_Calendar", "mcp__plugin_imessage_imessage__reply", "WebFetch", "WebSearch"]) {
      expect(denied, rule).toContain(rule);
    }
    expect(allowedFor(NEXT.applied).some((rule) => /chrome|Drive|Calendar|imessage|Web/.test(rule))).toBe(false);
  });

  // The MCP servers a Claude session on 2026-10-25 listed besides Gmail (plugins and claude.ai connectors).
  const OTHER_SERVERS = [
    "claude-in-chrome", "claude_ai_Claude_Docs", "claude_ai_Expedia", "claude_ai_Google_Calendar", "claude_ai_Google_Docs", "claude_ai_Google_Drive", "claude_ai_Google_Sheets", "claude_ai_Linear", "claude_ai_Sentry", "claude_ai_Wealthfront", "claude_ai_Zillow",
    "plugin_context7_context7", "plugin_data_definite", "plugin_data_hex", "plugin_design_intercom", "plugin_ecc_chrome-devtools", "plugin_engineering_datadog", "plugin_engineering_linear",
    "plugin_enterprise-search_guru", "plugin_imessage_imessage", "plugin_legal_docusign", "plugin_legal_egnyte", "plugin_marketing_ahrefs", "plugin_marketing_amplitude-eu",
    "plugin_marketing_amplitude", "plugin_marketing_canva", "plugin_marketing_figma", "plugin_marketing_klaviyo", "plugin_marketing_similarweb", "plugin_marketing_supermetrics",
    "plugin_operations_atlassian", "plugin_operations_notion", "plugin_operations_slack", "plugin_pdf-viewer_pdf", "plugin_product-management_clickup", "plugin_product-management_fireflies",
    "plugin_product-management_monday", "plugin_product-management_pendo", "plugin_product-management_similarweb", "plugin_vercel_vercel", "savvy-progress", "session-compass",
  ].map((name) => `mcp__${name}`);

  it("denies every other MCP server by its prefix, not by the names of its tools, for both kinds", () => {
    for (const kind of ["check-email", "tailor"] as const) {
      const denied = runDenies(JOB, REPO, CONFIG_DIR, kind);
      for (const server of OTHER_SERVERS) expect(denied, `${kind}: ${server}`).toContain(server);
      for (const server of DENIED_MCP_SERVERS) expect(denied, `${kind}: ${server}`).toContain(server);
    }
    expect([...DENIED_MCP_SERVERS].sort()).toEqual([...OTHER_SERVERS].sort());
    expect(DENIED_MCP_SERVERS.filter((server) => server.includes("Gmail"))).toEqual([]);
  });

  it("denies every Gmail send tool by a prefix wildcard as well as by name, and the wildcard names no tool the run is allowed", () => {
    const denied = deniedFor(NEXT.applied);
    expect(denied).toContain("mcp__claude_ai_Gmail__send*");
    for (const tool of GMAIL_ALLOWED_TOOLS) expect(tool.startsWith("mcp__claude_ai_Gmail__send"), tool).toBe(false);
    for (const name of ["send_message", "send_email", "sendDraft", "send_draft"]) expect(`mcp__claude_ai_Gmail__${name}`.startsWith("mcp__claude_ai_Gmail__send")).toBe(true);
  });
});

describe("what a check-email run can read", () => {
  const readRules = () => allowedFor(NEXT.applied).filter((rule) => rule.startsWith("Read("));
  const admitted = (relative: string, job = JOB) => allowedFor(NEXT.applied, job).some((rule) => pathRuleNames("Read", rule, REPO, path.join(REPO, relative)));

  /** Every file the command file reads, with the step that reads it. */
  const READS: ReadonlyArray<readonly [string, string]> = [
    [".claude/commands/jf-check-email-job.md", "the command itself"],
    ["profile/fact-sheet.md", "Inputs; step 8: the only source for a fact in a draft"],
    [jobPath("job.md"), "Inputs; step 1: status, company, title"],
    // A draft is rewritten after a guard finding (step 8: "read the file back"); a Write over an existing file needs a prior Read.
    ...EMAIL_DRAFT_FILES.map((file): readonly [string, string] => [jobPath(`messages/${file}`), "step 8: read back and rewrite a draft after a guard finding"]),
  ];

  it("is the files the command reads (itself, the fact sheet, job.md, its three drafts), by exact name: no wildcard, no folder, not the messages, not the posting", () => {
    expect(readRules()).toHaveLength(READS.length);
    for (const rule of readRules()) expect(rule, rule).not.toMatch(/[*?[\]{}]/);
    for (const [file, why] of READS) expect(admitted(file), `${file} (${why})`).toBe(true);
    for (const file of [jobPath("jd.md"), jobPath("messages/2026-10-14-in-email-hello.md"), jobPath("messages/inbox-1.txt"), jobPath("resume.md"), jobPath("fields.yaml"), "tracker/INDEX.md",
      `tracker/jobs/${OTHER_JOB}/job.md`, "tracker/contacts/jane-doe.md", "profile/search-criteria.md", "profile/resumes/master-exec/resume.md", "research/learnings.md", "AGENTS.md"]) {
      expect(admitted(file), file).toBe(false);
    }
  });

  it("admits no spelling of the comp file, the answer bank or the rendered answers, anywhere", () => {
    for (const name of SENSITIVE_FILE_NAMES) {
      const spellings = [name, ...caseVariants(name), [...name].map((ch, i) => (i % 2 ? ch.toUpperCase() : ch)).join("")];
      for (const spelling of spellings) {
        for (const folder of ["profile", "", `tracker/jobs/${JOB}`, `tracker/jobs/${JOB}/messages`, "a/b"]) expect(admitted(path.posix.join(folder, spelling)), `${folder}/${spelling}`).toBe(false);
      }
    }
  });

  it("drift: every repository path the command names is read, written, or named only as never read", () => {
    const writes = new Set(EMAIL_SCRATCH_FILES.map((file) => jobPath(file)));
    const never = new Set(["profile/private-comp.md", "profile/answer-bank.yaml"]);
    const mentioned = [...command.matchAll(/(?:\.claude|profile|tracker)\/[A-Za-z0-9_<>{},./*-]+/g)].map((m) => m[0].replace(/[.,]+$/, ""));
    expect(mentioned.length).toBeGreaterThan(5);
    const known = new Set(READS.map(([file]) => file));
    for (const raw of mentioned) {
      for (const expanded of braceExpand(raw.replaceAll("<job>", JOB))) {
        const slots = expanded.includes("draft-<n>") ? EMAIL_DRAFT_SLOTS : EMAIL_MESSAGE_SLOTS;
        const options = expanded.includes("<n>") ? Array.from({ length: slots }, (_, i) => expanded.replace("<n>", String(i + 1))) : [expanded];
        for (const candidate of options) {
          expect(known.has(candidate) || writes.has(candidate) || never.has(candidate), `the command names ${raw} (${candidate}); add it to READS or the scratch names, or name it as never read`).toBe(true);
        }
      }
    }
  });

  it("the command never asks to read the messages folder, the posting or the contacts", () => {
    expect(command).not.toMatch(/jd\.md|tracker\/contacts|messages\/\*|Glob|Grep/);
  });
});

/** Replace the placeholders of a command line in the file with realistic values. */
function fill(span: string): string {
  return span
    .replaceAll("<job>", JOB).replaceAll("<n>", "3").replaceAll("<YYYY-MM-DD>", "2026-10-14").replaceAll("<sender-address>", "recruiter@acme.ai")
    .replaceAll("<messageId>", "18f2a3b4c5d6e7f8").replaceAll("<threadId>", "18f2a3b4c5d6e7f0").replaceAll("<screen|interview>", "screen")
    .replaceAll("<First Last>", "Jane Doe").replaceAll("<recruiter|search-firm|hiring-manager>", "recruiter").replaceAll("<company from step 1>", "Acme AI")
    .replaceAll("<address from that thread's From header>", "jane@acme.ai");
}

/** Run the real Python hook over many (command, environment) pairs in one process; returns the denial reason or null for each. */
function hookVerdicts(cases: ReadonlyArray<{ command: string; env: Record<string, string> }>): Array<string | null> {
  const script = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("hook", sys.argv[1])
hook = importlib.util.module_from_spec(spec); spec.loader.exec_module(hook)
cases = json.load(open(sys.argv[-1]))
out = []
for c in cases:
    # a fresh counter file for every case: this test is about the shapes, not the per-run limits
    open(c["env"]["JF_RUN_COUNTER_FILE"], "w").write(json.dumps({"nonce": c["env"]["JF_RUN_NONCE"], "create_draft": 0, "add_contact": 0, "set_status": 0, "guard": 0, "draft_guard": 0}))
    out.append(hook.denial({"tool_name": "Bash", "tool_input": {"command": c["command"]}}, c["env"]))
print(json.dumps(out))
`;
  return JSON.parse(runPython(script, [HOOK], JSON.stringify(cases))) as Array<string | null>;
}

const NONCE = "0123456789abcdef0123456789abcdef";
const COUNTER_DIR = mkdtempSync(path.join(tmpdir(), "jf-hook-counters-"));
/** The environment the manager gives a run: the seeds below make `concrete()`'s values (acme.ai, Acme AI) legal. */
const emailEnv = (targets: string[]): Record<string, string> => ({
  JF_RUN_KIND: "check-email", JF_RUN_JOB: JOB, JF_RUN_STATUS_TARGETS: targets.join(","), CLAUDE_PROJECT_DIR: COUNTER_DIR, JF_TODAY: "2026-10-25",
  JF_RUN_SEED_DOMAINS: "acme.ai", JF_RUN_SEED_ADDRESSES: "", JF_RUN_SEED_RELAYS: "", JF_RUN_QUERY: buildEmailQuery(["acme.ai"], [], []), JF_RUN_COMPANY: "Acme AI",
  JF_RUN_NONCE: NONCE, JF_RUN_COUNTER_FILE: path.join(COUNTER_DIR, `counters-${NONCE}.json`),
});

describe("the Bash rules, the command file and the Python hook agree", () => {
  it("the hook accepts every concrete command the rules allow, in every status (and nothing else is offered)", () => {
    const cases = Object.entries(NEXT).flatMap(([, next]) =>
      allowedFor(next).filter((rule) => rule.startsWith("Bash(")).map((rule) => ({ command: concrete(rule), env: emailEnv(emailStatusTargets(next)) })));
    const verdicts = hookVerdicts(cases);
    cases.forEach((c, i) => expect(verdicts[i], c.command).toBeNull());
    expect(cases.length).toBeGreaterThan(200);
  }, 30_000); // the hook asks git for the owner's e-mail on every call: hundreds of calls in one process

  it("the hook refuses a set-status to every status the rules do not offer for that job's status", () => {
    const cases = Object.entries(NEXT).flatMap(([status, next]) =>
      ENUMS.statuses.filter((target) => !emailStatusTargets(next).includes(target)).map((target) => ({ status, target, command: `uv run jf set-status ${JOB} ${target}`, env: emailEnv(emailStatusTargets(next)) })));
    const verdicts = hookVerdicts(cases);
    cases.forEach((c, i) => expect(verdicts[i], `${c.status} -> ${c.target}`).not.toBeNull());
  }, 30_000); // as above: the hook asks git on every call

  it("every shell line of the command file is one the rules allow and the hook accepts (the command is walked, placeholders filled)", () => {
    const spans = [...command.matchAll(/`(uv run jf [^`]+)`/g)].map((m) => m[1]);
    const prose = /uv run jf (upsert|state|update|link|bank|tailor-finalize)\b/; // named only as what the run must not do
    const used = spans.filter((span) => !prose.test(span));
    expect(used.length).toBeGreaterThanOrEqual(7);
    const concreteCommands = used.map(fill);
    const rules = allowedFor(NEXT.applied).filter((rule) => rule.startsWith("Bash("));
    for (const text of concreteCommands) {
      expect(text, text).not.toMatch(/[<>]/); // a placeholder the table above does not know
      expect(rules.some((rule) => bashRuleMatches(rule, text)), `no allow rule matches: ${text}`).toBe(true);
    }
    const verdicts = hookVerdicts(concreteCommands.map((text) => ({ command: text, env: emailEnv(["screen", "interview"]) })));
    concreteCommands.forEach((text, i) => expect(verdicts[i], text).toBeNull());
  });

  it("the command uses every subcommand the rules allow, and names the forbidden ones only as things not to do", () => {
    for (const sub of ["email-seeds", "add-message", "guard", "set-status", "add-contact", "validate", "index"]) expect(command, sub).toContain(`uv run jf ${sub}`);
    const doNot = command.split("\n").find((line) => line.startsWith("Do NOT: send"))!;
    for (const forbidden of ["jf upsert", "jf state", "jf update", "jf link", "jf bank"]) {
      expect(doNot, forbidden).toContain(forbidden);
      expect(command.split(doNot).join(""), forbidden).not.toContain(`\`uv run ${forbidden}`);
    }
    expect(command).not.toMatch(/git (add|commit|push|status)/);
  });

  it("the repeated numbers match the hook's (ten body files, three drafts, four status targets, three contact kinds)", () => {
    expect(hookSource).toMatch(new RegExp(`^MAX_MESSAGES = ${EMAIL_MESSAGE_SLOTS}\\b`, "m"));
    expect(hookSource).toMatch(new RegExp(`^MAX_DRAFTS = ${EMAIL_DRAFT_SLOTS}\\b`, "m"));
    const targets = /^EMAIL_STATUS_TARGETS = \(([^)]*)\)/m.exec(hookSource)![1].match(/"([a-z-]+)"/g)!.map((s) => s.replaceAll('"', ""));
    expect(targets).toEqual([...EMAIL_STATUS_TARGETS]);
    const kinds = /^CONTACT_KINDS = \(([^)]*)\)/m.exec(hookSource)![1].match(/"([a-z-]+)"/g)!.map((s) => s.replaceAll('"', ""));
    expect(kinds).toEqual([...EMAIL_CONTACT_KINDS]);
    expect(hookSource).toContain(`DRAFT_TOOL = "${DRAFT_TOOL}"`);
    expect(hookSource).toContain(`SEARCH_TOOL = "${SEARCH_TOOL}"`);
    expect(command).toContain(`at most ${EMAIL_MESSAGE_SLOTS}`);
  });

  it("the per-run limits and the seed sizes in the hook are the runner's, and the command file states the same numbers", () => {
    const number = (name: string) => Number(new RegExp(`^${name} = (\\d+)\\b`, "m").exec(hookSource)![1]);
    expect(number("MAX_CONTACTS")).toBe(EMAIL_CONTACT_LIMIT);
    expect(number("MAX_STATUS_CHANGES")).toBe(EMAIL_STATUS_LIMIT);
    expect(number("MAX_DRAFTS")).toBe(EMAIL_DRAFT_SLOTS);
    expect(number("MAX_SEARCH_PAGE")).toBe(20);
    expect(/^MAX_SEED_DOMAINS, MAX_SEED_ADDRESSES, MAX_SEED_RELAYS = (\d+), (\d+), (\d+)/m.exec(hookSource)!.slice(1).map(Number)).toEqual([MAX_QUERY_DOMAINS, MAX_QUERY_ADDRESSES, MAX_QUERY_RELAYS]);
    expect(number("MAX_GUARD_CALLS")).toBe(8);
    expect(command).toContain(`at most ${EMAIL_CONTACT_LIMIT} contacts, ${EMAIL_DRAFT_SLOTS} drafts, ${EMAIL_STATUS_LIMIT} status change and ${number("MAX_GUARD_CALLS")} \`jf guard\` runs per run`);
    expect(command).toContain("`pageSize` 20");
    expect(command).toContain("One page only");
  });

  it("the hook builds the Gmail query exactly as the runner does", () => {
    const samples: Array<[string[], string[], string[]]> = [[["a.example"], [], []], [[], ["x@gmail.com"], []], [[], [], ["n@us.greenhouse-mail.io"]], [["a.example", "b.example"], ["x@gmail.com"], ["n@us.greenhouse-mail.io"]]];
    const script = "import importlib.util, json, sys\nspec = importlib.util.spec_from_file_location('hook', sys.argv[1])\nhook = importlib.util.module_from_spec(spec); spec.loader.exec_module(hook)\nprint(json.dumps([hook._expected_query(*s) for s in json.load(open(sys.argv[-1]))]))";
    const fromHook = JSON.parse(runPython(script, [HOOK], JSON.stringify(samples))) as string[];
    expect(fromHook).toEqual(samples.map(([d, a, r]) => buildEmailQuery(d, a, r)));
  });

  it("the hook's Write judgement is the runner's EMAIL_SCRATCH_FILES: every scratch file passes, and nothing else does", () => {
    const script = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("hook", sys.argv[1])
hook = importlib.util.module_from_spec(spec); spec.loader.exec_module(hook)
cases = json.load(open(sys.argv[-1]))
print(json.dumps([hook.denial({"tool_name": c["tool"], "tool_input": c["input"]}, c["env"]) for c in cases]))
`;
    const env = emailEnv(["screen", "interview"]);
    const at = (relative: string) => path.join(COUNTER_DIR, relative);
    const write = (relative: string, tool = "Write") => ({ tool, input: { file_path: at(relative), content: "x" }, env });
    const allowed = EMAIL_SCRATCH_FILES.map((file) => write(jobPath(file)));
    const refused = [
      write(jobPath("job.md")), write(jobPath("messages/inbox-11.txt")), write(jobPath("messages/draft-4.txt")), write(`tracker/jobs/${OTHER_JOB}/messages/inbox-1.txt`),
      write("profile/fact-sheet.md"), write(".claude/settings.json"), write(jobPath("messages/inbox-1.txt"), "Edit"),
    ];
    const verdicts = JSON.parse(runPython(script, [HOOK], JSON.stringify([...allowed, ...refused]))) as Array<string | null>;
    allowed.forEach((c, i) => expect(verdicts[i], c.input.file_path).toBeNull());
    refused.forEach((c, i) => expect(verdicts[allowed.length + i], c.input.file_path).not.toBeNull());
    expect(hookSource).toContain("range(1, MAX_MESSAGES + 1)");
    expect(EMAIL_SCRATCH_FILES.length).toBe(EMAIL_MESSAGE_SLOTS + EMAIL_DRAFT_SLOTS);
  });

  it("the command file tells the model what the hook enforces and that a refusal is not to be worked around", () => {
    for (const text of ["exactly the one `jf email-seeds` prints", "A refused call is not an error to work around", "--new-only", "`uv run jf guard --quiet-terms", "exactly the content of the draft file", "`screen` or `interview`"]) {
      expect(command, text).toContain(text);
    }
    expect(command).toContain("guard: clean"); // what the guard prints when clean
    expect(command).not.toContain("prints nothing when clean");
  });

  it("the command file names the draft tool's four fields, no thread field, and the current-employer rule", () => {
    expect(command).toContain("replyToMessageId");
    expect(command).not.toContain("threadId:");
    expect(command).toContain("the applicant's current employer");
    expect(command).toContain("the hook refuses every one of its addresses");
  });
});

describe("the runner settings file wires the draft hook as well as the Bash hook", () => {
  it("accepts the real file and refuses one without the draft matcher", () => {
    const real = path.join(REPO_ROOT, ".claude", "runner-settings.json");
    expect(checkRunnerSettings(real)).toEqual({ ok: true });
    expect(JSON.parse(readFileSync(real, "utf8")).hooks.PreToolUse.map((e: { matcher: string }) => e.matcher)).toEqual(["Bash", DRAFT_TOOL, SEARCH_TOOL, "WebFetch", "WebSearch", "Read", "Write", "Edit", "mcp__claude-in-chrome__.*"]);
    expect(KINDS["check-email"].command).toBe("jf-check-email-job");
    type Entry = { matcher: string; hooks: Array<{ type: string; command: string }> };
    const write = (change: (entries: Entry[]) => Entry[]) => {
      const copy = JSON.parse(readFileSync(real, "utf8")) as { hooks: { PreToolUse: Entry[] } };
      copy.hooks.PreToolUse = change(copy.hooks.PreToolUse);
      const file = path.join(mkdtempSync(path.join(tmpdir(), "jf-draft-hook-")), "runner-settings.json");
      writeFileSync(file, JSON.stringify(copy));
      return file;
    };
    const refused = checkRunnerSettings(write((entries) => entries.filter((e) => e.matcher !== DRAFT_TOOL)));
    expect(refused.ok).toBe(false);
    expect(JSON.stringify(refused)).toContain("draft");
    const noSearch = checkRunnerSettings(write((entries) => entries.filter((e) => e.matcher !== SEARCH_TOOL)));
    expect(noSearch.ok).toBe(false);
    expect(JSON.stringify(noSearch)).toContain("search");
    expect(checkRunnerSettings(write((entries) => entries.map((e) => (e.matcher === SEARCH_TOOL ? { ...e, hooks: [{ type: "command", command: "python3 scripts/hooks/runner_bash_guard.py" }] } : e)))).ok).toBe(false);
    expect(checkRunnerSettings(write((entries) => entries.map((e) => (e.matcher === DRAFT_TOOL ? { ...e, matcher: "mcp__claude_ai_Gmail__send_message" } : e)))).ok).toBe(false);
    expect(checkRunnerSettings(write((entries) => entries.map((e) => (e.matcher === DRAFT_TOOL ? { ...e, hooks: [{ type: "command", command: "python3 other.py || exit 2" }] } : e)))).ok).toBe(false);
    expect(checkRunnerSettings(write((entries) => entries.map((e) => (e.matcher === DRAFT_TOOL ? { ...e, hooks: [{ type: "command", command: "python3 scripts/hooks/runner_bash_guard.py" }] } : e)))).ok).toBe(false);
  });

  it("a check-email run also needs the Write and Edit hooks: they are its second layer on file writes, so a file without them refuses the run", () => {
    const real = path.join(REPO_ROOT, ".claude", "runner-settings.json");
    expect(checkRunnerEmailHooks(real)).toEqual({ ok: true });
    type Entry = { matcher: string; hooks: Array<{ type: string; command: string }> };
    const without = (tool: string) => {
      const copy = JSON.parse(readFileSync(real, "utf8")) as { hooks: { PreToolUse: Entry[] } };
      copy.hooks.PreToolUse = copy.hooks.PreToolUse.filter((e) => e.matcher !== tool);
      const file = path.join(mkdtempSync(path.join(tmpdir(), "jf-email-hook-")), "runner-settings.json");
      writeFileSync(file, JSON.stringify(copy));
      return file;
    };
    for (const tool of ["Write", "Edit"]) {
      expect(checkRunnerSettings(without(tool)), `${tool}: the base check does not ask for it`).toEqual({ ok: true });
      const refused = checkRunnerEmailHooks(without(tool));
      expect(refused.ok, tool).toBe(false);
      expect(JSON.stringify(refused)).toContain(tool);
    }
    expect(checkRunnerEmailHooks(without("Bash")).ok).toBe(false); // the base checks still apply
  });
});
