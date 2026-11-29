// record-flow.js: pure helpers for "Mark applied". The lists mirror the server (local/lib/field-enums.ts and
// jobfinder/model.py); safety.test.js fails when they drift.

import { COVER_NAME, RESUME_NAME } from "./attach-slots.js";
import { normalizeUrl } from "./match.js";
import { buildRecordReport } from "./record.js";

export const ATS_VENDORS = [
  "greenhouse", "ashby", "lever", "workday", "smartrecruiters", "icims", "taleo", "oracle",
  "successfactors", "avature", "linkedin", "custom",
];
export const COVER_MODES = ["file", "pasted", "none"];
export const APPLY_METHODS = ["easy-apply", "ats", "referral", "recruiter", "email"];
/** Statuses at or after "applied" (and withdrawn): the application is already recorded, so Mark applied is closed. */
export const RECORDED_STATUSES = new Set(["applied", "screen", "interview", "offer", "accepted", "declined", "rejected", "ghosted", "withdrawn"]);
export const isRecorded = (job) => RECORDED_STATUSES.has(job?.status);

/** The record's basis for answers read back before Submit (RECORD_BASES in local/lib/ext-input.ts). */
export const PRE_SUBMIT = "pre-submit";

export const DEFAULT_METHOD = "ats";
export const DEFAULT_COVER = "none";

const COVER_TEXT = (name) => COVER_NAME.test(name) && name.toLowerCase().endsWith(".txt");
const names = (list) => (Array.isArray(list) ? list : []);

/**
 * The Record form's cover mode from what Fill and attach actually attached (the file names it uploaded on this page):
 * "file" when a cover letter went in AND the job folder has the cover letter .txt that `jf apply-record` needs for
 * "file" (jobfinder/apply_record.py record_readiness: without it the record is refused with a 409), else "none". Never
 * claims a cover letter that was not sent.
 */
export const coverModeFor = (uploadedNames, materials) =>
  names(uploadedNames).some((name) => COVER_NAME.test(name)) && names(materials).some(COVER_TEXT) ? "file" : DEFAULT_COVER;

/** A cover letter went in but the job has no .txt: the Record form stays on none and says why. */
export const coverTextMissing = (uploadedNames, materials) =>
  names(uploadedNames).some((name) => COVER_NAME.test(name)) && !names(materials).some(COVER_TEXT);

/** The job's resume PDFs, by name: what a record without field values may name as the file sent. */
export const resumeChoices = (materials) => names(materials).filter((name) => RESUME_NAME.test(name));

/**
 * What the applicant may say about the cover letter in a record without field values: the job's cover files, then pasted, then none.
 * A cover file is listed but `disabled` when the folder has no cover .txt: `jf apply-record` refuses a "file" record without it
 * (the same rule as coverModeFor), so the panel does not offer what the server would turn down.
 */
export function coverChoices(materials) {
  const files = names(materials).filter((name) => COVER_NAME.test(name));
  const blocked = !names(materials).some(COVER_TEXT);
  return [...files.map((value) => ({ value, disabled: blocked })), { value: "pasted", disabled: false }, { value: "none", disabled: false }];
}

/** The manual form's cover choice that matches a cover mode of the Details block: the first usable cover file for "file", else the mode itself. */
export const manualCoverFor = (mode, materials) =>
  mode === "file" ? coverChoices(materials).find((choice) => !choice.disabled && COVER_NAME.test(choice.value))?.value ?? "none" : mode;

/** Host suffix of a vendor's application pages -> the vendor (never LinkedIn: a LinkedIn page is not where an ATS form lives). */
const ATS_HOST_VENDORS = [
  ["greenhouse.io", "greenhouse"], ["ashbyhq.com", "ashby"], ["lever.co", "lever"], ["myworkdayjobs.com", "workday"],
  ["smartrecruiters.com", "smartrecruiters"], ["icims.com", "icims"], ["taleo.net", "taleo"], ["oraclecloud.com", "oracle"],
  ["successfactors.com", "successfactors"], ["successfactors.eu", "successfactors"], ["avature.net", "avature"],
];

/** The vendor whose host serves this page address (a suffix match on a whole label), or null. */
export function atsFromUrl(url) {
  let host;
  try {
    host = new URL(String(url ?? "")).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return null;
  }
  const hit = ATS_HOST_VENDORS.find(([suffix]) => host === suffix || host.endsWith(`.${suffix}`));
  return hit ? hit[1] : null;
}

/** The vendor to preselect: the job's own when it is a known one, else the one the page's host belongs to, else "custom". */
export const defaultAts = (job, url) => (ATS_VENDORS.includes(job?.ats) ? job.ats : atsFromUrl(url) ?? "custom");

