// ui.js: DOM building for the panel. Text only ever goes in through textContent / text nodes, so server and page text
// (labels, company names, error text, file names, values) can never become markup. No innerHTML anywhere.

const PROPERTY_ATTRS = new Set(["value", "checked", "disabled", "open", "selected"]);

/** el("button", { "data-action": "scan", on: { click: fn }, disabled: true }, "Label", otherNode) */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (name === "on") for (const [type, handler] of Object.entries(value)) node.addEventListener(type, handler);
    else if (PROPERTY_ATTRS.has(name)) node[name] = value;
    else node.setAttribute(name, value === true ? "" : String(value));
  }
  append(node, children);
  return node;
}

export function append(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function replaceContent(node, ...children) {
  node.replaceChildren();
  return append(node, children);
}

export const button = (label, action, onClick, attrs = {}) => el("button", { type: "button", "data-action": action, on: { click: onClick }, ...attrs }, label);

export const textList = (role, items) => el("ul", { "data-role": role }, items.map((item) => el("li", {}, item)));

/**
 * One numbered step of the flow: a number, a title, then its content. `attrs` go on the section (a data-role).
 * Steps are 1 Job, 2 Documents, 3 Fill and attach, 4 Review, 5 Record; the order never changes.
 */
export function step(number, title, { info, ...attrs } = {}, ...children) {
  const id = `step-${number}-title`;
  const heading = el("h2", { id, class: "step-title" }, el("span", { class: "num", "aria-hidden": "true" }, String(number)), title);
  return el("section", { class: "step", "data-step": String(number), "aria-labelledby": id, ...attrs },
    info ? withInfo(heading, info, title) : heading,
    ...children);
}

/**
 * A small "i" link to a section of the packaged help page (help.html#<id>). It is an ordinary link, so it still works as one; the panel
 * (panel-app.js) catches the click on any [data-help] and opens the page in a full tab with chrome.tabs.create, because a link
 * followed inside the side panel would replace the panel. `label` names what it explains, for screen readers.
 */
export const infoLink = (id, label) =>
  el("a", { class: "info", href: `help.html#${id}`, target: "_blank", rel: "noopener", "data-help": id, "aria-label": `About ${label}` }, "i");

/** A heading with its info link beside it. The link stays outside the heading, so the heading's text is still just its title. */
export const withInfo = (heading, id, label) => el("div", { class: "heading-row" }, heading, infoLink(id, label));

/** A small label for a state: "Ready", "Missing", "Done". `tone` is ok, warn or error. */
export const pill = (text, tone = "neutral") => el("span", { class: "pill", "data-tone": tone }, text);
