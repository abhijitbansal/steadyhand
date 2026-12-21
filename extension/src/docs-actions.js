// docs-actions.js: the panel's side of the Documents step (owner override 2026-10-25).
//
//   askGenerate / askApprove   a click only ASKS: the panel shows the exact confirmation text. Nothing is sent.
//   generateDocs / approveDocs the second click. Sends `confirm: true` to /api/ext/run or /api/ext/approve. Only these two
//                              functions call those routes, and only while the matching confirmation (set by the ask above, used
//                              up by this click) is showing. view-docs.js calls them from the two confirm buttons and nowhere else.
//   cancelRunDocs              stops the run of this job (/api/ext/run-cancel), whoever started it.
//   poll                       every RUN_POLL_MS while a tailor run is going, and only then: reads /api/ext/run-status; when it
//                              ends, says how and reads the job list again so the files and their Open buttons appear.
//   docsStop                   ends that timer (the panel calls it when it is torn down).
//   checkDocsLink              "Check again" for the case-study link (the same route as the Fill and attach refusal).
//
// The server decides everything that matters (which statuses may start documents: pursue, or scored and moved first; one run at a time, the daily cap, the budget): this file
// only shows what it says, in plain words. Nothing here touches a page, clicks, types or submits.

import { ApiError } from "./api.js";
import { APPROVED_NOTICE, APPROVED_NOTICE_SITE_OFF, ERROR_TEXT, LINK_LIVE_LATER, RUN_ENDED } from "./docs-copy.js";

export const RUN_POLL_MS = 3000;
const MAX_MESSAGE = 400;

export const emptyDocsState = () => ({ jobId: null, confirm: null, busy: false, working: null, error: "", notice: "", linkCheck: null });

/** A refusal in plain words: the server's own text when it sent one (fixed sentences, never run output), else a fixed line. */
export function refusalText(error) {
  if (error instanceof ApiError) {
    if (error.kind !== "http") return "The manager did not answer. Check that it is running, then try again.";
    if (typeof error.body?.error === "string" && error.body.error !== "") return error.body.error.slice(0, MAX_MESSAGE);
    if (error.status === 403) return "The manager did not accept this panel's pairing. Pair again under More.";
    return `The manager refused that (status ${error.status}).`;
  }
  return "That did not go through.";
}

