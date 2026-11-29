import { safeHref } from "@/lib/safe-url";
import { sourceLabel } from "@/lib/sources";
import type { LocalField, LocalJob, LocalMessage } from "@local/lib/types";

const DASH = "–";

/** "Auto search (company job board), LinkedIn job alert · 2026-10-12": every source's label, then the day it was found. */
function foundVia(job: Pick<LocalJob, "sources" | "found">): string | null {
  return [(job.sources ?? []).map(sourceLabel).join(", "), job.found].filter(Boolean).join(" · ") || null;
}

export function Facts({ job }: { job: LocalJob }) {
  const rows: [string, string | number | null][] = [
    ["Status", job.status], ["Score", job.score === null ? null : `${job.score}${job.score_band ? ` (${job.score_band})` : ""}`],
    ["Found via", foundVia(job)], ["Applied", job.applied_on], ["Follow-up reminder", job.next_action], ["Reminder due", job.next_action_due],
    ["Location", [job.location, job.remote].filter(Boolean).join(" · ") || null], ["Apply method", job.apply_method],
    ["ATS", job.ats], ["Posted pay", job.comp_posted],
  ];
  const href = job.apply_url ? safeHref(job.apply_url) : null;
  return (
    <dl className="lm-facts">
      {rows.map(([label, value]) => (
        <div key={label}><dt>{label}</dt><dd>{value ?? DASH}</dd></div>
      ))}
      <div><dt>Application link</dt><dd>{href ? <a href={href} target="_blank" rel="noreferrer noopener">{job.apply_url}</a> : (job.apply_url ?? DASH)}</dd></div>
    </dl>
  );
}

export function Reasons({ reasons }: { reasons: string[] }) {
  if (reasons.length === 0) return <p className="muted">No score reasons recorded.</p>;
  return <ul className="lm-list">{reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>;
}

export function Messages({ messages }: { messages: LocalMessage[] }) {
  if (messages.length === 0) return <p className="muted">No messages yet.</p>;
  return (
    <div className="lm-messages">
      {messages.map((m) => (
        <article key={m.file}>
          <h3>{m.date ?? DASH} · {m.direction === "in" ? "from" : "to"} {m.counterpart ?? DASH} · {m.channel}</h3>
          {m.subject && <p><strong className="lm-wrap">{m.subject}</strong></p>}
          <p className="lm-body">{m.body}</p>
        </article>
      ))}
    </div>
  );
}

const display = (value: unknown): string => {
  if (value === null || value === undefined || value === "") return DASH;
  return Array.isArray(value) ? value.map(String).join(", ") : String(value);
};

export function ApplicationRecord({ missing, fields }: { missing: string[]; fields: LocalField[] | null }) {
  return (
    <>
      {missing.length === 0 ? (
        <p className="muted">The application record is complete.</p>
      ) : (
        <>
          <p className="muted">Still missing from the application record:</p>
          <ul className="lm-list">{missing.map((m, i) => <li key={i}>{m}</li>)}</ul>
        </>
      )}
      {fields && fields.length > 0 && (
        <div className="table-wrap">
          <table className="stack">
            <thead><tr><th>Field</th><th>Value</th><th>Source</th><th>Read back</th></tr></thead>
            <tbody>
              {fields.map((f, i) => (
                <tr key={i}>
                  <td className="lm-wrap" data-label="Field">{f.label ?? DASH}</td>
                  <td className="lm-wrap" data-label="Value">{display(f.value)}</td>
                  <td data-label="Source">{f.source ?? DASH}</td>
                  <td data-label="Read back">{f.read_back === null ? DASH : f.read_back ? "yes" : "no"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function Materials({ job }: { job: LocalJob }) {
  if (job.materials.length === 0) return <p className="muted">No files in this job folder yet.</p>;
  return (
    <ul className="lm-list">
      {job.materials.map((name) => (
        <li key={name}>
          <a href={`/api/file?job=${encodeURIComponent(job.id)}&name=${encodeURIComponent(name)}`} target="_blank" rel="noreferrer noopener" className="lm-wrap">{name}</a>
        </li>
      ))}
    </ul>
  );
}

export function Urls({ urls }: { urls: string[] }) {
  if (urls.length === 0) return null;
  return (
    <ul className="lm-list">
      {urls.map((u, i) => {
        const href = safeHref(u);
        return <li key={i} className="lm-wrap">{href ? <a href={href} target="_blank" rel="noreferrer noopener">{u}</a> : u}</li>;
      })}
    </ul>
  );
}
