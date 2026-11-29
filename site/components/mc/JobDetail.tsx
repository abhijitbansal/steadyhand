import { shortDay } from "@/lib/applied";
import { liveComments } from "@/lib/history";
import { safeHref } from "@/lib/safe-url";
import { sourceLabel } from "@/lib/sources";
import type { OwnerJob } from "@/lib/types";

export function JobDetail({ job }: { job: OwnerJob }) {
  return (
    <details>
      <summary>{job.company} — {job.title} <span className="muted">({job.status}, {job.score ?? "–"})</span></summary>
      {(job.sources ?? []).length > 0 && <p className="muted">Found via: {(job.sources ?? []).map(sourceLabel).join(", ")}</p>}
      {job.urls.length > 0 && (
        <ul>
          {job.urls.map((u, i) => {
            const href = safeHref(u);
            return <li key={i}>{href ? <a href={href} target="_blank" rel="noreferrer noopener">{u}</a> : u}</li>;
          })}
        </ul>
      )}
      {job.score_reasons.length > 0 && <ul>{job.score_reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>}
      <JobComments history={job.history ?? []} />
      {job.messages.map((m, i) => (
        <article key={i}>
          <h4>{m.date} · {m.direction === "in" ? "from" : "to"} {m.counterpart} · {m.channel}</h4>
          <p><strong>{m.subject}</strong></p>
          {m.body === null ? <p className="muted">Form fields kept on the local machine.</p> : <p style={{ whiteSpace: "pre-wrap" }}>{m.body}</p>}
        </article>
      ))}
    </details>
  );
}

/** The owner's comments on the job, newest first; deleted ones never reach the bundle's text and are left out here. */
function JobComments({ history }: { history: OwnerJob["history"] }) {
  const comments = liveComments(history);
  if (comments.length === 0) return null;
  return (
    <section aria-label="Comments">
      <h4>Comments</h4>
      <ul>
        {comments.map((c) => (
          <li key={c.index}>
            <time dateTime={c.date}>{shortDay(c.date)}</time> <span className="history-comment">{c.note}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

