import { ActionError, loadEnums } from "./actions";
import { readJson } from "./action-route";
import { authorize } from "./auth";
import type { LocalConfig } from "./config";
import { getData } from "./data";
import { RECORDED_STATUSES } from "./ext";
import { ExtError, jobRef, object, parseRecordBody, type RecordRow } from "./ext-input";
import { jsonResponse } from "./http";
import { runRecord, type RecordDone } from "./record-run";
import { withWriteGate } from "./runner";
import { coverUpload, resumeUpload } from "./upload-names";

// The manager's own Record application form (the job page). It builds the same files-only record the panel sends when it could
// not read the form (I-11): a resume row, a cover row when a cover file was sent, and any answers typed by hand, all `source: user`
// and not read back. The browser never sends a row of its own: the server builds them from the job's file names, then the record
// goes through the same validator (`parseRecordBody`) and `jf apply-record` as the panel's.

const BAD_REQUEST = 400;
const NOT_FOUND = 404;
const CONFLICT = 409;
const BAD_GATEWAY = 502;
export const MAX_ANSWERS = 20;
const KEYS = ["job", "method", "ats", "cover", "form_url", "resume", "cover_file", "answers", "confirm"] as const;
const ANSWER_KEYS = ["label", "value"] as const;
const TAILORED = "tailored";
const MSG_ALREADY = "This application is already recorded.";
const MSG_NOT_TAILORED = "Approve the documents first: only a tailored job can be recorded.";
const MSG_JF = "jf could not be run";

const fail = (error: string, status: number, extra: Record<string, unknown> = {}) => jsonResponse({ ok: false, ...extra, error }, status);

function isText(value: unknown): value is string {
  return typeof value === "string";
}

/** `resume` and `cover_file` are names of this job's own files, in the same patterns the panel's upload gate uses (the owner's file stem; none without an owner file). */
function sentFile(value: unknown, what: string, pattern: RegExp | null, materials: readonly string[]): string {
  if (!isText(value) || pattern === null || !pattern.test(value) || !materials.includes(value)) throw new ExtError(BAD_REQUEST, `${what} is not one of this job's files`);
  return value;
}

function answerRows(value: unknown): RecordRow[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new ExtError(BAD_REQUEST, "answers must be a list");
  if (value.length > MAX_ANSWERS) throw new ExtError(BAD_REQUEST, `answers has too many entries (at most ${MAX_ANSWERS})`);
  return value.map((raw, index) => {
    const a = object(raw, `answers[${index}]`, ANSWER_KEYS);
    if (!isText(a.label) || !isText(a.value)) throw new ExtError(BAD_REQUEST, `answers[${index}] needs a label and an answer, both text`);
    return { label: a.label, type: "text", value: a.value, source: "user", read_back: false };
  });
}

/** POST /api/record: record a submission from the manager (UI session + CSRF, under the tracker write gate). */
export async function handleRecordApplication(req: Request, cfg: LocalConfig): Promise<Response> {
  const denied = await authorize(req, "ui", cfg);
  if (denied) return denied;
  let raw: unknown;
  try {
    raw = await readJson(req);
  } catch (error) {
    return fail(error instanceof ActionError ? error.message : "request is not valid JSON", BAD_REQUEST);
  }
  return withWriteGate(async () => {
    try {
      return await record(raw);
    } catch (error) {
      if (error instanceof ExtError) return fail(error.message, error.status);
      if (error instanceof ActionError) return fail(error.message, error.message === "job not found" ? NOT_FOUND : BAD_REQUEST);
      return fail(MSG_JF, BAD_GATEWAY);
    }
  }, (message) => fail(message, CONFLICT));
}

async function record(raw: unknown): Promise<Response> {
  const b = object(raw, "request", KEYS);
  if (b.confirm !== true) throw new ExtError(BAD_REQUEST, "confirm must be true");
  const job = jobRef(b.job);
  const data = await getData();
  const entry = data.jobs.find((j) => j.id === job);
  if (!entry) return fail("job not found", NOT_FOUND);
  const stem = data.owner?.file_stem ?? null;
  const early = statusRefusal(entry.status);
  if (early) return jsonResponse(early.body, early.status);
  const cover = b.cover;
  if (cover !== "file" && cover !== "pasted" && cover !== "none") throw new ExtError(BAD_REQUEST, "cover is not an allowed value");
  if (cover !== "file" && b.cover_file !== undefined) throw new ExtError(BAD_REQUEST, "cover_file is only for a cover letter file");
  const resume = sentFile(b.resume, "resume", stem === null ? null : resumeUpload(stem), entry.materials);
  const coverFile = cover === "file" ? sentFile(b.cover_file, "cover_file", stem === null ? null : coverUpload(stem), entry.materials) : null;
  const missing = cover === "none" ? entry.record_missing_no_cover : entry.record_missing;
  if (missing.length > 0) return jsonResponse({ ok: false, missing }, CONFLICT);
  const fields: RecordRow[] = [
    { label: "Resume", type: "file", value: resume, source: "user", read_back: false },
    ...(coverFile === null ? [] : [{ label: "Cover letter", type: "file", value: coverFile, source: "user", read_back: false }]),
    ...answerRows(b.answers),
  ];
  const request = parseRecordBody(
    { job, method: b.method, ats: b.ats, form_url: b.form_url, cover_letter: cover, save_link: false, fields },
    (await loadEnums()).apply_methods,
  );
  // Two records can pass the checks above before either writes: look again inside the write queue, as the first one left the job.
  const done = await runRecord(request, "manager", async () => {
    const fresh = (await getData()).jobs.find((j) => j.id === job);
    if (!fresh) return { status: NOT_FOUND, body: { ok: false, error: "job not found" } };
    const refusal = statusRefusal(fresh.status);
    if (refusal) return refusal;
    const stillMissing = cover === "none" ? fresh.record_missing_no_cover : fresh.record_missing;
    return stillMissing.length > 0 ? { status: CONFLICT, body: { ok: false, missing: stillMissing } } : null;
  });
  return jsonResponse(done.body, done.status);
}

/** jf apply-record moves only a tailored job to applied: a recorded job is already done, any other status needs its documents approved first. */
function statusRefusal(status: string): RecordDone | null {
  if (status === TAILORED) return null;
  if (RECORDED_STATUSES.has(status)) return { status: CONFLICT, body: { ok: false, code: "already-recorded", error: MSG_ALREADY } };
  return { status: CONFLICT, body: { ok: false, code: "not-tailored", error: MSG_NOT_TAILORED } };
}
