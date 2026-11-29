import type { Bar } from "@/lib/dashboard";

// Horizontal bars as a plain ordered list: the numbers are real text (screen readers, copy, print), the bar is a CSS width.
// One series, one hue; value labels sit on the bars themselves, so no legend and no axis.
export function BarList({ title, bars, note }: { title: string; bars: Bar[]; note?: string }) {
  const max = Math.max(1, ...bars.map((b) => b.value));
  return (
    <figure className="chart" data-testid="chart">
      <figcaption>{title}</figcaption>
      {bars.length === 0 ? (
        <p className="muted">No data yet.</p>
      ) : (
        <ol className="bars" role="list">
          {bars.map((b) => (
            <li key={b.label} title={`${b.label}: ${b.value}`}>
              <span className="bar-label">{b.label}</span>
              <span className="bar-track"><span className="bar-fill" style={{ width: `${(b.value / max) * 100}%` }} /></span>
              <span className="bar-value">{b.value}</span>
            </li>
          ))}
        </ol>
      )}
      {note && <p className="muted chart-note">{note}</p>}
    </figure>
  );
}
