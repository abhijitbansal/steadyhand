"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { CHECK_EMAIL_CONFIRM, ERROR_TEXT, NO_SEEDS_MESSAGE, NO_SEEDS_ROW_MESSAGE } from "@local/lib/documents-copy";
import { IDLE_RUN as NO_RUN } from "@local/lib/run-activity";
import { noteRunStarted, useRunStatus } from "@local/lib/run-status-client";
import type { Availability, RunStatus } from "@local/lib/runner";
import type { CheckEmailSummary } from "@local/lib/runner-email";

const BUSY = "Claude is busy with another task. Wait for it to finish, then try again.";
const GMAIL_DOWN = "Claude could not reach Gmail. The Gmail connector is not connected or not signed in for Claude, so nothing was read. Nothing was filed.";
const CONTRADICTION = "Contradiction: Claude reported that Gmail was unavailable, but the tracker changed during the run. Read what was filed below before you trust any of it.";
const OVER_CAP = "Claude's own report claims more than one run is allowed to do, so its numbers are not trusted. The counts here come from the tracker.";
// What a message suggested. Claude sets only the first two statuses itself (screen, interview); the rest are the owner's decision.
const ATTENTION_TEXT: Readonly<Record<string, string>> = {
  offer: "an offer", rejected: "a rejection", accepted: "an offer was accepted", declined: "an offer was declined", withdrawn: "the application was withdrawn",
  ghosted: "the company has gone quiet", applied: "the application was submitted", other: "something else changed",
};
/** Statuses `jf set-status` can be given directly; the page shows the exact line. */
const SET_STATUS_WORDS = new Set(["offer", "rejected", "accepted", "declined", "withdrawn", "ghosted"]);

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
const dollars = (cost: number | null) => (cost === null ? "" : ` Cost $${cost.toFixed(2)}.`);
/** Something the tracker now holds differently. */
const trackerChanged = (summary: CheckEmailSummary) => summary.messages_filed > 0 || summary.contacts_added > 0 || summary.contacts_changed > 0 || summary.status_change !== null;
/** Anything that contradicts "Gmail was unavailable, nothing was read": a tracker change, a draft the hook let through, or something the run reported for the owner. */
const contradictsGmailDown = (summary: CheckEmailSummary) => trackerChanged(summary) || (summary.drafts ?? 0) > 0 || summary.needs_attention.length > 0;
const UNDO_WARNING = "This also throws away any edit of your own to that file since your last commit, and it leaves tracker/INDEX.md out of date, so run `uv run jf index` afterwards.";

export interface CheckEmailViewProps {
  jobId: string;
  company: string;
  run: RunStatus;
  availability: Availability;
  busy: boolean;
  /** A start or cancel error from the route (409 busy, unavailable). */
  error: string | null;
  /** On a Needs action row: a quiet button like its neighbours and no help line (the confirm box still shows the cost). */
  compact?: boolean;
  onRun: () => void;
  onCancel: () => void;
}

/** Statuses the Dismiss form on a Needs action row can set (a chip each): no reply, rejected, withdrawn. */
const DISMISS_WORDS = new Set(["ghosted", "rejected", "withdrawn"]);

function Attention({ summary, jobId, compact }: { summary: CheckEmailSummary; jobId: string; compact: boolean }) {
  const words = summary.needs_attention;
  if (words.length === 0) return null;
  const suggested = words.map((word) => ATTENTION_TEXT[word] ?? word).join(", ");
  if (compact) {
    // On a row the Dismiss form is the way to act on it; the job page keeps the Advanced form and the `jf set-status` line.
    const where = words.some((word) => DISMISS_WORDS.has(word)) ? "Use Dismiss on this row to mark it if it is right." : "Open this job's page to change the status if it is right.";
    return (
      <div data-testid="check-email-attention">
        <p>A message suggests {suggested}. Claude does not change the status for this, because a forged email could otherwise set a status that cannot be undone. {where}</p>
      </div>
    );
  }
  const commands = words.filter((word) => SET_STATUS_WORDS.has(word));
  return (
    <div data-testid="check-email-attention">
      <p>
        A message suggests {suggested}. Claude does not change the status for this, because a forged email could otherwise set a status that cannot be undone; change the status yourself
        under Advanced if it is right.
      </p>
      {commands.length > 0 && (
        <p className="muted lm-hint">
          If it is right, run{commands.map((word) => <code key={word} data-testid={`check-email-set-${word}`}> uv run jf set-status {jobId} {word}</code>)}.
        </p>
      )}
    </div>
  );
}

