// view-attach.js: the "Fill and attach" button and what it reports. Text from the manager (refusals) and the page (labels)
// goes in as text only (ui.js).

import { DONE_TEXT } from "./attach-actions.js";
import { el, button, textList } from "./ui.js";
import { primaryStep } from "./primary.js";

const NEXT_STEP = "On a multi-step form, click Fill and attach again on the next step.";

const KIND_NAME = { resume: "resume", cover: "cover letter" };
const attachedNames = (attach) => attach.attached.map((a) => KIND_NAME[a.kind] ?? "file").join(" and ");
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** "Nothing was attached." only when nothing was; otherwise what did go in is said first. */
const lead = (attach) => (attach.attached.length > 0 ? `Attached ${attachedNames(attach)}; the rest was not attached. ` : "Nothing was attached. ");

function refusal(app, attach) {
  const r = attach.refusal;
  const check = attach.linkCheck;
  return el("div", { "data-role": "attach-refusal", class: "error", role: "alert" },
    el("p", {}, lead(attach), r.message),
    r.missing.length > 0 ? textList("attach-missing", r.missing) : null,
    r.code === "link-not-live" ? button("Check again", "check-link", () => app.actions.checkLink()) : null,
    check
      ? el("p", { "data-role": "link-check-result", class: "meta" }, check.live ? "The link is live. Press Fill and attach again." : `Still not live: ${check.reason}`)
      : null);
}

/** What went wrong with one file or step, with what was attached before it said first: "Attached resume; cover letter failed: ...". */
function problems(attach) {
  const prefix = attach.attached.length > 0 ? `Attached ${attachedNames(attach)}; ` : "";
  return el("p", { "data-role": "attach-problem", class: "error", role: "alert" }, capital(prefix + attach.problems.join("; ")));
}

function summary(counts) {
  return el("p", { "data-role": "attach-summary", class: "meta" },
    `Attached ${counts.attached} · Filled ${counts.filled} · Already on the page ${counts.already} · Need you ${counts.need}`);
}

function result(app, attach) {
  if (attach.stopped) return el("p", { "data-role": "attach-stopped", class: "error", role: "alert" }, attach.stopped);
  return el("div", { "data-role": "attach-result" },
    attach.refusal ? refusal(app, attach) : null,
    attach.problems.length > 0 ? problems(attach) : null,
    attach.attached.length > 0
      ? [el("h4", {}, "Attached"), el("ul", { "data-role": "attach-attached" }, attach.attached.map((a) => el("li", {}, `${a.label}: ${a.name}`, a.note ? ` (${a.note})` : null)))]
      : null,
    attach.none && !attach.refusal ? el("p", { "data-role": "attach-none", class: "meta" }, "No resume or cover letter upload field found on this step.") : null,
    attach.counts ? summary(attach.counts) : null,
    // Green only for a run that finished its work; under a refusal the same line is neutral and the multi-step hint is dropped.
    attach.done ? el("p", { "data-role": "attach-done", class: attach.refusal ? "meta" : "notice" }, DONE_TEXT) : null,
    attach.done && !attach.refusal && !attach.planned ? el("p", { "data-role": "attach-next-step", class: "meta" }, NEXT_STEP) : null,
    attach.linkNotSaved ? el("p", { "data-role": "link-not-saved", class: "meta" }, attach.linkNotSaved) : null);
}

/** The primary button (while nothing has finished) and the skip-cover choice. `recorded` jobs have nothing left to fill. */
export function renderAttachControls(app, { busy, recorded }) {
  const { fill } = app.state;
  return [
    button("Fill and attach", "fill-attach", () => app.actions.fillAndAttach(), { disabled: busy || recorded, class: primaryStep(app) === "fill" ? "primary" : undefined }),
    el("label", { class: "check" },
      el("input", { type: "checkbox", name: "skip-cover", checked: fill.skipCover, disabled: busy || recorded, on: { change: (event) => { fill.skipCover = event.target.checked; } } }),
      "Skip the cover letter (resume only)"),
    el("p", { class: "meta" }, "Attaches the resume and cover letter, fills exact answers, then stops. It never presses Submit or any other button on the page."),
  ];
}

/** What Fill and attach reported: what went in, what was refused, the counts, and the "not submitted" line. */
export function renderAttachResult(app) {
  const { attach } = app.state.fill;
  return attach ? result(app, attach) : null;
}

/** The upload fields the extension left alone, for the Review step. */
export function renderAttachReview(app) {
  const { attach } = app.state.fill;
  if (!attach || attach.stopped || attach.review.length === 0) return null;
  return el("div", { "data-role": "attach-review-box" },
    el("h4", {}, "Attach these yourself"),
    el("ul", { "data-role": "attach-review" }, attach.review.map((r) => el("li", {}, `${r.label}: ${r.reason}`))));
}
