import { stat } from "node:fs/promises";
import path from "node:path";
import { localConfig } from "./config";
import { getData, resetDataCache } from "./data";
import { resetGitStatusCache } from "./git-status-cache";
import { PRESET_STATUSES } from "./dismiss-presets";
import { maskOutput, runJf, safeStderr, type JfVia } from "./jf";
import { withoutTokenParams } from "./link-tokens";
import { sharedState } from "./shared-state";

export type Enums = {
  statuses: readonly string[];
  channels: readonly string[];
  apply_methods: readonly string[];
};

export type ActionRequest =
  /** `note` is one optional line kept in the job's history with the move. */
  | { action: "set-status"; job: string; status: string; applyMethod?: string; note?: string }
  | { action: "update-next-action"; job: string; nextAction: string; due: string }
  /** Records a follow-up and sets the next reminder date. The reminder text stays as stored: `jf followed-up` keeps it, and only update-next-action changes it. */
  | { action: "mark-followed-up"; job: string; due: string; note?: string }
  | { action: "dismiss"; job: string; reason: string }
  | { action: "snooze"; job: string; to: string; reason?: string }
  /** The Dismiss form's "Also mark as ...": `jf dismiss`, then `jf set-status` with the reason as its note. `status` is one a preset offers (ghosted, rejected, withdrawn). */
  | { action: "dismiss-and-set-status"; job: string; reason: string; status: string }
  /** `ref` is the entry's stored position in the job's history (what `jf local-data` calls `index`), never an array position. */
  | { action: "undo-history"; job: string; ref: number }
  /** A comment on the job, several lines allowed; it reaches `jf comment` on stdin. */
  | { action: "add-comment"; job: string; note: string }
  | { action: "add-message"; job: string; direction: string; channel: string; counterpart: string; subject: string; body: string; date: string }
  | { action: "bind-apply-url"; job: string; url: string; source?: BindSource }
  /** Copies the stored `apply_url_suggested` into the application link and clears it. The request names the job only: the link is read on the server. */
  | { action: "confirm-suggested-link"; job: string }
  /** "Approve documents": the alias is always the job's company, set on the server; a value sent by a page is ignored. */
  | { action: "tailor-finalize"; job: string; alias?: string };

/** A request after the server has looked up what the page may not choose: `suggested` exists only past that lookup. */
export type ResolvedRequest = { action: "confirm-suggested-link"; job: string; suggested: string };

/** Why a queued write was not run after all: decided inside the queue, so it reflects the tracker as it is when the write's turn comes. */
export type ActionRefusal = { status: number; code: string; error: string };
export type ActionCheck = () => Promise<ActionRefusal | null>;
/**
 * `indexFailed`: the write succeeded and `jf index` did not (ok is false). `refusal`: the check refused it; nothing ran.
 * `partial`: dismiss-and-set-status dismissed the reminder and then could not move the status.
 */
export type ActionResult = { ok: boolean; lines: string[]; validate: number; indexFailed?: true; refusal?: ActionRefusal; partial?: true };

/** A request that failed validation. The message is safe to show: it names the field, never the value. */
export class ActionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ActionError";
  }
}

/** The words the manager's own door (the UI action route) may record as a link's origin; `jf` stamps "owner" itself when none is sent. */
export const BIND_SOURCES = ["owner"] as const;
/** The extension's routes may also say "extension"; only they can, because the UI route is built with `via: "manager"`. */
export const PANEL_BIND_SOURCES = ["owner", "extension"] as const;
export type BindSource = (typeof PANEL_BIND_SOURCES)[number];

export const JOB_REF = /^\d{4}-\d{2}-\d{2}-[a-z0-9-]{1,120}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DIRECTIONS = ["in", "out"] as const;
const MAX_TEXT = 20_000;
const MAX_URL = 2_048;
const NOT_RUN = -1;
// Control characters (incl. tab, ESC, U+0085), Unicode line/paragraph separators and bidi overrides/isolates.
export const NOT_SINGLE_LINE = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;
const MAX_LINES = 5;
// Approve documents prints its notes first and then four result lines, a git line and the problem count.
const MAX_FINALIZE_LINES = 12;
const MAX_LINE = 300;
const MAX_REASON = 300;
/** Mirrors `MAX_COMMENT` in jobfinder/history.py. */
export const MAX_COMMENT = 2000;

