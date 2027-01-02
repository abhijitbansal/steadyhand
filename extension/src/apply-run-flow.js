// apply-run-flow.js: the pure part of an Apply run in the panel: its words, which questions are held and when a page was turned. Nothing here touches the
// page, the network or the panel's state. Pay has its own file, apply-run-pay.js.

import { ApiError } from "./api.js";
import { isRecorded } from "./record-flow.js";

export const BEAT_MS = 3000;
/** A browser call Claude had already begun is over by then: the wait between a pause (or the end) and opening the page. */
export const SETTLE_MS = 5000;
/** How long the manager lets Claude act on the last report (HOLD_SECONDS in scripts/hooks/runner_apply_guard.py). */
export const REPORT_MS = 7000;
/** A page with nothing to fill is believed after this many looks in a row (the next step of a form may still be loading). */
export const EMPTY_LOOKS = 4;
export const MAX_RUN_PAGES = 10;

export const HELD_TEXT = "Claude is filling this page. Use the Steadyhand panel to take over.";
export const PERSON_TEXT = "Your turn. Press I'm done in the Steadyhand panel when Claude may go on.";

/** Why Claude cannot go on, and what to do about it. */
export const BLOCK_TEXT = {
  "no-tab": "Claude is opening the form.",
  "no-form": "There is no form on this page yet. If it shows a sign-in, a cookie banner or an Apply button, that step is yours: press I need the page, do it, then press I'm done.",
  empty: "This page asks nothing. If the form goes on, open the next page, and Claude goes on there by itself. If you sent the application, press I'm done.",
  "sign-in": "This page wants you to sign in, and it is unlocked for you. Sign in on the page. Claude goes on by itself when the form is there.",
  pay: "Your pay is filled in, so this page is yours from here: Claude never sees pay. Finish it and open the next page, and Claude goes on there by itself. To let Claude back on this page, clear the pay field and press I'm done.",
  "pay-shown": "This page shows your pay, so Claude leaves it to you. Open the next page, and Claude goes on there by itself.",
  frame: "The form on this page comes from another site. Claude can fill it only after you allow that site.",
  "left-site": "The tab shows another site, so Claude waits. If it is a sign-in, do it. Claude goes on by itself when the form is back.",
  "not-held": "The page cannot be held, so Claude cannot act. Reload the form's tab.",
  "hold-gone": "The page is not held any more, so Claude cannot act. Press Stop, then Apply again.",
  loading: "The page is still loading. Press I'm done again when it is there.",
};

/** What makes a page the applicant's until the next one: the panel says so on one card and watches for the turn. */
export const THEIR_PAGE = new Set(["sign-in", "left-site", "pay", "pay-shown", "empty"]);
/** The steps before a form, or in the middle of one: any form that shows up after them is the one Claude waits for, the page before it included. */
export const ON_THE_WAY = new Set(["sign-in", "left-site"]);

/** What a run that ended says. `site` is the form's host. */
const END_TEXT = {
  finished: "Claude is done. Check every answer, fill what is yours, and submit it yourself.",
  stopped: "You stopped Claude. What it filled is still on the page.",
  applicant: "You stopped Claude. What it filled is still on the page.",
  "stopped-waiting": "Claude stopped after waiting an hour for an answer. What it filled is still on the page.",
  "hold-lost": "Claude was stopped because the page could not be held for two minutes. Keep this panel open while it works.",
  "tab-closed": "The form's tab was closed, so Claude stopped.",
  "pay-shown": "This page shows your pay, which Claude never sees, so it stopped here. What it filled is still on the page. Finish this form yourself.",
  "pay-asked": "Claude was stopped because a question it wrote held your pay figure, which it is never given. What it filled is still on the page.",
  "page-changes": "The page kept changing its questions or held too many numbers, so Claude was stopped. What it filled is still on the page.",
  "job-moved": "The job's status changed, so Claude stopped.",
  timeout: "Claude reached its time limit. What it filled is still on the page.",
  limit: "Claude reached its limit for one form. What it filled is still on the page.",
  "claude-error": "Claude stopped with an error. What it filled is still on the page.",
  closed: "The page says this posting is closed.",
  "other-job": "The page is for another job than this one.",
  browser: "Claude could not use the browser. Check that Chrome is open and the Claude extension is signed in, then press Apply again.",
  "not-ready": "Claude could not start on this form. What it filled is still on the page.",
  lost: "The run was lost. The manager was restarted, so Claude is not working any more. What it filled is still on the page.",
  released: "You released the page while the manager did not answer. Claude may still be working in that tab: watch it, or close the tab.",
  "too-long": "This form is longer than Claude can take. Finish it yourself.",
};
export const endText = (reason, site) => (reason === "no-permission" ? `Allow ${site} in the Claude extension, then press Apply again.` : (END_TEXT[reason] ?? END_TEXT["claude-error"]));
/** A run needs approved documents and an application that was not sent yet. */
export const canStart = (job) => job?.status === "tailored" && !isRecorded(job);
/** The ends after which pressing Apply again is no help. */
export const isDone = (reason) => reason === "finished";

