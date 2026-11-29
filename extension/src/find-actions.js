// find-actions.js: the panel's side of Find jobs and "Add this page as a job" (polish wave, W5.8).
//
//   askFind / startFind        a click on a search only ASKS: the panel shows the exact confirmation text. startFind is the second click.
//                              It sends `confirm: true` to /api/ext/find-run, and only while the confirmation set by askFind is showing.
//   cancelFindRun              stops the current search (/api/ext/run-cancel, by the run id), whoever started it.
//   poll                       every RUN_POLL_MS while a search is going, and only then: reads the run status; when it ends, says how and
//                              reads the results again.
//   loadCandidates, decide     the undecided results, and Add / Ignore posting / Ignore company for one of them.
//   askAddPage / addPage       "Add this page as a job". The first click opens a form (company and title) and reads nothing. addPage is
//                              the second click: it reads the visible text of THIS tab (activeTab, granted by the click), and sends the
//                              tab's title, company, address and text to /api/ext/page-candidate. No run, nothing billed, nothing scored.
//
// Never on LinkedIn: the button is not rendered there (pageOffer), and addPage refuses a LinkedIn address itself before it reads or
// sends anything. The address is the tab's own address from Chrome, never one the page supplies. Nothing here clicks or types on a page.

import { ApiError } from "./api.js";
import { RUN_POLL_MS, refusalText } from "./docs-actions.js";
import { ERROR_TEXT } from "./docs-copy.js";
import {
  CANCELLABLE_MODES, DONE_TEXT, FIND_CANCELLED, FIND_DONE, FIND_ENDED, FIND_FAILED, FIND_NO_RESULT, MAX_PAGE_COMPANY, MAX_PAGE_TEXT, MAX_PAGE_TITLE, MAX_SEARCH_TEXT, PAGE_ADDED, PAGE_LINKEDIN,
  PAGE_MOVED, PAGE_NEEDS_COMPANY, PAGE_NEEDS_TITLE, PAGE_NOT_READABLE, PAGE_TOO_LONG, SAY_WHAT_TO_SEARCH,
} from "./find-copy.js";
import { isLinkedInUrl, normalizeUrl, parseHttp } from "./match.js";
import { pageAddress } from "./page-url.js";
import { PageAccessError, createPage } from "./page.js";

const oneLine = (value) => String(value ?? "").replace(/[\s\u0085]+/gu, " ").trim();

export const emptyFindState = () => ({
  confirm: null, text: "", busy: false, error: "", notice: "",
  runs: null, load: "idle", loadError: "", item: {},
  page: { key: "", open: false, company: "", title: "", busy: false, error: "", notice: "" },
  addedUrls: [],
});

/**
 * Whether "Add this page as a job" is offered for the tab in the panel: an http(s) page that is not on LinkedIn, matches none of the
 * jobs, and is not already a candidate (listed, or added a moment ago from this panel).
 */
export function pageOffer(state) {
  const url = state.tab?.url;
  if (state.key === "" || state.match !== null || typeof url !== "string" || parseHttp(url) === null || isLinkedInUrl(url)) return false;
  const here = pageAddress(url);
  if (state.find.addedUrls.includes(here)) return false;
  return !(state.find.runs ?? []).some((run) => run.items.some((item) => typeof item.url === "string" && pageAddress(item.url) === here));
}

const isFindRun = (run) => run?.state === "running" && run.kind === "find-jobs";
/** Whether the panel offers Cancel for this run: only the searches it can start itself. */
export const canCancelFind = (run) => isFindRun(run) && CANCELLABLE_MODES.includes(run.mode);
const RETRY_MS = 1500;
const itemKey = (run, id) => `${run}|${id}`;

/** A candidate as the panel keeps it: the listed fields only, and only text. */
function cleanItem(raw) {
  if (typeof raw !== "object" || raw === null || typeof raw.id !== "string") return null;
  const text = (value) => (typeof value === "string" ? value : null);
  return {
    id: raw.id, company: text(raw.company) ?? "", title: text(raw.title) ?? "", location: text(raw.location) ?? "", pay_text: text(raw.pay_text), source: text(raw.source) ?? "",
    url: text(raw.url), score: Number.isFinite(raw.score) ? raw.score : null, band: text(raw.band), reason: text(raw.reason), filtered: text(raw.filtered),
  };
}

function cleanRuns(body) {
  const runs = Array.isArray(body?.runs) ? body.runs : [];
  return runs
    .filter((run) => typeof run === "object" && run !== null && typeof run.run === "string" && Array.isArray(run.items))
    .map((run) => ({ run: run.run, mode: typeof run.mode === "string" ? run.mode : "", items: run.items.map(cleanItem).filter(Boolean) }))
    .filter((run) => run.items.length > 0);
}

