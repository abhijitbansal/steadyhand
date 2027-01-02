// view-fill.js: step 3, Fill and attach: the one primary button, the quiet step-by-step buttons and what the run reported.
// What is left for the applicant (the plan, copy buttons, skipped and mismatched fields) is step 4 (view-review.js).

import { onRunTab } from "./apply-run-flow.js";
import { isRecorded } from "./record-flow.js";
import { el, button, step } from "./ui.js";
import { renderAttachControls, renderAttachResult } from "./view-attach.js";
import { renderFormPlan } from "./view-form-plan.js";

/** Large frames from sites that are not on the ATS list: named, never requested by themselves; the applicant's Allow press asks Chrome. */
function renderEmbedded(app, fill) {
  if (fill.embedded.length === 0) return null;
  return el("div", { "data-role": "embedded-frames" }, fill.embedded.map((frame) => el("div", { class: "embedded" },
    el("p", { class: "meta" }, `This page embeds a form from ${frame.host}. The extension reads it only after you allow that site.`),
    button(`Allow ${frame.host}`, "allow-frame", () => app.actions.allowFrame(frame.origin), { disabled: fill.busy }))));
}

export function renderFill(app) {
  const { fill } = app.state;
  const claudes = onRunTab(app.state);
  const busy = fill.busy || claudes;
  const fillable = fill.plan.filter((item) => item.action === "fill").length;
  return step(3, "Fill and attach", { "data-role": "fill-section", info: "fill" },
    claudes ? el("p", { "data-role": "claude-has-tab", class: "meta" }, "Claude is filling this tab, so these buttons are off until it is done.") : null,
    renderAttachControls(app, { busy, recorded: isRecorded(app.state.match.job) }),
    renderAttachResult(app),
    renderEmbedded(app, fill),
    fill.error ? el("p", { "data-role": "fill-error", class: "error", role: "alert" }, fill.error) : null,
    el("div", { class: "row quiet-row" },
      button(fill.scanned ? "Rescan page" : "Scan page and plan", "scan", () => app.actions.scan(), { disabled: busy, class: "quiet" }),
      fillable > 0 ? button(`Fill ${fillable} exact ${fillable === 1 ? "match" : "matches"}`, "fill", () => app.actions.fill(), { disabled: busy, class: "quiet" }) : null),
    renderFormPlan(app));
}