function Counts({ summary, jobId, compact }: { summary: CheckEmailSummary; jobId: string; compact: boolean }) {
  const filed = summary.messages_filed;
  const contacts = summary.contacts_added;
  return (
    <>
      {summary.needs_review && (
        <p role="alert" data-testid="check-email-review">
          Needs your review: {plural(summary.contacts_changed, "existing contact was", "existing contacts were")} changed during the run. A check-email run only adds new contacts, so open
          <code> git diff tracker/contacts</code> and, unless you made the change, undo it with <code>git restore tracker/contacts</code> then <code>uv run jf index</code>. {UNDO_WARNING}
        </p>
      )}
      <p>{filed === 0 ? "No new messages were filed." : `${plural(filed, "message", "messages")} filed.`}{contacts > 0 ? ` ${plural(contacts, "contact", "contacts")} added.` : ""}</p>
      {summary.status_change && (
        <p data-testid="check-email-status">
          Status changed: {summary.status_change.from} → {summary.status_change.to}. To undo it before you commit: <code>git restore tracker/jobs/{jobId}/job.md</code> then <code>uv run jf index</code>. {UNDO_WARNING}
        </p>
      )}
      {summary.drafts === null && (
        <p data-testid="check-email-drafts">The manager could not count the drafts this run made. Open Gmail Drafts to see whether there are any. Nothing is sent.</p>
      )}
      {summary.drafts !== null && summary.drafts > 0 && (
        <p data-testid="check-email-drafts">
          The manager counted {plural(summary.drafts, "draft", "drafts")} that Claude was allowed to create in Gmail Drafts. Claude&apos;s own report is not used and Gmail was not read back: open Drafts to see what is there. Nothing is sent.
        </p>
      )}
      {summary.block === "over-cap" && <p role="alert" data-testid="check-email-over-cap">{OVER_CAP}</p>}
      <Attention summary={summary} jobId={jobId} compact={compact} />
      {trackerChanged(summary) && <p className="muted lm-hint">Nothing is committed. When you are happy with what was filed: <code>git add tracker/jobs/{jobId} tracker/contacts</code> and commit.</p>}
    </>
  );
}

function ResultLine({ run, jobId, compact }: { run: RunStatus; jobId: string; compact: boolean }) {
  if (run.state === "running") return null;
  const summary = run.check_email;
  if (run.state === "cancelled") {
    return (
      <div role={summary?.needs_review ? "alert" : "status"} data-testid="check-email-result">
        <p>Cancelled. Anything already filed stays; check the messages below.</p>
        {summary && <Counts summary={summary} jobId={jobId} compact={compact} />}
      </div>
    );
  }
  if (run.state === "failed") {
    return (
      <div role="alert" data-testid="check-email-result">
        <p>{(run.error && ERROR_TEXT[run.error]) || "The run did not finish."}{dollars(run.cost_usd)}</p>
        {summary && <Counts summary={summary} jobId={jobId} compact={compact} />}
        <p className="muted lm-hint">The last lines Claude wrote are in the run log, not on this page: they may quote an email.</p>
      </div>
    );
  }
  if (run.state !== "done" || !summary) return null;
  // The tracker is the evidence: its counts and status change are always shown. Claude's "Gmail was down" is believed only when the tracker did not change.
  const contradiction = summary.gmail_unavailable && contradictsGmailDown(summary);
  if (summary.gmail_unavailable && !contradiction) return <div role="status" data-testid="check-email-result"><p>{GMAIL_DOWN}{dollars(run.cost_usd)}</p></div>;
  return (
    <div role={contradiction || summary.needs_review ? "alert" : "status"} data-testid="check-email-result">
      {contradiction && <p role="alert" data-testid="check-email-contradiction">{CONTRADICTION}</p>}
      <p>{contradiction ? "Claude finished." : "Checked your Gmail."}{dollars(run.cost_usd)}</p>
      <Counts summary={summary} jobId={jobId} compact={compact} />
    </div>
  );
}

