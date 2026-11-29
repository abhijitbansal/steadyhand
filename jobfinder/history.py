"""The `history` list in a job.md: one entry per status change, dismissal, snooze, follow-up, undo or backfill.

Entries are plain dicts (the tracker stays YAML). `entry` builds one, `append` returns a new meta with it added,
`validate_history` checks the shape. Nothing here writes a file: the callers go through `store`.
"""
from __future__ import annotations

import os
from collections.abc import Mapping
from datetime import date, datetime

from .model import STATUS_VALUES, TERMINAL

HISTORY_KINDS = ("status", "dismissed", "snoozed", "followed-up", "undone", "reconstructed", "comment")
HISTORY_VIAS = ("manager", "panel", "check-email", "cli", "find-jobs", "reconstructed")
LIVE_VIAS = tuple(v for v in HISTORY_VIAS if v != "reconstructed")  # only the backfill writes "reconstructed"
VIA_ENV = "JF_VIA"
MAX_NOTE = 500
MAX_COMMENT = 2000  # a `comment` note: several lines allowed
_RUN_KIND_VIAS = ("check-email", "find-jobs")
_COMMON_KEYS = ("date", "kind", "via", "note")
UNDOABLE_KINDS = ("dismissed", "snoozed", "comment")  # undoing a comment deletes it
_UNDOABLE_WORDS = ", ".join(UNDOABLE_KINDS[:-1]) + " or " + UNDOABLE_KINDS[-1]

# Per kind: fields the entry must carry, with how each is checked ("status", "status?", "text?", "date", "date?", "int").
_KIND_FIELDS: dict[str, dict[str, str]] = {
    "status": {"from": "status?", "to": "status"},
    "dismissed": {"action": "text?", "due": "date?"},
    "snoozed": {"action": "text?", "from_due": "date?", "to_due": "date"},
    "followed-up": {"action": "text?", "prev_due": "date?", "next_due": "date"},
    "undone": {"ref": "int"},
    "reconstructed": {"to": "status"},
    "comment": {},  # the text is the required `note`
}


def current_via(env: Mapping[str, str] | None = None) -> str:
    """Which door a change came through: `JF_VIA` when valid, else the headless run kind, else the CLI."""
    from .validate import RUN_KIND_ENV  # validate imports this module, so the import waits until it is needed

    env = os.environ if env is None else env
    if env.get(VIA_ENV) in LIVE_VIAS:
        return env[VIA_ENV]
    if env.get(RUN_KIND_ENV) in _RUN_KIND_VIAS:
        return env[RUN_KIND_ENV]
    return "cli"


def entry(kind: str, on: date, via: str, note: str | None = None, **fields) -> dict:
    """One history entry, keys ordered date, kind, via, note, then the kind's own fields; `note` is dropped when None."""
    head = {"date": on, "kind": kind, "via": via}
    if note is not None:
        head["note"] = note
    return {**head, **fields}


def append(meta: dict, new_entry: dict) -> dict:
    """A new meta with `new_entry` added to the end of `history`; the old meta and its list are untouched."""
    return {**meta, "history": [*(meta.get("history") or []), new_entry]}


def _is_date(value) -> bool:
    return isinstance(value, date) and not isinstance(value, datetime)


def _check_field(name: str, value, rule: str) -> str | None:
    optional = rule.endswith("?")
    base = rule.rstrip("?")
    if value is None and optional:
        return None
    ok = {
        "status": isinstance(value, str) and value in STATUS_VALUES,
        "text": isinstance(value, str) and value.strip() != "" and "\n" not in value,
        "date": _is_date(value),
        "int": isinstance(value, int) and not isinstance(value, bool),
    }[base]
    if ok:
        return None
    wanted = {"status": f"one of {', '.join(STATUS_VALUES)}", "text": "one line of text", "date": "a date written YYYY-MM-DD", "int": "an integer"}[base]
    return f"{name} must be {wanted}{' or empty' if optional else ''} (got {value!r})"


