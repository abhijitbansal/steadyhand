// record-actions.js: Mark applied. Reads the page back, builds the rows, asks the local server to run `jf apply-record`.
// The server never commits; the panel reminds the applicant of the separate git step.
// One request per confirmation: re-entrant clicks are ignored while it is pending, and after a success the button and
// the confirm box stay disabled until the panel moves to another tab or page. A failed request re-enables them.

import { ApiError } from "./api.js";
import { clearSession, getRecordSnapshot } from "./bindings.js";
import { describeFailure } from "./fill-actions.js";
import { COVER_NAME } from "./attach-slots.js";
import { overlayPlanned } from "./form-plan-record.js";
import { COMPANY_MATCH, PRE_SUBMIT, coverChoices, isRecorded, manualCoverFor, planAts, planFields, recordPayload, recordReport, resumeChoices } from "./record-flow.js";
import { manualRows, rowsFromSnapshot } from "./record.js";
import { TabChanged, assertCurrent, isCurrent, setNotice, takeSnapshot } from "./snapshot.js";

/** The server's code for a one-tap record of a job that is already applied (or later). */
export const ALREADY_RECORDED_CODE = "already-recorded";
export const ALREADY_RECORDED = "This application is already recorded, so nothing was recorded again. The job list was refreshed.";
const CHANGED = "The tab changed. Nothing was recorded.";
const SAVED_GONE = "The saved answers are gone (this browser dropped them), so nothing was recorded. Use the record without field values below, or record it from the manager.";
const SAVED_WITHHELD = "Every saved answer is one the extension never keeps (pay and copy-only answers), so nothing was recorded. Use the record without field values below.";

/**
 * Puts a failed record request into a record-state object ({ missing, error, errorLines }): the server's readiness refusal
 * (409 with the list of what the job still lacks), jf's own rejection (422), or a fixed message. Shared with the one-tap
 * record of the submission banner (watch-actions.js), which must refuse in exactly the same way.
 */
export function recordFailureInto(rec, error) {
  if (error instanceof ApiError && error.status === 409 && Array.isArray(error.body?.missing)) rec.missing = error.body.missing.filter((m) => typeof m === "string");
  else if (error instanceof ApiError && error.status === 409 && error.body?.code === ALREADY_RECORDED_CODE) rec.error = ALREADY_RECORDED;
  else if (error instanceof ApiError && error.status === 422) {
    rec.error = typeof error.body?.error === "string" ? error.body.error : "jf rejected the record.";
    rec.errorLines = Array.isArray(error.body?.lines) ? error.body.lines.filter((l) => typeof l === "string") : [];
  } else rec.error = describeFailure(error, "Record failed");
}

