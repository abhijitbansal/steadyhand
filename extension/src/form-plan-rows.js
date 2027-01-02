// form-plan-rows.js: pure decisions for "Fill with plan". Turns the executable rows of a checked Claude form plan
// (`jf form-plan resolve`, via /api/ext/form-plan-values) into the items `applyPlan` and combo.js already take, and builds
// the report rows (filled, not filled, yours, pending, and why). An ES module for the panel; no DOM, no network.
//
// The plan is advice: this file drops anything the page cannot take now (a checkbox, a file, a field that is no longer
// there) and never trusts a row's widget over the scan's. Nothing here puts a value or an answer text in a reason.
import { COVER_NAME, RESUME_NAME, STALE_PLAN_WORDS } from "./attach-slots.js";
import { resolvePlanned } from "./plan-match.js";

/** What the report says when a row was not filled. Fixed sentences: never a value, never page text. */
export const SKIP_WORDS = Object.freeze({
  stale: STALE_PLAN_WORDS,
  alreadyFilled: "already held a different answer",
  linkedin: "LinkedIn pages are not filled",
  noOption: "no option with that text",
  refusedWidget: "this kind of field is not filled",
  gate: "documents are not ready to attach", // the manager's upload gate said no: this sentence is for that and nothing else
  noFile: "no single file of that kind in the job folder",
  hasFile: "the field already has a file",
  fileType: "the field does not accept that file type",
  coverSkipped: "you chose to skip the cover letter",
  manyFields: "more than one field asks for that file: attach it yourself",
  hiddenUpload: "a hidden upload field: attach it yourself",
  dropUnverified: "dropped on the upload area: check that the page shows the file",
  notAttached: "the file could not be attached: attach it yourself",
  noValue: "the plan has nothing to type here",
  notKept: "the page did not keep the answer",
  unusable: "the field is hidden, disabled or read-only",
  tooLong: "the answer is longer than the field allows",
  cannotTell: "it may already hold an answer that cannot be read: check it yourself",
  running: "another fill was still running on this page: press Fill with plan again",
  consent: "that answer is a consent: give it yourself",
  unsafePress: "its answer could not be pressed safely: pick it yourself",
  other: "the field could not be filled",
  waitingAnswer: "waiting for your answer",
  waitingApproval: "waiting for you to use this answer",
});

const FILL_WIDGETS = new Set(["text", "textarea", "select", "radio", "react-select", "typeahead"]);
const TEXT_WIDGETS = new Set(["text", "textarea"]);
const COMBO_WIDGETS = new Set(["react-select", "typeahead"]);
const MAX_OPTION_TEXTS = 8;

const hasText = (value) => typeof value === "string" && value.trim() !== "";
/** dom.js `fold`: case, whitespace and compatibility-form insensitive text, the comparison fill.js and combo.js make. */
const fold = (text) => String(text).normalize("NFKC").replace(/[\s\u0085]+/g, " ").trim().toLowerCase();

const indexById = (fields) => new Map((Array.isArray(fields) ? fields : []).filter((f) => f && typeof f.id === "string").map((f) => [f.id, f]));

/**
 * One executable row against the field it now has (plan-match.js: `field` is the scan's field for the row's planned one, undefined when that field is
 * stale): { item } to hand to applyPlan (the field's id NOW), { pending } for a text row with no text, or { why } (a SKIP_WORDS sentence) for a row the
 * page cannot take.
 */
function prepare(row, field, planned) {
  if (!field || !planned || (typeof row.widget === "string" && row.widget !== field.widget)) return { why: SKIP_WORDS.stale };
  if (!FILL_WIDGETS.has(field.widget)) return { why: SKIP_WORDS.refusedWidget };
  const item = { id: field.id, label: planned.label, widget: field.widget, action: "fill" }; // the planned label: fill.js then checks the page still has that question
  if (row.action === "ask" || row.action === "draft") {
    if (!hasText(row.text)) return { pending: true };
    if (!TEXT_WIDGETS.has(field.widget)) return { why: SKIP_WORDS.refusedWidget };
    return { item: { ...item, value: row.text } };
  }
  if (row.action !== "bank") return { why: SKIP_WORDS.refusedWidget };
  if (hasText(row.value)) item.value = row.value;
  if (hasText(row.chosen_option) && !TEXT_WIDGETS.has(field.widget)) item.chosen_option = row.chosen_option;
  if (COMBO_WIDGETS.has(field.widget)) {
    const texts = (Array.isArray(row.option_texts) ? row.option_texts : []).filter(hasText).slice(0, MAX_OPTION_TEXTS);
    if (texts.length === 0) return { why: SKIP_WORDS.noOption };
    item.option_texts = texts;
  }
  if (item.value === undefined && item.chosen_option === undefined && item.option_texts === undefined) return { why: SKIP_WORDS.noValue };
  return { item };
}

