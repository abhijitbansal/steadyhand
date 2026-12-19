/**
 * The form-plan service: one Claude plan for one application form, as the panel sees it. The words and the numbers of the contract (`FormPlanStatus`) live here; `ext-form-plan.ts`
 * (the panel's pair-gated routes) only carries them.
 *
 * Where a state comes from: a plan that waits or runs is the runner's memory (`formPlanRun`), and `jf` is not asked then (a half-written `plan.json` must never read as ready, and
 * `jf form-plan status` deletes files on a comp hit). Anything else is the files, read by `jf form-plan status`: ready, needs-edits and held win over a remembered failure or cancel;
 * a plan with no `plan.json` (or one `jf` cannot read) is `failed` (or `cancelled` when the runner remembers that, or `held` when `jf` held it, in the end-of-run check, a poll or an edit: that scan deleted the files; a cancelled or held plan whose folder is already cleared is still read as that, not as a 404). The checks, the comp scan and the masking of every row run in `jf`, never here: this
 * module reads what `jf` printed strictly (a state, a rule or a field of a shape it does not know is no plan) and rebuilds each row key by key. A row carries no bank value,
 * no `proposals` and no path. A refused `jf` command is a fixed sentence: its stderr is never forwarded (`jfRefusal` here, and for a refused start the runner's `refusalWords`, which passes on one known
 * sentence of `jf` from `lane-refusals.ts` and never the text around it).
 */
import { ANSWER_RULES, JF_COMP_UNAVAILABLE, type AnswerRule } from "./answers";
import type { LocalConfig } from "./config";
import { getData } from "./data";
import { WIDGETS } from "./field-enums";
import { inventoryText, type FormPlanEdit, type FormPlanRequest } from "./form-plan-input";
import { runJf } from "./jf";
import { cancelFormPlanRun, forgetFormPlanRun, formPlanRun, rememberFormPlanHeld, startRun, type RunVia, type StartHooks } from "./runner";
import { isUploadName } from "./upload-gate";

/** The states of a `FormPlanStatus`, in the order of the contract. (`jf form-plan status` may also print `none`, a request with no plan yet: it is not a state here.) */
export const FORM_PLAN_STATES = ["queued", "running", "ready", "needs-edits", "held", "failed", "cancelled"] as const;
/** The actions a plan row may name. Repeats `PLAN_ACTIONS` in jobfinder/formplan_check.py. */
export const PLAN_ACTIONS = ["bank", "copy", "draft", "ask", "attach", "yours"] as const;
/** What an executable row does, and where its text came from. Repeats jobfinder/formplan_user.py (`_Resolver.row`). */
export const EXEC_ACTIONS = ["bank", "ask", "draft", "attach"] as const;
export const EXEC_SOURCES = ["bank", "claude-option", "user", "generated", "file"] as const;

export type FormPlanState = (typeof FORM_PLAN_STATES)[number];
export type PlanAction = (typeof PLAN_ACTIONS)[number];
export interface PlanConflict { hint_key: string; hint_option: string | null }
/** One row of the checked plan: the run's own fields, each only with the type the schema gives it. Never a value, `proposals` or a path. */
export interface PlanRow {
  id: string;
  action: PlanAction;
  key?: string;
  option?: string;
  file?: string;
  question?: string;
  reason?: string;
  draft?: number;
  conflict?: PlanConflict;
}
export interface FormPlanFinding { rule: string; rows: string[] }
export interface DraftFinding { rule: AnswerRule; claims: number[] }
export interface DraftStatus { state: "ready" | "needs-edits"; findings: DraftFinding[]; text: string | null; own: boolean }
/** What the applicant has stored for the plan (`user.json`), so the panel can restore its state: answers as stored (comp-scanned when written), approvals and conflict choices. */
export interface FormPlanUser { answers: Record<string, string>; approvals: Record<string, boolean>; choices: Record<string, "bank" | "claude"> }
export interface FormPlanStatus {
  n: number;
  state: FormPlanState;
  rows: PlanRow[];
  findings: FormPlanFinding[];
  drafts: Record<string, DraftStatus>;
  user: FormPlanUser;
}
/** A row Fill types or attaches. Only a value of `jf form-plan resolve` reaches here: the one route that carries bank values answers it. */
export interface ExecRow {
  id: string;
  widget: string;
  action: (typeof EXEC_ACTIONS)[number];
  source: (typeof EXEC_SOURCES)[number];
  key?: string;
  value?: string;
  chosen_option?: string;
  option_texts?: string[];
  file?: string;
  text?: string;
}

