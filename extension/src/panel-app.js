// panel-app.js: the side panel's controller. Owns the state, loads the jobs and the active tab, and (re)renders the
// sections. Everything the panel shows is built with createElement/textContent (see ui.js). Nothing but the pairing
// settings, manual URL picks, per-tab flags and the record snapshot (field labels and answer values from the end of Fill
// and attach, without pay or copy-only answers, in session storage) is ever stored (settings.js, bindings.js). A pairing
// request from the /pair page waits in session storage (settings.js) until Pair or Not now; the panel keeps only its port.

import { ApiError, DEFAULT_SERVER, createClient, serverPort } from "./api.js";
import { createAnswerActions } from "./answer-actions.js";
import { createApplyRun, emptyApplyRun } from "./apply-run-actions.js";
import { createAttachActions } from "./attach-actions.js";
import { createBankActions, emptyBankState } from "./bank-actions.js";
import { createBankSaveActions } from "./bank-save-actions.js";
import { createDocsActions, emptyDocsState } from "./docs-actions.js";
import { clearSession, endWatch, getBindings, getSessions, hasApplyAsk, hasAutoScan, setBinding, takeAutoScan, watchApplyAsk } from "./bindings.js";
import { createFileActions } from "./file-actions.js";
import { createFillActions } from "./fill-actions.js";
import { createFindActions, emptyFindState } from "./find-actions.js";
import { createFormPlanActions, emptyFormPlan } from "./form-plan-actions.js";
import { bindingKey, isLinkedInUrl, matchTab, normalizeUrl } from "./match.js";
import { createRecordActions } from "./record-actions.js";
import { DEFAULT_METHOD, coverModeFor, defaultAts, resumeChoices } from "./record-flow.js";
import { PENDING_TTL_MS, loadSettings, peekPendingPair, saveSettings, takePendingPair, watchPendingPair } from "./settings.js";
import { TOO_LARGE_TO_OPEN } from "./docs-copy.js";
import { setNotice } from "./snapshot.js";
import { el, replaceContent } from "./ui.js";
import { renderApplyRun } from "./view-apply-run.js";
import { renderBank, renderViews } from "./view-bank.js";
import { renderConnect, renderConnection, renderPair, renderSetup } from "./view-connect.js";
import { renderDocs } from "./view-docs.js";
import { renderFind } from "./view-find.js";
import { renderFill } from "./view-fill.js";
import { renderJob } from "./view-job.js";
import { renderRecord } from "./view-record.js";
import { renderReview } from "./view-review.js";
import { renderTabs } from "./view-tabs.js";
import { renderWatch, watchShown } from "./view-watch.js";
import { getWatchers } from "./watch.js";
import { WATCH_POLL_MS, createWatchActions, emptyWatchState } from "./watch-actions.js";

const MATERIAL_REVOKE_MS = 60_000;
const HELP_PAGE = "src/help.html";
const HELP_ID = /^[a-z]+$/;
const HELP_FAILED = "Could not open the help page.";
const MANAGER_FAILED = "Could not open the manager.";
// The panel is one column: a header with the connection status, then the flow in its natural order (1 Job, 2 Documents,
// 3 Fill and attach, 4 Review, 5 Record), then a collapsed More with the connection form and the tab manager. Until the
// panel is connected the pairing form (setup) leads the flow instead.
const SECTIONS = ["connect", "pair", "setup", "watch", "applyrun", "job", "docs", "fill", "review", "record", "bank", "connection", "find", "tabs"];
// Sections that read each other's state redraw together: the review lists what a fill left, the primary button moves from
// Fill and attach to Record when a fill finishes, and the Documents step follows the job.
// The Find jobs step and the Job step's "Add this page as a job" read each other's state (a page that is a candidate is not offered again).
// The view switch (Apply | Answers) is not a numbered section: it sits under the header and redraws with the sections it switches.
const LINKED = { connect: ["connect", "pair", "setup", "connection", "views"], views: ["views", "job", "docs", "fill", "review", "record", "bank"], job: ["job", "docs", "applyrun"], fill: ["fill", "review", "record"], find: ["find", "job", "docs"] };