/** Presentation only, so a test can render each state. */
export function CheckEmailView(props: CheckEmailViewProps) {
  const { availability, jobId } = props;
  // The runner is shared by every job and both kinds: only a check-email run of this job is this section's to show.
  const mine = props.run.kind === "check-email" && props.run.job === jobId;
  // A run waiting in the queue refuses a start just as a running one does.
  const running = props.run.state === "running" || props.run.state === "queued";
  const busyElsewhere = running && !mine;
  const run = mine ? props.run : NO_RUN;
  const canRun = availability.available && !props.busy && !running;
  return (
    <section className="lm-checkmail" aria-label="Check email" data-testid="check-email-section">
      {mine && running ? (
        <>
          <p role="status">Claude is checking your Gmail for messages about {props.company}. This takes a few minutes; you can leave this page.</p>
          <button type="button" data-testid="check-email-cancel" onClick={props.onCancel}>Cancel</button>
        </>
      ) : (
        <div>
          <button type="button" className={props.compact ? "lm-quiet" : undefined} data-testid="check-email-run" disabled={!canRun} onClick={props.onRun}>Check email</button>
          {!props.compact && <p className="muted lm-hint">{CHECK_EMAIL_CONFIRM}</p>}
          {!availability.available && <p className="muted lm-hint" data-testid="check-email-unavailable">{availability.reason}{availability.hint ? ` ${availability.hint}` : ""}</p>}
        </div>
      )}
      {busyElsewhere && <p role="status" data-testid="check-email-busy">{BUSY}</p>}
      {props.error && <p role="alert" data-testid="check-email-error">{props.error}</p>}
      <ResultLine run={run} jobId={jobId} compact={props.compact === true} />
    </section>
  );
}

export interface CheckEmailPanelProps {
  csrf: string;
  jobId: string;
  company: string;
  initialRun: RunStatus;
  availability: Availability;
  compact?: boolean;
  /** Called once when this job's run ends having found a rejection for the owner (the run cannot set it itself). */
  onRejection?: () => void;
}

async function post(path: string, csrf: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json", "x-jf-csrf": csrf }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

/** This panel's own run: a check-email run of its job. The runner is shared, so the status of another job's run is only ever shown, never followed. */
const isMine = (run: RunStatus, jobId: string): boolean => run.kind === "check-email" && run.job === jobId;

export function CheckEmailPanel(props: CheckEmailPanelProps) {
  const router = useRouter();
  const { jobId } = props;
  // One shared poller serves every row of the dashboard. This job's own run is its status; when it has none, a run that is going or
  // waiting (another job's, or a search) is still shown, so the button reads "busy" as long as a start would be refused.
  const { status: scoped, runs, refresh } = useRunStatus(jobId, props.initialRun);
  const run = scoped.state !== "idle" ? scoped : (runs.find((candidate) => candidate.state === "running" || candidate.state === "queued") ?? scoped);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onRejection = useRef(props.onRejection);
  onRejection.current = props.onRejection;

  const previous = useRef(run);
  useEffect(() => {
    const before = previous.current;
    previous.current = run;
    if (before.state !== "running" || run.state === "running" || !isMine(before, jobId)) return;
    router.refresh(); // this panel's run just ended: the timeline and the messages are re-read
    if (isMine(run, jobId) && run.state === "done" && run.check_email?.needs_attention.includes("rejected")) onRejection.current?.();
  }, [run, jobId, router]);

  async function start() {
    if (!window.confirm(CHECK_EMAIL_CONFIRM)) return;
    setBusy(true);
    setError(null);
    const res = await post("/api/run", props.csrf, { kind: "check-email", job: jobId }).catch(() => null);
    setBusy(false);
    const status = res?.body.status as RunStatus | undefined;
    if (res && res.status === 202 && status) noteRunStarted(status);
    else setError(startError(res?.body.error, props.compact === true));
  }

  async function cancel() {
    // The run is named: with tailor jobs queued a bare cancel would be refused as ambiguous.
    await post("/api/run/cancel", props.csrf, run.run_id === null ? {} : { run_id: run.run_id }).catch(() => null);
    refresh();
  }

  return <CheckEmailView jobId={jobId} company={props.company} run={run} availability={props.availability} busy={busy} error={error} compact={props.compact} onRun={() => void start()} onCancel={() => void cancel()} />;
}

/** A start error as text. On a row the "nothing to search" refusal is one short line; the job page keeps the full sentence. */
function startError(error: unknown, compact: boolean): string {
  if (typeof error !== "string") return "That did not go through.";
  return compact && error === NO_SEEDS_MESSAGE ? NO_SEEDS_ROW_MESSAGE : error;
}
