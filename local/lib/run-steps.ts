/**
 * One headless run's stream events become short, masked step labels for the run panel. Pure: no process, no file.
 *
 * A label is chosen from a fixed table. The only variable parts are a tool name the run is allowed to have, a file name from a fixed
 * set, a plain public host and a `jf` subcommand from a fixed list; each is checked before it is used and falls back to a generic
 * word. Assistant text, thinking, tool inputs beyond those derived parts and tool results are never copied into a label, so mail,
 * posting and page text, model prose, tokens, absolute paths and money cannot reach one.
 */
import { maskOutput } from "./jf";
import { ANSWER_SLOTS, HEADLESS_FIND_MODES, KINDS, TAILOR_DRAFT_FILES, type RunKind } from "./runner-config";

export type StepKind = "start" | "tool" | "refused" | "marker";
/** `at` is whole seconds since the run started. */
export interface RunStep { at: number; kind: StepKind; label: string }
export interface StepContext { kind: RunKind; mode: string | null; budgetUsd: number; allowedTools: readonly string[] }
export interface Stepper { push(event: unknown, at: number): RunStep[] }
export interface StepLog { steps: RunStep[]; dropped: number }

export const MAX_STEPS = 200;
/** How many tool uses the stepper remembers, to name the tool of a refused result by its id. */
const REMEMBERED_TOOL_IDS = 64;
const MAX_ID_CHARS = 200;

const KIND_LABELS: Readonly<Record<RunKind, string>> = {
  tailor: "Generate documents",
  "check-email": "Check email",
  "find-jobs": "Find jobs",
  doctor: "Doctor check",
  answer: "Draft an answer",
  "form-plan": "Plan a form",
  apply: "Apply with Claude",
};

const GENERIC_TOOL = "a tool";
const CHROME_PREFIX = "mcp__claude-in-chrome__";
const GMAIL_PREFIX = "mcp__claude_ai_Gmail__";
const GMAIL_LABELS: ReadonlyMap<string, string> = new Map([
  ["search_threads", "searched mail"],
  ["get_thread", "read a mail thread"],
  ["get_message", "read a message"],
  ["create_draft", "drafted a reply"],
]);
/** Tools with a label of their own, whatever the run's allow list says. */
const BUILTIN_NAMES: ReadonlySet<string> = new Set(["Read", "Write", "Edit", "Bash", "WebSearch", "WebFetch", "Agent"]);
const SAFE_TOOL_NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