def _note_errors(where: str, kind: str, note) -> list[str]:
    """A comment needs non-blank text of at most MAX_COMMENT characters, lines allowed; any other note is one short line."""
    if kind == "comment":
        if not isinstance(note, str) or note.strip() == "":
            return [f"{where}: a comment entry needs a note"]
        if len(note) > MAX_COMMENT:
            return [f"{where}: a comment note must be at most {MAX_COMMENT} characters"]
        return []
    if note is None:
        return []
    if not isinstance(note, str):
        return [f"{where}: note must be text (got {note!r})"]
    if len(note) > MAX_NOTE or "\n" in note or "\r" in note:
        return [f"{where}: note must be one line of at most {MAX_NOTE} characters"]
    return []


def _entry_errors(index: int, item, earlier: list) -> list[str]:
    where = f"history[{index}]"
    if not isinstance(item, dict):
        return [f"{where} must be a mapping (got {item!r})"]
    errors: list[str] = []
    kind = item.get("kind")
    if kind not in HISTORY_KINDS:
        return [f"{where}: kind must be one of {', '.join(HISTORY_KINDS)} (got {kind!r})"]
    if not _is_date(item.get("date")):
        errors.append(f"{where}: date must be a date written YYYY-MM-DD (got {item.get('date')!r})")
    if item.get("via") not in HISTORY_VIAS:
        errors.append(f"{where}: via must be one of {', '.join(HISTORY_VIAS)} (got {item.get('via')!r})")
    errors += _note_errors(where, kind, item.get("note"))
    rules = _KIND_FIELDS[kind]
    for name in sorted(set(item) - set(_COMMON_KEYS) - set(rules)):
        errors.append(f"{where}: {kind} entries have no field {name!r}")
    for name, rule in rules.items():
        if name not in item:
            errors.append(f"{where}: {kind} entry is missing {name}")
            continue
        problem = _check_field(name, item[name], rule)
        if problem:
            errors.append(f"{where}: {problem}")
    if kind == "undone" and isinstance(item.get("ref"), int) and not isinstance(item.get("ref"), bool):
        ref = item["ref"]
        if not 0 <= ref < index:
            errors.append(f"{where}: ref must point at an earlier entry (0 to {index - 1}, got {ref})")
        elif not (isinstance(earlier[ref], dict) and earlier[ref].get("kind") in UNDOABLE_KINDS):
            errors.append(f"{where}: ref {ref} must point at a {_UNDOABLE_WORDS} entry")
    return errors


def validate_history(value) -> list[str]:
    """Errors for a job's `history` value; `[]` when it is absent or well formed."""
    if value is None:
        return []
    if not isinstance(value, list):
        return [f"history must be a list of entries (got {value!r})"]
    errors: list[str] = []
    for index, item in enumerate(value):
        errors += _entry_errors(index, item, value[:index])
    return errors


def reconstruct(meta: Mapping) -> list[dict]:
    """`reconstructed` entries for a job that predates the history, built from `found`, `applied_on`, `updated` and `status`.

    One entry to `found` (dated `found`), one to `applied` (dated `applied_on`, when set), and one to the current status
    (dated `updated`) unless that status is `found` or `applied` with an `applied_on` date, which the first two cover.
    Sorted by date. `[]` once the history holds a `reconstructed` entry (so a second run changes nothing), and no status
    is repeated that a live `status` entry already records.
    """
    existing = [e for e in _entries_of(meta) if isinstance(e, dict)]
    if any(e.get("kind") == "reconstructed" for e in existing):
        return []
    status, applied_on = meta.get("status"), meta.get("applied_on")
    wanted = [(meta.get("found"), "found")]
    if _is_date(applied_on):
        wanted.append((applied_on, "applied"))
    if status != "found" and not (status == "applied" and _is_date(applied_on)):
        wanted.append((meta.get("updated"), status))
    recorded = {e.get("to") for e in existing if e.get("kind") == "status"}
    picked = [(on, to) for on, to in wanted if _is_date(on) and to in STATUS_VALUES and to not in recorded]
    first_live = existing[0].get("date") if existing else None
    if _is_date(first_live):  # these go in front of the live entries, so none may be dated after the first of them
        picked = [(min(on, first_live), to) for on, to in picked]
    return [entry("reconstructed", on, "reconstructed", to=to) for on, to in sorted(picked, key=lambda p: p[0])]


