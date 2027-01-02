// fill-actions.js: scan, fill, overwrite and copy. Runs only on a click. A copied answer is fetched at the moment of the
// Copy click, handed to the clipboard and dropped: it is never stored, cached, rendered or logged. (Fill and attach keeps
// one thing that does hold answer values: the record snapshot of attach-actions.js and bindings.js, which never holds a
// pay or copy-only answer.)

import { ApiError } from "./api.js";
import { endWatch, markSession } from "./bindings.js";
import { countFormFields, listEmbeddedFrames, pickFormFrame } from "./frames.js";
import { PageAccessError, createPage, isPermissionError, originPattern } from "./page.js";
import { onRunTab } from "./apply-run-flow.js";
import { isLinkedInUrl } from "./match.js";
import { fieldKeys, planAts, planFields } from "./record-flow.js";
import { plannedAnswerHeld } from "./record.js";
import { TabChanged, assertCurrent, isCurrent, setNotice, takeSnapshot } from "./snapshot.js";

const GESTURE = /user gesture/i;

/** Shown where a write was refused on a LinkedIn page (Fill, Overwrite, Fill and attach). The page scripts refuse as well. */
export const LINKEDIN_TEXT = "This is a LinkedIn page, so nothing is filled or attached here. Use the job's Apply button to open the company's own application page.";

/** Shown when the page sent a submit event while answers were going in: press.js cancelled it. */
export const SUBMIT_STOPPED = "The page tried to send the form while it was being filled. The extension stopped that. Check the page before you go on.";

export const READ_BACK_DELAY_MS = 300;
const READ_BACK_ATTEMPTS = 2;
const FILL_CHANGED = "The tab changed. Nothing was filled.";
const SCAN_CHANGED = "The tab changed. The scan was discarded.";
const VERIFY_CHANGED = "The tab changed before the read-back finished. Check the filled fields yourself.";
const VERIFY_FAILED = "The fields were filled, but the read-back could not verify them. Check them yourself.";

/** The part of a failure message after "<what>: ": fixed and value-free, safe to show. */
export function failureDetail(error) {
  if (error instanceof ApiError) {
    if (error.kind !== "http") return "jf local did not answer.";
    return typeof error.body?.error === "string" ? error.body.error : `status ${error.status}`;
  }
  if (error instanceof PageAccessError) return error.message;
  if (error instanceof Error && GESTURE.test(error.message)) return "Chrome needs a fresh click to ask for access. Click the button again.";
  return "the extension could not read this page.";
}

/** Fixed, value-free messages for failures the applicant can act on. */
export const describeFailure = (error, what) => `${what}: ${failureDetail(error)}`;

/** Remember which fields the extension wrote (by a name that survives a rescan); a later record treats only those as its own. */
export function markWritten(fill, ids) {
  const keys = fieldKeys(fill.plan, fill.fields);
  for (const id of ids) if (keys.has(id)) fill.written.add(keys.get(id));
}

