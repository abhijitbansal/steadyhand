// manager-link.js: a link from the panel to a job's page in the local manager. The address comes from the paired server and the job id,
// never from the page, and it opens in a new tab so the application page stays where it is. Every such anchor carries data-manager: the
// panel (panel-app.js) opens it with chrome.tabs.create, because a link followed from the side panel is a navigation started by
// chrome-extension://, which Chrome treats as cross-site, and the manager's SameSite=Strict cookie is then not sent (the page says Forbidden).
// The href stays for assistive technology and a copied link.

import { el } from "./ui.js";

/** The server is the paired one, already checked to be http://127.0.0.1:<port>. */
export const jobManagerHref = (app, jobId, hash = "") => `${app.state.settings.server}/jobs/${encodeURIComponent(jobId)}${hash}`;

export const managerLink = (app, jobId, role, attrs, ...children) =>
  el("a", { ...attrs, "data-role": role, "data-manager": true, href: jobManagerHref(app, jobId), target: "_blank", rel: "noopener noreferrer" }, ...children);

/** True on a page of the paired manager, which is never an application page: it gets no picker and no Add this page. */
export function isManagerPage(state) {
  try {
    return new URL(state.tab?.url).origin === state.settings.server;
  } catch {
    return false;
  }
}
