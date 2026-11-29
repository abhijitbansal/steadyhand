export const DEFAULT_TZ = "America/New_York";
const EMPTY = "–";
const MS_PER_MIN = 60_000;
const MIN_PER_HOUR = 60;
const MIN_PER_DAY = 1440;
const RELATIVE_MAX_DAYS = 30;

function plural(n: number, unit: string, pluralUnit = `${unit}s`): string {
  return `${n} ${n === 1 ? unit : pluralUnit} ago`;
}

/** "20 mins ago"; null once older than 30 days, when only the full date is useful. */
export function formatRelative(iso: string, now: number): string | null {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return null;
  const mins = Math.floor((now - then) / MS_PER_MIN);
  if (mins < 1) return "just now";
  if (mins < MIN_PER_HOUR) return plural(mins, "min");
  if (mins < MIN_PER_DAY) return plural(Math.floor(mins / MIN_PER_HOUR), "hr");
  const days = Math.floor(mins / MIN_PER_DAY);
  return days <= RELATIVE_MAX_DAYS ? plural(days, "day") : null;
}

function fullFormat(tz: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz, month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit", timeZoneName: "short",
  });
}

/** "Oct 19, 2026, 2:15 PM EDT" in the given zone; an invalid zone falls back to Eastern. */
export function formatFull(iso: string, tz: string = DEFAULT_TZ): string {
  const date = new Date(iso);
  try {
    return fullFormat(tz).format(date);
  } catch {
    return fullFormat(DEFAULT_TZ).format(date);
  }
}

export function formatStamp(iso: string | null, now: number, tz: string = DEFAULT_TZ): string {
  if (iso === null || Number.isNaN(Date.parse(iso))) return EMPTY;
  const relative = formatRelative(iso, now);
  const full = formatFull(iso, tz);
  return relative ? `${relative} · ${full}` : full;
}

function dayFormat(tz: string): Intl.DateTimeFormat {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
}

/** Today's calendar date (YYYY-MM-DD) in the given zone; an invalid zone falls back to Eastern. */
export function todayIn(tz: string = DEFAULT_TZ, now: Date = new Date()): string {
  try {
    return dayFormat(tz).format(now);
  } catch {
    return dayFormat(DEFAULT_TZ).format(now);
  }
}
