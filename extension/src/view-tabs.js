// view-tabs.js: the tab manager. Open tabs matched to a job, with their state; a click focuses the tab.

import { managerLink } from "./manager-link.js";
import { tabStates } from "./tabs.js";
import { el, withInfo } from "./ui.js";

const STATE_TEXT = { "not-started": "not started", "in-progress": "in progress", applied: "applied" };

export function renderTabs(app) {
  const { state } = app;
  const rows = tabStates(state.tabs, state.bindings, state.jobs, state.sessions);
  return el("section", { "data-role": "tabs-section", class: "more-block" },
    withInfo(el("h3", {}, "Application tabs"), "tabs", "Application tabs"),
    rows.length === 0
      ? el("p", { class: "meta" }, "No open tabs matched to a job.")
      : el("ul", {}, rows.map((row) => el("li", { class: "tab-line" }, el("button", {
        type: "button", "data-role": "tab-row", "data-tab-id": String(row.tabId), class: row.tabId === state.tab?.id ? "current" : "",
        on: { click: () => app.actions.focusTab(row.tabId) },
      }, `${row.company} — ${row.title} · ${STATE_TEXT[row.state]}`),
      managerLink(app, row.jobId, "tab-manager-link", { class: "meta", "aria-label": `${row.company} — ${row.title}: open in manager, new tab` }, "Manager")))));
}
