// page.js: everything the panel does inside the application page, through chrome.scripting.
// One frame per page object: the top frame, or the frame an embedded application form lives in (frames.js finds it; createPage takes
// its frameId). The default ISOLATED world (never MAIN), and only after a click.
// The functions below are serialised by Chrome and re-created in the page: they must not use anything from this module.
//
// Access: the extension holds no host permission by default. Injection works through `activeTab`; when Chrome refuses
// ("Cannot access contents of the page ... must request permission") the click that started the action asks for the
// optional permission for THAT origin only (scheme + host, never <all_urls>) and retries once. The local manager's own
// hosts are never requested: a host permission there would make Chrome drop the Origin header the server checks.

export const PAGE_FILES = ["src/dom.js", "src/question.js", "src/labels.js", "src/fill.js", "src/press.js", "src/combo.js", "src/attach.js"];
const PERMISSION_ERROR = /cannot access|must request permission|missing host permission|extension manifest must request/i;
const LOOPBACK = /^(localhost|.*\.localhost|127(\.\d{1,3}){3}|\[?::1\]?)$/i;

/** A failure with a message that is safe to show as is. */
export class PageAccessError extends Error {
  constructor(message) {
    super(message);
    this.name = "PageAccessError";
  }
}

export const isPermissionError = (error) => error instanceof Error && PERMISSION_ERROR.test(error.message);

/** The one match pattern to request for a tab URL, or a PageAccessError for a URL that must not be requested. */
export function originPattern(tabUrl) {
  let parsed;
  try {
    parsed = new URL(tabUrl);
  } catch {
    throw new PageAccessError("This page type cannot be accessed by the extension.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new PageAccessError("This page type cannot be accessed by the extension.");
  if (LOOPBACK.test(parsed.hostname)) throw new PageAccessError("Pages on this computer's own address cannot be filled by the extension.");
  return `${parsed.protocol}//${parsed.hostname}/*`;
}

/** True only when the applicant ALREADY granted the optional access for this page's origin. Never asks. */
export async function hasGrantedAccess(api, tabUrl) {
  try {
    return (await api.permissions.contains({ origins: [originPattern(tabUrl)] })) === true;
  } catch {
    return false;
  }
}

const PROBE_MAX_CHARS = 20_000;

/**
 * The visible text of a tab's top frame (at most PROBE_MAX_CHARS), for the submission watch. Read-only: one injected
 * function, no files, no click or key, no result but the text. It does NOT ask for access (no permission request, no
 * activeTab dependence): the caller checks `permissions.contains` first and uses the address and title alone otherwise.
 * Rejects when the page cannot be read.
 */
export async function probeText(api, tabId, frameId = 0, maxChars = PROBE_MAX_CHARS) {
  const results = await api.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    func: (limit) => String(document.body?.innerText ?? document.body?.textContent ?? "").slice(0, limit),
    args: [maxChars],
  });
  const text = results?.[0]?.result;
  if (typeof text !== "string") throw new Error("page returned no text");
  return text;
}

/**
 * The text of "Add this page as a job": like probeText, but the injected function first looks at where it is running and answers null on a
 * LinkedIn host (the same test as isLinkedInHost in dom.js), so nothing on such a page is read even when the address the panel holds is
 * stale. A frame that answers nothing is an error, not an empty page.
 */
async function readPageText(api, tabId) {
  const results = await api.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    func: (limit) => {
      if (/^(?:.*\.)?(?:linkedin|licdn|lnkd)\.(?:[a-z0-9-]{2,63}|(?:co|com|org|net|ac|gov|edu|ne|or|go|gob)\.[a-z]{2})\.?$/i.test(location.hostname)) return null; // the rule of dom.js isLinkedInHost; this function runs in the page and imports nothing
      return String(document.body?.innerText ?? document.body?.textContent ?? "").slice(0, limit);
    },
    args: [PROBE_MAX_CHARS],
  });
  const text = results?.[0]?.result;
  if (text === null) return null;
  if (typeof text !== "string") throw new Error("page returned no text");
  return text;
}

/**
 * api: { scripting, permissions } (the chrome namespaces). tab: { id, url }.
 * opts.requestAccess (default true): ask for the optional permission when injection is refused. Pass false for work
 * that does not come from a click (cleaning up after the applicant left a tab): a refusal is then just an error.
 */
