// view-find.js: the Find jobs step under More. Three searches (each asks first, in the panel), the progress and Cancel of the one
// that runs, and the undecided results with Add / Ignore posting / Ignore company. A result is text from the web or from mail:
// it is shown with textContent only, never as a link or markup, and its description is never sent to the panel at all.

import {
  CANCEL_FIND_NOTE, DECISION_HELP, FIND_STARTS, MAX_IGNORE_REASON, MAX_SEARCH_TEXT, NO_CANDIDATES, RUNNING_OTHER, RUNNING_TEXT, RUN_MODE_LABELS, SEARCHING,
  findConfirmText,
} from "./find-copy.js";
import { canCancelFind } from "./find-actions.js";
import { el, button, pill, withInfo } from "./ui.js";

/** How many results the panel lists; the rest wait in the manager. */
const MAX_LISTED = 30;

const oneLine = (value) => String(value ?? "").replace(/[\s\u0085]+/gu, " ").trim();

const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
};

function confirmBox(app, f) {
  return el("div", { "data-role": "find-confirm", role: "group", "aria-label": "Confirm search" },
    el("p", {}, findConfirmText(f.confirm)),
    f.confirm === "free" ? el("p", { class: "meta" }, `Search for: ${oneLine(f.text)}`) : null,
    el("div", { class: "row" },
      button("Yes, run it", "confirm-find", () => app.actions.startFind(), { class: "primary", disabled: f.busy }),
      button("Not now", "cancel-find-confirm", () => app.actions.cancelFindConfirm())));
}

function progress(app, run) {
  const who = run.via === "manager" ? " Started from the manager." : run.via === "extension" ? " Started from this panel." : "";
  const words = run.mode === "alerts" || run.mode === "boards" || run.mode === "free" ? SEARCHING : (RUNNING_TEXT[run.mode] ?? RUNNING_OTHER);
  return el("div", { "data-role": "find-progress", role: "status" },
    el("p", {}, `${words}${who}`),
    canCancelFind(run) ? [button("Cancel", "cancel-find-run", () => app.actions.cancelFindRun()), el("p", { class: "meta" }, CANCEL_FIND_NOTE)] : null);
}

function starts(app, f, disabled) {
  const label = new Map(FIND_STARTS);
  const start = (mode) => button(label.get(mode), `find-${mode}`, () => app.actions.askFind(mode), { disabled });
  return el("div", { "data-role": "find-starts" },
    el("div", { class: "row" }, start("alerts"), start("boards")),
    el("label", {}, "What to search for",
      el("input", {
        type: "text", name: "find-text", value: f.text, maxlength: String(MAX_SEARCH_TEXT), placeholder: "For example: AI chief of staff roles", autocomplete: "off",
        on: { input: (event) => app.actions.setFindText(event.target.value) },
      })),
    el("div", { class: "row" }, start("free")));
}

function candidate(app, run, item) {
  const ui = app.state.find.item[`${run.run}|${item.id}`] ?? { busy: false, error: "", reason: "" };
  const host = item.url ? hostOf(item.url) : "";
  const decide = (decision) => () => app.actions.decide(run.run, item.id, decision);
  return el("li", { "data-role": "candidate", "data-run": run.run, "data-item": item.id },
    el("p", {}, el("span", { class: "label" }, item.company), item.title),
    el("p", { class: "meta" }, [item.location, host, RUN_MODE_LABELS[run.mode] ?? run.mode].filter(Boolean).join(" · ")),
    item.band ? el("p", { class: "meta" }, pill(item.score === null ? item.band : `${item.band} ${item.score}`, "neutral")) : null,
    item.filtered ? el("p", { class: "meta" }, pill("Filtered by title", "warn")) : null,
    item.pay_text ? el("p", { class: "meta" }, `Posted pay: ${item.pay_text}`) : null,
    item.reason ? el("p", { class: "meta" }, item.reason) : null,
    ui.error ? el("p", { "data-role": "candidate-error", class: "error", role: "alert" }, ui.error) : null,
    el("label", {}, "Reason for ignoring (optional)",
      el("input", { type: "text", name: "reason", value: ui.reason, maxlength: String(MAX_IGNORE_REASON), autocomplete: "off", on: { input: (event) => app.actions.setReason(run.run, item.id, event.target.value) } })),
    el("div", { class: "row" },
      button("Add", "candidate-accept", decide("accept"), { class: "primary", disabled: ui.busy }),
      button("Ignore posting", "candidate-ignore-posting", decide("ignore-posting"), { disabled: ui.busy }),
      button("Ignore company", "candidate-ignore-company", decide("ignore-company"), { disabled: ui.busy })));
}

function candidates(app, f) {
  const runs = f.runs ?? [];
  const rows = runs.flatMap((run) => run.items.map((item) => ({ run, item })));
  const shown = rows.slice(0, MAX_LISTED);
  const managerHref = `${app.state.settings.server}/find`;
  return el("div", { "data-role": "candidates" },
    el("h4", {}, rows.length === 0 ? "Results to review" : `Results to review (${rows.length})`),
    f.loadError ? el("p", { "data-role": "candidates-error", class: "error", role: "alert" }, f.loadError) : null,
    rows.length === 0 ? el("p", { "data-role": "candidates-empty", class: "meta" }, NO_CANDIDATES) : el("ul", {}, shown.map(({ run, item }) => candidate(app, run, item))),
    rows.length > shown.length ? el("p", { "data-role": "candidates-more", class: "meta" }, `${rows.length - shown.length} more are waiting in the manager.`) : null,
    rows.length > 0 ? el("p", { class: "meta" }, DECISION_HELP) : null,
    el("div", { class: "row" },
      button("Reload results", "reload-candidates", () => app.actions.loadCandidates(), { class: "quiet", disabled: f.load === "loading" }),
      el("a", { "data-role": "open-find", "data-manager": true, href: managerHref, target: "_blank", rel: "noopener noreferrer" }, "Open Find jobs in manager")));
}

export function renderFind(app) {
  const f = app.state.find;
  const run = app.state.run ?? null;
  const running = run?.state === "running" && run.kind === "find-jobs";
  const elsewhere = run?.state === "running" && !running;
  return el("section", { "data-role": "find-section", class: "more-block" },
    withInfo(el("h3", {}, "Find jobs"), "find", "Find jobs"),
    f.error ? el("p", { "data-role": "find-error", class: "error", role: "alert" }, f.error) : null,
    f.notice ? el("p", { "data-role": "find-notice", class: "notice", role: "status" }, f.notice) : null,
    running ? progress(app, run) : null,
    f.confirm && !running ? confirmBox(app, f) : starts(app, f, f.busy || running || elsewhere),
    elsewhere ? el("p", { "data-role": "find-busy", class: "meta" }, "Claude is busy with another run. Wait for it to finish, then try again.") : null,
    candidates(app, f));
}
