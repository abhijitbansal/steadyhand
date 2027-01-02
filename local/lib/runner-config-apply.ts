/** The apply run's fixed lists: its numbers, browser tools, files and extra denies. Like runner.ts and runner-config.ts it needs code-owner review. */
import { commandReadRelative, readFileTool, repoRule, type RunOptions, scratchEditRule } from "./runner-config-base";

/**
 * Apply. One application form filled in Chrome: the only kind with a browser. Its prompt is the command, the job and the run number; the form's address comes from
 * `jf apply-run form` and nothing of the form is in the prompt, argv or environment. It has the ten browser tools below, three `jf apply-run` commands, Read of its command,
 * five form skills, the posting, its run folder and the files it uploads, and Write (allowed as `Edit(//...)` rules, see `scratchEditRule`) of its twenty question files.
 * It never sees a pay figure or a legal answer: `jf` gives a value only for a `fill` question. What the browser may do right now is the hook's to say
 * (scripts/hooks/runner_apply_guard.py, which repeats the files and tools; runner-apply-config.test.ts compares them): this list is the outer limit.
 */
export const APPLY_SLOTS = 99;
/** Most of it is waiting: one wait is nine minutes, all of them sixty at most, and the filling comes on top. */
export const APPLY_TIMEOUT_MS = 90 * 60_000;
/** The statuses a job may be in (`STATUSES` in jobfinder/applyrun.py). */
export const APPLY_JOB_STATUSES: readonly string[] = ["tailored"];
/** Both Bash limits of the child: `ask` and `wait` hold one shell call for nine minutes, and the CLI's own default is two. */
export const APPLY_BASH_TIMEOUT_MS = 600_000;

export const CHROME_SERVER = "mcp__claude-in-chrome";
const chromeTool = (name: string): string => `${CHROME_SERVER}__${name}`;
export const APPLY_CHROME_TOOLS: readonly string[] = [
  "tabs_context_mcp", "tabs_create_mcp", "navigate", "read_page", "get_page_text", "find", "computer", "form_input", "file_upload", "browser_batch",
].map(chromeTool);
/** Every other tool of the Claude extension, by name: the server's own deny is off for this kind. One that is not named here is still refused (`dontAsk`, and the hook). */
const CHROME_DENIES: readonly string[] = [
  "javascript_tool", "gif_creator", "upload_image", "tabs_close_mcp", "resize_window", "read_console_messages", "read_network_requests", "list_connected_browsers", "select_browser", "switch_browser",
  "shortcuts_list", "shortcuts_execute", "update_plan",
].map(chromeTool);

/** The form skills a run may read (`SKILLS` in the hook). */
const APPLY_SKILLS: readonly string[] = ["jf-ats-ashby", "jf-ats-greenhouse", "jf-ats-workday", "jf-ats-new-or-custom", "jf-chrome-form-widgets"];
const MAX_PAGES = 10;
const MAX_ASKS = 20;

/** A released file by its name in the job folder: the owner's resume or cover letter as Approve named it. Nothing in it can change what a permission rule means. */
const RELEASED_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}\.(?:pdf|txt)$/;

/** Why these options cannot start an apply run, or null. */
export function applyOptionsProblem({ apply, applyFiles }: RunOptions): string | null {
  if (typeof apply !== "number" || !Number.isInteger(apply) || apply < 1 || apply > APPLY_SLOTS) return `an apply run needs a run number from 1 to ${APPLY_SLOTS}`;
  const named = Array.isArray(applyFiles) && applyFiles.length >= 1 && applyFiles.length <= 2 && applyFiles.every((name) => typeof name === "string" && RELEASED_FILE.test(name));
  return named ? null : "an apply run needs its one or two released files, each by its plain name";
}

export function applyNumber(options: RunOptions | undefined): number {
  const problem = applyOptionsProblem(options ?? {});
  if (problem !== null) throw new Error(problem);
  return (options as { apply: number }).apply;
}

const applyFolder = (job: string, n: number): string => `tracker/jobs/${job}/apply-runs/${n}`;
const askFiles = (job: string, n: number): string[] => Array.from({ length: MAX_ASKS }, (_, i) => `${applyFolder(job, n)}/ask-${i + 1}.json`);

/** The whole allow list of one run. */
export function applyTools(job: string, repo: string, options: RunOptions | undefined): string[] {
  const n = applyNumber(options);
  const reads = [
    commandReadRelative("jf-apply-headless"), ...APPLY_SKILLS.map((name) => `.agents/skills/${name}/SKILL.md`), `tracker/jobs/${job}/jd.md`,
    ...Array.from({ length: MAX_PAGES }, (_, i) => `${applyFolder(job, n)}/form-${i + 1}.json`), `${applyFolder(job, n)}/pending.json`, ...askFiles(job, n),
    ...(options?.applyFiles ?? []).map((name) => `tracker/jobs/${job}/${name}`),
  ];
  return [
    ...reads.map((relative) => readFileTool(repo, relative)), ...askFiles(job, n).map((relative) => scratchEditRule(repo, relative)),
    ...["form", "ask", "wait"].map((sub) => `Bash(uv run jf apply-run ${sub} ${job} ${n})`), "ToolSearch", ...APPLY_CHROME_TOOLS,
  ];
}

/** What an apply run never runs or writes: the manager's side of `jf apply-run` (one rule each: a deny beats an allow), the other runs' commands, and the files `jf` or the applicant wrote. */
export function applyDenies(job: string, repo: string, options: RunOptions): string[] {
  const folder = applyFolder(job, applyNumber(options));
  const commands = [...["new", "request", "answer", "status", "set-state", "clear"].map((sub) => `Bash(uv run jf apply-run ${sub}*)`), "Bash(uv run jf form-plan*)", "Bash(uv run jf answer-*)", "Bash(uv run jf apply-record*)"];
  const files = [`tracker/jobs/${job}/job.md`, `tracker/jobs/${job}/jd.md`, `tracker/jobs/${job}/messages/**`, `${folder}/form-*.json`, `${folder}/pending.json`]
    .flatMap((file) => [`Write(${repoRule(repo, file)})`, `Edit(${repoRule(repo, file)})`]);
  return [...CHROME_DENIES, ...commands, ...files];
}

/** The rules of AGENTS.md that bind a run with a browser, word for word, on top of the ones every run carries. */
export const APPLY_RULES_FROM_AGENTS_MD: readonly string[] = [
  "Never click LinkedIn Easy Apply, Connect, Message, or Follow.",
  "Four kinds of legal answer may be saved in the bank as `always-ask` and selected by the agent only in a live session, after it shows the applicant that form's exact wording with the answer and they say yes for that form: a truthfulness certification, criminal history, the I-9 statement and the at-will statement. A headless run never selects them.",
  "Terms, SMS opt-ins, conflict-of-interest, AI-use, employment-agreement and post-employment questions, and passwords stay the applicant's.",
  "An Apply run attaches only that job's own resume PDF and cover letter, and the applicant's Apply press is their yes to it.",
];