export function createFindActions(app) {
  const { state, deps } = app;
  let stopPoll = null;
  let polledRun = null; // the run id the timer was started for
  let polledMode = null; // and its mode, kept for the words said when it ends (the ended status no longer names it)

  const find = () => state.find;
  const redraw = () => app.rerender("find");
  /** The run as the panel knows it: the jobs answer, then newer status answers merged over it. */
  const mergeRun = (status) => { state.run = { ...(state.run ?? {}), ...status }; };
  const itemUi = (run, id) => (find().item[itemKey(run, id)] ??= { busy: false, error: "", reason: "" });

  // ---- searches ----

  function askFind(mode) {
    const f = find();
    if (f.busy || isFindRun(state.run)) return;
    if (mode === "free" && f.text.trim() === "") {
      Object.assign(f, { confirm: null, error: SAY_WHAT_TO_SEARCH, notice: "" });
    } else {
      Object.assign(f, { confirm: mode, error: "", notice: "" });
    }
    redraw();
  }

  function cancelFindConfirm() {
    find().confirm = null;
    redraw();
  }

  const setFindText = (value) => { find().text = String(value).slice(0, MAX_SEARCH_TEXT); }; // no redraw: the field is being typed in

  async function startFind() {
    const f = find();
    const mode = f.confirm;
    if (!mode || f.busy) return;
    const text = mode === "free" ? oneLine(f.text) : "";
    if (mode === "free" && text === "") return;
    Object.assign(f, { confirm: null, busy: true, error: "", notice: "" });
    redraw();
    try {
      const answer = await app.client.findRun(mode, text === "" ? undefined : text);
      mergeRun(answer.status);
      ensurePolling();
    } catch (error) {
      f.error = refusalText(error);
    } finally {
      f.busy = false;
      redraw();
    }
  }

  async function cancelFindRun() {
    const run = state.run;
    if (!canCancelFind(run) || typeof run.job !== "string" || run.job === "") return;
    try {
      const answer = await app.client.findCancel(run.job);
      mergeRun(answer.status);
      if (answer.status?.state === "cancelled") { // stopped before it started: there is no run left to wait for
        stopPolling();
        settle(answer.status, run.mode);
        await loadCandidates();
      }
    } catch (error) {
      find().error = refusalText(error);
    }
    redraw();
  }

  /** How a search ended, in words the applicant can use. Only structured fields reach here. */
  function settle(run, mode) {
    const f = find();
    f.error = "";
    f.notice = "";
    if (run.state === "cancelled") f.notice = FIND_CANCELLED;
    else if (run.state === "failed") f.error = (run.error && ERROR_TEXT[run.error]) || FIND_FAILED;
    else if (run.outcome === "ok") f.notice = DONE_TEXT[mode] ?? FIND_DONE;
    else f.notice = FIND_NO_RESULT;
  }

  async function poll() {
    if (stopPoll === null) return;
    let status;
    try {
      status = (await app.client.findStatus()).status;
    } catch {
      return; // a missed answer: the next poll asks again
    }
    if (!status) return;
    if (isFindRun(status)) {
      polledRun = status.job;
      polledMode = status.mode ?? polledMode;
      mergeRun(status);
      return;
    }
    // The search is over, or another kind of run has taken the runner and its result can no longer be read here.
    stopPolling();
    mergeRun(status);
    if (status.kind === "find-jobs") settle(status, polledMode);
    else if (polledRun !== null) Object.assign(find(), { error: "", notice: FIND_ENDED });
    polledRun = null;
    polledMode = null;
    await loadCandidates();
    await app.actions.refresh(); // never throws
  }

  function stopPolling() {
    if (stopPoll === null) return;
    const stop = stopPoll;
    stopPoll = null;
    stop();
  }

  /** Poll while a search is going (started here or in the manager), and not otherwise. */
  function ensurePolling() {
    if (!isFindRun(state.run)) return stopPolling();
    polledRun = state.run.job ?? polledRun;
    polledMode = state.run.mode ?? polledMode;
    if (stopPoll === null) stopPoll = deps.schedulePoll(() => poll(), RUN_POLL_MS);
    return undefined;
  }

  // ---- results ----

  /** Reads the results. With `retry`, one failed read is tried again after a short wait (the automatic read when the panel opens). Never throws. */
  async function loadCandidates({ retry = false } = {}) {
    const f = find();
    f.load = "loading";
    for (let attempt = 0; ; attempt += 1) {
      try {
        f.runs = cleanRuns(await app.client.candidates());
        Object.assign(f, { load: "ok", loadError: "" });
        break;
      } catch (error) {
        if (retry && attempt === 0) {
          await deps.retryDelay(RETRY_MS);
          continue;
        }
        Object.assign(f, { load: "error", loadError: refusalText(error) }); // an earlier list stays on show
        break;
      }
    }
    redraw();
  }

  /**
   * Called by every refresh: keeps the poll right and starts the first read of the results once. It does not wait for it: the panel is drawn
   * first, and the list (and a page that is a candidate already) follows.
   */
  function findSync() {
    ensurePolling();
    if (find().load === "idle") void loadCandidates({ retry: true });
  }

  const setReason = (run, id, value) => { itemUi(run, id).reason = String(value).slice(0, 300); }; // no redraw: the field is being typed in

  async function decide(run, id, decision) {
    const ui = itemUi(run, id);
    if (ui.busy) return;
    const reason = decision === "accept" ? "" : oneLine(ui.reason);
    Object.assign(ui, { busy: true, error: "" });
    redraw();
    try {
      await app.client.candidateDecide(run, id, decision, reason === "" ? undefined : reason);
    } catch (error) {
      Object.assign(ui, { busy: false, error: refusalText(error) });
      redraw();
      return;
    }
    const f = find();
    delete f.item[itemKey(run, id)];
    f.runs = (f.runs ?? []).map((r) => (r.run === run ? { ...r, items: r.items.filter((i) => i.id !== id) } : r)).filter((r) => r.items.length > 0);
    redraw();
    await app.actions.refresh(); // an accepted result is a job now: the Job step and the lists follow
  }

  // ---- Add this page as a job ----

  function askAddPage() {
    const tab = state.tab;
    if (!tab || !pageOffer(state)) return; // not on LinkedIn, not a page that is a job or a candidate already
    Object.assign(find().page, { key: state.key, open: true, company: "", title: oneLine(tab.title).slice(0, MAX_PAGE_TITLE), busy: false, error: "", notice: "" });
    app.rerender("job");
  }

  function cancelAddPage() {
    Object.assign(find().page, { open: false, error: "" });
    app.rerender("job");
  }

  const setPageField = (field, value) => { find().page[field] = String(value); }; // no redraw: the field is being typed in

  /** The tab as Chrome reports it now, or null when it is gone. The panel's own copy of the tab is never trusted for this. */
  const freshTab = async (id) => {
    try {
      return await deps.chrome.tabs.get(id);
    } catch {
      return null;
    }
  };

  /** Throws unless the tab is still the page the form was opened for, and not a LinkedIn page. */
  function requireSamePage(now, key) {
    if (!now || typeof now.url !== "string") throw new PageAccessError(PAGE_MOVED);
    if (isLinkedInUrl(now.url)) throw new PageAccessError(PAGE_LINKEDIN);
    if (normalizeUrl(now.url) !== key) throw new PageAccessError(PAGE_MOVED);
  }

  /** The plain-words failure of an add: a page-access message, the server's own sentence, or a fixed line. */
  const pageFailure = (error) => {
    if (error instanceof PageAccessError) return error.message;
    return error instanceof ApiError ? refusalText(error) : PAGE_NOT_READABLE;
  };

  async function addPage() {
    const page = find().page;
    const tab = state.tab;
    if (!tab || typeof tab.id !== "number") return;
    if (isLinkedInUrl(tab.url)) { // refused here too, whatever the view showed: nothing is read, nothing is sent
      Object.assign(page, { error: PAGE_LINKEDIN, open: false });
      return app.rerender("job");
    }
    if (!page.open || page.busy || page.key !== state.key || !pageOffer(state)) return;
    const company = oneLine(page.company);
    const title = oneLine(page.title);
    const refusal = company === "" ? PAGE_NEEDS_COMPANY : title === "" ? PAGE_NEEDS_TITLE : company.length > MAX_PAGE_COMPANY || title.length > MAX_PAGE_TITLE ? PAGE_TOO_LONG : "";
    if (refusal) {
      page.error = refusal;
      return app.rerender("job");
    }
    Object.assign(page, { busy: true, error: "" });
    app.rerender("job");
    try {
      // The tab is read fresh before and after the page is read: its address is the one Chrome reports now, never the panel's older copy.
      const before = await freshTab(tab.id);
      requireSamePage(before, page.key);
      const text = await createPage(deps.chrome, { id: tab.id, url: before.url }).readText(); // the applicant's click grants this tab's access
      if (text === null) throw new PageAccessError(PAGE_LINKEDIN); // the page itself said it is a LinkedIn page
      const after = await freshTab(tab.id);
      requireSamePage(after, page.key);
      if (normalizeUrl(after.url) !== normalizeUrl(before.url)) throw new PageAccessError(PAGE_MOVED);
      const url = pageAddress(after.url);
      await app.client.pageCandidate({ title, company, url, text: text.slice(0, MAX_PAGE_TEXT) });
      find().addedUrls.push(url);
      Object.assign(page, { open: false, notice: PAGE_ADDED });
      await loadCandidates();
    } catch (error) {
      page.error = pageFailure(error);
    } finally {
      page.busy = false;
      app.rerender("job");
    }
    return undefined;
  }

  return {
    askFind, cancelFindConfirm, setFindText, startFind, cancelFindRun, loadCandidates, setReason, decide,
    askAddPage, cancelAddPage, setPageField, addPage, findSync, findPoll: poll, findStop: stopPolling,
  };
}
