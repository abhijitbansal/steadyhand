/**
 * The answer service: one drafted answer to one application question, as the panel and the manager's job page see it. The words and the numbers of the
 * contract (`AnswerStatus`) live here; `ext-answer.ts` (the panel's pair-gated routes) and `answer-route.ts` (the manager's UI-session routes) only carry them.
 *
 * Where a state comes from: a request that waits, runs, was cancelled, was held by the end-of-run comp scan (its files are deleted) or failed for timeout, budget, claude-error or could-not-start is the runner's memory (`answerRun`); anything else
 * (a run that ended `failed` or with no result line included, which may have left a draft) is the files, read by `jf answer-status` (the guard and the comp scan run there, so a draft is never judged here). A draft that touches the comp figure is `held`: it is
 * deleted by jf and no text, rule or word of it comes back. A comp scan that could not run is neither: the answer is a fixed 502 and no text.
 */
import type { LocalConfig } from "./config";
import { ExtError, jobRef, object } from "./ext-input";
import { runJf } from "./jf";
import { answerRun, forgetAnswerRun, rememberAnswerHeld, startRun, type RunVia, type StartHooks } from "./runner";

/** The states of an `AnswerStatus`, in the order of the contract. (`jf answer-status` may also print `none`, a request with no draft: it is not a state here.) Repeats jobfinder/answers.py (a drift test compares). */
export const ANSWER_STATES = ["queued", "running", "ready", "needs-edits", "held", "failed", "cancelled"] as const;
/** The rules a finding may name; no rule ever names the comp scan (a comp hit is `held`). Repeats `ANSWER_RULES` in jobfinder/answers.py. */
export const ANSWER_RULES = [
  "claims-missing", "claims-invalid", "source-not-verbatim", "source-too-short", "number-not-in-source", "too-long", "empty", "money", "comp-term", "grievance-term", "confidential-term", "pronoun",
] as const;
/** The statuses a job may be in to take an answer draft. Repeats `ANSWER_JOB_STATUSES` in jobfinder/answers.py and in runner-config.ts. */
export const ANSWER_JOB_STATUSES = ["pursue", "tailored", "applied", "screen", "interview"] as const;

export type AnswerState = (typeof ANSWER_STATES)[number];
export type AnswerRule = (typeof ANSWER_RULES)[number];
export type AnswerError = "timeout" | "budget" | "claude-error" | "reported-failure" | "no-result" | "could-not-start";
export interface AnswerFinding { rule: AnswerRule; claims: number[] }
export interface AnswerStatus {
  job: string;
  n: number;
  state: AnswerState;
  /** The draft, only when `state` is ready or needs-edits. */
  text: string | null;
  /** Only when `state` is needs-edits. */
  findings: AnswerFinding[];
  /** Only when `state` is failed. */
  error: AnswerError | null;
  max_chars: number;
  /**
   * True only when `text` is the applicant's own (the file `jf answer-edit` wrote, which differs from Claude's draft once zero-width characters are dropped and whitespace is collapsed).
   * It is false for Claude's own text and for every state that has no text: the claims-based rules were skipped for own text only (owner decision 2026-11-28).
   */
  own: boolean;
}

export const MIN_ANSWER_CHARS = 100;
export const MAX_ANSWER_CHARS = 2000;
export const DEFAULT_ANSWER_CHARS = 600;
export const MAX_QUESTION_CHARS = 4000;
export const MAX_ANSWER_NUMBER = 99;

export const MSG_NOT_FOUND = "no such answer";
export const MSG_CHECK_FAILED = "The draft could not be checked.";
export const MSG_STILL_RUNNING = "That answer is still being drafted; wait for it to finish.";
const MSG_UNREADABLE = "The draft could not be read.";
/** What `jf answer-status` and `jf answer-edit` say on stderr (jobfinder/answers.py; a drift test compares): a request that does not exist, and a comp scan that could not run. */
export const JF_NO_REQUEST = "no such answer request";
export const JF_NO_JOB = "no such job";
export const JF_COMP_UNAVAILABLE = "the compensation check could not run";
export { JF_QUESTION_WITHHELD } from "./runner"; // `jf answer-request` refuses a question withheld whole with this text; the runner tells the panel's route to keep its slot

export type AnswerResult = { ok: true; answer: AnswerStatus } | { ok: false; status: number; code?: string; error: string };
const refuse = (status: number, error: string, code?: string): AnswerResult => ({ ok: false, status, error, ...(code === undefined ? {} : { code }) });

