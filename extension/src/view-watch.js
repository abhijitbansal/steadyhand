// view-watch.js: the "Looks submitted" banner. It appears only when a watched tab shows a submission signal (or after the
// one-tap record, until it is closed). It says which signal was seen, what will be recorded and what will not, and that the
// record is not committed. The only thing that records is its button, pressed by the applicant. The extension never
// submits anything: this is for an application the applicant already sent.

import { APPLY_METHODS, COVER_MODES, commitReminder, isRecorded } from "./record-flow.js";
import { el, button, textList, withInfo } from "./ui.js";
import { ANSWERS_GONE, ANSWERS_WITHHELD } from "./watch-actions.js";

const select = (name, options, value, onChange) => el("select", { name, on: { change: (event) => onChange(event.target.value) } },
  options.map((option) => el("option", { value: option, selected: option === value }, option)));

const BASIS = "Nothing has been recorded yet. These answers are the read-back taken when Fill and attach finished, before you submitted; they are not read from this page.";
const LAST_STEP = "Only the answers of the last Fill and attach are included; earlier steps are not.";
const NOT_CAPTURED ="Not captured: anything you typed by hand or changed after the fill finished, and the pay and copy-only answers the extension never keeps. Check the record in the manager.";
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const commitText = (jobId) => `The record is not committed. The repo commit is a separate step: ${commitReminder(jobId)}`;

const SHORTENED = "Recorded as not read back (the saved copy of the answer may be cut short):";
const answers = (n) => plural(n, "answer");

/**
 * What the record leaves out or cannot vouch for, with numbers: the withheld answers (pay and copy-only), the answers whose
 * saved copy was cut short (recorded with read-back off) and the answers that were not saved at all (too many or too large).
 */
function notCaptured({ withheld = [], shortened = [], dropped = null } = {}) {
  return el("div", { "data-role": "watch-not-captured", class: "meta" },
    el("p", {}, NOT_CAPTURED),
    withheld.length > 0 ? [el("p", {}, `Left out of this record (${withheld.length}):`), textList("watch-not-captured-list", withheld)] : null,
    shortened.length > 0 ? [el("p", { "data-role": "watch-shortened-note" }, `${SHORTENED} ${shortened.length}`), textList("watch-shortened-list", shortened)] : null,
    dropped ? [el("p", { "data-role": "watch-dropped-note" }, `Not saved at all: ${answers(dropped.count)} (too many or too large to keep).`), dropped.labels.length > 0 ? textList("watch-dropped-list", dropped.labels) : null] : null);
}

function failure(outcome) {
  if (outcome.missing) {
    return el("div", { "data-role": "watch-missing" },
      el("p", { class: "error", role: "alert" }, "This job is not ready to record. Missing:"),
      textList("watch-missing-list", outcome.missing),
      el("p", {}, "Run /jf-tailor for this job, then press Record as applied again."));
  }
  if (!outcome.error) return null;
  return el("div", { "data-role": "watch-error", class: "error", role: "alert" }, el("p", {}, outcome.error), outcome.errorLines.length ? el("ul", {}, outcome.errorLines.map((line) => el("li", {}, line))) : null);
}

function done(outcome, job) {
  return el("div", { "data-role": "watch-done" },
    el("p", {}, `Recorded as applied: ${job?.company ?? "this job"}.`),
    textList("watch-lines", outcome.result.lines),
    outcome.result.validate === 0 ? null : el("p", { class: "error" }, "jf validate reported findings: run `uv run jf validate`."),
    notCaptured(outcome.result),
    el("p", { "data-role": "watch-reminder" }, commitText(outcome.job)));
}

/** True while the banner is on screen: it then holds the panel's one primary action. */
export function watchShown(app) {
  const tabId = app.state.tab?.id;
  const { watchers, outcomes } = app.state.watch;
  const outcome = outcomes[tabId];
  return Boolean(outcome && (outcome.done || watchers[tabId]?.candidate));
}

export function renderWatch(app) {
  const tabId = app.state.tab?.id;
  const { watchers, summaries, outcomes } = app.state.watch;
  const watcher = watchers[tabId];
  const outcome = outcomes[tabId];
  if (!watchShown(app)) return null;
  const job = app.state.jobs.find((j) => j.id === outcome.job);
  const closeButton = (label) => button(label, "dismiss-watch", () => app.actions.dismissWatched(tabId), { disabled: outcome.busy });

  if (outcome.done) {
    return el("section", { "data-role": "watch-section", class: "banner" }, el("h2", { class: "banner-title" }, "Recorded"), done(outcome, job), closeButton("Close"));
  }

  const summary = summaries[tabId] ?? { saved: false, recordable: 0, withheld: [], shortened: [], dropped: null };
  const recorded = isRecorded(job);
  const problem = !job ? "This application's job is no longer in the list, so it cannot be recorded from here."
    : !summary.saved ? ANSWERS_GONE
      : summary.recordable === 0 ? ANSWERS_WITHHELD
        : "";
  const form = outcome.form;
  return el("section", { "data-role": "watch-section", class: "banner" },
    withInfo(el("h2", { class: "banner-title" }, "Looks submitted"), "watch", "Looks submitted"),
    el("p", { "data-role": "watch-signal" }, `Seen: ${watcher.candidate.describe}.`),
    el("p", {}, job ? `This may be the confirmation of your application to ${job.company}${job.title ? `: ${job.title}` : ""}. Detection records nothing; press the button if you did submit it.` : "Detection records nothing."),
    el("p", { "data-role": "watch-basis", class: "meta" }, BASIS),
    el("p", { "data-role": "watch-last-step", class: "meta" }, LAST_STEP),
    problem
      ? el("p", { "data-role": "watch-error", class: "error", role: "alert" }, problem)
      : el("p", { "data-role": "watch-count" }, `${plural(summary.recordable, "answer")} will be recorded.`),
    notCaptured(summary),
    el("label", {}, "Method", select("watch-method", APPLY_METHODS, form.method, (v) => { form.method = v; })),
    el("label", {}, "Cover letter", select("watch-cover", COVER_MODES, form.cover, (v) => { form.cover = v; })),
    job ? el("p", { "data-role": "watch-commit", class: "meta" }, commitText(job.id)) : null,
    recorded ? el("p", { "data-role": "already-recorded", class: "meta" }, `already recorded as ${job.status}`) : null,
    failure(outcome),
    el("div", { class: "row" },
      button("Record as applied", "record-watch", () => app.actions.recordWatched(tabId), { disabled: outcome.busy || recorded || problem !== "", class: "primary" }),
      closeButton("Not now")));
}
