// watch-actions.js: the panel's side of the submission watch (watch.js, submission.js).
//
//   baseline / start   Fill and attach calls these. The baseline is taken BEFORE the fill writes anything: the signals the
//                      page already shows (its address, its title, and its text where the page can be read) are ignored later.
//   poll               every WATCH_POLL_MS while the panel is open: ask each watched tab for its address and title (the
//                      service worker sees the same events, this catches what it missed) and, only where the applicant
//                      ALREADY granted access to the site, read the page text with one read-only function. Where access was
//                      not granted the text is not read and no permission is asked for: address and title only.
//   sync               reads the watches from session storage into the panel's state and redraws the banner
//   record             the one tap: posts the saved record snapshot through the same /api/ext/record route as Mark applied.
//                      No page access, no re-scan. [withheld] rows are skipped and listed as not captured.
//   dismiss            "Not now": the signal is remembered and not shown again; the watch goes on
//
// Detection NEVER records. Only `record`, called from the banner's button, posts. A second call while one is in flight or
// after one succeeded does nothing. Nothing here clicks, types or submits in a page.

import { clearSession, endWatch, getRecordSnapshot, sweepExpired } from "./bindings.js";
import { hasGrantedAccess, probeText } from "./page.js";
import { ALREADY_RECORDED, ALREADY_RECORDED_CODE, recordFailureInto } from "./record-actions.js";
import { ApiError } from "./api.js";
import { ATS_VENDORS, COMPANY_MATCH, DEFAULT_METHOD, PRE_SUBMIT, coverModeFor, defaultAts, isRecorded, recordPayload } from "./record-flow.js";
import { rowsFromSnapshot } from "./record.js";
import { addressDigest, submissionSignals } from "./submission.js";
import { dismissCandidate, getWatchers, isExpired, judgeNavigation, judgeText, setCandidate, startWatch } from "./watch.js";

export const WATCH_POLL_MS = 5000;
export const ANSWERS_GONE = "The saved answers are gone (this browser dropped them), so nothing can be recorded from here. Use Mark applied if the form is still open, or record it from the manager.";
export const ANSWERS_WITHHELD = "Nothing can be recorded from here: every saved answer is one the extension never keeps (pay and copy-only answers). Record it from the manager.";
const swallow = () => undefined;

export const emptyWatchState = () => ({ watchers: {}, summaries: {}, outcomes: {} });

const TEXT_JOIN = "\n";