export const MSG_NOT_FOUND = "no such plan";
export const MSG_CHECK_FAILED = "The plan could not be checked.";
export const MSG_UNREADABLE = "The plan could not be read.";
export const MSG_STILL_RUNNING = "That plan is still being made; wait for it to finish.";
export const MSG_NOT_READY = "The plan is not ready: it needs edits, or it is not finished.";
export const MSG_NOT_TAILORED = "This job is not tailored any more, so it takes no plan.";
export const MSG_BAD_ROW = "That row cannot take this edit.";
export const MSG_NO_PLAN = "The plan has not been written yet.";
/** What `jf form-plan` says on stderr (jobfinder/formplan.py, formplan_check.py, formplan_user.py; a test compares): a plan that is not there, a job that is gone, a job that is no longer tailored, a row that does not fit, no plan.json. */
export const JF_NO_PLAN = "request.json is missing or not readable";
export const JF_NO_JOB = "no such job";
export const JF_NOT_TAILORED = "takes no form plan";
export const JF_NO_ROW = "the plan has no such row for that kind of edit";
export const JF_NO_PLAN_FILE = "the plan has no plan.json yet";
/** What `jf form-plan status` says (formplan_check.py `SENTENCES["plan"]`, exit 2) for a `plan.json` that is there but not JSON of the expected shape (a run cut short, or one that wrote nonsense). */
export const JF_PLAN_UNREADABLE = "plan.json is missing or not JSON of the expected shape";
export { JF_FORM_PLAN_WITHHELD } from "./runner"; // `jf form-plan request` refuses a form with any withheld label, whole, with this text; the runner tells the panel's route to keep its slot

const JF_ERROR_EXIT = 2; // jf's exit code for an error (AGENTS.md Tooling)
const MAX_ROWS = 400;
const MAX_ID = 200;
/** All that jf prints is bounded as a whole, not text by text: jf never truncates a draft, a reason or a bank value (a run may write a long one), and a plan that cannot be read would fail every poll and edit. */
const MAX_STDOUT = 2 * 1024 * 1024;
const MAX_OPTION_TEXTS = 8;
const RULE_SHAPE = /^(?:draft-\d{1,2}:)?[a-z]+(?:-[a-z]+)*$/;

export type FormPlanFailure = { ok: false; status: number; code?: string; error: string };
export type PlanResult = { ok: true; plan: FormPlanStatus } | FormPlanFailure;
export type ValuesResult = { ok: true; rows: ExecRow[] } | FormPlanFailure;
const refuse = (status: number, error: string, code?: string): FormPlanFailure => ({ ok: false, status, error, ...(code === undefined ? {} : { code }) });

const noUser = (): FormPlanUser => ({ answers: {}, approvals: {}, choices: {} });
const blank = (n: number, state: FormPlanState): FormPlanStatus => ({ n, state, rows: [], findings: [], drafts: {}, user: noUser() });

// ---- reading what jf printed -----------------------------------------------------------------------------------------------

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown, max = Infinity): value is string => typeof value === "string" && value.length <= max;
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;
const isRule = (value: unknown): value is AnswerRule => typeof value === "string" && (ANSWER_RULES as readonly string[]).includes(value);

/** What jf printed as JSON, or undefined when it is over `MAX_STDOUT` or not JSON (the callers read undefined as not a plan). */
function boundedJson(stdout: string): unknown {
  if (stdout.length > MAX_STDOUT) return undefined;
  try {
    return JSON.parse(stdout);
  } catch {
    return undefined;
  }
}

function parseConflict(value: unknown): PlanConflict | null {
  if (!isObj(value) || !isText(value.hint_key, MAX_ID)) return null;
  const option = value.hint_option;
  if (option !== undefined && option !== null && !isText(option)) return null; // an option text is a bank entry's own and jf does not cap it: the whole answer is bounded (MAX_STDOUT)
  return { hint_key: value.hint_key, hint_option: typeof option === "string" ? option : null };
}

