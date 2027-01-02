// answer-actions.js: "Draft answer". A free-text question on the page gets a draft from Claude, made by the manager from the job's posting and
// the fact sheet and checked by the manager before the panel shows it. The panel only asks, polls and shows.
//
//   askDraft      the first click: shows the confirmation. Sends nothing.
//   draftAnswer   the second click (the confirmation's own button): starts the run. The server refuses it without confirm: true and caps the
//                 starts at its own daily limit, apart from Generate and the searches.
//   editAnswer    the applicant changes the text: Copy and Put in field stay off until checkAnswer says the text passes.
//   checkAnswer   sends the edit to the manager's check and takes its answer.
//   copyDraft     the draft to the clipboard.
//   putAnswer     types the draft into THAT field, on that click, like a fill (one field, never a checkbox, never on LinkedIn).
//
// A question of an Apply run (apply-run-answers.js) uses the same draft and the same check; its text goes to that run, never through putAnswer.
//
// A held draft (it touched a withheld value) has no text in the panel at all. The page is written to only by putAnswer.

import { ApiError } from "./api.js";
import { ANSWER_POLL_FAILURES, ANSWER_POLL_MS, MAX_QUESTION_CHARS, answerChars, canDraft, isFreeText } from "./answer-flow.js";
import { isRunKey, onRunTab } from "./apply-run-flow.js";
import { LINKEDIN_TEXT, SUBMIT_STOPPED, describeFailure } from "./fill-actions.js";
import { isLinkedInUrl } from "./match.js";
import { getRecordSnapshot, saveRecordSnapshot } from "./bindings.js";
import { fieldKeys, recordRows } from "./record-flow.js";
import { snapshotRows } from "./record.js";
import { TabChanged, assertCurrent, setNotice, takeSnapshot } from "./snapshot.js";

export const RESCAN_TEXT = "the page changed since the scan: rescan";
const CHANGED = "The tab changed. Nothing was put in the field.";
const ACTIVE = new Set(["queued", "running"]);
const WRITABLE = new Set(["text", "textarea"]);
const STALE_REASONS = new Set(["stale-field", "field is no longer on the page"]);

// Where a text came from is the manager's word, never the panel's: every answer carries `own` (true when its text is the applicant's own, which the
// manager judged without the claims rules; false for Claude's text, which it judged by every rule). The panel decides nothing about provenance itself.
export const emptyAnswer = () => ({ n: 0, status: null, text: "", dirty: false, confirm: false, busy: false, error: "", note: "" });

const oneLine = (text) => String(text ?? "").replace(/[\s\u0085]+/g, " ").trim(); // as record.js cleans a row's label
const labelOf = (item, field) => oneLine(item?.label || field.label); // the label record.js rowFor gives that field's row

const holdsValue = (raw) => (Array.isArray(raw) ? raw.some((item) => typeof item === "string" && item.trim() !== "") : typeof raw === "string" && raw.trim() !== "");

/** Whether Copy and Put in field may be used: a draft that passed the check and has not been edited since. */
export const usable = (entry) => entry?.status?.state === "ready" && !entry.dirty && !entry.busy && entry.text !== "";

/** The server's own sentence for a refusal, else a fixed one. */
function sentence(error, what) {
  if (error instanceof ApiError && error.kind === "http" && typeof error.body?.error === "string" && error.body.error !== "") return error.body.error;
  return describeFailure(error, what);
}