export function createFillActions(app) {
  const { state, deps } = app;
  // Work that does not start at a click (outlines, read-back) must not ask for a permission: it has no user gesture.
  // The page object of the frame the last scan chose (state.fill.frameId; 0 is the top frame). opts.frameId overrides it.
  const pageFor = (snap, opts) => createPage(deps.chrome, { id: snap.tabId, url: snap.url }, { frameId: snap.fill.frameId, ...opts });
  const render = (snap) => { if (isCurrent(app, snap)) { app.rerender("fill"); app.rerender("tabs"); } };

  /** Outline the fields the applicant must handle (copy, suggest, manual). A courtesy: a failure here never fails the action. */
  async function flagFields(snap, plan) {
    if (isLinkedInUrl(snap.url)) return; // a LinkedIn page is read-only: the panel's list is the only outline
    try {
      await assertCurrent(app, snap, "", { live: true });
      const items = plan.filter((item) => item.action !== "fill").map(({ id, action }) => ({ id, action }));
      await pageFor(snap, { requestAccess: false }).highlight(items);
    } catch {
      // the page may have gone away or refuse the style; the panel's own list still shows every field
    }
  }

  /** Remove the outlines from a tab the applicant has left (in the form frame the scan chose, when it was not the top one). Best effort, no permission prompt (this is not a click). */
  async function clearHighlightsOn(tab, frameId = 0) {
    try {
      await createPage(deps.chrome, { id: tab.id, url: tab.url }, { requestAccess: false, frameId }).clearHighlights();
    } catch {
      // the tab may be gone or no longer accessible; nothing else to do
    }
  }

  const readable = async (pattern) => {
    try {
      return (await deps.chrome.permissions.contains({ origins: [pattern] })) === true;
    } catch {
      return false;
    }
  };

  /** The candidate iframes of the tab's top frame, or null when the top frame cannot be read yet (nothing is requested here). Never on a LinkedIn page. */
  async function listCandidates(snap) {
    if (isLinkedInUrl(snap.url)) return [];
    try {
      return await listEmbeddedFrames(deps.chrome, snap.tabId);
    } catch {
      return null;
    }
  }

  const patternOf = (frame) => {
    try {
      return originPattern(frame.origin);
    } catch {
      return null; // an address the extension never reads (the manager's own, a non-web scheme)
    }
  };

  /** Asks Chrome, in ONE request, for every known-ATS candidate origin that is not readable yet. A refusal or an error only leaves them for the Allow button. */
  async function requestKnown(candidates) {
    const known = candidates.filter((frame) => frame.known).map(patternOf).filter((pattern) => pattern !== null);
    const closed = (await Promise.all(known.map(async (pattern) => ((await readable(pattern)) ? null : pattern)))).filter((pattern) => pattern !== null);
    if (closed.length === 0) return;
    await deps.chrome.permissions.request({ origins: [...new Set(closed)] }).catch(() => false);
  }

  /**
   * Finds the frame the application form lives in and records it on the fill state (frameId, frameOrigin, embedded); every scan starts over.
   * Candidate iframes come from frames.js (large, visible, https, not LinkedIn) and are the only frames that may be the form. In a click
   * (`request`; the automatic rescan has no click and never asks) the known ATS origins among them are requested from Chrome in ONE call,
   * the first thing after the top frame was secured (openForm), before any other await that could spend the click's activation.
   * A large frame on any other host is never requested: it is listed in `embedded` for the Allow button.
   * Chrome skips a frame nobody granted, so only readable frames are counted. A failure here leaves the top frame as the form frame: the scan
   * then reads the page as it always did. Never on a LinkedIn page.
   */
  async function locateForm(snap, { request }) {
    const fill = snap.fill;
    Object.assign(fill, { frameId: 0, frameOrigin: "", embedded: [] });
    if (isLinkedInUrl(snap.url)) return;
    const candidates = await listCandidates(snap);
    if (candidates === null) return;
    if (request) await requestKnown(candidates);
    let anyReadable = false;
    for (const frame of candidates) {
      const pattern = patternOf(frame);
      if (pattern === null) continue;
      if (await readable(pattern)) anyReadable = true;
      else fill.embedded.push({ origin: frame.origin, host: frame.host });
    }
    if (!anyReadable) return;
    try {
      const counts = await countFormFields(deps.chrome, snap.tabId);
      fill.frameId = pickFormFrame(counts, candidates.map((frame) => frame.origin));
      fill.frameOrigin = fill.frameId === 0 ? "" : counts.find((entry) => entry.frameId === fill.frameId)?.origin ?? "";
    } catch {
      // the frames could not be read: the top frame stays the form frame
    }
  }

  /**
   * First thing in a click that works on the form: secures access to the tab's top frame (the permission request stays next to the click),
   * finds the form frame and returns the page object for it, ready to use (its page files are in). The list of candidate frames can only be
   * read once the top frame is: when the top frame needs a prompt, the frames' request follows it (and, if Chrome refuses it for a spent
   * click, the Allow button is there at once); when it does not, the frames' request is the first prompt, a single call for every known host.
   */
  async function openForm(snap, { auto = false } = {}) {
    const opts = auto ? { requestAccess: false } : undefined;
    const top = pageFor(snap, { ...opts, frameId: 0 });
    await top.ensure();
    await locateForm(snap, { request: !auto });
    if (snap.fill.frameId === 0) return top;
    const page = pageFor(snap, opts);
    await page.ensure();
    return page;
  }

  /**
   * The Allow <host> button: the applicant names a frame the page embeds from a site that is not on the ATS list. The request is the
   * click's own and the host must be one the last scan listed (never an address from anywhere else); a grant scans again.
   */
  async function allowFrame(origin) {
    const frame = state.fill.embedded.find((entry) => entry.origin === origin);
    if (!frame || state.fill.busy || !state.match || !state.tab) return;
    let granted = false;
    try {
      granted = (await deps.chrome.permissions.request({ origins: [originPattern(frame.origin)] })) === true;
    } catch (error) {
      state.fill.error = describeFailure(error, "Allow failed");
      return app.rerender("fill");
    }
    if (!granted) {
      state.fill.error = `Access to ${frame.host} was not granted, so the extension cannot read the form. Press Allow ${frame.host} and accept when Chrome asks.`;
      return app.rerender("fill");
    }
    await scan();
  }

  /**
   * `auto` is the scan the panel starts by itself when the applicant returns to a tab it had scanned (panel-app.js rescanIfDue). It is
   * the same read-only scan, except that it never asks for access (there is no click to ask on), leaves a running submission watch
   * alone (it is not the applicant starting over), and says nothing when it is refused or when the applicant has already moved on.
   */
  async function scan({ auto = false } = {}) {
    if (!state.match || !state.tab || state.fill.busy || onRunTab(state)) return; // a second scan would number the run's questions anew
    const snap = takeSnapshot(app);
    const fill = snap.fill;
    fill.scanTried = true;
    fill.rescanDue = false;
    fill.busy = true;
    fill.error = "";
    state.notice = null;
    app.rerender("job");
    app.rerender("fill");
    try {
      const page = await openForm(snap, { auto }); // first: the permission requests must stay next to the click
      if (!auto) await endWatch(deps.chrome.storage.session, snap.tabId).catch(() => undefined); // a new scan starts over: an older watch and its answers are not this page's
      const fields = await page.scan();
      if (!auto) await markSession(deps.chrome.storage.session, snap.tabId, snap.key, "in-progress"); // the automatic scan writes nothing to storage
      await assertCurrent(app, snap, SCAN_CHANGED);
      const asked = planFields(fields);
      const plan = asked.length === 0 ? [] : await app.client.fillPlan(snap.job.id, planAts(snap.job, snap.url), asked);
      await assertCurrent(app, snap, SCAN_CHANGED);
      Object.assign(fill, { scanned: true, fields, plan, filled: [], skipped: [], mismatches: [] });
      await flagFields(snap, plan);
    } catch (error) {
      if (error instanceof TabChanged) { if (!auto) setNotice(app, "tab-changed", error.message, error.unprocessed); }
      else if (!(auto && (error instanceof PageAccessError || isPermissionError(error)))) fill.error = describeFailure(error, "Scan failed");
    } finally {
      fill.busy = false;
      render(snap);
    }
  }

  /** After a delay, read the page back and list every filled field that does not hold the planned answer. */
  async function verify(snap, ids) {
    if (ids.length === 0) return;
    const fill = snap.fill;
    const page = pageFor(snap, { requestAccess: false });
    const items = ids.map((id) => fill.plan.find((item) => item.id === id)).filter(Boolean);
    let bad = [];
    for (let attempt = 0; attempt < READ_BACK_ATTEMPTS; attempt += 1) {
      await deps.sleep(READ_BACK_DELAY_MS);
      await assertCurrent(app, snap, VERIFY_CHANGED, { live: true });
      const seen = await page.readBack(ids);
      bad = items.filter((item) => !plannedAnswerHeld(item, seen[item.id]));
      if (bad.length === 0) break;
    }
    const labels = items.map((item) => item.label);
    fill.mismatches = [...fill.mismatches.filter((label) => !labels.includes(label)), ...bad.map((item) => item.label)];
  }

  async function apply(items, overwrite) {
    if (!state.tab || !state.match || state.fill.busy || items.length === 0 || onRunTab(state)) return;
    const snap = takeSnapshot(app);
    const fill = snap.fill;
    if (isLinkedInUrl(snap.url)) { // every write entry point refuses here: Fill, Overwrite and Fill and attach
      fill.error = LINKEDIN_TEXT;
      return render(snap);
    }
    fill.busy = true;
    fill.error = "";
    state.notice = null;
    app.rerender("job");
    app.rerender("fill");
    try {
      const page = pageFor(snap);
      await page.ensure(); // first: the permission request must stay next to the click
      await endWatch(deps.chrome.storage.session, snap.tabId).catch(() => undefined); // a plain fill is not Fill and attach: an older watch and its answers are not this page's
      await markSession(deps.chrome.storage.session, snap.tabId, snap.key, "in-progress");
      await assertCurrent(app, snap, FILL_CHANGED, { live: true }); // nothing is written to a page the applicant has left
      const result = await page.apply(items, overwrite);
      const tried = new Set(items.map((item) => item.id));
      const labelOf = (id) => fill.plan.find((item) => item.id === id)?.label ?? id;
      const filledIds = Array.isArray(result.filled) ? result.filled : [];
      const skipped = (Array.isArray(result.skipped) ? result.skipped : []).filter((entry) => tried.has(entry.id));
      fill.filled = [...fill.filled.filter((entry) => !filledIds.includes(entry.id)), ...filledIds.map((id) => ({ id, label: labelOf(id) }))];
      fill.skipped = [...fill.skipped.filter((entry) => !tried.has(entry.id)), ...skipped.map((entry) => ({ id: entry.id, label: labelOf(entry.id), reason: entry.reason }))];
      markWritten(fill, filledIds); // provenance: before the read-back, which may fail
      try {
        render(snap); // busy stays on until the outlines and the read-back are done: no second write in between
        await flagFields(snap, fill.plan);
        await verify(snap, filledIds);
      } catch (error) {
        if (error instanceof TabChanged) throw error;
        fill.error = VERIFY_FAILED; // the page was written; only what came after it failed
      }
      if (result.submitStopped === true) fill.error = [SUBMIT_STOPPED, fill.error].filter(Boolean).join(" ");
    } catch (error) {
      if (error instanceof TabChanged) setNotice(app, "tab-changed", error.message, error.unprocessed);
      else fill.error = describeFailure(error, "Fill failed");
    } finally {
      fill.busy = false;
      render(snap);
    }
  }

  const fillable = () => state.fill.plan.filter((item) => item.action === "fill");
  const fillAll = () => apply(fillable(), false);
  const overwrite = (id) => apply(fillable().filter((item) => item.id === id), true);

  /** Resolves to null on success, or a short message. The value never leaves this function except into the clipboard. */
  async function copyAnswer(key) {
    let value = null;
    try {
      const answer = await app.client.value(key);
      const raw = answer?.value;
      value = Array.isArray(raw) ? raw.join(", ") : String(raw ?? "");
      await deps.clipboard.writeText(value);
      return null;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return "No value is stored for this answer.";
      return error instanceof ApiError ? describeFailure(error, "Copy failed") : "Copy failed: the clipboard was not available.";
    } finally {
      value = null;
    }
  }

  return { scan, fill: fillAll, overwrite, copyAnswer, clearHighlightsOn, allowFrame, internals: { pageFor, openForm, render, flagFields, verify } };
}
