// tab-storage.js: what bindings.js and watch.js share to keep the per-tab maps in a storage area (chrome.storage.session or
// local): the key names, two small helpers, and ONE queue for every read-modify-write.
//
// Why a queue: each map (tabSessions, recordSnapshots, submitWatch ...) is written whole after a read. The service worker
// and the side panel are separate scripts that write the same maps, and two writes that overlap lose one of them (the worker
// clears a closed tab's flags from a stale read and deletes another tab's brand-new watch or snapshot). withStorageLock runs
// the read, the change and the write as one step: Web Locks (navigator.locks) when the browser has them, which serialises
// across the worker and the panel, and always an in-process queue, which orders the steps of one script (and is the whole
// answer in a browser or a test without Web Locks).
//
// Rule for callers: a function that takes the lock must not call another function that takes it (the inner one would wait for
// the outer one for ever). The locked functions here call only the plain readers.

export const BINDINGS = "urlBindings";
export const SESSIONS = "tabSessions";
export const AUTO_SCAN = "autoScan";
export const SNAPSHOTS = "recordSnapshots";
export const WATCHERS = "submitWatch";
export const FORM_PLANS = "formPlans";
export const APPLY_ASK = "applyAsk";

const LOCK_NAME = "jf-tab-storage";

export const plain = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {});
export const without = (map, tabId) => Object.fromEntries(Object.entries(map).filter(([id]) => id !== String(tabId)));
export const readMap = async (area, name) => plain((await area.get(name))?.[name]);

let queue = Promise.resolve();

/** Runs `task` alone: after every task queued before it, and (with Web Locks) after every other script's. Resolves with the task's result. */
export function withStorageLock(task) {
  const locks = globalThis.navigator?.locks;
  const run = typeof locks?.request === "function" ? () => locks.request(LOCK_NAME, task) : task;
  const result = queue.then(run, run);
  queue = result.then(() => undefined, () => undefined);
  return result;
}