type Fields = Record<string, unknown>;

function text(value: unknown, field: string, opts: { singleLine?: boolean; required?: boolean } = {}): string {
  if (typeof value !== "string") throw new ActionError(`${field} must be text`);
  if (value.length > MAX_TEXT) throw new ActionError(`${field} is too long`);
  if (value.includes("\0")) throw new ActionError(`${field} contains an invalid character`);
  if (opts.singleLine && NOT_SINGLE_LINE.test(value)) throw new ActionError(`${field} must be a single line of plain text`);
  if (opts.required && value.trim() === "") throw new ActionError(`${field} is required`);
  return value;
}

function member(value: unknown, allowed: readonly string[], field: string): string {
  if (typeof value !== "string" || !allowed.includes(value)) throw new ActionError(`${field} is not an allowed value`);
  return value;
}

function jobRef(value: unknown): string {
  if (typeof value !== "string" || !JOB_REF.test(value)) throw new ActionError("job is not a valid job reference");
  return value;
}

function isoDate(value: unknown, field: string): string {
  if (typeof value !== "string" || !ISO_DATE.test(value)) throw new ActionError(`${field} must be an ISO date`);
  const [y, m, d] = value.split("-").map(Number);
  const real = new Date(Date.UTC(y, m - 1, d));
  if (real.getUTCFullYear() !== y || real.getUTCMonth() !== m - 1 || real.getUTCDate() !== d) throw new ActionError(`${field} is not a real date`);
  return value;
}

export function httpUrl(value: unknown, maxLength: number = MAX_URL): string {
  if (typeof value !== "string" || value.length > maxLength || /[\0\s]/.test(value)) throw new ActionError("url is not valid");
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ActionError("url is not valid");
  }
  if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || parsed.hostname === "") throw new ActionError("url must be http or https");
  // apply_url lands in a committed job.md: never carry credentials.
  if (parsed.username !== "" || parsed.password !== "") throw new ActionError("url must not contain credentials");
  return parsed.href;
}

// `--flag=value` keeps a value that starts with "-" from being read as another flag.
const eq = (flag: string, value: string) => `${flag}=${value}`;

/** An optional one-line note or reason: absent or blank is left out of the command. */
function optionalLine(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  const line = text(value, field, { singleLine: true });
  if (line.length > MAX_REASON) throw new ActionError(`${field} is too long`);
  return line.trim() === "" ? null : line.trim();
}

function requiredLine(value: unknown, field: string): string {
  const line = optionalLine(value, field);
  if (line === null) throw new ActionError(`${field} is required`);
  return line;
}

function storedIndex(value: unknown): string {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new ActionError("ref must be a whole number, the entry's position in the history");
  return String(value);
}

function nextActionArgs(job: string, f: Fields): string[] {
  const nextAction = text(f.nextAction, "nextAction", { singleLine: true, required: true });
  return ["update", job, eq("--next-action", nextAction), eq("--due", isoDate(f.due, "due"))];
}

/**
 * Validate one browser/extension request and map it to `jf` argv. Input is untrusted JSON despite the type.
 * Returns argv (never a shell string); free text for a message body travels on stdin, not in argv.
 */
