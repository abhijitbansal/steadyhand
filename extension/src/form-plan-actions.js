// form-plan-actions.js: "Plan with Claude". The panel reads the open form, asks the manager for a plan on the applicant's confirmed click, polls it, takes the
// applicant's answers, approvals and choices (each stored by the manager), and on one more press, Fill with plan, types and attaches what the manager's checked
// plan says through the same executors as Fill and attach. The panel decides nothing about the plan: the manager checks it, the page scripts refuse what they
// refuse, and the report says what went in and why the rest did not.
//
//   askPlan        the first press: reads the form (no write) and shows the confirmation. Sends nothing. With `rest` (Plan the rest, after a fill) only the
//                  fields that are still empty and not the applicant's are planned; it is the same confirmation, route and daily limit, and never starts by itself.
//   startPlan      the confirmation's own button: opens each dropdown once to read its options (form-plan-options.js; nothing is chosen), then starts the plan. The server refuses it without confirm: true and caps the starts at its own daily limit.
//   cancelAsk      Not now.  cancelPlan  stops a waiting or running plan.
//   setTyped / editDraft / cancelEdit   what the applicant is typing: kept in the panel, sent by nothing until a Save press (a text edit costs one answer check).
//   saveAnswer, saveDraftEdit, useDraft, chooseOption, saveToBank   one stored change each, on a press.
//   fillWithPlan   the one write to the page (form-plan-fill.js).
//   formPlanSync   restores the plan for this tab after a reopen: the stored inventory and report, the answers and approvals from the manager.
//
// Nothing here writes to the page, and nothing runs on a LinkedIn page.

import { onRunTab } from "./apply-run-flow.js";
import { ApiError } from "./api.js";
import { ANSWER_POLL_FAILURES, ANSWER_POLL_MS } from "./answer-flow.js";
import { canSaveToBank, isApplicantsOwn } from "./bank-save-actions.js";
import { dropFormPlan, getFormPlan, saveFormPlan } from "./bindings.js";
import { LINKEDIN_TEXT, SUBMIT_STOPPED, describeFailure } from "./fill-actions.js";
import { createFormPlanFill, sentence } from "./form-plan-fill.js";
import { GATE_TEXT, MAX_PLAN_ANSWER, MAX_PLAN_DRAFT_EDIT, NO_FIELDS_TEXT, NO_REST_TEXT, PLAN_ACTIVE, TOO_MANY_TEXT, buildInventory, pageKey } from "./form-plan-flow.js";
import { withDropdownOptions } from "./form-plan-options.js";
import { restOf } from "./form-plan-rows.js";
import { isLinkedInUrl, normalizeUrl } from "./match.js";
import { planAts } from "./record-flow.js";
import { TabChanged, assertCurrent, setNotice, takeSnapshot } from "./snapshot.js";

const ASK_CHANGED = "The tab changed. The form was not planned.";
const GONE_TEXT = "The manager no longer has this plan. Plan again.";
const RUNNING_TEXT = "A plan for this form was already being made, so it is shown here.";
const READING_TEXT = "Reading what each dropdown offers. The lists open and close by themselves; nothing is chosen.";
const CHANGED_TEXT = "The page changed an answer while its list was open. Check:";
const OTHER_TAB_TEXT = "A plan for this job is being made in another tab. Wait for it to finish, then plan this form.";

/** The plan of one tab and job: what the manager said (status), the inventory this panel sent (planned), the last report, and what the applicant is typing. */
export const emptyFormPlan = () => ({
  loaded: false, busy: false, filling: false, cancelled: false, error: "", message: "", confirm: false, rest: false, pending: null,
  job: "", n: 0, tabId: 0, url: "", status: null, planned: [], left: [], report: null, failures: 0,
  typed: new Map(), editing: new Set(), rowBusy: new Set(), rowError: new Map(), rowNote: new Map(),
});

