"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useAction } from "@local/components/ActionForms";
import { RevealButton } from "@local/components/RevealButton";
import { BATCH_STATUSES, type PostingState } from "@local/lib/batch-jobs";
import { DRAFT_FILE_LABELS, ERROR_TEXT, MERGE_REMINDER, MOVES_TO_PURSUING_NOTE, POSTING_NOTES, REDRAFT_NOTE, approveConfirmFor, approveNoteFor, draftFileLabelsFor, elapsedText, generateConfirmFor, howToApproveFor } from "@local/lib/documents-copy";
import { casePreviewHref, draftPdfHref } from "@local/lib/draft-links";
import type { LinkLive } from "@local/lib/link-live";
import type { Outcome } from "@local/lib/outcome";
import { IDLE_RUN } from "@local/lib/run-activity";
import { noteRunStarted, useRunStatus } from "@local/lib/run-status-client";
import type { Availability, RunStatus } from "@local/lib/runner";

/** The statuses a tailor run accepts (one list, `KINDS.tailor.statuses`, which a test compares with this one); the job page uses it too. */
const DOCUMENT_STATUSES: ReadonlySet<string> = new Set(BATCH_STATUSES);

export interface DocumentsViewProps {
  /** The page's CSRF value, for Show in Finder; without it the Show in Finder buttons are left out. */
  csrf?: string;
  jobId: string;
  company: string;
  status: string;
  run: RunStatus;
  availability: Availability;
  /** Set when the job has no posting text (`postingState`). */
  posting?: PostingState;
  /** Every draft file is in the job folder. */
  draftReady: boolean;
  /** The draft files that exist in the job folder (names from `materials`; never job.md or fields.yaml). */
  draftFiles: readonly string[];
  hasLink: boolean;
  linkLive: LinkLive | null;
  branch: string | null;
  /** The case-study site is on (`site_on` from `jf local-data`). False hides the case page, link, merge and deploy words; absent reads as on. */
  siteOn?: boolean;
  /** When the browser panel approved this job (an ISO time from approve-ext.log), or absent. */
  approvedViaPanel?: string | null;
  /** The approved resume PDF in the job folder, by name. */
  finalResume?: string | null;
  /** The approved cover letter PDF in the job folder, by name. */
  finalCover?: string | null;
  /** Seconds since the run started, once the browser has counted; absent on the server's first draw. */
  elapsedSeconds?: number | null;
  actionBusy: boolean;
  actionOutcome: Outcome | null;
  onGenerate: () => void;
  onCancel: () => void;
  onApprove: () => void;
  onCheckAgain: () => void;
}

const BUSY_ELSEWHERE = "Claude is busy with another job. Wait for it to finish, then try again.";
const BUSY_OTHER_KIND = "Claude is busy checking email for this job. Wait for it to finish, then try again.";

const dollars = (cost: number | null) => (cost === null ? "" : ` Cost $${cost.toFixed(2)}.`);

/** The steps of a running draft: which files it has written so far. Names only; the run's text stays out of the page. */
function RunProgress({ run, elapsedSeconds, via, siteOn }: { run: RunStatus; elapsedSeconds?: number | null; via: string; siteOn: boolean }) {
  return (
    <div role="status" className="lm-run-progress" data-testid="docs-progress">
      <p>
        <span className="lm-pulse" aria-hidden="true" /> Claude is drafting your documents.
        {typeof elapsedSeconds === "number" && <span data-testid="docs-elapsed"> {elapsedText(elapsedSeconds)} so far.</span>}{via}
      </p>
      <ul className="lm-steps" role="list">
        {draftFileLabelsFor(siteOn, run.files).map(([name, label]) => {
          const done = run.files.includes(name);
          return <li key={name} data-done={done} data-testid="docs-step">{done ? "Written" : "Waiting"}: {label}</li>;
        })}
      </ul>
      <p className="muted lm-hint">This can take more than ten minutes. This page updates by itself, and you can leave it.</p>
    </div>
  );
}

