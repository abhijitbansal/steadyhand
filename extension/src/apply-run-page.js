// apply-run-page.js: what an Apply run reads from its own tab, whichever tab is in front: where the form is, its questions, what they hold, everything
// else the page shows, whether it is a sign-in, and the inventory the manager sorts. Every read asks for nothing (access was given at the start) and a value
// never leaves the function that looked at it.

import { buildInventory } from "./form-plan-flow.js";
import { withDropdownOptions } from "./form-plan-options.js";
import { countFormFields, listEmbeddedFrames, pickFormFrame } from "./frames.js";
import { createPage } from "./page.js";
import { fieldKeys } from "./record-flow.js";
import { isSubmissionSignal } from "./submission.js";

const MAX_PAGE_TEXT = 200_000;
const MAX_SIGN_IN_FIELDS = 3; // a form with a password among its questions has more
const MAX_ACCOUNT_FIELDS = 12; // and so has one that makes an account beside an application
const CODE_LABEL = /\b(?:verification|security|one[- ]time|login|sign[- ]?in|authenticat\w+|confirmation|\d[- ]digit) ?(?:code|pass ?(?:code|word)|pin)\b|\b(?:code|pass ?code|otp)\b.{0,20}\b(?:sent|e-?mailed|texted|received)\b|^(?:enter )?(?:the |your )?(?:access )?(?:code|pass ?code|otp)\s*[:*]*$/i;
const MIN_DIGIT_BOXES = 4; // a code with a box for each digit
const LOGIN_LABEL = /\b(?:e-?mail|user ?(?:name|id)|phone|mobile|remember|trust)\b/i;
const DROPDOWNS = new Set(["react-select", "typeahead"]);

export const pageIn = (chrome, tab, frameId) => createPage(chrome, { id: tab.id, url: tab.url }, { requestAccess: false, frameId });

