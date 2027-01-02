"use client";

import Link from "next/link";
import { useState } from "react";
import { askForRun, type ChromeLike } from "@local/lib/apply-open";
import { type ApplyProgress, isGoing, progressText, stopRun, useApplyProgress } from "@local/lib/apply-run-client";

const STEPS_SHOWN = 4;
const INTRO = "Claude opens the form, attaches this job's resume and cover letter and fills your saved answers. It asks you the rest in the Steadyhand panel. You submit it yourself.";

export interface ApplyRunViewProps {
  jobId: string;
  /** Why this job cannot be applied to with Claude now, or null. */
  blocked: string | null;
  /** The manager's one apply run, of this job or another. */
  run: ApplyProgress | null;
  busy: "" | "start" | "stop";
  note: { tone: "ok" | "error"; text: string } | null;
  onStart: () => void;
  onStop: () => void;
}

function Progress({ run, busy, onStop }: Pick<ApplyRunViewProps, "busy" | "onStop"> & { run: ApplyProgress }) {
  return (
    <>
      <p role="status" data-testid="apply-run-progress" data-state={run.state}>{progressText(run)}</p>
      {isGoing(run) && run.steps.length > 0 && <ul className="lm-steps">{run.steps.slice(-STEPS_SHOWN).map((step, i) => <li key={i}>{step.label}</li>)}</ul>}
      {isGoing(run) && <button type="button" className="lm-run-btn" data-testid="apply-run-stop" disabled={busy === "stop" || run.reason !== null} onClick={onStop}>Stop</button>}
    </>
  );
}

/** Presentation only, so a test can render each state. */
export function ApplyRunView({ jobId, blocked, run, busy, note, onStart, onStop }: ApplyRunViewProps) {
  const own = run?.job === jobId ? run : null;
  const other = own === null && isGoing(run) ? run : null;
  return (
    <section className="lm-apply" aria-label="Apply with Claude" data-testid="apply-run">
      {own && <Progress run={own} busy={busy} onStop={onStop} />}
      {!isGoing(own) && (
        <button type="button" className="lm-run-btn" data-testid="apply-run-start" disabled={blocked !== null || other !== null || busy !== ""} onClick={onStart}>
          {own ? "Apply again with Claude" : "Apply with Claude"}
        </button>
      )}
      {own === null && blocked === null && other === null && <p className="muted lm-hint">{INTRO}</p>}
      {!isGoing(own) && blocked !== null && <p className="muted lm-hint">{blocked}</p>}
      {other && <p className="muted lm-hint">Claude is filling another application. <Link href={`/jobs/${other.job}`}>Open that job</Link></p>}
      <div aria-live="polite">{note && !isGoing(own) && <p role="status" data-tone={note.tone}>{note.text}</p>}{note?.tone === "error" && isGoing(own) && <p role="alert" data-tone="error">{note.text}</p>}</div>
    </section>
  );
}

/** Apply with Claude on the job page: hands the job to the extension's panel, then follows the run and can stop it. */
export function ApplyRunStatus({ csrf, jobId, blocked }: { csrf: string; jobId: string; blocked: string | null }) {
  const [run, lookNow] = useApplyProgress();
  const [busy, setBusy] = useState<ApplyRunViewProps["busy"]>("");
  const [note, setNote] = useState<ApplyRunViewProps["note"]>(null);
  const press = async (what: "start" | "stop", work: () => Promise<ApplyRunViewProps["note"]>) => {
    if (busy !== "") return;
    setBusy(what);
    setNote(null);
    setNote(await work());
    setBusy("");
    lookNow();
  };
  const onStart = () => void press("start", async () => {
    const { ok, message } = await askForRun({ jobId, chrome: (globalThis as { chrome?: ChromeLike }).chrome });
    return { tone: ok ? "ok" : "error", text: message };
  });
  const onStop = () => void press("stop", async () => {
    const problem = await stopRun(csrf, jobId);
    return problem === null ? null : { tone: "error", text: problem };
  });
  return <ApplyRunView jobId={jobId} blocked={blocked} run={run} busy={busy} note={note} onStart={onStart} onStop={onStop} />;
}
