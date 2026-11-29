// view-bank.js: the Answers tab (the view switch under the header, and the question bank). The list is the manager's: key, question,
// labels, policy, and whether a value is stored. No value is ever in it. Text from the manager goes in as text only (ui.js).

import { matchingEntries } from "./bank-actions.js";
import { copyButton } from "./view-review.js";
import { el, button, replaceContent, withInfo } from "./ui.js";

const POLICY_TEXT = { fill: "Fills on a click", "always-ask": "Always ask", "never-fill": "Never filled", "fill-if-preauthorised": "Fills if you allowed it" };
const NO_VALUE = "No value is stored for this answer yet.";

/** The Apply | Answers switch. A tablist: the selected tab is the view on screen. */
export function renderViews(app) {
  const { view } = app.state;
  const tab = (label, action, name) => button(label, action, () => app.actions.setView(name), { role: "tab", "aria-selected": view === name ? "true" : "false", class: view === name ? "tab current" : "tab" });
  return el("div", { role: "tablist", "aria-label": "Panel view", class: "view-tabs" }, tab("Apply", "view-apply", "apply"), tab("Answers", "view-answers", "answers"));
}

function entryRow(app, entry) {
  return el("li", { "data-role": "bank-entry", "data-key": entry.key },
    el("span", { class: "label" }, entry.question || entry.key),
    el("span", { class: "tag" }, POLICY_TEXT[entry.policy] ?? entry.policy),
    el("span", { class: "meta key" }, entry.key),
    entry.labels.length > 0 ? el("span", { class: "meta labels" }, `Also asked as: ${entry.labels.join(", ")}`) : null,
    entry.has_value ? copyButton(app, entry.key) : el("span", { class: "meta" }, NO_VALUE));
}

export function renderBank(app) {
  const bank = app.state.bank;
  const list = el("ul", { "data-role": "bank-list", class: "bank" });
  const showList = () => {
    const shown = matchingEntries(bank.entries, bank.query);
    replaceContent(list, shown.length === 0 ? el("li", { "data-role": "bank-none", class: "meta" }, "No matching answers.") : shown.map((entry) => entryRow(app, entry)));
  };
  showList();
  const search = el("input", { name: "bank-search", type: "search", value: bank.query, placeholder: "Search the answers", "aria-label": "Search the answers", autocomplete: "off",
    on: { input: (event) => { app.actions.bankSearch(event.target.value); showList(); } } });
  return el("section", { "data-role": "bank-section", class: "more-block bank-view" },
    withInfo(el("h3", {}, "Answers"), "bank", "Answers"),
    el("p", { class: "meta" }, "The answers you keep for application forms. Copy puts one answer on the clipboard; nothing is typed into a page from here."),
    bank.error ? el("p", { "data-role": "bank-error", class: "error", role: "alert" }, bank.error) : null,
    bank.error ? button("Try again", "reload-bank", () => app.actions.bankLoad(), { disabled: bank.busy }) : null,
    bank.busy ? el("p", { "data-role": "bank-loading", class: "meta", role: "status" }, "Loading the answers.") : null,
    bank.loaded ? [search, list] : null);
}