/**
 * The items for applyPlan (combo.js takes the dropdown ones from the same list): bank rows, and ask or draft rows with
 * text. A checkbox or file is never an item, a row for a field the scan no longer has is dropped, and so is a second
 * row for one field. `fields` is the current scanForm output; `plannedFields` is the inventory the panel sent when it
 * started the plan. A row's field is found again by widget and label, not by id (plan-match.js), and the item carries the id
 * the field has now; a field that is missing or not unique by that pair is stale and dropped; with no inventory every row is.
 */
export function toFillPlan(rows, fields, plannedFields) {
  const found = resolvePlanned(fields, plannedFields);
  const plannedById = indexById(plannedFields);
  const seen = new Set();
  const items = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || row.action === "attach" || typeof row.id !== "string" || seen.has(row.id)) continue;
    const { item } = prepare(row, found.get(row.id), plannedById.get(row.id));
    if (!item) continue;
    seen.add(row.id);
    items.push(item);
  }
  return items;
}

/**
 * Does what the page holds equal what the item planned? Compared as the page scripts match: with `fold` (dom.js `dom.fold`, which this copy is pinned
 * to by a test): case, spacing and compatibility forms do not matter. A select or radio takes the chosen option or the bank value, the two
 * texts fill.js tries; a type-ahead one of the proposed texts, the live option combo.js committed.
 */
function holdsPlanned(item, held) {
  const values = (Array.isArray(held) ? held : [held]).filter((v) => typeof v === "string").map(fold).filter((v) => v !== "");
  const wanted = (texts) => texts.filter((text) => typeof text === "string").map(fold).filter((text) => text !== "");
  if (TEXT_WIDGETS.has(item.widget)) return values.some((v) => v === fold(item.value));
  if (COMBO_WIDGETS.has(item.widget)) return wanted(item.option_texts ?? []).some((text) => values.includes(text));
  return wanted([item.chosen_option, item.value]).some((text) => values.includes(text));
}

/** A SKIP_WORDS sentence for a reason fill.js or combo.js gave: only known reasons map, anything else is the generic one. */
function wordsFor(reason) {
  const text = typeof reason === "string" ? reason : "";
  if (text === "stale-field" || text === "field is no longer on the page") return SKIP_WORDS.stale;
  if (text === "already-filled" || text === "this field was already filled by an earlier plan item") return SKIP_WORDS.alreadyFilled;
  if (text === "linkedin") return SKIP_WORDS.linkedin;
  if (/^no (enabled radio )?option matches|^no option text/.test(text)) return SKIP_WORDS.noOption;
  if (text === "the dropdown did not keep the answer") return SKIP_WORDS.notKept;
  if (/^it may already hold an answer/.test(text)) return SKIP_WORDS.cannotTell;
  if (/^another fill is still running/.test(text)) return SKIP_WORDS.running;
  if (/is a consent: give it yourself$/.test(text)) return SKIP_WORDS.consent;
  if (/^pressing it /.test(text)) return SKIP_WORDS.unsafePress;
  if (/^field is /.test(text)) return SKIP_WORDS.unusable;
  if (text === "value is longer than the field allows") return SKIP_WORDS.tooLong;
  if (/never autofilled|^not a |^plan says radio|^action is /.test(text)) return SKIP_WORDS.refusedWidget;
  return SKIP_WORDS.other;
}

/**
 * A SKIP_WORDS sentence for one line of the attach review (attach-slots.js and attach-actions.js give each a fixed sentence of its own; the report
 * maps them to its own words and never shows a line it does not know).
 */
