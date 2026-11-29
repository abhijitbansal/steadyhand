import { ActionError, JOB_REF, NOT_SINGLE_LINE, httpUrl } from "./actions";
import { withoutTokenParams } from "./link-tokens";
import { ATS_VENDORS, COVER_MODES, FIELD_SOURCES, FIELD_TYPES, WIDGETS } from "./field-enums";

/** A request the extension got wrong. The message is fixed text that names the field, never the value. */
export class ExtError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "ExtError";
  }
}

export const MAX_BODY_BYTES = 1024 * 1024;
export const MAX_PLAN_FIELDS = 1000;
export const MAX_LABEL = 500;
export const MAX_OPTIONS = 200;
export const MAX_OPTION = 300;
export const MAX_RECORD_ROWS = 500;
export const MAX_VALUE_TEXT = 20_000;
const MAX_ID = 200;
const MAX_URL = 4096;
const MAX_URL_RAW = 16_384;
const MAX_REQUISITION = 200;
const MAX_LIST_VALUES = 200;
const KEY = /^[a-z0-9-]{1,80}$/;
const ATS_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const JSON_TYPE = /^application\/json\s*(;|$)/i;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

const bad = (message: string): never => {
  throw new ExtError(400, message);
};

/** JSON only, at most 1 MiB: the declared length is checked first, then the bytes actually streamed. */
export async function readJsonBody(req: Request): Promise<unknown> {
  if (!JSON_TYPE.test(req.headers.get("content-type") ?? "")) throw new ExtError(415, "content-type must be application/json");
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) throw new ExtError(413, "request is too large");
  const reader = req.body?.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new ExtError(413, "request is too large");
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new ExtError(400, "request is not valid JSON");
  }
}

type Obj = Record<string, unknown>;

export function object(value: unknown, what: string, allowed: readonly string[]): Obj {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return bad(`${what} must be an object`);
  const unknown = Object.keys(value).find((k) => !allowed.includes(k));
  if (unknown !== undefined) return bad(`${what} has an unknown key`);
  return value as Obj;
}

/** Every run of Unicode whitespace (tab, line breaks, NEL, U+2028/2029, NBSP...) becomes one space; the ends are trimmed. */
export const normalizeLabel = (value: string): string => value.replace(/[\s\u0085]+/gu, " ").trim();

const CONTROL_OR_BIDI = new RegExp(NOT_SINGLE_LINE.source, "gu");

/**
 * The form of a label the fill plan works on: whitespace collapsed, then control and bidi characters removed (the plan
 * writes nothing, so cleaning beats refusing the whole form), then collapsed again for the gaps the removal leaves.
 * The cleaned label is echoed back, and the extension records that one.
 */
export const cleanLabel = (value: string): string => normalizeLabel(normalizeLabel(value).replace(CONTROL_OR_BIDI, ""));

type TextOpts = { empty?: boolean; singleLine?: boolean; clean?: (value: string) => string };

function text(value: unknown, what: string, max: number, opts: TextOpts = {}): string {
  if (typeof value !== "string") return bad(`${what} must be text`);
  if (value.includes("\0") || LONE_SURROGATE.test(value)) return bad(`${what} contains an invalid character`);
  const out = opts.clean ? opts.clean(value) : value; // cleaned first: length and emptiness are judged on the result
  if (out.length > max) return bad(`${what} is too long`);
  if (opts.singleLine && NOT_SINGLE_LINE.test(out)) return bad(`${what} must be a single line of plain text`);
  if (!opts.empty && out.trim() === "") return bad(`${what} must not be empty`);
  return out;
}

function member<T extends string>(value: unknown, allowed: readonly T[], what: string): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) return bad(`${what} is not an allowed value`);
  return value as T;
}

export function jobRef(value: unknown): string {
  if (typeof value !== "string" || !JOB_REF.test(value)) return bad("job is not a valid job reference");
  return value;
}

function list(value: unknown, what: string, max: number): unknown[] {
  if (!Array.isArray(value)) return bad(`${what} must be a list`);
  if (value.length > max) return bad(`${what} has too many entries`);
  return value;
}

