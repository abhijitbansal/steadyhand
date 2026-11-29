// watch.js: the submission watch. After Fill and attach has saved a record snapshot for a tab, that tab is watched for a
// confirmation page (submission.js). The watch lives in the session storage area (memory only, cleared when the browser
// closes), one entry per tab, and holds ids and short fixed text only: the job id, the site (the origin and, on a host that
// serves many companies, the company: site.js; no path, no query), the times, the keys of the signals the page already
// showed before the fill began (an address signal's key holds a digest of the address, never the address), the digest of the
// address a dismissed banner is snoozed at, and the candidate signal once one is seen.
// It never holds a page address, a title, page text or an answer. When the form lives in a frame, it also holds that frame's id and origin (scheme and host).
//
// A watch ends (and the tab session and the record snapshot go with it, see bindings.js clearSession) when the tab closes,
// when it goes to another site (or, on a shared host, another company), when the panel finds the tab on another job, or at
// the stored deadline, 30 minutes after the fill. The deadline is checked on every event that reaches the service worker or
// the panel; there is no alarm and no timer to wake the worker.
// Detection NEVER records. A candidate only makes the panel show "Looks submitted"; the applicant taps to record.
//
// The storage area is passed in, so this file does not touch chrome.* itself (and tests can fake the area).

import { sameSite, siteOf } from "./site.js";
import { addressDigest, isSubmissionSignal } from "./submission.js";
import { SNAPSHOTS, WATCHERS, readMap, withStorageLock, without } from "./tab-storage.js";

export { WATCHERS };
export const WATCH_MS = 30 * 60 * 1000;
export const MAX_WATCHERS = 10;

const strings = (list) => (Array.isArray(list) ? list.filter((item) => typeof item === "string") : []);

/** One stored entry in its full shape, or null when it is not a watcher at all. */
function normalised(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.job !== "string" || raw.job === "" || typeof raw.origin !== "string" || raw.origin === "") return null;
  const candidate = raw.candidate && typeof raw.candidate === "object" && typeof raw.candidate.id === "string"
    ? { id: raw.candidate.id, key: typeof raw.candidate.key === "string" && raw.candidate.key !== "" ? raw.candidate.key : raw.candidate.id, source: String(raw.candidate.source ?? ""), describe: String(raw.candidate.describe ?? "") }
    : null;
  return {
    job: raw.job, origin: raw.origin, tenant: typeof raw.tenant === "string" ? raw.tenant : "",
    startedAt: Number.isFinite(raw.startedAt) ? raw.startedAt : 0, deadline: Number.isFinite(raw.deadline) ? raw.deadline : 0,
    baseline: strings(raw.baseline), textWatch: raw.textWatch === true, ignore: strings(raw.ignore), snooze: typeof raw.snooze === "string" ? raw.snooze : "", candidate,
    // The frame the form lives in, when it is not the top one: its id and its origin (scheme and host only), so the text poll asks Chrome about THAT origin.
    ...(Number.isInteger(raw.frameId) && raw.frameId > 0 && typeof raw.frameOrigin === "string" && raw.frameOrigin !== "" ? { frameId: raw.frameId, frameOrigin: raw.frameOrigin } : {}),
  };
}

/** tabId (string) -> watcher. */
export async function getWatchers(session) {
  const stored = await readMap(session, WATCHERS);
  return Object.fromEntries(Object.entries(stored).map(([id, raw]) => [id, normalised(raw)]).filter(([, watcher]) => watcher !== null));
}

async function put(session, watchers) {
  await session.set({ [WATCHERS]: watchers });
}

/**
 * Starts (or restarts) the watch on a tab. `url` is the page the form is on (only its site is kept: origin and company),
 * `baseline` the keys of the signals that page showed before the fill began, `textWatch` whether a text baseline was taken
 * (without one the page text is not read later). Returns the watcher, or null for a job or page that cannot be watched.
 * Past MAX_WATCHERS the watches of the lowest tab ids go (never this one), and so do their record snapshots.
 */
