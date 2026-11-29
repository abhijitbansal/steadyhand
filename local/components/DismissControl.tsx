"use client";

import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent, type Ref } from "react";
import { ActionOutcomeView, useAction } from "@local/components/action-scope";
import { quickPickButtons } from "@local/components/QuickPicks";
import { DISMISS_PRESETS, EMAIL_CLAIM_NOTE, EMPTY_DRAFT, finalNote, handoffDraft, pickPreset, saveLabel, stageOffer, type DismissDraft, type PresetId } from "@local/lib/dismiss-presets";
import { dismissSubmit, undoPayload } from "@local/lib/reminder-form";
import type { Outcome } from "@local/lib/outcome";
import { undoLabel, type DismissedRow } from "@/lib/history";

export { dismissSubmit };

export type DismissMode = "dismiss" | "snooze";
export const MAX_REASON = 300;

export interface DismissViewProps {
  open: boolean;
  mode: DismissMode;
  /** The snooze date (ISO), or "" before one is chosen. */
  to: string;
  today: string;
  pending: boolean;
  outcome: Outcome | null;
  idPrefix: string;
  /** The job's current status, the moves each status allows and the manager's words for statuses: they decide whether "Also mark as ..." is offered. */
  status: string;
  transitions: Readonly<Record<string, readonly string[]>>;
  statusLabels: Readonly<Record<string, string>>;
  /** The reason text, the chip picked and the stage box. */
  draft: DismissDraft;
  /** A combined save dismissed the reminder and could not move the status: it must not be sent again from this form. */
  partial: boolean;
  /** Lets a handoff move focus to the Reason box. */
  reasonRef?: Ref<HTMLInputElement>;
  onReason: (text: string) => void;
  onPreset: (id: PresetId) => void;
  onMark: (mark: boolean) => void;
  onOpen: () => void;
  onCancel: () => void;
  onMode: (mode: DismissMode) => void;
  onTo: (date: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

/** Presentation only, so a test can read the form and reach each handler without a DOM. */
export function DismissControlView(p: DismissViewProps) {
  const id = p.idPrefix;
  // The stage box belongs to a dismissal only: a snooze never changes the status.
  const offer = p.mode === "dismiss" ? stageOffer(p.draft.preset, p.status, p.transitions, p.statusLabels) : null;
  const finalText = offer && p.draft.mark ? finalNote(offer) : null;
  const claimText = offer && p.draft.claimed ? EMAIL_CLAIM_NOTE : null;
  const described = [claimText && `${id}-claim`, finalText && `${id}-final`].filter(Boolean).join(" ");
  return (
    <div className="lm-scope lm-dismiss" data-pending={p.pending}>
      {!p.open ? (
        <button type="button" className="lm-quiet" aria-expanded="false" onClick={p.onOpen}>Dismiss</button>
      ) : (
        <form className="lm-form lm-dismiss-form" aria-label="Dismiss this reminder" onSubmit={p.onSubmit}>
          <div className="lm-picks" role="group" aria-label="Common situations">
            {DISMISS_PRESETS.map((preset) => (
              <button key={preset.id} type="button" className="lm-pick" data-preset={preset.id} aria-pressed={p.draft.preset === preset.id} onClick={() => p.onPreset(preset.id)}>{preset.label}</button>
            ))}
          </div>
          <div className="lm-field">
            <label htmlFor={`${id}-reason`}>Reason</label>
            <input id={`${id}-reason`} ref={p.reasonRef} name="reason" type="text" required maxLength={MAX_REASON} autoComplete="off" value={p.draft.reason} onChange={(e: ChangeEvent<HTMLInputElement>) => p.onReason(e.target.value)} />
          </div>
          <fieldset className="lm-choice">
            <legend>What to do with the reminder</legend>
            <label className="lm-radio">
              <input type="radio" name="mode" value="dismiss" checked={p.mode === "dismiss"} onChange={() => p.onMode("dismiss")} /> Dismiss for good
            </label>
            <label className="lm-radio">
              <input type="radio" name="mode" value="snooze" checked={p.mode === "snooze"} onChange={() => p.onMode("snooze")} /> Snooze to{" "}
              <input name="to" type="date" min={p.today} required={p.mode === "snooze"} value={p.to} aria-label="Snooze until" onChange={(e) => { p.onTo(e.target.value); p.onMode("snooze"); }} />
            </label>
            <div className="lm-picks" role="group" aria-label="Quick dates to snooze to">
              {quickPickButtons(p.today, (date) => { p.onTo(date); p.onMode("snooze"); })}
            </div>
          </fieldset>
          {offer && (
            <div className="lm-stage-offer">
              <label className="lm-check">
                <input type="checkbox" name="markStatus" checked={p.draft.mark} disabled={p.partial} aria-describedby={described === "" ? undefined : described} onChange={(e: ChangeEvent<HTMLInputElement>) => p.onMark(e.target.checked)} /> Also mark as {offer.label}
              </label>
              {claimText && <p className="lm-hint" id={`${id}-claim`} data-testid="dismiss-claim-note">{claimText}</p>}
              {finalText && <p className="lm-hint" id={`${id}-final`} data-testid="dismiss-final-note">{finalText}</p>}
            </div>
          )}
          <div className="lm-buttons">
            <button type="submit" disabled={p.pending || p.partial}>{saveLabel(offer, p.draft.mark)}</button>
            <button type="button" onClick={p.onCancel}>Cancel</button>
          </div>
        </form>
      )}
      <ActionOutcomeView outcome={p.outcome} inline />
    </div>
  );
}

/** Asks the form to open with one standard reason picked (Check email found a rejection). A new object each time, so the same ask can be made twice. */
export interface DismissHandoff {
  preset: PresetId;
}

export interface DismissControlProps {
  job: string;
  csrf: string;
  today: string;
  /** The job's status, and what `jf local-data` says about moves and labels: the stage box is offered only for a move that is allowed. */
  status: string;
  transitions: Readonly<Record<string, readonly string[]>>;
  statusLabels: Readonly<Record<string, string>>;
  handoff?: DismissHandoff | null;
}

/** The Dismiss button on a Needs action row. One call to `jf dismiss` or `jf snooze` (or `dismiss-and-set-status`); the page refreshes and the row goes. */
export function DismissControl({ job, csrf, today, status, transitions, statusLabels, handoff = null }: DismissControlProps) {
  const { send, pending, outcome } = useAction(csrf);
  const idPrefix = useId();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<DismissMode>("dismiss");
  const [to, setTo] = useState("");
  const [draft, setDraft] = useState<DismissDraft>(EMPTY_DRAFT);
  const [wantFocus, setWantFocus] = useState(false);
  const reasonRef = useRef<HTMLInputElement | null>(null);
  // What a handoff reads is whatever the page holds when it arrives; a later refresh with fresh copies of the same data is not a new handoff.
  const latest = useRef({ status, transitions, statusLabels });
  latest.current = { status, transitions, statusLabels };
  const choose = (id: PresetId) => setDraft((current) => pickPreset(current, id, status, transitions, statusLabels));
  useEffect(() => {
    if (handoff === null) return;
    const { status: now, transitions: moves, statusLabels: labels } = latest.current;
    setOpen(true);
    setMode("dismiss");
    setDraft((current) => handoffDraft(current, handoff.preset, now, moves, labels));
    setWantFocus(true);
  }, [handoff]);
  useEffect(() => {
    if (!wantFocus || !open) return;
    reasonRef.current?.focus(); // the form opened without a press on it: a screen reader should land in it
    setWantFocus(false);
  }, [wantFocus, open]);
  const partial = outcome?.partial === true;
  const offer = mode === "dismiss" ? stageOffer(draft.preset, status, transitions, statusLabels) : null;
  return (
    <DismissControlView
      open={open} mode={mode} to={to} today={today} pending={pending} outcome={outcome} idPrefix={idPrefix}
      status={status} transitions={transitions} statusLabels={statusLabels} draft={draft} partial={partial} reasonRef={reasonRef}
      onReason={(reason) => setDraft((current) => ({ ...current, reason }))} onPreset={choose} onMark={(mark) => setDraft((current) => ({ ...current, mark }))}
      onOpen={() => setOpen(true)} onCancel={() => setOpen(false)} onMode={setMode} onTo={setTo}
      onSubmit={dismissSubmit(job, async (payload) => { if (await send(payload)) { setOpen(false); setDraft(EMPTY_DRAFT); } }, offer && draft.mark ? offer.status : null)}
    />
  );
}

type UndoRow = Pick<DismissedRow, "id" | "company" | "kind" | "date" | "index" | "undone" | "can_undo">;

/** An Undo is offered only for a row `jf local-data` says can be undone now, and that is not undone already. */
export const canUndoRow = (row: Pick<UndoRow, "undone" | "can_undo">): boolean => row.can_undo === true && !row.undone;

export interface DismissedUndoViewProps {
  row: UndoRow;
  pending: boolean;
  onUndo: () => void;
}

/** The Undo button of one row in the dismissed fold; nothing for a row that cannot be undone. */
export function DismissedUndoView({ row, pending, onUndo }: DismissedUndoViewProps) {
  if (!canUndoRow(row)) return null;
  return (
    <button type="button" className="history-undo" aria-label={undoLabel(row.kind, row.date, row.company)} disabled={pending} onClick={onUndo}>
      Undo
    </button>
  );
}

function DismissedUndoButton({ row, csrf }: { row: UndoRow; csrf: string }) {
  const { send, pending, outcome } = useAction(csrf);
  return (
    <div className="lm-scope lm-undo" data-pending={pending}>
      {/* The stored position (`row.index`), never the row's place in a list. */}
      <DismissedUndoView row={row} pending={pending} onUndo={() => void send(undoPayload(row.id, row.index))} />
      <ActionOutcomeView outcome={outcome} inline />
    </div>
  );
}

/** `control` of the dismissed fold: Undo for a dismissal or a snooze, gated on `can_undo`. */
export function DismissedUndo({ row, csrf }: { row: UndoRow; csrf: string }) {
  return canUndoRow(row) ? <DismissedUndoButton row={row} csrf={csrf} /> : null;
}
