// view-form-plan.js: "Plan with Claude", inside step 3 (Fill and attach). The first press only reads the form and asks; the confirmation's own button starts
// the plan. Once the manager's checked plan is ready each row says what will happen to that field, takes the applicant's answer, approval or choice, and after
// Fill with plan it says what went in and why the rest did not. Text from the manager, Claude and the page goes in as text only (ui.js).

import { onRunTab } from "./apply-run-flow.js";
import { FAILED_TEXT as DRAFT_FAILED, ruleText } from "./answer-flow.js";
import { DONE_TEXT } from "./attach-actions.js";
import { canSaveToBank } from "./bank-save-actions.js";
import { CANCELLED_TEXT, FAILED_TEXT, GATE_TEXT, HELD_TEXT, NEEDS_EDITS_TEXT, PLAN_ACTIVE, PLAN_CANCELLED_REJECTED_TEXT, PLAN_REJECTED_TEXT, isDraftFinding, planRuleText } from "./form-plan-flow.js";
import { isLinkedInUrl } from "./match.js";
import { isRecorded } from "./record-flow.js";
import { button, el } from "./ui.js";
import { copyButton } from "./view-review.js";

const CONFIRM_TEXT = "Claude reads this form with your job posting, your answer bank and your fact sheet, and plans every field. The panel opens each dropdown for a moment to read its options. It uses your Claude usage and takes a minute or two. Nothing goes into the page until you press Fill with plan.";
const INTRO_TEXT = "Claude plans the whole form: your bank's exact answers, drafts for free-text questions, questions for you. Nothing goes into the page until you press Fill with plan, and nothing is submitted.";
const REST_TEXT = "Only the fields that are still empty and not yours are planned. A draft you did not use, or an answer you did not save, is planned again.";
const TAG = { bank: "Bank answer", copy: "Copy only", draft: "Draft", ask: "Your answer", attach: "Attach", yours: "Yours" };
const OUTCOME_TAG = { filled: "Filled", "not-filled": "Not filled", pending: "Waiting", yours: "Yours to give" };

const GUARD_CLEAN = "Guard: clean";

const findingList = (status) => (Array.isArray(status.findings) ? status.findings : []);

/** A plan with a finding of its own (not one in a draft) cannot be mended in the panel: no edit clears it, only a new plan does. */
const planRejected = (status) => status?.state === "needs-edits" && findingList(status).some((finding) => !isDraftFinding(finding));

function stateLine(fp) {
  const state = fp.status?.state;
  const say = (text, role = "form-plan-state") => el("p", { "data-role": role, class: "state-line", role: "status" }, text);
  if (planRejected(fp.status)) return el("p", { "data-role": "form-plan-rejected", class: "error", role: "alert" }, fp.cancelled ? PLAN_CANCELLED_REJECTED_TEXT : PLAN_REJECTED_TEXT);
  switch (state) {
    case "queued": return say("Waiting for a free slot to plan this form.");
    case "running": return say("Claude is planning this form. You can keep working.");
    case "cancelled": return say(CANCELLED_TEXT);
    case "held": return el("p", { "data-role": "form-plan-held", class: "error", role: "alert" }, HELD_TEXT);
    case "failed": return el("p", { "data-role": "form-plan-failed", class: "error", role: "alert" }, FAILED_TEXT);
    case "needs-edits": return say(NEEDS_EDITS_TEXT);
    case "ready": return say("The plan is ready. Check each row, then press Fill with plan.");
    default: return null;
  }
}

/**
 * The findings of a plan that needs edits: one sentence per rule, never the matched text. A rule is `draft-<n>:<rule>` for a draft's own (edit the
 * drafts below). A plan with a rule of its own lists those only, in the plan's words; the applicant plans again.
 */
function findings(status) {
  const list = findingList(status);
  if (status.state !== "needs-edits" || list.length === 0) return null;
  if (planRejected(status)) {
    const sentences = [...new Set(list.filter((finding) => !isDraftFinding(finding)).map((finding) => planRuleText(String(finding.rule))))];
    return el("div", { "data-role": "form-plan-findings" }, el("ul", {}, sentences.map((sentence) => el("li", {}, sentence))));
  }
  return el("div", { "data-role": "form-plan-findings" },
    el("p", { class: "error" }, "These need edits before you fill:"),
    el("ul", {}, list.map((finding) => el("li", {}, ruleText(String(finding.rule).split(":").pop())))));
}

