// view-apply-run.js: an Apply run in the panel: the button that starts one, what Claude has done, the questions it asks, the saved legal answers the
// applicant confirms, and what is left at the end. It shows questions, states and the applicant's own typing, never what a field on the page holds.

import { BLOCK_TEXT, THEIR_PAGE, canStart, draftKey, endText, isDone, leftOver } from "./apply-run-flow.js";
import { legalRows } from "./apply-run-answers.js";
import { button, el, pill, textList } from "./ui.js";
import { renderAnswer } from "./view-answer.js";

const INTRO = "Claude opens the form in a new tab, attaches this job's resume and cover letter and fills your saved answers. It asks you the rest here. You submit it yourself.";
const TURN_TEXT = "Check this page, then press Save and Continue.";
const MAX_CHARS = "5000";

const jobName = (job) => `${job.company} · ${job.title}`;
const alertLine = (role, text) => (text ? el("p", { "data-role": role, class: "error", role: "alert" }, text) : null);
const plainLine = (role, text) => (text ? el("p", { "data-role": role, class: "meta", role: "status" }, text) : null);

// ---- before the start ------------------------------------------------------------------------------------------------

function askBlock(app, { job, contacts, again }) {
  const { actions, state } = app;
  const off = { disabled: state.applyRun.busy !== "" };
  return el("div", { "data-role": "apply-ask", class: "card", role: "group", "aria-label": "Before Claude starts" },
    job.id === state.match?.job.id ? null : el("p", { class: "lead" }, jobName(job)),
    contacts.length > 0 ? el("p", {}, `You know people at ${job.company}: ${contacts.join(", ")}. A referral before you apply can help.`) : null,
    again ? el("p", {}, "The form Claude worked on is still open. Starting again opens a new one, and what is filled there stays there.") : null,
    el("div", { class: "row" },
      button(again ? "Start again in a new tab" : contacts.length > 0 ? "Continue" : "Start", "apply-start", () => actions.startApply(job.id), off),
      again ? button("Finish by hand in the open tab", "apply-by-hand", () => actions.byHand(), off) : null,
      button(again || contacts.length === 0 ? "Cancel" : "Stop", "apply-cancel", () => actions.cancelApply(), { class: "quiet", ...off })));
}

function startBlock(app) {
  const { applyRun: run, match } = app.state;
  const job = run.ask?.job ?? match?.job; // a start asked for on the manager's job page has no form in front yet
  if (!canStart(job)) return null;
  return el("div", { "data-role": "apply-start-box" },
    run.stage === "over" ? null : el("p", { class: "meta" }, INTRO),
    run.ask ? askBlock(app, run.ask) : button(run.stage === "over" ? "Apply again with Claude" : "Apply with Claude", "apply-run", () => app.actions.askApply(job.id), { disabled: run.busy !== "" }));
}

// ---- the questions ---------------------------------------------------------------------------------------------------

function choices(app, question, typed, sync) {
  return el("div", { role: "radiogroup", "aria-label": question.text || question.label }, (app.actions.optionsOf(question) ?? []).map((option) => el("label", { class: "check" },
    el("input", { type: "radio", name: `apply-${question.id}`, value: option, checked: typed === option, on: { change: (event) => { app.actions.typeAnswer(question.id, event.target.value); sync(); } } }),
    option)));
}

const textBox = (app, question, typed, sync) => el("textarea", {
  name: `apply-${question.id}`, rows: "3", maxlength: MAX_CHARS, "aria-label": question.text || question.label, value: typed,
  on: { input: (event) => { app.actions.typeAnswer(question.id, event.target.value); sync(); } },
});

