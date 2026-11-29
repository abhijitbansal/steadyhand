import type { ReactNode } from "react";
import { QUICK_PICKS, quickPickDate } from "@local/lib/reminder-form";

/**
 * The three date shortcuts next to a snooze or next-reminder field: +3 days, +1 week, +2 weeks from today.
 * A plain function (not a component) so a test can call the view that uses it and reach each button's handler. A pick never submits the form.
 */
export function quickPickButtons(today: string, onPick: (date: string) => void): ReactNode {
  return QUICK_PICKS.map(({ label, days }) => (
    <button key={days} type="button" className="lm-pick" data-pick={String(days)} onClick={() => onPick(quickPickDate(today, days))}>{label}</button>
  ));
}
