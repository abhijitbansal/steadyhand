/** The shared building blocks of the run kinds' rules: the kind and option types, the always-denied tools and files, the permission-rule path helpers, and the Gmail tool names. Every per-kind module imports this one and never runner-config.ts. Like runner.ts and runner-config.ts it needs code-owner review. */
import path from "node:path";

export const RUN_KINDS = ["tailor", "check-email", "find-jobs", "doctor", "answer", "form-plan", "apply"] as const;
export type RunKind = (typeof RUN_KINDS)[number];

/** The ways a find run looks for postings. `page` ("Add this page as a job") is the manager's own and never a headless run. Repeats `MODES` in jobfinder/candidates_schema.py (a drift test compares). */
export const FIND_MODES = ["alerts", "boards", "free", "score", "link", "links", "page"] as const;
export type FindMode = (typeof FIND_MODES)[number];
export const HEADLESS_FIND_MODES = ["alerts", "boards", "free", "score", "link", "links"] as const;

/** What differs between runs of one kind. Find-jobs has the mode, and for `score` the run whose items are scored (`--target-run`); an answer run has its answer number. */
export interface RunOptions {
  mode?: FindMode;
  /** score mode: the id of the run whose items this run scores. It is read, never written. */
  target?: string;
  /** answer runs: which answer of the job (1 to ANSWER_SLOTS) the run drafts; the question is in `answers/request-<n>.json`, never in a prompt or an argument. */
  answer?: number;
  /** form-plan runs: which plan of the job (1 to FORM_PLAN_SLOTS) the run makes; the form is in `form-plans/<n>/request.json`, never in a prompt or an argument. */
  formPlan?: number;
  /** apply runs: which run of the job (1 to APPLY_SLOTS) it is, as `jf apply-run new` numbered it. The form is in `apply-runs/<n>/`, never in a prompt or an argument. */
  apply?: number;
  /** apply runs: the released files by their names in the job folder (the resume, and the cover letter when there is one), which the run may open and upload. */
  applyFiles?: readonly string[];
}

/**
 * A tailor run's profile inputs: the archetype folders under `profile/resumes/archetypes` (the only values a run may record as
 * `resume_version`) and the master resume folder (`master_resume_dir` in `profile/owner.yaml`). The runner takes them from
 * `jf local-data` (jobfinder/archetypes.py, the same rule the Bash hook loads), never from a request, and buildArgv refuses any
 * name that is not a plain folder name, so a folder can never put a path or a pattern into an allow rule.
 */
export interface TailorProfile {
  archetypes: readonly string[];
  masterResumeDir: string;
  /** `site_on` from `jf local-data`; false puts the "Case-study site: off" line in the system prompt. Absent or true: the site is on. */
  siteOn?: boolean;
}
export const ARCHETYPE_NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;
export const MASTER_DIR = /^profile\/resumes\/[a-z0-9][a-z0-9-]{0,40}$/;
export const DEFAULT_TAILOR_PROFILE: TailorProfile = { archetypes: [], masterResumeDir: "profile/resumes/master" };

/** Why this profile cannot go into allow rules, or null. */
export function tailorProfileProblem(profile: TailorProfile): string | null {
  if (!profile.archetypes.every((name) => ARCHETYPE_NAME.test(name))) return "an archetype folder name is not a plain name";
  if (new Set(profile.archetypes).size !== profile.archetypes.length) return "an archetype is listed twice";
  if (!MASTER_DIR.test(profile.masterResumeDir) || profile.masterResumeDir === "profile/resumes/archetypes") return "the master resume folder is not one folder under profile/resumes";
  return null;
}

export interface KindSpec {
  /** File under `<repo>/.claude/commands/` (without `.md`) and the slash command it defines. */
  command: string;
  /** True when the run is about one tracked job (tailor, check-email). A find run is about a candidate run it mints itself. */
  needsJob: boolean;
  /** Statuses a job may be in to start this kind; null means any. */
  statuses: readonly string[] | null;
  /** Built-in tools the run has at all (`--tools`); MCP tools are governed by the allow and deny lists alone. */
  builtinTools: (options?: RunOptions) => readonly string[];
  /** The allow list for one run: Write, Edit and the `jf` subcommands are scoped to the job (a validated id; for a find run, its run id) and the repository. Glob and Grep are not offered at all. */
  allowedTools: (job: string, repo: string, allowedNext: readonly string[], options?: RunOptions, profile?: TailorProfile) => readonly string[];
  /** Rules of ALWAYS_DENIED this kind drops for these options (a per-kind exception, never a global one). */
  undenied: (options?: RunOptions) => ReadonlySet<string>;
  budgetUsd: number;
  maxTurns: number;
  /** Plain label for messages. */
  label: string;
  /** The command to run by hand when the runner is unavailable. */
  handCommand: (job: string) => string;
}

