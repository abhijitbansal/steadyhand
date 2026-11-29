"use client";

import { useId, useState, type FormEvent, type ReactNode } from "react";
import { ActionOutcome, ActionScope, useAction, useScope } from "@local/components/action-scope";
import { AddToCalendar } from "@local/components/AddToCalendar";
import { quickPickButtons } from "@local/components/QuickPicks";
import { StageControl } from "@local/components/StageControl";
import { reminderSubmit } from "@local/lib/reminder-form";
import { statusPayload } from "@local/lib/status-form";
import { bypassNote } from "@local/lib/stages";
import type { Enums } from "@local/lib/types";

export { ActionOutcome, ActionScope, useAction };

export type Section = "stage" | "status" | "advanced" | "next" | "message" | "link";

export interface ActionPanelProps {
  csrf: string;
  job: { id: string; company: string; status: string; next_action: string | null; next_action_due: string | null; apply_url: string | null };
  enums: Enums;
  today: string;
  followUpDue: string;
  sections: Section[];
}

function Field({ label, id, children }: { label: string; id: string; children: ReactNode }) {
  return (
    <div className="lm-field">
      <label htmlFor={id}>{label}</label>
      {children}
    </div>
  );
}

const formData = (event: FormEvent<HTMLFormElement>) => {
  event.preventDefault();
  return new FormData(event.currentTarget);
};
const text = (data: FormData, name: string) => String(data.get(name) ?? "");

type Job = ActionPanelProps["job"];