export function createRecordActions(app, { openForm }) {
  const { state, deps } = app;

  /** Fresh scan, plan and read-back of the snapshot's tab; every step re-checks that tab is still the one on screen. */
  async function collectRows(snap) {
    const page = await openForm(snap); // first: the permission requests must stay next to the click; the form may be in a frame
    const fields = await page.scan(); // a fresh scan: the form may have moved on since the last one
    await assertCurrent(app, snap, CHANGED);
    if (fields.length === 0) return { rows: [], notCaptured: 0 };
    const exact = await app.client.fillPlan(snap.job.id, planAts(snap.job, snap.url), planFields(fields));
    await assertCurrent(app, snap, CHANGED);
    const seen = await page.readBack(fields.map((field) => field.id));
    await assertCurrent(app, snap, CHANGED);
    // After Fill with plan the fields it typed carry where their text came from (form-plan-record.js); every other field is the exact plan's.
    const plan = overlayPlanned(exact, snap.fill.plannedItems, fields);
    return recordReport(plan, seen, fields, snap.fill.written, snap.fill.generated);
  }

  /**
   * What Fill and attach kept for this tab and job, if it ran: its address is the form the answers went into, where the tab
   * may by now be on a later step. Null when none was kept (or the storage cannot be read): the current address is used.
   */
  async function attachTimeSnapshot(snap) {
    const kept = await getRecordSnapshot(deps.chrome.storage.session, snap.tabId).catch(() => null);
    return kept && kept.job === snap.job.id && kept.tabUrl !== "" ? kept : null;
  }

  /**
   * Mark applied found no field value (a thank-you page): offer the record without field values. When Fill and attach also kept a
   * snapshot for this tab with answers in it, offer to record from that as well (what the Looks submitted banner does on its tap;
   * the banner may not have appeared). The form starts on the choices the Details block already holds.
   */
  async function offerManual(snap) {
    const kept = await attachTimeSnapshot(snap);
    if (!isCurrent(app, snap)) return;
    const { manual, form } = snap.record;
    manual.offered = true;
    manual.cover = manualCoverFor(form.cover, snap.job.materials);
    const saved = kept === null ? 0 : rowsFromSnapshot(kept.rows).rows.length;
    snap.record.saved = saved > 0 ? { count: saved } : null;
  }

  /**
   * Records the answers Fill and attach saved, the way the "Looks submitted" tap does (watch-actions.js record): the saved rows through
   * rowsFromSnapshot (a pay or copy-only answer is never in them), the saved form address, basis "pre-submit". No page access and no
   * re-scan. The same confirmation box, route and failure handling as Mark applied.
   */
  async function recordSaved() {
    const rec = state.record;
    if (!rec.confirmed || rec.busy || rec.done || !rec.saved || !state.match || !state.tab || isRecorded(state.match.job)) return;
    const snap = takeSnapshot(app);
    Object.assign(rec, { busy: true, missing: null, error: "", errorLines: [], result: null, noFields: false });
    state.notice = null;
    app.rerender("job");
    app.rerender("record");
    try {
      await assertCurrent(app, snap, CHANGED, { live: true }); // the last check before the write
      const kept = await attachTimeSnapshot(snap);
      if (kept === null) {
        rec.error = SAVED_GONE;
        return;
      }
      const { rows, withheld, shortened } = rowsFromSnapshot(kept.rows);
      if (rows.length === 0) {
        rec.error = SAVED_WITHHELD;
        return;
      }
      const result = await app.client.record(recordPayload({
        job: snap.job, method: rec.form.method, ats: rec.form.ats, cover: rec.form.cover, requisition: rec.form.requisition,
        tabUrl: kept.tabUrl, rows, basis: PRE_SUBMIT, saveLink: kept.how !== COMPANY_MATCH,
      }));
      Object.assign(rec, { done: true, confirmed: false });
      rec.result = { lines: Array.isArray(result.lines) ? result.lines.filter((l) => typeof l === "string") : [], validate: result.validate, notCaptured: 0, withheld, shortened };
      await clearSession(deps.chrome.storage.session, snap.tabId).catch(() => undefined);
      if (!isCurrent(app, snap)) setNotice(app, "info", `The application for ${snap.job.company} was recorded.`);
      await app.actions.refresh(); // the job is applied now
    } catch (error) {
      if (error instanceof TabChanged) setNotice(app, "tab-changed", error.message, error.unprocessed);
      else recordFailureInto(rec, error);
    } finally {
      rec.busy = false;
      if (isCurrent(app, snap)) app.rerender("record");
    }
  }

  /**
   * The record without field values: the files the applicant sent, the method and the answers they typed, as `user` rows that were
   * never read back (manualRows). The same confirmation box, the same route and the same failure handling as Mark applied; the page
   * address is not saved as the job's link (`save_link: false`), because nothing proves it is the form.
   */
  async function recordManual() {
    const rec = state.record;
    if (!rec.confirmed || rec.busy || rec.done || !rec.manual.offered || !state.match || !state.tab || isRecorded(state.match.job)) return;
    const snap = takeSnapshot(app);
    const resumes = resumeChoices(snap.job.materials);
    if (resumes.length !== 1) return; // the view says why; jf apply-record needs exactly one resume PDF
    const choice = coverChoices(snap.job.materials).find((c) => c.value === rec.manual.cover);
    if (choice?.disabled) return;
    const coverFile = COVER_NAME.test(rec.manual.cover) ? rec.manual.cover : "";
    const { rows, dropped } = manualRows({ resume: resumes[0], coverFile, answers: rec.manual.answers });
    rec.manual.dropped = dropped;
    Object.assign(rec, { busy: true, missing: null, error: "", errorLines: [], result: null, noFields: false });
    state.notice = null;
    app.rerender("job");
    app.rerender("record");
    try {
      await assertCurrent(app, snap, CHANGED, { live: true }); // the last check before the write
      const payload = recordPayload({
        job: snap.job, method: rec.form.method, ats: rec.form.ats, cover: coverFile ? "file" : rec.manual.cover === "pasted" ? "pasted" : "none",
        requisition: rec.form.requisition, tabUrl: snap.url, rows, saveLink: false,
      });
      const result = await app.client.record(payload);
      Object.assign(rec, { done: true, confirmed: false });
      rec.result = { lines: Array.isArray(result.lines) ? result.lines.filter((l) => typeof l === "string") : [], validate: result.validate, notCaptured: 0 };
      await clearSession(deps.chrome.storage.session, snap.tabId).catch(() => undefined);
      if (!isCurrent(app, snap)) setNotice(app, "info", `The application for ${snap.job.company} was recorded.`);
      await app.actions.refresh(); // the job is applied now
    } catch (error) {
      if (error instanceof TabChanged) setNotice(app, "tab-changed", error.message, error.unprocessed);
      else recordFailureInto(rec, error);
    } finally {
      rec.busy = false;
      if (isCurrent(app, snap)) app.rerender("record");
    }
  }

  /** An Apply run filled this tab: its answers are spread over the form's pages, so they are recorded from what was kept of each, read once more. */
  async function fromRun(snap) {
    const rec = snap.record;
    rec.busy = true;
    const run = await app.actions.runAnswers(snap.tabId, snap.job).catch(() => null);
    rec.busy = false;
    if (run === null || !isCurrent(app, snap)) return false;
    rec.saved = { count: run.count };
    if (!rec.coverTouched) rec.form.cover = run.cover;
    await recordSaved();
    return true;
  }

  async function record() {
    const rec = state.record;
    if (!rec.confirmed || rec.busy || rec.done || !state.match || !state.tab || isRecorded(state.match.job)) return;
    const snap = takeSnapshot(app);
    if (await fromRun(snap)) return;
    const how = state.match.how;
    Object.assign(rec, { busy: true, missing: null, error: "", errorLines: [], result: null, noFields: false });
    state.notice = null;
    app.rerender("job");
    app.rerender("record");
    try {
      const { rows, notCaptured } = await collectRows(snap);
      if (rows.length === 0) {
        rec.noFields = true; // not a failure: the view says so as a note and points to the records it offers
        await offerManual(snap); // nothing to read back and no snapshot of the filled form: the applicant may describe what was sent
        return;
      }
      await assertCurrent(app, snap, CHANGED, { live: true }); // the last check before the write
      const attached = await attachTimeSnapshot(snap);
      const payload = recordPayload({
        job: snap.job, method: rec.form.method, ats: rec.form.ats, cover: rec.form.cover,
        requisition: rec.form.requisition, tabUrl: attached?.tabUrl ?? snap.url, rows, saveLink: (attached?.how ?? how) !== COMPANY_MATCH,
      });
      const result = await app.client.record(payload);
      Object.assign(rec, { done: true, confirmed: false });
      rec.result = { lines: Array.isArray(result.lines) ? result.lines.filter((l) => typeof l === "string") : [], validate: result.validate, notCaptured };
      await clearSession(deps.chrome.storage.session, snap.tabId).catch(() => undefined); // the record is made; tidy-up must not hide that
      if (!isCurrent(app, snap)) setNotice(app, "info", `The application for ${snap.job.company} was recorded.`);
      await app.actions.refresh(); // the job is applied now
    } catch (error) {
      if (error instanceof TabChanged) setNotice(app, "tab-changed", error.message, error.unprocessed);
      else recordFailureInto(rec, error);
    } finally {
      rec.busy = false;
      if (isCurrent(app, snap)) app.rerender("record");
    }
  }

  return { record, recordManual, recordSaved };
}
