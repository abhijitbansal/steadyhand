"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { LinkedInHint } from "@local/components/LinkedInHint";
import { linkHref } from "@local/lib/apply-url";
import { failureLines, postJson } from "@local/lib/find-client";
import { LINK_READING, LINK_WITHHELD, NO_LINK_FOUND } from "@local/lib/documents-copy";
import { FAILED, outcomeFor } from "@local/lib/outcome";
import {
  IDLE_RUN, clockText, costText, durationText, elapsedText, entryTitle, groupEntries, isDismissedEntry, outcomeText, quietSeconds, readAfter, readDismissed, resultHref, sectionTitle, totalCost,
  writeDismissed, type FoundLink, type PanelEntry,
} from "@local/lib/run-activity";
import { refreshRuns, useRunStatus } from "@local/lib/run-status-client";
import type { RunStatus } from "@local/lib/runner";

/** Set on <html> while the panel shows, so local.css can leave room for it beside or below the page. */
const PANEL_ATTRIBUTE = "data-run-panel";
const RESULT_LABELS = { tailor: "Open documents", "check-email": "Open job", "find-jobs": "Open Find jobs", doctor: "Open Doctor", answer: "Open job", "form-plan": "Open job", apply: "Open job" } as const; // an answer or form-plan run never reaches the panel (runner.ts keeps it out of every status list); the keys keep the table total
/** A step list counts as "at the bottom" within this many pixels of its end; further up, the reader scrolled up and is left alone. */
const PINNED_SLACK_PX = 24;

export interface RunActivityViewProps {
  entries: PanelEntry[];
  nowMs: number;
  onDismiss: (entryId: string) => void;
  onCancel: (runId: string) => void;
  /** Application links by job id, as the server rendered them (`foundLinks`). */
  links?: Record<string, FoundLink>;
  /** When the server began reading `links`; a run that ended later is not in them yet. */
  linksAt?: number;
  /** The page's path, so no button opens the page already shown. */
  path?: string;
  /** The job whose Confirm is on its way; its button is off meanwhile. */
  confirming?: string | null;
  /** Why the last Confirm did not go through. */
  confirmProblem?: { job: string; text: string } | null;
  onConfirmLink: (job: string) => void;
}

type LinkProps = Pick<RunActivityViewProps, "links" | "linksAt" | "confirming" | "confirmProblem" | "onConfirmLink">;

/** What an ended link run left on its job: the link that waits for Confirm, or the saved one. Nothing for an address that is not https. */
function FoundLinkBlock({ job, links, confirming, confirmProblem, onConfirmLink }: { job: string } & LinkProps) {
  const found = links?.[job];
  const url = found?.suggested ?? found?.saved ?? null;
  const href = url === null ? null : linkHref(url, false);
  if (url === null || href === null) return null;
  const waiting = Boolean(found?.suggested);
  return (
    <div className="lm-run-link" data-testid="run-link">
      <p>{waiting ? "Found by search, please check" : "Saved application link"}</p>
      <a className="lm-wrap" href={href} target="_blank" rel="noopener noreferrer">{url}</a>
      {waiting && (
        <button type="button" className="lm-run-btn" data-testid="run-link-confirm" disabled={confirming === job} onClick={() => onConfirmLink(job)}>Confirm</button>
      )}
      {waiting && confirmProblem?.job === job && <p className="lm-run-outcome" data-tone="error" role="alert">{confirmProblem.text}</p>}
    </div>
  );
}

interface LinkOutcome {
  /** Replaces the run's usual sentence; null keeps it. */
  text: string | null;
  tone?: "error" | "warn";
  /** The job has neither a waiting nor a saved link: show the way through LinkedIn. */
  hint: boolean;
}

/** An ended single-job link run speaks from what the tracker holds for its job now, so its sentence changes with a Confirm or a pasted link. */
function linkOutcome(run: RunStatus, links: LinkProps["links"], linksAt: number | undefined): LinkOutcome {
  const plain: LinkOutcome = { text: null, tone: run.state === "failed" ? "error" : undefined, hint: false };
  if (!run.link_job || links === undefined) return plain;
  const found = links[run.link_job];
  const empty = !found?.suggested && !found?.saved;
  if (run.state === "failed") return { ...plain, hint: empty };
  if (run.state !== "done") return plain;
  if (found?.suggested) return { text: "Finished. Check the link, then confirm it.", hint: false };
  if (found?.saved) return { text: "Finished. This job has a saved application link.", hint: false };
  if (found?.withheld) return { text: LINK_WITHHELD, hint: false };
  return readAfter(run, linksAt) ? { text: NO_LINK_FOUND, tone: "warn", hint: true } : { text: LINK_READING, hint: false };
}

