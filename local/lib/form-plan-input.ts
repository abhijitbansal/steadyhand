/**
 * The bodies of the panel's form-plan routes, read strictly: every key is named, every value has the type and the cap `jf form-plan request` and `jf form-plan edit`
 * give it (jobfinder/formplan_request.py, formplan_user.py; `jf` checks again), and a message names the field, never the value. The inventory is rebuilt key by key, so
 * nothing the scanner did not name can reach `jf`.
 */
import { ActionError, httpUrl } from "./actions";
import { isLinkedIn } from "./apply-url";
import { WIDGETS } from "./field-enums";
import { ExtError, jobRef, object } from "./ext-input";

export const MAX_PLAN_FIELDS = 150;
export const MAX_PLAN_SLOTS = 20;
export const MAX_PLAN_LABEL = 1000;
export const MAX_PLAN_OPTIONS = 200;
export const MAX_PLAN_OPTION = 200;
export const MAX_PLAN_CONTEXT = 300;
export const MAX_PLAN_ID = 100;
export const MAX_PLAN_ACCEPT = 200;
export const MAX_PLAN_HINTS = 10;
export const MAX_PLAN_HINT = 200;
export const MAX_PLAN_PAGE_LENGTH = 1_000_000;
export const MAX_PLAN_NUMBER = 99;
export const MAX_PLAN_ANSWER = 2000;
export const MAX_PLAN_DRAFT_EDIT = 4000;
export const EDIT_KINDS = ["answer", "draft", "approve", "choice"] as const;
export const CHOICES = ["bank", "claude"] as const;
const MAX_URL = 16_384;
const UNPROCESSABLE = 422;
const ATS_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const LINKEDIN_PAGE = "LinkedIn pages are never planned from the panel. Fill that form yourself.";

export interface PlanField { id: string; label: string; widget: string; required: boolean; options: string[] | null; maxLength: number | null; context: string | null; /** An apply run's page only: the label is longer than the scan keeps. */ cut?: boolean }
export interface PlanSlot { id: string; label: string; accept: string | null; hints: string[]; has_file: boolean }
/** One scanned form as `jf` reads it on stdin. */
export interface Inventory { url: string; ats: string | null; fields: PlanField[]; slots: PlanSlot[] }
export interface FormPlanRequest extends Inventory { job: string }
export type EditKind = (typeof EDIT_KINDS)[number];
export type FormPlanEdit =
  | { kind: "answer"; id: string; text: string }
  | { kind: "draft"; id: string; text: string }
  | { kind: "approve"; id: string; value: boolean }
  | { kind: "choice"; id: string; value: (typeof CHOICES)[number] };

const bad = (message: string): never => {
  throw new ExtError(400, message);
};

export function text(value: unknown, what: string, max: number, empty = true): string {
  if (typeof value !== "string") return bad(`${what} must be text`);
  if (value.includes("\0") || LONE_SURROGATE.test(value)) return bad(`${what} contains an invalid character`);
  if (value.length > max) return bad(`${what} is too long`);
  if (!empty && value.trim() === "") return bad(`${what} must not be empty`);
  return value;
}

/** An id as `jf` takes it: 1 to 100 printable characters with no white space. */
export function rowId(value: unknown, what: string): string {
  const id = text(value, what, MAX_PLAN_ID, false);
  if (/[\s\p{Cc}]/u.test(id)) return bad(`${what} must not hold white space`);
  return id;
}

export function wholeNumber(value: unknown, what: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) return bad(`${what} must be a whole number from ${min} to ${max}`);
  return value;
}

function textList(value: unknown, what: string, count: number, each: number): string[] {
  if (!Array.isArray(value)) return bad(`${what} must be a list`);
  if (value.length > count) return bad(`${what} has too many entries`);
  return value.map((item) => text(item, `${what} entry`, each));
}

/** The page address as the panel read it: http(s) with a host and no credentials; a LinkedIn address is a 422 before anything else. `jf` keeps scheme, host and path only. */
function pageUrl(value: unknown): string {
  if (typeof value !== "string") return bad("url must be text");
  let parsed: URL;
  try {
    parsed = new URL(httpUrl(value, MAX_URL));
  } catch (error) {
    if (error instanceof ActionError) return bad("url must be an http(s) address without credentials");
    throw error;
  }
  if (isLinkedIn(parsed.hostname)) throw new ExtError(UNPROCESSABLE, LINKEDIN_PAGE);
  return parsed.href;
}

function planField(raw: unknown, index: number, seen: Set<string>, withCut: boolean): PlanField {
  const f = object(raw, `fields[${index}]`, ["id", "label", "widget", "required", "options", "maxLength", "context", ...(withCut ? ["cut"] : [])]);
  const id = rowId(f.id, "field id");
  if (seen.has(id)) return bad("field and slot ids must be unique");
  seen.add(id);
  const widget = (WIDGETS as readonly unknown[]).includes(f.widget) ? (f.widget as string) : bad("field widget is not an allowed value");
  if (f.required !== undefined && typeof f.required !== "boolean") return bad("field required must be true or false");
  if (f.cut !== undefined && typeof f.cut !== "boolean") return bad("field cut must be true or false");
  const maxLength = f.maxLength === undefined || f.maxLength === null ? null : wholeNumber(f.maxLength, "field maxLength", 0, MAX_PLAN_PAGE_LENGTH);
  return {
    id,
    label: text(f.label, "field label", MAX_PLAN_LABEL),
    widget,
    required: f.required === true,
    options: f.options === undefined || f.options === null ? null : textList(f.options, "field options", MAX_PLAN_OPTIONS, MAX_PLAN_OPTION),
    maxLength,
    context: f.context === undefined || f.context === null ? null : text(f.context, "field context", MAX_PLAN_CONTEXT),
    ...(withCut ? { cut: f.cut === true } : {}),
  };
}

