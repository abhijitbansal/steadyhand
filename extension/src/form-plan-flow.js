// form-plan-flow.js: the pure part of "Plan with Claude": the inventory the panel sends to the manager, the caps the manager holds it to, and the words
// for each state. The caps mirror local/lib/form-plan-input.ts (keep the two in step). Nothing here touches the page or the network.

import { normalizeUrl } from "./match.js";

/** The caps of the manager's request (local/lib/form-plan-input.ts). A longer text is cut, a longer list is refused here before a plan is asked for. */
export const MAX_PLAN_FIELDS = 150;
export const MAX_PLAN_SLOTS = 20;
export const MAX_PLAN_LABEL = 1000;
export const MAX_PLAN_OPTIONS = 200;
export const MAX_PLAN_OPTION = 200;
export const MAX_PLAN_CONTEXT = 300;
export const MAX_PLAN_ACCEPT = 200;
export const MAX_PLAN_HINTS = 10;
export const MAX_PLAN_HINT = 200;
/** The most the manager takes for an answer to a question and for an edited draft (the same file). */
export const MAX_PLAN_ANSWER = 2000;
export const MAX_PLAN_DRAFT_EDIT = 4000;
/**
 * A scanned maxLength above this is sent as this: no draft or answer gets near it, and a page may carry 2147483647, which the manager (and jf) refuse for the
 * whole form (their cap is 1,000,000). It is clamped, not dropped, because a text input with no maxLength sent cannot be drafted (`jf form-plan check` allows
 * a draft on a text field only when it has a size), while a textarea with none is planned as one with no practical limit.
 */
export const MAX_PLAN_PRACTICAL_LENGTH = 4000;

/** The states of a plan that are still being made: the panel polls them. */
export const PLAN_ACTIVE = new Set(["queued", "running"]);
/** A widget no answer can be put in; a form of only these has nothing to plan. */
const NOT_PLANNABLE = new Set(["checkbox", "unknown", "file"]);

export const GATE_TEXT = "Approve documents first, then Claude can plan this form.";
export const NO_FIELDS_TEXT = "No form fields here to plan.";
export const NO_REST_TEXT = "Nothing is left to plan here: every field is filled, or yours to fill.";
export const TOO_MANY_TEXT = `This form has more than ${MAX_PLAN_FIELDS} fields or ${MAX_PLAN_SLOTS} file inputs, which is more than a plan takes. Fill it with Fill and attach, or by hand.`;
export const HELD_TEXT = "The plan was held because it touched a withheld value.";
export const FAILED_TEXT = "Claude could not finish the plan. Plan again, or fill the form yourself.";
export const CANCELLED_TEXT = "The plan was cancelled.";
export const NEEDS_EDITS_TEXT = "Fix the drafts below before Fill with plan.";
// A plan with a finding of its own can be a finished plan that failed its check, or the first plan.json of a run that was stopped (cancelled, out of time or
// turns) before it completed: the manager's status does not say which, so the words fit both. This panel knows when the applicant pressed Cancel itself.
export const PLAN_REJECTED_TEXT = "The plan did not finish or did not pass its check. Plan again, or fill the form yourself.";
export const PLAN_CANCELLED_REJECTED_TEXT = "You cancelled this plan before it finished, so it is not complete. Plan again, or fill the form yourself.";

/**
 * One fixed sentence for each rule of `jf form-plan check` (PLAN_RULES in jobfinder/formplan_check.py; a test pins that every rule has one). A finding
 * of the plan itself is not something the applicant can edit away: the plan has to be made again. The sentences hold no plan text.
 */
export const PLAN_RULE_TEXT = Object.freeze({
  "unknown-row": "A row did not match any field of the form.",
  "missing-row": "Some fields of the form got no row.",
  "bad-row": "A row was not in the expected shape.",
  "bad-reason": "A row's reason was missing or too long.",
  "unknown-key": "A row named an answer bank entry that does not exist.",
  "key-not-fill": "A row used a bank entry that is not meant to be filled in.",
  "comp-key": "A row named a bank entry that cannot be used here.",
  "copy-of-fill-key": "A row left an answer to copy by hand that can be filled in.",
  "option-not-offered": "A row chose an option the field does not offer.",
  "bad-proposals": "A row's suggested wordings for a dropdown could not be used.",
  "widget-not-fillable": "A row planned an answer for a field that cannot be filled in.",
  "bad-file": "An attach row named a file this panel does not use.",
  "file-twice": "The same kind of file was planned for two upload fields.",
  "not-a-file-slot": "An attach row was for a field that is not an upload.",
  "must-be-yours": "A row planned an answer for a field that is always yours to give.",
  "bad-question": "A question for you could not be used.",
  "ask-not-allowed": "A question for you was planned on a field that is not a text box.",
  "too-many-drafts": "The plan asked for more drafts than a plan may have.",
  "draft-not-allowed": "A draft was planned for a field that cannot take one.",
  "key-changed-after-release": "A row changed its bank entry after the plan had started.",
});
const PLAN_RULE_OTHER = "A row did not pass the plan's check.";

