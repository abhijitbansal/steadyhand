import type { FitRow } from "@/lib/types";

export function Fit({ rows }: { rows: FitRow[] }) {
  return (
    <ul className="fit" data-testid="fit">
      {rows.map((row) => (
        <li key={row.need}>
          <span className="need">{row.need}</span>
          <span className="evidence">{row.evidence}</span>
        </li>
      ))}
    </ul>
  );
}