export function buildArgs(req: ActionRequest | ResolvedRequest, enums: Enums, via: JfVia = "manager"): { args: string[]; stdin?: string } {
  if (typeof req !== "object" || req === null || Array.isArray(req)) throw new ActionError("request must be an object");
  const f = req as Fields;
  const job = jobRef(f.job);
  switch (f.action) {
    case "set-status": {
      const args = ["set-status", job, member(f.status, enums.statuses, "status")];
      if (f.applyMethod !== undefined) args.push("--field", `apply_method=${member(f.applyMethod, enums.apply_methods, "applyMethod")}`);
      const note = optionalLine(f.note, "note");
      if (note !== null) args.push(eq("--note", note));
      return { args };
    }
    case "update-next-action":
      return { args: nextActionArgs(job, f) };
    case "mark-followed-up": {
      const note = optionalLine(f.note, "note");
      return { args: ["followed-up", job, "--next-due", isoDate(f.due, "due"), ...(note === null ? [] : [eq("--note", note)])] };
    }
    case "dismiss":
      return { args: ["dismiss", job, eq("--reason", requiredLine(f.reason, "reason"))] };
    case "snooze": {
      const reason = optionalLine(f.reason, "reason");
      return { args: ["snooze", job, "--to", isoDate(f.to, "to"), ...(reason === null ? [] : [eq("--reason", reason)])] };
    }
    case "undo-history":
      return { args: ["undo", job, storedIndex(f.ref)] };
    case "add-comment": {
      const note = text(f.note, "note", { required: true });
      if (note.length > MAX_COMMENT) throw new ActionError("note is too long");
      return { args: ["comment", job, "--note-file", "-"], stdin: note };
    }
    case "add-message": {
      const body = text(f.body, "body");
      const args = [
        "add-message", job,
        "--direction", member(f.direction, DIRECTIONS, "direction"),
        "--channel", member(f.channel, enums.channels, "channel"),
        "--date", isoDate(f.date, "date"),
        eq("--counterpart", text(f.counterpart, "counterpart", { singleLine: true, required: true })),
        eq("--subject", text(f.subject, "subject", { singleLine: true })),
        "--body-file", "-",
      ];
      return { args, stdin: body };
    }
    case "bind-apply-url": {
      const source = f.source === undefined ? undefined : member(f.source, via === "panel" ? PANEL_BIND_SOURCES : BIND_SOURCES, "source");
      const url = httpUrl(f.url);
      const args = ["update", job, "--field", `apply_url=${via === "panel" ? withoutTokenParams(url) : url}`];
      if (source !== undefined) args.push("--field", `apply_url_source=${source}`);
      return { args };
    }
    case "confirm-suggested-link": {
      // `suggested` is set by withServerSuggestion from the stored job, never taken from the page; here it is only validated.
      // https only, as `jf candidates accept` and `suggest-link` take it: an older http suggestion stays a suggestion; Change sets it by hand.
      const suggestedUrl = httpUrl(f.suggested);
      if (!suggestedUrl.startsWith("https://")) throw new ActionError("the suggested link is not an https address; use Change to set it yourself");
      return { args: ["update", job, "--field", `apply_url=${suggestedUrl}`, "--field", "apply_url_source=search", "--field", "apply_url_suggested="] };
    }
    case "tailor-finalize":
      return { args: ["tailor-finalize", job, eq("--alias", text(f.alias, "alias", { singleLine: true, required: true }))] };
    default:
      throw new ActionError("unknown action");
  }
}

let enumsPromise: Promise<Enums> | null = null;

async function fetchEnums(): Promise<Enums> {
  const res = await runJf(["local-data"]);
  if (res.code !== 0) throw new ActionError("could not load the allowed values from jf");
  try {
    const parsed = JSON.parse(res.stdout) as { enums?: Partial<Enums> };
    const { statuses, channels, apply_methods } = parsed.enums ?? {};
    if (!Array.isArray(statuses) || !Array.isArray(channels) || !Array.isArray(apply_methods)) throw new Error("shape");
    return { statuses, channels, apply_methods };
  } catch {
    throw new ActionError("could not load the allowed values from jf");
  }
}

/** Enums are fixed for the life of the process; a failed load is retried on the next request. */
export function loadEnums(): Promise<Enums> {
  enumsPromise ??= fetchEnums().catch((error) => {
    enumsPromise = null;
    throw error;
  });
  return enumsPromise;
}

/** Tests reset the cache between cases. */
export function resetEnumsCache(): void {
  enumsPromise = null;
}

