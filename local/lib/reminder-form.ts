import { addDays } from "./dates";

/** What the reminder, dismiss and undo forms read from a submit event: the form's named fields and the pressed button. */
export interface SubmitLike {
  preventDefault: () => void;
  currentTarget: { elements: { namedItem: (name: string) => unknown } };
  nativeEvent?: object;
}

export type Send = (payload: Record<string, unknown>) => unknown;

/** Quick dates for a snooze or a next reminder, counted from today. */
export const QUICK_PICKS = [
  { label: "+3 days", days: 3 },
  { label: "+1 week", days: 7 },
  { label: "+2 weeks", days: 14 },
] as const;

export const quickPickDate = (today: string, days: number): string => addDays(today, days);

/** A named field's text; "" when the form has no such field (a radio group answers with the checked button's value). */
export function fieldValue(event: Pick<SubmitLike, "currentTarget">, name: string): string {
  const field = event.currentTarget.elements.namedItem(name);
  return typeof field === "object" && field !== null && "value" in field ? String((field as { value: unknown }).value) : "";
}

const submitterValue = (event: SubmitLike): string => {
  const submitter = (event.nativeEvent as { submitter?: unknown } | undefined)?.submitter;
  return typeof submitter === "object" && submitter !== null && "value" in submitter ? String((submitter as { value: unknown }).value) : "";
};

export const NEXT_DUE_HINT = "Pick the date for the next reminder, then press Mark followed up.";
export const NEXT_DUE_PAST_HINT = "The next reminder can't be before today. Pick today or a later date.";

export interface ReminderOptions {
  /** Today's date (YYYY-MM-DD): the earliest next reminder. The browser no longer checks the date input's `min` for Mark followed up, so this does. */
  today?: string;
  /** Told why nothing was sent, or "" when the form went through. */
  onHint?: (message: string) => void;
}

/**
 * Submit handler of the follow-up reminder form. "Mark followed up" records the follow-up and sets the next reminder to the
 * "next reminder" date (never the Due date, which is the overdue one); anything else is Save reminder, which changes the text and Due date only.
 * Mark followed up is submitted with the browser's own check off (the reminder text and Due date it ignores are required for Save reminder),
 * so a blank or past next-reminder date is stopped here with a hint and nothing is sent.
 */
export const reminderSubmit = (job: string, send: Send, { today, onHint }: ReminderOptions = {}) => (event: SubmitLike): void => {
  event.preventDefault();
  if (submitterValue(event) === "mark-followed-up") {
    const nextDue = fieldValue(event, "nextDue").trim();
    if (nextDue === "") return onHint?.(NEXT_DUE_HINT);
    if (today !== undefined && nextDue < today) return onHint?.(NEXT_DUE_PAST_HINT);
    onHint?.("");
    const note = fieldValue(event, "note").trim();
    void send({ action: "mark-followed-up", job, due: nextDue, ...(note === "" ? {} : { note }) });
    return;
  }
  onHint?.("");
  void send({ action: "update-next-action", job, nextAction: fieldValue(event, "nextAction"), due: fieldValue(event, "due") });
};

/**
 * Submit handler of the Dismiss form: a dismissal, or a snooze when a date was chosen; nothing is sent without a reason (or a snooze without a date).
 * `status` is the stage the ticked "Also mark as ..." box asks for; it rides along with a dismissal only, never with a snooze.
 */
export const dismissSubmit = (job: string, send: Send, status: string | null = null) => (event: SubmitLike): void => {
  event.preventDefault();
  const reason = fieldValue(event, "reason").trim();
  if (reason === "") return;
  if (fieldValue(event, "mode") === "snooze") {
    const to = fieldValue(event, "to");
    if (to === "") return;
    void send({ action: "snooze", job, to, reason });
    return;
  }
  void send(status === null ? { action: "dismiss", job, reason } : { action: "dismiss-and-set-status", job, reason, status });
};

/** `index` is the entry's stored position, never its place in the array. */
export const undoPayload = (job: string, index: number): Record<string, unknown> => ({ action: "undo-history", job, ref: index });
