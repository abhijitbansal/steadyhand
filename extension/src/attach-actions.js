// attach-actions.js: "Fill and attach" (owner ruling 2026-10-25). One click that attaches the job's resume and cover letter
// to the page's upload fields, fills the exact answers, outlines what is left, and STOPS. It never clicks, submits or
// presses a key on the page; the applicant reviews and presses Submit.
//
// Order: ensure page access, drop the tab's older record snapshot, scan, attach the files, wait for the page to parse them,
// rescan, plan, read what the page already holds, fill exact matches without overwriting, read back, outline, then keep a
// record snapshot for the record step. The manager is the gate for the files (upload-gate.ts): a refusal attaches nothing
// and the fill still happens. A failure part way through keeps the report of what was already done and, once a file
// went in or a plan was made, still saves the snapshot (a failure before either leaves none). The panel is busy (its buttons are off) until the last of those steps has finished.
// The first run that attached a file on a page matched by its ATS job id also saves the tab URL as the job's application link when it has none (saveApplicationLink).

import { onRunTab } from "./apply-run-flow.js";
import { ApiError } from "./api.js";
import { endWatch, markSession, saveRecordSnapshot } from "./bindings.js";
import { STALE_PLAN_WORDS, assignmentsFromPlan, classifySlot, planAttachments, uploadSpec } from "./attach-slots.js";
import { LINKEDIN_TEXT, SUBMIT_STOPPED, describeFailure, failureDetail, markWritten } from "./fill-actions.js";
import { isLinkedInUrl, normalizeUrl } from "./match.js";
import { resolvePlanned, retargetRows } from "./plan-match.js";
import { coverModeFor, fieldKeys, isRecorded, planAts, planFields, recordRows } from "./record-flow.js";
import { snapshotRows } from "./record.js";
import { TabChanged, assertCurrent, isCurrent, setNotice, takeSnapshot } from "./snapshot.js";

export const ATTACH_SETTLE_MS = 2000;
export const DONE_TEXT = "Not submitted. Review, then press Submit yourself.";
const CHANGED = "The tab changed. Nothing more was filled or attached.";
const VERIFY_FAILED = "The fields were filled, but the read-back could not verify them. Check them yourself.";
const SNAPSHOT_READ_FAILED = "The fields were filled, but the page could not be read for the record step. Mark applied will read the form as it is then.";
const SNAPSHOT_SAVE_FAILED = "The fields were filled, but this browser would not keep a copy of the answers for the record step. Mark applied will read the form as it is then.";
export const LINK_SOURCE = "extension"; // the origin word the manager's bind route accepts from the panel (safety.test.js compares it)
export const LINK_NOT_SAVED = "The application link was not saved; set it in the manager.";
export const LINK_BUSY = "The application link was not saved while Claude is working; set it in the manager later.";
const KIND_NAME = { resume: "resume", cover: "cover letter" };

const WHY = {
  "drop-unverified": "dropped on the upload area; check that the page shows the file",
  "not-kept": "the page did not keep the file: attach it yourself",
  "has-file": "already has a file",
  "not-accepted": "this field does not accept that file",
  "stale-field": "the page changed since the scan: rescan and try again",
  disabled: "the field is disabled",
  unsupported: "this page does not allow attaching a file",
  replaced: "the page replaced the field while attaching: check it, or attach the file yourself",
  "hidden-field": "a hidden upload field with nothing visible to go with it: attach it yourself",
  linkedin: "this is a LinkedIn page: nothing is attached here",
};
const whyNot = (reason) => WHY[reason] ?? "could not be attached: attach it yourself";

/** A server refusal as { code, message, missing }, or null when the error is not one the server explained. */
function refusalFrom(error) {
  if (!(error instanceof ApiError) || error.kind !== "http" || error.status !== 409) return null;
  const body = error.body ?? {};
  return {
    code: typeof body.code === "string" ? body.code : "refused",
    message: typeof body.error === "string" ? body.error : "The manager refused to hand over the files.",
    missing: Array.isArray(body.missing) ? body.missing.filter((m) => typeof m === "string") : [],
  };
}

