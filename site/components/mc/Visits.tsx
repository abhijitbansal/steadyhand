import type { OwnerNet, RecentOpen } from "@/lib/db";
import { IP_RETENTION_DAYS } from "@/lib/db";

const FORM_ACTION = "/mc/owner-ip";

// The current network, the networks marked as yours, and the newest visits with their IP. Marked visits are left out of every count.
export function Visits({ current, nets, recent }: { current: string | null; nets: OwnerNet[] | null; recent: RecentOpen[] | null }) {
  const marked = new Set((nets ?? []).map((n) => n.net));
  return (
    <div className="visits" data-testid="visits">
      <div className="visits-current">
        This browser&apos;s network: <code>{current ?? "unknown"}</code>{" "}
        {current && !marked.has(current) ? (
          <form method="post" action={FORM_ACTION} className="inline-form">
            <input type="hidden" name="action" value="mark" />
            <input type="hidden" name="net" value={current} />
            <input type="text" name="label" placeholder="label, e.g. home wifi" maxLength={80} aria-label="Label" />
            <button type="submit">Mark as me</button>
          </form>
        ) : current ? <span className="badge">marked</span> : null}
      </div>
      <h4>Networks marked as yours</h4>
      {nets === null ? <p className="muted">Unavailable right now.</p> : nets.length === 0 ? <p className="muted">None yet.</p> : (
        <ul role="list">
          {nets.map((n) => (
            <li key={n.net}>
              <code>{n.net}</code> {n.label ? `· ${n.label}` : ""} <span className="muted">· since {n.added.slice(0, 10)}</span>{" "}
              <form method="post" action={FORM_ACTION} className="inline-form">
                <input type="hidden" name="action" value="unmark" />
                <input type="hidden" name="net" value={n.net} />
                <button type="submit">Remove</button>
              </form>
            </li>
          ))}
        </ul>
      )}
      <h4>Recent visits</h4>
      <p className="muted">IP addresses are cleared after {IP_RETENTION_DAYS} days.</p>
      {recent === null ? <p className="muted">Unavailable right now.</p> : recent.length === 0 ? <p className="muted">No visits yet.</p> : (
        <div className="visits-table-wrap"><table className="visits-table">
          <thead><tr><th>When (UTC)</th><th>Link</th><th>Kind</th><th>Class</th><th>IP</th><th>Country</th><th>Yours</th></tr></thead>
          <tbody>
            {recent.map((v, i) => (
              <tr key={`${v.ts}-${i}`} data-owner={v.owner ? "yes" : "no"}>
                <td>{v.ts.slice(0, 16).replace("T", " ")}</td>
                <td>{v.alias}</td>
                <td>{v.event === "pdf" ? "PDF" : "page"}</td>
                <td>{v.class}</td>
                <td><code>{v.ip ?? "cleared"}</code></td>
                <td>{v.country ?? "–"}</td>
                <td>{v.owner ? "yes" : ""}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </div>
  );
}
