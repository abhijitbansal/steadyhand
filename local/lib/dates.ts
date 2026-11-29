const MS_PER_DAY = 86_400_000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
export const FOLLOW_UP_DAYS = 7;

/** "2026-10-21" + 7 -> "2026-10-28" (UTC calendar arithmetic, no zone drift). */
export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * MS_PER_DAY).toISOString().slice(0, 10);
}

/** ISO week label, "2026-W43". */
export function isoWeek(day: string): string {
  const date = new Date(Date.parse(`${day}T00:00:00Z`));
  const weekday = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - weekday);
  const yearStart = Date.UTC(date.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((date.getTime() - yearStart) / MS_PER_DAY + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

const two = (n: number) => String(n).padStart(2, "0");

/**
 * Today on this machine's calendar, the same date `jf` stamps with `date.today()`. The hosted /mc page uses Eastern
 * time on purpose; the local manager runs where the workspace is, so it follows the machine. `JF_TODAY` (the same
 * override `jf` honours) wins when it is a plain date.
 */
export function pageToday(env: Readonly<Record<string, string | undefined>> = process.env, now: Date = new Date()): string {
  const override = env.JF_TODAY;
  if (override !== undefined && ISO_DAY.test(override)) return override;
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}
