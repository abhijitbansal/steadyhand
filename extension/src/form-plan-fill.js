// form-plan-fill.js: Fill with plan, the one write a Claude form plan makes to the page, on the applicant's press. Values from the manager, the attach path
// first (then a wait and a rescan, as Fill and attach does), one apply (plain fields and dropdowns) from the fresh scan, a read-back, one more try for what
// the page did not keep, and the report. Nothing here presses anything on the page itself (press.js does, for the executors), and nothing runs on LinkedIn.
//
// The executable plan carries bank values: it lives in a local variable for the length of one Fill and is never stored (bindings.js keeps the inventory and
// the report of words only).

import { onRunTab } from "./apply-run-flow.js";
import { ApiError } from "./api.js";
import { ATTACH_SETTLE_MS } from "./attach-actions.js";
import { endWatch, markSession, saveRecordSnapshot } from "./bindings.js";
import { LINKEDIN_TEXT, READ_BACK_DELAY_MS, SUBMIT_STOPPED, describeFailure } from "./fill-actions.js";
import { overlayPlanned, plannedByName } from "./form-plan-record.js";
import { SKIP_WORDS, copyItems, leftToApplicant, reportRows, toFillPlan } from "./form-plan-rows.js";
import { isLinkedInUrl, normalizeUrl } from "./match.js";
import { retargetRows } from "./plan-match.js";
import { fieldKeys, planAts, planFields, recordRows } from "./record-flow.js";
import { snapshotRows } from "./record.js";
import { TabChanged, assertCurrent, setNotice, takeSnapshot } from "./snapshot.js";

const CHANGED = "The tab changed. Nothing was filled.";
const VERIFY_CHANGED = "The tab changed before the read-back finished. Check the filled fields yourself.";
const VERIFY_FAILED = "The fields were filled, but the read-back could not verify them. Check them yourself.";
const SNAPSHOT_FAILED = "The fields were filled, but this browser would not keep a copy of the answers for the record step. Mark applied will read the form as it is then.";
const SNAPSHOT_COPY_ONLY_FAILED = "The fields were filled, but the copy-only check of the answers could not run, so no copy was kept for the record step. Mark applied will read the form as it is then.";
const READ_BACK_ATTEMPTS = 2;

/** The server's own sentence for a refusal, else a fixed one. */
export function sentence(error, what) {
  if (error instanceof ApiError && error.kind === "http" && typeof error.body?.error === "string" && error.body.error !== "") return error.body.error;
  return describeFailure(error, what);
}

const addError = (fp, text) => { fp.error = fp.error ? `${fp.error} ${text}` : text; };