function planSlot(raw: unknown, index: number, seen: Set<string>): PlanSlot {
  const s = object(raw, `slots[${index}]`, ["id", "label", "accept", "hints", "has_file"]);
  const id = rowId(s.id, "slot id");
  if (seen.has(id)) return bad("field and slot ids must be unique");
  seen.add(id);
  if (s.has_file !== undefined && typeof s.has_file !== "boolean") return bad("slot has_file must be true or false");
  return {
    id,
    label: text(s.label, "slot label", MAX_PLAN_LABEL),
    accept: s.accept === undefined || s.accept === null ? null : text(s.accept, "slot accept", MAX_PLAN_ACCEPT),
    hints: s.hints === undefined || s.hints === null ? [] : textList(s.hints, "slot hints", MAX_PLAN_HINTS, MAX_PLAN_HINT),
    has_file: s.has_file === true,
  };
}

function entries(value: unknown, what: string, max: number): unknown[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return bad(`${what} must be a list`);
  if (value.length > max) return bad(`${what} has too many entries`);
  return value;
}

export const INVENTORY_KEYS = ["url", "ats", "fields", "slots"] as const;

/** The scanned form in a body whose keys are already judged. `withCut`: a field may say that its label was cut (an apply run's page). */
export function parseInventory(raw: Record<string, unknown>, withCut = false): Inventory {
  const url = pageUrl(raw.url);
  const ats = raw.ats === undefined || raw.ats === null ? null : typeof raw.ats === "string" && ATS_NAME.test(raw.ats) ? raw.ats : bad("ats is not valid");
  const seen = new Set<string>();
  const fields = entries(raw.fields, "fields", MAX_PLAN_FIELDS).map((item, i) => planField(item, i, seen, withCut));
  const slots = entries(raw.slots, "slots", MAX_PLAN_SLOTS).map((item, i) => planSlot(item, i, seen));
  if (fields.length === 0 && slots.length === 0) return bad("the form has no fields or file slots");
  return { url, ats, fields, slots };
}

/** A start: `{job, url, ats, fields, slots, confirm}`. `confirmed` says whether `confirm` was exactly `true`; the route answers `confirm-required` on anything else, after every other field was judged. */
export function parseFormPlanRequest(body: unknown): FormPlanRequest & { confirmed: boolean } {
  const raw = object(body, "request", ["job", ...INVENTORY_KEYS, "confirm"]);
  return { job: jobRef(raw.job), ...parseInventory(raw), confirmed: raw.confirm === true };
}

/** The `{url, ats, fields, slots}` text `jf form-plan request` reads on stdin. */
export const inventoryText = (request: Inventory): string => JSON.stringify({ url: request.url, ats: request.ats, fields: request.fields, slots: request.slots });

/** `{job, n}` of a poll, a cancel. */
export function parseFormPlanRef(body: unknown): { job: string; n: number } {
  const raw = object(body, "request", ["job", "n"]);
  return { job: jobRef(raw.job), n: wholeNumber(raw.n, "n", 1, MAX_PLAN_NUMBER) };
}

/** `{job, n, confirm}` of the values route. */
export function parseFormPlanValues(body: unknown): { job: string; n: number; confirmed: boolean } {
  const raw = object(body, "request", ["job", "n", "confirm"]);
  return { job: jobRef(raw.job), n: wholeNumber(raw.n, "n", 1, MAX_PLAN_NUMBER), confirmed: raw.confirm === true };
}

/**
 * `{job, n, kind, id, text?, value?, confirm}` of an edit: `text` (an answer 1 to 2000 characters, a draft 1 to 4000) for `answer` and `draft`, `value` (a boolean, or `bank` or `claude`)
 * for `approve` and `choice`, never both. `confirmed` as for a start.
 */
export function parseFormPlanEdit(body: unknown): { job: string; n: number; edit: FormPlanEdit; confirmed: boolean } {
  const raw = object(body, "request", ["job", "n", "kind", "id", "text", "value", "confirm"]);
  const job = jobRef(raw.job);
  const n = wholeNumber(raw.n, "n", 1, MAX_PLAN_NUMBER);
  const kind = (EDIT_KINDS as readonly unknown[]).includes(raw.kind) ? (raw.kind as EditKind) : bad("kind is not an allowed value");
  const id = rowId(raw.id, "id");
  const confirmed = raw.confirm === true;
  if (kind === "answer" || kind === "draft") {
    if (raw.value !== undefined) return bad("value is not allowed for this kind");
    return { job, n, confirmed, edit: { kind, id, text: text(raw.text, "text", kind === "answer" ? MAX_PLAN_ANSWER : MAX_PLAN_DRAFT_EDIT, false) } as FormPlanEdit };
  }
  if (raw.text !== undefined) return bad("text is not allowed for this kind");
  if (kind === "approve") {
    if (typeof raw.value !== "boolean") return bad("value must be true or false");
    return { job, n, confirmed, edit: { kind, id, value: raw.value } };
  }
  const choice = (CHOICES as readonly unknown[]).includes(raw.value) ? (raw.value as (typeof CHOICES)[number]) : bad("value is not an allowed value");
  return { job, n, confirmed, edit: { kind, id, value: choice } };
}