function RunResult({ run, ...linkProps }: { run: RunStatus } & LinkProps) {
  const result = linkOutcome(run, linkProps.links, linkProps.linksAt);
  return (
    <>
      <p className="lm-run-outcome" data-testid="run-outcome" data-tone={result.tone}>{result.text ?? outcomeText(run)}</p>
      {result.hint && <p><LinkedInHint posting={linkProps.links?.[run.link_job as string]?.posting} /></p>}
      {run.link_job && <FoundLinkBlock job={run.link_job} {...linkProps} />}
    </>
  );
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

function RunSection({ run, nowMs, onCancel, ...linkProps }: { run: RunStatus; nowMs: number; onCancel: (runId: string) => void } & LinkProps) {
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
          <RunResult run={run} {...linkProps} />
          {meta !== "" && <p className="lm-run-meta" data-testid="run-meta">{meta}</p>}
        </>
      )}
    </div>
  );
}

/** A button that only opens the page already shown does nothing the reader can see. A section jump such as Open documents still moves. */
const opensThisPage = (run: RunStatus, href: string, path: string | undefined): boolean =>
  href.split("#")[0] === path && (Boolean(run.link_job) || !href.includes("#"));

function Entry({ entry, nowMs, onDismiss, onCancel, path, ...linkProps }: { entry: PanelEntry } & Omit<RunActivityViewProps, "entries">) {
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
      {entry.sections.map((run) => <RunSection key={run.run_id} run={run} nowMs={nowMs} onCancel={onCancel} {...linkProps} />)}
      {entry.state === "ended" && (
        <div className="lm-run-foot">
          {href !== null && last?.kind && !opensThisPage(last, href, path) && <Link className="lm-run-btn" href={href} prefetch={false}>{last.link_job ? "Open job" : RESULT_LABELS[last.kind]}</Link>}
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
export function RunActivityView({ entries, ...props }: RunActivityViewProps) {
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
        {entries.map((entry) => <Entry key={entry.entry_id} entry={entry} {...props} />)}
      </div>
    </aside>
  );
}

/** Every headless run on any page: polls the shared status, ticks a clock while one runs, and keeps a finished entry until Dismiss. */
export function RunActivityPanel({ csrf, links, linksAt }: { csrf: string; links?: Record<string, FoundLink>; linksAt?: number }) {
  const router = useRouter();
  const path = usePathname();
  const { runs, loaded } = useRunStatus(undefined, IDLE_RUN);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [confirmProblem, setConfirmProblem] = useState<{ job: string; text: string } | null>(null);
  /** Ended runs already seen; null until the first read. */
  const seenEnded = useRef<Set<string> | null>(null);
  const endedKey = runs.filter((run) => run.state !== "running" && run.state !== "queued").map((run) => run.run_id).join(",");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [dismissed, setDismissed] = useState<string[]>([]);
  const entries = groupEntries(runs);
  const hidden = new Set(dismissed);
  const visible = entries.filter((entry) => !isDismissedEntry(entry, hidden));
  const live = visible.some((entry) => entry.state === "running");
  const shown = visible.length > 0;
  const signature = visible.flatMap((entry) => entry.sections.map((run) => `${run.run_id}:${run.steps_dropped}:${run.steps.length}`)).join(",");

  // A run changed the tracker: re-read the page, whichever page this is. It cannot be left to the button that started the run, which
  // is gone after a move to another page, and a run can be started from another page or the extension. A run that had already ended
  // at the first read is not news.
  useEffect(() => {
    if (!loaded) return;
    const ids = endedKey === "" ? [] : endedKey.split(",");
    const seen = seenEnded.current;
    seenEnded.current = new Set([...(seen ?? []), ...ids]);
    // At the first read, one case is news after all: a link run that ended after this page's links were read, or its result never shows.
    const news = seen === null ? runs.some((run) => Boolean(run.link_job) && run.state === "done" && !readAfter(run, linksAt)) : ids.some((id) => !seen.has(id));
    if (news) router.refresh();
  }, [loaded, endedKey, router]);

  async function confirmLink(job: string): Promise<void> {
    setConfirming(job);
    setConfirmProblem(null);
    try {
      const res = await postJson("/api/action", csrf, { action: "confirm-suggested-link", job });
      const result = outcomeFor(res.status, res.body);
      if (result.tone === "error") setConfirmProblem({ job, text: failureLines(res.body)[0] });
      if (res.status < 400) router.refresh();
    } catch {
      setConfirmProblem({ job, text: FAILED });
    } finally {
      setConfirming(null);
    }
  }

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

  return (
    <RunActivityView
      entries={visible} nowMs={nowMs} onDismiss={dismiss} onCancel={(runId) => void cancel(runId)}
      links={links} linksAt={linksAt} path={path} confirming={confirming} confirmProblem={confirmProblem} onConfirmLink={(job) => void confirmLink(job)}
    />
  );
}