/** One row, rebuilt key by key from the keys `jf` may print; null when a known key has the wrong type. */
function parseRow(value: unknown): PlanRow | null {
  if (!isObj(value) || !isText(value.id, MAX_ID) || !(PLAN_ACTIONS as readonly unknown[]).includes(value.action)) return null;
  const row: PlanRow = { id: value.id, action: value.action as PlanAction };
  for (const key of ["key", "option", "file", "question", "reason"] as const) {
    const item = value[key];
    if (item === undefined) continue;
    if (!isText(item)) return null;
    row[key] = item;
  }
  if (value.draft !== undefined) {
    if (!isCount(value.draft)) return null;
    row.draft = value.draft;
  }
  if (value.conflict !== undefined) {
    const conflict = parseConflict(value.conflict);
    if (conflict === null) return null;
    row.conflict = conflict;
  }
  return row;
}

function parseFindings(value: unknown): FormPlanFinding[] | null {
  if (!Array.isArray(value) || value.length > MAX_ROWS) return null;
  const out: FormPlanFinding[] = [];
  for (const item of value) {
    if (!isObj(item) || typeof item.rule !== "string" || !RULE_SHAPE.test(item.rule) || !Array.isArray(item.rows) || !item.rows.every((id) => isText(id, MAX_ID))) return null;
    out.push({ rule: item.rule, rows: item.rows as string[] });
  }
  return out;
}

function parseDraft(value: unknown): DraftStatus | null {
  if (!isObj(value) || (value.state !== "ready" && value.state !== "needs-edits") || typeof value.own !== "boolean" || !Array.isArray(value.findings)) return null;
  if (value.text !== null && !isText(value.text)) return null;
  const findings: DraftFinding[] = [];
  for (const item of value.findings) {
    if (!isObj(item) || !isRule(item.rule) || !Array.isArray(item.claims) || !item.claims.every(isCount)) return null;
    findings.push({ rule: item.rule, claims: item.claims as number[] });
  }
  return { state: value.state, findings, text: value.text, own: value.own };
}

function parseDrafts(value: unknown): Record<string, DraftStatus> | null {
  if (!isObj(value) || Object.keys(value).length > MAX_ROWS) return null;
  const out: Record<string, DraftStatus> = {};
  for (const [k, item] of Object.entries(value)) {
    const draft = /^(?:[1-9]|10)$/.test(k) ? parseDraft(item) : null;
    if (draft === null) return null;
    out[k] = draft;
  }
  return out;
}

function parseUser(value: unknown): FormPlanUser | null {
  if (!isObj(value)) return null;
  const { answers, approvals, choices } = value;
  if (!isObj(answers) || !isObj(approvals) || !isObj(choices)) return null;
  const keys = [...Object.keys(answers), ...Object.keys(approvals), ...Object.keys(choices)];
  if (keys.length > MAX_ROWS || keys.some((key) => key.length > MAX_ID)) return null;
  if (!Object.values(answers).every((item) => isText(item)) || !Object.values(approvals).every((item) => typeof item === "boolean")) return null;
  if (!Object.values(choices).every((item) => item === "bank" || item === "claude")) return null;
  return { answers: { ...answers } as Record<string, string>, approvals: { ...approvals } as Record<string, boolean>, choices: { ...choices } as FormPlanUser["choices"] };
}

/** What `jf form-plan status` or `edit` printed, read strictly. `none` is a request with no plan.json yet; null is anything else that is not a status. */
function parseJfStatus(stdout: string, n: number): { status: FormPlanStatus } | { none: true } | null {
  const data = boundedJson(stdout);
  if (!isObj(data) || !Array.isArray(data.rows) || data.rows.length > MAX_ROWS) return null;
  const rows = data.rows.map(parseRow);
  const findings = parseFindings(data.findings);
  const drafts = parseDrafts(data.drafts);
  const user = parseUser(data.user);
  if (rows.includes(null) || findings === null || drafts === null || user === null) return null;
  const { state } = data;
  const empty = rows.length === 0 && findings.length === 0 && Object.keys(drafts).length === 0;
  if (state === "none" || state === "held") return empty ? (state === "none" ? { none: true } : { status: blank(n, "held") }) : null; // held carries nothing: no row, no rule, no draft
  if (state !== "ready" && state !== "needs-edits") return null;
  if ((state === "ready") !== (findings.length === 0)) return null;
  return { status: { n, state, rows: rows as PlanRow[], findings, drafts, user } };
}

const EXEC_TEXT_KEYS = ["key", "value", "chosen_option", "file", "text"] as const;

