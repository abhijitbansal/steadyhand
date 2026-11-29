import { linkOrder } from "@/lib/dashboard";
import type { LinkStat } from "@/lib/db";
import { pageHref, pdfHref } from "@/lib/links";

// Every link at a glance, generic and per company. Open and PDF carry ?preview=1, so an owner visit is never counted.
export function LinkList({ stats }: { stats: LinkStat[] | null }) {
  if (stats === null) return <p className="muted">Links unavailable right now.</p>;
  if (stats.length === 0) return <p className="muted">No links yet.</p>;
  return (
    <ul className="links" role="list" data-testid="link-list">
      {linkOrder(stats).map((s) => {
        const page = s.revoked ? null : pageHref(s.token);
        const pdf = s.revoked ? null : pdfHref(s.token);
        return (
          <li key={s.token} data-state={s.revoked ? "revoked" : "active"}>
            <span className="link-name">{s.alias}</span>
            <span className="badge">{s.kind === "general" ? "generic" : "company"}</span>
            <span className="muted link-stat">{s.revoked ? `revoked ${s.revoked}` : `${s.human} opens · ${s.pdf} PDF`}</span>
            <span className="link-open">
              {page && pdf ? (
                <>
                  <a href={page} target="_blank" rel="noopener noreferrer">Open page</a> · <a href={pdf} target="_blank" rel="noopener noreferrer">PDF</a>
                </>
              ) : "–"}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
