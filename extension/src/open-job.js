// open-job.js: the Apply button on the local manager's job page. The page sends { type: "jf-open-job", jobId } to this
// extension (chrome.runtime.onMessageExternal); this module does the rest from what it knows itself:
//   - the sender's origin must be the paired server's origin (scheme, host and port), so another local port or site is refused
//   - the job list comes from the paired server (POST /api/ext/jobs, pair token) and the URL is derived here (apply-url.js);
//     nothing the page sends except the job id is used
//   - the tab is opened and remembered as this job in this browser only (bindings.js): /api/ext/bind is never called, so
//     the tracker is not written
//   - the side panel is opened if Chrome allows it (it may insist on a user gesture); otherwise the tab's action badge shows "!"
// Replies carry a fixed reason word, never a URL, token or server text.

import { ApiError, createClient } from "./api.js";
import { applicationUrl } from "./apply-url.js";
import { markAutoScan, setBinding } from "./bindings.js";
import { bindingKey } from "./match.js";
import { loadSettings } from "./settings.js";

export const OPEN_JOB = "jf-open-job";
export const BADGE_TEXT = "!";
/** The same pattern as the server's job reference (local/lib/actions.ts JOB_REF); safety.test.js fails when they drift. */
export const JOB_REF = /^\d{4}-\d{2}-\d{2}-[a-z0-9-]{1,120}$/;

const fail = (reason) => ({ ok: false, reason });
const TOKEN_REJECTED = 403;

export const isOpenJobMessage = (message) => !!message && typeof message === "object" && !Array.isArray(message) && message.type === OPEN_JOB;

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function failureReason(error) {
  if (error instanceof ApiError && error.status === TOKEN_REJECTED) return "not-paired";
  return error instanceof ApiError && error.kind === "http" ? "server-error" : "server-unreachable";
}

/** Open the panel for the new tab, or flag the tab with the badge when Chrome will not. Resolves to whether it opened. */
async function openPanel(chrome, tabId) {
  try {
    await chrome.sidePanel.open({ tabId });
    return true;
  } catch {
    try {
      await chrome.action.setBadgeText({ tabId, text: BADGE_TEXT });
    } catch {
      // the tab is open and bound; the toolbar button still opens the panel
    }
    return false;
  }
}

export async function openJob(message, sender, { chrome, fetch: fetchImpl }) {
  const settings = await loadSettings(chrome.storage.local);
  if (settings.token === "") return fail("not-paired");
  const origin = originOf(sender?.url);
  if (origin === null || origin !== originOf(settings.server)) return fail("bad-origin");
  const jobId = message.jobId;
  if (typeof jobId !== "string" || !JOB_REF.test(jobId)) return fail("bad-job");

  let job;
  try {
    job = (await createClient(settings.server, settings.token, fetchImpl).jobs()).find((entry) => entry?.id === jobId);
  } catch (error) {
    return fail(failureReason(error));
  }
  if (!job) return fail("unknown-job");
  const found = applicationUrl(job);
  if (!("url" in found)) return fail(found.reason);

  let tab;
  try {
    tab = await chrome.tabs.create({ url: found.url, active: true });
  } catch {
    return fail("tab-failed");
  }
  if (typeof tab?.id !== "number") return fail("tab-failed");
  await setBinding(chrome.storage.local, bindingKey(found.url), job.id);
  await markAutoScan(chrome.storage.session, tab.id);
  return { ok: true, opened: await openPanel(chrome, tab.id) };
}