export function createAnswerActions(app, { pageFor }) {
  const { state, deps } = app;
  const cancels = new Set();

  const entries = (key) => (isRunKey(key) ? state.applyRun.drafts : state.answers);
  const find = (key) => entries(key).get(key);
  const jobOf = (key) => (isRunKey(key) ? state.applyRun.job : (state.match?.job ?? null));
  const entryFor = (key) => {
    if (!entries(key).has(key)) entries(key).set(key, emptyAnswer());
    return find(key);
  };
  const redraw = (key) => app.rerender(isRunKey(key) ? "applyrun" : "review");

  /** The plan item and scanned field behind a field name, from the scan on screen, or null when the page no longer has it. */
  function locate(key) {
    if (isRunKey(key)) return app.actions.applyQuestion(key);
    const { plan, fields } = state.fill;
    const id = [...fieldKeys(plan, fields)].find(([, name]) => name === key)?.[0];
    const item = plan.find((entry) => entry.id === id);
    const field = fields.find((entry) => entry.id === id);
    return item && field ? { item, field } : null;
  }

  /** Takes the manager's status into the entry. Text the applicant is editing is not overwritten by a poll. */
  function take(entry, answer, sentText) {
    entry.status = answer;
    if (answer.state !== "ready" && answer.state !== "needs-edits") {
      Object.assign(entry, { text: "", dirty: false }); // a held, failed or running draft has no text to show
      return;
    }
    const edited = sentText !== undefined ? entry.text !== sentText : entry.dirty; // typed since the check was sent, or being edited while a poll lands
    if (edited) return;
    Object.assign(entry, { text: typeof answer.text === "string" ? answer.text : "", dirty: false });
  }

  function schedule(key, jobId, entry) {
    const cancel = deps.scheduleTimeout(() => {
      cancels.delete(cancel);
      void poll(key, jobId, entry);
    }, ANSWER_POLL_MS);
    cancels.add(cancel);
  }

  async function poll(key, jobId, entry) {
    if (find(key) !== entry || !ACTIVE.has(entry.status?.state)) return;
    try {
      take(entry, (await app.client.answerStatus(jobId, entry.n)).answer);
      Object.assign(entry, { error: "", failures: 0 });
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        Object.assign(entry, { status: null, error: "The manager no longer has this draft. Draft it again." });
        return redraw(key);
      }
      entry.failures = (entry.failures ?? 0) + 1;
      const said = sentence(error, "Could not read the draft's progress");
      if (entry.failures >= ANSWER_POLL_FAILURES) { // a revoked token or a stopped manager does not mend itself: stop asking and say so
        Object.assign(entry, { status: null, failures: 0, error: `${said} The panel stopped checking. Draft it again.` });
        return redraw(key);
      }
      entry.error = said; // the next poll tries again
    }
    redraw(key);
    if (ACTIVE.has(entry.status?.state)) schedule(key, jobId, entry);
  }

  function askDraft(key) {
    const entry = entryFor(key);
    if (entry.busy || ACTIVE.has(entry.status?.state)) return;
    Object.assign(entry, { confirm: true, error: "", note: "" });
    redraw(key);
  }

  function cancelDraft(key) {
    const entry = find(key);
    if (!entry) return;
    entry.confirm = false;
    redraw(key);
  }

  async function draftAnswer(key) {
    const entry = find(key);
    const job = jobOf(key);
    if (!entry || !entry.confirm || entry.busy || !job) return;
    const hit = locate(key);
    if (!hit || !canDraft(job)) {
      Object.assign(entry, { confirm: false, error: hit ? "This job cannot take a drafted answer at its status." : RESCAN_TEXT });
      return redraw(key);
    }
    const chars = answerChars(hit.field);
    if (chars === null || !isFreeText(hit.item, hit.field, { onLinkedIn: !isRunKey(key) && isLinkedInUrl(state.tab?.url) })) { // the button is not drawn for these; the paid step checks again
      Object.assign(entry, { confirm: false, error: "This question cannot take a drafted answer." });
      return redraw(key);
    }
    Object.assign(entry, { busy: true, error: "", note: "" });
    redraw(key);
    try {
      const { answer } = await app.client.answerStart(job.id, String(hit.item.label ?? "").slice(0, MAX_QUESTION_CHARS), chars);
      Object.assign(entry, { n: answer.n, text: "", dirty: false, confirm: false });
      take(entry, answer);
      schedule(key, job.id, entry);
    } catch (error) {
      Object.assign(entry, { confirm: false, error: sentence(error, "Could not start the draft") });
    } finally {
      entry.busy = false;
      redraw(key);
    }
  }

  function editAnswer(key, text) {
    const entry = find(key);
    if (!entry) return;
    entry.text = String(text);
    entry.dirty = !(entry.status?.state === "ready" && entry.text === entry.status.text);
  }

  async function checkAnswer(key) {
    const entry = find(key);
    if (!entry || entry.busy || !entry.dirty || !jobOf(key) || entry.n < 1 || entry.text.trim() === "") return;
    const sent = entry.text;
    Object.assign(entry, { busy: true, error: "", note: "" });
    redraw(key);
    try {
      take(entry, (await app.client.answerCheck(jobOf(key).id, entry.n, sent)).answer, sent); // the answer's own flag and text are what Put in field records
    } catch (error) {
      entry.error = sentence(error, "Could not check the text");
    } finally {
      entry.busy = false;
      redraw(key);
    }
  }

  async function copyDraft(key) {
    const entry = find(key);
    if (!usable(entry)) return;
    try {
      await deps.clipboard.writeText(entry.text);
      entry.error = "";
      entry.note = "Copied.";
    } catch {
      entry.note = "";
      entry.error = "Copy failed: the clipboard was not available.";
    }
    redraw(key);
  }

  /**
   * When Fill and attach kept a record snapshot for this tab and job, take the rows again so the drafted answer is in what the "Looks submitted"
   * tap records (its address, ATS and file names stay as they were). A failure here never fails Put in field: the snapshot stays as it was.
   */
  async function refreshSnapshot(snap, page) {
    try {
      const session = deps.chrome.storage.session;
      const kept = await getRecordSnapshot(session, snap.tabId);
      if (!kept || kept.job !== snap.job.id) return;
      const { fields, plan, written, generated } = snap.fill;
      const seen = fields.length === 0 ? {} : await page.readBack(fields.map((field) => field.id));
      // Merge into the kept rows: the fields read now replace or add their rows, the rows of other fields (an earlier step of the form) stay.
      const now = snapshotRows(recordRows(plan, seen, fields, written, generated), plan);
      // A row of an earlier step goes only when a field of this page with the same label holds a value now; an empty or unreadable one replaces nothing.
      const labels = new Set(fields.filter((field) => holdsValue(seen[field.id])).map((field) => labelOf(plan.find((item) => item.id === field.id), field)).filter((label) => label !== ""));
      const earlier = (Array.isArray(kept.rows) ? kept.rows : []).filter((row) => !labels.has(oneLine(row?.label)));
      await saveRecordSnapshot(session, snap.tabId, { ...kept, rows: [...earlier, ...now] });
    } catch {
      // the snapshot stays as Fill and attach left it
    }
  }

  /** Puts the checked draft into its field on this click. The page scripts refuse LinkedIn as well; so does this, before anything is sent. */
  async function putAnswer(key) {
    const entry = find(key);
    if (isRunKey(key) || !usable(entry) || !state.match || !state.tab || state.fill.busy || onRunTab(state)) return;
    const snap = takeSnapshot(app);
    if (isLinkedInUrl(snap.url)) {
      entry.error = LINKEDIN_TEXT;
      return redraw(key);
    }
    const hit = locate(key);
    if (!hit) {
      entry.error = RESCAN_TEXT;
      return redraw(key);
    }
    if (!WRITABLE.has(hit.item.widget)) {
      entry.error = "Only a text box or a text area takes a drafted answer.";
      return redraw(key);
    }
    Object.assign(entry, { busy: true, error: "", note: "" });
    redraw(key);
    const text = entry.text;
    const answer = entry.status; // the manager's last answer for this text, as it stood when the click began
    try {
      const page = pageFor(snap);
      await page.ensure(); // the click's own permission request, if the page has not been granted yet
      await assertCurrent(app, snap, CHANGED, { live: true });
      const result = await page.apply([{ ...hit.item, action: "fill", value: text }], true);
      if (result.submitStopped === true) entry.error = SUBMIT_STOPPED;
      if (Array.isArray(result.filled) && result.filled.includes(hit.item.id)) {
        // Generated and guarded only when the manager's last answer said `own: false` (Claude's text, judged by every rule) and the text put in is
        // exactly that answer's text. Anything else is the applicant's: recorded as user.
        if (answer?.state === "ready" && answer.own === false && text === answer.text) snap.fill.generated.set(key, text);
        else snap.fill.generated.delete(key);
        entry.note = "Put in the field. Read it before you submit.";
        await refreshSnapshot(snap, page);
      } else {
        const reason = Array.isArray(result.skipped) ? result.skipped.find((entryRow) => entryRow.id === hit.item.id)?.reason : undefined;
        entry.error = reason === undefined || STALE_REASONS.has(reason) ? RESCAN_TEXT : `Could not put the answer in the field: ${reason}.`;
      }
    } catch (error) {
      if (error instanceof TabChanged) setNotice(app, "tab-changed", error.message, error.unprocessed);
      else entry.error = describeFailure(error, "Put in field failed");
    } finally {
      entry.busy = false;
      redraw(key);
    }
  }

  function answersStop() {
    for (const cancel of cancels) cancel();
    cancels.clear();
  }

  return { askDraft, cancelDraft, draftAnswer, editAnswer, checkAnswer, copyDraft, putAnswer, answersStop };
}