/* c8 ignore start -- runs in the page */
/** In the page: everything it says (shown or folded away) and holds, and what its buttons and boxes make of it. */
function readFrame(limit) {
  const isShown = (el) => (el.checkVisibility ? el.checkVisibility({ visibilityProperty: true }) : true);
  const plain = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
  const roots = [document];
  for (const root of roots) for (const el of root.querySelectorAll("*")) if (el.shadowRoot) roots.push(el.shadowRoot);
  const all = (selector) => roots.flatMap((root) => [...root.querySelectorAll(selector)]);
  const body = document.body;
  const visible = String(body?.innerText ?? body?.textContent ?? "").slice(0, limit);
  const parts = [];
  let size = 0;
  for (const root of body ? [body, ...roots.slice(1)] : []) {
    const walker = document.createTreeWalker(root, 4); // 4: text nodes
    while (size < limit && walker.nextNode()) {
      const text = walker.currentNode.data;
      if (text.trim() === "" || /^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(walker.currentNode.parentElement?.tagName)) continue;
      parts.push(text);
      size += text.length;
    }
  }
  const labelOf = (el) => plain([...(el.labels ?? [])].map((one) => one.textContent).join(" ") || el.getAttribute("aria-label") || String(el.getAttribute("aria-labelledby") ?? "").split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ") || el.getAttribute("placeholder")).replace(/\s*[*✱]+$/, "");
  const isAside = (el) => el.closest("header,nav,aside,[role=banner],[role=navigation],[role=search]") !== null; // the site's own, not the form's
  const boxes = all("input,textarea,select").filter((el) => !/^(?:password|hidden|checkbox|radio|file|submit|button|image|reset|range|search|color)$/.test(el.type));
  const values = boxes.map((el) => ({ el, value: el.tagName === "SELECT" ? [...el.selectedOptions].map((one) => one.textContent).join(" ") : el.value })).filter(({ value }) => plain(value) !== "");
  const buttons = all("button,a,[role=button],input[type=submit],input[type=button]").filter(isShown).map((el) => ({ isAside: isAside(el), isLink: el.tagName === "A" && el.getAttribute("role") !== "button", text: plain(el.value || el.textContent || el.getAttribute("aria-label")) }));
  const says = (words, links = true) => buttons.some((one) => !one.isAside && (links || !one.isLink) && words.test(one.text));
  return {
    origin: location.origin,
    visible,
    text: [visible, ...parts, ...all("[aria-label]").map((el) => el.getAttribute("aria-label")), ...buttons.map((one) => one.text), ...values.map(({ el, value }) => `${labelOf(el)}\n${value}`)].join("\n"),
    boxes: values.filter(({ el }) => isShown(el) && !isAside(el)).map(({ el, value }) => ({ label: labelOf(el), names: plain(`${el.name} ${el.id}`.replace(/[-_.[\]]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2")), value })),
    passwords: all("input[type=password]").filter(isShown).length,
    hasCodeBox: all("input[autocomplete~=one-time-code]").some(isShown),
    digitBoxes: all("input[maxlength='1']").filter(isShown).length,
    hasSignInButton: says(/^(?:(?:sign|log)[ -]?in (?:with|using|via)\b|continue with (?!.*\b(?:application|applying|resume|cv|form|draft|this|your|my|the)\b))/i) || (says(/^(?:sign|log)[ -]?in$/i, false) && !says(/\bapply\b/i)),
    makesAccount: says(/\b(?:create (?:an? |my |your )?(?:new )?(?:account|profile|login)|register|sign[ -]?up)\b/i, false),
    canSubmit: says(/^(?:submit|send)(?: (?:my|your|the|this))?(?: (?:job )?application| form)?[.!]?$/i, false),
  };
}
/* c8 ignore stop */

/** What the run's page shows beside its questions: `text` and `boxes` (every text box and list with a value) of the page, of the form's frame and of the frames of `origins`, the rest of the form's own. */
export async function readShown(chrome, tabId, frameId, origins = []) {
  const results = (await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: readFrame, args: [MAX_PAGE_TEXT] })) ?? [];
  const form = results.find((one) => one.frameId === frameId)?.result;
  if (typeof form?.text !== "string") throw new Error("page returned no text");
  const frames = results.filter((one) => typeof one.result?.text === "string" && (one.frameId === 0 || one.frameId === frameId || origins.includes(one.result.origin))).map((one) => one.result);
  return { ...form, visible: frames.map((one) => one.visible).join("\n"), text: frames.map((one) => one.text).join("\n"), boxes: frames.flatMap((one) => one.boxes) };
}

/**
 * `signIn`: the page is a sign-in, a new account or a code, which is the applicant's. `isAccount`: it shows a password box and may be one. `maySignIn`: only a button
 * says so, and it may be the site's own. `isLogin`: on the way
 * from a sign-in it is one more step of it (a name or an email alone). A form that asks for
 * a password among many questions, or beside its uploads, is a form.
 */
export function signInOf(fields, shown) {
  const hasFiles = fields.some((field) => field.widget === "file");
  const isCode = !hasFiles && ((shown.hasCodeBox && fields.length <= MAX_SIGN_IN_FIELDS) || shown.digitBoxes >= MIN_DIGIT_BOXES || (fields.length > 0 && fields.length <= MAX_SIGN_IN_FIELDS && fields.some((field) => CODE_LABEL.test(field.label)) && fields.every((field) => CODE_LABEL.test(field.label) || LOGIN_LABEL.test(field.label))));
  const isAccount = shown.passwords > 0 && (fields.length <= MAX_SIGN_IN_FIELDS || (!hasFiles && fields.length <= MAX_ACCOUNT_FIELDS));
  const maySignIn = fields.length === 0 && shown.passwords === 0 && !isCode && shown.hasSignInButton && !shown.canSubmit;
  const signIn = isCode || (isAccount && (fields.length <= MAX_SIGN_IN_FIELDS || shown.passwords > 1 || shown.makesAccount)) || maySignIn;
  return { signIn, maySignIn, isAccount, isLogin: isAccount || (fields.length === 1 && LOGIN_LABEL.test(fields[0].label)) };
}

/**
 * The run's page as it is now, or null while it loads: { tab, frameId, frameOrigin, page, fields, seen, info, shown, signIn, isAccount }. `origins` are the sites
 * the run was given: a form is looked for in the page itself and in the frames of those sites. `seen` holds the answers: the caller reads it and lets it go.
 */
export async function lookAt(chrome, tabId, origins) {
  const tab = await chrome.tabs.get(tabId);
  if (tab.status === "loading") return null;
  const embedded = (await listEmbeddedFrames(chrome, tabId)).filter((frame) => origins.includes(frame.origin));
  const counts = embedded.length === 0 ? [] : await countFormFields(chrome, tabId);
  const frameId = pickFormFrame(counts, embedded.map((frame) => frame.origin));
  const page = pageIn(chrome, tab, frameId);
  const fields = await page.scan();
  const files = fields.filter((field) => field.widget === "file").map((field) => field.id);
  const shown = await readShown(chrome, tabId, frameId, origins);
  return {
    tab, frameId, frameOrigin: frameId === 0 ? "" : (counts.find((frame) => frame.frameId === frameId)?.origin ?? ""), page, fields, shown, ...signInOf(fields, shown),
    seen: fields.length === 0 ? {} : await page.readBack(fields.map((field) => field.id)), info: files.length === 0 ? {} : await page.fileInfo(files),
  };
}

/** The page says that the application was sent. */
export const isSent = ({ tab, shown }) => isSubmissionSignal({ url: tab.url, title: tab.title, text: shown.visible }) !== null;

/**
 * The scanned page as the manager takes it: { body: { fields, slots }, plannable, tooMany, note }. Each dropdown is opened once per run to read its
 * options (`known` keeps them by question), because a second opening could disturb Claude. `note` says when a list changed something.
 */
export async function inventoryOf({ page, fields, info }, known, now) {
  const { body, planned, plannable, tooMany } = buildInventory(fields, info);
  if (tooMany || !plannable) return { body, plannable, tooMany, changed: [], submitStopped: false };
  const cut = new Set(fields.filter((field) => field.cut === true).map((field) => field.id));
  const names = fieldKeys([], body.fields); // a second dropdown with the same label is another one
  const unread = body.fields.filter((field) => DROPDOWNS.has(field.widget) && !known.has(names.get(field.id)));
  const read = await withDropdownOptions(page, unread, planned, async () => undefined, now);
  for (const field of read.fields) known.set(names.get(field.id), { ...(field.options ? { options: field.options } : {}), ...(field.context ? { context: field.context } : {}) });
  const sent = body.fields.map((field) => ({ ...field, ...(DROPDOWNS.has(field.widget) ? known.get(names.get(field.id)) : {}), ...(cut.has(field.id) ? { cut: true } : {}) }));
  return { body: { ...body, fields: sent }, plannable, tooMany, changed: read.changed, submitStopped: read.submitStopped };
}
