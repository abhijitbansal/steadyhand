// primary.js: which button is the panel's one solid (primary) action. Fill and attach and Record decide from this one
// predicate, so two are never solid at once. The Looks submitted banner leads while it shows (its own button is primary).

import { isRecorded } from "./record-flow.js";
import { watchShown } from "./view-watch.js";

/** A run that ended with its work done: Fill and attach hands the primary action to Record. A refused run has not, so it stays primary. */
export const finished = (attach) => Boolean(attach?.done) && !attach.refusal;

/**
 * "docs", "fill", "record" or null (the banner leads, or the application is already recorded and nothing is left to do).
 * While a job is still at pursue its documents are not approved, so the Documents step (Generate, then Approve documents)
 * holds the one solid button and Fill and attach waits.
 */
export function primaryStep(app) {
  const { fill, record, match } = app.state;
  if (watchShown(app) || app.state.applyRun.stage === "live") return null; // a live Apply run holds the primary action, as the banner does
  if (record.done || isRecorded(match?.job)) return null;
  if (match?.job?.status === "pursue") return "docs";
  return finished(fill.attach) || record.confirmed ? "record" : "fill";
}

const ACTION = { fill: "fill-attach", record: "record" };

/** Re-applies the solid class in place (no redraw: the box being ticked keeps focus). */
export function syncPrimary(app, scope) {
  const wanted = ACTION[primaryStep(app)];
  scope.ownerDocument.querySelectorAll("[data-action=fill-attach], [data-action=record]").forEach((node) => {
    node.classList.toggle("primary", node.dataset.action === wanted);
  });
}