export function createFormPlanActions(app, { openForm }) {
  const { state, deps } = app;
  const cancels = new Set();
  const redraw = () => app.rerender("fill");
  const emptyStatus = (n) => ({ n, state: "running", rows: [], findings: [], drafts: {}, user: { answers: {}, approvals: {}, choices: {} } });

  /** Keeps the inventory and the report for the tab (not the plan, not a value): a failure only means a reopen loses the report. */
  async function persist(fp) {
    if (!fp.tabId || fp.n < 1) return;
    try {
      await saveFormPlan(deps.chrome.storage.session, fp.tabId, { job: fp.job, n: fp.n, url: fp.url, planned: fp.planned, left: fp.left, report: fp.report });
    } catch {
      // the plan works without it
    }
  }

  /** The manager's status of the plan (the one place the status route is called). */
  const readStatus = async (fp) => (await app.client.formPlanStatus(fp.job, fp.n)).plan;

  function take(fp, plan) {
    fp.status = plan;
    if (plan.state === "held") fp.typed = new Map(); // a held plan touched a withheld value: nothing typed against it stays
  }

  /** The manager no longer has the plan (404): it goes from the panel and from the tab's stored entry, so a reopen does not ask again. */
  function dropPlan(fp, message) {
    const { tabId } = fp;
    Object.assign(fp, { status: null, n: 0, report: null, planned: [], cancelled: false, error: message });
    if (tabId) void dropFormPlan(deps.chrome.storage.session, tabId).catch(() => undefined);
  }

  function schedule(fp) {
    const cancel = deps.scheduleTimeout(() => {
      cancels.delete(cancel);
      void poll(fp);
    }, ANSWER_POLL_MS);
    cancels.add(cancel);
  }

  async function poll(fp) {
    if (state.formPlan !== fp || !PLAN_ACTIVE.has(fp.status?.state)) return;
    try {
      take(fp, await readStatus(fp));
      Object.assign(fp, { error: "", failures: 0 });
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        dropPlan(fp, GONE_TEXT);
        return redraw();
      }
      fp.failures += 1;
      const said = sentence(error, "Could not read the plan's progress");
      if (fp.failures >= ANSWER_POLL_FAILURES) { // a revoked token or a stopped manager does not mend itself: stop asking and say so
        Object.assign(fp, { status: null, failures: 0, error: `${said} The panel stopped checking. Plan again.` });
        return redraw();
      }
      fp.error = said; // the next poll tries again
    }
    redraw();
    if (PLAN_ACTIVE.has(fp.status?.state)) schedule(fp);
  }

  /** Makes a started plan (or one the manager already had for the job) this tab's plan, keeps its inventory and starts polling it. */
  function adoptPlan(fp, snap, plan, planned) {
    Object.assign(fp, {
      job: snap.job.id, n: plan.n, tabId: snap.tabId, url: pageKey(snap.url), status: plan, planned, left: fp.rest ? fp.left : [], report: null, failures: 0,
      confirm: false, pending: null, cancelled: false, typed: new Map(), editing: new Set(), rowError: new Map(), rowNote: new Map(),
    });
    void persist(fp);
    if (PLAN_ACTIVE.has(plan.state)) schedule(fp);
  }

  /** The first press: reads the form on this click (no write), builds the inventory and shows the confirmation. A form with nothing to plan says so and goes no further. */
  async function askPlan({ rest = false } = {}) {
    const fp = state.formPlan;
    if (!state.match || !state.tab || fp.busy || state.fill.busy || PLAN_ACTIVE.has(fp.status?.state) || onRunTab(state)) return;
    const snap = takeSnapshot(app);
    if (isLinkedInUrl(snap.url) || snap.job.status !== "tailored") return;
    const fill = snap.fill;
    Object.assign(fp, { busy: true, error: "", message: "", confirm: false, pending: null });
    fill.busy = true;
    state.notice = null;
    app.rerender("job");
    redraw();
    try {
      const page = await openForm(snap); // first: the permission request stays next to the click; this also finds the frame the form lives in
      let fields = await page.scan();
      if (rest) fields = restOf(fields, await page.readBack(fields.map((field) => field.id)), fp.left, fp.planned);
      await assertCurrent(app, snap, ASK_CHANGED);
      const files = fields.filter((field) => field.widget === "file");
      const info = files.length === 0 ? {} : await page.fileInfo(files.map((field) => field.id));
      await assertCurrent(app, snap, ASK_CHANGED);
      const inventory = buildInventory(fields, info);
      if (inventory.tooMany) fp.error = TOO_MANY_TEXT;
      else if (!inventory.plannable || (rest && inventory.planned.every((field) => isApplicantsOwn(field.label)))) fp.message = rest ? NO_REST_TEXT : NO_FIELDS_TEXT;
      else Object.assign(fp, { pending: inventory, confirm: true, rest });
    } catch (error) {
      if (error instanceof TabChanged) setNotice(app, "tab-changed", error.message, error.unprocessed);
      else fp.error = describeFailure(error, "Could not read the form");
    } finally {
      fill.busy = false;
      fp.busy = false;
      redraw();
    }
  }

  function cancelAsk() {
    const fp = state.formPlan;
    Object.assign(fp, { confirm: false, pending: null });
    redraw();
  }

  /** The confirmation's own button: the one place a plan starts. */
  async function startPlan() {
    const fp = state.formPlan;
    if (!fp.confirm || !fp.pending || fp.busy || !state.match || !state.tab) return;
    const snap = takeSnapshot(app);
    const { body, planned } = fp.pending;
    if (isLinkedInUrl(snap.url) || snap.job.status !== "tailored") {
      Object.assign(fp, { confirm: false, pending: null, error: isLinkedInUrl(snap.url) ? LINKEDIN_TEXT : GATE_TEXT });
      return redraw();
    }
    Object.assign(fp, { busy: true, error: "", message: READING_TEXT });
    snap.fill.busy = true; // no fill may run while the lists open and close
    redraw();
    try {
      const page = await openForm(snap); // first: a permission request must stay next to the click
      const onPage = () => assertCurrent(app, snap, ASK_CHANGED, { live: true });
      await onPage();
      const read = await withDropdownOptions(page, body.fields, planned, onPage);
      await onPage();
      const answer = await app.client.formPlan(snap.job.id, { ats: planAts(snap.job, snap.url), url: normalizeUrl(snap.url), ...body, fields: read.fields });
      adoptPlan(fp, snap, answer.plan, planned);
      fp.error = [read.submitStopped ? SUBMIT_STOPPED : "", read.changed.length > 0 ? `${CHANGED_TEXT} ${read.changed.join("; ")}.` : ""].filter(Boolean).join(" ");
    } catch (error) {
      Object.assign(fp, { confirm: false, pending: null });
      const running = error instanceof ApiError && error.status === 409 && error.body?.code === "running" && Number.isInteger(error.body?.n) ? error.body.n : 0;
      if (error instanceof TabChanged) setNotice(app, "tab-changed", error.message, error.unprocessed);
      else if (running > 0) {
        // The manager's conflict is per job. The plan running is this tab's own only when this tab's stored entry holds that plan for this page: that
        // entry has the inventory the plan was made from. Any other plan (another tab, another page) was made from a form this panel never sent.
        const kept = await getFormPlan(deps.chrome.storage.session, snap.tabId).catch(() => null);
        if (kept && kept.job === snap.job.id && kept.n === running && kept.url === pageKey(snap.url)) {
          adoptPlan(fp, snap, emptyStatus(running), kept.planned);
          fp.message = RUNNING_TEXT;
        } else fp.error = OTHER_TAB_TEXT;
      } else fp.error = sentence(error, "Could not start the plan");
    } finally {
      if (fp.message === READING_TEXT) fp.message = "";
      snap.fill.busy = false;
      fp.busy = false;
      redraw();
    }
  }

  async function cancelPlan() {
    const fp = state.formPlan;
    if (fp.n < 1 || fp.busy || !PLAN_ACTIVE.has(fp.status?.state)) return;
    fp.busy = true;
    redraw();
    try {
      await app.client.formPlanCancel(fp.job, fp.n);
      fp.cancelled = true; // so a plan.json the stopped run left behind is not blamed on Claude's check (view-form-plan.js)
      take(fp, await readStatus(fp));
      fp.error = "";
    } catch (error) {
      fp.error = sentence(error, "Could not cancel the plan");
    } finally {
      fp.busy = false;
      redraw();
    }
  }

  // ---- the applicant's part: typed in the panel, stored by the manager only on a press -------------------------------------------------------------

  const typedKey = (kind, id) => `${kind}:${id}`;

  /** What is being typed in a box. Nothing is sent and nothing is redrawn: the box keeps its focus. */
  function setTyped(kind, id, text) {
    state.formPlan.typed.set(typedKey(kind, id), String(text));
  }

  function editDraft(id) {
    const fp = state.formPlan;
    const draft = fp.status?.drafts?.[String(fp.status.rows.find((row) => row.id === id)?.draft)];
    if (!draft || draft.state === "held") return; // a draft the run never wrote starts as an empty box: the manager takes the applicant's own text for it
    fp.editing.add(id);
    fp.typed.set(typedKey("draft", id), typeof draft.text === "string" ? draft.text : "");
    redraw();
  }

  function cancelEdit(id) {
    const fp = state.formPlan;
    fp.editing.delete(id);
    fp.typed.delete(typedKey("draft", id));
    redraw();
  }

  /** One stored change. Resolves true when the manager took it; the status it answers replaces the one on screen. */
  async function edit(id, change) {
    const fp = state.formPlan;
    if (fp.n < 1 || fp.rowBusy.has(id) || !fp.status || PLAN_ACTIVE.has(fp.status.state)) return false;
    fp.rowBusy.add(id);
    fp.rowError.delete(id);
    fp.rowNote.delete(id);
    redraw();
    try {
      take(fp, (await app.client.formPlanEdit(fp.job, fp.n, { ...change, id })).plan);
      return true;
    } catch (error) {
      fp.rowError.set(id, sentence(error, "Not saved"));
      return false;
    } finally {
      fp.rowBusy.delete(id);
      redraw();
    }
  }

  async function saveAnswer(id) {
    const fp = state.formPlan;
    const text = (fp.typed.get(typedKey("answer", id)) ?? fp.status?.user?.answers?.[id] ?? "").trim();
    if (text === "" || text.length > MAX_PLAN_ANSWER) {
      fp.rowError.set(id, text === "" ? "Type an answer first." : `An answer is at most ${MAX_PLAN_ANSWER} characters.`);
      return redraw();
    }
    if (await edit(id, { kind: "answer", text })) {
      fp.typed.delete(typedKey("answer", id));
      fp.rowNote.set(id, "Saved. It goes in when you press Fill with plan.");
      redraw();
    }
  }

  async function saveDraftEdit(id) {
    const fp = state.formPlan;
    const text = (fp.typed.get(typedKey("draft", id)) ?? "").trim();
    if (text === "" || text.length > MAX_PLAN_DRAFT_EDIT) {
      fp.rowError.set(id, text === "" ? "The answer cannot be empty." : `An answer is at most ${MAX_PLAN_DRAFT_EDIT} characters.`);
      return redraw();
    }
    if (await edit(id, { kind: "draft", text })) {
      fp.editing.delete(id);
      fp.typed.delete(typedKey("draft", id));
      fp.rowNote.set(id, "Saved and checked again. Press Use this answer to put it in the field.");
      redraw();
    }
  }

  /** Use this answer: approves the draft for Fill, or withdraws the approval. */
  async function useDraft(id) {
    const fp = state.formPlan;
    await edit(id, { kind: "approve", value: fp.status?.user?.approvals?.[id] !== true });
  }

  /** The conflict switch: the manager's exact bank match (the default) or Claude's choice. */
  async function chooseOption(id) {
    const fp = state.formPlan;
    await edit(id, { kind: "choice", value: fp.status?.user?.choices?.[id] === "claude" ? "bank" : "claude" });
  }

  /** Save to bank for a question: the applicant's own answer, one new entry, through the existing bank-add action. The plan is not made again. */
  async function savePlanToBank(id) {
    const fp = state.formPlan;
    const field = fp.planned.find((entry) => entry.id === id);
    const item = { action: "manual", widget: field?.widget ?? "", label: field?.label ?? "" };
    if (!field || fp.rowBusy.has(id)) return;
    if (!canSaveToBank(item)) {
      fp.rowError.set(id, "This question cannot be saved to your answer bank.");
      return redraw();
    }
    const value = fp.typed.get(typedKey("answer", id)) ?? fp.status?.user?.answers?.[id] ?? "";
    if (value.trim() === "") {
      fp.rowError.set(id, "Type an answer first.");
      return redraw();
    }
    fp.rowBusy.add(id);
    fp.rowError.delete(id);
    fp.rowNote.delete(id);
    redraw();
    try {
      const key = await app.actions.saveAnswerToBank(item, value);
      fp.rowNote.set(id, key ? `Saved to your answer bank (${key}).` : "Saved to your answer bank.");
    } catch (error) {
      fp.rowError.set(id, describeFailure(error, "Not saved"));
    } finally {
      fp.rowBusy.delete(id);
      redraw();
    }
  }

  // ---- after a reopen ------------------------------------------------------------------------------------------------------------------------------

  async function restoreStatus(fp) {
    try {
      take(fp, await readStatus(fp));
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) dropPlan(fp, GONE_TEXT);
      else fp.error = sentence(error, "Could not read the plan");
    }
    if (state.formPlan !== fp) return;
    redraw();
    if (PLAN_ACTIVE.has(fp.status?.state)) schedule(fp);
  }

  /** The plan this tab and job had (same page address): the inventory and the report come from session storage, the status, answers and approvals from the manager. */
  async function formPlanSync() {
    const fp = state.formPlan;
    if (fp.loaded || !state.match || !state.tab || typeof state.tab.id !== "number") return;
    fp.loaded = true;
    let kept = null;
    try {
      kept = await getFormPlan(deps.chrome.storage.session, state.tab.id);
    } catch {
      return;
    }
    if (state.formPlan !== fp || !kept || kept.job !== state.match.job.id || kept.url !== pageKey(state.tab.url)) return;
    Object.assign(fp, { job: kept.job, n: kept.n, tabId: state.tab.id, url: kept.url, planned: kept.planned, left: kept.left ?? [], report: kept.report });
    void restoreStatus(fp);
  }

  function formPlanStop() {
    for (const cancel of cancels) cancel();
    cancels.clear();
  }

  const { fillWithPlan } = createFormPlanFill(app, { openForm, redraw, persist });

  return { askPlan, cancelAsk, startPlan, cancelPlan, setTyped, editDraft, cancelEdit, saveAnswer, saveDraftEdit, useDraft, chooseOption, savePlanToBank, fillWithPlan, formPlanSync, formPlanStop };
}
