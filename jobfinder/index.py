"""Generate tracker/INDEX.md and the /jf-status summary."""
from __future__ import annotations

from collections import Counter
import fcntl
import os
import re
from datetime import date, datetime, timedelta
from pathlib import Path

from . import frontmatter
from .frontmatter import SKIPPABLE, one_line
from .model import STATUS_VALUES, TERMINAL
from .store import jobs_dir

DUE_SOON_DAYS = 7
WAITING_ON_USER = ("found", "scored", "pursue")
_TERMINAL_VALUES = {s.value for s in TERMINAL}


def load_entries(root: Path) -> tuple[list[tuple[str, dict]], list[str]]:
    entries, warnings = [], []
    for job_md in sorted(jobs_dir(root).glob("*/job.md")):
        try:
            entries.append((job_md.parent.name, frontmatter.read(job_md).meta))
        except SKIPPABLE as exc:
            warnings.append(f"{job_md.parent.name}: skipped ({one_line(exc)})")
    return entries, warnings


_NEWLINES = re.compile(r"[\r\n]+")
_KNOWN_STATUSES = set(STATUS_VALUES)


def _cell(value) -> str:
    return "" if value is None else _NEWLINES.sub(" ", str(value)).replace("|", "\\|")


def _link_text(value) -> str:
    text = _cell(value)
    for ch in ("\\", "[", "]"):
        text = text.replace(ch, "\\" + ch)
    return text


def _status(meta: dict) -> str | None:
    status = meta.get("status")
    return status if isinstance(status, str) else None


def _due_date(meta: dict) -> date | None:
    due = meta.get("next_action_due")
    if isinstance(due, datetime):
        return due.date()
    return due if isinstance(due, date) else None


def _is_closed(meta: dict) -> bool:
    return _status(meta) in _TERMINAL_VALUES


def _due(meta: dict, today: date) -> str:
    due = _due_date(meta)
    if due is None:
        return ""
    return f"{due.isoformat()} ⚠ overdue" if due < today else due.isoformat()


def _row(job_id: str, meta: dict, today: date) -> str:
    company = f"[{_link_text(meta.get('company'))}](jobs/{job_id}/job.md)"
    cells = [_due(meta, today), _status(meta), meta.get("score"), company, meta.get("title"), meta.get("next_action")]
    return "| " + " | ".join(_cell(c) if i != 3 else c for i, c in enumerate(cells)) + " |"


def _table(rows: list[str]) -> list[str]:
    if not rows:
        return ["_None._", ""]
    return ["| Due | Status | Score | Company | Title | Next action |", "|---|---|---|---|---|---|", *rows, ""]


def _score_key(meta: dict) -> float:
    score = meta.get("score")
    if isinstance(score, bool) or not isinstance(score, (int, float)):
        return 1
    return -score


def _pipeline(entries: list[tuple[str, dict]]) -> str:
    counts = Counter(s if (s := _status(m)) in _KNOWN_STATUSES else "other" for _, m in entries)
    parts = [f"{s} {counts[s]}" for s in (*STATUS_VALUES, "other") if counts[s]]
    return " · ".join(parts) or "empty"


def _value_warnings(entries: list[tuple[str, dict]]) -> list[str]:
    found = []
    for job_id, meta in entries:
        if _status(meta) not in _KNOWN_STATUSES:
            found.append(f"{job_id}: unknown status {meta.get('status')}")
        if meta.get("next_action_due") is not None and _due_date(meta) is None:
            found.append(f"{job_id}: next_action_due is not a date ({meta.get('next_action_due')})")
    return found


def render_index(entries: list[tuple[str, dict]], warnings: list[str], today: date) -> str:
    warnings = [*warnings, *_value_warnings(entries)]
    active = [(j, m) for j, m in entries if not _is_closed(m)]
    closed = [(j, m) for j, m in entries if _is_closed(m)]
    due = sorted([(j, m) for j, m in active if _due_date(m)], key=lambda e: (_due_date(e[1]), _score_key(e[1])))
    undated = sorted([(j, m) for j, m in active if not _due_date(m)], key=lambda e: _score_key(e[1]))
    closed.sort(key=lambda e: str(e[1].get("updated")), reverse=True)
    lines = [
        "# Job tracker",
        "",
        f"_Generated {today.isoformat()} by `jf index`. Do not edit by hand._",
        "",
        f"**Pipeline:** {_pipeline(entries)}",
        "",
        f"## Needs action ({len(due)})",
        *_table([_row(j, m, today) for j, m in due]),
        f"## Pipeline ({len(undated)})",
        *_table([_row(j, m, today) for j, m in undated]),
        f"## Closed ({len(closed)})",
        *_table([_row(j, m, today) for j, m in closed]),
    ]
    if warnings:
        lines += ["## Warnings", *[f"- {w}" for w in warnings], ""]
    return "\n".join(lines)


def _line(job_id: str, meta: dict) -> str:
    due = _due_date(meta)
    when = f" (due {due.isoformat()})" if due else ""
    company, title = meta.get("company") or "?", meta.get("title") or "?"
    return f"- {company} — {title} [{_status(meta) or '?'}]: {meta.get('next_action') or 'no next action'}{when} · {job_id}"


def summarize(entries: list[tuple[str, dict]], today: date) -> str:
    active = [(j, m) for j, m in entries if not _is_closed(m)]
    dated = [(j, m) for j, m in active if _due_date(m)]
    overdue = [(j, m) for j, m in dated if _due_date(m) < today]
    soon = [(j, m) for j, m in dated if today <= _due_date(m) <= today + timedelta(days=DUE_SOON_DAYS)]
    waiting = [(j, m) for j, m in active if _status(m) in WAITING_ON_USER]
    sections = [
        (f"Overdue ({len(overdue)})", overdue),
        (f"Due in {DUE_SOON_DAYS} days ({len(soon)})", soon),
        (f"Waiting on you ({len(waiting)})", waiting),
    ]
    lines = []
    for title, items in sections:
        lines.append(title)
        lines += [_line(j, m) for j, m in items] or ["- none"]
        lines.append("")
    lines.append("Pipeline: " + _pipeline(entries))
    return "\n".join(lines)


def write_index(root: Path, today: date) -> Path:
    """Write tracker/INDEX.md whole or not at all. Parallel tailor runs each end with `jf index`, so two writers can meet: the
    tracker is read and the file replaced under an exclusive lock on the tracker folder (the later writer sees the earlier one's
    jobs), and the new text goes to a temp file beside it that is renamed over the old one (a reader never sees half of it)."""
    path = root / "tracker" / "INDEX.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    lock = os.open(path.parent, os.O_RDONLY)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX)
        for stale in path.parent.glob(".INDEX.md.*.tmp"):
            stale.unlink(missing_ok=True)  # a writer killed between its write and its rename left one; we hold the lock, so no live writer owns it
        entries, warnings = load_entries(root)
        temp = path.with_name(f".INDEX.md.{os.getpid()}.tmp")
        try:
            temp.write_text(render_index(entries, warnings, today) + "\n", encoding="utf-8")
            os.replace(temp, path)
        finally:
            temp.unlink(missing_ok=True)  # gone after a rename; removes the temp file when the write or the rename failed
    finally:
        os.close(lock)  # closing the descriptor drops the lock
    return path