/** One executable row, rebuilt key by key; null when it is not what `jf form-plan resolve` writes. */
function parseExecRow(value: unknown, stem: string | null): ExecRow | null {
  if (!isObj(value) || !isText(value.id, MAX_ID) || !(WIDGETS as readonly unknown[]).includes(value.widget)) return null;
  if (!(EXEC_ACTIONS as readonly unknown[]).includes(value.action) || !(EXEC_SOURCES as readonly unknown[]).includes(value.source)) return null;
  const row: ExecRow = { id: value.id, widget: value.widget as string, action: value.action as ExecRow["action"], source: value.source as ExecRow["source"] };
  for (const key of EXEC_TEXT_KEYS) {
    const item = value[key];
    if (item === undefined) continue;
    if (!isText(item)) return null;
    row[key] = item;
  }
  if (row.file !== undefined && !isUploadName(row.file, stem)) return null; // a file name is one of the job's two upload names, never a path
  if (value.option_texts !== undefined) {
    const texts = value.option_texts;
    if (!Array.isArray(texts) || texts.length < 1 || texts.length > MAX_OPTION_TEXTS || !texts.every((item) => isText(item))) return null;
    row.option_texts = texts as string[];
  }
  return row;
}

function parseExecRows(stdout: string, stem: string | null): ExecRow[] | null {
  const data = boundedJson(stdout);
  if (!isObj(data) || !Array.isArray(data.rows) || data.rows.length > MAX_ROWS) return null;
  const rows = data.rows.map((row) => parseExecRow(row, stem));
  return rows.includes(null) ? null : (rows as ExecRow[]);
}

// ---- running jf ------------------------------------------------------------------------------------------------------------

/** Why a `jf form-plan` command that exited non-zero is what it is. A fixed sentence each; `jf`'s own words (which may name a path) are never forwarded. */
function jfRefusal(code: number, stderr: string): FormPlanFailure {
  if (code === 2 && (stderr.includes(JF_NO_PLAN) || stderr.includes(JF_NO_JOB))) return refuse(404, MSG_NOT_FOUND);
  if (code === 2 && stderr.includes(JF_COMP_UNAVAILABLE)) return refuse(502, MSG_CHECK_FAILED);
  if (code === 2 && stderr.includes(JF_NOT_TAILORED)) return refuse(409, MSG_NOT_TAILORED, "not-tailored");
  if (code === 2 && stderr.includes(JF_NO_ROW)) return refuse(422, MSG_BAD_ROW, "bad-row");
  if (code === 2 && stderr.includes(JF_NO_PLAN_FILE)) return refuse(409, MSG_NO_PLAN, "no-plan");
  return refuse(502, MSG_UNREADABLE);
}

type JfRead = { status: FormPlanStatus } | { none: true } | { unreadable: true } | { missing: true } | FormPlanFailure;

async function viaJf(args: readonly string[], n: number, stdin?: string): Promise<JfRead> {
  try {
    const done = await runJf(args, stdin === undefined ? {} : { stdin });
    if (done.code === JF_ERROR_EXIT && done.stderr.includes(JF_PLAN_UNREADABLE)) return { unreadable: true };
    if (done.code === JF_ERROR_EXIT && done.stderr.includes(JF_NO_PLAN)) return { missing: true }; // the plan's folder is gone (a cancelled waiting plan clears it): the caller decides between the runner's word and a 404
    if (done.code !== 0) return jfRefusal(done.code, done.stderr);
    return parseJfStatus(done.stdout, n) ?? refuse(502, MSG_UNREADABLE);
  } catch {
    return refuse(502, MSG_UNREADABLE);
  }
}

const isFailure = (value: JfRead): value is FormPlanFailure => "ok" in value;
const isLive = (job: string, n: number): boolean => {
  const known = formPlanRun(job, n);
  return known !== null && (known.state === "queued" || known.state === "running");
};

// ---- the operations --------------------------------------------------------------------------------------------------------

/**
 * One plan as it is now. A plan that waits or runs is the runner's word and `jf` is not asked; otherwise `jf form-plan status` decides, and only when it says `none` (no `plan.json`)
 * does the runner's memory of a failed or cancelled run matter: `failed` or `cancelled`, and `failed` when it remembers nothing (a run that ended without a plan, or a manager restart).
 */