/** `redraw` and `persist` are form-plan-actions.js's: the panel's section, and the inventory and report kept for the tab. */
export function createFormPlanFill(app, { openForm, redraw, persist }) {
  const { state, deps } = app;

  /** The record step's copy of the form after the fill (the "Looks submitted" tap records from it), as Fill and attach keeps one; and the watch for a confirmation page. */
  async function keepSnapshot(snap, fields, seen, base) {
    const { fill } = snap;
    const names = fieldKeys([], fields);
    // What Fill and attach withholds is the exact jf fill-plan's copy-only matches, whatever Claude planned for the field: ask the same route, on this scan.
    // When it cannot be asked nothing is kept (a copy-only answer must not reach the record), and Mark applied reads the form as it is then.
    let exact;
    try {
      const asked = planFields(fields);
      exact = asked.length === 0 ? [] : await app.client.fillPlan(snap.job.id, planAts(snap.job, snap.url), asked);
    } catch {
      return addError(state.formPlan, SNAPSHOT_COPY_ONLY_FAILED);
    }
    if (!Array.isArray(exact)) return addError(state.formPlan, SNAPSHOT_COPY_ONLY_FAILED); // the route answers a list: anything else says nothing about what is copy-only
    const plan = overlayPlanned(copyItems(state.formPlan.left, fields), fill.plannedItems, fields); // an earlier plan's copy rows too (Plan the rest)
    // The items carry this scan's field ids (the request was made from it), so a copy-only item is tied to its scanned field and withholds by that field's own label: the route's echoed
    // label is cleaned of control and bidi characters and may not equal the scanned one. An item with no id on this scan keeps its own key and label.
    const scanned = new Map(fields.map((field) => [field.id, field]));
    const copyOnly = exact.filter((item) => item && item.action === "copy").map((item) => (scanned.has(item.id) ? { ...item, label: scanned.get(item.id).label } : item));
    const withheld = [...plan, ...copyOnly]; // the overlay turns a typed copy row into a fill row
    const rows = snapshotRows(recordRows(plan, seen, fields, fill.written, fill.generated), withheld);
    const filledLabels = [...new Set(fields.filter((field) => fill.written.has(names.get(field.id))).map((field) => field.label))];
    try {
      await saveRecordSnapshot(deps.chrome.storage.session, snap.tabId, { job: snap.job.id, tabUrl: normalizeUrl(snap.url), how: state.match?.how ?? "", ats: snap.record.form.ats, rows, filledLabels, uploadedNames: [...fill.uploaded] });
    } catch {
      return addError(state.formPlan, SNAPSHOT_FAILED);
    }
    await app.actions.watchStart(snap, base);
  }

  /** Reads every field back (twice at most while some answer the page did not keep) and builds the report against the plan and the inventory it was made for. */
  async function readReport(snap, page, fields, rows, applied, attachInfo) {
    const fp = state.formPlan;
    let seen = {};
    let report = [];
    for (let attempt = 0; attempt < READ_BACK_ATTEMPTS; attempt += 1) {
      await deps.sleep(READ_BACK_DELAY_MS);
      await assertCurrent(app, snap, VERIFY_CHANGED, { live: true });
      seen = await page.readBack(fields.map((field) => field.id));
      report = reportRows(fp.status.rows, rows, fields, seen, applied.skipped, null, fp.planned, attachInfo);
      if (!report.some((entry) => entry.why === SKIP_WORDS.notKept)) break;
    }
    return { fields, seen, report };
  }

  /** Puts `rows` into the fields of this scan, and notes what the extension wrote and where each text came from. */
  async function put(snap, page, rows, fields, changed) {
    const fp = state.formPlan;
    const { fill } = snap;
    const items = toFillPlan(rows, fields, fp.planned);
    await assertCurrent(app, snap, changed, { live: true }); // nothing is written to a page the applicant has left
    const applied = items.length === 0 ? { filled: [], skipped: [] } : await page.apply(items, false);
    if (applied.submitStopped === true) addError(fp, SUBMIT_STOPPED);
    const names = fieldKeys([], fields);
    for (const id of Array.isArray(applied.filled) ? applied.filled : []) if (names.has(id)) fill.written.add(names.get(id)); // provenance, before the read-back may fail
    // Digests of the typed texts, never the texts; rows carry the ids the fields have now. An earlier plan's items stay (Plan the rest).
    fill.plannedItems = new Map([...fill.plannedItems, ...plannedByName(items, retargetRows(rows, fields, fp.planned), fields)]);
    return applied;
  }

  /** One more try, by itself and only once, for each answer the page did not keep: a page that redraws itself can drop one. An answer that is there, or a group that changed in a way the page script cannot read, is not touched (fill.js). */
  async function retry(snap, page, rows, first, attachInfo, stopped) {
    const missed = new Set(first.report.filter((entry) => entry.why === SKIP_WORDS.notKept).map((entry) => entry.id));
    if (missed.size === 0 || stopped) return first; // a page that tried to send the form is not pressed again
    const fields = await page.scan();
    const applied = await put(snap, page, rows.filter((row) => missed.has(row.id)), fields, VERIFY_CHANGED);
    const second = await readReport(snap, page, fields, rows, applied, attachInfo);
    const kept = new Map(second.report.filter((entry) => missed.has(entry.id) && entry.outcome === "filled").map((entry) => [entry.id, entry]));
    return { fields, seen: second.seen, report: first.report.map((entry) => kept.get(entry.id) ?? entry) };
  }

  /** The one write to the page, on the applicant's press: values from the manager, the attach path, a rescan, one apply, the read-back and the report. */
  async function fillWithPlan() {
    const fp = state.formPlan;
    if (!state.match || !state.tab || onRunTab(state) || fp.busy || fp.filling || state.fill.busy || fp.status?.state !== "ready" || fp.n < 1) return;
    const snap = takeSnapshot(app);
    if (isLinkedInUrl(snap.url)) { // every write entry point refuses here
      fp.error = LINKEDIN_TEXT;
      return redraw();
    }
    const fill = snap.fill;
    Object.assign(fp, { filling: true, error: "" });
    fill.busy = true;
    fill.error = "";
    state.notice = null;
    app.rerender("job");
    redraw();
    try {
      const page = await openForm(snap); // first: the permission requests must stay next to the click; this also finds the frame the form lives in
      const { rows } = await app.client.formPlanValues(snap.job.id, fp.n); // bank values for the rows of this one checked plan: held in this function only
      await assertCurrent(app, snap, CHANGED);
      await endWatch(deps.chrome.storage.session, snap.tabId).catch(() => undefined); // an older snapshot and watch are not this fill's
      await markSession(deps.chrome.storage.session, snap.tabId, snap.key, "in-progress");
      const base = await app.actions.watchBaseline(snap); // what the page shows before anything is written
      let fields = await page.scan();
      await assertCurrent(app, snap, CHANGED);
      // Attach first, as Fill and attach does: an ATS may parse the resume and rewrite fields, so the answers go in after it settled, from a fresh scan.
      // Each planned field (an answer's or a file slot's) is found on the scan in hand by its widget and label, never by its id; a field that is gone or
      // not unique by that pair is stale and nothing goes into it.
      const attachRows = rows.filter((row) => row.action === "attach");
      let attachInfo = null; // why a file did not go in, for the report: this fill's own attach result, never an older one
      if (attachRows.length > 0) {
        try {
          const attached = await app.actions.attachPlanned(snap, page, fields, attachRows, state.match?.how ?? "", fp.planned);
          attachInfo = { review: attached.review, refusal: attached.refusal !== null };
          if (attached.attached.length > 0) {
            await deps.sleep(ATTACH_SETTLE_MS); // the page may parse the resume and fill fields
            await assertCurrent(app, snap, CHANGED, { live: true });
            fields = await page.scan();
            await assertCurrent(app, snap, CHANGED);
          }
        } catch (error) {
          if (error instanceof TabChanged) throw error;
          addError(fp, describeFailure(error, "Attaching failed"));
        }
      }
      const applied = await put(snap, page, rows, fields, CHANGED);
      try {
        const done = await retry(snap, page, rows, await readReport(snap, page, fields, rows, applied, attachInfo), attachInfo, applied.submitStopped === true);
        fp.report = { rows: done.report };
        fp.left = leftToApplicant(fp.left, fp.status.rows, fp.planned);
        await persist(fp);
        await keepSnapshot(snap, done.fields, done.seen, base);
      } catch (error) {
        if (error instanceof TabChanged) throw error;
        addError(fp, VERIFY_FAILED);
      }
    } catch (error) {
      if (error instanceof TabChanged) setNotice(app, "tab-changed", error.message, error.unprocessed);
      else addError(fp, sentence(error, "Fill with plan failed"));
    } finally {
      fill.busy = false;
      fp.filling = false;
      redraw();
    }
  }

  return { fillWithPlan };
}
