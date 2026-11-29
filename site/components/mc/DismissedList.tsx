import type { ReactNode } from "react";
import { shortDay } from "@/lib/applied";
import { explain, type Explainer } from "@/lib/explainers";
import { undoLabel, type DismissedRow } from "@/lib/history";
import { Fold } from "./Block";

export interface DismissedListProps {
  rows: ReadonlyArray<DismissedRow>;
  /** The job's own page; the hosted page has none. */
  jobHref?: (id: string) => string | undefined;
  /** Undo for a row that is not undone yet and carries `can_undo` (needs a client parent). */
  onUndo?: (id: string, index: number) => void;
  /** Anything else a row carries, such as the local manager's Undo form. */
  control?: (row: DismissedRow) => ReactNode;
  /** The info drawer text; the shared one unless the local manager passes its own. */
  info?: Explainer;
}

/** Reminders you dismissed or snoozed, newest first, so nothing disappears without a record. Closed until opened. */
export function DismissedList({ rows, jobHref, onUndo, control, info = explain("dismissed") }: DismissedListProps) {
  return (
    <Fold id="dismissed" title="Dismissed and snoozed" count={rows.length} hint="Reminders you put away, with the reason you gave." testId="dismissed-list" info={info}>
      {rows.length === 0 ? (
        <p className="empty">Nothing dismissed or snoozed.</p>
      ) : (
        <ul className="dismissed" role="list">
          {rows.map((row) => {
            const href = jobHref?.(row.id);
            return (
              <li key={`${row.id}:${row.index}`} data-kind={row.kind} data-undone={row.undone ? "true" : undefined}>
                <div className="dismissed-main">
                  <span className="dismissed-company">{href ? <a href={href}>{row.company}</a> : row.company}</span>
                  <span className="chip" data-tone="status">
                    {row.kind === "snoozed" ? (row.to_due ? `snoozed until ${shortDay(row.to_due)}` : "snoozed") : "dismissed"}
                  </span>
                  {row.undone && <span className="dismissed-undone">undone</span>}
                </div>
                <p className="dismissed-meta">
                  <time dateTime={row.date}>{shortDay(row.date)}</time>
                  {row.action && <span>{row.action}</span>}
                </p>
                {row.reason && <p className="dismissed-reason">{row.reason}</p>}
                {onUndo && !row.undone && row.can_undo && (
                  <button type="button" className="history-undo" aria-label={undoLabel(row.kind, row.date, row.company)} onClick={() => onUndo(row.id, row.index)}>
                    Undo
                  </button>
                )}
                {control?.(row)}
              </li>
            );
          })}
        </ul>
      )}
    </Fold>
  );
}