// What Fill and attach did for one job in one tab belongs to the tab and the job, not to the URL: a multi-step form changes
// URL or hash on every step, and the cover letter attached on step 1 was still sent. `carry` is that part of the state
// ({ uploaded, generated, skipCover, coverTouched, cover, method }); everything else is per page and starts fresh when the page changes.
const MAX_CARRIED = 50;
const carryKey = (tabId, jobId) => `${tabId}|${jobId}`;
// Back on a tab it had scanned, the panel scans again by itself (rescanIfDue). "Same page" is the address without its hash.
const withoutHash = (url) => String(url ?? "").split("#")[0];

const freshFill = (carry, rescanDue = false) => ({
  busy: false, scanned: false, scanTried: false, rescanDue, fields: [], plan: [], error: "", filled: [], skipped: [], mismatches: [],
  generated: carry?.generated ?? new Map(), // field name (record-flow.js fieldKeys) -> the drafted answer put in that field (answer-actions.js putAnswer); carried per tab and job like `uploaded`
  frameId: 0, frameOrigin: "", embedded: [], // the frame the form lives in (0 = the top frame), its origin, and large frames the applicant has not allowed yet (fill-actions.js locateForm)
  written: new Set(), // fieldKeys of the fields the extension wrote on this page (record-flow.js): only those can be "bank" or "assumed"
  skipCover: carry?.skipCover ?? false, // the "Skip the cover letter" box of Fill and attach: its own control, not the Record form's cover mode
  uploaded: carry?.uploaded ?? new Set(), // file names Fill and attach put in upload fields of this tab for this job (the Record form's cover mode follows them)
  attach: null,
  plannedItems: new Map(), // field name -> the plan item Fill with plan typed there ({ source, key, value ... }; form-plan-record.js): what Mark applied needs to name where an answer came from
  bankSave: null, // Save to bank (bank-save-actions.js): the answers typed for questions no bank entry matched, until saved or the page changes
});
const freshRecord = (job, carry, url) => ({
  form: { ats: carry?.atsTouched ? carry.ats : defaultAts(job, url), method: carry?.method ?? DEFAULT_METHOD, cover: carry?.coverTouched ? carry.cover : coverModeFor([...(carry?.uploaded ?? [])], job?.materials), requisition: "" },
  coverTouched: carry?.coverTouched ?? false, // the applicant chose the cover mode themselves: Fill and attach no longer sets it
  atsTouched: carry?.atsTouched ?? false, // likewise the ATS vendor: it survives a change of address in the tab
  confirmed: false, busy: false, done: false, result: null, missing: null, error: "", errorLines: [],
  noFields: false, // Mark applied found no form on the page (a thank-you page): a note, not an error; the records below are offered
  saved: null, // { count }: Fill and attach kept answers for this tab and Mark applied found nothing on the page (record-actions.js offerManual, recordSaved)
  manual: freshManual(job), // the record without field values (record-manual.js is its view; record-actions.js recordManual sends it)
});
/** The form of a record without field values: offered only after a Mark applied that found nothing to read back. */
const freshManual = (job) => ({ offered: false, resume: resumeChoices(job?.materials).length === 1 ? resumeChoices(job.materials)[0] : "", cover: "none", answers: [] });

function connectionPhase(error) {
  if (error instanceof ApiError && error.status === 403) return "rejected";
  if (error instanceof ApiError && error.kind === "http") return "error";
  return "offline";
}

/** The clock of an Apply run: a worker's timer, because Chrome slows the panel's own when it is covered (beat-worker.js). */
function beatFromWorker(chrome, fn, ms) {
  const worker = new Worker(chrome.runtime.getURL("src/beat-worker.js"));
  worker.onmessage = () => void fn();
  worker.postMessage(ms);
  return () => worker.terminate();
}

