// hold-control.js: puts hold.js on the pages of an Apply run, knows which tab is the run's, and says whether the hold is really on.
//
// The panel arms it before Claude starts (the applicant's press gave access to the form's site), so the script is there before the page's own
// scripts run. One run at a time, stored in chrome.storage.session under HOLD_RUN: { runKey, origins, url, tabsBefore, tabId, extra, mode, text }.
// It holds ids, addresses and one fixed sentence, never an answer.
//
// Tabs: one that was open before the start is left alone (the applicant may be using the same site). The first new tab whose top page is on
// the form's site is the run's. Any later new tab is held too and never opened: Claude may act only in the run's own tab, and the
// manager's hook refuses the others by number.
//
// checkHold is what the manager's permission rests on, so it answers ok only when it KNOWS: a frame Chrome will not let the extension read
// gives no result at all, which is why every frame names the large iframes it shows and each of those must have answered as well.
//
// The functions passed to executeScript are serialised by Chrome and re-created in the page: they use nothing from this module.

import { isLinkedInUrl } from "./match.js";
import { originPattern } from "./page.js";
import { plain, withStorageLock } from "./tab-storage.js";

export const HOLD_RUN = "holdRun";
export const HOLD_SCRIPT = "jf-hold";
const HOLD_MESSAGE = "jf-hold-mode";
const HELD_TAB_TEXT = "Claude is working in another tab. Nothing can be sent from this one until it is done.";
const FREE = Object.freeze({ mode: "off", text: "" });

export const isHoldMessage = (message) => plain(message).type === HOLD_MESSAGE;

const readRun = async (chrome) => (await chrome.storage.session.get(HOLD_RUN))?.[HOLD_RUN] ?? null;
const writeRun = (chrome, run) => chrome.storage.session.set({ [HOLD_RUN]: run });
/** The run the hold is for, or null. */
export const holdRun = readRun;

const originOf = (url) => {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
};

const hostOf = (origin) => {
  try {
    return new URL(origin).hostname;
  } catch {
    return "a part of the page with no address";
  }
};

async function unregister(chrome) {
  const found = await chrome.scripting.getRegisteredContentScripts({ ids: [HOLD_SCRIPT] });
  if (found.length > 0) await chrome.scripting.unregisterContentScripts({ ids: [HOLD_SCRIPT] });
}

function patternsFor(origins) {
  if (!Array.isArray(origins) || origins.length === 0 || origins.some(isLinkedInUrl)) return null;
  try {
    return [...new Set(origins.map(originPattern))];
  } catch {
    return null; // this computer's own address, or no web page
  }
}

/** Puts the hold on `origins` before the run's tab exists. Access is asked for in the applicant's press, before this; here it is only checked. */
export async function armHold(chrome, { runKey, origins, url }) {
  const matches = patternsFor(origins);
  if (!matches) return { ok: false, reason: "bad-site" };
  if ((await chrome.permissions.contains({ origins: matches })) !== true) return { ok: false, reason: "no-access" };
  const tabsBefore = (await chrome.tabs.query({})).map((tab) => tab.id);
  return withStorageLock(async () => {
    try {
      await unregister(chrome);
      await writeRun(chrome, { runKey, origins, url, tabsBefore, tabId: null, extra: [], mode: "on", text: "" }); // before the script: a page that asks must find the run
      await chrome.scripting.registerContentScripts([{ id: HOLD_SCRIPT, js: ["src/hold.js"], matches, allFrames: true, runAt: "document_start", persistAcrossSessions: false, matchOriginAsFallback: true }]);
      return { ok: true };
    } catch {
      await chrome.storage.session.remove(HOLD_RUN);
      return { ok: false, reason: "failed" };
    }
  });
}

/** Holds one more site, for a form embedded from there: the applicant's press gave access to it. The page that is open gets the script now. */
export async function addHeldSite(chrome, origin) {
  const run = await readRun(chrome);
  if (!run) return { ok: false, reason: "no-run" };
  const added = patternsFor([origin]);
  if (!added) return { ok: false, reason: "bad-site" };
  if ((await chrome.permissions.contains({ origins: added })) !== true) return { ok: false, reason: "no-access" };
  return withStorageLock(async () => {
    const now = await readRun(chrome);
    if (!now) return { ok: false, reason: "no-run" };
    const origins = [...new Set([...now.origins, origin])];
    try {
      await chrome.scripting.updateContentScripts([{ id: HOLD_SCRIPT, matches: patternsFor(origins) }]);
      await writeRun(chrome, { ...now, origins });
      if (now.tabId !== null) await chrome.scripting.executeScript({ target: { tabId: now.tabId, allFrames: true }, files: ["src/hold.js"] }); // one that is there already stays
      return { ok: true };
    } catch {
      return { ok: false, reason: "failed" };
    }
  });
}

/** What the page in `sender` is told: { mode, text }. The first new tab on the form's site becomes the run's here. */
export const answerMode = (chrome, sender) => withStorageLock(async () => {
  const run = await readRun(chrome);
  if (!run) {
    await unregister(chrome);
    return FREE;
  }
  const tabId = sender?.tab?.id;
  if (run.tabsBefore.includes(tabId)) return FREE;
  if (tabId === run.tabId) return { mode: run.mode, text: run.text };
  const isTopOnSite = sender.frameId === 0 && run.origins.includes(originOf(sender.url));
  if (run.tabId === null && isTopOnSite) {
    await writeRun(chrome, { ...run, tabId });
    return { mode: run.mode, text: run.text };
  }
  if (run.tabId !== null && !run.extra.includes(tabId)) await writeRun(chrome, { ...run, extra: [...run.extra, tabId] });
  return { mode: "on", text: run.tabId === null ? "" : HELD_TAB_TEXT };
});