function attachWords(reason) {
  const text = typeof reason === "string" ? reason : "";
  if (/changed since/.test(text)) return SKIP_WORDS.stale;
  if (/already has a file/.test(text)) return SKIP_WORDS.hasFile;
  if (/does not accept/.test(text)) return SKIP_WORDS.fileType;
  if (/skip the cover letter/.test(text)) return SKIP_WORDS.coverSkipped;
  if (/^more than one (resume|cover letter) field/.test(text)) return SKIP_WORDS.manyFields;
  if (/hidden upload field/.test(text)) return SKIP_WORDS.hiddenUpload;
  if (/in the job folder$/.test(text)) return SKIP_WORDS.noFile;
  if (/^dropped on the upload area/.test(text)) return SKIP_WORDS.dropUnverified;
  return SKIP_WORDS.notAttached;
}

const isEmpty = (held) => (Array.isArray(held) ? held : [held]).every((value) => !hasText(value));

// A question may gain a remark ("This field is required") after the plan that left it: it is still the applicant's.
const REMARK = /^\s*(?:[*✱]|this (?:field|question)|required|please|is required|invalid|error|must)/i;
const isSame = (one, field) => one.label === field.label || (one.label !== "" && field.label.startsWith(one.label) && REMARK.test(field.label.slice(one.label.length)));

/**
 * What the plans of this tab left to the applicant: `left` and the rows of one more plan, as { label, widget, action: "yours" | "copy", key }. Words
 * and bank keys only. It outlives the plan it came from, so that Plan the rest neither plans such a field again nor lets a copy-only answer into the kept answers.
 */
export function leftToApplicant(left, planRows, plannedFields) {
  const fields = new Map((Array.isArray(plannedFields) ? plannedFields : []).map((field) => [field.id, field]));
  const added = (Array.isArray(planRows) ? planRows : []).filter((row) => row && (row.action === "yours" || row.action === "copy") && fields.has(row.id))
    .map((row) => ({ label: fields.get(row.id).label, widget: fields.get(row.id).widget, action: row.action, key: typeof row.key === "string" ? row.key : null }));
  return [...(Array.isArray(left) ? left : []).filter((one) => !added.some((other) => one.label === other.label && one.widget === other.widget)), ...added];
}

/** The copy-only fields among `left` as plan items for the page now: the record snapshot withholds what the applicant pastes there (record.js snapshotRows). */
export function copyItems(left, fields) {
  const copies = (Array.isArray(left) ? left : []).filter((one) => one.action === "copy");
  return fields.flatMap((field) => {
    const hit = copies.find((one) => isSame(one, field));
    return hit ? [{ id: field.id, label: field.label, widget: field.widget, action: "copy", key: hit.key }] : [];
  });
}

/**
 * The fields Plan the rest sends: empty on the page now, and not left to the applicant by a plan of this tab (`left`). A field no plan knows (a new
 * question, the next step of the form) is in. A file slot the last plan had (`plannedFields`) is out.
 */
export function restOf(fields, readBack, left, plannedFields) {
  const found = resolvePlanned(fields, plannedFields);
  const yours = new Set(fields.filter((field) => (Array.isArray(left) ? left : []).some((one) => isSame(one, field))).map((field) => field.id));
  const hadSlot = new Set([...found.values()].filter((field) => field.widget === "file").map((field) => field.id));
  return fields.filter((field) => !yours.has(field.id) && !hadSlot.has(field.id) && isEmpty(readBack?.[field.id]));
}

/** The page's own skip reasons by field id: applyPlan's list and combo.js's (the first one wins). */
function skipMap(skipped, comboResults) {
  const map = new Map();
  const lists = [skipped, comboResults && comboResults.skipped];
  for (const list of lists) for (const entry of Array.isArray(list) ? list : []) if (entry && typeof entry.id === "string" && !map.has(entry.id)) map.set(entry.id, entry.reason);
  return map;
}

function attachedName(exec, held) {
  const values = (Array.isArray(held) ? held : [held]).filter((v) => typeof v === "string" && v !== "");
  if (values.length === 0) return false;
  const file = String(exec.file);
  if (RESUME_NAME.test(file) || COVER_NAME.test(file)) return values.includes(file); // a real name: that file is the one held
  const pattern = file === "cover" ? COVER_NAME : RESUME_NAME; // a kind: any file of that kind
  return values.some((v) => pattern.test(v));
}

