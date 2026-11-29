import type { Bar } from "@/lib/dashboard";

const W = 560;
const H = 140;
const PAD = { top: 12, right: 12, bottom: 24, left: 28 };

// Human page opens per day: one 2px line, 8px markers, a recessive grid, labels only at the ends. Owner view only.
// The values are also in a visually hidden table, so the chart is never color- or shape-only.
export function OpensChart({ bars }: { bars: Bar[] | null }) {
  if (bars === null) return <p className="muted">Open counts unavailable right now.</p>;
  const total = bars.reduce((sum, b) => sum + b.value, 0);
  if (total === 0) return <p className="muted">No human opens in this window yet.</p>;
  const top = Math.max(1, ...bars.map((b) => b.value));
  const x = (i: number) => PAD.left + (i * (W - PAD.left - PAD.right)) / Math.max(1, bars.length - 1);
  const y = (v: number) => PAD.top + (1 - v / top) * (H - PAD.top - PAD.bottom);
  const points = bars.map((b, i) => `${x(i).toFixed(1)},${y(b.value).toFixed(1)}`).join(" ");
  const last = bars.length - 1;
  return (
    <figure className="chart" data-testid="opens-chart">
      <figcaption>Human opens per day, last {bars.length} days ({total} total)</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Human opens per day, ${total} in the last ${bars.length} days`} className="line-chart">
        <line className="grid" x1={PAD.left} x2={W - PAD.right} y1={y(0)} y2={y(0)} />
        <line className="grid" x1={PAD.left} x2={W - PAD.right} y1={y(top)} y2={y(top)} />
        <text className="tick" x={PAD.left - 6} y={y(top) + 4} textAnchor="end">{top}</text>
        <text className="tick" x={PAD.left - 6} y={y(0) + 4} textAnchor="end">0</text>
        <text className="tick" x={x(0)} y={H - 6} textAnchor="start">{bars[0].label.slice(5)}</text>
        <text className="tick" x={x(last)} y={H - 6} textAnchor="end">{bars[last].label.slice(5)}</text>
        <polyline className="line" points={points} />
        {bars.map((b, i) => b.value > 0 && (
          <circle key={b.label} className="dot" cx={x(i)} cy={y(b.value)} r={4}>
            <title>{`${b.label}: ${b.value}`}</title>
          </circle>
        ))}
      </svg>
      <table className="sr-only">
        <caption>Human opens per day</caption>
        <thead><tr><th>Day</th><th>Opens</th></tr></thead>
        <tbody>{bars.map((b) => <tr key={b.label}><td>{b.label}</td><td>{b.value}</td></tr>)}</tbody>
      </table>
    </figure>
  );
}