/**
 * Files whose content a run must never see: the compensation file, the answer bank (its `comp: true` entry), the rendered
 * answers (`jf bank render` writes the comp guidance into profile/application-answers.md, which `jf bank` keeps in step with the
 * bank) and the private answers file that holds the `comp: true` figure (`<config>/jf-local/private-answers.yaml`, outside the
 * repository; the deny on the config folder covers it too, this names it under every spelling and for the shell readers).
 * docs/decisions-pending.md records the choice to keep rendering the answers file and deny it here instead.
 */
export const SENSITIVE_FILE_NAMES: readonly string[] = ["private-comp.md", "answer-bank.yaml", "application-answers.md", "private-answers.yaml"];

const capitalise = (word: string): string => (word === "" ? word : word[0].toUpperCase() + word.slice(1));

/**
 * The spellings of a file name a case-insensitive disk would open: as written, all lower, ALL UPPER, Capitalised, Title-Case by
 * hyphen, each with the extension as written, upper-cased or Capitalised. Rule patterns are case-sensitive, so each one is listed.
 */
export function caseVariants(name: string): string[] {
  const dot = name.lastIndexOf(".");
  const [stemPart, ext] = dot < 0 ? [name, ""] : [name.slice(0, dot), name.slice(dot)];
  const stems = [stemPart, stemPart.toLowerCase(), stemPart.toUpperCase(), capitalise(stemPart.toLowerCase()), stemPart.toLowerCase().split("-").map(capitalise).join("-")];
  const exts = [ext, ext.toLowerCase(), ext.toUpperCase(), ext === "" ? "" : `.${capitalise(ext.slice(1).toLowerCase())}`];
  return [...new Set(stems.flatMap((base) => exts.map((suffix) => base + suffix)))];
}

const stem = (name: string): string => name.replace(/\.[^.]*$/, "");

/** The files that configure and enforce a headless run. */
const RUNNER_OWN_FILES: readonly string[] = ["runner-settings.json", "runner_bash_guard.py", "runner_find_guard.py", "runner_form_plan_guard.py", "runner_apply_guard.py"];

/**
 * Whole MCP servers a headless run never has, denied by server prefix (a rule that names a server covers every tool it has now or
 * gains later). Gmail is not here: a check-email run has four of its tools. The servers a session listed on 2026-10-25; one that is
 * not named is still refused, because a headless run is never asked (`dontAsk`) and allows only what its list names.
 */
export const DENIED_MCP_SERVERS: readonly string[] = [
  "mcp__claude-in-chrome", "mcp__plugin_ecc_chrome-devtools", "mcp__claude_ai_Google_Drive", "mcp__claude_ai_Google_Calendar",
  "mcp__claude_ai_Claude_Docs", "mcp__plugin_imessage_imessage", "mcp__claude_ai_Expedia", "mcp__claude_ai_Linear", "mcp__claude_ai_Sentry", "mcp__claude_ai_Wealthfront",
  "mcp__claude_ai_Google_Sheets", "mcp__claude_ai_Google_Docs", "mcp__claude_ai_Zillow",
  "mcp__plugin_context7_context7", "mcp__plugin_data_definite", "mcp__plugin_data_hex", "mcp__plugin_design_intercom", "mcp__plugin_engineering_datadog",
  "mcp__plugin_engineering_linear", "mcp__plugin_enterprise-search_guru", "mcp__plugin_legal_docusign", "mcp__plugin_legal_egnyte", "mcp__plugin_marketing_ahrefs",
  "mcp__plugin_marketing_amplitude", "mcp__plugin_marketing_amplitude-eu", "mcp__plugin_marketing_canva", "mcp__plugin_marketing_figma", "mcp__plugin_marketing_klaviyo",
  "mcp__plugin_marketing_similarweb", "mcp__plugin_marketing_supermetrics", "mcp__plugin_operations_atlassian", "mcp__plugin_operations_notion", "mcp__plugin_operations_slack",
  "mcp__plugin_pdf-viewer_pdf", "mcp__plugin_product-management_clickup", "mcp__plugin_product-management_fireflies", "mcp__plugin_product-management_monday",
  "mcp__plugin_product-management_pendo", "mcp__plugin_product-management_similarweb", "mcp__plugin_vercel_vercel", "mcp__savvy-progress", "mcp__session-compass",
];

/**
 * Tool families that are never available to a headless run, whatever the kind. A deny rule beats an allow rule, so
 * these also cap every per-kind list: the `jf` subcommands that mint or revoke links, change status, touch the bank,
 * the Gmail cutoff, the export or the local manager are not reachable even if an allow pattern were widened.
 */
