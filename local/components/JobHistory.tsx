"use client";

import { HistoryList } from "@/components/mc/HistoryList";
import { useScope } from "@local/components/action-scope";
import { undoPayload } from "@local/lib/reminder-form";
import { stageSummary } from "@local/lib/stages";
import type { Enums, LocalHistoryEntry } from "@local/lib/types";

/**
 * A job's history with an Undo on each dismissal or snooze that can still be undone. A client wrapper because the
 * Undo handler is a function, which cannot cross from the page (a server component). The list shows an Undo only for a row
 * whose `can_undo` is true, and the handler gets the entry's stored position (`index`), never its place in the array.
 * The history vocabulary stays in this local bundle; the hosted site's client code does not import it.
 */
export function JobHistory({ job, entries, enums }: { job: string; entries: LocalHistoryEntry[]; enums: Enums }) {
  const { send, pending } = useScope();
  return (
    <HistoryList
      entries={entries}
      statusLabel={(status) => stageSummary(status, enums)}
      onUndo={(index) => { if (!pending) void send(undoPayload(job, index)); }}
    />
  );
}
