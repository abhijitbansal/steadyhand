import type { LinkStat } from "@/lib/db";
import { pageHref, pdfHref } from "@/lib/links";
import { LocalTime } from "./LocalTime";

function Open({ stat }: { stat: LinkStat }) {
  const page = stat.revoked ? null : pageHref(stat.token);
  const pdf = stat.revoked ? null : pdfHref(stat.token);
  if (!page || !pdf) return <>–</>;
  return (
    <>
      <a href={page} target="_blank" rel="noopener noreferrer">Open page</a> · <a href={pdf} target="_blank" rel="noopener noreferrer">PDF</a>
    </>
  );
}

export function LinkAnalytics({ stats, now }: { stats: LinkStat[] | null; now: number }) {
  if (stats === null) return <p className="muted">Link analytics unavailable right now.</p>;
  if (stats.length === 0) return <p className="muted">No links yet.</p>;
  return (
    <div className="table-wrap">
      <table>
        <thead><tr><th>Company</th><th>Kind</th><th>Human opens</th><th>PDF downloads</th><th>Last human open</th><th>Scanner / unfurl</th><th>First hit</th><th>State</th><th>Open (not counted)</th></tr></thead>
        <tbody>
          {stats.map((s) => (
            <tr key={s.token}>
              <td>{s.alias}</td><td>{s.kind ?? "–"}</td><td>{s.human}</td><td>{s.pdf}</td><td><LocalTime iso={s.last_human} now={now} /></td>
              <td>{s.scanner} / {s.unfurl}</td><td><LocalTime iso={s.first_open} now={now} /></td><td>{s.revoked ? `revoked ${s.revoked}` : "active"}</td><td><Open stat={s} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted">Opens are a soft signal: mail scanners and link previews are separated out but not perfectly.</p>
    </div>
  );
}
