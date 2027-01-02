// bank-save-actions.js: Save to bank (owner request 2026-11-28). A form question no bank entry matches ("Fill yourself") gets an
// answer box in Review; the click sends that one answer to the manager as a new bank entry (POST /api/ext/bank-add), then plans the
// page again so the field can be filled. The typed answer is the applicant's own: it is kept in the panel only until it is saved or
// the page changes, and the manager's answer never carries it back.

import { describeFailure } from "./fill-actions.js";
import { EXTRA_PAY, isPayLabel, isSensitive } from "./record.js";

export { EXTRA_PAY };

/** Widgets whose answer is one line or paragraph of text the bank can hold and a later Fill can type or pick. */
const SAVABLE_WIDGETS = new Set(["text", "textarea", "select", "radio", "react-select", "typeahead"]);
const MAX_LABEL = 200;
const MAX_VALUE = 2000;

/**
 * Answers AGENTS.md keeps with the applicant (consents, attestations, terms, legal agreements, criminal history and background checks,
 * SMS opt-ins, signatures) and self-identification, which the bank's own eeo entries answer. The manager refuses the same words
 * (local/lib/bank-add-labels.ts APPLICANT_ONLY): keep the two in step.
 */
export const APPLICANT_ONLY = /\b(?:shar(?:e|ing) (?:my|your)\b[^?.]{0,60}\b(?:information|info|data|details|resume|cv|profile)\b[^?.]{0,40}\bwith|consent\w*|agree\w*|acknowledg\w*|certif(?:y|ies|ied|ication)|attest\w*|declar\w*|i confirm|confirm (?:that|the above)|(?:may|can|could) we (?:share|keep|retain|store|process|use)|process(?:ing)? (?:of )?(?:my|your) (?:personal )?(?:data|information)|(?:resume|cv|application|details|data|profile|information) on file|(?:candidate|applicant|recruitment|data protection) notice|accept\w*|authori[sz]e|terms|privacy (?:notice|policy|statement)|criminal|crimes?|convict\w*|charged|charges|indict\w*|offen[cs]es?|felon\w*|misdemeanou?r\w*|arrest\w*|guilty|no contest|nolo|plead\w*|sued|lawsuits?|litigation|legal proceedings?|bankrupt\w*|credit (?:check|history|report)|background (?:check|screen)\w*|drug (?:test|screen)\w*|non-?compete|non-?solicit\w*|restrictive covenant|post-?employment|arbitrat\w*|conflicts? of interest|relatives?|family members?|related to (?:anyone|someone|any(?: of)? (?:our )?employees?|an? (?:current )?employee)|terminat\w*|fired|dismiss\w*|resign\w*|signature|signed|to sign|password|disab\w*|accommodat\w*|veterans?|military|gender|sex|sexual|orientation|transgender|lgbt\w*|race|racial|ethnic\w*|national origin|identify as|hispanic|latin[oax]|pronouns?|religio\w*|pregnan\w*|marital|married|age(?![-\w])|how old|sms|whatsapp|opt[- ]?in|text (?:me|messages?|updates))\b/i;

/**
 * A plan row the applicant may answer into the bank: no entry matched (an ambiguous match is left alone: a new entry would only add to
 * it), a savable widget, and never a pay, sensitive or applicant-only question.
 */
/** AI use in this application stays the applicant's answer; asking which AI tools someone uses at work does not. */
export const AI_USE = /\b(?:ai|artificial intelligence|generative|chatgpt|gpt|llms?|copilot)\b(?=.*\b(?:application|cover letter|resume|cv|this form|answers?|responses?)\b)|\b(?:application|cover letter|resume|cv|answers?|responses?)\b(?=.*\b(?:ai|artificial intelligence|generative|chatgpt|gpt|llms?)\b)/i;

/** What the manager and jf match: compatibility forms folded, dotless and dotted i read as i, whitespace collapsed. */
const normaliseLabel = (text) => String(text).normalize("NFKC").replace(/ı/g, "i").replace(/İ/g, "I").replace(/̇/g, "").replace(/\s+/g, " ").trim();

export function canSaveToBank(item) {
  if (!item || item.action !== "manual" || !SAVABLE_WIDGETS.has(item.widget) || typeof item.label !== "string") return false;
  if (/^ambiguous\b/i.test(String(item.reason ?? ""))) return false;
  const label = normaliseLabel(item.label);
  if (label === "" || label.length > MAX_LABEL) return false;
  return !isApplicantsOwn(label);
}

/** The page calls the scanned field a question that is the applicant's, under another name than its label ("Amount" under "Expected salary"). */
export const isTheirsByName = (field) => isApplicantsOwn(field?.names) || isPayLabel(String(field?.context ?? "").toLowerCase()) || EXTRA_PAY.test(String(field?.context ?? ""));

/** A question only the applicant answers: pay, a sensitive identifier, a consent or attestation, self-identification, AI use (the manager's isProtectedLabel, jf's is_withheld_label). */
export function isApplicantsOwn(text) {
  const label = normaliseLabel(text ?? "");
  return isPayLabel(label.toLowerCase()) || EXTRA_PAY.test(label) || isSensitive(label) || APPLICANT_ONLY.test(label) || AI_USE.test(label);
}

export const emptyBankSave = () => ({ drafts: new Map(), busy: "", error: new Map(), saved: new Map() });

export function createBankSaveActions(app) {
  const { state } = app;
  const save = () => state.fill.bankSave ?? (state.fill.bankSave = emptyBankSave());

  function bankDraft(id, value) {
    save().drafts.set(id, String(value ?? "").slice(0, MAX_VALUE));
  }

  async function saveToBank(id) {
    const bank = save();
    const item = state.fill.plan.find((entry) => entry.id === id);
    const value = (bank.drafts.get(id) ?? "").trim();
    if (!canSaveToBank(item) || isTheirsByName(state.fill.fields.find((field) => field.id === id)) || value === "" || bank.busy || !app.client) return;
    bank.busy = id;
    bank.error.delete(id);
    app.rerender("review");
    try {
      const answer = await app.client.bankAdd(item.label, value);
      bank.saved.set(item.label, typeof answer?.key === "string" ? answer.key : "");
      bank.drafts.delete(id);
      await app.actions.scan(); // the new entry is in the next plan: the field turns into "Will fill"
    } catch (error) {
      bank.error.set(id, describeFailure(error, "Not saved"));
    } finally {
      const after = save(); // a rescan keeps the same state object; a page change starts a fresh one
      after.busy = "";
      app.rerender("review");
    }
  }

  /**
   * Save to bank for a question of a Claude plan (form-plan-actions.js): the same refusals (canSaveToBank on `item`, a plan-style
   * { action: "manual", widget, label } of the field) and the same route, but it keeps no state of the Fill step and plans nothing again: the
   * answer is already the plan row's own. Resolves with the new entry's key; rejects with the route's failure, or a TypeError when the question
   * or the answer may not be saved.
   */
  async function saveAnswerToBank(item, value) {
    const answer = String(value ?? "").trim().slice(0, MAX_VALUE);
    if (!canSaveToBank(item) || answer === "" || !app.client) throw new TypeError("not saveable");
    const result = await app.client.bankAdd(item.label, answer);
    return typeof result?.key === "string" ? result.key : "";
  }

  return { bankDraft, saveToBank, saveAnswerToBank };
}
