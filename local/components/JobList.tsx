import Link from "next/link";
import { shortDay } from "@/lib/applied";
import { sourceLabel, sourcesChip } from "@/lib/sources";
import { ActionPanel } from "./ActionForms";
import { stageSummary } from "@local/lib/stages";
import { panelJob, type View } from "@local/lib/view";
import type { LocalJob } from "@local/lib/types";

/**
 * One job in the All jobs and Past lists: the compact row, which opens to the job's quick actions (stage, reminder,
 * the raw status behind Advanced). The shared row of the hosted page has no actions; this one is the owner's.
 */
export function OwnerRow({ job, view }: { job: LocalJob; view: View }) {
  const via = sourcesChip(job.sources);
  const next = [job.next_action, job.next_action_due ? shortDay(job.next_action_due) : null].filter(Boolean).join(" · ");
  return (
    <details className="lm-row">
      <summary className="row">
        <span className="row-main">
          <span className="row-company lm-name">{job.company}</span>
          <span className="row-role">{job.title}</span>
        </span>
        <span className="row-meta">
          <span className="chip" data-tone="status">{stageSummary(job.status, view.data.enums)}</span>
          <span className="row-score" title="Score">{job.score ?? "–"}</span>
          {via && <span className="chip" title={(job.sources ?? []).map(sourceLabel).join(", ")}>{via}</span>}
          {next && <span className="row-next">{next}</span>}
        </span>
      </summary>
      <div className="lm-row-body">
        <p><Link href={`/jobs/${job.id}`}>Open job page</Link></p>
        <ActionPanel
          csrf={view.csrf}
          job={panelJob(job)}
          enums={view.data.enums}
          today={view.today}
          followUpDue={view.followUpDue}
          sections={["stage", "next", "advanced"]}
        />
      </div>
    </details>
  );
}