// ---- the request bodies ----------------------------------------------------------------------------------------------------

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/** Text of 1 to `max` characters with no NUL or lone surrogate. A fixed message that names the field, never the value. */
function answerText(value: unknown, what: string, max: number): string {
  if (typeof value !== "string") throw new ExtError(400, `${what} must be text`);
  if (value.includes("\0") || LONE_SURROGATE.test(value)) throw new ExtError(400, `${what} contains an invalid character`);
  if (value.trim() === "") throw new ExtError(400, `${what} must not be empty`);
  if (value.length > max) throw new ExtError(400, `${what} is too long`);
  return value;
}

function wholeNumber(value: unknown, what: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw new ExtError(400, `${what} must be a whole number from ${min} to ${max}`);
  return value;
}

export interface AnswerRequest { job: string; question: string; max_chars: number }

/**
 * A start request: `{job, question, max_chars?}`, and `confirm` when the panel sends it (`options.confirm`; the manager's own page does not). `confirmed` says whether
 * `confirm` was exactly `true`: the panel route answers a bare 400 `confirm-required` on anything else, after every other field has been checked. A bad field throws an ExtError (400).
 */
export function parseAnswerRequest(body: unknown, options: { confirm: boolean }): AnswerRequest & { confirmed: boolean } {
  const raw = object(body, "request", ["job", "question", "max_chars", ...(options.confirm ? ["confirm"] : [])]);
  return {
    job: jobRef(raw.job),
    question: answerText(raw.question, "question", MAX_QUESTION_CHARS),
    max_chars: raw.max_chars === undefined ? DEFAULT_ANSWER_CHARS : wholeNumber(raw.max_chars, "max_chars", MIN_ANSWER_CHARS, MAX_ANSWER_CHARS),
    confirmed: raw.confirm === true,
  };
}

/** `{job, n}` of a poll. */
export function parseAnswerRef(body: unknown): { job: string; n: number } {
  const raw = object(body, "request", ["job", "n"]);
  return { job: jobRef(raw.job), n: wholeNumber(raw.n, "n", 1, MAX_ANSWER_NUMBER) };
}

/** `{job, n, text}` of a re-check: the edited answer, 1 to 4000 characters. */
export function parseAnswerCheck(body: unknown): { job: string; n: number; text: string } {
  const raw = object(body, "request", ["job", "n", "text"]);
  return { job: jobRef(raw.job), n: wholeNumber(raw.n, "n", 1, MAX_ANSWER_NUMBER), text: answerText(raw.text, "text", MAX_QUESTION_CHARS) };
}

// ---- the status ------------------------------------------------------------------------------------------------------------

const status = (job: string, n: number, state: AnswerState, max_chars: number, over: Partial<Pick<AnswerStatus, "text" | "findings" | "error" | "own">> = {}): AnswerStatus =>
  ({ job, n, state, text: null, findings: [], error: null, max_chars, own: false, ...over });

const isRule = (value: unknown): value is AnswerRule => typeof value === "string" && (ANSWER_RULES as readonly string[]).includes(value);

