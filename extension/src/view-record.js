// view-record.js: step 5, Record (mark applied). The extension never submits an application: this only records one the applicant already sent.
// When Mark applied finds nothing to read back (a thank-you page), the same step offers a record built from the files sent and the
// answers typed by hand (state.record.manual; record-actions.js recordManual sends it).

import { COVER_NAME } from "./attach-slots.js";
import { ATS_VENDORS, APPLY_METHODS, COVER_MODES, commitReminder, coverChoices, coverTextMissing, isRecorded, manualCoverFor, resumeChoices } from "./record-flow.js";
import { el, button, step, textList } from "./ui.js";
import { primaryStep, syncPrimary } from "./primary.js";

const select = (name, options, value, onChange) => el("select", { name, on: { change: (event) => onChange(event.target.value) } },
  options.map((option) => el("option", { value: option, selected: option === value }, option)));

const notCapturedText = (n) => `${n} ${n === 1 ? "field" : "fields"} not captured: ${n === 1 ? "a field" : "fields"} the extension filled could not be matched to ${n === 1 ? "a field" : "fields"} on the page now (the form changed), so ${n === 1 ? "it is" : "they are"} left out of the record.`;
const COVER_HELP = "Set from what Fill and attach attached (none until a cover letter went in). Change it if you attached or pasted the cover letter yourself.";
const COVER_TEXT_HELP = "A cover letter PDF went in, but this job has no cover letter text file (<file stem>-Cover-Letter-*.txt), which a \"file\" record needs, so this stays on none. Choose pasted if you pasted the letter yourself, or add the .txt to the job folder first.";
const NO_FIELDS_TEXT = "This page has no form fields to read (it looks like the confirmation page), so nothing was recorded from it. Record it below without field values: the files, the method and any answers you typed.";
const NO_FIELDS_SAVED_TEXT = "This page has no form fields to read (it looks like the confirmation page), so nothing was recorded from it. Record the saved answers below, or record without field values.";
const MANUAL_LEAD = "Nothing on this page could be read back, so there are no answers to record. Record what you sent instead: the files, the method and any answers you typed.";
const NO_RESUME_TEXT = "There is no resume PDF in the job folder, so a record cannot name the file sent.";
const MANY_RESUMES_TEXT = "There is more than one resume PDF in the job folder, so a record cannot tell which was sent. Remove the extra one in the manager first.";

const detailsLine = (form) => `Details: ${form.ats}, ${form.method}, cover letter ${form.cover}`;

function outcome(app) {
  const { record, job } = { record: app.state.record, job: app.state.match.job };
  if (isRecorded(job) && !record.done) return null; // recorded elsewhere (the Looks submitted tap, the manager): an earlier refusal or note is stale
  if (record.missing) {
    return el("div", { "data-role": "record-missing-box" },
      el("p", { class: "error", role: "alert" }, "This job is not tailored yet. Missing:"),
      textList("record-missing", record.missing),
      el("p", {}, "Run /jf-tailor for this job, then mark it applied."));
  }
  if (record.error) {
    return el("div", { "data-role": "record-error", class: "error", role: "alert" }, el("p", {}, record.error), record.errorLines.length ? el("ul", {}, record.errorLines.map((line) => el("li", {}, line))) : null);
  }
  if (record.noFields) return el("p", { "data-role": "record-no-fields", class: "meta" }, record.saved ? NO_FIELDS_SAVED_TEXT : NO_FIELDS_TEXT);
  if (!record.result) return null;
  return el("div", { "data-role": "record-done" },
    textList("record-lines", record.result.lines),
    record.result.notCaptured > 0
      ? el("p", { "data-role": "record-not-captured", class: "meta" }, notCapturedText(record.result.notCaptured))
      : null,
    Array.isArray(record.result.withheld) && record.result.withheld.length > 0
      ? el("p", { "data-role": "record-withheld", class: "meta" }, withheldText(record.result.withheld))
      : null,
    record.result.validate === 0 ? null : el("p", { class: "error" }, "jf validate reported findings: run `uv run jf validate`."),
    el("p", { "data-role": "record-reminder" }, `The repo commit is a separate step: ${commitReminder(job.id)}`));
}