export function createDocsActions(app) {
  const { state, deps } = app;
  let stopPoll = null;
  let polledJob = null; // the job whose tailor run the timer was started for

  const current = () => state.match?.job ?? null;
  /** The step's state for a job; replaced by a fresh one when the panel has moved to another job. */
  const docsFor = (jobId) => {
    if (state.docs.jobId !== jobId) state.docs = { ...emptyDocsState(), jobId };
    return state.docs;
  };
  /** Where to write something that arrives after an await: the step's state if the panel is still on that job, else nowhere. */
  const stillHere = (jobId) => (state.docs.jobId === jobId ? state.docs : {});
  const redraw = () => app.rerender("docs");
  /** The run as the panel knows it: the jobs answer, then newer status answers merged over it (availability stays). */
  const mergeRun = (status) => { state.run = { ...(state.run ?? {}), ...status }; };

  function ask(kind) {
    const job = current();
    if (!job) return;
    Object.assign(docsFor(job.id), { confirm: kind, error: "", notice: "" });
    redraw();
  }

  function cancelConfirm() {
    const job = current();
    if (!job) return;
    docsFor(job.id).confirm = null;
    redraw();
  }

  /** Runs `work` for the job with the confirmation used up; busy while it runs; a failure becomes the step's error. */
  async function confirmed(kind, work) {
    const job = current();
    if (!job || docsFor(job.id).confirm !== kind || docsFor(job.id).busy) return;
    Object.assign(docsFor(job.id), { confirm: null, busy: true, working: kind, error: "", notice: "" });
    redraw();
    try {
      await work(job);
    } catch (error) {
      stillHere(job.id).error = refusalText(error);
    } finally {
      Object.assign(stillHere(job.id), { busy: false, working: null });
      redraw();
    }
  }

  const generateDocs = () => confirmed("generate", async (job) => {
    const answer = await app.client.runStart(job.id);
    mergeRun(answer.status);
    ensurePolling();
  });

  /**
   * Approve renders a PDF, so it is one long request. Whatever happens to it (a timeout, a 502, a refusal), the job list is read
   * again BEFORE the result is shown: an approval that finished on the manager is shown as done, never as a failure.
   */
  const approveDocs = () => confirmed("approve", async (job) => {
    let answer = null;
    let failure = null;
    try {
      answer = await app.client.approve(job.id);
    } catch (error) {
      failure = error;
    }
    await app.actions.refresh(); // never throws; the job is tailored now if it finished: the PDFs, the link and Check again show
    const approved = state.jobs.find((j) => j.id === job.id)?.status === "tailored";
    if (failure && !approved) throw failure;
    const indexNotice = answer?.code === "index-failed" && typeof answer.notice === "string" ? answer.notice.slice(0, MAX_MESSAGE) : "";
    const siteOff = state.siteOn === false; // no link is minted, so no merge or deploy to wait for
    stillHere(job.id).notice = indexNotice ? (siteOff ? indexNotice : `${indexNotice} ${LINK_LIVE_LATER}`) : siteOff ? APPROVED_NOTICE_SITE_OFF : APPROVED_NOTICE;
  });

  async function cancelRunDocs() {
    const job = current();
    if (!job) return;
    docsFor(job.id);
    try {
      const answer = await app.client.runCancel(job.id);
      mergeRun(answer.status);
      if (answer.status?.state === "cancelled") { // stopped before it started: there is no run left to wait for
        stopPolling();
        settle(answer.status);
      }
    } catch (error) {
      stillHere(job.id).error = refusalText(error);
    }
    redraw();
  }

  async function checkDocsLink() {
    const job = current();
    if (!job) return;
    docsFor(job.id);
    try {
      const answer = await app.client.linkCheck(job.id);
      stillHere(job.id).linkCheck = { live: answer?.live === true, reason: typeof answer?.reason === "string" ? answer.reason : "" };
    } catch (error) {
      stillHere(job.id).error = refusalText(error);
    }
    redraw();
  }

  /**
   * How a run ended, in words the applicant can use. Only structured fields reach here (state, outcome, error word, and the manager's own sentence for a run that never started). It speaks
   * only for the job the panel is showing: another job's run ending must not touch this job's pending confirmation.
   */
  function settle(run) {
    if (current()?.id !== run.job) return;
    const d = docsFor(run.job);
    d.error = "";
    d.notice = "";
    if (run.state === "cancelled") d.notice = "Cancelled. Nothing was published.";
    else if (run.state === "failed") d.error = (run.error === "could-not-start" && typeof run.refusal === "string" && run.refusal.slice(0, MAX_MESSAGE)) || (run.error && ERROR_TEXT[run.error]) || "The run did not finish.";
    else if (run.outcome === "ok") d.notice = "Drafted. Open each file below, read it, then approve.";
    else d.notice = "Claude finished but did not report a result; check the files.";
  }

  async function poll() {
    if (stopPoll === null) return;
    let status;
    try {
      status = (await app.client.runStatus(polledJob)).status;
    } catch {
      return; // a missed answer: the next poll asks again
    }
    if (!status) return;
    if (status.state === "running" && status.kind === "tailor") {
      polledJob = status.job;
      mergeRun(status);
      return;
    }
    // The tailor run is over, or another kind of run (Check email) has taken the runner and its result can no longer be read here.
    stopPolling();
    mergeRun(status);
    if (status.kind === "tailor" && typeof status.job === "string") settle(status);
    else if (polledJob !== null && current()?.id === polledJob) docsFor(polledJob).notice = RUN_ENDED;
    polledJob = null;
    await app.actions.refresh();
  }

  function stopPolling() {
    if (stopPoll === null) return;
    const stop = stopPoll;
    stopPoll = null;
    stop();
  }

  /** Poll while a tailor run is going (started here or in the manager), and not otherwise. */
  function ensurePolling() {
    const running = state.run?.state === "running" && state.run.kind === "tailor";
    if (!running) return stopPolling();
    polledJob = state.run.job ?? polledJob;
    if (stopPoll === null) stopPoll = deps.schedulePoll(() => poll(), RUN_POLL_MS);
    return undefined;
  }

  return {
    askGenerate: () => ask("generate"), askApprove: () => ask("approve"), cancelConfirm, generateDocs, approveDocs, cancelRunDocs, checkDocsLink,
    docsSync: ensurePolling, docsPoll: poll, docsStop: stopPolling,
  };
}
