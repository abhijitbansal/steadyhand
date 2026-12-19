"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { LinkedInHint } from "@local/components/LinkedInHint";
import { FIND_LINK_CONFIRM, LINK_LOOKING, LINK_READING, NO_LINK_FOUND } from "@local/lib/documents-copy";
import { failureLines, linkBody, postJson, type Post } from "@local/lib/find-client";
import { FAILED, type Outcome } from "@local/lib/outcome";
import { linkRunEnded, linkRunNote, type LinkRunNote } from "@local/lib/run-activity";
import { noteRunStarted, useRunStatus } from "@local/lib/run-status-client";
import type { Availability, RunStatus } from "@local/lib/runner";

/** What "Find application link" needs: the page's CSRF value, and whether a link search could start. Absent, there is no such button. */
export interface FindLinkProps {
  csrf: string;
  availability: Availability;
  /** When the server began reading the page's data; without it a finished run is taken to be in that data. */
  readAt?: number;
}

/**
 * Start a link search for one job after the confirm; null when the owner declined it. On a 202 `announce` gets the run's status (the run
 * panel shows it at once); it does nothing else.
 */
export async function startLinkFind(
  post: Post, csrf: string, job: string, confirm: (message: string) => boolean, announce: (status: RunStatus | undefined) => void = noteRunStarted,
): Promise<Outcome | null> {
  if (!confirm(FIND_LINK_CONFIRM)) return null;
  try {
    const res = await post("/api/run", csrf, linkBody(job));
    if (res.status === 202) {
      announce(typeof res.body.status === "object" && res.body.status !== null ? (res.body.status as RunStatus) : undefined);
      return { tone: "ok", text: [LINK_LOOKING] };
    }
    return { tone: "error", text: [failureLines(res.body)[0]] };
  } catch {
    return { tone: "error", text: [FAILED] };
  }
}

export interface FindLinkViewProps {
  availability: Availability;
  busy: boolean;
  outcome: Outcome | null;
  onFind: () => void;
  /** What this job's newest link run has to say. */
  note?: LinkRunNote | null;
  /** The job's LinkedIn posting, offered when the search did not give a link. */
  posting?: string | null;
}

function Said({ tone, text }: { tone: Outcome["tone"]; text: string }) {
  return <span className="lm-find-link-outcome" role={tone === "error" ? "alert" : "status"} data-tone={tone}>{text}</span>;
}

/** A refused press speaks first; then the run itself; the answer to a press fills the moment before the run is listed. */
function FindLinkSaid({ outcome, note, posting }: Pick<FindLinkViewProps, "outcome" | "note" | "posting">) {
  if (outcome?.tone === "error" || !note) return outcome && outcome.text.length > 0 ? <Said tone={outcome.tone} text={outcome.text.join(" ")} /> : null;
  if (note.state === "looking") return <Said tone="ok" text={LINK_LOOKING} />;
  if (note.state === "reading") return <Said tone="ok" text={LINK_READING} />;
  return (
    <>
      <Said tone={note.state === "failed" ? "error" : "warn"} text={note.state === "failed" ? note.text : NO_LINK_FOUND} />
      <LinkedInHint posting={posting} />
    </>
  );
}

/** Presentation only, so a test can render each state. */
export function FindLinkView({ availability, busy, outcome, onFind, note, posting }: FindLinkViewProps) {
  return (
    <span className="lm-find-link">
      <button type="button" data-testid="find-link" disabled={busy || !availability.available} onClick={onFind}>Find application link</button>
      {!availability.available && <span className="muted lm-hint" data-testid="find-link-unavailable"> {availability.reason}</span>}
      <FindLinkSaid outcome={outcome} note={note} posting={posting} />
    </span>
  );
}

/** "Find application link" for a job whose postings are all on LinkedIn. */
export function FindLinkButton({ csrf, job, availability, readAt, suggested = false, posting }: FindLinkProps & { job: string; suggested?: boolean; posting?: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const { runs } = useRunStatus();

  // This button's own run (the id from its 202) ended: drop the answer to the press, which is stale now, and re-read the job page, where a
  // link the run suggested waits for confirmation.
  const ended = linkRunEnded(runs, runId);
  useEffect(() => {
    if (!ended) return;
    setRunId(null);
    setOutcome(null);
    router.refresh();
  }, [ended, router]);

  async function find() {
    setBusy(true);
    setOutcome(null);
    const result = await startLinkFind(postJson, csrf, job, (message) => window.confirm(message), (status) => {
      setRunId(status?.run_id ?? null);
      noteRunStarted(status);
    });
    setBusy(false);
    if (result !== null) setOutcome(result);
  }

  return <FindLinkView availability={availability} busy={busy} outcome={outcome} note={linkRunNote(runs, job, suggested, readAt)} posting={posting} onFind={() => void find()} />;
}