/**
 * The ats to send with a fill-plan request: the job's own when it is a known one; null when the job names one this list does not know
 * (the server then uses the job's own); else the page host's vendor, or null.
 */
export function planAts(job, url) {
  if (ATS_VENDORS.includes(job?.ats)) return job.ats;
  if (typeof job?.ats === "string" && job.ats.trim() !== "") return null;
  return atsFromUrl(url);
}

/**
 * The request fields for the fill-plan route: only the keys the server accepts. Upload fields are left out: the bank has no answer for a
 * file, and Fill and attach (attach-slots.js) is what handles them, so they never show in Review as "no bank entry matches".
 */
export const planFields = (fields) => fields.filter((field) => field.widget !== "file")
  .map(({ id, label, widget, options }) => ({ id, label, widget, options: Array.isArray(options) ? options : null }));

/** The label a field is known by in the rows: the plan's echoed one, else the scanned one. */
const planLabel = (plan, field) => plan.find((item) => item.id === field.id)?.label || field.label;

/**
 * A name for each field that survives a rescan (ids are renumbered by every scan, and two fields can share a label):
 * the widget, the label the rows use, the position among the fields with that pair and how many there are, as
 * `widget|label|nth/of`. A field added or removed next to a same-label one changes the name, so a name written earlier
 * never silently points at a different field. Map of field id to name.
 */
export function fieldKeys(plan, fields) {
  const list = Array.isArray(fields) ? fields : [];
  const bases = list.map((field) => `${field.widget}|${planLabel(Array.isArray(plan) ? plan : [], field)}`);
  const total = new Map();
  for (const base of bases) total.set(base, (total.get(base) ?? 0) + 1);
  const seen = new Map();
  const keys = new Map();
  list.forEach((field, index) => {
    const base = bases[index];
    const nth = seen.get(base) ?? 0;
    seen.set(base, nth + 1);
    keys.set(field.id, `${base}|${nth}/${total.get(base)}`);
  });
  return keys;
}

/**
 * Rows for /api/ext/record and how many written fields could not be captured. `written` is the set of field names
 * (fieldKeys) the extension wrote earlier; the fields with those names in THIS scan are what buildRecordReport treats as
 * attempted. Every other value on the page is read back and recorded as the applicant's. Two things are never recorded
 * as "assumed" because the extension cannot tie them to what it wrote: an empty field whose label is shared with another
 * field, and a written name that no field in this scan carries (the form moved on, or a same-label field came or went).
 * Both count in `notCaptured`.
 */
export function recordReport(plan, readBack, fields, written, generated = new Map()) {
  const keys = fieldKeys(plan, fields);
  const filled = plan.filter((item) => item.action === "fill" && written.has(keys.get(item.id))).map((item) => item.id);
  const shared = new Set([...keys].filter(([, key]) => !key.endsWith("/1")).map(([id]) => id));
  // generated: field name (fieldKeys) -> the drafted answer put in that field; the report wants it by field id, for this scan
  const generatedById = new Map([...keys].filter(([, key]) => generated.has(key)).map(([id, key]) => [id, generated.get(key)]));
  const report = buildRecordReport(plan, readBack, fields, { filled, unsure: shared, generated: generatedById });
  const present = new Set(keys.values());
  const gone = [...written].filter((key) => !present.has(key)).length;
  return { rows: report.rows, notCaptured: report.skipped + gone };
}

export const recordRows = (plan, readBack, fields, written, generated) => recordReport(plan, readBack, fields, written, generated).rows;

/**
 * The /api/ext/record body. `basis` is only sent by the banner's one-tap record ("pre-submit": the answers were read back
 * before the applicant pressed Submit); the server then refuses it for a job that is already recorded, and jf notes the
 * basis in the record. Mark applied sends none. `saveLink: false` sends `save_link: false`: jf then records the form address
 * in the message but does not set it as the job's application link (a page matched by company name alone proves nothing).
 */
export function recordPayload({ job, method, ats, cover, requisition, tabUrl, rows, basis, saveLink = true }) {
  const reqId = typeof requisition === "string" ? requisition.trim() : "";
  return {
    job: job.id, method, ats, form_url: normalizeUrl(tabUrl), cover_letter: cover,
    ...(reqId === "" ? {} : { requisition_id: reqId }), ...(basis === PRE_SUBMIT ? { basis } : {}), ...(saveLink ? {} : { save_link: false }), fields: rows,
  };
}

/** A page matched to its job by company name alone: its address is not saved as the job's application link when recorded. */
export const COMPANY_MATCH = "company";

/** The git line the applicant runs next; the server never commits. */
export const commitReminder = (jobId) => `git add tracker/jobs/${jobId} tracker/INDEX.md`;
