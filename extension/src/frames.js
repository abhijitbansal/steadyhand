// frames.js: finding the frame an application form lives in. Many postings embed the real form (Comeet, Greenhouse, Lever...) in a
// cross-origin iframe, and every script the panel injects targets one frame, so a form in an iframe was invisible to it.
//
// No `webNavigation` permission (it adds a browsing-history warning): the frames are found by one read-only function in the top frame
// that lists candidate iframes, and the form frame is found by injecting the page files with `allFrames: true`, whose results carry
// each reachable frame's `frameId`. Chrome skips a frame the extension has no access to, so a frame nobody granted is never read.
//
// A candidate iframe is visible, at least MIN_FRAME_PX x MIN_FRAME_PX CSS pixels, has an `https:` address and is not on LinkedIn:
// a captcha, a video player or an ad slot is smaller or on another scheme. The panel asks Chrome for a candidate's origin in the
// applicant's click only when the host is on the known ATS list (ats-hosts.js); any other large frame waits for the applicant's own
// "Allow <host>" press. The functions below that are passed to executeScript are serialised by Chrome and re-created in the page:
// they must not use anything from this module.

import { isKnownAtsHost } from "./ats-hosts.js";
import { PAGE_FILES } from "./page.js";

export const MIN_FRAME_PX = 300;
const MIN_INNER_PX = 100; // a frame's own viewport under this is not a form (the parent's box is checked at MIN_FRAME_PX; its inner size is a little smaller)
const MAX_FRAMES = 20;

/**
 * The embedded forms a posting page may hold: [{ origin, host, known }], one per origin. Reads the top frame only (no file is injected,
 * nothing is changed), and answers nothing on a LinkedIn page. `known` is true for a host on EMBEDDED_ATS_HOSTS.
 */
export async function listEmbeddedFrames(api, tabId) {
  const results = await api.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    func: (minPx, limit) => {
      const linkedin = /^(?:.*\.)?(?:linkedin|licdn|lnkd)\.(?:[a-z0-9-]{2,63}|(?:co|com|org|net|ac|gov|edu|ne|or|go|gob)\.[a-z]{2})\.?$/i; // the rule of dom.js isLinkedInHost; this function runs in the page and imports nothing
      if (linkedin.test(location.hostname)) return [];
      const seen = new Set();
      const found = [];
      for (const frame of Array.from(document.querySelectorAll("iframe"))) {
        if (found.length >= limit) break;
        const source = (frame.getAttribute("src") ?? "").trim();
        if (source === "") continue; // no address: the frame is a blank document, not an embedded site
        let address;
        try {
          address = new URL(source, location.href);
        } catch {
          continue;
        }
        if (address.protocol !== "https:" || linkedin.test(address.hostname) || seen.has(address.origin)) continue;
        const style = getComputedStyle(frame);
        if (style.display === "none" || style.visibility === "hidden") continue;
        const box = frame.getBoundingClientRect();
        if (box.width < minPx || box.height < minPx) continue;
        seen.add(address.origin);
        found.push({ origin: address.origin, host: address.hostname });
      }
      return found;
    },
    args: [MIN_FRAME_PX, MAX_FRAMES],
  });
  const list = results?.[0]?.result;
  if (!Array.isArray(list)) return [];
  return list.filter((entry) => typeof entry?.origin === "string" && typeof entry?.host === "string").map(({ origin, host }) => ({ origin, host, known: isKnownAtsHost(host) }));
}

/**
 * How many form fields each reachable frame holds: [{ frameId, count, origin }] (the origin is the frame's own: the submission watch needs it). Injects the page files into every frame the extension may
 * read (a frame it may not read is skipped by Chrome), then each frame counts its own fields; a LinkedIn frame answers 0 by its own address.
 * A frame other than the top one also reports its own viewport size and document.visibilityState from inside. The size is what tells a
 * hidden iframe: a display:none one has a 0 x 0 viewport, and any frame under MIN_INNER_PX in either direction is not an application form,
 * so it counts 0. visibilityState inside an iframe is the TAB's state, not the frame's CSS (a visibility:hidden or off-screen frame of full
 * size still reports "visible"), so it only catches a tab that is not shown; the parent's CSS check in listEmbeddedFrames covers the rest.
 * The top frame is never skipped.
 */
export async function countFormFields(api, tabId) {
  const target = { tabId, allFrames: true };
  await api.scripting.executeScript({ target, files: PAGE_FILES });
  const results = (await api.scripting.executeScript({
    target,
    func: () => {
      const jf = globalThis.__jf;
      const seen = { origin: location.origin, width: window.innerWidth, height: window.innerHeight, visibility: document.visibilityState };
      if (!jf || !jf.describeFields || (jf.dom && jf.dom.isLinkedInPage(document))) return { count: 0, ...seen };
      return { count: jf.describeFields(document).length, ...seen };
    },
  })) ?? [];
  const seeable = (frameId, r) => frameId === 0 || (r?.visibility !== "hidden" && r?.width >= MIN_INNER_PX && r?.height >= MIN_INNER_PX);
  return results.filter((r) => Number.isInteger(r?.frameId)).map((r) => ({
    frameId: r.frameId,
    count: Number.isInteger(r.result?.count) && r.result.count > 0 && seeable(r.frameId, r.result) ? r.result.count : 0,
    origin: typeof r.result?.origin === "string" ? r.result.origin : "",
  }));
}

/**
 * The frame the form lives in: the one with the most fields among the top frame and the frames whose own origin is one of `allowedOrigins`
 * (the candidate iframes the posting lists: frames.js listEmbeddedFrames). A readable frame that is not a listed candidate (a hidden one, a
 * nested one, one granted earlier for another job) is never picked, whatever it holds. A tie or no field at all is the top frame (0).
 */
export function pickFormFrame(counts, allowedOrigins = []) {
  const allowed = new Set(Array.isArray(allowedOrigins) ? allowedOrigins : []);
  const list = (Array.isArray(counts) ? counts : []).filter((entry) => entry.frameId === 0 || allowed.has(entry.origin));
  const most = Math.max(0, ...list.map((entry) => entry.count));
  if (most === 0) return 0;
  const leaders = list.filter((entry) => entry.count === most);
  return leaders.length === 1 ? leaders[0].frameId : 0;
}
