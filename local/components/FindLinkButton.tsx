"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { FIND_LINK_CONFIRM } from "@local/lib/documents-copy";
import { failureLines, linkBody, postJson, type Post } from "@local/lib/find-client";
import { FAILED, type Outcome } from "@local/lib/outcome";
import { linkRunEnded } from "@local/lib/run-activity";
import { noteRunStarted, useRunStatus } from "@local/lib/run-status-client";
import type { Availability, RunStatus } from "@local/lib/runner";

/** What "Find application link" needs: the page's CSRF value, and whether a link search could start. Absent, there is no such button. */
export interface FindLinkProps {
  csrf: string;
  availability: Availability;
}

const STARTED = "Claude is looking for the application page. Watch the run panel; a link it finds waits here for you to confirm.";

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
      return { tone: "ok", text: [STARTED] };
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
}

/** Presentation only, so a test can render each state. */
export function FindLinkView({ availability, busy, outcome, onFind }: FindLinkViewProps) {
  return (
    <span className="lm-find-link">
      <button type="button" data-testid="find-link" disabled={busy || !availability.available} onClick={onFind}>Find application link</button>
      {!availability.available && <span className="muted lm-hint" data-testid="find-link-unavailable"> {availability.reason}</span>}
      {outcome && outcome.text.length > 0 && (
        <span className="lm-find-link-outcome" role={outcome.tone === "error" ? "alert" : "status"} data-tone={outcome.tone}>{outcome.text.join(" ")}</span>
      )}
    </span>
  );
}

/** "Find application link" for a job whose postings are all on LinkedIn. */
export function FindLinkButton({ csrf, job, availability }: { csrf: string; job: string; availability: Availability }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const { runs } = useRunStatus();

  // This button's own run (the id from its 202) ended: re-read the job page, where a link the run suggested waits for confirmation.
  const ended = linkRunEnded(runs, runId);
  useEffect(() => {
    if (!ended) return;
    setRunId(null);
    router.refresh();
  }, [ended, router]);

  async function find() {
    setBusy(true);
    const result = await startLinkFind(postJson, csrf, job, (message) => window.confirm(message), (status) => {
      setRunId(status?.run_id ?? null);
      noteRunStarted(status);
    });
    setBusy(false);
    if (result !== null) setOutcome(result);
  }

  return <FindLinkView availability={availability} busy={busy} outcome={outcome} onFind={() => void find()} />;
}
