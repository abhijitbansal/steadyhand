// view-answer.js: Draft answer, under a free-text question in the Review list. The first click asks; the confirmation's own button starts the run.
// A draft is text from Claude (through the manager): it goes in as text only (ui.js). Copy and Put in field are off until the text has passed
// the manager's check; a held draft shows no text at all.

import { FAILED_TEXT, HELD_TEXT, canDraft, isFreeText, ruleText } from "./answer-flow.js";
import { usable } from "./answer-actions.js";
import { isLinkedInUrl } from "./match.js";
import { el, button } from "./ui.js";

const CONFIRM_TEXT = "Claude drafts this answer from the job posting and your fact sheet. It uses your Claude usage and takes about a minute. Nothing goes into the page until you press Put in field.";

const RUN_CONFIRM_TEXT = "Claude drafts this answer from the job posting and your fact sheet. It uses your Claude usage and takes about a minute. Nothing goes into the form until you press Use this.";

function statusLine(entry) {
  const status = entry.status;
  if (!status) return null;
  const say = (text, role) => el("p", { "data-role": role, class: "meta", role: "status" }, text);
  switch (status.state) {
    case "queued": return say("Waiting for a free slot to draft this answer.", "answer-queued");
    case "running": return say("Claude is drafting this answer. You can keep working.", "answer-running");
    case "held": return el("p", { "data-role": "answer-held", class: "error", role: "alert" }, HELD_TEXT);
    case "failed": return el("p", { "data-role": "answer-failed", class: "error", role: "alert" }, `The draft ${FAILED_TEXT[status.error] ?? "could not be made"}. Try again.`);
    case "cancelled": return say("The draft was cancelled.", "answer-cancelled");
    default: return null;
  }
}

/** The editable draft, what the check found, and the three buttons. The buttons follow the text in place as the applicant types. */
function draftBlock(app, key, entry, use, drop) {
  const findings = Array.isArray(entry.status?.findings) ? entry.status.findings : [];
  const check = button("Check my edit", "check-answer", () => app.actions.checkAnswer(key));
  const copy = button("Copy", "copy-draft", () => app.actions.copyDraft(key));
  const put = use ? button(use.label, use.action, use.press, { class: "primary" }) : button("Put in field", "put-answer", () => app.actions.putAnswer(key), { class: "primary" });
  const sync = () => {
    check.disabled = !entry.dirty || entry.busy;
    copy.disabled = !usable(entry);
    put.disabled = !usable(entry);
  };
  sync();
  const area = el("textarea", { name: "answer-text", rows: "7", "aria-label": "Drafted answer", value: entry.text, on: { input: (event) => { app.actions.editAnswer(key, event.target.value); sync(); } } });
  return el("div", { "data-role": "answer-draft" },
    area,
    entry.status.state === "needs-edits" && findings.length > 0
      ? el("div", { "data-role": "answer-findings" }, el("p", { class: "error" }, "This draft needs edits before you use it:"), el("ul", {}, findings.map((finding) => el("li", {}, ruleText(finding.rule)))))
      : null,
    entry.dirty ? el("p", { "data-role": "answer-dirty", class: "meta" }, "You changed the text. Press Check my edit before you copy or use it.") : null,
    el("div", { class: "row" }, check, copy, put, drop ? button("Write my own", "drop-draft", drop, { class: "quiet" }) : null));
}

const ofReview = (app, key) => ({ job: app.state.match.job, entry: app.state.answers.get(key) ?? null, onLinkedIn: isLinkedInUrl(app.state.tab?.url) });

/**
 * The answer box under one plan row, or null when the field is not one a draft can be asked for. `key` is the field's name (record-flow.js fieldKeys).
 * A question of an Apply run passes its own job, draft and `use` button (view-apply-run.js): its text goes to the run, not into the field.
 */
export function renderAnswer(app, item, field, key, { job, entry, onLinkedIn, use, drop } = ofReview(app, key)) {
  if (!isFreeText(item, field, { onLinkedIn }) || !canDraft(job) || typeof key !== "string") return null;
  const state = entry?.status?.state ?? null;
  const active = state === "queued" || state === "running";
  const hasText = state === "ready" || state === "needs-edits";
  return el("div", { "data-role": "answer-box", class: "answer" },
    entry?.confirm
      ? el("div", { "data-role": "answer-confirm", role: "group", "aria-label": "Confirm Draft answer" },
        el("p", {}, use ? RUN_CONFIRM_TEXT : CONFIRM_TEXT),
        el("div", { class: "row" },
          button("Yes, draft it", "confirm-draft", () => app.actions.draftAnswer(key), { class: "primary", disabled: entry.busy }),
          button("Not now", "cancel-draft", () => app.actions.cancelDraft(key))))
      : active || hasText ? null : button(state === null ? "Draft answer" : "Draft again", "draft-answer", () => app.actions.askDraft(key), { class: "quiet", disabled: entry?.busy === true }),
    entry ? statusLine(entry) : null,
    entry?.error ? el("p", { "data-role": "answer-error", class: "error", role: "alert" }, entry.error) : null,
    entry?.note ? el("p", { "data-role": "answer-note", class: "meta", role: "status" }, entry.note) : null,
    entry && hasText ? draftBlock(app, key, entry, use, drop) : null);
}
