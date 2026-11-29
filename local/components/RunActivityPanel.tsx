"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { postJson } from "@local/lib/find-client";
import {
  IDLE_RUN, clockText, costText, durationText, elapsedText, entryTitle, groupEntries, isDismissedEntry, outcomeText, quietSeconds, readDismissed, resultHref, sectionTitle, totalCost,
  writeDismissed, type PanelEntry,
} from "@local/lib/run-activity";
import { refreshRuns, useRunStatus } from "@local/lib/run-status-client";
import type { RunStatus } from "@local/lib/runner";

/** Set on <html> while the panel shows, so local.css can leave room for it beside or below the page. */
const PANEL_ATTRIBUTE = "data-run-panel";
const RESULT_LABELS = { tailor: "Open documents", "check-email": "Open job", "find-jobs": "Open Find jobs", doctor: "Open Doctor", answer: "Open job" } as const; // an answer run never reaches the panel (runner.ts keeps it out of every status list); the key keeps the table total
/** A step list counts as "at the bottom" within this many pixels of its end; further up, the reader scrolled up and is left alone. */
const PINNED_SLACK_PX = 24;

export interface RunActivityViewProps {
  entries: PanelEntry[];
  nowMs: number;
  onDismiss: (entryId: string) => void;
  onCancel: (runId: string) => void;
}

/** Steps are labels built by the runner from a fixed table: they are shown as text, never as markup. */
function StepList({ run }: { run: RunStatus }) {
  return (
    <div
      className="lm-run-steps" data-steps tabIndex={0} role="group" aria-label="Steps so far"
      onScroll={(event) => {
        const el = event.currentTarget;
        el.dataset.pinned = el.scrollHeight - el.scrollTop - el.clientHeight < PINNED_SLACK_PX ? "true" : "false";
      }}
    >
      <ol aria-live="polite">
        {run.steps_dropped > 0 && <li className="lm-run-dropped">{run.steps_dropped} earlier steps</li>}
        {run.steps.map((step, index) => (
          <li key={run.steps_dropped + index} data-kind={step.kind}>
            <span className="lm-run-at">{clockText(step.at)}</span> {step.label}
          </li>
        ))}
      </ol>
    </div>
  );
}

function RunSection({ run, nowMs, onCancel }: { run: RunStatus; nowMs: number; onCancel: (runId: string) => void }) {
  const runId = run.run_id as string;
  const quiet = quietSeconds(run, nowMs);
  const meta = [durationText(run) === null ? null : `took ${durationText(run)}`, costText(run)].filter((part) => part !== null && part !== "").join(" · ");
  return (
    <div className="lm-run-section" data-testid="run-section" data-state={run.state}>
      <h4>{sectionTitle(run)}</h4>
      {run.state === "queued" && (
        <>
          <p data-testid="run-queued">queued (position {run.queue_position ?? 1})</p>
          <button type="button" className="lm-run-btn" data-testid="run-remove" onClick={() => onCancel(runId)}>Remove</button>
        </>
      )}
      {run.state === "running" && (
        <>
          <StepList run={run} />
          {quiet !== null && <p className="lm-run-quiet" data-testid="run-quiet">quiet for {quiet} s, still running</p>}
          <button type="button" className="lm-run-btn" data-testid="run-cancel" onClick={() => onCancel(runId)}>Cancel</button>
        </>
      )}
      {run.state !== "queued" && run.state !== "running" && (
        <>
          {(run.steps.length > 0 || run.steps_dropped > 0) && <StepList run={run} />}
          <p className="lm-run-outcome" data-testid="run-outcome" data-tone={run.state === "failed" ? "error" : undefined}>{outcomeText(run)}</p>
          {meta !== "" && <p className="lm-run-meta" data-testid="run-meta">{meta}</p>}
        </>
      )}
    </div>
  );
}