function withDefaults(deps) {
  return {
    fetch: (...args) => globalThis.fetch(...args),
    clipboard: globalThis.navigator?.clipboard,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    retryDelay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), // the wait before the one retry of the first read of the results
    createObjectUrl: (blob) => URL.createObjectURL(blob),
    revokeObjectUrl: (url) => URL.revokeObjectURL(url),
    scheduleRevoke: (fn) => setTimeout(fn, MATERIAL_REVOKE_MS),
    now: () => Date.now(),
    scheduleTimeout: (fn, ms) => {
      const id = setTimeout(fn, ms);
      return () => clearTimeout(id);
    },
    schedulePoll: (fn, ms) => {
      const id = setInterval(fn, ms);
      return () => clearInterval(id);
    },
    ...deps,
    startBeat: deps.startBeat ?? ((fn, ms) => beatFromWorker(deps.chrome, fn, ms)),
  };
}

export async function mountPanel(root, rawDeps) {
  const deps = withDefaults(rawDeps);
  const { chrome } = deps;
  const state = {
    phase: "loading", httpStatus: 0, settings: { server: DEFAULT_SERVER, token: "" }, jobs: [], tab: null, tabs: [], bindings: {}, sessions: {},
    pending: null, pairError: "", run: null, siteOn: true, view: "apply", bank: emptyBankState(), answers: new Map(), answersJob: "", docs: emptyDocsState(), find: emptyFindState(), key: "", match: null, search: "", pick: null, pickError: "", notice: null, contextKey: "", fill: freshFill(), record: freshRecord(null), watch: emptyWatchState(), formPlan: emptyFormPlan(), applyRun: emptyApplyRun(),
  };
  const app = { state, deps, client: null, actions: {} };
  const containers = Object.fromEntries([...SECTIONS, "views"].map((name) => [name, el("div", { "data-section": name })]));
  const more = el("details", { class: "more", "data-role": "more" }, el("summary", {}, "More"), containers.connection, containers.find, containers.tabs);
  root.replaceChildren(
    el("header", { class: "panel-head" },
      el("div", { class: "head-title" }, el("h1", {}, "Steadyhand"), el("button", { type: "button", class: "quiet help-link", "data-help": "", "data-action": "open-help", "aria-label": "Open the help page in a new tab" }, "Help")),
      containers.connect),
    containers.pair, containers.setup, containers.views, containers.watch, containers.applyrun, containers.job, containers.docs, containers.fill, containers.review, containers.record, containers.bank, more,
  );
  // The help page is packaged with the extension (src/help.html). A link followed inside the side panel would replace the panel,
  // so a click on any [data-help] link (the header's Help, a step's info link) opens it in a full tab instead. The id comes from our own
  // markup; anything that is not a plain lowercase word is ignored. chrome.tabs.create needs no permission.
  root.addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest("[data-help]") : null;
    if (link === null) return;
    event.preventDefault();
    const id = link.dataset.help;
    if (id !== "" && !HELP_ID.test(id)) return;
    void openHelp(id);
  });
  // Every manager link (data-manager: the job, Documents, Find jobs, the tab manager, the picker) opens with chrome.tabs.create, which Chrome treats
  // as the browser's own navigation, so the manager's SameSite=Strict cookie goes along (a followed link from the panel arrives without it: Forbidden).
  // Only an address under the paired server is opened, whatever the anchor says; the panel never follows the link itself.
  // A middle-click fires auxclick, not click, and Chrome would follow the anchor itself (without the cookie): it opens a background tab here.
  // A Ctrl or Cmd click is a request for a background tab as well.
  const openManagerFrom = (event, background) => {
    const link = event.target instanceof Element ? event.target.closest("a[data-manager]") : null;
    if (link === null) return;
    event.preventDefault();
    const url = link.getAttribute("href") ?? "";
    if (url.startsWith(`${state.settings.server}/`)) void openManager(url, background);
  };
  root.addEventListener("click", (event) => openManagerFrom(event, event.ctrlKey || event.metaKey));
  root.addEventListener("auxclick", (event) => { if (event.button === 1) openManagerFrom(event, true); });
  async function openManager(url, background = false) {
    try {
      await chrome.tabs.create(background ? { url, active: false } : { url });
    } catch {
      setNotice(app, "manager-failed", MANAGER_FAILED);
    }
  }
  // Opens the help page in a full tab. A failure (the URL cannot be built, or the tab cannot open) is said in the panel's notice line.
  async function openHelp(id) {
    try {
      await chrome.tabs.create({ url: chrome.runtime.getURL(id === "" ? HELP_PAGE : `${HELP_PAGE}#${id}`) });
    } catch {
      setNotice(app, "help-failed", HELP_FAILED);
    }
  }

  const online = () => state.phase === "ok";
  const matched = () => online() && state.match !== null;
  const applying = () => state.view === "apply";
  const views = {
    connect: () => renderConnect(app),
    pair: () => renderPair(app),
    setup: () => renderSetup(app),
    watch: () => (online() ? renderWatch(app) : null),
    views: () => (online() ? renderViews(app) : null),
    applyrun: () => (online() || state.applyRun.stage === "live" ? renderApplyRun(app) : null), // a live run shows on every tab and view
    job: () => (online() && applying() ? renderJob(app) : null),
    docs: () => (matched() && applying() ? renderDocs(app) : null),
    fill: () => (matched() && applying() ? renderFill(app) : null),
    review: () => (matched() && applying() ? renderReview(app) : null),
    record: () => (matched() && applying() ? renderRecord(app) : null),
    bank: () => (online() && !applying() ? renderBank(app) : null),
    connection: () => renderConnection(app),
    find: () => (online() ? renderFind(app) : null),
    tabs: () => (online() ? renderTabs(app) : null),
  };
  const redraw = (name) => replaceContent(containers[name], views[name]());
  // The banner holds the panel's one primary action while it shows, so Fill and attach and Record redraw when it appears or goes.
  let bannerWasShown = false;
  app.rerender = (name) => {
    (LINKED[name] ?? [name]).forEach(redraw);
    more.hidden = !online(); // the connection form leads the flow until connected, so More has nothing to hold yet
    if (name !== "watch" || watchShown(app) === bannerWasShown) return;
    bannerWasShown = !bannerWasShown;
    ["fill", "record"].forEach(redraw);
  };
  const renderAll = () => { [...SECTIONS, "views"].forEach(redraw); more.hidden = !online(); };

  let sequence = 0;

  /** Reads the active tab, the tab list, bindings, session flags and jobs. */
  async function loadContext() {
    const [[active], tabs, bindings, sessions, listed] = await Promise.all([
      chrome.tabs.query({ active: true, lastFocusedWindow: true }), chrome.tabs.query({}),
      getBindings(chrome.storage.local), getSessions(chrome.storage.session), app.client.jobsAndRun(),
    ]);
    return { active: active ?? null, tabs, bindings, sessions, jobs: listed.jobs, run: listed.run, siteOn: listed.siteOn };
  }

  /** Which job the active tab belongs to: the applicant's pick for this URL first, then automatic matching. */
  function resolve({ active, bindings, jobs }) {
    const key = active ? bindingKey(active.url) : "";
    const picked = key ? jobs.find((job) => job.id === bindings[key]) : undefined;
    const found = picked ? { job: picked, how: "pick" } : key ? matchTab(active.url, jobs) : null;
    return { key, found, contextKey: `${active?.id ?? ""}|${key}|${found?.job.id ?? ""}` };
  }

  // Per tab and job, kept across a change of URL and across a visit to another tab or job; dropped when the tab closes.
  const carried = new Map();
  const closedTabs = new Set();

  function rememberCarry(tab, jobId) {
    if (!tab || !jobId || closedTabs.has(tab.id)) return;
    const k = carryKey(tab.id, jobId);
    carried.delete(k); // newest last
    const { scanned, scanTried, rescanDue, busy } = state.fill;
    carried.set(k, { scanUrl: scanned || scanTried || rescanDue || busy ? withoutHash(tab.url) : null, uploaded: state.fill.uploaded, generated: state.fill.generated, skipCover: state.fill.skipCover, coverTouched: state.record.coverTouched, cover: state.record.form.cover, method: state.record.form.method, atsTouched: state.record.atsTouched, ats: state.record.form.ats });
    for (const oldest of [...carried.keys()].slice(0, Math.max(0, carried.size - MAX_CARRIED))) carried.delete(oldest);
  }

  /** What the applicant had chosen for this tab and job: live when the panel still shows it, else what was kept when it moved on. */
  function carryFor(tabId, jobId) {
    if (state.tab?.id === tabId && state.match?.job.id === jobId) {
      return { uploaded: state.fill.uploaded, generated: state.fill.generated, coverTouched: state.record.coverTouched, cover: state.record.form.cover, method: state.record.form.method, atsTouched: state.record.atsTouched, ats: state.record.form.ats };
    }
    return carried.get(carryKey(tabId, jobId));
  }

  function forgetTab(tabId) {
    closedTabs.add(tabId);
    for (const k of [...carried.keys()]) if (k.startsWith(`${tabId}|`)) carried.delete(k);
  }

  function adopt(context) {
    const { key, found, contextKey } = resolve(context);
    const changed = contextKey !== state.contextKey;
    const previous = { tab: state.tab, scanned: state.fill.scanned, jobId: state.match?.job.id ?? "", frameId: state.fill.frameId };
    if (changed) rememberCarry(previous.tab, previous.jobId);
    Object.assign(state, { jobs: context.jobs, run: context.run ?? null, siteOn: context.siteOn !== false, tab: context.active, tabs: context.tabs, bindings: context.bindings, sessions: context.sessions, key, match: found, contextKey });
    if (!changed) return;
    // A draft belongs to the job it was asked for, and it cost a paid, capped run: a visit to a tab that matches no job keeps it, another job drops it.
    if (found && found.job.id !== state.answersJob) Object.assign(state, { answers: new Map(), answersJob: found.job.id });
    if (previous.tab && previous.scanned) void app.actions.clearHighlightsOn(previous.tab, previous.frameId); // the outlines belong to the page left behind
    const carry = context.active && found ? carried.get(carryKey(context.active.id, found.job.id)) : undefined;
    const rescanDue = !!carry?.scanUrl && !!context.active && carry.scanUrl === withoutHash(context.active.url);
    app.actions.formPlanStop?.(); // a plan belongs to the tab, job and page it was made for: its polling ends, and formPlanSync restores it when the applicant comes back
    Object.assign(state, { fill: freshFill(carry, rescanDue), record: freshRecord(found?.job ?? null, carry, context.active?.url), formPlan: emptyFormPlan(), pick: null, pickError: "", notice: state.notice?.survive ? { ...state.notice, survive: false } : null });
  }

  /**
   * A watch belongs to the job it was started for. When the tab now resolves to ANOTHER job (the same tab was reused for a
   * different posting on a host that serves many companies), the watch and its answers end: a confirmation here is not that
   * application's. A page that matches no job keeps it (a confirmation page rarely matches one).
   */
  async function endWatchOnOtherJob() {
    const tabId = state.tab?.id;
    if (typeof tabId !== "number" || state.match === null) return;
    const watcher = (await getWatchers(chrome.storage.session))[tabId];
    if (watcher && watcher.job !== state.match.job.id) await endWatch(chrome.storage.session, tabId);
  }

  /**
   * A tab the local manager's Apply button opened is scanned once (never filled) as soon as it has finished loading and
   * matches a job; the applicant then presses Fill. The "!" badge that told them to open the panel goes away.
   */
  let autoScanning = false;
  async function autoScanOnce() {
    const tab = state.tab;
    if (autoScanning || state.phase !== "ok" || !tab || typeof tab.id !== "number") return;
    autoScanning = true;
    try {
      if (!(await hasAutoScan(chrome.storage.session, tab.id))) return;
      await chrome.action?.setBadgeText({ tabId: tab.id, text: "" });
      const ready = state.match !== null && tab.status === "complete" && !state.fill.busy && !state.fill.scanned;
      if (ready && (await takeAutoScan(chrome.storage.session, tab.id))) await app.actions.scan();
    } catch {
      // a courtesy: the Scan button still works
    } finally {
      autoScanning = false;
    }
  }

  /**
   * The applicant is back on a tab and job the panel had scanned, and the page is still there (same address apart from its hash):
   * scan it again, read-only, once the page has finished loading (never on LinkedIn). The old plan is never reused (the page may have changed while the tab
   * was away), nothing is filled, and what an earlier Fill reported is not restored. The scan follows the rules of the Scan button.
   */
  async function rescanIfDue() {
    const { fill, tab } = state;
    if (fill.rescanDue && tab && isLinkedInUrl(tab.url)) fill.rescanDue = false; // no script runs on a LinkedIn page without a click: the Scan button is the way
    if (!fill.rescanDue || fill.busy || fill.scanned || state.phase !== "ok" || state.match === null || !tab || tab.status !== "complete") return;
    await app.actions.scan({ auto: true });
  }

  const failed = (error) => {
    state.phase = connectionPhase(error);
    state.httpStatus = error instanceof ApiError ? error.status : 0;
  };

  /** Never throws: a failure becomes the connection state. */
  async function refresh() {
    if (!app.client) return;
    const mine = ++sequence;
    try {
      const context = await loadContext();
      if (mine !== sequence) return;
      state.phase = "ok";
      adopt(context);
      app.actions.docsSync?.(); // a tailor run in progress (started here or in the manager) keeps being polled
      app.actions.findSync?.(); // a search in progress likewise; the results are read once, after the panel is drawn
      await endWatchOnOtherJob().catch(() => undefined);
      await app.actions.watchSync().catch(() => undefined); // before the first redraw, so the banner is there with the page
      await app.actions.formPlanSync().catch(() => undefined); // the plan this tab had: its report and inventory come from session storage, the rest from the manager
      if (mine !== sequence) return;
    } catch (error) {
      if (mine !== sequence) return;
      failed(error);
    }
    renderAll();
    await app.actions.applySync(); // a run that went on while the panel was closed
    await app.actions.applyAsked(); // or one asked for on the manager's job page
    await autoScanOnce();
    await rescanIfDue();
  }

  async function load() {
    sequence += 1;
    state.phase = "loading";
    state.settings = await loadSettings(chrome.storage.local);
    app.client = state.settings.token
      ? createClient(state.settings.server, state.settings.token, deps.fetch, { createObjectURL: deps.createObjectUrl })
      : null;
    if (!app.client) {
      state.phase = "unpaired";
      return renderAll();
    }
    try {
      await app.client.ping();
    } catch (error) {
      failed(error);
      return renderAll();
    }
    return refresh();
  }

  async function savePairing(server, token) {
    const result = await saveSettings(chrome.storage.local, { server, token });
    if (result.ok) await load();
    return result;
  }

  // When the prompt's request last changed (a new base or `at`): a press this soon after is ignored (acceptPendingPair).
  let promptSince = 0;

  /**
   * The /pair page's request (pair-message.js), if one is waiting. The state keeps the port, base and `at` of the entry the
   * prompt shows, never the token: that stays in session storage until the applicant presses Pair.
   */
  async function syncPending() {
    const waiting = await peekPendingPair(chrome.storage.session, deps.now()).catch(() => null);
    const before = state.pending;
    // base and at identify the entry the prompt shows: Pair only acts on that entry (acceptPendingPair)
    state.pending = waiting === null ? null : { port: serverPort(waiting.base), base: waiting.base, at: waiting.at };
    if (state.pending !== null && (before === null || before.base !== state.pending.base || before.at !== state.pending.at)) promptSince = deps.now();
    if (waiting !== null) state.pairError = "";
    armExpiry();
  }

  // The prompt goes by itself when its request expires (settings.js removes the expired entry and its token when it is read).
  let cancelExpiry = () => undefined;
  function armExpiry() {
    cancelExpiry();
    cancelExpiry = () => undefined;
    if (state.pending === null) return;
    const wait = Math.max(0, state.pending.at + PENDING_TTL_MS - deps.now()) + 1;
    cancelExpiry = deps.scheduleTimeout(() => void syncPending().then(() => app.rerender("pair")), wait);
  }

  const pairRefused = (port) => `The manager at 127.0.0.1:${port} did not accept this token. Nothing was saved.`;
  const pairNoAnswer = (port) => `The manager at 127.0.0.1:${port} did not answer. Nothing was saved.`;
  const PAIR_EXPIRED = "That pairing request expired. Press Pair the extension on the manager page again.";
  const PAIR_NOT_SAVED = "The token was accepted but could not be saved. Press Pair the extension on the manager page again.";
  const PAIR_PRESS_GUARD_MS = 1000; // a click aimed at one request must not land on the next one that just replaced it
  let pairing = false; // Pair and Not now share it: whichever starts first runs, the other press does nothing

  /** The request the prompt showed is gone or was replaced: show the current one (no error), or say it expired when none is left. */
  async function moveOn() {
    await syncPending();
    if (state.pending === null) state.pairError = PAIR_EXPIRED;
    app.rerender("pair");
  }

  /**
   * Pair pressed: ping the manager with the token first; save the settings only if it answers. A refusal saves nothing.
   * It acts only on the entry the prompt showed: peek, compare, then compare-and-take (settings.js). When another request
   * replaced it, nothing is sent or removed and the prompt shows the current one for the applicant to answer.
   */
  async function acceptPendingPair() {
    const shown = state.pending;
    if (pairing || shown === null || deps.now() - promptSince < PAIR_PRESS_GUARD_MS) return;
    pairing = true;
    try {
      const current = await peekPendingPair(chrome.storage.session, deps.now());
      if (current === null || current.base !== shown.base || current.at !== shown.at) return await moveOn();
      const request = await takePendingPair(chrome.storage.session, deps.now(), shown);
      if (request === null) return await moveOn();
      state.pending = null;
      state.pairError = "";
      armExpiry();
      app.rerender("pair");
      const port = serverPort(request.base);
      try {
        await createClient(request.base, request.token, deps.fetch).ping();
      } catch (error) {
        // a manager that never answered (not running, network, timeout) is not one that refused the token
        state.pairError = error instanceof ApiError && (error.kind === "network" || error.kind === "timeout") ? pairNoAnswer(port) : pairRefused(port);
        return app.rerender("pair");
      }
      let saved;
      try {
        saved = await saveSettings(chrome.storage.local, { server: request.base, token: request.token });
      } catch {
        saved = { ok: false };
      }
      if (!saved.ok) {
        state.pairError = PAIR_NOT_SAVED;
        return app.rerender("pair");
      }
      await load();
    } finally {
      pairing = false;
    }
  }

  /** Not now: the request the prompt showed is dropped, nothing is sent and nothing is saved. A newer request is left alone. */
  async function declinePendingPair() {
    const shown = state.pending;
    if (pairing || shown === null) return;
    pairing = true;
    try {
      await takePendingPair(chrome.storage.session, deps.now(), shown).catch(() => null);
      state.pairError = "";
      await syncPending();
      app.rerender("pair");
    } finally {
      pairing = false;
    }
  }

  async function confirmPick() {
    const job = state.pick;
    if (!job || !state.tab) return;
    state.pickError = "";
    await setBinding(chrome.storage.local, state.key, job.id);
    let pickError = "";
    if (!job.apply_url) {
      try {
        const result = await app.client.bind(job.id, normalizeUrl(state.tab.url));
        if (result?.ok !== true) throw new Error("not bound");
        if (result.validate !== 0) pickError = "The apply URL was set, but jf validate reported findings: run uv run jf validate.";
      } catch {
        pickError = "The server did not set this job's apply URL. Your pick is remembered on this browser only.";
      }
    }
    state.pick = null;
    await refresh();
    state.pickError = pickError; // refresh resets the notice when the page's context changes
    app.rerender("job");
  }

  async function openMaterial(job, name) {
    try {
      const url = await app.client.fileBlobUrl(job.id, name);
      await chrome.tabs.create({ url });
      deps.scheduleRevoke(() => deps.revokeObjectUrl(url));
      return null;
    } catch (error) {
      if (error instanceof ApiError && error.status === 413) return TOO_LARGE_TO_OPEN;
      return error instanceof ApiError && error.status === 404 ? "That file is not available." : "Could not open that file.";
    }
  }

  async function focusTab(tabId) {
    const tab = state.tabs.find((t) => t.id === tabId);
    await chrome.tabs.update(tabId, { active: true });
    if (tab && typeof tab.windowId === "number") await chrome.windows.update(tab.windowId, { focused: true });
  }

  Object.assign(app.actions, { load, refresh, savePairing, acceptPendingPair, declinePendingPair, confirmPick, openMaterial, focusTab });
  const fillActions = createFillActions(app);
  Object.assign(app.actions, createWatchActions(app, { carryFor }));
  Object.assign(app.actions, fillActions, createRecordActions(app, fillActions.internals), createAttachActions(app, fillActions.internals), createDocsActions(app), createFindActions(app), createBankActions(app), createBankSaveActions(app), createFileActions(app), createAnswerActions(app, fillActions.internals), createFormPlanActions(app, fillActions.internals), createApplyRun(app));

  const onTabUpdated = (_id, changeInfo) => {
    if (changeInfo && changeInfo.url === undefined && changeInfo.status !== "complete") return;
    void refresh();
  };
  chrome.tabs.onActivated.addListener(() => void refresh());
  chrome.tabs.onUpdated.addListener(onTabUpdated);
  chrome.tabs.onRemoved.addListener((tabId) => {
    forgetTab(tabId);
    void clearSession(chrome.storage.session, tabId).then(refresh);
  });

  // The submission watch: a candidate the service worker stored shows without waiting for the poll, and the poll covers
  // what the worker missed (and reads the page text where access was already granted).
  chrome.storage.session.onChanged?.addListener(() => void app.actions.watchSync().catch(() => undefined));
  // A pair message that arrives while the panel is open (or the request going away) redraws the prompt.
  watchPendingPair(chrome.storage.session, () => void syncPending().then(() => app.rerender("pair")));
  watchApplyAsk(chrome.storage.session, () => void hasApplyAsk(chrome.storage.session, state.tab?.windowId).then((waits) => (waits && app.client ? refresh() : undefined)));
  const stopPolling = deps.schedulePoll(() => app.actions.watchPoll(), WATCH_POLL_MS);
  app.stop = () => {
    stopPolling();
    cancelExpiry();
    app.actions.docsStop?.(); // the Documents timer too
    app.actions.findStop?.(); // and the Find jobs one
    app.actions.answersStop?.(); // and the drafted answers' polls
    app.actions.formPlanStop?.(); // and the plan's poll
    app.actions.applyStop?.(); // and the Apply run's clock: the run itself goes on, and the page stays held
  };

  await syncPending(); // a request that arrived while the panel was closed
  renderAll();
  await load();
  return app;
}