function RunLine({ run, jobId, elapsedSeconds, siteOn }: { run: RunStatus; jobId: string; elapsedSeconds?: number | null; siteOn: boolean }) {
  const via = run.via === "extension" ? " Started from the browser panel." : "";
  if (run.state === "running") return <RunProgress run={run} elapsedSeconds={elapsedSeconds} via={via} siteOn={siteOn} />;
  if (run.state === "queued") return <p role="status" data-testid="docs-queued">Waiting in the queue (position {run.queue_position ?? 1}).{via}</p>;
  if (run.state === "cancelled") return <p role="status">Cancelled. Nothing was published.</p>;
  if (run.state === "failed") return <p role="alert">{run.refusal || (run.error && ERROR_TEXT[run.error]) || "The run did not finish."}{dollars(run.cost_usd)}</p>;
  if (run.state === "done") {
    const note = run.outcome === "ok" ? "Drafted." : "Claude finished but did not report a result; check the files.";
    return (
      <div role="status">
        <p>{note} Review the documents below, then approve.{dollars(run.cost_usd)}{via}</p>
        {run.files.length > 0 && <ul className="lm-list">{run.files.map((name) => <li key={name}>{name}</li>)}</ul>}
        <p className="muted lm-hint">Nothing is committed. When you are happy with the files: <code>git add tracker/jobs/{jobId}</code> and commit.</p>
      </div>
    );
  }
  return null;
}

const fileHref = (jobId: string, name: string) => `/api/file?job=${encodeURIComponent(jobId)}&name=${encodeURIComponent(name)}`;

/** The documents as they will look, each rendered on opening, in a new tab. */
function ReviewLinks({ jobId, csrf, status, finalResume, finalCover, siteOn }: { jobId: string; csrf?: string; status: string; finalResume?: string | null; finalCover?: string | null; siteOn: boolean }) {
  const approved = status === "tailored";
  // The case page and the stand-in link exist only with the site on.
  const casePage: ReadonlyArray<readonly [string | null, string]> = siteOn ? [[casePreviewHref(jobId), "Case page"]] : [];
  // An approved job opens the PDFs that are on file (approved) and, beside each, the current draft: Generate again can have replaced the drafts since.
  const links: ReadonlyArray<readonly [string | null, string]> = approved
    ? [
      [finalResume ? fileHref(jobId, finalResume) : null, "Resume PDF (approved)"],
      [draftPdfHref(jobId, "resume"), "Resume PDF (current draft)"],
      [finalCover ? fileHref(jobId, finalCover) : null, "Cover letter PDF (approved)"],
      [draftPdfHref(jobId, "cover"), "Cover letter PDF (current draft)"],
      ...casePage,
    ]
    : [
      [draftPdfHref(jobId, "resume"), "Resume PDF"],
      [draftPdfHref(jobId, "cover"), "Cover letter PDF"],
      ...casePage,
    ];
  return (
    <div data-testid="docs-review-links">
      <p className="lm-docs-review">
        {links.map(([href, label]) => href && (
          <a key={label} data-testid="docs-review-link" href={href} target="_blank" rel="noreferrer noopener">{label}</a>
        ))}
      </p>
      {approved && csrf !== undefined && (finalResume || finalCover) && (
        <ul className="lm-list lm-docs-reveal" data-testid="docs-reveal-list">
          {[[finalResume, "Resume PDF (approved)"], [finalCover, "Cover letter PDF (approved)"]].map(([name, label]) => name && (
            <li key={name}>{label} <RevealButton csrf={csrf} jobId={jobId} name={name} /></li>
          ))}
        </ul>
      )}
      {siteOn && (
        <p className="muted lm-hint">
          {approved ? "The current-draft resume and cover letter show a stand-in link until you approve again." : "The case-study link in these is a stand-in until you approve."}
        </p>
      )}
    </div>
  );
}

