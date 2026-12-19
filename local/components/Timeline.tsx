import type { ReactNode } from "react";
import { stageView } from "@local/lib/stages";
import { timelineSteps, type StepState, type TimelineJob, type TimelineStep } from "@local/lib/timeline";
import type { Enums } from "@local/lib/types";

const STATE_WORD: Record<StepState, string> = { done: "Done", current: "Current", "not-yet": "Not yet", skipped: "Skipped" };
const APPROXIMATE_NOTE = "approximate: from file modification times";

export interface TimelineProps {
  job: TimelineJob;
  enums: Pick<Enums, "stages" | "status_labels">;
  today: string;
  /** The case-study site is on (`site_on`); false makes four draft files a complete draft. Absent reads as on. */
  siteOn?: boolean;
  /** Extra content under a step, by step id. The Documents step carries the runner buttons. */
  slots?: Partial<Record<TimelineStep["id"], ReactNode>>;
}

function Step({ step, slot }: { step: TimelineStep; slot: ReactNode }) {
  return (
    <li data-state={step.state} data-step={step.id} aria-current={step.state === "current" ? "step" : undefined}>
      <span className="lm-tl-dot" aria-hidden="true" />
      <div className="lm-tl-body">
        <h3 className="lm-tl-title">
          {step.title} <span className="lm-tl-state">{STATE_WORD[step.state]}</span>
        </h3>
        <p className="lm-tl-meta">
          {step.date && <time dateTime={step.date} title={step.approximate ? APPROXIMATE_NOTE : undefined}>{step.date}{step.approximate ? " (approx.)" : ""}</time>}
          {step.date && step.detail ? " · " : ""}
          {step.detail}
        </p>
        {slot}
      </div>
    </li>
  );
}

/** Reviewed -> documents -> form -> submitted -> responses -> follow-up, with where the job stands. */
export function Timeline({ job, enums, today, siteOn = true, slots = {} }: TimelineProps) {
  const steps = timelineSteps(job, enums, today, siteOn);
  const view = stageView(job.status, enums);
  return (
    <section className="lm-timeline" aria-label="Timeline" data-testid="timeline" data-stage={view.stage?.id}>
      <ol className="lm-tl-steps">{steps.map((step) => <Step key={step.id} step={step} slot={slots[step.id] ?? null} />)}</ol>
    </section>
  );
}