const labelOf = (fp, row) => fp.planned.find((field) => field.id === row.id)?.label || (typeof row.question === "string" && row.question !== "" ? row.question : row.id);

function rowNote(fp, id) {
  return [
    fp.rowNote.has(id) ? el("p", { "data-role": "plan-row-note", class: "meta", role: "status" }, fp.rowNote.get(id)) : null,
    fp.rowError.has(id) ? el("p", { "data-role": "plan-row-error", class: "error", role: "alert" }, fp.rowError.get(id)) : null,
  ];
}

function askBlock(app, fp, row, label, widget) {
  const busy = fp.rowBusy.has(row.id);
  const typed = fp.typed.get(`answer:${row.id}`) ?? fp.status.user?.answers?.[row.id] ?? "";
  const box = el("textarea", {
    name: "plan-answer", rows: "3", "aria-label": `Your answer to: ${label}`, value: typed, disabled: busy,
    on: { input: (event) => app.actions.setTyped("answer", row.id, event.target.value) },
  });
  const canBank = canSaveToBank({ action: "manual", widget, label });
  return el("div", { class: "plan-ask" },
    typeof row.question === "string" && row.question !== "" ? el("p", { "data-role": "plan-question" }, row.question) : null,
    box,
    el("div", { class: "row quiet-row" },
      button("Save answer", "save-plan-answer", () => app.actions.saveAnswer(row.id), { class: "quiet", disabled: busy }),
      canBank ? button("Save to bank", "save-plan-bank", () => app.actions.savePlanToBank(row.id), { class: "quiet", disabled: busy }) : null));
}

function draftBlock(app, fp, row) {
  const draft = fp.status.drafts?.[String(row.draft)];
  if (!draft) return el("p", { class: "meta" }, "No draft came with this row.");
  if (draft.state === "held") return el("p", { "data-role": "plan-draft-held", class: "error", role: "alert" }, HELD_TEXT);
  // A draft the run never wrote has no text: the manager still takes the applicant's own text for it, so the row offers Edit with an empty box.
  const missing = draft.state === "failed" || typeof draft.text !== "string";
  const failedNote = el("p", { "data-role": "plan-draft-failed", class: "error", role: "alert" }, `The draft ${DRAFT_FAILED[draft.error] ?? "could not be made"}.`);
  const busy = fp.rowBusy.has(row.id);
  const approved = fp.status.user?.approvals?.[row.id] === true;
  const found = Array.isArray(draft.findings) ? draft.findings : [];
  const guard = found.length === 0
    ? el("p", { "data-role": "plan-draft-guard", class: "meta" }, GUARD_CLEAN)
    : el("div", { "data-role": "plan-draft-guard" }, el("p", { class: "error" }, "This draft needs edits before you use it:"), el("ul", {}, found.map((f) => el("li", {}, ruleText(f.rule)))));
  const text = fp.editing.has(row.id)
    ? el("textarea", { name: "plan-draft-text", rows: "7", "aria-label": "Drafted answer", value: fp.typed.get(`draft:${row.id}`) ?? (typeof draft.text === "string" ? draft.text : ""), disabled: busy, on: { input: (event) => app.actions.setTyped("draft", row.id, event.target.value) } })
    : missing ? failedNote : el("p", { "data-role": "plan-draft-text", class: "draft-text" }, draft.text);
  return el("div", { class: "plan-draft" },
    fp.editing.has(row.id) && missing ? failedNote : null,
    text,
    guard,
    el("div", { class: "row quiet-row" },
      fp.editing.has(row.id)
        ? [button("Save edit", "save-plan-draft", () => app.actions.saveDraftEdit(row.id), { class: "quiet", disabled: busy }), button("Cancel edit", "cancel-plan-draft", () => app.actions.cancelEdit(row.id), { class: "quiet", disabled: busy })]
        : [
          button("Use this answer", "use-plan-draft", () => app.actions.useDraft(row.id), { class: approved ? "primary" : "quiet", "aria-pressed": approved ? "true" : "false", disabled: busy || missing || found.length > 0 }),
          button("Edit", "edit-plan-draft", () => app.actions.editDraft(row.id), { class: "quiet", disabled: busy }),
        ]));
}