/** Each draft file by its friendly name, opened read-only in a tab through the UI file route (text, never executed). */
function DraftFiles({ jobId, present }: { jobId: string; present: readonly string[] }) {
  const rows = DRAFT_FILE_LABELS.filter(([name]) => present.includes(name));
  if (rows.length === 0) return null;
  return (
    <details className="lm-change" data-testid="docs-source-files">
      <summary>Source files</summary>
      <ul className="lm-list" data-testid="docs-draft-files">
        {rows.map(([name, label]) => (
          <li key={name}>
            <a href={fileHref(jobId, name)} target="_blank" rel="noreferrer noopener">{label}</a> <span className="muted">{name}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function HowToApprove({ siteOn }: { siteOn: boolean }) {
  return (
    <div>
      <p className="muted lm-hint"><strong>How to approve</strong></p>
      <ol className="lm-list" data-testid="docs-how-to-approve">
        {howToApproveFor(siteOn).map((text) => <li key={text}>{text}</li>)}
      </ol>
    </div>
  );
}

function LinkLine({ props }: { props: DocumentsViewProps }) {
  const { linkLive, branch } = props;
  if (props.siteOn === false || !props.hasLink) return null; // site off: a leftover link is no state of this job to report
  if (linkLive?.live) return <p role="status" data-testid="docs-link-live">Case-study link is live. Fill and attach can attach your resume.</p>;
  return (
    <div className="lm-docs-notlive" role="note" data-testid="docs-link-not-live">
      <p>Case-study link is not live yet{linkLive ? `: ${linkLive.reason}` : ""}. Your resume is not attached to applications until it is.</p>
      <p>{MERGE_REMINDER}{branch ? ` Branch: ${branch}.` : ""}</p>
      <button type="button" data-testid="docs-check-again" disabled={props.actionBusy} onClick={props.onCheckAgain}>Check again</button>
    </div>
  );
}

/** Presentation only, so a test can render each state. */
export function DocumentsView(props: DocumentsViewProps) {
  const { availability, status } = props;
  if (!DOCUMENT_STATUSES.has(status)) return null;
  const siteOn = props.siteOn !== false; // absent reads as on, as everywhere `site_on` is read
  // The runner is shared by every job and both kinds: another job's progress, files, cost and Cancel are not this job's to show,
  // and neither is a check-email run's (it has its own section under Messages).
  const elsewhere = props.run.job !== null && (props.run.job !== props.jobId || props.run.kind !== "tailor");
  const busyElsewhere = elsewhere && props.run.state === "running";
  const run = elsewhere ? IDLE_RUN : props.run;
  // A run waiting in the queue is as good as running here: the job is spoken for, so no second Generate and no Approve until it ends or is removed.
  const running = run.state === "running" || run.state === "queued";
  // A tailored job that is not applied can be redrafted (owner decision 2026-11-27); its status stays tailored until Approve documents.
  const redraft = status === "tailored";
  // A scored job is not pursued yet: Generate moves it to pursue first, and there is nothing to approve until it has been drafted.
  const scored = status === "scored";
  const canGenerate = !running;
  return (
    <section className="lm-docs" id="documents" aria-label="Documents" data-testid="docs-section">
      <RunLine run={run} jobId={props.jobId} elapsedSeconds={props.elapsedSeconds} siteOn={siteOn} />
      {props.draftReady && !running && !scored && <ReviewLinks jobId={props.jobId} csrf={props.csrf} status={status} finalResume={props.finalResume} finalCover={props.finalCover} siteOn={siteOn} />}
      {!running && <DraftFiles jobId={props.jobId} present={props.draftFiles} />}
      {busyElsewhere && <p role="status" data-testid="docs-busy-elsewhere">{props.run.job === props.jobId ? BUSY_OTHER_KIND : BUSY_ELSEWHERE}</p>}
      {canGenerate && (
        <div>
          <button type="button" className={props.draftReady || redraft ? undefined : "lm-primary"} data-testid="docs-generate" disabled={!availability.available || props.actionBusy || busyElsewhere} onClick={props.onGenerate}>
            {redraft ? "Generate again" : "Generate resume and cover letter"}
          </button>
          {props.posting && <p className="muted lm-hint" data-testid="docs-posting-note">{POSTING_NOTES[props.posting]}</p>}
          {scored && <p className="muted lm-hint" data-testid="docs-moves-note">{MOVES_TO_PURSUING_NOTE}</p>}
          {redraft && <p className="muted lm-hint" data-testid="docs-replace-note">{REDRAFT_NOTE}</p>}
          {!redraft && props.draftReady && <p className="muted lm-hint" data-testid="docs-replace-note">A draft is already in the job folder; generating again replaces it.</p>}
          {!availability.available && (
            <p className="muted lm-hint" data-testid="docs-unavailable">{availability.reason}{availability.hint ? ` ${availability.hint}` : ""}</p>
          )}
        </div>
      )}
      {running && <button type="button" data-testid="docs-cancel" onClick={props.onCancel}>Cancel</button>}
      {props.draftReady && !running && !scored && (
        <div>
          <button type="button" className="lm-primary" data-testid="docs-approve" disabled={props.actionBusy || busyElsewhere} onClick={props.onApprove}>
            {redraft ? "Approve documents again" : "Approve documents"}
          </button>
          <p className="muted lm-hint">{approveNoteFor(status, siteOn)}</p>
        </div>
      )}
      {status === "pursue" && !running && <HowToApprove siteOn={siteOn} />}
      {status === "tailored" && (
        <>
          <p data-testid="docs-approved">Documents are approved.{props.hasLink || !siteOn ? "" : " There is no case-study link on file for this job."}</p>
          {props.approvedViaPanel && <p className="muted lm-hint" data-testid="docs-approved-via">Approved from the browser panel on {props.approvedViaPanel.slice(0, 10)}.</p>}
          <p className="muted lm-hint">To redo them, press Generate again, edit the files by hand, or run <code>/jf-tailor {props.jobId}</code> in a Claude Code session.</p>
          <LinkLine props={props} />
        </>
      )}
      <div aria-live="polite" data-testid="docs-outcome">
        {props.actionOutcome && (
          <div role={props.actionOutcome.tone === "ok" ? "status" : "alert"} data-tone={props.actionOutcome.tone}>
            {props.actionOutcome.text.map((line, i) => <p key={i}>{line}</p>)}
          </div>
        )}
      </div>
    </section>
  );
}

export interface DocumentsPanelProps {
  csrf: string;
  jobId: string;
  company: string;
  status: string;
  initialRun: RunStatus;
  availability: Availability;
  /** Set when the job has no posting text (`postingState`). */
  posting?: PostingState;
  draftReady: boolean;
  draftFiles: readonly string[];
  hasLink: boolean;
  initialLinkLive: LinkLive | null;
  branch: string | null;
  /** `site_on` from `jf local-data`; absent reads as on. */
  siteOn?: boolean;
  approvedViaPanel?: string | null;
  /** The approved resume PDF in the job folder, by name. */
  finalResume?: string | null;
  /** The approved cover letter PDF in the job folder, by name. */
  finalCover?: string | null;
}

async function post(path: string, csrf: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json", "x-jf-csrf": csrf }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

export function DocumentsPanel(props: DocumentsPanelProps) {
  const router = useRouter();
  const approve = useAction(props.csrf);
  // This job's own run from the one shared poller (another job's run being active does not change it). Until the poller has answered, the
  // page's first status stands, but only when it is about this job.
  const { status: run, refresh } = useRunStatus(props.jobId, props.initialRun.job === props.jobId ? props.initialRun : IDLE_RUN);
  const [linkLive, setLinkLive] = useState<LinkLive | null>(props.initialLinkLive);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [busy, setBusy] = useState(false);

  const [elapsed, setElapsed] = useState<number | null>(null);
  useEffect(() => {
    if (run.state !== "running" || run.started_at === null) {
      setElapsed(null);
      return undefined;
    }
    const started = Date.parse(run.started_at);
    const tick = () => setElapsed((Date.now() - started) / 1000);
    tick();
    const timer = setInterval(tick, 1_000);
    return () => clearInterval(timer);
  }, [run.state, run.started_at]);

  const previous = useRef(run.state);
  useEffect(() => {
    if (previous.current === "running" && run.state !== "running") router.refresh(); // a run just ended: re-read the files
    previous.current = run.state;
  }, [run.state, router]);

  async function generate() {
    if (!window.confirm(generateConfirmFor(props.status))) return;
    setBusy(true);
    const res = await post("/api/run", props.csrf, { kind: "tailor", job: props.jobId }).catch(() => null);
    setBusy(false);
    if (res === null) return setOutcome({ tone: "error", text: ["That did not go through."] });
    const status = res.body.status as RunStatus | undefined;
    if (res.status === 202 && status) {
      setOutcome(null);
      noteRunStarted(status); // the run panel and this section show it at once
    } else {
      setOutcome({ tone: "error", text: [typeof res.body.error === "string" ? res.body.error : "That did not go through."] });
    }
  }

  async function cancel() {
    // Several runs may be active or queued, so the run is named; a bare cancel would be refused.
    await post("/api/run/cancel", props.csrf, run.run_id === null ? {} : { run_id: run.run_id }).catch(() => null);
    refresh();
  }

  async function checkAgain() {
    setBusy(true);
    const res = await post("/api/link-check", props.csrf, { job: props.jobId }).catch(() => null);
    setBusy(false);
    if (res && res.status === 200 && typeof res.body.live === "boolean") setLinkLive({ live: res.body.live, reason: String(res.body.reason ?? "") });
    else setOutcome({ tone: "error", text: [typeof res?.body.error === "string" ? res.body.error : "The check did not run."] });
  }

  function approveDocs() {
    if (!window.confirm(approveConfirmFor(props.status, props.company, props.siteOn !== false))) return;
    void approve.send({ action: "tailor-finalize", job: props.jobId });
  }

  return (
    <DocumentsView
      csrf={props.csrf} jobId={props.jobId} company={props.company} status={props.status} run={run} availability={props.availability} posting={props.posting} draftReady={props.draftReady} draftFiles={props.draftFiles}
      hasLink={props.hasLink} linkLive={linkLive} branch={props.branch} siteOn={props.siteOn} approvedViaPanel={props.approvedViaPanel} finalResume={props.finalResume} finalCover={props.finalCover} actionBusy={busy || approve.pending}
      actionOutcome={approve.outcome ?? outcome} elapsedSeconds={elapsed}
      onGenerate={() => void generate()} onCancel={() => void cancel()} onApprove={approveDocs} onCheckAgain={() => void checkAgain()}
    />
  );
}