export const ALWAYS_DENIED: readonly string[] = [
  "Bash(git *)",
  "Edit(.git/**)", "Write(.git/**)",
  "Edit(.claude/**)", "Write(.claude/**)",
  // The skills (apply hard rules, the pay floors, the token rule) live in .agents/skills, and .cursor/skills links to them.
  "Edit(.agents/**)", "Write(.agents/**)", "Edit(.cursor/**)", "Write(.cursor/**)",
  "Edit(jobfinder/**)", "Write(jobfinder/**)",
  "Edit(tracker/links.yaml)", "Write(tracker/links.yaml)",
  // The per-person config the engine trusts: who the owner is, the current-employer block the hook loads, and their own rules.
  "Edit(profile/owner.yaml)", "Write(profile/owner.yaml)", "Edit(profile/employer.json)", "Write(profile/employer.json)",
  "Edit(profile/rules.md)", "Write(profile/rules.md)",
  "Read(profile/answer-bank.yaml)",
  // The disk is case-insensitive and the rules are not: every sensitive name is denied under its case variants too.
  ...new Set(SENSITIVE_FILE_NAMES.flatMap((name) => caseVariants(name).flatMap((variant) => [`Read(**/${variant})`, `Bash(*${stem(variant)}*)`]))),
  // The runner's own settings file and its hook script: a run learns nothing from them and has no reason to read what judges it. The command file of each kind stays readable by an exact allow.
  ...RUNNER_OWN_FILES.flatMap((name) => caseVariants(name).map((variant) => `Read(**/${variant})`)),
  // Defence in depth: the run's Read allow is a list of exact files (checklist 14.24), so these deny rules are not what keeps a
  // mixed-case spelling out. Outside the repository: keys, the CLI's own config and credentials, and user config.
  "Read(~/.ssh/**)", "Read(~/.claude*)", "Read(~/.claude/**)", "Read(~/.config/**)",
  "Bash(gh *)", "Bash(curl *)", "Bash(python *)", "Bash(uv run python*)",
  "Bash(uv run jf link*)", "Bash(uv run jf local*)", "Bash(uv run jf bank*)", "Bash(uv run jf state*)",
  "Bash(uv run jf export*)", "Bash(uv run jf set-status*)",
  "WebFetch",
  "WebSearch",
  "mcp__claude_ai_Gmail__send*",
  "mcp__claude_ai_Gmail__send_message",
  "mcp__claude_ai_Gmail__reply",
  "mcp__claude_ai_Gmail__forward",
  "mcp__claude_ai_Gmail__trash_message",
  "mcp__claude_ai_Gmail__trash_thread",
  "mcp__claude_ai_Gmail__mark_message_spam",
  "mcp__claude_ai_Gmail__mark_thread_spam",
  "mcp__plugin_imessage_imessage__reply",
  ...DENIED_MCP_SERVERS,
];

/** A permission-rule path for something under the repository: a leading `//` is Claude Code's spelling of an absolute path. */
export const repoRule = (repo: string, relative: string): string => `/${path.posix.join(repo, relative)}`;

/**
 * Read is an allowlist of exact files, never a folder. A deny list cannot be complete: the disk is case-insensitive (APFS) and the
 * rules are not, so `aNsWeR-bAnK.yaml` opens the answer bank and matches no deny rule. A path that no allow rule names is refused,
 * whatever its spelling. Glob and Grep are not offered: no rule scopes them to a path, and every input is a named path.
 */
export const readFileTool = (repo: string, relative: string): string => `Read(${repoRule(repo, relative)})`;

/** The command a run follows: read to follow its steps if the model asks for it (the CLI expands it into the prompt itself). */
export const commandReadRelative = (command: string): string => `.claude/commands/${command}.md`;

export const slotNames = (prefix: string, count: number): string[] => Array.from({ length: count }, (_, i) => `${prefix}-${i + 1}.txt`);

export const DRAFT_TOOL = "mcp__claude_ai_Gmail__create_draft";
export const SEARCH_TOOL = "mcp__claude_ai_Gmail__search_threads";

/** The only Gmail tools a check-email run has. A search and a draft go through the hook; the other two only read. */
export const GMAIL_ALLOWED_TOOLS: readonly string[] = [SEARCH_TOOL, "mcp__claude_ai_Gmail__get_thread", "mcp__claude_ai_Gmail__get_message", DRAFT_TOOL];
/**
 * Every other tool of the Gmail connector (the list in a Claude session, 2026-10-25), denied for every run kind. Not needed for
 * safety (dontAsk refuses what is not allowed) but a new allow rule can then never admit one by mistake.
 */
export const GMAIL_OTHER_TOOLS: readonly string[] = [
  "apply_sensitive_message_label", "apply_sensitive_thread_label", "create_label", "delete_draft", "delete_label", "get_draft", "label_message", "label_thread",
  "list_drafts", "list_labels", "unlabel_message", "unlabel_thread", "unmark_message_spam", "unmark_thread_spam", "untrash_message", "untrash_thread",
  "update_draft", "update_label", "update_message_labels",
].map((name) => `mcp__claude_ai_Gmail__${name}`);

/**
 * The Write tool is allowed through `Edit(path)` rules: the CLI checks file permissions against `Edit(path)` and `Read(path)` rules only
 * and "doesn't match a read, search, or edit against" a path-scoped `Write(...)` rule, while "`Edit` rules apply to all built-in tools
 * that edit files" (code.claude.com/docs/en/permissions). A path-scoped Write rule is therefore inert, and is not emitted here. These
 * kinds are still offered `Write` and not `Edit` (`--tools`), and the hook (find-jobs, and check-email's Write) judges each call's path itself.
 */
export const scratchEditRule = (repo: string, relative: string): string => `Edit(${repoRule(repo, relative)})`;