function Entry({ entry, nowMs, onDismiss, onCancel }: { entry: PanelEntry } & Omit<RunActivityViewProps, "entries">) {
  const running = entry.state === "running";
  const started = entry.sections.find((run) => run.started_at !== null)?.started_at ?? null;
  const last = [...entry.sections].reverse().find((run) => resultHref(run) !== null);
  const href = entry.state === "ended" && last ? resultHref(last) : null;
  return (
    <section className="lm-run-entry" data-testid="run-entry" data-state={entry.state} aria-label={entryTitle(entry)}>
      <div className="lm-run-head">
        <h3>{entryTitle(entry)}</h3>
        {running && (
          <p className="lm-run-live">
            <span className="lm-live" data-live aria-hidden="true" />
            <span>Running</span> <span data-testid="run-elapsed">{elapsedText(started, nowMs)}</span>
          </p>
        )}
      </div>
      {entry.sections.map((run) => <RunSection key={run.run_id} run={run} nowMs={nowMs} onCancel={onCancel} />)}
      {entry.state === "ended" && (
        <div className="lm-run-foot">
          {href !== null && last?.kind && <Link className="lm-run-btn" href={href} prefetch={false}>{RESULT_LABELS[last.kind]}</Link>}
          <button type="button" className="lm-run-btn" data-testid="run-dismiss" onClick={() => onDismiss(entry.entry_id)}>Dismiss</button>
        </div>
      )}
    </section>
  );
}

/**
 * Presentation only, so a test can render each state. It holds no hook: the container keeps the clock, the dismissed list and the scrolling.
 * Nothing here takes focus; a screen reader hears new steps through the polite live list.
 */
export function RunActivityView({ entries, nowMs, onDismiss, onCancel }: RunActivityViewProps) {
  if (entries.length === 0) return null;
  const total = totalCost(entries);
  const costKnown = entries.some((entry) => entry.sections.some((run) => run.cost_usd !== null));
  return (
    <aside className="lm-runpanel" aria-label="Claude runs" data-testid="run-panel">
      <header className="lm-run-top">
        <h2>Claude runs</h2>
        {costKnown && <p data-testid="run-total">Total ${total.toFixed(2)}</p>}
      </header>
      <div className="lm-run-list">
        {entries.map((entry) => <Entry key={entry.entry_id} entry={entry} nowMs={nowMs} onDismiss={onDismiss} onCancel={onCancel} />)}
      </div>
    </aside>
  );
}

/** Every headless run on any page: polls the shared status, ticks a clock while one runs, and keeps a finished entry until Dismiss. */
export function RunActivityPanel({ csrf }: { csrf: string }) {
  const { runs } = useRunStatus(undefined, IDLE_RUN);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [dismissed, setDismissed] = useState<string[]>([]);
  const entries = groupEntries(runs);
  const hidden = new Set(dismissed);
  const visible = entries.filter((entry) => !isDismissedEntry(entry, hidden));
  const live = visible.some((entry) => entry.state === "running");
  const shown = visible.length > 0;
  const signature = visible.flatMap((entry) => entry.sections.map((run) => `${run.run_id}:${run.steps_dropped}:${run.steps.length}`)).join(",");

  // Read after mount, not while rendering: the server and the first client render both show no panel.
  useEffect(() => setDismissed(readDismissed()), []);

  useEffect(() => {
    if (!live) return undefined;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [live]);

  useEffect(() => {
    if (!shown) return undefined;
    document.documentElement.setAttribute(PANEL_ATTRIBUTE, "");
    return () => document.documentElement.removeAttribute(PANEL_ATTRIBUTE);
  }, [shown]);

  useEffect(() => {
    // The newest step stays in view unless the reader scrolled a list up (its onScroll marks data-pinned="false").
    for (const el of document.querySelectorAll<HTMLElement>("[data-steps]")) if (el.dataset.pinned !== "false") el.scrollTop = el.scrollHeight;
  }, [signature]);

  function dismiss(entryId: string): void {
    const entry = entries.find((candidate) => candidate.entry_id === entryId);
    if (entry === undefined || entry.state !== "ended") return;
    const ids = entry.sections.map((run) => run.run_id).filter((id): id is string => id !== null && !hidden.has(id));
    const next = [...dismissed, ...ids];
    setDismissed(next);
    writeDismissed(next);
    // The browser's own memory above hides the entry at once; the server forgets the runs too, so a batch's results do not pile up behind the cap.
    for (const id of ids) void postJson("/api/run/dismiss", csrf, { run_id: id }).catch(() => null);
  }

  async function cancel(runId: string): Promise<void> {
    await postJson("/api/run/cancel", csrf, { run_id: runId }).catch(() => null);
    refreshRuns();
  }

  return <RunActivityView entries={visible} nowMs={nowMs} onDismiss={dismiss} onCancel={(runId) => void cancel(runId)} />;
}