const inTab = (chrome, tabId, func, args = []) => chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func, args });
const tellMode = (chrome, tabId, mode, text) => inTab(chrome, tabId, (to, line) => { globalThis.__jf?.hold?.set(to, line); return true; }, [mode, text]);

/** "person" opens the run's tab for the applicant; anything else holds it. The caller has paused the run first, and holds before it goes on. */
export async function setHold(chrome, mode, text) {
  const next = mode === "person" ? "person" : "on";
  const tabId = await withStorageLock(async () => {
    const run = await readRun(chrome);
    if (!run) return null;
    await writeRun(chrome, { ...run, mode: next, text });
    return run.tabId;
  });
  if (tabId === null) return;
  try {
    await tellMode(chrome, tabId, next, text);
  } catch (error) {
    if (next !== "person") throw error; // another site, which the extension may not touch: nothing there is held, and the form's page asks for its mode when it loads
  }
}

/** Gives the frame that holds the form its sorted questions: [{ label, widget, held }] of the scan named `scan`. */
export async function protectForm(chrome, frameId, scan, questions) {
  const run = await readRun(chrome);
  if (!run || run.tabId === null) throw new Error("no run's tab");
  const [answer] = await chrome.scripting.executeScript({
    target: { tabId: run.tabId, frameIds: [frameId] },
    func: (name, list) => { globalThis.__jf?.hold?.protect(name, list); return !!globalThis.__jf?.hold; },
    args: [scan, questions],
  });
  if (answer?.result !== true) throw new Error("the page is not held");
}

/** Every reachable frame's own report: [{ frameId, origin, hold: null | report }]. */
async function readFrames(chrome, tabId) {
  const results = await inTab(chrome, tabId, () => ({ origin: location.origin, hold: globalThis.__jf?.hold?.report() ?? null }));
  return results.filter((one) => one?.result).map(({ frameId, result }) => ({ frameId, ...result }));
}

/** The site of an embedded form that has no hold yet, or undefined. */
function missingOf(held) {
  const covered = new Set(held.map((frame) => frame.origin));
  return held.flatMap((frame) => frame.hold.frames).find((origin) => !covered.has(origin));
}

/** The same for the run's tab while the applicant has it: { host, origin } or null. */
export async function missingFrame(chrome) {
  const run = await readRun(chrome);
  const origin = missingOf((await readFrames(chrome, run.tabId)).filter((frame) => frame.hold));
  return origin === undefined ? null : { host: hostOf(origin), origin };
}

function judgeFrames(frames) {
  const no = (reason, extra = {}) => ({ ok: false, reason, ...extra });
  const held = frames.filter((frame) => frame.hold);
  if (!held.some((frame) => frame.frameId === 0)) return no("not-held");
  if (held.some((frame) => frame.hold.mode !== "on")) return no("open");
  const missing = missingOf(held);
  if (missing !== undefined) return no("frame", { host: hostOf(missing), origin: missing });
  const scanned = held.filter((frame) => frame.hold.scan !== "");
  if (scanned.length > 1 || held.some((frame) => frame.hold.unsorted > 0)) return no("unsorted");
  const form = scanned[0] ?? held.find((frame) => frame.frameId === 0);
  return { ok: true, scan: form.hold.scan, frameId: form.frameId, changed: form.hold.changed };
}

/**
 * Is the run's tab held, in every frame that matters? { ok: true, tabId, scan, frameId, changed } or { ok: false, reason, tabId?, host? }:
 * no-run, no-tab, tab-closed, left-site, not-held, open, frame (an embedded site without the hold: `host`), unsorted (the form
 * changed since it was sorted). `scan` is "" until the form was sorted; the manager lets Claude act only on the scan it knows.
 */
export async function checkHold(chrome) {
  const run = await readRun(chrome);
  if (!run) return { ok: false, reason: "no-run" };
  if (run.tabId === null) return { ok: false, reason: "no-tab" };
  let tab;
  try {
    tab = await chrome.tabs.get(run.tabId);
  } catch {
    return { ok: false, reason: "tab-closed", tabId: run.tabId };
  }
  if (!run.origins.includes(originOf(tab.url))) return { ok: false, reason: "left-site", tabId: run.tabId };
  try {
    return { tabId: run.tabId, ...judgeFrames(await readFrames(chrome, run.tabId)) };
  } catch {
    return { ok: false, reason: "not-held", tabId: run.tabId };
  }
}

/** The end of a run: every page is free again. The caller has made sure Claude is gone. */
export async function dropHold(chrome) {
  const run = await withStorageLock(async () => {
    const now = await readRun(chrome);
    await unregister(chrome);
    await chrome.storage.session.remove(HOLD_RUN);
    return now;
  });
  for (const tabId of run ? [run.tabId, ...run.extra].filter((id) => id !== null) : []) {
    try {
      await tellMode(chrome, tabId, "off", "");
    } catch {
      // the tab is closed, or shows a page the extension may not read: there is nothing to free
    }
  }
}