export function parseValueKey(body: unknown): string {
  const { key } = object(body, "request", ["key"]);
  if (typeof key !== "string" || !KEY.test(key)) return bad("key is not valid");
  return key;
}

export type PlanField = { id: string; label: string; widget: string; options: string[] | null };
export type FillPlanRequest = { job: string; ats: string | null; fields: PlanField[] };

function planField(raw: unknown, index: number, seen: Set<string>): PlanField {
  const f = object(raw, `fields[${index}]`, ["id", "label", "widget", "options"]);
  const id = text(f.id, "field id", MAX_ID);
  if (seen.has(id)) return bad("field ids must be unique");
  seen.add(id);
  const label = text(f.label, "field label", MAX_LABEL, { clean: cleanLabel, empty: true }); // unlabelled fields are planned (manual)
  const widget = member(f.widget, WIDGETS, "field widget");
  if (f.options === undefined || f.options === null) return { id, label, widget, options: null };
  const options = list(f.options, "field options", MAX_OPTIONS).map((o) => text(o, "field option", MAX_OPTION, { empty: true }));
  return { id, label, widget, options };
}

export function parseFillPlanBody(body: unknown): FillPlanRequest {
  const b = object(body, "request", ["job", "ats", "fields"]);
  const job = jobRef(b.job);
  const ats = b.ats === undefined || b.ats === null ? null : typeof b.ats === "string" && ATS_NAME.test(b.ats) ? b.ats : bad("ats is not valid");
  const seen = new Set<string>();
  const fields = list(b.fields, "fields", MAX_PLAN_FIELDS).map((f, i) => planField(f, i, seen));
  return { job, ats, fields };
}

export type RecordRow = { label: string; type: string; value: unknown; source: string; read_back: boolean; canonical_key?: string | null; guarded?: boolean };
export type RecordDoc = { ats: string; form_url: string; cover_letter: string; requisition_id?: string; basis?: string; save_link?: false; fields: RecordRow[] };
export type RecordRequest = { job: string; method: string; doc: RecordDoc };

const ROW_KEYS = ["label", "type", "value", "source", "read_back", "canonical_key", "guarded"] as const;
const RECORD_KEYS = ["job", "method", "ats", "form_url", "cover_letter", "requisition_id", "basis", "save_link", "fields"] as const;

/** Where a record's answers came from, when the extension says: read back from the page before Submit (the one-tap record). */
export const RECORD_BASES = ["pre-submit"] as const;

/** What the extension's record snapshot keeps in place of an answer it does not keep (pay and copy-only). Never a recorded value. */
export const WITHHELD_PLACEHOLDER = "[withheld]";

/** What jf apply-record writes in fields.yaml and in a recorded body in place of the comp figure (COMP_WITHHELD in jobfinder/apply_record.py). Never a submitted answer either. */
export const COMP_WITHHELD_PLACEHOLDER = "[withheld: comp]";

/** The wording jf used before 2026-11-01 (a record already on disk may still carry it); still refused as a value. */
const LEGACY_COMP_PLACEHOLDER = "(withheld, see fields.yaml)";

const INVISIBLE = /[​-‏⁠﻿]/g;

/**
 * True for a value that is a placeholder, not an answer: the extension's `[withheld]` (anything that starts with it) or jf's
 * `[withheld: comp]` (or its older wording), ignoring case, surrounding white space, zero-width characters and full-width forms.
 */
function isPlaceholder(value: string): boolean {
  const folded = value.normalize("NFKC").replace(INVISIBLE, "").trim().toLowerCase();
  return folded.startsWith(WITHHELD_PLACEHOLDER) || folded === COMP_WITHHELD_PLACEHOLDER || folded === LEGACY_COMP_PLACEHOLDER;
}

function scalar(value: unknown): string | number | boolean {
  if (typeof value === "string" && isPlaceholder(value)) return bad("value is a placeholder for an answer that is not kept, not a submitted answer");
  if (typeof value === "string") return text(value, "value", MAX_VALUE_TEXT, { empty: true });
  if (typeof value === "boolean") return value;
  // Exponent notation (1e+21) is a string to YAML 1.1, so only numbers that print plainly are accepted.
  if (typeof value === "number" && Number.isFinite(value) && !/e/i.test(String(value))) return value;
  return bad("value has an unsupported type");
}

