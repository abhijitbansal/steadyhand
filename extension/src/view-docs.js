// view-docs.js: step 2, the job's documents. What state they are in (decided from the real files in the job folder, never from
// the posting or a file count), the files themselves (each opens read-only in a tab), and the one action that moves them on:
// Generate, then Approve documents. Both start only after the in-panel confirmation (docs-actions.js); the server also
// refuses them without `confirm: true`, and caps how many runs this panel can start per day.

import { jobManagerHref } from "./manager-link.js";
import { COVER_NAME, RESUME_NAME } from "./attach-slots.js";
import { isSentFile } from "./file-actions.js";
import { APPROVING, CANCEL_NOTE, DRAFT_LABELS, DRAFT_NAMES, GENERATE_CONFIRM, GETTING_READY, MERGE_REMINDER, approveConfirmFor, draftNamesFor, howToApproveFor } from "./docs-copy.js";
import { primaryStep } from "./primary.js";
import { el, button, pill, step } from "./ui.js";

export { DRAFT_FILES } from "./docs-copy.js";

// The files an application can carry: the resume and the cover letter. Everything else in the job folder is for reading.
const SENT = /^[A-Z][A-Za-z0-9]*(?:-[A-Za-z0-9]+){0,5}?-(Resume|Cover-Letter)-/;
const NO_RESUME = "Resume PDF (Approve documents makes it)";
// Statuses before the job is being pursued: there is nothing to generate yet.
const BEFORE_PURSUE = new Set(["found", "scored"]);
const NO_DOCS = { confirm: null, busy: false, working: null, error: "", notice: "", linkCheck: null };

const namesOf = (job) => (Array.isArray(job.materials) ? job.materials : []);

/**
 * What the files add up to.
 *   pursue, decided only from the draft files: not-drafted (none), draft-incomplete (some), draft (all six, or the four a site-off run writes; not approved);
 *   found or scored: not-started;
 *   later: missing (the record cannot be made, or no resume PDF), resume-only, or ready.
 * The server's missing list does not check the cover letter (record_missing_no_cover), so "ready" also needs the cover
 * letter file itself in the job folder. `siteOn` is `site_on` from /api/ext/jobs; false makes case.yaml and link-intro.txt optional.
 */
export function docsState(job, siteOn = true) {
  const names = namesOf(job);
  const drafts = DRAFT_NAMES.filter((name) => names.includes(name)); // every draft file that exists, an old case.yaml included
  if (job.status === "pursue") {
    const kind = draftNamesFor(siteOn).every((name) => names.includes(name)) ? "draft" : drafts.length > 0 ? "draft-incomplete" : "not-drafted";
    return { kind, missing: [], drafts };
  }
  if (BEFORE_PURSUE.has(job.status)) return { kind: "not-started", missing: [], drafts };
  const missing = [...(Array.isArray(job.record_missing_no_cover) ? job.record_missing_no_cover : [])];
  if (missing.length === 0 && !names.some((name) => RESUME_NAME.test(name))) missing.push(NO_RESUME);
  if (missing.length > 0) return { kind: "missing", missing, drafts };
  return { kind: names.some((name) => COVER_NAME.test(name)) ? "ready" : "resume-only", missing, drafts };
}

const LINE = {
  "not-drafted": "No documents yet. Generate them here: Claude drafts the resume and cover letter in a few minutes.",
  "draft-incomplete": "Draft incomplete: some files are missing, or Claude is still writing.",
  draft: "Drafted, not approved yet. Read each file, then approve.",
  "not-started": "No documents yet. Move this job to Pursuing in the manager first.",
  missing: "Not ready. These are missing:",
  ready: "Resume and cover letter are ready.",
  "resume-only": "Resume ready; cover letter missing.",
};
const PILL = {
  "not-drafted": ["No documents", "neutral"], "draft-incomplete": ["Incomplete", "warn"], draft: ["Draft", "warn"], "not-started": ["Not started", "neutral"],
  missing: ["Missing", "error"], ready: ["Ready", "ok"], "resume-only": ["Resume only", "warn"],
};

/** The manager's Documents section for this job. The server is the paired one, already checked to be http://127.0.0.1:<port>. */
const managerHref = (app, job) => jobManagerHref(app, job.id, "#documents");

/** What the panel keeps about this job's Documents step (confirmation, progress notices); fresh when it was for another job. */
const uiFor = (app, job) => (app.state.docs?.jobId === job.id ? app.state.docs : NO_DOCS);

/**
 * The shared run state, for this job: is Claude drafting it (and who started that), or busy with another run (Check email on
 * this same job, or any run on another job), and can a run start at all.
 */
