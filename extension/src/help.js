// help.js: builds the packaged help page (help.html) from help-content.js. Every string goes in as text (ui.js el()), so a
// stray "<" in the content stays a "<". The page makes no network call, reads no storage and never touches the page you are
// on: it is part of the extension and opens in a full tab from the panel's Help button or a step's info link.

import { HELP_SECTIONS } from "./help-content.js";
import { el, replaceContent } from "./ui.js";

const INTRO = [
  "This page explains each part of the Steadyhand side panel: what it shows, what its buttons do, when a button is off, and what it never does.",
  "The panel helps you apply; you do the applying. It never submits an application, presses only the answer options it planned (never Submit, Next, a link or a checkbox), and never fills, attaches or adds a job on a LinkedIn page.",
];

function control(item) {
  return el("article", { class: "control" },
    el("h3", {}, item.name),
    el("p", {}, item.does),
    item.disabledWhen ? el("p", { class: "off" }, el("strong", {}, "Off: "), item.disabledWhen) : null,
    item.never ? el("p", { class: "never" }, item.never) : null);
}

function section(item) {
  const heading = `help-${item.id}-title`;
  return el("section", { id: item.id, class: "help-section", "aria-labelledby": heading },
    el("h2", { id: heading }, item.title),
    el("p", {}, item.shows),
    item.buttons.map(control));
}

/** Fills `root` with the title, the table of contents and one section per entry; a section's anchor id is the entry's own id. */
export function renderHelp(root, sections = HELP_SECTIONS) {
  replaceContent(root,
    el("header", { class: "help-head" }, el("h1", {}, "Steadyhand help"), INTRO.map((text) => el("p", { class: "meta" }, text))),
    el("nav", { "aria-label": "Contents", class: "help-toc" }, el("ul", {}, sections.map((item) => el("li", {}, el("a", { href: `#${item.id}` }, item.title))))),
    sections.map(section));
}

const root = document.getElementById("help");
if (root) renderHelp(root);
