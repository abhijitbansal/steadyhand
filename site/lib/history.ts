import { shortDay } from "./applied";
import type { HistoryEntry } from "./types";

/** Mirrors `HISTORY_VIAS` in jobfinder/history.py (history.test.ts checks the two lists match). */
export const HISTORY_VIAS = ["manager", "panel", "check-email", "cli", "find-jobs", "reconstructed"] as const;

const VIA_LABELS: Record<(typeof HISTORY_VIAS)[number], string> = {
  manager: "manager",
  panel: "browser panel",
  "check-email": "Check email run",
  cli: "command line",
  "find-jobs": "find-jobs run",
  reconstructed: "reconstructed",
};

/** The door a change came through, in words; an unknown value is shown as written. */
export function viaLabel(via: string): string {
  return (Object.hasOwn(VIA_LABELS, via) ? VIA_LABELS[via as keyof typeof VIA_LABELS] : via) || "unknown";
}

/** A row as the hosted bundle (no `index`) or `jf local-data` (with `index` and `can_undo`) carries it. */
export type HistoryRow = HistoryEntry & { index?: number; can_undo?: boolean };

/** Mirrors `UNDOABLE_KINDS` in jobfinder/history.py: the entries `jf undo` can reverse. */
export const UNDOABLE_KINDS: ReadonlySet<string> = new Set(["dismissed", "snoozed", "comment"]);

const day = (value: string | null | undefined): string => (value ? shortDay(value) : "");
const withAction = (head: string, action: string | null | undefined): string => (action ? `${head}: ${action}` : head);

/** One plain-words line for an entry. `statusLabel` words the statuses (the local manager passes its stage labels); the note is shown separately. */
export function historyLine(e: HistoryEntry, statusLabel: (s: string) => string = (s) => s): string {
  switch (e.kind) {
    case "status":
      return e.from ? `Moved from ${statusLabel(e.from)} to ${statusLabel(e.to ?? "")}` : `Moved to ${statusLabel(e.to ?? "")}`;
    case "dismissed":
      return withAction("Reminder dismissed", e.action) + (e.due ? ` (was due ${day(e.due)})` : "");
    case "snoozed":
      return withAction(e.to_due ? `Snoozed to ${day(e.to_due)}` : "Snoozed", e.action);
    case "followed-up":
      return e.next_due ? `Followed up; next ${day(e.next_due)}` : "Followed up";
    case "undone":
      return `Undid #${e.ref}`;
    case "reconstructed":
      return `Reconstructed: ${statusLabel(e.to ?? "")}`;
    case "comment":
      return "Comment";
    default:
      return `Recorded change: ${e.kind}`;
  }
}

/** The accessible name of an Undo button: "Undo dismissal of Acme, 20 Oct" on the dashboard, "Undo snooze from 20 Oct" on a job's own page. */
export function undoLabel(kind: string, date: string, company?: string): string {
  if (kind === "comment") return company ? `Delete comment on ${company}, ${day(date)}` : `Delete comment from ${day(date)}`;
  const what = kind === "snoozed" ? "snooze" : "dismissal";
  return company ? `Undo ${what} of ${company}, ${day(date)}` : `Undo ${what} from ${day(date)}`;
}

/** The stored position of the entry at array position `at`: `jf local-data` sends it, and a hosted row's array position is the same number. */
export const storedIndex = (e: HistoryRow, at: number): number => e.index ?? at;

/** Stored positions that a later `undone` entry reverses. */
export function undoneIndexes(entries: ReadonlyArray<HistoryRow>): Set<number> {
  return new Set(entries.flatMap((e) => (e.kind === "undone" && typeof e.ref === "number" ? [e.ref] : [])));
}

export interface DismissedRow {
  id: string;
  company: string;
  kind: "dismissed" | "snoozed";
  action: string | null;
  reason: string | null;
  date: string;
  to_due: string | null;
  /** The entry's stored position in its job's history: what `jf undo <job> <n>` takes. */
  index: number;
  undone: boolean;
  /** `jf local-data`'s `can_undo`; false when the row carries none (hosted rows), so no Undo is offered. */
  can_undo: boolean;
}

/** Every dismissal and snooze across the jobs, newest first. A job with no `history` key counts as empty. */
export function dismissedRows(jobs: ReadonlyArray<{ id: string; company: string; history?: ReadonlyArray<HistoryRow> }>): DismissedRow[] {
  const rows = jobs.flatMap((job) => {
    const history = job.history ?? [];
    const undone = undoneIndexes(history);
    // Reversed, so within one job a later entry comes first among equal dates (the sort below is stable).
    return history.map((e, at) => [e, at] as const).reverse().flatMap(([e, at]): DismissedRow[] => {
      if (e.kind !== "dismissed" && e.kind !== "snoozed") return [];
      const index = storedIndex(e, at);
      return [{ id: job.id, company: job.company, kind: e.kind, action: e.action ?? null, reason: e.note ?? null, date: e.date, to_due: e.to_due ?? null, index, undone: undone.has(index), can_undo: e.can_undo === true }];
    });
  });
  // Newest date first. Equal dates keep job order, and within a job the later entry comes first (Array.sort is stable).
  return rows.sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1));
}

/** Stored positions of deleted comments and of the `undone` rows that deleted them: the lists leave both out. */
export function hiddenIndexes(entries: ReadonlyArray<HistoryRow>): Set<number> {
  const rows = entries.map((entry, at) => ({ entry, index: storedIndex(entry, at) }));
  const comments = new Set(rows.filter((r) => r.entry.kind === "comment").map((r) => r.index));
  const hidden = new Set<number>();
  for (const { entry, index } of rows) {
    if (entry.kind === "undone" && typeof entry.ref === "number" && comments.has(entry.ref)) {
      hidden.add(entry.ref);
      hidden.add(index);
    }
  }
  return hidden;
}

/** A job's comments that are not deleted, newest first, each with its stored position (what Delete sends). */
export function liveComments(entries: ReadonlyArray<HistoryRow>): Array<HistoryRow & { index: number }> {
  const hidden = hiddenIndexes(entries);
  return entries
    .map((entry, at) => ({ ...entry, index: storedIndex(entry, at) }))
    .filter((e) => e.kind === "comment" && !hidden.has(e.index))
    .reverse();
}
