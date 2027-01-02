// answer-flow.js: the pure part of "Draft answer": which fields may be drafted, how long the draft may be, and the words for each state and
// each rule the manager's check can report. The lists mirror the manager (local/lib/answers.ts); safety.test.js / answer-flow.test.js fail
// when they drift once that file exists. Nothing here touches the page or the network.

import { isPayLabel, isSensitive } from "./record.js";

/** The states of an answer run, in the order the manager lists them (I-6). */
export const ANSWER_STATES = ["queued", "running", "ready", "needs-edits", "held", "failed", "cancelled"];
/** The job statuses that may start a draft (I-7). A draft needs the posting text a pursued job has. */
export const ANSWER_JOB_STATUSES = ["pursue", "tailored", "applied", "screen", "interview"];
/** The rule names the manager's check reports (I-6). None names the comp scan: a comp hit is the held state. */
export const ANSWER_RULES = [
  "claims-missing", "claims-invalid", "source-not-verbatim", "source-too-short", "number-not-in-source", "too-long", "empty", "money", "comp-term", "grievance-term", "confidential-term", "pronoun",
];

export const DEFAULT_ANSWER_CHARS = 600;
const MIN_ANSWER_CHARS = 100;
const MAX_ANSWER_CHARS = 2000;
export const MAX_QUESTION_CHARS = 1000;
export const ANSWER_POLL_MS = 3000;
/** Consecutive failed polls after which the panel stops asking and says so (a revoked token, a stopped manager). */
export const ANSWER_POLL_FAILURES = 3;
const LONG_LABEL_CHARS = 40;

export const canDraft = (job) => ANSWER_JOB_STATUSES.includes(job?.status);

/** The field's own maxlength, when it has one. */
const ownLimit = (field) => (Number.isInteger(field?.maxLength) && field.maxLength > 0 ? field.maxLength : null);

/**
 * A free-text question the bank cannot answer: the plan left it for the applicant (`manual`) and it is a textarea, or a text input whose
 * label is long enough to be a question rather than a name. A field the plan fills, copies or suggests is never offered. Neither is a
 * pay question or a sensitive one (the answer stays the applicant's own), nor a field whose own maxlength is under the shortest draft the
 * manager makes (100 characters), nor any field on a LinkedIn page (`onLinkedIn`: nothing is put in a field there).
 */
export function isFreeText(item, field, { onLinkedIn = false } = {}) {
  if (!item || !field || item.action !== "manual" || onLinkedIn) return false;
  const label = String(item.label || field.label || "");
  if (isPayLabel(label.toLowerCase()) || isSensitive(label) || isSensitive(String(field.label ?? ""))) return false;
  if ([field.names, field.context].some((text) => isPayLabel(String(text ?? "").toLowerCase())) || isSensitive(String(field.names ?? ""))) return false; // "Amount" under "Expected salary"
  if (answerChars(field) === null) return false;
  if (field.widget === "textarea") return true;
  return field.widget === "text" && typeof field.label === "string" && field.label.length >= LONG_LABEL_CHARS;
}

/** How long the draft may be: the field's own maxlength, up to 2000, else 600; null when the field holds fewer than the 100 the manager accepts. */
export function answerChars(field) {
  const limit = ownLimit(field);
  if (limit === null) return DEFAULT_ANSWER_CHARS;
  return limit < MIN_ANSWER_CHARS ? null : Math.min(MAX_ANSWER_CHARS, limit);
}

/** One sentence per rule. They name the rule only: never the matched text, never a figure. */
export const RULE_TEXT = {
  "claims-missing": "The draft has no list of claims behind it.",
  "claims-invalid": "The list of claims behind the draft is not in the expected form.",
  "source-not-verbatim": "A claim cites a line that is not in your fact sheet word for word.",
  "source-too-short": "A claim cites too little of your fact sheet to count as a source.",
  "number-not-in-source": "The draft has a number that none of its sources hold.",
  "too-long": "The draft is longer than the field allows.",
  empty: "The draft is empty.",
  money: "The draft names an amount of money.",
  "comp-term": "The draft uses a word about pay that application text must not use.",
  "grievance-term": "The draft uses a word that must not appear in application text.",
  "confidential-term": "The draft uses a term on the confidential list.",
  pronoun: "The draft uses a gendered pronoun for you. Write your name or rephrase.",
};

/** The sentence for a rule; a rule this panel does not know shows its own name. */
export const ruleText = (rule) => (Object.hasOwn(RULE_TEXT, rule) ? RULE_TEXT[rule] : String(rule));

export const HELD_TEXT = "The draft was held because it touched a withheld value.";
export const FAILED_TEXT = {
  timeout: "took too long",
  budget: "used up its budget",
  "claude-error": "hit an error in Claude",
  "reported-failure": "could not be written",
  "no-result": "ended with no draft",
  "could-not-start": "could not start",
};
