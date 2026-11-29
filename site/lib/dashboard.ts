import type { LinkStat } from "./db";
import type { PublicBundle, SharedJob } from "./types";

export interface Bar {
  label: string;
  value: number;
}

const BAND_ORDER = ["pursue", "review", "skip"];
const UNSCORED = "unscored";
const MS_PER_DAY = 86_400_000;

export function funnelBars(p: PublicBundle): Bar[] {
  return [
    { label: "Found", value: p.jobs_found },
    { label: "Scored", value: p.scored },
    { label: "Pursued", value: p.pursued },
    { label: "Applied", value: p.applied },
  ];
}

export function toBars(counts: Record<string, number>): Bar[] {
  return Object.entries(counts)
    .filter(([, value]) => value > 0)
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
}

export function bandBars(jobs: SharedJob[]): Bar[] {
  const counts = new Map<string, number>();
  for (const job of jobs) {
    const band = job.score_band ?? UNSCORED;
    counts.set(band, (counts.get(band) ?? 0) + 1);
  }
  const rank = (label: string) => {
    if (label === UNSCORED) return BAND_ORDER.length + 1;
    const i = BAND_ORDER.indexOf(label);
    return i === -1 ? BAND_ORDER.length : i;
  };
  return [...counts]
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => rank(a.label) - rank(b.label) || a.label.localeCompare(b.label));
}

// One bar per UTC day ending on endDay (YYYY-MM-DD), zero where the query returned no row.
export function fillDays(rows: { day: string; n: number }[], endDay: string, days: number): Bar[] {
  const byDay = new Map(rows.map((r) => [r.day, r.n]));
  const end = Date.parse(`${endDay}T00:00:00Z`);
  return Array.from({ length: days }, (_, i) => {
    const label = new Date(end - (days - 1 - i) * MS_PER_DAY).toISOString().slice(0, 10);
    return { label, value: byDay.get(label) ?? 0 };
  });
}

// Active before revoked, general before company, then alias.
export function linkOrder(stats: LinkStat[]): LinkStat[] {
  const rank = (s: LinkStat) => (s.revoked ? 2 : 0) + (s.kind === "general" ? 0 : 1);
  return [...stats].sort((a, b) => rank(a) - rank(b) || a.alias.localeCompare(b.alias));
}