/** What `jf answer-status` printed, read strictly: any state or rule it does not name, or any field of the wrong shape, is not an answer. Null when it is not. */
function parseJfAnswer(stdout: string, job: string, n: number): { status: AnswerStatus } | { none: number } | null {
  let data: unknown;
  try {
    data = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const { state, findings, text, max_chars: maxChars, own } = data as Record<string, unknown>;
  if (typeof maxChars !== "number" || !Number.isInteger(maxChars) || maxChars < MIN_ANSWER_CHARS || maxChars > MAX_ANSWER_CHARS) return null;
  if (typeof own !== "boolean") return null; // the panel records provenance from this flag alone: a missing or odd one is not an answer
  if (state === "none") return text === null && !own && Array.isArray(findings) && findings.length === 0 ? { none: maxChars } : null;
  if (state === "held") return text === null && !own && Array.isArray(findings) && findings.length === 0 ? { status: status(job, n, "held", maxChars) } : null;
  if (state === "ready") return typeof text === "string" && Array.isArray(findings) && findings.length === 0 ? { status: status(job, n, "ready", maxChars, { text, own }) } : null;
  if (state !== "needs-edits" || typeof text !== "string" || !Array.isArray(findings) || findings.length === 0) return null;
  const parsed: AnswerFinding[] = [];
  for (const finding of findings) {
    if (typeof finding !== "object" || finding === null) return null;
    const { rule, claims } = finding as Record<string, unknown>;
    if (!isRule(rule) || !Array.isArray(claims) || !claims.every((i) => typeof i === "number" && Number.isInteger(i) && i >= 0)) return null;
    parsed.push({ rule, claims: claims as number[] });
  }
  return { status: status(job, n, "needs-edits", maxChars, { text, findings: parsed, own }) };
}

/** Why a jf answer command that exited non-zero is what it is: a request that is not there (404), a comp scan that could not run (a fixed 502 with no text), or anything else (502). */
function jfRefusal(code: number, stderr: string): AnswerResult {
  if (code === 2 && (stderr.includes(JF_NO_REQUEST) || stderr.includes(JF_NO_JOB))) return refuse(404, MSG_NOT_FOUND);
  if (code === 2 && stderr.includes(JF_COMP_UNAVAILABLE)) return refuse(502, MSG_CHECK_FAILED);
  return refuse(502, MSG_UNREADABLE);
}

/** Run one jf answer command (the text, when there is one, on stdin) and read its answer. */
async function viaJf(args: readonly string[], job: string, n: number, stdin?: string): Promise<{ status: AnswerStatus } | { none: number } | AnswerResult> {
  try {
    const done = await runJf(args, stdin === undefined ? {} : { stdin });
    if (done.code !== 0) return jfRefusal(done.code, done.stderr);
    return parseJfAnswer(done.stdout, job, n) ?? refuse(502, MSG_UNREADABLE);
  } catch {
    return refuse(502, MSG_UNREADABLE);
  }
}

const isResult = (value: { status: AnswerStatus } | { none: number } | AnswerResult): value is AnswerResult => "ok" in value;

/** The failures whose draft (if any) the files must judge: the run ended on its own word (or none), so what it left on disk is for the guard and the applicant, not hidden behind "failed". */
const FILES_DECIDE: readonly (AnswerError | null)[] = ["reported-failure", "no-result"];

/**
 * One answer as it is now. The runner's memory first for a request that waits, runs, was cancelled or failed for a reason that says nothing about the draft (timeout, budget,
 * claude-error, could-not-start): jf is not asked, and `max_chars` is the runner's record of the request. A run that ended `ANSWER_RESULT: failed`, or with no result line, may
 * have left a draft the guard still has findings on: that is read from the files (`needs-edits` with its text), and the remembered failure stands only when jf says there is no
 * draft. Anything else is `jf answer-status`. A request with no draft and no run in memory (a run that ended without writing one, or a manager restart mid-run) is `failed` with `no-result`.
 */
export async function readAnswer(_cfg: LocalConfig, job: string, n: number): Promise<AnswerResult> {
  const known = answerRun(job, n);
  const remembered = known === null ? null : status(job, n, known.state, known.max_chars, { error: known.state === "failed" ? known.error as AnswerError : null });
  if (known && !(known.state === "failed" && FILES_DECIDE.includes(known.error as AnswerError))) return { ok: true, answer: remembered as AnswerStatus };
  const read = await viaJf(["answer-status", job, String(n)], job, n);
  if (isResult(read)) return read;
  if ("none" in read) return { ok: true, answer: remembered ?? status(job, n, "failed", read.none, { error: "no-result" }) };
  if (read.status.state === "held") rememberAnswerHeld(job, n, read.status.max_chars); // jf has just deleted the files: remember it for the next poll
  return { ok: true, answer: read.status };
}

/**
 * An edited answer checked again: `jf answer-edit` writes it and answers as `answer-status` does. 409 `running` while the answer is waiting or running (the run's own
 * files are not ours to overwrite). A successful check clears what the runner remembers of a failed run: the applicant's text is now the draft.
 */
export async function checkAnswer(_cfg: LocalConfig, job: string, n: number, text: string): Promise<AnswerResult> {
  const known = answerRun(job, n);
  if (known && (known.state === "queued" || known.state === "running")) return refuse(409, MSG_STILL_RUNNING, "running");
  const read = await viaJf(["answer-edit", job, String(n)], job, n, text);
  if (isResult(read)) return read;
  if ("none" in read) return refuse(502, MSG_UNREADABLE); // an edit always leaves a draft: anything else is not an answer
  if (read.status.state === "held") rememberAnswerHeld(job, n, read.status.max_chars); // the edit touched the figure and jf deleted the files: the draft is held, not a failed run
  else forgetAnswerRun(job, n);
  return { ok: true, answer: read.status };
}

// ---- starting one ----------------------------------------------------------------------------------------------------------

/**
 * Start (or queue) one answer through the runner. The runner checks the job, the posting, the status and the lane; every refusal comes back with its status and words.
 * `hooks.onDropped` is the runner's: it fires only for a request that was queued and never ran, so a caller that reserved a slot gives it back there, and itself when this
 * returns not ok.
 */
export async function startAnswer(cfg: LocalConfig, request: AnswerRequest, via: RunVia, hooks: StartHooks = {}): Promise<AnswerResult> {
  const started = await startRun(cfg, "answer", request.job, via, { question: request.question, maxChars: request.max_chars }, hooks);
  if (!started.ok) return refuse(started.code, started.error);
  const n = started.status.answer;
  if (n === undefined) return refuse(502, MSG_UNREADABLE);
  return { ok: true, answer: status(request.job, n, started.status.state === "queued" ? "queued" : "running", request.max_chars) };
}
