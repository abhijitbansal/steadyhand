// bindings.js: the only things the extension remembers. Both live behind a storage-area argument so tests can fake it.
//   urlBindings (chrome.storage.local):  bindingKey -> job id, the applicant's manual "this page is job X" picks
//   tabSessions (chrome.storage.session): tabId -> { key, state }, set when a fill or record started on that tab
//   autoScan    (chrome.storage.session): tabId -> true, set on a tab the local manager's Apply button opened; the panel
//                                        scans it once (never fills) and the flag is then used up
//   applyAsk    (chrome.storage.session): { job, tabId, windowId, at }, the one job "Apply with Claude" was pressed for on the
//                                        manager's job page; the panel of that window takes it and shows its Start
//   recordSnapshots (chrome.storage.session): tabId -> the record rows at the end of "Fill and attach" (see below)
//   submitWatch (chrome.storage.session): tabId -> the submission watch of that tab (watch.js); ids and times only
// The flags and picks hold ids and URLs only. The one exception is the record snapshot above: field labels and answer
// values (identifiers redacted, pay and copy-only answers replaced by a placeholder by the caller, pay answers again here,
// size capped), in session storage only.
// Every change below is a read, a change and a write of one whole map, run alone through withStorageLock (tab-storage.js):
// the service worker and the panel write the same maps, and two overlapping writes would lose one of them.
// No token is ever written here (the token and server URL are in settings.js).

import { snapshotRows } from "./record.js";
import { APPLY_ASK, AUTO_SCAN, BINDINGS, FORM_PLANS, SESSIONS, SNAPSHOTS, WATCHERS, readMap, withStorageLock, without } from "./tab-storage.js";
import { getWatchers, isExpired } from "./watch.js";

export const MAX_BINDINGS = 200;
/** Mirror MAX_RECORD_ROWS in local/lib/ext-input.ts (safety.test.js fails when they drift). */
export const MAX_SNAPSHOT_ROWS = 500;
const MAX_DROPPED_LABELS = 20;
export const MAX_SNAPSHOT_BYTES = 256 * 1024; // chrome.storage.session holds 10 MB in all
export const MAX_SNAPSHOTS = 10;
const byteLength = (value) => new TextEncoder().encode(JSON.stringify(value)).length;

export const getBindings = (local) => readMap(local, BINDINGS);

/** Newest last; past MAX_BINDINGS the oldest picks are dropped. Re-binding a key moves it to the end. */
export function setBinding(local, key, jobId) {
  if (typeof key !== "string" || key === "" || typeof jobId !== "string" || jobId === "") return Promise.resolve();
  return withStorageLock(async () => {
    const current = await getBindings(local);
    delete current[key];
    const entries = [...Object.entries(current), [key, jobId]].slice(-MAX_BINDINGS);
    await local.set({ [BINDINGS]: Object.fromEntries(entries) });
  });
}

export const getSessions = (session) => readMap(session, SESSIONS);

export const markSession = (session, tabId, key, state) => withStorageLock(async () => {
  const current = await getSessions(session);
  await session.set({ [SESSIONS]: { ...current, [tabId]: { key, state } } });
});

const getAutoScans = (session) => readMap(session, AUTO_SCAN);

export const markAutoScan = (session, tabId) => withStorageLock(async () => {
  const current = await getAutoScans(session);
  await session.set({ [AUTO_SCAN]: { ...current, [tabId]: true } });
});

export async function hasAutoScan(session, tabId) {
  return tabId in (await getAutoScans(session));
}

/** True the first time for a flagged tab, false afterwards: the panel auto-scans a tab once. */
export const takeAutoScan = (session, tabId) => withStorageLock(async () => {
  const current = await getAutoScans(session);
  if (!(tabId in current)) return false;
  delete current[tabId];
  await session.set({ [AUTO_SCAN]: current });
  return true;
});

/** How long a start pressed on the job page waits for the panel to be opened. */
export const APPLY_ASK_TTL_MS = 10 * 60_000;

export const putApplyAsk = (session, { job, tabId, windowId, at }) => withStorageLock(() => session.set({ [APPLY_ASK]: { job, tabId, windowId, at } }));

const isAskOf = (ask, windowId) => typeof ask.job === "string" && ask.windowId === windowId;

export const hasApplyAsk = async (session, windowId) => isAskOf(await readMap(session, APPLY_ASK), windowId);

/** The waiting start of this window, once: read and removed. An old one goes unused; another window's stays for its own panel. */
export const takeApplyAsk = (session, windowId, now) => withStorageLock(async () => {
  const ask = await readMap(session, APPLY_ASK);
  const old = Object.keys(ask).length > 0 && !(now - ask.at >= 0 && now - ask.at <= APPLY_ASK_TTL_MS);
  if (!old && !isAskOf(ask, windowId)) return null;
  await session.remove(APPLY_ASK);
  return old ? null : ask;
});

/** Calls `onChange()` when a start was pressed on the job page while the panel is open. */
export const watchApplyAsk = (session, onChange) => session.onChanged?.addListener((changes) => { if (changes && APPLY_ASK in changes) onChange(); });