const clip = (line: string) => line.trim().slice(0, MAX_LINE);
const outputLines = (stdout: string, limit: number = MAX_LINES) => stdout.split("\n").map(clip).filter(Boolean).slice(0, limit).map(maskOutput);
const lastLine = (stdout: string) => maskOutput(clip(stdout.trim().split("\n").at(-1) ?? ""));
const WARN_UNCHECKED = "write saved; validate/index did not run";

/**
 * jf resolves a job ref by substring when no folder matches exactly, which would write to a different job.
 * The API never reaches that fallback: the exact folder, with its job.md, must exist.
 */
export async function requireExactJob(job: string): Promise<void> {
  const file = path.join(localConfig().root, "tracker", "jobs", job, "job.md");
  const found = await stat(file).then((s) => s.isFile(), () => false);
  if (!found) throw new ActionError("job not found");
}

const FINALIZE_TIMEOUT_MS = 180_000;

/** Approve documents names the link and the PDF after the job's own company: the page cannot choose another alias. */
async function withServerAlias(req: ActionRequest): Promise<ActionRequest> {
  const f = (typeof req === "object" && req !== null ? req : {}) as Fields;
  if (f.action !== "tailor-finalize") return req;
  const job = jobRef(f.job);
  const found = (await getData()).jobs.find((j) => j.id === job);
  if (!found) throw new ActionError("job not found");
  return { action: "tailor-finalize", job, alias: found.company };
}

/** Confirm link copies the suggestion the tracker holds: anything the page sent for it is dropped. */
async function withServerSuggestion(req: ActionRequest): Promise<ActionRequest | ResolvedRequest> {
  const f = (typeof req === "object" && req !== null ? req : {}) as Fields;
  if (f.action !== "confirm-suggested-link") return req;
  const job = jobRef(f.job);
  const suggested = (await getData()).jobs.find((j) => j.id === job)?.apply_url_suggested;
  if (typeof suggested !== "string" || suggested === "") throw new ActionError("no suggested link");
  return { action: "confirm-suggested-link", job, suggested };
}

// One write at a time: two concurrent `jf` writes could interleave on the same job files and the index. The queue is
// process-wide state (not one per module copy), because the action route and the extension routes are separate bundles.
const writeQueue = sharedState("write-queue", () => ({ tail: Promise.resolve() as Promise<unknown> }));
export function serialized<T>(work: () => Promise<T>): Promise<T> {
  const next = writeQueue.tail.then(work, work);
  writeQueue.tail = next.catch(() => undefined);
  return next;
}

/**
 * After a tracker write the cached job data and the cached git status are stale. The data cache is keyed on file times, which
 * can tie within one clock tick, so a write drops both outright instead of waiting for that to change.
 */
export function invalidateTrackerCaches(): void {
  resetDataCache();
  resetGitStatusCache();
}

type WriteOptions = {
  stdin?: string; timeoutMs?: number; /** false: no `jf index` (a bank write touches no tracker file). */ index?: boolean; maxLines?: number;
  /** Runs once the write itself has landed (exit 0), before `validate`: a refused write never calls it. */ onWritten?: () => Promise<void>;
};

/**
 * jf validate's own words that hold no file content, so a page may show them whole. Other lines can quote what they failed on (a bank
 * line in a parser message, a `fields.yaml` line, a guard excerpt, a stored number), and those show only where to look.
 */
const VALIDATE_PATH = String.raw`[\w./@+-]{1,200}`;
const SAFE_VALIDATE_LINE = new RegExp(`^(?:${[
  `${VALIDATE_PATH}: leftover (?:find-jobs|Check email) scratch file; delete it`,
  `${VALIDATE_PATH}: status [a-z-]{1,30} but no usable application link(?:; a suggested link is waiting for you to confirm it)? \\(set apply_url\\)`,
  `${VALIDATE_PATH} exists but ${VALIDATE_PATH} is missing`,
  `${VALIDATE_PATH}: no history yet; run jf history backfill`,
  `no pay floors are set, so posted pay is not screened \\(run in your own terminal: uv run jf floors set\\)`,
].join("|")})$`);
const SAFE_LOCATION = /^[\w./@+-]{1,200}$/;
const WITHHELD_DETAIL = "details withheld here; run `uv run jf validate`";

