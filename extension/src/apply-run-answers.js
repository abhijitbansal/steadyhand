// apply-run-answers.js: the applicant's answers in an Apply run: to the questions Claude asks, and to the four saved legal ones.
//
// A question file is answered whole: each question's Use this keeps its answer here, and the last one sends them all. A draft (answer-actions.js) is
// only a text in the panel until Use this draft. A legal answer is selected by the extension, never by Claude, for exactly the wording the applicant
// saw when they pressed Confirm (press.js pressConfirmed).

import { canSaveToBank, isTheirsByName } from "./bank-save-actions.js";
import { answerMark, draftKey, isAnswered, refusalText } from "./apply-run-flow.js";
import { usable } from "./answer-actions.js";
import { planOptions } from "./form-plan-flow.js";
import { fieldKeys } from "./record-flow.js";
import { textDigest } from "./record.js";

/** A name for each legal question that survives a new scan; two with the same words ("I agree") are two questions. */
export const legalRows = (form) => {
  const names = fieldKeys([], form?.rows ?? []);
  return (form?.rows ?? []).filter((row) => row.kind === "confirm").map((row) => ({ row, name: names.get(row.id) }));
};
/** A ticked box is the saved answer unless that one is a no. */
const UNTICKED = new Set(["no", "false"].map(answerMark));
const TOO_LONG = "This question is too long to show here. Read it on the page and answer it there.";