const nonEmpty = (value) => (typeof value === "string" && value !== "" ? value : "");
const answerNote = (option) => (nonEmpty(option) ? ` (answer: ${option})` : "");

/**
 * The bank entry (key and option) Fill will use for a bank row. A conflict row is Claude's own choice (`row.key`, `row.option`); the exact match from the
 * applicant's bank is `conflict.hint_key` and `conflict.hint_option`, and it is the default until the applicant switches to Claude's.
 */
function chosenEntry(fp, row) {
  const conflict = row.conflict && typeof row.conflict === "object" ? row.conflict : null;
  if (!conflict || fp.status.user?.choices?.[row.id] === "claude") return { key: row.key, option: row.option };
  return { key: conflict.hint_key, option: conflict.hint_option };
}

/** An exact bank match with a different suggestion from Claude: the exact match is the default, the applicant may switch. */
function conflictBlock(app, fp, row) {
  const conflict = row.conflict;
  if (row.action !== "bank" || !conflict || typeof conflict !== "object") return null;
  const claude = fp.status.user?.choices?.[row.id] === "claude";
  return el("div", { class: "plan-conflict-box" },
    el("p", { "data-role": "plan-conflict", class: "meta" }, `Your bank entry ${conflict.hint_key}${answerNote(conflict.hint_option)} matches this question exactly. Claude suggests ${row.key}${answerNote(row.option)} instead.`),
    el("p", { "data-role": "plan-chosen", class: "meta" }, claude ? "Using: Claude's choice" : "Using: your bank entry"),
    button(claude ? "Use the bank entry" : "Use Claude's choice", "plan-switch", () => app.actions.chooseOption(row.id), { class: "quiet", disabled: fp.rowBusy.has(row.id) }));
}

function outcomeLine(entry) {
  if (!entry) return null;
  return el("p", { "data-role": "plan-outcome", class: entry.outcome === "not-filled" ? "error" : "meta" }, OUTCOME_TAG[entry.outcome] ?? entry.outcome, entry.why ? `: ${entry.why}` : "");
}

function planRow(app, fp, row, reported) {
  const label = labelOf(fp, row);
  const widget = fp.planned.find((field) => field.id === row.id)?.widget ?? "";
  const entry = reported.get(row.id);
  const chosen = row.action === "bank" ? chosenEntry(fp, row) : null;
  return el("li", { "data-role": "form-plan-row", "data-label": label, "data-plan-action": row.action, "data-outcome": entry?.outcome },
    el("span", { class: "label" }, label || "(no label)"),
    el("span", { class: "tag" }, TAG[row.action] ?? row.action),
    chosen && nonEmpty(chosen.key) ? el("span", { "data-role": "plan-filled-key", class: "meta" }, chosen.key) : null,
    chosen && nonEmpty(chosen.option) ? el("span", { "data-role": "plan-filled-option", class: "meta" }, `option: ${chosen.option}`) : null,
    row.action === "attach" && row.file ? el("span", { class: "meta" }, `attach: ${row.file}`) : null,
    row.reason ? el("span", { class: "meta" }, row.reason) : null,
    row.action === "copy" && typeof row.key === "string" && row.key !== "" ? copyButton(app, row.key) : null,
    row.action === "ask" ? askBlock(app, fp, row, label, widget) : null,
    row.action === "draft" ? draftBlock(app, fp, row) : null,
    conflictBlock(app, fp, row),
    outcomeLine(entry),
    rowNote(fp, row.id));
}

function summary(report) {
  const count = (outcome) => report.rows.filter((entry) => entry.outcome === outcome).length;
  return el("p", { "data-role": "form-plan-summary", class: "meta" },
    `Filled ${count("filled")} · Not filled ${count("not-filled")} · Waiting for you ${count("pending")} · Yours to give ${count("yours")}`);
}

