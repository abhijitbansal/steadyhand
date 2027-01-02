// background.js: the MV3 service worker. It opens the side panel from the toolbar button and keeps the per-tab flags
// tidy. The manual URL picks (urlBindings) live in chrome.storage.local and the fill/record flags in
// chrome.storage.session (bindings.js); those hold ids and URLs only. The one thing in session storage that holds answer
// values is the record snapshot Fill and attach leaves (bindings.js): it goes when the tab closes or leaves the page (under
// a submission watch: leaves the site, or the watch runs out), and it never holds a pay or copy-only answer. The worker talks to nothing but the paired local manager, and only to answer
// the Apply buttons' jf-open-job and jf-apply-run messages (open-job.js) and hold the /pair page's pair message for the panel (pair-message.js).

import { clearSession, getSessions, sweepExpired } from "./bindings.js";
import { answerMode, isHoldMessage } from "./hold-control.js";
import { bindingKey } from "./match.js";
import { askRun, isApplyRunMessage, isOpenJobMessage, openJob } from "./open-job.js";
import { acceptPair, isPairMessage } from "./pair-message.js";
import { purgeExpiredPending } from "./settings.js";
import { getWatchers, judgeNavigation, setCandidate } from "./watch.js";

const swallow = () => undefined;

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(swallow);

// A watch past its deadline goes with its record snapshot and flags even if its own tab never does anything again: the worker
// sweeps when it starts and on every event it handles (the deadline is stored, not timed: there is no alarm).
// A pending pair past its expiry goes the same way (its token must not sit in session storage).
const sweep = () => Promise.all([
  sweepExpired(chrome.storage.session, Date.now()).catch(swallow),
  purgeExpiredPending(chrome.storage.session, Date.now()).catch(swallow),
]).then(([swept]) => swept);
void sweep();

// A closed tab leaves no flag behind.
chrome.tabs.onRemoved.addListener((tabId) => {
  clearSession(chrome.storage.session, tabId).then(sweep, swallow);
});

// A tab that navigates to another page is no longer "in progress" for the old one: its flags and record snapshot go.
// The exception is a tab with a submission watch (watch.js): while the watch runs, a move to another page of the SAME site
// keeps the tab session and the record snapshot, because the confirmation page is exactly where the applicant records the
// application from. The address and title of each such event are judged by submission.js; a hit only stores a candidate for
// the panel to show. Nothing is recorded here and the worker makes no request. A watch that ran out (the deadline is stored,
// not timed: it is checked on every event, there is no alarm), or whose tab left the site, ends and takes the snapshot with it.
async function onNavigated(tabId, changeInfo, tab) {
  await sweep();
  const urlChanged = typeof changeInfo.url === "string";
  if (!urlChanged && typeof changeInfo.title !== "string") return undefined;
  const session = chrome.storage.session;
  const watcher = (await getWatchers(session))[tabId];
  if (watcher) {
    const verdict = judgeNavigation(watcher, { url: urlChanged ? changeInfo.url : tab?.url, title: changeInfo.title ?? tab?.title }, Date.now());
    if (!verdict.keep) return clearSession(session, tabId);
    return verdict.signal ? setCandidate(session, tabId, verdict.signal) : undefined;
  }
  if (!urlChanged) return undefined;
  const sessions = await getSessions(session);
  return sessions[tabId] && sessions[tabId].key !== bindingKey(changeInfo.url) ? clearSession(session, tabId) : undefined;
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  onNavigated(tabId, changeInfo ?? {}, tab).catch(swallow);
});

// hold.js asks at the start of every page of an Apply run whether to hold it (hold-control.js). Only a content script of this extension
// gets an answer, and one that cannot be worked out is "hold".
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isHoldMessage(message) || sender?.id !== chrome.runtime.id || !sender.tab) return false;
  answerMode(chrome, sender).then(sendResponse, () => sendResponse({ mode: "on", text: "" }));
  return true; // the answer is asynchronous
});

// The local manager's Apply button and /pair page (externally_connectable allows pages on 127.0.0.1 only; openJob checks the
// exact origin, acceptPair the exact /pair page). A pair message is only held as a pending pair for the panel to confirm.
// Any other message shape gets no answer at all.
chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
  const swept = sweep();
  if (isPairMessage(message)) {
    // the sweep finishes before the new request is written (and it only removes what it judged expired, compare-and-remove)
    swept.then(() => acceptPair(message, sender, { storage: chrome.storage.session })).then(sendResponse, () => sendResponse({ ok: false, reason: "failed" }));
    return true; // the answer is asynchronous
  }
  const isRun = isApplyRunMessage(message);
  if (!isRun && !isOpenJobMessage(message)) return false;
  (isRun ? askRun(message, sender, { chrome, now: () => Date.now() }) : openJob(message, sender, { chrome, fetch: (...args) => fetch(...args) }))
    .then(sendResponse, () => sendResponse({ ok: false, reason: "failed" }));
  return true; // the answer is asynchronous
});
