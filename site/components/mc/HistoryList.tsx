import { shortDay } from "@/lib/applied";
import { hiddenIndexes, historyLine, storedIndex, undoLabel, undoneIndexes, UNDOABLE_KINDS, viaLabel, type HistoryRow } from "@/lib/history";

export interface HistoryListProps {
  entries: ReadonlyArray<HistoryRow>;
  /** The word for a status ("Pursuing · tailored"); the hosted page has no labels and shows the raw status. */
  statusLabel?: (status: string) => string;
  /** Undo for a row, by its stored position. Given only where an Undo is wired (needs a client parent: a function cannot cross from a server component). */
  onUndo?: (index: number) => void;
}

/** A job's history, newest first: when, what happened in words, how it was done and the note. Notes arrive already redacted of amounts; a deleted comment and the row that deleted it are left out. */
export function HistoryList({ entries, statusLabel, onUndo }: HistoryListProps) {
  if (entries.length === 0) return <p className="empty">No changes recorded yet.</p>;
  const undone = undoneIndexes(entries);
  const hidden = hiddenIndexes(entries);
  const rows = entries.map((entry, at) => ({ entry, index: storedIndex(entry, at) })).filter(({ index }) => !hidden.has(index)).reverse();
  return (
    <ol className="history" role="list" data-testid="history">
      {rows.map(({ entry, index }) => {
        const isUndone = undone.has(index);
        const canUndo = onUndo !== undefined && !isUndone && entry.can_undo === true && UNDOABLE_KINDS.has(entry.kind);
        return (
          <li key={index} data-kind={entry.kind} data-undone={isUndone ? "true" : undefined}>
            <time className="history-date" dateTime={entry.date}>{shortDay(entry.date)}</time>
            <div className="history-body">
              <p className="history-line">
                {historyLine(entry, statusLabel)}
                {isUndone && <span className="history-undone"> (undone)</span>}
              </p>
              <p className="history-via">via {viaLabel(entry.via)}</p>
              {entry.note && <p className={entry.kind === "comment" ? "history-note history-comment" : "history-note"}>{entry.note}</p>}
            </div>
            {canUndo && (
              <button type="button" className="history-undo" aria-label={undoLabel(entry.kind, entry.date)} onClick={() => onUndo(index)}>
                {entry.kind === "comment" ? "Delete" : "Undo"}
              </button>
            )}
          </li>
        );
      })}
    </ol>
  );
}
