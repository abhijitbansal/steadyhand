// view-review.js: step 4, what is left for the applicant after a scan or a fill: the answers from the plan (copy buttons
// for copy-only answers and suggestions), the fields filled, skipped or not kept by the page, and the upload fields the
// extension left alone. Text from the page and the manager goes in as text only (ui.js).

import { fieldKeys } from "./record-flow.js";
import { el, button, step, textList } from "./ui.js";
import { renderAnswer } from "./view-answer.js";
import { renderAttachReview } from "./view-attach.js";

const TAG = { fill: "Will fill", copy: "Copy only", suggest: "Suggested match", manual: "Fill yourself" };
const SKIP_TEXT = {
  "already-filled": "already has a different answer",
  "stale-field": "the page changed since the scan: rescan",
};
const FEW_FIELDS = 3;
const NEEDS_YOU = new Set(["copy", "suggest", "manual"]);

/** A Copy button for one answer key, with its status line. The value is fetched at the click, handed to the clipboard and dropped. */
export function copyButton(app, key) {
  const status = el("span", { "data-role": "copy-status", class: "meta" });
  const copy = async () => {
    status.textContent = "";
    status.dataset.role = "copy-status";
    const failure = await app.actions.copyAnswer(key);
    status.dataset.role = failure ? "copy-error" : "copy-status";
    status.className = failure ? "error" : "meta";
    status.textContent = failure ?? "Copied";
  };
  return el("span", { class: "copy" }, button("Copy", "copy", copy), status);
}

function copyCell(app, item) {
  if (!["copy", "suggest"].includes(item.action) || typeof item.key !== "string" || item.key === "") return null;
  return copyButton(app, item.key);
}

function planRow(app, item, field, key) {
  return el("li", { "data-role": "plan-row", "data-label": item.label, "data-plan-action": item.action },
    el("span", { class: "label" }, item.label || "(no label)"),
    el("span", { class: "tag" }, TAG[item.action] ?? item.action),
    item.action === "suggest" && item.key ? el("span", { class: "meta" }, `suggested: ${item.key}`) : null,
    item.reason && item.action !== "fill" ? el("span", { class: "meta" }, item.reason) : null,
    copyCell(app, item),
    renderAnswer(app, item, field, key));
}

function skippedRow(app, entry) {
  return el("li", {}, `${entry.label}: ${SKIP_TEXT[entry.reason] ?? entry.reason}`,
    entry.reason === "already-filled" ? button("Overwrite", "overwrite", () => app.actions.overwrite(entry.id)) : null,
    entry.reason === "stale-field" ? button("Rescan", "rescan", () => app.actions.scan()) : null);
}

/** "3 need you" once there is a plan, or what to do first when there is none. */
function lead(fill) {
  if (!fill.scanned && fill.plan.length === 0) return "Nothing to review yet. Press Fill and attach, or scan the page.";
  // The same count as the summary under Fill and attach ("Need you N"): the plan's answers plus the upload fields left alone.
  const needs = fill.plan.filter((item) => NEEDS_YOU.has(item.action)).length + (fill.attach?.review?.length ?? 0);
  return needs === 0 ? "Nothing is left for you in the fields found." : `${needs} ${needs === 1 ? "answer needs" : "answers need"} you.`;
}

/** The upload fields a scan found, until Fill and attach has dealt with them (then "Attach these yourself" lists what is left). */
function uploadNote(fill) {
  const labels = fill.fields.filter((field) => field.widget === "file").map((field) => field.label || "(file upload)");
  if (labels.length === 0 || fill.attach) return null;
  return el("p", { "data-role": "upload-fields", class: "meta" }, `Upload fields: ${labels.join(", ")}. Fill and attach attaches the resume and cover letter; attach anything else yourself.`);
}

export function renderReview(app) {
  const { fill } = app.state;
  const keys = fieldKeys(fill.plan, fill.fields); // each field's name, for the drafted answers (answer-actions.js)
  return step(4, "Review", { "data-role": "review-section", info: "review" },
    el("p", { "data-role": "review-lead", class: "state-line" }, lead(fill)),
    fill.scanned && fill.fields.length < FEW_FIELDS
      ? el("p", { "data-role": "few-fields", class: "meta" }, "Few or no fields found in this page or in an embedded form the extension may read. If the page embeds a form from another site, allow it under Fill and attach and scan again; otherwise fill the rest yourself.")
      : null,
    fill.plan.length > 0 ? el("ul", { "data-role": "plan", class: "plan" }, fill.plan.map((item) => planRow(app, item, fill.fields.find((field) => field.id === item.id), keys.get(item.id)))) : null,
    uploadNote(fill),
    renderAttachReview(app),
    fill.filled.length > 0 ? [el("h4", {}, "Filled"), textList("filled", fill.filled.map((entry) => entry.label))] : null,
    fill.skipped.length > 0 ? [el("h4", {}, "Skipped"), el("ul", { "data-role": "skipped" }, fill.skipped.map((entry) => skippedRow(app, entry)))] : null,
    fill.mismatches.length > 0
      ? [el("h4", {}, "The page did not keep these values"), textList("mismatch", fill.mismatches)]
      : null);
}
