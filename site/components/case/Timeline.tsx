import type { TimelineRow } from "@/lib/types";

export function Timeline({ rows }: { rows: TimelineRow[] }) {
  return (
    <ol className="timeline" data-testid="timeline">
      {rows.map((row, i) => (
        <li key={i}>
          <span className="date">{row.date ?? "·"}</span>
          <span>{row.text}</span>
        </li>
      ))}
    </ol>
  );
}