const JF_WORDS: ReadonlySet<string> = new Set([
  "validate", "index", "tailor-guard", "update", "email-seeds", "add-message", "guard", "set-status", "add-contact", "fetch-ats", "gmail-query", "linkedin-ids", "answer-guard", "form-plan", "apply-run",
]);
const CANDIDATE_WORDS: ReadonlySet<string> = new Set(["add", "score", "suggest-link", "suggest-links"]);
const JF_PREFIX = "uv run jf ";
/** Anything a shell reads as more than words: a command holding one is not "a jf command" whatever it starts with. */
const SHELL_SYNTAX = /[;&|<>`$(){}\\'"*?!#~\n\r\t]/;

/**
 * A host is shown only when it is a plain site name and cannot carry a sentence: lower-case letters, digits and hyphens between dots, at least
 * one dot, a letters-only last label of 2 to 24, every label at most 24 characters and 2 hyphens, the whole name at most 60. A model-chosen
 * name such as `my-salary-is-250k.example.com` also fails on its digits next to a unit (`250k`) or a run of 4 digits. Real ATS names pass
 * (`boards.greenhouse.io`, `wd103.myworkdayjobs.com`, `job-boards.eu.greenhouse.io`); anything else is "fetched a page".
 */
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?$/;
const HOST_TLD = /^[a-z]{2,24}$/;
const MAX_HOST_CHARS = 60;
const MAX_LABEL_HYPHENS = 2;
const MONEY_LIKE_LABEL = /\d{4}|\d[km](?:$|-)/;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export function isResultEvent(event: unknown): event is Record<string, unknown> {
  return isRecord(event) && event.type === "result";
}

/** A new log with the newest `MAX_STEPS` steps; the older ones are counted in `dropped`. */
export function appendSteps(log: StepLog, more: readonly RunStep[]): StepLog {
  const all = [...log.steps, ...more];
  const overflow = Math.max(0, all.length - MAX_STEPS);
  return { steps: overflow === 0 ? all : all.slice(overflow), dropped: log.dropped + overflow };
}

const ruleName = (rule: string): string => {
  const open = rule.indexOf("(");
  return open < 0 ? rule : rule.slice(0, open);
};

const budgetText = (budgetUsd: number): string => {
  if (!Number.isFinite(budgetUsd) || budgetUsd < 0) return "0";
  return Number.isInteger(budgetUsd) ? String(budgetUsd) : budgetUsd.toFixed(2);
};

const startLabel = (ctx: StepContext): string => {
  const mode = ctx.mode !== null && (HEADLESS_FIND_MODES as readonly string[]).includes(ctx.mode) ? `, ${ctx.mode}` : "";
  return `started (${KIND_LABELS[ctx.kind]}${mode}, budget $${budgetText(ctx.budgetUsd)})`;
};

/** The file names a run's step may show: its own scratch and draft files, by exact basename. */
function shownFileNames(ctx: StepContext): ReadonlySet<string> {
  const numbered = (prefix: string, count: number, ext: string): string[] => Array.from({ length: count }, (_, i) => `${prefix}-${i + 1}.${ext}`);
  return new Set([
    ...numbered("posting", 25, "json"), ...numbered("mail", 10, "txt"), ...numbered("inbox", 10, "txt"), ...numbered("draft", 3, "txt"),
    ...numbered("request", ANSWER_SLOTS, "json"), ...numbered("draft", ANSWER_SLOTS, "md"), ...numbered("draft", ANSWER_SLOTS, "claims.yaml"),
    ...numbered("form", 10, "json"), ...numbered("ask", 20, "json"), "pending.json",
    "link.txt", "links.json", "request.json", "hint.json", "bank-index.json", "values.json", "plan.json", ...TAILOR_DRAFT_FILES, `${KINDS[ctx.kind].command}.md`,
  ]);
}

/** `host` only when it is a plain public name (the shape the find hook accepts) that survives masking unchanged; else null. */
function plainHost(url: unknown): string | null {
  if (typeof url !== "string") return null;
  const match = /^https?:\/\/([^/?#]*)/.exec(url);
  if (match === null) return null;
  const host = match[1];
  if (host === "" || host.length > MAX_HOST_CHARS) return null;
  const labels = host.split(".");
  if (labels.length < 2 || !labels.every((label) => HOST_LABEL.test(label)) || !HOST_TLD.test(labels[labels.length - 1])) return null;
  if (labels.some((label) => label.split("-").length - 1 > MAX_LABEL_HYPHENS || MONEY_LIKE_LABEL.test(label))) return null;
  const label = `fetched ${host}`;
  return maskOutput(label) === label ? host : null;
}

/** How the CLI words a call that a permission rule or a hook turned down (`dontAsk` has no prompt) and our own hook's reason prefix. */
const DENIAL_PATTERNS: readonly RegExp[] = [
  /permission to use \S+ has been denied/i, /haven't granted it yet/i, /\bhook\b[^.]{0,60}\b(?:denied|blocked|blocking)\b/i, /\b(?:denied|blocked) by[^.]{0,40}\bhook\b/i,
  /runner_bash_guard:/, /\bdeny rule\b/i,
];
const MAX_DENIAL_SCAN_CHARS = 600;

/** True when a tool_result's content (a string, or text blocks) reads as a permission or hook denial. Read to choose a label only, never copied. */
function isPermissionDenial(content: unknown): boolean {
  const text = typeof content === "string"
    ? content
    : Array.isArray(content) ? content.map((part) => (isRecord(part) && typeof part.text === "string" ? part.text : "")).join(" ") : "";
  const head = text.slice(0, MAX_DENIAL_SCAN_CHARS);
  return DENIAL_PATTERNS.some((pattern) => pattern.test(head));
}

function jfLabel(command: unknown): string {
  if (typeof command !== "string" || !command.startsWith(JF_PREFIX) || SHELL_SYNTAX.test(command)) return "ran a command";
  const [first, second] = command.slice(JF_PREFIX.length).split(/\s+/);
  if (first === "candidates") return second !== undefined && CANDIDATE_WORDS.has(second) ? `ran jf candidates ${second}` : "ran a command";
  return JF_WORDS.has(first) ? `ran jf ${first}` : "ran a command";
}

/** The tool's name as it may appear in a label ("used <name>", "refused: <name>"), or the generic word. */
function shownToolName(name: string, allowed: ReadonlySet<string>): string {
  if (BUILTIN_NAMES.has(name)) return name;
  if (name.startsWith(CHROME_PREFIX)) return "the browser";
  if (name.startsWith(GMAIL_PREFIX) && GMAIL_LABELS.has(name.slice(GMAIL_PREFIX.length))) return name.slice(GMAIL_PREFIX.length);
  if (allowed.has(name) && SAFE_TOOL_NAME.test(name) && maskOutput(name) === name) return name;
  return GENERIC_TOOL;
}

function fileLabel(verb: "read" | "wrote" | "edited", input: unknown, names: ReadonlySet<string>): string {
  const file = isRecord(input) ? input.file_path : undefined;
  const base = typeof file === "string" ? file.slice(file.lastIndexOf("/") + 1) : "";
  return names.has(base) ? `${verb} ${base}` : `${verb} a file`;
}

function toolLabel(name: string, input: unknown, ctx: StepContext, names: ReadonlySet<string>, allowed: ReadonlySet<string>): string {
  switch (name) {
    case "WebSearch": return "web search";
    case "WebFetch": {
      // A host name is model-chosen text and no shape rule tells a site from a phrase, so a run that was never offered WebFetch (check-email, tailor,
      // alerts, boards and score, the kinds that hold mail or posting text) shows none, even if the model tried a fetch. The runs that do have it read public pages.
      const host = allowed.has("WebFetch") ? plainHost(isRecord(input) ? input.url : undefined) : null;
      return host === null ? "fetched a page" : `fetched ${host}`;
    }
    case "Read": return fileLabel("read", input, names);
    case "Write": return fileLabel("wrote", input, names);
    case "Edit": return fileLabel("edited", input, names);
    case "Bash": return jfLabel(isRecord(input) ? input.command : undefined);
    case "Agent": return "asked a reviewer";
    default: {
      if (name.startsWith(CHROME_PREFIX)) return "Working on the form"; // an input can hold an answer, an address or page text: none of it is shown
      if (name.startsWith(GMAIL_PREFIX)) {
        const gmail = GMAIL_LABELS.get(name.slice(GMAIL_PREFIX.length));
        if (gmail !== undefined) return gmail;
      }
      const shown = shownToolName(name, allowed);
      return shown === GENERIC_TOOL ? "used a tool" : `used ${shown}`;
    }
  }
}

export function createStepper(ctx: StepContext): Stepper {
  const names = shownFileNames(ctx);
  const allowed: ReadonlySet<string> = new Set(ctx.allowedTools.map(ruleName));
  const toolById = new Map<string, string>(); // tool_use id -> the name that may be shown

  const remember = (id: unknown, shown: string): void => {
    if (typeof id !== "string" || id.length === 0 || id.length > MAX_ID_CHARS) return;
    toolById.delete(id);
    toolById.set(id, shown);
    while (toolById.size > REMEMBERED_TOOL_IDS) {
      const oldest = toolById.keys().next();
      if (oldest.done === true) break;
      toolById.delete(oldest.value);
    }
  };

  const contentOf = (event: Record<string, unknown>): unknown[] => {
    const message = event.message;
    return isRecord(message) && Array.isArray(message.content) ? message.content : [];
  };

  return {
    push(event: unknown, at: number): RunStep[] {
      if (!isRecord(event)) return [];
      const seconds = Number.isFinite(at) ? Math.max(0, Math.floor(at)) : 0;
      const step = (kind: StepKind, label: string): RunStep => ({ at: seconds, kind, label });
      if (event.type === "system") return event.subtype === "init" ? [step("start", startLabel(ctx))] : [];
      if (event.type === "assistant") {
        const steps: RunStep[] = [];
        for (const block of contentOf(event)) {
          if (!isRecord(block) || block.type !== "tool_use" || typeof block.name !== "string") continue;
          remember(block.id, shownToolName(block.name, allowed));
          steps.push(step("tool", toolLabel(block.name, block.input, ctx, names, allowed)));
        }
        return steps;
      }
      if (event.type === "user") {
        const steps: RunStep[] = [];
        for (const block of contentOf(event)) {
          if (!isRecord(block) || block.type !== "tool_result" || block.is_error !== true) continue;
          const id = block.tool_use_id;
          const shown = typeof id === "string" ? toolById.get(id) ?? GENERIC_TOOL : GENERIC_TOOL;
          // The result text only chooses between two fixed labels; none of it is copied.
          steps.push(isPermissionDenial(block.content) ? step("refused", `refused: ${shown}`) : step("tool", `step failed: ${shown}`));
        }
        return steps;
      }
      return [];
    },
  };
}
