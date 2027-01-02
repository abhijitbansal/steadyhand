/**
 * The bodies of the apply-run routes, read strictly: every key is named, every value has the type and the cap `jf apply-run` gives it (jobfinder/applyrun.py and applyrun_ask.py; `jf` checks
 * again), and a message names the field, never the value.
 */
import { ExtError, jobRef, object } from "./ext-input";
import { INVENTORY_KEYS, type Inventory, MAX_PLAN_NUMBER, parseInventory, rowId, text, wholeNumber } from "./form-plan-input";

const MAX_PAGES = 10;
const MAX_ASKS = 20;
const MAX_QUESTIONS = 10;
const MAX_ANSWER = 5000;
const MAX_TAB = 999_999_999_999_999;
const SCAN_NAME = /^[A-Za-z0-9-]{1,64}$/;
/** Why the panel ends a run: the applicant's Stop, or what the panel saw in the tab. */
export const PANEL_REASONS = ["stopped", "finished", "tab-closed", "pay-shown"] as const;

export interface RunRef { job: string; n: number }
export type ApplyAnswer = { id: string; text: string } | { id: string; option: string } | { id: string; skip: true };
export interface StateChange { state?: "working" | "paused"; tab?: number; hold?: string | null }

const bad = (message: string): never => {
  throw new ExtError(400, message);
};
const runNumber = (value: unknown): number => wholeNumber(value, "n", 1, MAX_PLAN_NUMBER);

export function parseApplyStart(body: unknown): { job: string; confirmed: boolean } {
  const raw = object(body, "request", ["job", "confirm"]);
  return { job: jobRef(raw.job), confirmed: raw.confirm === true };
}

/** The status takes nothing: there is one run. */
export const parseNothing = (body: unknown): void => void object(body, "request", []);

export function parseApplyScan(body: unknown): RunRef & { page: number; inventory: Inventory } {
  const raw = object(body, "request", ["job", "n", "page", ...INVENTORY_KEYS]);
  return { job: jobRef(raw.job), n: runNumber(raw.n), page: wholeNumber(raw.page, "page", 1, MAX_PAGES), inventory: parseInventory(raw, true) };
}

function oneAnswer(value: unknown, index: number): ApplyAnswer {
  const raw = object(value, `answers[${index}]`, ["id", "text", "option", "skip"]);
  const id = rowId(raw.id, "answer id");
  if (Object.keys(raw).length !== 2) return bad("an answer is an id with one of text, option or skip");
  if (raw.skip !== undefined) return raw.skip === true ? { id, skip: true } : bad("answer skip must be true");
  if (raw.option !== undefined) return { id, option: text(raw.option, "answer option", MAX_ANSWER, false) };
  return { id, text: text(raw.text, "answer text", MAX_ANSWER, false) };
}

export function parseApplyAnswer(body: unknown): RunRef & { k: number; answers: ApplyAnswer[] } {
  const raw = object(body, "request", ["job", "n", "k", "answers"]);
  const ref = { job: jobRef(raw.job), n: runNumber(raw.n), k: wholeNumber(raw.k, "k", 1, MAX_ASKS) };
  if (!Array.isArray(raw.answers) || raw.answers.length < 1 || raw.answers.length > MAX_QUESTIONS) return bad(`answers must be a list of 1 to ${MAX_QUESTIONS}`);
  const answers = raw.answers.map(oneAnswer);
  if (new Set(answers.map((one) => one.id)).size < answers.length) return bad("answer ids must be unique");
  return { ...ref, answers };
}

/** `{job, n, state?, tab?, hold?}`. `ended` is not a state the panel sets (that is the cancel route), and a tab is told with a state. */
export function parseApplyState(body: unknown): RunRef & StateChange {
  const raw = object(body, "request", ["job", "n", "state", "tab", "hold"]);
  const ref = { job: jobRef(raw.job), n: runNumber(raw.n) };
  if (raw.state === undefined && raw.hold === undefined) return bad("request must hold a state or a hold report");
  if (raw.state !== undefined && raw.state !== "working" && raw.state !== "paused") return bad("state must be working or paused");
  if (raw.tab !== undefined && raw.state === undefined) return bad("a tab is told with a state");
  if (raw.hold !== undefined && raw.hold !== null && (typeof raw.hold !== "string" || !SCAN_NAME.test(raw.hold))) return bad("hold must be the name of a scan, or null");
  return { ...ref, state: raw.state, hold: raw.hold, ...(raw.tab === undefined ? {} : { tab: wholeNumber(raw.tab, "tab", 1, MAX_TAB) }) };
}

export function parseApplyCancel(body: unknown): RunRef & { reason: (typeof PANEL_REASONS)[number] } {
  const raw = object(body, "request", ["job", "n", "reason"]);
  const reason = raw.reason === undefined ? "stopped" : PANEL_REASONS.find((word) => word === raw.reason);
  return { job: jobRef(raw.job), n: runNumber(raw.n), reason: reason ?? bad("reason is not an allowed value") };
}

/** The manager's own Stop: `{job, stop: true}`. */
export function parseApplyStop(body: unknown): { job: string } {
  const raw = object(body, "request", ["job", "stop"]);
  return raw.stop === true ? { job: jobRef(raw.job) } : bad("stop must be true");
}
