import type { ReactNode } from "react";
import { shortDay } from "@/lib/applied";
import type { RowItem } from "@/lib/rows";
import type { SharedJob } from "@/lib/types";

/** The word shown for a status. The hosted page shows the raw status; the local manager passes its stage labels. */
export type StatusLabel = (status: string) => string;

/** One job as a compact row: who and what, then status, score and the next step. With `href` the whole row is one link. */
export function JobRow({ job, href, statusLabel, via }: { job: SharedJob; href?: string; statusLabel?: StatusLabel; via?: string | null }) {
  const next = [job.next_action, job.next_action_due ? shortDay(job.next_action_due) : null].filter(Boolean).join(" · ");
  return (
    <div className="row" data-stretch={href ? "" : undefined}>
      <div className="row-main">
        {href ? <a className="row-company stretch" href={href}>{job.company}</a> : <span className="row-company">{job.company}</span>}
        <span className="row-role">{job.title}</span>
      </div>
      <div className="row-meta">
        <span className="chip" data-tone="status">{statusLabel ? statusLabel(job.status) : job.status}</span>
        <span className="row-score" title="Score">{job.score ?? "–"}</span>
        {via && <span className="chip">{via}</span>}
        {next && <span className="row-next">{next}</span>}
      </div>
    </div>
  );
}

/** The text the filter box searches for one job. */
export const haystackOf = (job: SharedJob): string => `${job.company} ${job.title} ${job.status}`.toLowerCase();

/** Rows for a list: the default row, or whatever `render` makes of the job (the local manager's expandable row). */
export function rowItems(jobs: readonly SharedJob[], render?: (job: SharedJob) => ReactNode, href?: (id: string) => string | undefined, statusLabel?: StatusLabel, via?: (id: string) => string | null): RowItem<ReactNode>[] {
  return jobs.map((job) => ({ id: job.id, haystack: haystackOf(job), score: job.score, node: render ? render(job) : <JobRow job={job} href={href?.(job.id)} statusLabel={statusLabel} via={via?.(job.id)} /> }));
}
