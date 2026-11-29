import type { Enums, StageDef } from "./types";

/**
 * The five display stages over the tracker's real statuses. The map comes from `jf local-data` (`enums.stages`,
 * defined once in jobfinder/stages.py and drift-tested there); nothing here lists a status by name.
 */

const UNKNOWN_REASON = "This status is not one the manager knows. Use Advanced to change it.";

export interface StageView {
  /** Position in `enums.stages`; an unknown status sits at 0. */
  index: number;
  stage: StageDef | null;
  /** The status as shown beside the stage: its label when it has one, else its raw name. */
  detail: string;
  unknown: boolean;
}

export const statusDetail = (status: string, enums: Pick<Enums, "status_labels">): string => enums.status_labels[status] ?? status;

/** Which stage a status belongs to. An unknown status never throws: it shows by its raw name under the first stage. */
export function stageView(status: string, enums: Pick<Enums, "stages" | "status_labels">): StageView {
  const index = enums.stages.findIndex((stage) => stage.statuses.includes(status));
  const detail = statusDetail(status, enums);
  if (index === -1) return { index: 0, stage: enums.stages[0] ?? null, detail, unknown: true };
  return { index, stage: enums.stages[index], detail, unknown: false };
}

/** "Pursuing · tailored": the stage, then the real status. An unknown status is its raw name alone. */
export function stageSummary(status: string, enums: Pick<Enums, "stages" | "status_labels">): string {
  const view = stageView(status, enums);
  if (view.unknown || view.stage === null || view.detail.toLowerCase() === view.stage.label.toLowerCase()) return view.detail;
  return `${view.stage.label} · ${view.detail}`;
}

export interface MenuOption {
  status: string;
  label: string;
}

export type NextMove =
  | { kind: "set"; status: string; label: string }
  | { kind: "menu"; label: string; options: MenuOption[] }
  | { kind: "disabled"; reason: string }
  | { kind: "end" };

type MoveEnums = Pick<Enums, "stages" | "status_labels" | "transitions">;

const allowedFrom = (status: string, enums: MoveEnums): string[] => enums.transitions[status] ?? [];

/** What the primary "Move to next stage" button does for this status. Only ever a transition `allowed_next` permits. */
export function nextMove(status: string, enums: MoveEnums): NextMove {
  const view = stageView(status, enums);
  if (view.unknown || view.stage === null) return { kind: "disabled", reason: UNKNOWN_REASON };
  const advance = view.stage.advance;
  switch (advance.kind) {
    case "end":
      return { kind: "end" };
    case "blocked":
      return { kind: "disabled", reason: advance.note };
    case "status": {
      const target = stageView(advance.status, enums);
      if (!allowedFrom(status, enums).includes(advance.status)) return { kind: "disabled", reason: advance.blocked };
      return { kind: "set", status: advance.status, label: `Move to ${target.stage?.label ?? advance.status}` };
    }
    case "menu": {
      const closing = enums.stages.find((stage) => stage.id === advance.stage);
      const options = allowedFrom(status, enums)
        .filter((next) => closing?.statuses.includes(next))
        .map((next) => ({ status: next, label: statusDetail(next, enums) }));
      if (options.length === 0) return { kind: "disabled", reason: "Nothing further is allowed from this status." };
      return { kind: "menu", label: `Close this job`, options };
    }
  }
}

export interface ChangeOption extends MenuOption {
  stage: string;
}

/**
 * Every status the job may move to from where it is, with the stage each one belongs to (the quiet "Change stage" menu).
 * A stage whose moves would skip a procedure (scoring, tailoring and approval, the application record) lists only the safe
 * ones in its `quiet` field; the rest stay in the Advanced status form, which warns first (`bypassNote`).
 */
export function changeOptions(status: string, enums: MoveEnums): ChangeOption[] {
  const view = stageView(status, enums);
  if (view.unknown) return [];
  const quiet = view.stage?.quiet ?? null;
  return allowedFrom(status, enums)
    .filter((next) => next !== status && (quiet === null || quiet.includes(next)))
    .map((next) => ({ status: next, stage: stageView(next, enums).stage?.label ?? "", label: statusDetail(next, enums) }));
}

/** What setting `chosen` by hand skips, or null when it skips nothing (or is not a move the model allows at all). */
export function bypassNote(status: string, chosen: string, enums: MoveEnums): string | null {
  const view = stageView(status, enums);
  if (view.unknown || chosen === status || !allowedFrom(status, enums).includes(chosen)) return null;
  const stage = view.stage;
  if (!stage || stage.quiet === null || stage.quiet.includes(chosen)) return null;
  return stage.by_hand;
}