def _not_a_list(job_id) -> Exception:
    from .store import TrackerError  # store imports this module, so the import waits until it is needed

    return TrackerError(f"{job_id or 'a job'}: history must be a list of entries, so it cannot be backfilled")


def _entries_of(meta: Mapping) -> list:
    """The job's `history` as a list: absent is empty; anything else that is not a list raises a TrackerError naming the job."""
    value = meta.get("history")
    if value is None:
        return []
    if not isinstance(value, list):
        raise _not_a_list(meta.get("id"))
    return value


def shift_refs(entries: list, by: int, job_id: str | None = None) -> list:
    """`entries` with every `undone.ref` moved up by `by`, for when `by` entries are put in front of the list.

    Refuses (TrackerError naming `job_id`) a value that is not a list, rather than walking it as if it were one."""
    if not isinstance(entries, list):
        raise _not_a_list(job_id)
    return [{**e, "ref": e["ref"] + by} if isinstance(e, dict) and e.get("kind") == "undone" and isinstance(e.get("ref"), int) else e for e in entries]


def _reminder_is_as_left_by(meta: Mapping, target: Mapping) -> bool:
    """Does the job's reminder still equal what `target` (a dismissed or snoozed entry) left behind?"""
    action = meta.get("next_action") or None
    due = meta.get("next_action_due") or None
    if target.get("kind") == "dismissed":
        return action is None and due is None
    return action == target.get("action") and due == target.get("to_due")


def undo_problem(meta: Mapping, index: int) -> str | None:
    """Why entry `index` of the job's history cannot be undone now, or None when it can.

    A comment can be undone (deleted) once, on any job. A dismissed or snoozed entry, not yet undone, only while the reminder is still what that entry left;
    after any later change (the reminder edited, or the stage moved) an undo would restore a stale reminder, so the owner
    sets a new one instead. A closed job has none to restore.
    """
    entries = meta.get("history") or []
    if isinstance(index, bool) or not isinstance(index, int) or not 0 <= index < len(entries):
        return f"no history entry #{index} (it has {len(entries)})"
    target = entries[index]
    if not isinstance(target, dict) or target.get("kind") not in UNDOABLE_KINDS:
        kind = target.get("kind") if isinstance(target, dict) else None
        return f"entry #{index} is {kind}; only a {_UNDOABLE_WORDS} entry can be undone"
    if any(isinstance(e, dict) and e.get("kind") == "undone" and e.get("ref") == index for e in entries):
        return f"entry #{index} is already undone"
    if target.get("kind") == "comment":
        return None  # deleting a comment restores nothing, so the job's state does not matter
    if meta.get("status") in TERMINAL:
        return f"the job is closed ({meta['status']}); it has no reminder to restore"
    if not _reminder_is_as_left_by(meta, target):
        return f"the reminder has changed since entry #{index}; edit it instead"
    if any(isinstance(e, dict) and e.get("kind") == "status" for e in entries[index + 1:]):
        # a stage move clears the reminder, so it can still look "as left"; restoring it would put a stale one on a job that moved on
        return f"the stage moved after entry #{index}; set a new reminder instead"
    return None


def can_undo(meta: Mapping, index: int) -> bool:
    """True when `undo_problem` finds nothing; the UI uses this to hide Undo on rows that cannot be reversed."""
    return undo_problem(meta, index) is None
