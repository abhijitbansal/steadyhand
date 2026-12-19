"use client";

import { useId, useState, type FormEvent, type ReactNode } from "react";
import { useScope } from "@local/components/action-scope";
import { changeOptions, nextMove, stageView, type ChangeOption } from "@local/lib/stages";
import type { Enums } from "@local/lib/types";

type StageEnums = Pick<Enums, "stages" | "status_labels" | "transitions">;

export interface StageViewProps {
  status: string;
  enums: StageEnums;
  pending: boolean;
  /** `note` is the optional comment kept in the job's history with the move; absent when the box is blank. */
  onMove: (status: string, note?: string) => void;
  /** The comment box's text. */
  note?: string;
  onNote?: (note: string) => void;
  /** Prefix for the ids that tie a label or a reason to its control. */
  idPrefix?: string;
  /**
   * The job page's record form. It is the way from tailored to applied (never a bare status change), so for a tailored job it stands where
   * the unavailable Move button would. It keeps one place at every status, so its answer survives the page refresh after the move.
   */
  record?: ReactNode;
}

/** What a stage menu form submitted: the chosen status, or "" when nothing was chosen. Stops the browser's own submit. */
export function chosenStatus(event: Pick<FormEvent<HTMLFormElement>, "preventDefault" | "currentTarget">): string {
  event.preventDefault();
  const field = event.currentTarget.elements.namedItem("status");
  return field !== null && "value" in field ? String(field.value) : "";
}

/** Calls `onMove` with the status, and with the comment only when it is not blank. */
const moveTo = (onMove: StageViewProps["onMove"], status: string, note: string): void => {
  const trimmed = note.trim();
  if (trimmed === "") onMove(status);
  else onMove(status, trimmed);
};

/** Submit handler of a stage menu: moves only when something was chosen. */
export const submitMove = (onMove: StageViewProps["onMove"], note = "") => (event: FormEvent<HTMLFormElement>) => {
  const next = chosenStatus(event);
  if (next) moveTo(onMove, next, note);
};

export const NOTE_MAX = 300;

type Send = (payload: Record<string, unknown>) => Promise<boolean>;

/** The mover the stage control uses: sends the move with its comment, and clears the comment box only when the move was saved, so a failed move keeps what was typed. */
export const moveAndClear = (send: Send, job: string, clear: () => void) => async (status: string, note?: string): Promise<void> => {
  const ok = await send({ action: "set-status", job, status, ...(note === undefined ? {} : { note }) });
  if (ok) clear();
};

const PILL_WORD = { past: "done", current: "current stage", ahead: "not reached" } as const;

function groupByStage(options: ChangeOption[]): [string, ChangeOption[]][] {
  const groups = new Map<string, ChangeOption[]>();
  for (const option of options) groups.set(option.stage, [...(groups.get(option.stage) ?? []), option]);
  return [...groups];
}

function StatusOption({ option }: { option: ChangeOption }) {
  return <option value={option.status}>{option.label === option.status ? option.status : `${option.label} (${option.status})`}</option>;
}

/** Presentation only, so a test can render each state and call its handlers. Every move here is a status `allowed_next` permits. */
export function StageControlView({ status, enums, pending, onMove, note = "", onNote = () => undefined, idPrefix = "stage", record = null }: StageViewProps) {
  const view = stageView(status, enums);
  const move = nextMove(status, enums);
  const options = changeOptions(status, enums);
  const reasonId = `${idPrefix}-reason`;
  const noteId = `${idPrefix}-note`;
  const recordable = status === "tailored" && Boolean(record);
  const canMove = move.kind === "set" || move.kind === "menu" || options.length > 0;
  return (
    <section className="lm-stage" aria-label="Stage" data-testid="stage-control">
      <ol className="lm-stages" aria-label="Stages">
        {enums.stages.map((stage, i) => {
          const state = view.unknown ? "unknown" : i < view.index ? "past" : i === view.index ? "current" : "ahead";
          return (
            <li key={stage.id} data-state={state} aria-current={state === "current" ? "step" : undefined}>
              {stage.label}
              {state !== "unknown" && <span className="lm-sr"> ({PILL_WORD[state]})</span>}
            </li>
          );
        })}
      </ol>
      <p className="lm-stage-status" data-testid="stage-status">
        {view.unknown ? "Unknown status: " : "Status: "}
        <strong>{view.detail}</strong>
        {view.stage && !view.unknown && view.detail.toLowerCase() !== view.stage.label.toLowerCase() ? ` · ${view.stage.label}` : ""}
      </p>
      {record}

      {canMove && (
        <div className="lm-stage-note">
          <label htmlFor={noteId}>Comment (optional)</label>
          <input id={noteId} name="note" type="text" maxLength={NOTE_MAX} value={note} data-testid="stage-note" autoComplete="off" onChange={(e) => onNote(e.target.value)} />
        </div>
      )}

      {move.kind === "set" && (
        <button type="button" className="lm-primary" data-testid="stage-next" disabled={pending} onClick={() => moveTo(onMove, move.status, note)}>{move.label}</button>
      )}
      {move.kind === "disabled" && !recordable && (
        <div className="lm-stage-blocked">
          {/* aria-disabled, not disabled: it stays focusable, so a keyboard user reaches it and hears the reason. */}
          <button type="button" className="lm-primary" data-testid="stage-next" aria-disabled="true" aria-describedby={reasonId}>Move to next stage</button>
          <p id={reasonId} className="muted lm-hint" data-testid="stage-reason">{move.reason}</p>
        </div>
      )}
      {move.kind === "menu" && (
        <form className="lm-stage-menu" aria-label={move.label} onSubmit={submitMove(onMove, note)}>
          <label htmlFor={`${idPrefix}-close`}>{move.label}</label>
          <select id={`${idPrefix}-close`} name="status" required defaultValue="" data-testid="stage-close">
            <option value="" disabled>Choose how it ended</option>
            {move.options.map((o) => <option key={o.status} value={o.status}>{o.label === o.status ? o.status : `${o.label} (${o.status})`}</option>)}
          </select>
          <button type="submit" className="lm-primary" data-testid="stage-next" disabled={pending}>Move to Closed</button>
        </form>
      )}
      {move.kind === "end" && <p className="muted lm-hint" data-testid="stage-reason">This job is closed.</p>}

      {options.length > 0 && (
        <details className="lm-change" data-testid="stage-change">
          <summary>Change stage</summary>
          <form className="lm-stage-menu" aria-label="Change stage" onSubmit={submitMove(onMove, note)}>
            <label htmlFor={`${idPrefix}-change`}>Move to</label>
            <select id={`${idPrefix}-change`} name="status" required defaultValue="">
              <option value="" disabled>Choose a stage</option>
              {groupByStage(options).map(([stage, group]) => (
                <optgroup key={stage} label={stage}>{group.map((o) => <StatusOption key={o.status} option={o} />)}</optgroup>
              ))}
            </select>
            <button type="submit" disabled={pending}>Change</button>
          </form>
        </details>
      )}
    </section>
  );
}

export function StageControl({ job, enums, record }: { job: { id: string; status: string }; enums: Enums; record?: ReactNode }) {
  const { send, pending } = useScope();
  const idPrefix = useId();
  const [note, setNote] = useState("");
  return (
    <StageControlView
      status={job.status} enums={enums} pending={pending} idPrefix={idPrefix} note={note} onNote={setNote} record={record}
      onMove={(status, comment) => void moveAndClear(send, job.id, () => setNote(""))(status, comment)}
    />
  );
}