const savedText = (n) => `Fill and attach kept ${n} saved ${n === 1 ? "answer" : "answers"} from this form, read before you submitted. Record those: they are what the form held then. Pay and copy-only answers are never kept.`;
const withheldText = (labels) => `Not recorded (never kept by the extension): ${labels.join(", ")}.`;

/** Record from the answers Fill and attach saved (the same record as the Looks submitted tap). */
function savedBlock(app, { closed }) {
  const { record } = app.state;
  return el("div", { "data-role": "record-saved", class: "record-saved" },
    el("p", { class: "meta" }, savedText(record.saved.count)),
    button("Record the saved answers", "record-saved", () => app.actions.recordSaved(), { disabled: !record.confirmed || record.busy || closed }));
}

const droppedText = (n) => `Note: ${n === 1 ? "one pay answer was" : `${n} pay answers were`} left out, because pay answers are never recorded here.`;

/** The record without field values: the files sent, the method and the answers typed by hand. Shares the Details choices and the confirm box. */
function manualBlock(app, { job, closed, sync }) {
  const { record } = app.state;
  const manual = record.manual;
  const resumes = resumeChoices(job.materials);
  manual.resume = resumes.length === 1 ? resumes[0] : "";
  const covers = coverChoices(job.materials);
  const coverBlocked = covers.some((choice) => choice.disabled);
  const problem = resumes.length === 0 ? NO_RESUME_TEXT : resumes.length > 1 ? MANY_RESUMES_TEXT : "";
  const coverSelect = el("select", { name: "manual-cover", disabled: record.busy || closed, on: { change: (event) => sync.manualCover(event.target.value) } },
    covers.map((choice) => el("option", { value: choice.value, selected: choice.value === manual.cover, disabled: choice.disabled }, choice.value)));
  const methodSelect = el("select", { name: "manual-method", disabled: record.busy || closed, on: { change: (event) => sync.method(event.target.value) } },
    APPLY_METHODS.map((option) => el("option", { value: option, selected: option === record.form.method }, option)));
  sync.register({ cover: coverSelect, method: methodSelect });  const rows = manual.answers.map((answer, index) => el("div", { "data-role": "manual-answer", class: "row" },
    el("input", { type: "text", name: "manual-label", value: answer.label, placeholder: "Question", "aria-label": "Question", autocomplete: "off", on: { input: (event) => { answer.label = event.target.value; } } }),
    el("input", { type: "text", name: "manual-value", value: answer.value, placeholder: "Your answer", "aria-label": "Your answer", autocomplete: "off", on: { input: (event) => { answer.value = event.target.value; } } }),
    button("Remove", "remove-manual-answer", () => { manual.answers.splice(index, 1); app.rerender("record"); }, { class: "quiet" })));
  return el("div", { "data-role": "record-manual", class: "record-manual" },
    el("p", { class: "meta" }, MANUAL_LEAD),
    resumes.length === 1
      ? el("label", {}, "Resume sent", el("select", { name: "manual-resume", disabled: true }, el("option", { value: resumes[0], selected: true }, resumes[0])))
      : null,
    problem === "" ? null : el("p", { "data-role": "manual-resume-problem", class: "error", role: "alert" }, problem),
    el("label", {}, "Cover letter sent", coverSelect),
    coverBlocked ? el("p", { "data-role": "manual-cover-help", class: "meta" }, COVER_TEXT_HELP) : null,
    el("label", {}, "Method", methodSelect),
    rows,
    button("Add an answer", "add-manual-answer", () => { manual.answers.push({ label: "", value: "" }); app.rerender("record"); }, { class: "quiet", disabled: record.busy || closed || manual.answers.length >= 20 }),
    manual.dropped > 0 ? el("p", { "data-role": "manual-dropped", class: "meta" }, droppedText(manual.dropped)) : null,
    el("p", { class: "meta" }, "These rows are marked as typed by you, not read back from the page. The page address is not saved as the job's link."),
    button("Record without field values", "record-manual", () => app.actions.recordManual(), { disabled: !record.confirmed || record.busy || closed || problem !== "" }));
}