/**
 * One report row per plan row, in plan order: { id, label, plan, source, reason, outcome, why, needed }.
 *   needed   the form marks the field required and it is still empty.
 *   plan     the plan's own action (bank, copy, draft, ask, attach, yours); reason is the plan's reason as Claude wrote it.
 *   source   where an executable row's answer came from (bank, claude-option, user, generated, file), else null.
 *   outcome  yours (the plan leaves it to the applicant), pending (a question with no answer yet, a draft not approved),
 *            filled (the read back equals what was planned) or not-filled (why says it in SKIP_WORDS).
 * planRows are the checked plan's rows (no values); execRows are what Fill tried (`jf form-plan resolve`); readBack is
 * the page's read back by field id; skipped is applyPlan's list; comboResults is combo.js's { filled, skipped };
 * plannedFields is the inventory the plan was made for. attachInfo is the attach half's result for a file that did not go in:
 * { review: [{ id (the plan row's id), reason }], refusal } (attach-actions.js attachFiles), where `refusal` is true only when the manager's upload gate
 * said no. `id` is the plan's own; the page's ids (readBack, skipped, comboResults) are
 * the ones the field has now, found by widget and label (plan-match.js). A row on a field that is gone, changed or not unique since
 * reads stale, whatever its action, and `label` is the planned one.
 */
export function reportRows(planRows, execRows, fields, readBack, skipped, comboResults, plannedFields, attachInfo = null) {
  const reviews = Array.isArray(attachInfo?.review) ? attachInfo.review : [];
  const found = resolvePlanned(fields, plannedFields);
  const plannedById = indexById(plannedFields);
  const execById = new Map();
  for (const row of Array.isArray(execRows) ? execRows : []) if (row && typeof row.id === "string" && !execById.has(row.id)) execById.set(row.id, row);
  const skips = skipMap(skipped, comboResults);
  const held = readBack && typeof readBack === "object" ? readBack : {};

  return (Array.isArray(planRows) ? planRows : []).map((plan) => {
    const field = found.get(plan.id); // the page's field for this planned one, found by widget and label
    const planned = plannedById.get(plan.id);
    const exec = execById.get(plan.id);
    const done = (outcome, why = "") => ({
      id: plan.id,
      label: planned?.label ?? field?.label ?? (hasText(plan.question) ? plan.question : plan.id),
      plan: plan.action,
      source: exec?.source ?? null,
      reason: hasText(plan.reason) ? plan.reason : "",
      outcome,
      why,
      needed: field?.required === true && outcome !== "filled" && isEmpty(held[field.id]), // the form will not go without it
    });
    if (!field) return done("not-filled", SKIP_WORDS.stale); // whatever the action: the row was made for another page
    if (plan.action === "yours" || plan.action === "copy") return done("yours");
    if (plan.action === "attach" && plan.file !== "resume" && plan.file !== "cover") return done("yours");
    if (plan.action === "attach") {
      if (!exec) return done("not-filled", SKIP_WORDS.noFile); // the manager leaves a row out when the job folder has no single file of that kind
      if (attachedName(exec, held[field.id])) return done("filled");
      const line = reviews.find((entry) => entry && entry.id === plan.id);
      if (line) return done("not-filled", attachWords(line.reason));
      return done("not-filled", attachInfo && attachInfo.refusal === true ? SKIP_WORDS.gate : SKIP_WORDS.notAttached);
    }
    const waiting = plan.action === "draft" ? SKIP_WORDS.waitingApproval : SKIP_WORDS.waitingAnswer;
    if (!exec) return plan.action === "ask" || plan.action === "draft" ? done("pending", waiting) : done("not-filled", SKIP_WORDS.noValue);
    const { item, pending, why } = prepare(exec, field, planned);
    if (pending) return done("pending", waiting);
    if (!item) return done("not-filled", why);
    if (skips.has(field.id)) return done("not-filled", wordsFor(skips.get(field.id)));
    return holdsPlanned(item, held[field.id]) ? done("filled") : done("not-filled", SKIP_WORDS.notKept);
  });
}
