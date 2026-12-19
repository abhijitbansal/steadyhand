"""The five stages the local pages show, over the real statuses in `model.py`.

Display only: the tracker keeps its fourteen statuses, and `jf set-status` / the validator are unchanged. `jf local-data`
emits this map in `enums` (`stages`, `status_labels`, `transitions`) so the TypeScript pages read one definition; a drift
test (tests/test_stages.py) fails when a status is added to the model without a stage, or a transition starts moving a
job backwards.
"""
from __future__ import annotations

from dataclasses import dataclass

from . import model


@dataclass(frozen=True)
class Stage:
    id: str
    label: str
    statuses: tuple[str, ...]
    # What the primary "Move to next stage" button does:
    #   status  set that status (the page enables it only when `transitions` allows it from the current status)
    #   blocked the button is disabled and `note` says why
    #   menu    no default: the owner picks one of the allowed statuses of stage `stage`
    #   end     no next stage
    advance: dict
    # The statuses the quiet "Change stage" menu offers out of this stage, or None for every status `allowed_next` permits.
    # A stage whose moves would skip a procedure (scoring, tailoring and approval, the application record) lists only the
    # moves that skip nothing; the rest stay in the Advanced status form, which shows `by_hand` first.
    quiet: tuple[str, ...] | None = None
    by_hand: str | None = None


class StageMapError(ValueError):
    """The stage map and the status model disagree."""


STAGES: tuple[Stage, ...] = (
    Stage("found", "Found", ("found", "scored"),
          {"kind": "status", "status": "pursue", "blocked": "Score it first."},
          quiet=("pursue", "skip"), by_hand="Setting this by hand means scoring is skipped."),
    Stage("pursuing", "Pursuing", ("pursue", "tailored"),
          {"kind": "blocked", "note": "Approve the documents first. Once the job is tailored, record the application from the panel after you submit it, or with Record application, which shows here once the job is tailored."},
          quiet=("skip", "withdrawn"),
          by_hand="Setting this by hand means the application record is skipped, and so are the tailoring and approval steps."),
    Stage("applied", "Applied", ("applied", "ghosted"),
          {"kind": "status", "status": "screen", "blocked": "Not available from this status."}),
    Stage("interviewing", "Interviewing", ("screen", "interview", "offer"),
          {"kind": "menu", "stage": "closed"}),
    Stage("closed", "Closed", ("accepted", "declined", "rejected", "withdrawn", "skip"),
          {"kind": "end"}),
)
# Statuses whose raw name reads badly on its own. Every other status shows its raw name as the detail.
STATUS_LABELS: dict[str, str] = {"ghosted": "no reply", "offer": "Offer"}


def check_against_model() -> None:
    """Raise StageMapError when the stage map and the status model disagree (the drift test calls this)."""
    listed = [status for stage in STAGES for status in stage.statuses]
    if sorted(listed) != sorted(model.STATUS_VALUES):
        raise StageMapError("every status must belong to exactly one stage")
    if len(listed) != len(set(listed)):
        raise StageMapError("a status is listed twice")
    if not set(STATUS_LABELS) <= set(model.STATUS_VALUES):
        raise StageMapError("a label names an unknown status")
    for stage in STAGES:
        if stage.quiet is not None and not set(stage.quiet) <= set(model.STATUS_VALUES):
            raise StageMapError(f"stage {stage.id} limits its menu to an unknown status")


def as_enums() -> dict:
    """The map as `jf local-data` emits it under `enums`."""
    check_against_model()
    return {
        "stages": [
            {"id": s.id, "label": s.label, "statuses": list(s.statuses), "advance": dict(s.advance),
             "quiet": None if s.quiet is None else list(s.quiet), "by_hand": s.by_hand}
            for s in STAGES
        ],
        "status_labels": dict(STATUS_LABELS),
        "transitions": {status: model.allowed_next(status) for status in model.STATUS_VALUES},
    }