/** One line of jf validate as a page may show it. A line it does not recognise never comes through whole. */
export function pageValidateLine(line: string): string {
  const clipped = maskOutput(clip(line));
  if (SAFE_VALIDATE_LINE.test(clipped)) return clipped;
  const location = line.split(":")[0].trim();
  return SAFE_LOCATION.test(location) ? `${location}: ${WITHHELD_DETAIL}` : `A problem: ${WITHHELD_DETAIL}`;
}

const isProblemLine = (line: string) => line !== "" && !line.startsWith("warning:") && !/^\d+ problem\(s\)/.test(line);

/** How many problems `jf validate` printed. */
export const validateProblemCount = (stdout: string): number => stdout.split("\n").map((line) => line.trim()).filter(isProblemLine).length;

/** The problems `jf validate` printed, as a page may show them, so nobody has to open a terminal: not its warnings or its count line. */
export function validateProblems(stdout: string, limit = 5): string[] {
  const problems = stdout.split("\n").map((line) => line.trim()).filter(isProblemLine).map(pageValidateLine);
  return problems.length > limit ? [...problems.slice(0, limit), `and ${problems.length - limit} more`] : problems;
}

/** The write, then `validate`, then `index` unless `index` is false. Runs inside the queue already: callers hold it. */
async function writeValidateIndex(args: readonly string[], via: JfVia, opts: WriteOptions): Promise<ActionResult> {
  const write = await runJf(args, { via, ...(opts.stdin === undefined ? {} : { stdin: opts.stdin }), ...(opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs }) });
  if (write.code !== 0) return { ok: false, lines: [safeStderr(write.stderr) || "jf failed"], validate: NOT_RUN };
  await opts.onWritten?.();
  // jf prints `note:` lines on stdout, first: a command that succeeds has its stdout shown and its stderr dropped.
  return validateAndIndex(outputLines(write.stdout, opts.maxLines ?? MAX_LINES), opts);
}

/** After a write that landed: `validate`, then `index` unless `index` is false. Drops the caches whatever they do. */
async function validateAndIndex(lines: string[], opts: WriteOptions): Promise<ActionResult> {
  try {
    const validate = await runJf(["validate"]);
    const index = opts.index === false ? null : await runJf(["index"]);
    if (validate.code !== 0) lines.push(...validateProblems(validate.stdout));
    lines.push(lastLine(validate.stdout));
    if (index !== null && index.code !== 0) lines.push(safeStderr(index.stderr) || "index failed");
    const indexed = index === null || index.code === 0;
    return { ok: indexed, lines: lines.filter(Boolean), validate: validate.code, ...(indexed ? {} : { indexFailed: true as const }) };
  } catch {
    return { ok: true, lines: [...lines, WARN_UNCHECKED], validate: NOT_RUN };
  } finally {
    invalidateTrackerCaches(); // the write landed, whatever validate and index then did
  }
}

/**
 * Stop the job's waiting or running form plan, and its apply run, once a write that moves the job out of `tailored` has landed (`jf set-status` and `jf apply-record` clear its plan folder, and a plan run
 * that went on would bill into a folder that is gone). The runner is loaded here, not at the top: the runner imports this module. Called only after the write succeeded, so a refused
 * move (a busy gate, a transition `jf` refuses, an error) leaves the plan alone; the run hook refuses a Write into the cleared folder, so a stop just after the write is enough.
 */
export async function stopPlanOf(job: string): Promise<void> {
  const { cancelFormPlanOfJob, stopApplyRunOfJob } = await import("./runner");
  cancelFormPlanOfJob(job);
  stopApplyRunOfJob(job);
}

const PARTIAL = "The reminder was dismissed, but the status was not changed";