/** Draft answer under a long text question: the same box as in Review, with Use this in place of Put in field. */
function draftBox(app, question) {
  const hit = app.actions.applyQuestion(draftKey(question));
  if (!hit) return null;
  const entry = app.state.applyRun.drafts.get(draftKey(question)) ?? null;
  return renderAnswer(app, hit.item, hit.field, draftKey(question), {
    job: hit.job, entry, onLinkedIn: false, use: { label: "Use this", action: "apply-use-draft", press: () => app.actions.useRunDraft(question) },
    drop: () => app.actions.dropRunDraft(question),
  });
}

function questionButtons(app, question, busy) {
  const { actions, state } = app;
  const use = button("Use this", "apply-use", () => actions.useAnswer(question), { class: "primary" });
  const keep = actions.canRemember(question) ? button("Use and remember", "apply-remember", () => actions.useAnswer(question, true)) : null;
  const sync = () => {
    const empty = String(state.applyRun.typed.get(question.id) ?? "").trim() === "";
    for (const one of [use, keep]) if (one) one.disabled = busy || empty;
  };
  sync();
  return { sync, row: el("div", { class: "row" }, use, keep, button("Skip", "apply-skip", () => actions.skipQuestion(question), { class: "quiet", disabled: busy })) };
}

function questionCard(app, question) {
  const run = app.state.applyRun;
  const busy = run.busy !== "";
  const title = el("p", { class: "lead" }, question.text || question.label);
  const label = question.label && question.label !== question.text ? el("p", { class: "meta" }, question.label) : null;
  const card = (...rest) => el("div", { "data-role": "apply-question", class: "card" }, title, label, rest);
  const given = run.answers.get(question.id);
  if (given) return card(el("p", { class: "meta" }, given.skip ? "Skipped. It goes to Claude with the other answers." : "Answered. It goes to Claude with the other answers."), button("Change", "apply-change", () => app.actions.changeAnswer(question), { class: "quiet", disabled: busy }));
  if (question.kind === "sign-in") { // the page is locked: signing in starts with opening it, and I'm done is the answer
    return card(run.mode === "person" ? null : el("div", { class: "row" },
      button("Unlock the page so I can sign in", "apply-sign-in", () => app.actions.takePage(), { class: "primary", disabled: busy || run.tabId === null }),
      button("Stop", "apply-option", () => app.actions.answerNote(question, "Stop"), { disabled: busy })));
  }
  if (question.kind === "go-on") {
    return card(el("div", { class: "row" }, (question.options ?? ["Go on", "Stop"]).map((option) => button(option, "apply-option", () => app.actions.answerNote(question, option), { disabled: busy }))));
  }
  const { sync, row } = questionButtons(app, question, busy);
  const typed = String(run.typed.get(question.id) ?? "");
  if (question.kind === "choice") return card(choices(app, question, typed, sync), row);
  const drafted = ["ready", "needs-edits"].includes(run.drafts.get(draftKey(question))?.status?.state);
  return card(drafted ? null : [textBox(app, question, typed, sync), row], draftBox(app, question));
}

function questionsBlock(app) {
  const questions = app.state.applyRun.form?.pending?.questions ?? [];
  if (questions.length === 0) return null;
  return el("div", { "data-role": "apply-questions" }, el("h3", {}, questions.length === 1 ? "1 question for you" : `${questions.length} questions for you`), questions.map((question) => questionCard(app, question)));
}

// ---- legal answers, the page, trouble --------------------------------------------------------------------------------

const LEGAL_STATE = { done: "Selected on the page, as you confirmed.", there: "The page already shows an answer here. Check it before you submit." };

function legalCard(app, name, entry) {
  const busy = app.state.applyRun.busy !== "";
  return el("div", { "data-role": "apply-legal", class: "card" },
    el("p", { class: "question-text" }, entry.question),
    el("p", {}, `Your saved answer: ${entry.saved}`),
    entry.state === "open"
      ? el("div", { class: "row" },
        button("Confirm for this form", "apply-confirm", () => app.actions.confirmLegal(name), { disabled: busy }),
        button("I'll do it myself", "apply-legal-self", () => app.actions.keepLegal(name), { class: "quiet", disabled: busy }))
      : el("p", { class: "meta", role: "status" }, LEGAL_STATE[entry.state]));
}

