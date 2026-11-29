"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { sourceLabel } from "@/lib/sources";
import { postJson, type Post } from "@local/lib/find-client";
import { FAILED, outcomeFor, type Outcome } from "@local/lib/outcome";
import type { IgnoredEntry } from "@local/lib/types";

const UNDONE = "Back on your radar. Later searches will not skip it.";

export const undoBody = (id: string): Record<string, unknown> => ({ id });

/** Take one entry off the ignore list and say what happened. */
export async function sendUndo(post: Post, csrf: string, id: string): Promise<Outcome> {
  let res;
  try {
    res = await post("/api/ignore/undo", csrf, undoBody(id));
  } catch {
    return { tone: "error", text: [FAILED] };
  }
  const outcome = outcomeFor(res.status, res.body);
  if (outcome.tone === "error") return outcome;
  return outcome.tone === "ok" ? { tone: "ok", text: [UNDONE] } : { tone: "warn", text: [UNDONE, ...outcome.text] };
}

export interface IgnoredViewProps {
  entries: readonly IgnoredEntry[];
  /** The file could not be read: `entries` is empty because of that. */
  unreadable: boolean;
  busy: boolean;
  outcome: Outcome | null;
  onUndo: (id: string) => void;
}

/** Presentation only, so a test can render each state. */
export function IgnoredView({ entries, unreadable, busy, outcome, onUndo }: IgnoredViewProps) {
  return (
    <section className="lm-ignored" aria-label="Ignored" data-testid="ignored-section">
      {unreadable ? (
        <p role="alert" data-tone="warn" data-testid="ignored-unreadable">The ignore list could not be read; run jf validate</p>
      ) : entries.length === 0 ? (
        <p className="empty">Nothing is ignored.</p>
      ) : (
        <ul className="lm-ignored-list" role="list">
          {entries.map((entry) => (
            <li key={entry.id} className="lm-ignored-row" data-testid="ignored-row">
              <p className="lm-ignored-head">
                <span className="chip">{entry.scope === "company" ? "Company" : "Posting"}</span> <strong>{entry.company}</strong>
                {" "}<span data-testid="ignored-what">{entry.scope === "company" ? "All postings" : (entry.title ?? "This posting")}</span>
              </p>
              <p className="muted lm-ignored-meta">
                {entry.reason !== "" ? entry.reason : "No reason given"} · {entry.date} · {sourceLabel(entry.found_via)}
              </p>
              <button type="button" data-testid="ignored-undo" disabled={busy} onClick={() => onUndo(entry.id)}>Undo</button>
            </li>
          ))}
        </ul>
      )}
      <div className="lm-outcome" aria-live="polite" data-testid="ignored-outcome">
        {outcome && outcome.text.length > 0 && (
          <div role={outcome.tone === "error" ? "alert" : "status"} data-tone={outcome.tone}>
            {outcome.text.map((line, index) => <p key={index}>{line}</p>)}
          </div>
        )}
      </div>
    </section>
  );
}

export function IgnoredList({ csrf, entries, unreadable }: { csrf: string; entries: readonly IgnoredEntry[]; unreadable: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  async function undo(id: string) {
    setBusy(true);
    const result = await sendUndo(postJson, csrf, id);
    setBusy(false);
    setOutcome(result);
    if (result.tone !== "error") router.refresh();
  }

  return <IgnoredView entries={entries} unreadable={unreadable} busy={busy} outcome={outcome} onUndo={(id) => void undo(id)} />;
}