export function renderRecord(app) {
  const { record } = app.state;
  const job = app.state.match.job;
  const closed = record.done || isRecorded(job); // already recorded: nothing left to record
  const form = record.form;
  // One predicate (primary.js) decides between this button and Fill and attach, so only one is ever solid.
  const recordButton = button("Record application", "record", () => app.actions.record(), { disabled: !record.confirmed || record.busy || closed, class: primaryStep(app) === "record" ? "primary" : undefined });
  // The choices live in state, so a redraw cannot lose one. The Details line and the selects that show the same choice follow each change in place.
  const line = el("p", { "data-role": "record-details-line", class: "meta record-details-line" }, detailsLine(form));
  const detailsMethod = select("method", APPLY_METHODS, form.method, (value) => change.method(value));
  const detailsCover = select("cover", COVER_MODES, form.cover, (value) => change.cover(value));
  const manualNodes = { method: null, cover: null };
  const change = {
    method(value) { form.method = value; show(); },
    cover(value) { form.cover = value; record.coverTouched = true; record.manual.cover = manualCoverFor(value, job.materials); show(); },
    manualCover(value) { record.manual.cover = value; form.cover = COVER_NAME.test(value) ? "file" : value; record.coverTouched = true; show(); },
    register(nodes) { Object.assign(manualNodes, nodes); },
  };
  function show() {
    line.textContent = detailsLine(form);
    detailsMethod.value = form.method;
    detailsCover.value = form.cover;
    if (manualNodes.method) manualNodes.method.value = form.method;
    if (manualNodes.cover) manualNodes.cover.value = record.manual.cover;
  }
  const offers = record.manual.offered && !isRecorded(job); // nothing is left to offer once the job is recorded, wherever that happened
  const manualBox = offers ? manualBlock(app, { job, closed, sync: change }) : null;
  const manualButton = manualBox?.querySelector("[data-action=record-manual]") ?? null;
  const savedBox = offers && record.saved ? savedBlock(app, { closed }) : null;
  const savedButton = savedBox?.querySelector("[data-action=record-saved]") ?? null;
  const confirm = el("input", { type: "checkbox", name: "confirm", checked: record.confirmed && !closed, disabled: record.busy || closed, on: { change: (event) => {
    record.confirmed = event.target.checked;
    recordButton.disabled = !record.confirmed || record.busy || closed;
    if (savedButton) savedButton.disabled = !record.confirmed || record.busy || closed;
    if (manualButton) manualButton.disabled = !record.confirmed || record.busy || closed || resumeChoices(job.materials).length !== 1;
    syncPrimary(app, recordButton);
  } } });
  const detailsAts = select("ats", ATS_VENDORS, form.ats, (value) => { form.ats = value; record.atsTouched = true; show(); });
  return step(5, "Record", { "data-role": "record-section", info: "record" },
    el("p", { class: "meta" }, "The extension never submits anything. Use this after you submitted the application yourself."),
    coverTextMissing([...app.state.fill.uploaded], job.materials)
      ? el("p", { "data-role": "cover-needs-text", class: "error" }, COVER_TEXT_HELP)
      : null,
    el("div", { class: "record-details", "data-role": "record-details" },
      line,
      el("label", {}, "ATS", detailsAts),
      el("label", {}, "Method", detailsMethod),
      el("label", {}, "Cover letter", detailsCover),
      el("p", { "data-role": "cover-help", class: "meta" }, COVER_HELP),
      el("label", {}, "Requisition id (optional)", el("input", { name: "requisition", type: "text", value: form.requisition, autocomplete: "off", on: { input: (event) => { form.requisition = event.target.value; } } }))),
    el("label", { class: "check" }, confirm, "I already submitted this application in the browser"),
    recordButton,
    isRecorded(job) ? el("p", { "data-role": "already-recorded", class: "meta" }, `already recorded as ${job.status}`) : null,
    outcome(app),
    savedBox,
    manualBox);
}