export function createPage(api, tab, opts = {}) {
  const requestAccess = opts.requestAccess !== false;
  const frameId = Number.isInteger(opts.frameId) && opts.frameId > 0 ? opts.frameId : 0; // 0 is the top frame; a form frame is reached by its own id
  const target = { tabId: tab.id, frameIds: [frameId] };
  const inject = () => api.scripting.executeScript({ target, files: PAGE_FILES }); // re-injecting is harmless; dom.js must come first

  async function ensureAccess() {
    try {
      await inject();
    } catch (error) {
      // A form frame's origin is asked for where the click starts (frames.js and fill-actions.js), never here: this asks for the tab's own origin only.
      if (frameId !== 0 && isPermissionError(error)) throw new PageAccessError("The form on this page is embedded from a site the extension may not read. Allow that site, then scan again.");
      if (!requestAccess || !isPermissionError(error)) throw error;
      const pattern = originPattern(tab.url);
      const granted = await api.permissions.request({ origins: [pattern] });
      if (!granted) throw new PageAccessError("Access to this site was not granted, so the extension cannot read the form. Allow it when Chrome asks.");
      await inject(); // once
    }
  }

  async function run(func, args = []) {
    await ensureAccess();
    const [first] = (await api.scripting.executeScript({ target, func, args })) ?? [];
    if (!first || first.result === undefined || first.result === null) throw new Error("page returned nothing");
    return first.result;
  }

  /**
   * "Add this page as a job": the visible text of the top frame, at most PROBE_MAX_CHARS, read on the applicant's click, or null when the
   * page is a LinkedIn page (the injected function checks its own host, whatever address the panel was given). Read-only: it injects no
   * file and changes nothing on the page. When Chrome refuses, the click asks for the optional permission for THIS origin only and reads
   * once more.
   */
  async function readText() {
    try {
      return await readPageText(api, tab.id);
    } catch (error) {
      if (!requestAccess || !isPermissionError(error)) throw error;
      const granted = await api.permissions.request({ origins: [originPattern(tab.url)] });
      if (!granted) throw new PageAccessError("Access to this site was not granted, so the extension cannot read the page. Allow it when Chrome asks.");
      return readPageText(api, tab.id);
    }
  }

  return {
    readText,
    /** Secures access to the tab (asks for the optional permission if needed). Call it first thing in a click handler. */
    ensure: ensureAccess,
    scan: () => run(() => globalThis.__jf.scanForm(document)),
    /** Plain fields through applyPlan, then each react-select / typeahead through combo.js; resolves once the last dropdown is done. */
    apply: (plan, overwrite) => run((items, over) => globalThis.__jf.applyAll(document, items, { overwrite: over }), [plan, overwrite === true]),
    /** items: [{ id, action }]. Outlines suggest/manual/copy fields; replaces any earlier outlines. */
    highlight: (items) => run((list) => globalThis.__jf.highlight(document, list), [items]),
    clearHighlights: () => run(() => globalThis.__jf.clearHighlights(document)),
    /** What the dropdown of a scanned field offers: { options (or null), changed, submitStopped }. Opens its list and closes it again; it can press no option. */
    readOptions: (field) => run((one) => globalThis.__jf.readOptions(document, one), [field]),
    /** Holds submits for a moment after the last list was read; true when the page tried to send the form. */
    settle: () => run(() => globalThis.__jf.settle(document)),
    /** The whole wording of a scanned question, for the applicant to read before they confirm a saved legal answer; "" when it cannot be shown whole. */
    fullQuestion: (id) => run((fieldId) => globalThis.__jf.fullQuestion(document, fieldId), [id]),
    /** Selects the one answer the applicant confirmed for exactly that wording (press.js pressConfirmed): "" when the page shows it afterwards, else why not. */
    pressConfirmed: (item, value) => run((one, answer) => globalThis.__jf.pressConfirmed(document, one, answer), [item, value]),
    readBack: (ids) => run((list) => globalThis.__jf.readBack(document, list), [ids]),
    /** { id: { accept, multiple, name, domId, aria, automationId, owner, hasFile, hiddenNoTwin } } for the ids that are file inputs. Attributes only. */
    fileInfo: (ids) => run((list) => globalThis.__jf.fileInfo(document, list), [ids]),
    /** Puts one resume or cover-letter file into one file input: { ok, name, via } or { ok: false, reason }. */
    attachFile: (id, spec) => run((fieldId, file) => globalThis.__jf.attachFile(document, fieldId, file), [id, spec]),
  };
}