export function createWatchActions(app, { carryFor }) {
  const { state, deps } = app;
  const session = () => deps.chrome.storage.session;
  let sequence = 0;

  /**
   * The page text of a tab for the watch: the top frame's where the applicant already granted its origin, and the form frame's where its
   * own origin was granted (the form moves to a thank-you page in the top frame, or stays in its frame; either may show it). The two texts are
   * joined. A frame that is gone or cannot be read adds nothing and never hides the other one. Null when neither could be read. Never asks for access.
   * `onlyGranted: false` (the baseline, taken inside the Fill and attach click, where activeTab still covers the page) skips the access check.
   * `required` is a frame id whose text must be read, or the answer is null (the baseline: without the form frame's text there is nothing to compare later).
   */
  async function readTabText(tabId, watcher, tabUrl, { onlyGranted = true, required = null } = {}) {
    const open = async (address) => !onlyGranted || (await hasGrantedAccess(deps.chrome, address));
    const frames = [];
    if (await open(tabUrl)) frames.push(0);
    if (watcher?.frameId > 0 && (await open(watcher.frameOrigin))) frames.push(watcher.frameId);
    const parts = [];
    let requiredRead = required === null;
    for (const frameId of frames) {
      try {
        parts.push(await probeText(deps.chrome, tabId, frameId));
        if (frameId === required) requiredRead = true;
      } catch {
        // this frame is gone or cannot be read right now; the other one still counts
      }
    }
    return parts.length === 0 || !requiredRead ? null : parts.join(TEXT_JOIN);
  }

  /**
   * What the page already shows before the fill, as signal ids. `textWatch` is true when the page text could be read for
   * the baseline: without it the page text is not judged later (a phrase the form already had would look like news).
   * The text is the one the poll reads later (readTabText: the top frame and the form frame, where each was granted).
   * Never throws.
   */
  async function baseline(snap) {
    const title = snap.title ?? (state.tab?.id === snap.tabId ? state.tab.title : "");
    let text = null;
    try {
      const { frameId, frameOrigin } = snap.fill;
      text = await readTabText(snap.tabId, { frameId, frameOrigin }, snap.url, { onlyGranted: false, required: frameId > 0 && frameOrigin !== "" ? frameId : 0 });
    } catch {
      text = null;
    }
    return { ids: submissionSignals({ url: snap.url, title, text: text ?? "" }).map((s) => s.key), textWatch: text !== null };
  }

  /** Starts (restarts) the watch for the run that just saved a snapshot. A failure here never fails the fill. */
  async function start(snap, base) {
    try {
      await startWatch(session(), snap.tabId, { job: snap.job.id, url: snap.url, baseline: base?.ids ?? [], textWatch: base?.textWatch === true, now: deps.now(), frameId: snap.fill.frameId, frameOrigin: snap.fill.frameOrigin });
    } catch {
      // the watch is a convenience: Mark applied still works
    }
  }

  /** The rows that were not saved at all (too many, or too large to keep): { count, labels }, or null. */
  const droppedOf = (snapshot) => (Number.isInteger(snapshot?.dropped?.count) && snapshot.dropped.count > 0
    ? { count: snapshot.dropped.count, labels: Array.isArray(snapshot.dropped.labels) ? snapshot.dropped.labels.filter((l) => typeof l === "string") : [] }
    : null);

  async function summaryFor(tabId, watcher) {
    const snapshot = await getRecordSnapshot(session(), tabId).catch(() => null);
    if (!snapshot || snapshot.job !== watcher.job) return { saved: false, recordable: 0, withheld: [], shortened: [], dropped: null, ats: "", uploadedNames: [] };
    const { rows, withheld, shortened } = rowsFromSnapshot(snapshot.rows);
    return { saved: true, recordable: rows.length, withheld, shortened, dropped: droppedOf(snapshot), ats: String(snapshot.ats ?? ""), uploadedNames: Array.isArray(snapshot.uploadedNames) ? snapshot.uploadedNames : [] };
  }

  function blankOutcome(tabId, watcher, summary) {
    const job = state.jobs.find((j) => j.id === watcher.job);
    const carry = carryFor(tabId, watcher.job);
    const cover = carry?.coverTouched ? carry.cover : coverModeFor(summary.uploadedNames, job?.materials);
    const ats = ATS_VENDORS.includes(summary.ats) ? summary.ats : defaultAts(job);
    return { job: watcher.job, busy: false, done: false, result: null, error: "", errorLines: [], missing: null, form: { method: carry?.method ?? DEFAULT_METHOD, cover, ats } };
  }

  /** Reads the watches into state and redraws. Watches past their deadline are cleared here too (with their snapshot). */
  async function sync() {
    const mine = ++sequence;
    const now = deps.now();
    await sweepExpired(session(), now).catch(swallow); // every expired watch, with its snapshot and flags, not only the ones in this tab
    const found = await getWatchers(session());
    const watchers = Object.fromEntries(Object.entries(found).filter(([, watcher]) => !isExpired(watcher, now))); // whatever the sweep could not clear is not shown
    const summaries = {};
    const outcomes = {};
    for (const [id, watcher] of Object.entries(watchers)) {
      if (!watcher.candidate) continue;
      summaries[id] = await summaryFor(Number(id), watcher);
      // The form defaults come from the job's materials: wait for the job list (a poll can run before it is loaded).
      if (!state.watch.outcomes[id] && state.phase !== "ok") continue;
      outcomes[id] = state.watch.outcomes[id] ?? blankOutcome(Number(id), watcher, summaries[id]);
    }
    for (const [id, outcome] of Object.entries(state.watch.outcomes)) if (outcome.done && !(id in outcomes)) outcomes[id] = outcome; // a made record stays on screen until closed
    if (mine !== sequence) return; // a newer read has started: its answer wins
    state.watch = { watchers, summaries, outcomes };
    app.rerender("watch");
  }

  async function pollOne(tabId, watcher, now) {
    let tab;
    try {
      tab = await deps.chrome.tabs.get(tabId);
    } catch {
      return clearSession(session(), tabId); // the tab is gone
    }
    const verdict = judgeNavigation(watcher, { url: tab.url, title: tab.title }, now);
    if (!verdict.keep) return clearSession(session(), tabId);
    let signal = verdict.signal;
    if (!signal && !watcher.candidate && watcher.textWatch) {
      try {
        const text = await readTabText(tabId, watcher, tab.url); // the top frame and the form frame, where each was granted
        signal = text === null ? null : judgeText(watcher, text, tab.url);
      } catch {
        signal = null; // the page cannot be read right now; the address and title still count
      }
    }
    if (signal) return setCandidate(session(), tabId, signal);
    return watcher.candidate ? undefined : app.actions.keepAfterRun(tabId, watcher).catch(swallow); // an Apply run filled it: what the applicant changes is kept too
  }

  /** One poll. Never throws. */
  async function poll() {
    try {
      const now = deps.now();
      for (const [id, watcher] of Object.entries(await getWatchers(session()))) await pollOne(Number(id), watcher, now);
      await sync();
    } catch {
      // a courtesy: the next poll tries again
    }
  }

  /**
   * The job as the manager has it right now (the panel's list may be old: the application may have been recorded from
   * another tab, the manager or the command line since the banner appeared). The panel's list takes the fresh one.
   * An unreachable manager is not "recorded": the tap goes on and its own request reports the failure.
   */
  async function freshJob(jobId) {
    try {
      const jobs = await app.client.jobs();
      if (Array.isArray(jobs)) state.jobs = jobs;
    } catch {
      // the record request itself will say that the manager did not answer
    }
    return state.jobs.find((j) => j.id === jobId) ?? null;
  }

  /** The one tap. Posts the saved snapshot once; a second call while it runs or after it succeeded does nothing. */
  async function record(tabId) {
    const outcome = state.watch.outcomes[tabId];
    const watcher = state.watch.watchers[tabId];
    if (!outcome || outcome.busy || outcome.done || !watcher?.candidate) return;
    if (!state.jobs.some((j) => j.id === watcher.job && !isRecorded(j))) return;
    outcome.busy = true; // before any await: a second tap in the same tick finds it set
    Object.assign(outcome, { error: "", errorLines: [], missing: null });
    app.rerender("watch");
    try {
      const job = await freshJob(watcher.job);
      if (!job || isRecorded(job)) {
        outcome.error = ALREADY_RECORDED;
        return;
      }
      const snapshot = await getRecordSnapshot(session(), tabId);
      if (!snapshot || snapshot.job !== job.id) {
        outcome.error = ANSWERS_GONE;
        return;
      }
      const { rows, withheld, shortened } = rowsFromSnapshot(snapshot.rows);
      if (rows.length === 0) {
        outcome.error = ANSWERS_WITHHELD;
        return;
      }
      const { method, ats, cover } = outcome.form;
      const result = await app.client.record(recordPayload({ job, method, ats, cover, requisition: "", tabUrl: snapshot.tabUrl, rows, basis: PRE_SUBMIT, saveLink: snapshot.how !== COMPANY_MATCH }));
      outcome.done = true;
      outcome.result = { lines: Array.isArray(result?.lines) ? result.lines.filter((l) => typeof l === "string") : [], validate: result?.validate, withheld, shortened, dropped: droppedOf(snapshot) };
      await clearSession(session(), tabId).catch(swallow); // the record is made: the watch, the snapshot and the flags go
      await app.actions.refresh(); // the job is applied now
    } catch (error) {
      recordFailureInto(outcome, error);
      if (error instanceof ApiError && error.status === 409 && error.body?.code === ALREADY_RECORDED_CODE) await app.actions.refresh().catch(swallow); // the list was out of date
    } finally {
      outcome.busy = false;
      app.rerender("watch");
    }
  }

  async function dismiss(tabId) {
    const outcome = state.watch.outcomes[tabId];
    if (outcome?.busy) return;
    if (outcome?.done) {
      delete state.watch.outcomes[tabId];
      return app.rerender("watch");
    }
    await dismissCandidate(session(), tabId, await currentSignals(tabId));
    return sync();
  }

  /**
   * Everything the tab shows right now, for "Not now": the keys of every signal (address, title and, where access was already
   * granted, text) so a page with several signals stays quiet, and the digest of the address the banner is snoozed at.
   */
  async function currentSignals(tabId) {
    const none = { keys: [], snooze: "" };
    try {
      const tab = await deps.chrome.tabs.get(tabId);
      const watcher = (await getWatchers(session()))[tabId];
      let text = "";
      if (watcher?.textWatch) text = (await readTabText(tabId, watcher, tab.url).catch(() => "")) ?? "";
      return { keys: submissionSignals({ url: tab.url, title: tab.title, text }).map((s) => s.key), snooze: addressDigest(tab.url) };
    } catch {
      return none; // the tab is gone or cannot be read: the candidate's own key is still remembered
    }
  }

  return { watchBaseline: baseline, watchStart: start, watchSync: sync, watchPoll: poll, recordWatched: record, dismissWatched: dismiss };
}