/** The sentence for a plan-level rule (a rule this panel does not know gets the general one, never its own name). */
export const planRuleText = (rule) => (Object.hasOwn(PLAN_RULE_TEXT, rule) ? PLAN_RULE_TEXT[rule] : PLAN_RULE_OTHER);

/** A finding of a draft is `draft-<k>:<answer rule>`; any other is a finding of the plan itself. */
export const isDraftFinding = (finding) => /^draft-\d+:/.test(String(finding?.rule ?? ""));

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const isHighSurrogate = (unit) => unit >= 0xd800 && unit <= 0xdbff;

/** `value` cut to at most `max` UTF-16 units, never in the middle of a surrogate pair; a lone surrogate the page held is made U+FFFD (the manager refuses one). */
function clip(value, max) {
  const text = String(value ?? "");
  const cut = text.length > max && max > 0 && isHighSurrogate(text.charCodeAt(max - 1)) ? max - 1 : max;
  return text.slice(0, cut).replace(LONE_SURROGATE, "\uFFFD");
}

/** Option texts within the manager's caps, or null when there are none. */
export const planOptions = (options) => (Array.isArray(options) ? options.slice(0, MAX_PLAN_OPTIONS).map((option) => clip(option, MAX_PLAN_OPTION)) : null);

/** One scanned field as the manager takes it: only the keys form-plan-input.ts names, each within its cap. `maxLength` and `context` only when the scan had them. */
function planField(field) {
  return {
    id: field.id, label: clip(field.label, MAX_PLAN_LABEL), widget: field.widget, required: field.required === true, options: planOptions(field.options),
    ...(Number.isInteger(field.maxLength) && field.maxLength >= 0 ? { maxLength: Math.min(field.maxLength, MAX_PLAN_PRACTICAL_LENGTH) } : {}),
    ...(typeof field.context === "string" && field.context !== "" ? { context: clip(field.context, MAX_PLAN_CONTEXT) } : {}),
  };
}

/** One file input as the manager takes it. `info` is page.fileInfo's answer for it (attributes only). */
function planSlot(field, info) {
  const hints = [info.name, info.domId, info.aria, info.owner].filter((hint) => typeof hint === "string" && hint.trim() !== "").slice(0, MAX_PLAN_HINTS).map((hint) => clip(hint, MAX_PLAN_HINT));
  return { id: field.id, label: clip(field.label, MAX_PLAN_LABEL), accept: typeof info.accept === "string" && info.accept !== "" ? clip(info.accept, MAX_PLAN_ACCEPT) : null, hints, has_file: info.hasFile === true };
}

/**
 * The inventory of a scan: `scanned` is scanForm's list and `info` is fileInfo's answer by field id for its file inputs. Returns
 *   body      { fields, slots } for the start request (a file input that is a hidden honeypot with no visible twin is not sent)
 *   planned   [{ id, label, widget }] of everything sent, the file inputs as widget "file": form-plan-rows.js compares the page with it, and
 *             compares the label as scanned (the sent copy may be cut)
 *   plannable whether there is anything a plan could fill, ask or attach
 *   tooMany   whether the form is over the manager's caps (nothing is sent)
 */
export function buildInventory(scanned, info = {}) {
  const list = (Array.isArray(scanned) ? scanned : []).filter((field) => field && typeof field.id === "string");
  const files = list.filter((field) => field.widget === "file" && info[field.id] && info[field.id].hiddenNoTwin !== true);
  const others = list.filter((field) => field.widget !== "file");
  const planned = [...others, ...files].map(({ id, label, widget }) => ({ id, label: String(label ?? ""), widget }));
  return {
    body: { fields: others.map(planField), slots: files.map((field) => planSlot(field, info[field.id])) },
    planned,
    plannable: files.length > 0 || others.some((field) => !NOT_PLANNABLE.has(field.widget)),
    tooMany: others.length > MAX_PLAN_FIELDS || files.length > MAX_PLAN_SLOTS,
  };
}

/** The address a plan belongs to: the page without its tracking parameters and its hash (match.js normalizeUrl). */
export const pageKey = (url) => normalizeUrl(url);