function rowValue(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) return list(value, "value", MAX_LIST_VALUES).map(scalar);
  return scalar(value);
}

function recordRow(raw: unknown, index: number): RecordRow {
  const r = object(raw, `fields[${index}]`, ROW_KEYS);
  if (typeof r.read_back !== "boolean") return bad("read_back must be true or false");
  const row: RecordRow = {
    label: text(r.label, "label", MAX_LABEL, { clean: normalizeLabel, singleLine: true }),
    type: member(r.type, FIELD_TYPES, "type"),
    value: rowValue(r.value),
    source: member(r.source, FIELD_SOURCES, "source"),
    read_back: r.read_back,
  };
  if (r.canonical_key !== undefined) row.canonical_key = r.canonical_key === null ? null : text(r.canonical_key, "canonical_key", MAX_ID, { singleLine: true });
  if (r.guarded !== undefined) {
    if (typeof r.guarded !== "boolean") return bad("guarded must be true or false");
    row.guarded = r.guarded;
  }
  return row;
}

/**
 * Same validator as the bind route (http(s), a host, no credentials, normalised), plus no control or bidi characters.
 * An in-page fragment is dropped here (the extension should still strip it); a hash-route fragment (#/ or #!/) is kept.
 * The length judged is that of the URL that will be recorded: at most 4096 characters.
 */
function formUrl(value: unknown): string {
  const raw = text(value, "form_url", MAX_URL_RAW, { singleLine: true });
  try {
    const url = new URL(httpUrl(raw, MAX_URL_RAW));
    // An in-page anchor (#section, #token=...) says nothing about the form and may carry secrets; a hash route (#/jobs/1) is the form.
    if (!/^#!?\//.test(url.hash)) url.hash = "";
    const clean = withoutTokenParams(url.href); // a session or signature token in the address must not reach a committed file
    if (clean.length > MAX_URL) return bad("form_url is too long");
    return clean;
  } catch (error) {
    if (error instanceof ActionError) return bad("form_url must be an http(s) URL without credentials");
    throw error;
  }
}

export function parseRecordBody(body: unknown, methods: readonly string[]): RecordRequest {
  const b = object(body, "request", RECORD_KEYS);
  const job = jobRef(b.job);
  const method = member(b.method, methods, "method");
  const rows = list(b.fields, "fields", MAX_RECORD_ROWS);
  if (rows.length === 0) return bad("fields must not be empty");
  const head = {
    ats: member(b.ats, ATS_VENDORS, "ats") as string,
    form_url: formUrl(b.form_url),
    cover_letter: member(b.cover_letter, COVER_MODES, "cover_letter") as string,
  };
  const requisition = b.requisition_id === undefined || b.requisition_id === null ? {} : { requisition_id: text(b.requisition_id, "requisition_id", MAX_REQUISITION, { singleLine: true }) };
  const basis = b.basis === undefined || b.basis === null ? {} : { basis: member(b.basis, RECORD_BASES, "basis") as string };
  // `false` asks jf apply-record not to save form_url as the job's application link; `true` is the default and is not carried.
  if (b.save_link !== undefined && typeof b.save_link !== "boolean") return bad("save_link must be true or false");
  const saveLink = b.save_link === false ? { save_link: false as const } : {};
  return { job, method, doc: { ...head, ...requisition, ...basis, ...saveLink, fields: rows.map(recordRow) } };
}

/**
 * fields.yaml content: JSON, which is valid YAML. Everything outside printable ASCII becomes a \u / \U escape, so a
 * line-separator or control character inside a value cannot be read by the YAML parser as structure.
 */
export function toYamlDoc(doc: unknown): string {
  const json = JSON.stringify(doc, null, 2);
  return json.replace(/[^\x20-\x7e\n]/gu, (ch) => {
    const code = ch.codePointAt(0) ?? 0;
    return code > 0xffff ? `\\U${code.toString(16).toUpperCase().padStart(8, "0")}` : `\\u${code.toString(16).toUpperCase().padStart(4, "0")}`;
  });
}