const getSnapshots = (session) => readMap(session, SNAPSHOTS);

/** The snapshot with its first `count` rows, and a note of how many (and which) rows did not fit when some did not. */
function withRows(base, prepared, count) {
  const lost = prepared.slice(count);
  const labels = [...new Set(lost.map((row) => String(row?.label ?? "").slice(0, 80)).filter(Boolean))].slice(0, MAX_DROPPED_LABELS);
  return { ...base, rows: prepared.slice(0, count), ...(lost.length > 0 ? { dropped: { count: lost.length, labels } } : {}) };
}

/**
 * The end of "Fill and attach", kept for the record step (the form is gone once the applicant submits). It is the one
 * place the extension keeps answer values, so it is kept small and plain: record.js redacted the identifiers. Two layers
 * mask answers. The caller (attach-actions.js) runs snapshotRows with the fill plan, which withholds pay answers AND
 * copy-only answers (it knows the plan). This function runs snapshotRows again WITHOUT a plan, which withholds pay answers
 * by label and bank key only (so a caller that forgot cannot store one), and cannot know which other rows are copy-only:
 * a copy-only answer under an innocent label is protected by the caller's pass alone. Each value is capped at the live record's
 * limit (a value that may be cut is marked `shortened`), the snapshot keeps at most MAX_SNAPSHOT_ROWS rows and stays under
 * MAX_SNAPSHOT_BYTES (rows are dropped from the end; the snapshot then says how many and which, in `dropped`) and only the
 * MAX_SNAPSHOTS newest tabs are kept (tab ids rise through a browser session, so the lowest ids go first; a tab whose
 * snapshot is pushed out loses its submission watch too, which would have nothing to record). It lives in
 * chrome.storage.session (memory only, cleared when the browser closes, never read by a page) and goes with the tab's
 * other flags. A failed write rejects: the caller says so.
 */
export function saveRecordSnapshot(session, tabId, snapshot) {
  if (!snapshot || typeof snapshot.job !== "string" || snapshot.job === "") return Promise.resolve();
  const prepared = snapshotRows(Array.isArray(snapshot.rows) ? snapshot.rows : [], []);
  const base = {
    job: snapshot.job,
    tabUrl: String(snapshot.tabUrl ?? ""),
    how: String(snapshot.how ?? "").slice(0, 20),
    ats: String(snapshot.ats ?? ""),
    filledLabels: (Array.isArray(snapshot.filledLabels) ? snapshot.filledLabels : []).filter((l) => typeof l === "string"),
    uploadedNames: (Array.isArray(snapshot.uploadedNames) ? snapshot.uploadedNames : []).filter((n) => typeof n === "string"),
    // An Apply run filled this tab (apply-run-record.js): its rows carry their page, and `hidden` names the questions whose answer is never kept.
    ...(snapshot.run ? { run: { hidden: (Array.isArray(snapshot.run.hidden) ? snapshot.run.hidden : []).filter((n) => typeof n === "string") } } : {}),
  };
  let count = Math.min(prepared.length, MAX_SNAPSHOT_ROWS);
  let kept = withRows(base, prepared, count);
  while (count > 0 && byteLength(kept) > MAX_SNAPSHOT_BYTES) {
    count -= 1;
    kept = withRows(base, prepared, count);
  }
  return withStorageLock(async () => {
    const all = { ...(await getSnapshots(session)), [tabId]: kept };
    const others = Object.keys(all).filter((id) => id !== String(tabId)); // the snapshot being saved is never the one pushed out
    const evicted = others.slice(0, Math.max(0, others.length - (MAX_SNAPSHOTS - 1)));
    for (const id of evicted) delete all[id];
    const update = { [SNAPSHOTS]: all };
    const watchers = await getWatchers(session);
    if (evicted.some((id) => id in watchers)) update[WATCHERS] = Object.fromEntries(Object.entries(watchers).filter(([id]) => !evicted.includes(id)));
    await session.set(update);
  });
}

export const MAX_FORM_PLANS = 10;
export const MAX_PLANNED_FIELDS = 200; // 150 fields and 20 file slots are the most the manager takes
export const MAX_REPORT_ROWS = 200;
const MAX_REPORT_TEXT = 600;
const text = (value, max) => String(value ?? "").slice(0, max);

/** The report as it is kept: the plan's rows with their outcome in words, every text capped. A value is never in it (form-plan-rows.js reportRows). */
function keptReport(report) {
  if (!report || !Array.isArray(report.rows)) return null;
  const rows = report.rows.slice(0, MAX_REPORT_ROWS).filter((row) => row && typeof row.id === "string").map((row) => ({
    id: text(row.id, 100), label: text(row.label, MAX_REPORT_TEXT), plan: text(row.plan, 20), source: row.source === null || row.source === undefined ? null : text(row.source, 20),
    reason: text(row.reason, MAX_REPORT_TEXT), outcome: text(row.outcome, 20), why: text(row.why, MAX_REPORT_TEXT), needed: row.needed === true,
  }));
  return { rows };
}