function runFor(app, job) {
  const run = app.state.run ?? null;
  const active = run?.state === "running" && run.kind === "tailor";
  return {
    here: active && run.job === job.id,
    via: active && run.job === job.id ? run.via ?? null : null,
    elsewhere: run?.state === "running" && !(active && run.job === job.id),
    checkEmailHere: run?.state === "running" && run.kind === "check-email" && run.job === job.id,
    unavailable: run && run.available === false && run.state !== "running" ? run.unavailable_reason || "Claude cannot run right now." : null,
  };
}

/** One file action (a function of a file name that answers null or a message) as a handler: a message is shown in the step's error line. */
function fileFn(error, action) {
  return async (name) => {
    error.hidden = true;
    const failure = await action(name);
    if (failure) {
      error.textContent = failure;
      error.hidden = false;
    }
  };
}

// Open reads a file in a tab. The resume and the cover letter files also carry Download (saved under their own name), Show in Finder and Copy path.
const fileRow = (open, name, label, files) =>
  el("li", { "data-role": "material", "data-name": name }, el("span", { class: "name", title: label === name ? undefined : name }, label), button("Open", "open-material", () => open(name)),
    files && isSentFile(name)
      ? [button("Download", "download-file", () => files.download(name)), button("Show in Finder", "reveal-file", () => files.reveal(name)), button("Copy path", "copy-path", () => files.copyPath(name))]
      : null);

/** The draft files that exist, each by its friendly name, in reading order. */
function draftFiles(open, drafts) {
  const rows = DRAFT_NAMES.filter((name) => drafts.includes(name));
  if (rows.length === 0) return null;
  return el("div", { "data-role": "draft-files" }, el("ul", { class: "files" }, rows.map((name) => fileRow(open, name, DRAFT_LABELS.get(name)))));
}

/** Every other file in the folder: the resume and cover letter lead (ready states), the rest wait in a closed details. */
function otherFiles(open, names, skip, files) {
  const shown = names.filter((name) => !skip.has(name));
  const main = shown.filter((name) => SENT.test(name));
  const rest = shown.filter((name) => !SENT.test(name));
  return el("div", { "data-role": "materials" },
    main.length > 0 ? el("ul", { class: "files" }, main.map((name) => fileRow(open, name, name, files))) : null,
    rest.length > 0
      ? el("details", { class: "other-files" }, el("summary", {}, main.length > 0 ? `Other files (${rest.length})` : `Files (${rest.length})`), el("ul", { class: "files" }, rest.map((name) => fileRow(open, name, name, files))))
      : null);
}

const howToApprove = (siteOn) =>
  el("div", {}, el("p", { class: "meta" }, el("strong", {}, "How to approve")), el("ol", { "data-role": "how-to-approve", class: "steps" }, howToApproveFor(siteOn).map((text) => el("li", {}, text))));

/** The two-step confirmation, in the panel (no browser dialog): the exact text of what will happen, then a button that does it. */
function confirmBox(app, job, kind, ui) {
  const generate = kind === "generate";
  return el("div", { "data-role": "docs-confirm", role: "group", "aria-label": generate ? "Confirm Generate" : "Confirm Approve documents" },
    el("p", {}, generate ? GENERATE_CONFIRM : approveConfirmFor(job.company, app.state.siteOn)),
    el("div", { class: "row" },
      generate
        ? button("Yes, generate", "confirm-generate", () => app.actions.generateDocs(), { class: "primary", disabled: ui.busy })
        : button("Yes, approve", "confirm-approve", () => app.actions.approveDocs(), { class: "primary", disabled: ui.busy }),
      button("Not now", "cancel-confirm", () => app.actions.cancelConfirm())));
}

/** Progress, plain errors and notices, then whichever button the state calls for. */
function actions(app, job, docs, ui) {
  const run = runFor(app, job);
  const asPrimary = primaryStep(app) === "docs";
  const generate = (label, primary) => button(label, "generate-docs", () => app.actions.askGenerate(), { class: primary ? "primary" : "quiet", disabled: ui.busy || run.elsewhere || run.unavailable !== null });
  const parts = [
    ui.error ? el("p", { "data-role": "docs-error", class: "error", role: "alert" }, ui.error) : null,
    ui.notice ? el("p", { "data-role": "docs-notice", class: "notice", role: "status" }, ui.notice) : null,
    ui.busy && ui.working === "approve" ? el("p", { "data-role": "approve-progress", role: "status" }, APPROVING) : null,
    ui.busy && ui.working === "generate" ? el("p", { "data-role": "generate-progress", role: "status" }, GETTING_READY) : null,
  ];
  if (run.here) {
    const who = run.via === "manager" ? " Started from the manager." : run.via === "extension" ? " Started from this panel." : "";
    return [...parts, el("div", { "data-role": "run-progress", role: "status" },
      el("p", {}, `Claude is drafting your documents. This takes a few minutes; you can keep this panel open.${who}`),
      button("Cancel", "cancel-run", () => app.actions.cancelRunDocs()),
      el("p", { class: "meta" }, CANCEL_NOTE))];
  }
  if (ui.confirm) return [...parts, confirmBox(app, job, ui.confirm, ui)];
  const notes = [
    run.elsewhere
      ? el("p", { "data-role": "docs-busy", class: "meta" }, run.checkEmailHere ? "Check email is running for this job. Wait for it to finish, then try again." : "Claude is busy with another job. Wait for it to finish, then try again.")
      : null,
    run.unavailable ? el("p", { "data-role": "docs-unavailable", class: "meta" }, run.unavailable) : null,
  ];
  if (docs.kind === "not-drafted" || docs.kind === "draft-incomplete") return [...parts, generate("Generate resume and cover letter", asPrimary), ...notes];
  if (docs.kind === "draft") {
    const approve = button("Approve documents", "approve-docs", () => app.actions.askApprove(), { class: asPrimary ? "primary" : undefined, disabled: ui.busy || run.elsewhere });
    return [...parts, approve, generate("Generate again", false), el("p", { class: "meta" }, "Generating again replaces the draft."), ...notes];
  }
  return parts;
}