function legalBlock(app) {
  const { legal, form } = app.state.applyRun;
  const entries = legalRows(form).map(({ row, name }) => ({ row, name, entry: legal.get(name) })).filter(({ entry }) => entry);
  const shown = entries.filter(({ entry }) => entry.state !== "self");
  const failed = entries.filter(({ entry }) => entry.state === "self" && entry.error);
  if (shown.length + failed.length === 0) return null;
  return el("div", {},
    shown.length > 0 ? el("h3", {}, "Read and confirm") : null,
    shown.map(({ name, entry }) => legalCard(app, name, entry)),
    failed.map(({ row, entry }) => alertLine("apply-legal-error", `${row.label}: ${entry.error}`)));
}

function pageBlock(app) {
  const run = app.state.applyRun;
  const { actions } = app;
  const off = { disabled: run.busy !== "" };
  const turning = run.turning || run.form?.pending?.kind === "page";
  if (run.mode === "person" && THEIR_PAGE.has(run.block?.kind)) {
    return el("div", { "data-role": "apply-page-box", class: "card" },
      el("p", { role: "status" }, BLOCK_TEXT[run.block.kind]),
      el("div", { class: "row" }, button("Show the page", "apply-show", () => actions.showPage(), { class: "primary", ...off }), button("I'm done", "apply-done", () => actions.donePage(), off)));
  }
  if (run.mode === "person") {
    return el("div", { "data-role": "apply-page-box", class: "card" },
      el("p", {}, run.block?.kind === "frame" ? "Claude goes on by itself once that site is allowed." : turning ? `${TURN_TEXT} Claude goes on when the next page is open.` : "The page is yours. Claude waits."),
      button("I'm done", "apply-done", () => actions.donePage(), { class: "primary", ...off }));
  }
  return el("div", { "data-role": "apply-page-box", class: turning ? "card" : "" },
    turning ? el("p", {}, `${TURN_TEXT} The page is held until you press I need the page.`) : null,
    button("I need the page", "apply-page", () => actions.takePage(), { class: turning ? "primary" : undefined, disabled: run.busy !== "" || run.tabId === null }));
}

function troubleBlock(app) {
  const run = app.state.applyRun;
  const off = { disabled: run.busy !== "" };
  if (run.gone) {
    return el("div", { "data-role": "apply-gone", class: "card" },
      el("p", { class: "error", role: "alert" }, "The local manager does not answer. Claude may still be working, so the page stays held."),
      button("Release the page", "apply-release", () => app.actions.releasePage(), off));
  }
  if (run.block === null || THEIR_PAGE.has(run.block.kind)) return null; // pageBlock shows that one
  const { kind, host, text } = run.block;
  return el("div", { "data-role": "apply-block" },
    el("p", { class: kind === "no-tab" ? "meta" : "error", role: "status" }, text ?? BLOCK_TEXT[kind]),
    kind === "frame" ? button(`Allow ${host}`, "apply-allow", () => app.actions.allowSite(), { class: "primary", ...off }) : null);
}

// ---- the log and the end ---------------------------------------------------------------------------------------------

const logLine = (text, source, attrs = {}) => el("li", { class: "done", ...attrs }, el("span", { class: "mark", "aria-hidden": "true" }, "✓"), el("span", { class: "label" }, text), source ? el("span", { class: "meta" }, source) : null);
const SOURCE = { fill: "saved answer", ask: "your answer", confirm: "you confirmed it", yours: "on the page" };

const sourceText = (run, row) => (row.kind === "fill" && run.isSaved.get(row.id) === false ? "not your saved answer: check it" : SOURCE[row.kind]);