export interface StatusFormViewProps {
  job: Job;
  enums: Enums;
  /** The status currently picked in the select. */
  chosen: string;
  pending: boolean;
  idPrefix: string;
  onChoose: (status: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

/** Presentation only, so a test can render the picked status and read the note. */
export function StatusFormView({ job, enums, chosen, pending, idPrefix: id, onChoose, onSubmit }: StatusFormViewProps) {
  const note = bypassNote(job.status, chosen, enums);
  return (
    <form className="lm-form" aria-labelledby={`${id}-h`} onSubmit={onSubmit}>
      <h3 id={`${id}-h`} className="lm-form-title">Set status by hand</h3>
      <Field label="Status" id={`${id}-status`}>
        <select id={`${id}-status`} name="status" value={chosen} onChange={(e) => onChoose(e.target.value)} aria-describedby={note ? `${id}-note` : undefined}>
          {enums.statuses.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      </Field>
      <Field label="Apply method" id={`${id}-method`}>
        <select id={`${id}-method`} name="applyMethod" defaultValue="">
          <option value="">(unchanged)</option>
          {enums.apply_methods.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
      </Field>
      {note && <p id={`${id}-note`} className="lm-hint lm-bypass" role="note" data-testid="bypass-note">{note}</p>}
      <button type="submit" disabled={pending}>Set status</button>
    </form>
  );
}

/** The raw status and the apply method. Any status the tracker accepts; `jf` still checks the transition. */
export function StatusForm({ job, enums }: { job: Job; enums: Enums }) {
  const { send, pending } = useScope();
  const id = useId();
  const [chosen, setChosen] = useState(job.status);
  return (
    <StatusFormView
      job={job} enums={enums} chosen={chosen} pending={pending} idPrefix={id} onChoose={setChosen}
      onSubmit={(e) => {
        const d = formData(e);
        void send(statusPayload(job.id, text(d, "status"), text(d, "applyMethod")));
      }}
    />
  );
}

/** The status form behind a collapsed Advanced line: used under More on the job page and in the mission-control job list. */
export function AdvancedStatus({ job, enums }: { job: Job; enums: Enums }) {
  return (
    <details className="lm-advanced" data-testid="advanced-status">
      <summary>Advanced: set the status or apply method by hand</summary>
      <StatusForm key={job.status} job={job} enums={enums} />
    </details>
  );
}

export const FOLLOW_UP_HELP = "A note and date to remind you to follow up. Set automatically 7 days after you apply.";
export const MESSAGE_HELP = "Record an email, call or note you handled yourself. It is filed with the messages for this job. To have Claude look in your Gmail for this company instead, use Check email under Messages.";

export const FOLLOW_UP_BUTTONS_HINT =
  "Mark followed up records that you followed up and sets the next reminder to the date on the right (7 days from today unless you change it). Save reminder only changes the text and the due date.";

export interface NextActionViewProps {
  job: Job;
  /** The date "Mark followed up" sets the next reminder to. */
  nextDue: string;
  today: string;
  pending: boolean;
  idPrefix: string;
  onNextDue: (date: string) => void;
  /** Why Mark followed up sent nothing; shown under the buttons. */
  hint?: string;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

/** Presentation only, so a test can read the fields and reach the quick picks. */
export function NextActionFormView({ job, nextDue, today, pending, idPrefix: id, onNextDue, hint = "", onSubmit }: NextActionViewProps) {
  return (
    <form className="lm-form" aria-labelledby={`${id}-h`} onSubmit={onSubmit}>
      <h3 id={`${id}-h`} className="lm-form-title">Follow-up reminder</h3>
      <p className="muted lm-hint">{FOLLOW_UP_HELP}</p>
      <Field label="Reminder" id={`${id}-next`}>
        <input id={`${id}-next`} name="nextAction" type="text" required maxLength={300} defaultValue={job.next_action ?? ""} />
      </Field>
      <Field label="Due" id={`${id}-due`}>
        <input id={`${id}-due`} name="due" type="date" required defaultValue={job.next_action_due ?? nextDue} />
      </Field>
      {/* The saved reminder, not what is typed above: the file is made from what the tracker holds. */}
      <AddToCalendar jobId={job.id} company={job.company} action={job.next_action} due={job.next_action_due} />
      <Field label="Next reminder after following up" id={`${id}-nextdue`}>
        <input id={`${id}-nextdue`} name="nextDue" type="date" min={today} value={nextDue} onChange={(e) => onNextDue(e.target.value)} />
      </Field>
      <div className="lm-picks" role="group" aria-label="Quick dates for the next reminder">{quickPickButtons(today, onNextDue)}</div>
      <Field label="How did you follow up?" id={`${id}-note`}>
        <input id={`${id}-note`} name="note" type="text" maxLength={300} placeholder="Optional" />
      </Field>
      <div className="lm-buttons">
        <button type="submit" value="update-next-action" disabled={pending}>Save reminder</button>
        {/* formNoValidate: Mark followed up ignores the required reminder text and Due date, so they must not block it; reminderSubmit checks the next-reminder date itself. */}
        <button type="submit" value="mark-followed-up" formNoValidate disabled={pending}>Mark followed up</button>
      </div>
      {hint !== "" && <p role="alert" className="lm-hint lm-hint-error" data-testid="reminder-hint">{hint}</p>}
      <p className="muted lm-hint">{FOLLOW_UP_BUTTONS_HINT}</p>
    </form>
  );
}

/**
 * The follow-up reminder: the job's `next_action` and `next_action_due`. Save reminder changes the text and the Due date;
 * Mark followed up logs the follow-up and moves the reminder to the next-reminder date, which starts at `followUpDue` (today + 7).
 */
export function NextActionForm({ job, today, followUpDue }: { job: Job; today: string; followUpDue: string }) {
  const { send, pending } = useScope();
  const id = useId();
  const [nextDue, setNextDue] = useState(followUpDue);
  const [hint, setHint] = useState("");
  return (
    <NextActionFormView
      job={job} nextDue={nextDue} today={today} pending={pending} idPrefix={id} hint={hint}
      onNextDue={(date) => { setNextDue(date); setHint(""); }}
      onSubmit={reminderSubmit(job.id, send, { today, onHint: setHint })}
    />
  );
}

/** A message the applicant handled outside the manager, filed with the job. */
export function MessageForm({ job, enums, today }: { job: Job; enums: Enums; today: string }) {
  const { send, pending } = useScope();
  const id = useId();
  return (
    <form
      className="lm-form"
      aria-labelledby={`${id}-h`}
      onSubmit={(e) => {
        const form = e.currentTarget;
        const d = formData(e);
        void send({
          action: "add-message", job: job.id, direction: text(d, "direction"), channel: text(d, "channel"), date: text(d, "date"),
          counterpart: text(d, "counterpart"), subject: text(d, "subject"), body: text(d, "body"),
        }).then((saved) => saved && form.reset()); // keep the typed message when the save failed
      }}
    >
      <h3 id={`${id}-h`} className="lm-form-title">Add a message by hand</h3>
      <p className="muted lm-hint">{MESSAGE_HELP}</p>
      <Field label="Direction" id={`${id}-dir`}>
        <select id={`${id}-dir`} name="direction" defaultValue="in"><option value="in">received</option><option value="out">sent</option></select>
      </Field>
      <Field label="Channel" id={`${id}-chan`}>
        <select id={`${id}-chan`} name="channel" defaultValue={enums.channels[0]}>
          {enums.channels.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </Field>
      <Field label="Date" id={`${id}-date`}><input id={`${id}-date`} name="date" type="date" required defaultValue={today} /></Field>
      <Field label="With" id={`${id}-with`}><input id={`${id}-with`} name="counterpart" type="text" required maxLength={200} /></Field>
      <Field label="Subject" id={`${id}-subj`}><input id={`${id}-subj`} name="subject" type="text" maxLength={300} /></Field>
      <Field label="Message" id={`${id}-body`}><textarea id={`${id}-body`} name="body" rows={4} required /></Field>
      <button type="submit" disabled={pending}>Add message</button>
    </form>
  );
}

/**
 * The application link the Apply button opens; saved through the existing bind action (jf stamps the origin "owner").
 * `prompt` is a line above the field; `suggested` pre-fills the field when no link is stored, so a suggestion can be corrected.
 */
export function LinkForm({ job, prompt, suggested }: { job: Job; prompt?: string; suggested?: string | null }) {
  const { send, pending } = useScope();
  const id = useId();
  return (
    <form
      className="lm-form"
      aria-label="Application link"
      onSubmit={(e) => void send({ action: "bind-apply-url", job: job.id, url: text(formData(e), "url") })}
    >
      {/* No visible heading: the form sits under the page's "Application" section and the field label already names it. */}
      {prompt && <p className="muted lm-hint">{prompt}</p>}
      <Field label="Application link" id={`${id}-url`}>
        <input id={`${id}-url`} name="url" type="url" required maxLength={2048} defaultValue={job.apply_url ?? suggested ?? ""} placeholder="https://" />
      </Field>
      <button type="submit" disabled={pending}>Save link</button>
    </form>
  );
}

/** Everything that is not the everyday path: the reminder, the raw status, a hand-entered message. Collapsed by default. */
export function MoreActions({ job, enums, today, followUpDue }: { job: Job; enums: Enums; today: string; followUpDue: string }) {
  return (
    <details className="lm-more" data-testid="more-actions">
      <summary>More</summary>
      <div className="lm-actions">
        <NextActionForm job={job} today={today} followUpDue={followUpDue} />
        <AdvancedStatus job={job} enums={enums} />
        <MessageForm job={job} enums={enums} today={today} />
      </div>
    </details>
  );
}

function SectionForm({ name, p }: { name: Section; p: ActionPanelProps }) {
  switch (name) {
    case "stage": return <StageControl job={p.job} enums={p.enums} />;
    case "status": return <StatusForm key={p.job.status} job={p.job} enums={p.enums} />;
    case "advanced": return <AdvancedStatus job={p.job} enums={p.enums} />;
    case "next": return <NextActionForm job={p.job} today={p.today} followUpDue={p.followUpDue} />;
    case "message": return <MessageForm job={p.job} enums={p.enums} today={p.today} />;
    case "link": return <LinkForm job={p.job} />;
  }
}

/** A self-contained panel of forms with its own result line (the mission-control job list). */
export function ActionPanel(props: ActionPanelProps) {
  return (
    <ActionScope csrf={props.csrf}>
      <div className="lm-actions">
        {props.sections.map((name) => <SectionForm key={name} name={name} p={props} />)}
        <ActionOutcome />
      </div>
    </ActionScope>
  );
}
