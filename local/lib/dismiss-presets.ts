export type PresetId = "no-response" | "rejected" | "withdrawn";

export interface DismissPreset {
  id: PresetId;
  label: string;
  /** The text the chip puts in the Reason box (still editable). */
  reason: string;
  /** The status the chip offers to move the job to. */
  status: string;
}

/** The standard reasons on the Dismiss form. Each offers one stage move; `ghosted` is shown to the owner as "no reply". */
export const DISMISS_PRESETS: readonly DismissPreset[] = [
  { id: "no-response", label: "No response", reason: "No response", status: "ghosted" },
  { id: "rejected", label: "Got a rejection", reason: "Got a rejection", status: "rejected" },
  { id: "withdrawn", label: "I withdrew", reason: "I withdrew", status: "withdrawn" },
];

/** The statuses a preset can ask for: the only ones `dismiss-and-set-status` accepts. */
export const PRESET_STATUSES: readonly string[] = DISMISS_PRESETS.map((p) => p.status);

export interface StageOffer {
  status: string;
  label: string;
  /** No move leaves this status (`transitions` is empty), so it cannot be changed back. */
  final: boolean;
}

type Transitions = Readonly<Record<string, readonly string[]>>;

/** The stage move a preset offers from `current`, or null when `jf set-status` would refuse it (or nothing is picked). */
export function stageOffer(
  preset: PresetId | null,
  current: string,
  transitions: Transitions,
  labels: Readonly<Record<string, string>>,
): StageOffer | null {
  const chosen = DISMISS_PRESETS.find((p) => p.id === preset);
  if (!chosen || !(transitions[current] ?? []).includes(chosen.status)) return null;
  return { status: chosen.status, label: labels[chosen.status] ?? chosen.status, final: (transitions[chosen.status] ?? []).length === 0 };
}

/** What the Dismiss form holds besides the snooze fields: the reason text, the chip picked, the stage box, and whether Check email picked the chip. */
export interface DismissDraft {
  reason: string;
  preset: PresetId | null;
  mark: boolean;
  /** The chip came from a Check email run's report (mail may be forged), not from the owner's own press. */
  claimed: boolean;
}

export const EMPTY_DRAFT: DismissDraft = { reason: "", preset: null, mark: false, claimed: false };

/** Shown next to the stage box after a handoff: a model's reading of an email is not evidence enough to close a job on its own. */
export const EMAIL_CLAIM_NOTE = "Claude reported this from an email. Read the message before marking the job rejected.";

/** The chip's text goes in the Reason only when it is empty or still holds a chip's own text; what the owner typed stays. */
function filled(reason: string, chosen: DismissPreset): string {
  const typed = reason.trim() !== "" && !DISMISS_PRESETS.some((p) => p.reason === reason);
  return typed ? reason : chosen.reason;
}

/** A chip press: fills the reason and ticks the stage box when a move is offered; pressing the chosen chip again unpicks it and keeps the text. */
export function pickPreset(
  draft: DismissDraft,
  id: PresetId,
  current: string,
  transitions: Transitions,
  labels: Readonly<Record<string, string>>,
): DismissDraft {
  if (draft.preset === id) return { ...draft, preset: null, mark: false, claimed: false };
  const chosen = DISMISS_PRESETS.find((p) => p.id === id);
  if (!chosen) return draft;
  return { reason: filled(draft.reason, chosen), preset: id, mark: stageOffer(id, current, transitions, labels) !== null, claimed: false };
}

/** Check email reported something for the owner: the chip is picked and the reason filled, but the stage box stays unticked. */
export function handoffDraft(
  draft: DismissDraft,
  id: PresetId,
  current: string,
  transitions: Transitions,
  labels: Readonly<Record<string, string>>,
): DismissDraft {
  const picked = pickPreset({ ...draft, preset: null }, id, current, transitions, labels);
  return { ...picked, mark: false, claimed: true };
}

export const saveLabel = (offer: StageOffer | null, mark: boolean): string => (offer && mark ? `Dismiss and mark ${offer.label}` : "Save");

const capitalise = (word: string): string => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

/** One short sentence under the stage box when the move cannot be undone. */
export const finalNote = (offer: StageOffer | null): string | null =>
  offer?.final ? `${capitalise(offer.label)} is final: it cannot be changed back.` : null;