function logBlock(run) {
  const { form, facts } = run;
  if (run.n === 0) return null;
  const rows = [...(form?.rows ?? []).map((row) => ({ ...row, source: sourceText(run, row) })), ...(form?.slots ?? []).map((slot) => ({ ...slot, source: slot.file ?? "on the page" }))];
  const filled = rows.filter((row) => facts.get(row.id) === true);
  return el("ul", { "data-role": "apply-log", class: "run-log" },
    logLine("Resume, cover letter and link checked"),
    form?.page > 0 ? logLine(`${form.page === 1 ? "Opened the form" : `Page ${form.page}`}: ${form.rows.length} ${form.rows.length === 1 ? "question" : "questions"}`) : null,
    filled.map((row) => logLine(row.label, row.source, { "data-role": "apply-row", "data-done": "true" })));
}

/** What stays with the applicant. A legal answer still waiting for Confirm has its own card while the run is going. */
function leftBlock(run) {
  const { yours, open } = leftOver(run.form, run.facts);
  const waiting = run.end ? [] : legalRows(run.form).filter(({ name }) => run.legal.get(name)?.state === "open").map(({ row }) => row.label);
  const own = yours.filter((label) => !waiting.includes(label));
  return el("div", { "data-role": run.end ? "apply-left" : "apply-later" },
    own.length > 0 ? [el("h3", {}, "Yours to answer"), textList("apply-yours", own)] : null,
    run.end && open.length > 0 ? [el("h3", {}, "Still empty"), textList("apply-open", open)] : null,
    el("p", { class: "meta" }, "You review and submit."));
}

const STATE_PILL = { starting: ["Starting", "neutral"], working: ["Working", "ok"], waiting: ["Needs you", "warn"], paused: ["Your turn", "warn"] };

function runPill(run) {
  if (run.end) return pill(isDone(run.end.reason) ? "Done" : "Stopped", isDone(run.end.reason) ? "ok" : "warn");
  if (run.status?.reason) return pill("Stopping");
  return pill(...(STATE_PILL[run.status?.state] ?? STATE_PILL.starting));
}

function liveBlock(app) {
  const run = app.state.applyRun;
  const ending = run.end !== null || Boolean(run.status?.reason);
  const changed = [...run.changed];
  return [
    changed.length > 0 ? alertLine("apply-changed", `Changed while Claude had the page: ${changed.join(", ")}. Check ${changed.length === 1 ? "it" : "them"} before you submit.`) : null,
    run.end ? el("p", { "data-role": "apply-end", class: isDone(run.end.reason) ? "notice" : "error", role: "status" }, endText(run.end.reason, run.host)) : null,
    !run.end && run.tabId === null && !run.block && !run.gone ? el("p", { class: "meta", role: "status" }, BLOCK_TEXT["no-tab"]) : null,
    ending ? null : [troubleBlock(app), run.gone ? null : [questionsBlock(app), pageBlock(app), legalBlock(app)]],
    logBlock(run),
    run.form?.page > 0 || run.end ? leftBlock(run) : null,
  ];
}

/** Shown for a live run whatever tab is in front; after it, on its tab or its job. */
export function renderApplyRun(app) {
  const { applyRun: run, match, tab } = app.state;
  const live = run.stage === "live";
  const shown = live || (run.stage === "over" && (tab?.id === run.tabId || match?.job.id === run.job.id));
  const start = live ? null : startBlock(app);
  if (!shown && !start && !(run.error && !match)) return null;
  return el("section", { "data-role": "apply-run", class: "apply-run", "aria-label": "Apply with Claude" },
    shown ? el("div", { class: "run-head" }, el("h2", {}, jobName(run.job)), runPill(run), live && !run.end ? button("Stop", "apply-stop", () => app.actions.stopRun(), { disabled: run.busy === "stop" || Boolean(run.status?.reason) }) : null) : el("h2", {}, "Apply with Claude"),
    alertLine("apply-error", run.error),
    plainLine("apply-note", run.note),
    shown ? liveBlock(app) : null,
    start);
}