/**
 * Plan with Claude, kept for the tab so the report survives a panel reopen: which plan ({ job, n }), the page it was made for, the inventory the
 * panel sent (id, label and widget of each field, the file inputs too: form-plan-rows.js compares the page with it), the labels of what the plans left to the applicant, and the report of the last
 * Fill with plan. Never the executable plan, which carries bank values, nor an answer or a draft: the manager keeps those and the panel asks again.
 * Session storage only; the newest MAX_FORM_PLANS tabs are kept. A tab that closes, or whose record is made, drops it (dropUpdate).
 */
export function saveFormPlan(session, tabId, entry) {
  const n = entry?.n;
  if (!entry || typeof entry.job !== "string" || entry.job === "" || !Number.isInteger(n) || n < 1) return Promise.resolve();
  const kept = {
    job: entry.job, n, url: text(entry.url, 2000),
    planned: (Array.isArray(entry.planned) ? entry.planned : []).slice(0, MAX_PLANNED_FIELDS).filter((f) => f && typeof f.id === "string").map((f) => ({ id: text(f.id, 100), label: text(f.label, 1000), widget: text(f.widget, 30) })),
    left: (Array.isArray(entry.left) ? entry.left : []).slice(-MAX_PLANNED_FIELDS).filter((one) => one && typeof one.label === "string").map((one) => ({ label: text(one.label, 1000), widget: text(one.widget, 30), action: one.action === "copy" ? "copy" : "yours", key: typeof one.key === "string" ? text(one.key, 200) : null })),
    report: keptReport(entry.report),
  };
  return withStorageLock(async () => {
    const all = await readMap(session, FORM_PLANS);
    const others = Object.keys(all).filter((id) => id !== String(tabId));
    const evicted = others.slice(0, Math.max(0, others.length - (MAX_FORM_PLANS - 1)));
    for (const id of evicted) delete all[id];
    await session.set({ [FORM_PLANS]: { ...all, [tabId]: kept } });
  });
}

export async function getFormPlan(session, tabId) {
  return (await readMap(session, FORM_PLANS))[tabId] ?? null;
}

/** Forget one tab's plan entry (the manager no longer has the plan). */
export const dropFormPlan = (session, tabId) => withStorageLock(async () => {
  const all = await readMap(session, FORM_PLANS);
  if (!Object.hasOwn(all, String(tabId))) return;
  await session.set({ [FORM_PLANS]: Object.fromEntries(Object.entries(all).filter(([id]) => id !== String(tabId))) });
});

/** Forget one tab's snapshot (a new run starts on it, or its record is made). */
export const dropRecordSnapshot = (session, tabId) => withStorageLock(async () => {
  const all = await getSnapshots(session);
  if (!(tabId in all)) return;
  await session.set({ [SNAPSHOTS]: without(all, tabId) });
});

export async function getRecordSnapshot(session, tabId) {
  return (await getSnapshots(session))[tabId] ?? null;
}

/**
 * What has to be written to drop these tabs' snapshots and watches (and, with `flags`, their fill/record and auto-scan flags
 * too): only the maps that hold one of them, each whole and without them.
 */
async function dropUpdate(session, tabIds, { flags }) {
  const gone = new Set(tabIds.map(String));
  const maps = {
    [WATCHERS]: await getWatchers(session),
    [SNAPSHOTS]: await getSnapshots(session),
    ...(flags ? { [SESSIONS]: await getSessions(session), [AUTO_SCAN]: await getAutoScans(session), [FORM_PLANS]: await readMap(session, FORM_PLANS) } : {}),
  };
  const update = {};
  for (const [name, map] of Object.entries(maps)) {
    if (Object.keys(map).some((id) => gone.has(id))) update[name] = Object.fromEntries(Object.entries(map).filter(([id]) => !gone.has(id)));
  }
  return update;
}

const apply = async (session, update) => {
  if (Object.keys(update).length > 0) await session.set(update);
};

/**
 * Ends the submission watch of a tab and drops its record snapshot, leaving the other flags of the tab alone (a new scan or
 * fill starts over; the panel found the tab on another job). Nothing to do when neither exists.
 */
export const endWatch = (session, tabId) => withStorageLock(async () => apply(session, await dropUpdate(session, [tabId], { flags: false })));

/**
 * A closed or reused tab leaves no flag behind: the fill/record flag, the auto-scan flag, the record snapshot and the
 * submission watch (watch.js) go. An ended watch always takes the snapshot with it.
 */
export const clearSession = (session, tabId) => withStorageLock(async () => apply(session, await dropUpdate(session, [tabId], { flags: true })));

/**
 * Clears every watch past its deadline together with its snapshot and flags, whichever tab it belongs to. The worker runs it
 * when it starts and on every event it handles, the panel on every read of the watches, so an expired watch and the answers
 * it guards do not wait for their own tab to do something. Returns the tab ids it cleared.
 */
export const sweepExpired = (session, now) => withStorageLock(async () => {
  const expired = Object.entries(await getWatchers(session)).filter(([, watcher]) => isExpired(watcher, now)).map(([id]) => id);
  await apply(session, await dropUpdate(session, expired, { flags: true }));
  return expired.map(Number);
});