export function createApplyAnswers(app, { press, take, aside, stopRun, draw, fieldOf, nameOf, listOf }) {
  const { state } = app;
  const questions = () => state.applyRun.form?.pending?.questions ?? [];

  /** The question and its scanned field as Draft answer needs them, or null when the page no longer has it. */
  function applyQuestion(key) {
    const question = questions().find((one) => draftKey(one) === key && one.kind === "text");
    const field = question ? fieldOf(question.id) : null;
    return field ? { item: { id: field.id, label: field.label, widget: field.widget, action: "manual" }, field, job: state.applyRun.job } : null;
  }

  const canRemember = (question) => {
    const field = fieldOf(question.id);
    return field !== null && canSaveToBank({ action: "manual", widget: field.widget, label: field.label }) && !isTheirsByName(field);
  };

  /** Keeps one answer; sends them all once every question of the file has one. */
  async function give(question, answer) {
    const { answers, form, job, n } = state.applyRun;
    const k = form?.pending?.k;
    if (!questions().some((one) => one.id === question.id)) return;
    answers.set(question.id, answer);
    if (!questions().every((one) => answers.has(one.id))) return;
    try {
      const { run } = await app.client.applyRunAnswer(job.id, n, k, questions().map((one) => ({ id: one.id, ...answers.get(one.id) })));
      take(run);
    } catch (error) {
      answers.delete(question.id); // so that it can be given again
      throw error;
    }
  }

  /** The page's own options: the manager masks the amounts in them, and takes the page's words. Masked ones only when the page's are not known. */
  function optionsOf(question) {
    const live = planOptions(fieldOf(question.id)?.options ?? listOf(question.id));
    return live !== null && live.length === question.options?.length ? live : question.options;
  }

  const typedFor = (question) => String(state.applyRun.typed.get(question.id) ?? "");
  const asAnswer = (question) => (question.kind === "choice" ? { option: typedFor(question) } : { text: typedFor(question) });

  function typeAnswer(id, text) {
    state.applyRun.typed.set(id, String(text));
  }

  function useAnswer(question, remember = false) {
    if (typedFor(question).trim() === "") return undefined;
    return press(`answer:${question.id}`, "The answer was not passed on", async () => {
      let note = "";
      if (remember) {
        try {
          await app.actions.saveAnswerToBank({ action: "manual", widget: fieldOf(question.id)?.widget, label: fieldOf(question.id)?.label }, typedFor(question));
          note = "Saved for next time.";
        } catch (error) {
          note = `${refusalText(error, "Not saved for next time")} The answer is used for this form.`;
        }
      }
      await give(question, asAnswer(question));
      Object.assign(state.applyRun, { note });
    });
  }

  const skipQuestion = (question) => press(`answer:${question.id}`, "The answer was not passed on", () => give(question, { skip: true }));

  function changeAnswer(question) {
    state.applyRun.answers.delete(question.id);
    draw();
  }

  function useRunDraft(question) {
    const entry = state.applyRun.drafts.get(draftKey(question));
    if (!usable(entry)) return undefined;
    // Claude's own text, judged by every rule, is recorded as drafted while the page holds exactly it; a text the applicant changed is theirs.
    if (entry.status?.own === false && entry.text === entry.status.text) state.applyRun.drafted.set(nameOf(question.id), textDigest(entry.text));
    return press(`answer:${question.id}`, "The answer was not passed on", () => give(question, { text: entry.text }));
  }

  function dropRunDraft(question) {
    state.applyRun.drafts.delete(draftKey(question));
    draw();
  }

  /** Go on or Stop under a note. Stop ends the run itself: nothing is left for Claude to read. */
  const answerNote = (question, option) => (option === "Stop" ? stopRun() : press(`answer:${question.id}`, "The answer was not passed on", () => give(question, { option })));

  /** For each saved answer the page shows: whether it is that answer, by the marks `jf` sends with the question. */
  function checkSaved(seen) {
    const rows = (state.applyRun.form?.rows ?? []).filter((row) => row.kind === "fill" && isAnswered(seen[row.id]));
    const isSaved = ({ id, widget, marks = [] }) => (widget === "checkbox" ? marks.length > 0 && !marks.some((mark) => UNTICKED.has(mark)) : [seen[id]].flat().every((text) => marks.includes(answerMark(text))));
    state.applyRun.isSaved = new Map(rows.map((row) => [row.id, isSaved(row)]));
  }

  /** The applicant had the page and Claude may go on with it: that answers what it asked about a sign-in, also beside other questions. */
  async function signedIn() {
    for (const question of questions().filter((one) => one.kind === "sign-in")) await give(question, { option: "Go on" });
  }

  // ---- the four saved legal answers ---------------------------------------------------------------------------------

  /** The wording of each legal question as the page has it, and the saved answer: one key at a time, as Copy asks for it. */
  async function loadLegal(page) {
    for (const { row, name } of legalRows(state.applyRun.form)) {
      if (state.applyRun.legal.has(name)) continue;
      const question = await page.fullQuestion(row.id);
      const entry = { question, saved: "", state: question === "" ? "self" : "open", error: question === "" ? TOO_LONG : "" };
      try {
        if (question !== "") entry.saved = [(await app.client.value(row.key)).value ?? ""].flat().join(", ");
      } catch (error) {
        Object.assign(entry, { state: "self", error: refusalText(error, "Your saved answer could not be read") });
      }
      if (isAnswered((await page.readBack([row.id]))[row.id])) Object.assign(entry, { state: "there", error: "" });
      state.applyRun.legal.set(name, entry);
    }
  }

  function confirmLegal(name) {
    const row = legalRows(state.applyRun.form).find((one) => one.name === name)?.row;
    const entry = state.applyRun.legal.get(name);
    if (!row || entry?.state !== "open") return undefined;
    return press(`legal:${row.id}`, "The answer was not selected", () => aside(async (page, fields) => {
      const field = fields.find((one) => one.id === row.id);
      const reason = field ? await page.pressConfirmed({ id: row.id, label: field.label, widget: field.widget, action: "confirm", confirmed: true, question: entry.question }, entry.saved) : "the page changed";
      Object.assign(entry, reason === "" ? { state: "done", error: "" } : { state: "self", error: `Not selected: ${reason}. Answer it on the page yourself.` });
    }));
  }

  function keepLegal(name) {
    const entry = state.applyRun.legal.get(name);
    if (entry) Object.assign(entry, { state: "self", error: "" });
    draw();
  }

  return { loadLegal, checkSaved, signedIn, actions: { applyQuestion, optionsOf, canRemember, typeAnswer, useAnswer, skipQuestion, changeAnswer, useRunDraft, dropRunDraft, answerNote, confirmLegal, keepLegal } };
}