/** The gate saying no for the whole job (not tailored, not ready, link not live); "bad-file" is about one file only. */
function gateRefusal(error) {
  const refusal = refusalFrom(error);
  return refusal && refusal.code !== "bad-file" ? refusal : null;
}

const SAVING_MATCHES = new Set(["listing", "ats-id"]); // precise enough to save the tab as the job's link: not a company-name match, not a manual pick

const namesOf = (attached) => attached.map((a) => KIND_NAME[a.kind] ?? "file").join(" and ");

export function createAttachActions(app, { openForm, render, flagFields, verify }) {
  const { state, deps } = app;
  const linkSaved = new Set(); // job ids whose link this panel already saved, or found already set: asked once per job, whichever tab or URL

  /** Put the saved link on the panel's own copy of the job, so the next click sees a job that has one. */
  function rememberLink(jobId, url) {
    const withLink = (job) => (job.id === jobId ? { ...job, apply_url: url } : job);
    state.jobs = state.jobs.map(withLink);
    if (state.match) state.match = { ...state.match, job: withLink(state.match.job) };
  }

  /**
   * The first Fill and attach that put a file on a page matched by one of the job's posting urls or by its ATS job id saves that page's address as the job's
   * application link, when the job has none. Never on LinkedIn, never for a manual pick (that has its own save) or a
   * company-name match, never when nothing was attached. The applicant's click is what starts it. The manager keeps a link
   * that is already there (saved: false). A failure only adds a muted line; the attach result stands.
   */
  async function saveApplicationLink(snap, how, attach) {
    const wanted = !snap.job.apply_url;
    if (!wanted || !SAVING_MATCHES.has(how) || attach.attached.length === 0 || linkSaved.has(snap.job.id)) return;
    if (isLinkedInUrl(snap.url) || !isCurrent(app, snap)) return;
    const url = normalizeUrl(snap.url);
    if (!url) return;
    try {
      const result = await app.client.bind(snap.job.id, url, LINK_SOURCE);
      if (result?.ok !== true) throw new Error("not saved");
      linkSaved.add(snap.job.id);
      if (result.saved !== false) rememberLink(snap.job.id, url);
    } catch (error) {
      const busy = error instanceof ApiError && error.kind === "http" && error.status === 409; // a Claude run holds the write lock
      snap.fill.attach.linkNotSaved = busy ? LINK_BUSY : LINK_NOT_SAVED; // the report exists by now: attached files are what got us here
    }
  }

  /**
   * Places each assigned file. Returns { attached, review, refusal, problems, none }:
   *   refusal  the gate said no: the same answer for every file, so the loop stops
   *   problems one line per file or step that failed ("cover letter failed: ..."); what was attached before it stays reported
   * Throws only TabChanged.
   */
  async function attachFiles(snap, page, fields, planRows = null, plannedFields = []) {
    const out = { attached: [], review: [], refusal: null, problems: [], none: false };
    const fileFields = fields.filter((f) => f.widget === "file");
    const info = fileFields.length === 0 ? {} : await page.fileInfo(fileFields.map((f) => f.id));
    const slots = fileFields.filter((f) => info[f.id]).map((f) => ({ id: f.id, label: f.label, ...info[f.id] }));
    // Fill with plan (planRows: the manager's attach rows) lets the plan say which slot gets which kind; everything after that choice is the same path.
    // A row's slot is found by widget and label, never by id (plan-match.js: ids are renumbered by every scan), and a review line of a planned row
    // carries the plan's own id, so the report can say why that file was not attached. A row whose slot is stale or not unique attaches nothing.
    const wanted = { slots, materials: snap.job.materials, wantCover: !snap.fill.skipCover };
    const planned = planRows !== null;
    const rows = planned ? retargetRows(planRows, fields, plannedFields) : [];
    const planIds = new Map([...resolvePlanned(fields, plannedFields)].map(([planId, field]) => [field.id, planId]));
    const review = (entry) => out.review.push(planned && planIds.has(entry.id) ? { ...entry, id: planIds.get(entry.id) } : { label: entry.label, reason: entry.reason });
    const plan = planned ? assignmentsFromPlan({ ...wanted, rows }) : planAttachments(wanted);
    for (const entry of plan.review) review(entry);
    if (planned) for (let i = rows.length; i < planRows.length; i += 1) out.review.push({ label: "(file upload)", reason: STALE_PLAN_WORDS });
    out.none = planned ? slots.length === 0 : slots.every((slot) => classifySlot(slot) === null);
    for (const a of plan.assignments) {
      await assertCurrent(app, snap, CHANGED, { live: true });
      const failed = (detail) => out.problems.push(`${KIND_NAME[a.kind]} failed: ${detail}`);
      let buffer;
      try {
        buffer = await app.client.uploadFile(snap.job.id, a.name);
      } catch (error) {
        out.refusal = gateRefusal(error);
        if (out.refusal) break;
        if (error instanceof ApiError && error.status === 404) {
          review({ id: a.id, label: a.label, reason: "that file is not available from the manager" });
          continue;
        }
        failed(failureDetail(error));
        review({ id: a.id, label: a.label, reason: "the manager did not hand over that file: attach it yourself" });
        if (error instanceof ApiError && error.kind === "http") continue; // this file only (too large, not a plain file)
        break; // the manager did not answer: the next file would wait for it too
      }
      await assertCurrent(app, snap, CHANGED, { live: true }); // the last check before the write
      let result;
      try {
        result = await page.attachFile(a.id, uploadSpec({ name: a.name, label: a.label, buffer }));
      } catch (error) {
        failed(failureDetail(error));
        review({ id: a.id, label: a.label, reason: "could not be attached: attach it yourself" });
        break; // the page is not answering: the next file would not be placed either
      }
      if (result.ok === true) out.attached.push({ kind: a.kind, label: a.label, name: a.name, ...(result.via === "input" ? {} : { note: "dropped on the upload area" }) });
      else review({ id: a.id, label: a.label, reason: whyNot(result.reason) });
    }
    return out;
  }

  /** Values the page already holds for fields the extension did not write (an ATS resume parse, or an earlier edit). */
  async function pageHeld(page, fields, plan, written) {
    const ids = fields.filter((f) => f.widget !== "file").map((f) => f.id);
    const seen = ids.length === 0 ? {} : await page.readBack(ids);
    const held = (id) => (Array.isArray(seen[id]) ? seen[id].length > 0 : typeof seen[id] === "string" && seen[id].trim() !== "");
    const keys = fieldKeys(plan, fields);
    return fields.filter((f) => f.widget !== "file" && held(f.id) && !written.has(keys.get(f.id)));
  }

  async function writeFill(snap, page, fields, plan, attached) {
    const fill = snap.fill;
    const pageFields = await pageHeld(page, fields, plan, fill.written);
    const prefilled = new Set(pageFields.map((f) => f.id));
    const labelOf = (id) => plan.find((item) => item.id === id)?.label ?? fields.find((f) => f.id === id)?.label ?? id;
    const fillable = plan.filter((item) => item.action === "fill");
    await assertCurrent(app, snap, CHANGED, { live: true }); // nothing is written to a page the applicant has left
    const result = fillable.length === 0 ? { filled: [], skipped: [] } : await page.apply(fillable, false);
    const tried = new Set(fillable.map((item) => item.id));
    const filledIds = (Array.isArray(result.filled) ? result.filled : []).filter((id) => !prefilled.has(id));
    const skipped = (Array.isArray(result.skipped) ? result.skipped : []).filter((entry) => tried.has(entry.id));
    const alreadyIds = (Array.isArray(result.filled) ? result.filled : []).filter((id) => prefilled.has(id));
    Object.assign(fill, {
      scanned: true, fields, plan, mismatches: [],
      filled: filledIds.map((id) => ({ id, label: labelOf(id) })),
      skipped: skipped.map((entry) => ({ id: entry.id, label: labelOf(entry.id), reason: entry.reason })),
    });
    markWritten(fill, filledIds); // after fields and plan are this scan's: the names are made from them
    if (result.submitStopped === true) addError(fill, SUBMIT_STOPPED);
    return { filledIds, alreadyCount: alreadyIds.length, needCount: plan.filter((item) => item.action !== "fill").length, attachedCount: attached.length };
  }

  /** The rows the record step will want, read from the page now. Copy-only and pay answers go in as placeholders. */
  async function snapshotOf(snap, page, fields, how) {
    const fill = snap.fill;
    const seen = fields.length === 0 ? {} : await page.readBack(fields.map((f) => f.id));
    const rows = snapshotRows(recordRows(fill.plan, seen, fields, fill.written, fill.generated), fill.plan);
    const keys = fieldKeys(fill.plan, fields);
    const filledLabels = [...new Set(fields.filter((f) => fill.written.has(keys.get(f.id))).map((f) => f.label))];
    return { job: snap.job.id, tabUrl: normalizeUrl(snap.url), how, ats: snap.record.form.ats, rows, filledLabels, uploadedNames: [...fill.uploaded] };
  }

  /**
   * Save the snapshot; a failure is its own message and never hides or replaces the others. Once it is saved the tab is
   * watched for a confirmation page (watch-actions.js; `base` is the baseline taken before the fill wrote anything), so the
   * applicant can record from the snapshot with one tap. No snapshot, no watch.
   */
  async function keepSnapshot(snap, page, fields, base, how) {
    let kept;
    try {
      kept = await snapshotOf(snap, page, fields, how);
    } catch {
      return addError(snap.fill, SNAPSHOT_READ_FAILED);
    }
    try {
      await saveRecordSnapshot(deps.chrome.storage.session, snap.tabId, kept);
    } catch {
      return addError(snap.fill, SNAPSHOT_SAVE_FAILED);
    }
    await app.actions.watchStart(snap, base);
  }

  const addError = (fill, text) => { fill.error = fill.error ? `${fill.error} ${text}` : text; };

  /** The Record form's cover mode follows what was attached on this page, unless the applicant set it themselves. */
  function syncCover(snap) {
    if (snap.record.coverTouched) return;
    snap.record.form.cover = coverModeFor([...snap.fill.uploaded], snap.job.materials);
    if (isCurrent(app, snap)) app.rerender("record");
  }

  async function fillAndAttach() {
    if (!state.match || !state.tab || state.fill.busy || isRecorded(state.match.job) || onRunTab(state)) return;
    const snap = takeSnapshot(app);
    const how = state.match.how;
    const fill = snap.fill;
    if (isLinkedInUrl(snap.url)) {
      fill.attach = { stopped: LINKEDIN_TEXT };
      return render(snap);
    }
    Object.assign(fill, { busy: true, error: "", attach: null });
    state.notice = null;
    app.rerender("job");
    app.rerender("fill");
    let attach = null;
    let page = null;
    let fields = null;
    let base = null;
    try {
      page = await openForm(snap); // first: the permission requests must stay next to the click; this also finds the frame the form lives in
      await markSession(deps.chrome.storage.session, snap.tabId, snap.key, "in-progress");
      await endWatch(deps.chrome.storage.session, snap.tabId).catch(() => undefined); // a run that stops early must not leave an older snapshot, nor an older watch
      base = await app.actions.watchBaseline(snap); // what the page already shows, before anything is written
      fields = await page.scan();
      await assertCurrent(app, snap, CHANGED);
      attach = await attachFiles(snap, page, fields);
      fill.attach = { ...attach, done: false, counts: null, linkCheck: null }; // the report exists from here on, whatever fails next
      for (const a of attach.attached) fill.uploaded.add(a.name);
      syncCover(snap);
      if (attach.attached.length > 0) {
        await deps.sleep(ATTACH_SETTLE_MS); // the page may parse the resume and fill fields
        await assertCurrent(app, snap, CHANGED, { live: true });
        fields = await page.scan();
        await assertCurrent(app, snap, CHANGED);
      }
      const asked = planFields(fields);
      const plan = asked.length === 0 ? [] : await app.client.fillPlan(snap.job.id, planAts(snap.job, snap.url), asked);
      await assertCurrent(app, snap, CHANGED);
      const counts = await writeFill(snap, page, fields, plan, attach.attached);
      fill.attach = { ...attach, done: true, counts: { filled: counts.filledIds.length, attached: counts.attachedCount, already: counts.alreadyCount, need: counts.needCount + attach.review.length }, linkCheck: null };
      render(snap); // busy stays on until the outlines, the read-back and the snapshot are done
      try {
        await flagFields(snap, fill.plan);
        await verify(snap, counts.filledIds);
      } catch (error) {
        if (error instanceof TabChanged) throw error;
        fill.error = VERIFY_FAILED; // the page was written; only what came after it failed
      }
      await keepSnapshot(snap, page, fields, base, how);
      await saveApplicationLink(snap, how, attach);
    } catch (error) {
      if (error instanceof TabChanged) setNotice(app, "tab-changed", error.message, error.unprocessed);
      else {
        const done = attach?.attached.length > 0 ? `Attached ${namesOf(attach.attached)}; the fill did not finish` : "Fill and attach failed";
        fill.error = describeFailure(error, done);
        // Something already went into the page (a file, or the answers of a plan): keep what the page holds for the record step.
        if (page && fields && (fill.plan.length > 0 || fill.uploaded.size > 0)) await keepSnapshot(snap, page, fields, base, how);
      }
    } finally {
      fill.busy = false;
      render(snap);
    }
  }

  /**
   * The attach half of Fill with plan (form-plan-actions.js fillWithPlan), on the applicant's press: the same path as Fill and attach (the manager's
   * gate hands over the bytes, the page script places them, the same refusals), but the plan's attach rows decide which slot gets the resume and
   * which the cover letter. It records nothing itself; the application link is saved by saveApplicationLink, on the same conditions as for Fill and
   * attach (`how` is how the tab matched the job). `plannedFields` is the inventory the plan was made for: each row's slot is the one with the planned
   * widget and label on this scan, not the one with the planned id. Returns what attachFiles returns; the report of it is `fill.attach`, as for Fill
   * and attach. Throws TabChanged only.
   */
  async function attachPlanned(snap, page, fields, rows, how = "", plannedFields = []) {
    const fill = snap.fill;
    const attach = await attachFiles(snap, page, fields, rows, plannedFields);
    for (const a of attach.attached) fill.uploaded.add(a.name);
    syncCover(snap);
    fill.attach = { ...attach, done: true, planned: true, counts: null, linkCheck: null };
    await saveApplicationLink(snap, how, attach); // the same conditions and the same call as Fill and attach
    return attach;
  }

  /** "Check again": asks the manager whether the case-study link is live now. It attaches nothing. */
  async function checkLink() {
    const attach = state.fill.attach;
    if (!state.match || !attach) return;
    const job = state.match.job;
    try {
      const answer = await app.client.linkCheck(job.id);
      attach.linkCheck = { live: answer?.live === true, reason: typeof answer?.reason === "string" ? answer.reason : "" };
    } catch (error) {
      attach.linkCheck = { live: false, reason: describeFailure(error, "Check failed") };
    }
    app.rerender("fill");
  }

  return { fillAndAttach, checkLink, attachPlanned };
}