/** Ready states: is the public case-study link live? Not live shows why and how to fix it, with Check again. */
function linkState(app, job, ui) {
  if (app.state.siteOn === false) return null; // site off: there is no case-study link, so a leftover one has no state to show
  const check = ui.linkCheck;
  if (job.link_live === true || check?.live === true) {
    return el("p", { "data-role": "docs-link", class: "meta" }, check?.live === true && job.link_live !== true ? "The link is live now." : "Case-study link is live.");
  }
  if (job.link_live !== false) return null;
  // The server's reason is "case-study page not live (HTTP 404)": the sentence already says "not live", so only the rest is added.
  const detail = typeof job.link_live_reason === "string" ? job.link_live_reason.replace(/^case-study page not live\s*/i, "").trim() : "";
  const why = detail === "" ? "" : detail.startsWith("(") ? ` ${detail}` : `: ${detail}`;
  return el("div", { "data-role": "docs-link", role: "note" },
    el("p", { class: "meta" }, `Case-study link is not live yet${why}. Your resume is not attached to applications until it is.`),
    el("p", { class: "meta" }, MERGE_REMINDER),
    button("Check again", "check-docs-link", () => app.actions.checkDocsLink()),
    check ? el("p", { "data-role": "link-check-result", class: "meta" }, `Still not live: ${check.reason}`) : null);
}

export function renderDocs(app) {
  const job = app.state.match.job;
  const siteOn = app.state.siteOn !== false;
  const docs = docsState(job, siteOn);
  const ui = uiFor(app, job);
  const error = el("p", { "data-role": "material-error", class: "error", role: "alert", hidden: true });
  const open = fileFn(error, (name) => app.actions.openMaterial(job, name));
  const files = {
    download: fileFn(error, (name) => app.actions.downloadFile(job, name)),
    reveal: fileFn(error, (name) => app.actions.revealFile(job, name)),
    copyPath: fileFn(error, (name) => app.actions.copyFilePath(job, name)),
  };
  const names = namesOf(job);
  const pursuing = job.status === "pursue";
  const skip = pursuing ? new Set(DRAFT_NAMES) : new Set();
  const guide = (docs.kind === "not-drafted" || docs.kind === "draft" || docs.kind === "draft-incomplete") && !runFor(app, job).here;
  return step(2, "Documents", { "data-role": "docs-section", "data-state": docs.kind, info: "docs" },
    el("p", { class: "state-line" }, pill(...PILL[docs.kind]), el("span", { "data-role": "docs-line" }, LINE[docs.kind])),
    docs.missing.length > 0 ? el("ul", { "data-role": "docs-missing", class: "plain" }, docs.missing.map((name) => el("li", {}, name))) : null,
    pursuing ? draftFiles(open, docs.drafts) : null,
    guide ? howToApprove(siteOn) : null,
    pursuing ? actions(app, job, docs, ui) : [ui.notice ? el("p", { "data-role": "docs-notice", class: "notice", role: "status" }, ui.notice) : null, ui.error ? el("p", { "data-role": "docs-error", class: "error", role: "alert" }, ui.error) : null],
    docs.kind === "ready" || docs.kind === "resume-only" ? linkState(app, job, ui) : null,
    names.length > 0 ? otherFiles(open, names, skip, files) : null,
    error,
    docs.kind === "missing" || docs.kind === "resume-only"
      ? el("p", { class: "meta" }, "Generate and approve them in the manager: it runs the drafting steps and keeps the files for you to read first.")
      : null,
    el("p", { class: "meta" }, el("a", { "data-role": "open-manager", "data-manager": true, href: managerHref(app, job), target: "_blank", rel: "noopener noreferrer" }, "Open in manager")));
}
