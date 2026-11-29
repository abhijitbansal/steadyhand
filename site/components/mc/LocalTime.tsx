"use client";

import { useEffect, useState } from "react";
import { DEFAULT_TZ, formatStamp } from "@/lib/time";

const REFRESH_MS = 60_000;

/**
 * Server renders Eastern time (the default); after hydration it switches to the
 * viewer's zone and keeps the relative part fresh. `now` comes from the server
 * so the first client render matches the HTML.
 */
export function LocalTime({ iso, now }: { iso: string | null; now: number }) {
  const [view, setView] = useState({ tz: DEFAULT_TZ, now });
  useEffect(() => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_TZ;
    const tick = () => setView({ tz, now: Date.now() });
    tick();
    const id = setInterval(tick, REFRESH_MS);
    return () => clearInterval(id);
  }, []);
  if (iso === null) return <>{formatStamp(null, view.now)}</>;
  return <time dateTime={iso}>{formatStamp(iso, view.now, view.tz)}</time>;
}
