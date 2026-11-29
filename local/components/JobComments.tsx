"use client";

import { useId, useState, type FormEvent } from "react";
import { useScope } from "@local/components/action-scope";
import { undoPayload } from "@local/lib/reminder-form";
import type { LocalHistoryEntry } from "@local/lib/types";
import { shortDay } from "@/lib/applied";
import { liveComments, undoLabel, viaLabel } from "@/lib/history";

/** Mirrors `MAX_COMMENT` in jobfinder/history.py and local/lib/actions.ts. */
export const COMMENT_MAX = 2000;

type Send = (payload: Record<string, unknown>) => Promise<boolean>;

/** Saves one comment and clears the box only when it was saved, so a failed save keeps what was typed. A blank box sends nothing. */
export const saveAndClear = (send: Send, job: string, clear: () => void) => async (note: string): Promise<void> => {
  if (note.trim() === "") return;
  if (await send({ action: "add-comment", job, note })) clear();
};

export interface JobCommentsViewProps {
  entries: LocalHistoryEntry[];
  text: string;
  pending: boolean;
  idPrefix?: string;
  onText: (text: string) => void;
  onSave: () => void;
  /** Deletes the comment at this stored history position. */
  onDelete: (index: number) => void;
}

/** Presentation only, so a test can render each state: the box, its counter and Save, then the live comments newest first. */
export function JobCommentsView({ entries, text, pending, idPrefix = "comments", onText, onSave, onDelete }: JobCommentsViewProps) {
  const boxId = `${idPrefix}-text`;
  const comments = liveComments(entries);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSave();
  };
  return (
    <div className="lm-comments">
      <form onSubmit={submit} aria-label="Add a comment">
        <label htmlFor={boxId}>New comment</label>
        <textarea
          id={boxId} name="note" rows={3} maxLength={COMMENT_MAX} value={text} data-testid="comment-text"
          onChange={(e) => onText(e.target.value)}
        />
        <p className="lm-hint">{text.length}/{COMMENT_MAX}</p>
        <button type="submit" className="lm-primary" disabled={pending || text.trim() === ""}>Save comment</button>
      </form>
      {comments.length === 0 ? (
        <p className="empty">No comments yet.</p>
      ) : (
        <ol className="history" role="list" data-testid="comments">
          {comments.map((c) => (
            <li key={c.index} data-kind="comment">
              <time className="history-date" dateTime={c.date}>{shortDay(c.date)}</time>
              <div className="history-body">
                <p className="history-note history-comment">{c.note}</p>
                <p className="history-via">via {viaLabel(c.via)}</p>
              </div>
              {c.can_undo === true && (
                <button type="button" className="history-undo" aria-label={undoLabel("comment", c.date)} disabled={pending} onClick={() => onDelete(c.index)}>
                  Delete
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** A job's comments: saved on their own, with no stage move. Delete runs the same undo the history list uses. */
export function JobComments({ job, entries }: { job: string; entries: LocalHistoryEntry[] }) {
  const { send, pending } = useScope();
  const idPrefix = useId();
  const [text, setText] = useState("");
  return (
    <JobCommentsView
      entries={entries} text={text} pending={pending} idPrefix={idPrefix} onText={setText}
      onSave={() => void saveAndClear(send, job, () => setText(""))(text)}
      onDelete={(index) => { if (!pending) void send(undoPayload(job, index)); }}
    />
  );
}
