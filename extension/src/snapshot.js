// snapshot.js: an action (scan, fill, record) works on what was on screen when it was clicked. It takes a snapshot of
// the tab, job and form state, uses only that, and checks after every await that the same tab and page are still the
// active one. A switch aborts the action with a visible message instead of mixing one tab's form with another's job.

import { bindingKey } from "./match.js";

export class TabChanged extends Error {
  /** `unprocessed`: Chrome's tab event has not reached the panel yet, so the panel will still switch after this abort. */
  constructor(message, unprocessed = false) {
    super(message);
    this.name = "TabChanged";
    this.unprocessed = unprocessed;
  }
}

export function takeSnapshot(app) {
  const { state } = app;
  return { tabId: state.tab.id, url: state.tab.url, key: state.key, job: state.match.job, contextKey: state.contextKey, fill: state.fill, record: state.record };
}

/** Panel state still shows the snapshot's tab, page and job (cheap, no await). */
export const isCurrent = (app, snap) => app.state.contextKey === snap.contextKey;

/**
 * Throws TabChanged (with `message`) unless the panel still shows the snapshot's context. `live` also asks Chrome
 * which tab is active right now, which catches a switch the panel has not processed yet (use it right before a write).
 */
export async function assertCurrent(app, snap, message, { live = false } = {}) {
  if (!isCurrent(app, snap)) throw new TabChanged(message);
  if (!live) return;
  const [active] = await app.deps.chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!active || active.id !== snap.tabId || bindingKey(active.url) !== snap.key || !isCurrent(app, snap)) throw new TabChanged(message, isCurrent(app, snap));
}

/**
 * A notice shown above the job (role: "tab-changed", "info" or "help-failed"); cleared when the panel moves to another tab or page.
 * `survive` keeps it through ONE such move: the abort was caught before the panel processed the switch, so the move
 * is still coming and would otherwise wipe the message at once.
 */
export function setNotice(app, role, text, survive = false) {
  app.state.notice = { role, text, survive };
  app.rerender("job");
}
