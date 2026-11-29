"use client";

import { useState } from "react";
import { AddToCalendar } from "@local/components/AddToCalendar";
import { CheckEmailPanel } from "@local/components/CheckEmailPanel";
import { DismissControl, type DismissHandoff } from "@local/components/DismissControl";
import type { Availability, RunStatus } from "@local/lib/runner";

export interface NeedsActionRowProps {
  job: string;
  company: string;
  action: string | null;
  due: string | null;
  csrf: string;
  today: string;
  status: string;
  transitions: Readonly<Record<string, readonly string[]>>;
  statusLabels: Readonly<Record<string, string>>;
  initialRun: RunStatus;
  /** Whether a Check email run could start for this job; null when that could not be worked out, and the row then has no Check email. */
  availability: Availability | null;
}

/**
 * The controls under one Needs action row: Dismiss, Check email and Add to calendar. Check email is the job page's own panel (same route, same
 * confirm with its cost, same result). A run cannot set `rejected` itself, so when one ends reporting a rejection the Dismiss form opens here
 * with "Got a rejection" picked and the stage box left for the owner to tick: a mail may be forged, so a model's report never closes a job by itself.
 */
export function NeedsActionRowControls(p: NeedsActionRowProps) {
  const [handoff, setHandoff] = useState<DismissHandoff | null>(null);
  return (
    <div className="lm-row-actions">
      <DismissControl job={p.job} csrf={p.csrf} today={p.today} status={p.status} transitions={p.transitions} statusLabels={p.statusLabels} handoff={handoff} />
      {p.availability && (
        <CheckEmailPanel csrf={p.csrf} jobId={p.job} company={p.company} initialRun={p.initialRun} availability={p.availability} compact onRejection={() => setHandoff({ preset: "rejected" })} />
      )}
      <AddToCalendar jobId={p.job} company={p.company} action={p.action} due={p.due} />
    </div>
  );
}
