export type Stat = { label: string; value: number; tone?: "alert" };

// The four numbers that matter on arrival, as one slim strip. Real text in a list: screen readers, copy and print all work.
export function StatRow({ stats }: { stats: Stat[] }) {
  return (
    <ul className="stat-row" role="list" data-testid="kpis">
      {stats.map((s) => (
        <li key={s.label} data-tone={s.value > 0 ? s.tone : undefined}><strong>{s.value}</strong><span>{s.label}</span></li>
      ))}
    </ul>
  );
}