export async function startWatch(session, tabId, { job, url, baseline, textWatch, now, frameId = 0, frameOrigin = "" }) {
  const site = siteOf(url);
  if (typeof job !== "string" || job === "" || site === null || !Number.isFinite(now)) return null;
  const inFrame = Number.isInteger(frameId) && frameId > 0 && typeof frameOrigin === "string" && frameOrigin !== "";
  const watcher = { job, origin: site.origin, tenant: site.tenant, startedAt: now, deadline: now + WATCH_MS, baseline: strings(baseline), textWatch: textWatch === true, ignore: [], snooze: "", candidate: null, ...(inFrame ? { frameId, frameOrigin } : {}) };
  await withStorageLock(async () => {
    const others = Object.keys(await getWatchers(session)).filter((id) => id !== String(tabId));
    const evicted = others.slice(0, Math.max(0, others.length - (MAX_WATCHERS - 1)));
    const all = { ...without(await getWatchers(session), tabId), [tabId]: watcher };
    for (const id of evicted) delete all[id];
    const update = { [WATCHERS]: all };
    const snapshots = await readMap(session, SNAPSHOTS);
    if (evicted.some((id) => id in snapshots)) update[SNAPSHOTS] = Object.fromEntries(Object.entries(snapshots).filter(([id]) => !evicted.includes(id)));
    await session.set(update);
  });
  return watcher;
}

export const dropWatch = (session, tabId) => withStorageLock(async () => {
  const all = await getWatchers(session);
  if (String(tabId) in all) await put(session, without(all, tabId));
});

export const isExpired = (watcher, now) => !Number.isFinite(watcher?.deadline) || now > watcher.deadline;

const skipIds = (watcher) => new Set([...watcher.baseline, ...watcher.ignore]);

/** The applicant pressed "Not now" at this very address: nothing is raised until the address changes. */
const isSnoozed = (watcher, url) => url !== undefined && typeof watcher.snooze === "string" && watcher.snooze !== "" && addressDigest(url) === watcher.snooze;

/**
 * What a tab event or a poll means for a watch: { keep: false, reason } when the watch is over (past the deadline, or the tab
 * is on another site or, on a shared host, another company), else { keep: true, signal } with the first new signal or null.
 * `url` may be undefined (a title change with no new address): the site check is then skipped and the title alone is judged.
 */
export function judgeNavigation(watcher, { url, title }, now) {
  if (isExpired(watcher, now)) return { keep: false, reason: "expired" };
  if (url !== undefined && !sameSite(siteOf(url), { origin: watcher.origin, tenant: watcher.tenant ?? "" })) return { keep: false, reason: "left-site" };
  if (isSnoozed(watcher, url)) return { keep: true, signal: null };
  return { keep: true, signal: isSubmissionSignal({ url, title }, { ignore: skipIds(watcher) }) };
}

/** Same as judgeNavigation for the page text read by the panel (it never judges the address from here; `url` is only for the snooze). */
export const judgeText = (watcher, text, url) => (isSnoozed(watcher, url) ? null : isSubmissionSignal({ text }, { ignore: skipIds(watcher) }));

/** Records the first signal seen (id, source and the fixed description only). False when there is no watch, or it already has one. */
export async function setCandidate(session, tabId, signal) {
  if (!signal || typeof signal.id !== "string" || signal.id === "") return false;
  return withStorageLock(async () => {
    const all = await getWatchers(session);
    const watcher = all[tabId];
    if (!watcher || watcher.candidate) return false;
    await put(session, { ...all, [tabId]: { ...watcher, candidate: { id: signal.id, key: typeof signal.key === "string" && signal.key !== "" ? signal.key : signal.id, source: String(signal.source ?? ""), describe: String(signal.describe ?? "") } } });
    return true;
  });
}

/**
 * "Not now": clears the candidate and remembers its key AND the keys of every other signal the page shows right now
 * (`keys`: address, title and text where it was read), so a page with several signals stays quiet. `snooze` is the digest of
 * the address the applicant was looking at: nothing is raised at that address again. The watch goes on.
 */
export const dismissCandidate = (session, tabId, { keys = [], snooze = "" } = {}) => withStorageLock(async () => {
  const all = await getWatchers(session);
  const watcher = all[tabId];
  if (!watcher?.candidate) return;
  const ignore = [...new Set([...watcher.ignore, watcher.candidate.key, ...strings(keys)])];
  await put(session, { ...all, [tabId]: { ...watcher, candidate: null, ignore, snooze: typeof snooze === "string" ? snooze : "" } });
});
