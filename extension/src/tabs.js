// tabs.js: the tab manager's pure logic. Which open tabs belong to which job, and how far along each one is.

import { bindingKey, matchTab } from "./match.js";

/** Statuses from "applied" onwards: the application is submitted (withdrawn can happen before, so it is not here). */
const APPLIED_OR_LATER = new Set(["applied", "screen", "interview", "offer", "ghosted", "rejected", "accepted", "declined"]);

/**
 * tabs: [{ id, url, title }], bindings: { bindingKey -> job id } (the applicant's manual picks), jobs: the /api/ext/jobs list,
 * sessions: { tabId -> { key, state } } (the fill/record flags kept in chrome.storage.session).
 * A tab is listed when a manual binding for its URL, or an automatic match, names a job in `jobs`. Tab order is kept.
 */
export function tabStates(tabs, bindings, jobs, sessions = {}) {
  const list = Array.isArray(jobs) ? jobs : [];
  const byId = new Map(list.filter((job) => job && typeof job.id === "string").map((job) => [job.id, job]));
  const picks = bindings && typeof bindings === "object" ? bindings : {};
  const flags = sessions && typeof sessions === "object" ? sessions : {};
  const out = [];
  for (const tab of Array.isArray(tabs) ? tabs : []) {
    if (!tab || typeof tab.id !== "number" || typeof tab.url !== "string") continue;
    const key = bindingKey(tab.url);
    if (key === "") continue;
    const job = byId.get(picks[key]) ?? matchTab(tab.url, list)?.job;
    if (!job) continue;
    const flag = flags[tab.id];
    const inProgress = !!flag && flag.key === key;
    const state = APPLIED_OR_LATER.has(job.status) ? "applied" : inProgress ? "in-progress" : "not-started";
    out.push({ tabId: tab.id, jobId: job.id, company: job.company, title: job.title, state });
  }
  return out;
}