/** Required and still empty: first, because the form will not go without them. */
function neededBlock(report) {
  const needed = report.rows.filter((entry) => entry.needed === true);
  if (needed.length === 0) return null;
  return el("div", { "data-role": "form-plan-needed" },
    el("p", { class: "error" }, "Required and still empty:"),
    el("ul", {}, needed.map((entry) => el("li", {}, entry.label || "(no label)", entry.why ? `: ${entry.why}` : ""))));
}

/** The report of the last Fill with plan: what it says to the applicant first, then the counts. The rows carry their own outcome. */
function reportBlock(fp) {
  if (!fp.report) return null;
  return el("div", { "data-role": "form-plan-report" },
    el("p", { "data-role": "form-plan-done", class: "notice" }, DONE_TEXT),
    neededBlock(fp.report),
    summary(fp.report));
}

function confirmBlock(app, fp) {
  return el("div", { "data-role": "form-plan-confirm", role: "group", "aria-label": "Confirm Plan with Claude" },
    el("p", {}, CONFIRM_TEXT),
    fp.rest ? el("p", { "data-role": "form-plan-rest" }, REST_TEXT) : null,
    el("div", { class: "row" },
      button("Yes, plan it", "confirm-plan", () => app.actions.startPlan(), { class: "primary", disabled: fp.busy }),
      button("Not now", "cancel-plan-ask", () => app.actions.cancelAsk(), { disabled: fp.busy })));
}

/** The section under the Fill and attach buttons: null on LinkedIn and for a recorded job, the gate sentence for a job without approved documents. */
export function renderFormPlan(app) {
  const { match, tab, formPlan: fp, fill } = app.state;
  if (!match || !tab || isLinkedInUrl(tab.url) || isRecorded(match.job)) return null;
  if (match.job.status !== "tailored") return el("div", { "data-role": "form-plan" }, el("p", { "data-role": "form-plan-gate", class: "meta" }, GATE_TEXT));
  const status = fp.status;
  const active = PLAN_ACTIVE.has(status?.state);
  const showRows = status && (status.state === "ready" || (status.state === "needs-edits" && !planRejected(status)));
  const again = planRejected(status) || status?.state === "failed";
  const reported = new Map((fp.report?.rows ?? []).map((entry) => [entry.id, entry]));
  const taken = onRunTab(app.state); // Claude is filling this tab
  const planning = fp.busy || fp.confirm || taken;
  return el("div", { "data-role": "form-plan", class: "form-plan" },
    el("h3", {}, "Plan with Claude"),
    status || fp.confirm ? null : el("p", { class: "meta" }, INTRO_TEXT),
    fp.confirm ? confirmBlock(app, fp) : active || fp.filling ? null : button(again ? "Plan again" : "Plan with Claude", "plan-claude", () => app.actions.askPlan(), { class: "quiet", disabled: planning || fill.busy }),
    fp.message ? el("p", { "data-role": "form-plan-message", class: "meta", role: "status" }, fp.message) : null,
    fp.error ? el("p", { "data-role": "form-plan-error", class: "error", role: "alert" }, fp.error) : null,
    status ? stateLine(fp) : null,
    status && active ? button("Cancel plan", "cancel-plan", () => app.actions.cancelPlan(), { class: "quiet", disabled: fp.busy }) : null,
    status ? findings(status) : null,
    showRows ? el("ul", { "data-role": "form-plan-rows", class: "plan" }, status.rows.map((row) => planRow(app, fp, row, reported))) : null,
    showRows ? button("Fill with plan", "fill-plan", () => app.actions.fillWithPlan(), { class: "primary", disabled: taken || status.state !== "ready" || fp.busy || fp.filling || fill.busy }) : null,
    reportBlock(fp),
    fp.report && !fp.confirm && !active ? button("Plan the rest", "plan-rest", () => app.actions.askPlan({ rest: true }), { class: "quiet", disabled: planning || fp.filling || fill.busy }) : null);
}