export async function readFormPlan(_cfg: LocalConfig, job: string, n: number): Promise<PlanResult> {
  const known = formPlanRun(job, n);
  if (known && (known.state === "queued" || known.state === "running")) return { ok: true, plan: blank(n, known.state) };
  const read = await viaJf(["form-plan", "status", job, String(n)], n);
  if (isFailure(read)) return read;
  if ("missing" in read) return known && (known.state === "cancelled" || known.state === "held") ? { ok: true, plan: blank(n, known.state) } : refuse(404, MSG_NOT_FOUND); // folder cleared after a cancel: the cancel is still the word
  if ("none" in read || "unreadable" in read) return { ok: true, plan: blank(n, known ? known.state : "failed") }; // no plan.json, or one jf cannot read (a run cut short): the run's end is the word
  if (read.status.state === "held") rememberFormPlanHeld(job, n); // jf has just deleted the files: remember it for the next poll
  return { ok: true, plan: read.status };
}

/**
 * One edit stored (an answer, an approval, a conflict choice or a draft edit) through `jf form-plan edit`, which answers as `status` does. 409 `running` while the plan is waiting or
 * running (the run's own files are not ours to change). A successful edit clears what the runner remembers of a failed run: the files say what the plan is now.
 */
export async function editFormPlan(_cfg: LocalConfig, job: string, n: number, edit: FormPlanEdit): Promise<PlanResult> {
  if (isLive(job, n)) return refuse(409, MSG_STILL_RUNNING, "running");
  const body = edit.kind === "answer" || edit.kind === "draft" ? { kind: edit.kind, id: edit.id, text: edit.text } : { kind: edit.kind, id: edit.id, value: edit.value };
  const read = await viaJf(["form-plan", "edit", job, String(n)], n, JSON.stringify(body));
  if (isFailure(read)) return read;
  if ("missing" in read) return refuse(404, MSG_NOT_FOUND);
  if ("none" in read || "unreadable" in read) return refuse(502, MSG_UNREADABLE); // an edit needs a plan: anything else is not an answer
  if (read.status.state === "held") rememberFormPlanHeld(job, n); // the edit touched the figure and jf deleted the files: the plan is held, not a failed run
  else forgetFormPlanRun(job, n);
  return { ok: true, plan: read.status };
}

/**
 * The executable plan of a ready plan: `jf form-plan resolve`, whose exit 1 (a plan that is not ready, which prints its status) is a 409 `not-ready` with a fixed sentence and none of that output.
 * The caller has passed the upload gate. 409 `running` while the plan is waiting or running.
 */
export async function resolveFormPlan(_cfg: LocalConfig, job: string, n: number): Promise<ValuesResult> {
  if (isLive(job, n)) return refuse(409, MSG_STILL_RUNNING, "running");
  try {
    const done = await runJf(["form-plan", "resolve", job, String(n)]);
    if (done.code === 1) return refuse(409, MSG_NOT_READY, "not-ready");
    if (done.code !== 0) return jfRefusal(done.code, done.stderr);
    const rows = parseExecRows(done.stdout, (await getData()).owner?.file_stem ?? null); // upload names start with the owner's file stem (profile/owner.yaml)
    return rows === null ? refuse(502, MSG_UNREADABLE) : { ok: true, rows };
  } catch {
    return refuse(502, MSG_UNREADABLE);
  }
}

/**
 * Start (or queue) one plan through the runner. The runner checks the job, the status and the lane, and `jf form-plan request` the form; every refusal comes back with its status and
 * words. `hooks.onDropped` is the runner's: it fires only for a request that was queued and never ran, so a caller that reserved a slot gives it back there, and itself when this returns
 * not ok. `hooks.onWithheld` fires when any label is withheld (the form is refused whole): the caller keeps its slot then.
 */
export async function startFormPlan(cfg: LocalConfig, request: FormPlanRequest, via: RunVia, hooks: StartHooks = {}): Promise<PlanResult> {
  const started = await startRun(cfg, "form-plan", request.job, via, { inventory: inventoryText(request) }, hooks);
  if (!started.ok) return refuse(started.code, started.error);
  const n = started.status.formPlan;
  if (n === undefined) return refuse(502, MSG_UNREADABLE);
  return { ok: true, plan: blank(n, started.status.state === "queued" ? "queued" : "running") };
}

/** Stop one plan: a waiting request leaves the list (its slot stays used and its folder is cleared), a running one is stopped. False when there is none. */
export const cancelFormPlan = (job: string, n: number): boolean => cancelFormPlanRun(job, n);
