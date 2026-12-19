// view-job.js: step 1, the matched job or, when the page matches nothing, a searchable job picker.

import { pageOffer } from "./find-actions.js";
import { MAX_PAGE_COMPANY, MAX_PAGE_TITLE, PAGE_CONFIRM } from "./find-copy.js";
import { isManagerPage, managerLink } from "./manager-link.js";
import { titleHints } from "./match.js";
import { el, button, pill, replaceContent, step } from "./ui.js";

const CLOSED = new Set(["skip", "rejected", "withdrawn", "declined", "accepted", "ghosted"]);
const HOW = { apply_url: "Matched by apply URL", listing: "Matched by posting URL", "ats-id": "Matched by ATS job id", company: "Matched by company name", pick: "Your pick for this page" };
const MAX_PICK_ITEMS = 50;

const jobLabel = (job) => `${job.company} — ${job.title}`;

function header(app, job, how) {
  return el("div", { "data-role": "job-header", class: "job" },
    managerLink(app, job.id, "job-link", { class: "job-link", "aria-label": `${jobLabel(job)}: open in manager, new tab` },
      el("p", { class: "job-company" }, job.company),
      el("p", { class: "job-title" }, job.title)),
    el("p", { class: "job-meta" }, pill(job.status, "neutral"), el("span", { "data-role": "match-how", class: "meta" }, HOW[how] ?? "")));
}

function matches(job, query) {
  const hay = `${job.company} ${job.title}`.toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((part) => hay.includes(part));
}

function picker(app) {
  const { state } = app;
  const list = el("ul", { "data-role": "pick-list" });
  // One box, kept right under the pressed job: at the end of a long list it is off screen and the press seems to do nothing.
  const confirmBox = el("div", { "data-role": "pick-confirm-box" });
  const showConfirm = () => {
    const job = state.pick;
    let host = null;
    for (const item of list.querySelectorAll("[data-role=pick-item]")) {
      const picked = job !== null && item.dataset.job === job.id;
      item.setAttribute("aria-expanded", String(picked));
      if (picked) host = item.parentElement;
    }
    if (!host) {
      confirmBox.remove();
      return replaceContent(confirmBox);
    }
    const note = job.apply_url
      ? `Remember this page as ${job.company} on this browser only. The job's apply URL in the tracker does not change.`
      : `Use this page as the apply URL for ${job.company}? This sets the job's apply URL in the tracker (a file change you commit later) and remembers the pick on this browser.`;
    host.append(confirmBox);
    return replaceContent(confirmBox, el("div", { "data-role": "pick-confirm" },
      el("p", {}, note),
      el("p", { class: "meta" }, managerLink(app, job.id, "pick-manager-link", { "aria-label": `${jobLabel(job)}: open in manager, new tab` }, "Open in manager")),
      el("div", { class: "row" }, button("Confirm", "confirm-pick", () => app.actions.confirmPick(), { class: "primary" }), button("Cancel", "cancel-pick", () => { state.pick = null; showConfirm(); }))));
  };
  const pick = (job) => {
    state.pick = job;
    showConfirm();
    confirmBox.firstElementChild?.scrollIntoView?.({ block: "nearest" });
  };
  const showList = () => {
    const hinted = new Set(titleHints(state.tab?.title, state.jobs).map((job) => job.id));
    const ranked = [...state.jobs].sort((a, b) => Number(hinted.has(b.id)) - Number(hinted.has(a.id)) || Number(CLOSED.has(a.status)) - Number(CLOSED.has(b.status)));
    const shown = ranked.filter((job) => matches(job, state.search)).slice(0, MAX_PICK_ITEMS);
    replaceContent(list, shown.length === 0 ? el("li", { class: "meta" }, "No matching jobs.") : shown.map((job) =>
      el("li", {}, el("button", { type: "button", "data-role": "pick-item", "data-job": job.id, "aria-expanded": "false", on: { click: () => pick(job) } },
        jobLabel(job), hinted.has(job.id) ? el("span", { "data-role": "pick-hint", class: "meta pick-hint" }, "Title matches this tab") : null))));
    showConfirm();
  };
  const search = el("input", { name: "search", type: "search", value: state.search, placeholder: "Search company or title", "aria-label": "Search company or title", autocomplete: "off",
    on: { input: (event) => { state.search = event.target.value; showList(); } } });
  showList();
  return el("div", { "data-role": "picker" }, el("p", { class: "lead" }, "Which job is this page?"), search, list);
}

/**
 * "Add this page as a job": for a page that matches none of the jobs. The first click opens a small form and reads nothing; the
 * second click ("Yes, add it") reads this tab's text and sends it. Never offered on LinkedIn (pageOffer) or for a page that is a job
 * or a candidate already. Its notice and error belong to the page they were made on.
 */
function addPageBlock(app) {
  const { state } = app;
  const page = state.find.page;
  const mine = page.key === state.key;
  const error = mine && page.error ? el("p", { "data-role": "page-error", class: "error", role: "alert" }, page.error) : null;
  if (mine && page.open) {
    return el("div", { "data-role": "page-confirm", role: "group", "aria-label": "Add this page as a job" },
      el("p", {}, PAGE_CONFIRM),
      el("label", {}, "Company",
        el("input", { type: "text", name: "page-company", value: page.company, maxlength: String(MAX_PAGE_COMPANY), autocomplete: "off", on: { input: (event) => app.actions.setPageField("company", event.target.value) } })),
      el("label", {}, "Job title",
        el("input", { type: "text", name: "page-title", value: page.title, maxlength: String(MAX_PAGE_TITLE), autocomplete: "off", on: { input: (event) => app.actions.setPageField("title", event.target.value) } })),
      error,
      el("div", { class: "row" },
        button("Yes, add it", "confirm-add-page", () => app.actions.addPage(), { class: "primary", disabled: page.busy }),
        button("Not now", "cancel-add-page", () => app.actions.cancelAddPage(), { disabled: page.busy })));
  }
  const notice = mine && page.notice ? el("p", { "data-role": "page-notice", class: "notice", role: "status" }, page.notice) : null;
  if (!pageOffer(state)) return notice;
  return el("div", { "data-role": "add-page" }, notice, error,
    el("p", { class: "meta" }, "Not one of your jobs yet? Add this page as a candidate to review in the manager."),
    button("Add this page as a job", "add-page", () => app.actions.askAddPage(), { class: "quiet" }));
}

export function renderJob(app) {
  const { state } = app;
  const flash = state.notice ? el("p", { "data-role": state.notice.role, class: state.notice.role === "info" ? "meta" : "error", role: "alert" }, state.notice.text) : null;
  const notice = state.pickError ? el("p", { "data-role": "pick-error", class: "error", role: "alert" }, state.pickError) : null;
  if (state.key === "") {
    return step(1, "Job", { "data-role": "job-section", info: "job" }, flash, notice, el("p", { "data-role": "no-page", class: "meta" }, "Open a job application page in this window to use the panel."));
  }
  if (isManagerPage(state)) {
    return step(1, "Job", { "data-role": "job-section", info: "job" }, flash, notice, el("p", { "data-role": "manager-page", class: "meta" }, "This is the manager. Open a job application page in this window to use the panel."));
  }
  return step(1, "Job", { "data-role": "job-section", info: "job" }, flash, notice, state.match ? header(app, state.match.job, state.match.how) : [picker(app), addPageBlock(app)]);
}