/**
 * The Dismiss form with its stage box ticked. Runs inside the queue. The order is forced by `jf`: `set-status` clears the reminder
 * and rejected and withdrawn are closed, so `jf dismiss` after it would have no reminder to record. A dismissal can be undone and a
 * status move to rejected or withdrawn cannot, so the dismissal goes first and the move is checked against `allowed_next` before
 * anything is written. If the move still fails, the result says the reminder is dismissed and the status is not; it carries
 * `validate: -1` so the route answers non-2xx, the form stays open and the page is not refreshed under the message.
 */
async function dismissAndSetStatus(f: Fields, via: JfVia): Promise<ActionResult> {
  const job = jobRef(f.job);
  const reason = requiredLine(f.reason, "reason");
  const status = member(f.status, PRESET_STATUSES, "status");
  await requireExactJob(job);
  resetDataCache(); // the status is read fresh: a cached read from the page's render could be a move behind
  const data = await getData();
  const found = data.jobs.find((j) => j.id === job);
  if (!found) throw new ActionError("job not found");
  if (!(data.enums.transitions[found.status] ?? []).includes(status)) throw new ActionError(`cannot move from ${found.status} to ${status}`);
  const dismissed = await runJf(["dismiss", job, eq("--reason", reason)], { via });
  if (dismissed.code !== 0) return { ok: false, lines: [safeStderr(dismissed.stderr) || "jf failed"], validate: NOT_RUN };
  const moved = await runJf(["set-status", job, status, eq("--note", reason)], { via });
  if (moved.code === 0) await stopPlanOf(job);
  const lines = [...outputLines(dismissed.stdout), ...(moved.code === 0 ? outputLines(moved.stdout) : [])];
  const written = lines.length;
  const settled = await validateAndIndex(lines, {}); // the dismissal landed either way
  if (moved.code === 0) return settled;
  const problem = `${PARTIAL}: ${safeStderr(moved.stderr) || "jf failed"}. Reload the page, then change the status from the job page.`;
  return { ok: false, lines: [problem, ...settled.lines.slice(written)], validate: NOT_RUN, partial: true };
}

/**
 * One `jf` write through the same queue as every other write: the write, then `validate`, then `index` (not for a bank
 * write: `{ index: false }`). `args` are the caller's finished argv; nothing here builds or checks them.
 */
export function runJfWrite(args: readonly string[], via: JfVia, opts: Omit<WriteOptions, "maxLines"> = {}): Promise<ActionResult> {
  return serialized(() => writeValidateIndex(args, via, opts));
}

/**
 * Run the write, then `validate` and `index` (AGENTS.md: after any tracker change).
 * ok = the write and the index both succeeded. validate = validate's exit code, or -1 when it did not run.
 * If validate or index cannot run after a successful write (timeout, spawn failure), the write is still reported
 * saved: ok true, validate -1, plus a warning line. Only masked jf confirmation lines and validate's summary line
 * come back; raw stderr never does. `check` runs first, inside the queue (not when the request arrived): a write that
 * another one made pointless while it waited is refused instead of run twice. `via` is the door the change is stamped
 * with in the job's history: the manager's own routes use the default, the extension's routes pass "panel".
 */
export function runAction(req: ActionRequest, check?: ActionCheck, via: JfVia = "manager"): Promise<ActionResult> {
  return serialized(async () => {
    const refusal = check ? await check() : null;
    if (refusal) return { ok: false, lines: [], validate: NOT_RUN, refusal };
    if ((req as Fields | null)?.action === "dismiss-and-set-status") return dismissAndSetStatus(req as Fields, via);
    const built = buildArgs(await withServerSuggestion(await withServerAlias(req)), await loadEnums(), via);
    await requireExactJob(built.args[1]);
    const long = built.args[0] === "tailor-finalize"; // renders a PDF in Chrome
    return writeValidateIndex(built.args, via, {
      ...(built.args[0] === "set-status" ? { onWritten: () => stopPlanOf(built.args[1]) } : {}),
      ...(built.stdin === undefined ? {} : { stdin: built.stdin }),
      ...(long ? { timeoutMs: FINALIZE_TIMEOUT_MS } : {}),
      maxLines: built.args[0] === "tailor-finalize" ? MAX_FINALIZE_LINES : MAX_LINES,
    });
  });
}