/** The manager's own sentence for a refusal, or a fixed one. */
export function refusalText(error, what) {
  if (error instanceof ApiError && error.kind === "http") return typeof error.body?.error === "string" && error.body.error !== "" ? error.body.error : `${what}: the manager answered ${error.status}.`;
  return error instanceof ApiError ? `${what}: the local manager did not answer.` : `${what}: the extension could not read this page.`;
}

/** What hold.js is told: every scanned question, held unless Claude may fill it or has asked about it. An upload is open only when this job has a file for it. */
export function holdList(fields, form) {
  const kinds = new Map(form.rows.map((row) => [row.id, row.kind]));
  const files = new Set(form.slots.filter((slot) => slot.file).map((slot) => slot.id));
  return fields.map(({ id, label, widget }) => ({ label, widget, held: !(files.has(id) || kinds.get(id) === "fill" || kinds.get(id) === "ask") }));
}

const nameOf = (field) => `${field.widget}|${field.label}`;

/** The scan still describes the page the manager sorted (a label with an amount in it is masked there). */
export const isSamePage = (fields, form) => {
  const scanned = new Map(fields.map((field) => [field.id, field]));
  return form.rows.every((row) => scanned.get(row.id)?.widget === row.widget && (scanned.get(row.id).label === row.label || row.label.includes("[amount]")));
};

/** Fewer than half of the earlier questions are left: the applicant turned the page. */
export function isTurned(before, now) {
  if (before.length === 0) return false;
  const names = new Set(now.map(nameOf));
  return before.filter((field) => names.has(nameOf(field))).length * 2 < before.length;
}
export const pageMark = (fields) => fields.map(nameOf).join("\n");

/** The page holds an answer there: a text, a choice, a ticked box. */
export const isAnswered = (raw) => (Array.isArray(raw) ? raw.length > 0 : raw === true || (typeof raw === "string" && raw !== "" && raw !== "false"));

/**
 * A number for an answer without what a page may do to it: spacing, case, a slash at the end, the country code and the punctuation of a phone number
 * (FNV-1a; the same as answer_mark in jobfinder/applyrun_ask.py, which sends the marks of the saved answers).
 */
export function answerMark(text) {
  const plain = String(text).normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase().replace(/\/$/, "");
  const digits = plain.replace(/\D/g, "");
  let mark = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(digits.length >= 10 && !/[a-z]/.test(plain) ? digits.slice(-10) : plain)) mark = Math.imul(mark ^ byte, 0x01000193) >>> 0;
  return mark;
}

// ---- what is left --------------------------------------------------------------------------------------------------------

/** The questions the applicant still has to see to, by label. `facts` says what the page shows as answered. */
export function leftOver(form, facts) {
  if (!form) return { yours: [], open: [] };
  const open = [...form.rows.filter((row) => (row.kind === "fill" || row.kind === "ask") && row.required && facts.get(row.id) !== true), ...form.slots.filter((slot) => slot.file && facts.get(slot.id) !== true)];
  const yours = form.rows.filter((row) => (row.kind === "yours" || row.kind === "confirm") && facts.get(row.id) !== true);
  return { yours: yours.map((row) => row.label), open: open.map((one) => one.label) };
}

/** The tab in front is the one Claude is filling: the panel's own Fill buttons, and every script they run, leave it alone. */
export const onRunTab = (state) => state.applyRun.stage === "live" && state.applyRun.tabId !== null && state.tab?.id === state.applyRun.tabId;

/** How a drafted answer for a question of the run is named among the panel's drafts (answer-actions.js). */
const RUN_KEY = "run:";
export const draftKey = (question) => `${RUN_KEY}${question.id}`;
export const isRunKey = (key) => typeof key === "string" && key.startsWith(RUN_KEY);
