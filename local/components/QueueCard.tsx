import Link from "next/link";
import { FindLinkButton, type FindLinkProps } from "@local/components/FindLinkButton";
import { applicationUrl } from "@local/lib/apply-url";
import { sourceLabel, sourcesChip } from "@/lib/sources";
import { stageSummary } from "@local/lib/stages";
import type { Enums, LocalJob } from "@local/lib/types";

type QueueJob = Pick<LocalJob, "id" | "company" | "title" | "status" | "score" | "apply_url" | "urls" | "sources">;

/**
 * One job in the queue. The whole card is one click target: the company name is the card's single link, stretched over
 * it with CSS (`.stretch::after`). "Open application" is a second, separate link above it (z-index), never nested in the
 * first, so both work with a mouse and the keyboard.
 */
export function QueueCard({ job, enums, findLink }: { job: QueueJob; enums: Pick<Enums, "stages" | "status_labels">; findLink?: FindLinkProps }) {
  const link = applicationUrl(job);
  const via = sourcesChip(job.sources);
  const href = "url" in link ? link.url : null;
  return (
    <li className="job-card" data-stretch="" data-testid="queue-card">
      <h2 className="job-card-company">
        <Link className="stretch" href={`/jobs/${job.id}`}>{job.company}</Link>
      </h2>
      <p className="job-card-role">{job.title}</p>
      <p className="job-card-meta">
        <span className="chip">{stageSummary(job.status, enums)}</span>
        <span>score <span className="row-score">{job.score ?? "–"}</span></span>
        {via && <span className="chip" title={(job.sources ?? []).map(sourceLabel).join(", ")}>{via}</span>}
      </p>
      <p className="job-card-links lm-queue-link">
        {href ? (
          <a className="case-link" href={href} target="_blank" rel="noreferrer noopener">Open application</a>
        ) : (
          <>
            <span className="chip" data-tone="due">Needs an application link</span> <span className="muted">Open the job to add one.</span>
            {findLink && "reason" in link && link.reason === "linkedin-only" && <> <FindLinkButton csrf={findLink.csrf} job={job.id} availability={findLink.availability} /></>}
          </>
        )}
      </p>
    </li>
  );
}
