"""`jf form-plan`: a headless run plans how to fill one application form; this module holds what its subcommands share.

A job folder gains `form-plans/<n>/` (`n` is 1 to 99), one folder per plan. `request.json`, `hint.json`, `bank-index.json` and `options.json` (the
page's own option texts, which the run never reads) are written by `jf form-plan request` (`formplan_request.py`); later subcommands add the rest. A plan is made only for a `tailored` job.

Subcommands: `add_commands(sub)` registers `jf form-plan` and, under it, every module named in `SUBCOMMAND_MODULES` (each of them has its own
`add_commands(inner)` that adds its parsers to the `form-plan` sub-parser, never to the top level). To add another subcommand: write `jobfinder/formplan_<name>.py` with `add_commands(inner)` and append `"formplan_<name>"` to `SUBCOMMAND_MODULES`.

Exit codes: 0 ok, 1 findings, 2 error (message on stderr).
"""
from __future__ import annotations

import importlib
import os
import re
import secrets
from pathlib import Path

from . import consent_labels, store
from .localdata import WITHHELD
from .tailor_guard import JOB_REF

EXIT_OK, EXIT_FINDINGS = 0, 1
FORM_PLANS_DIR = "form-plans"
FORM_PLAN_STATUSES = ("tailored",)
MAX_NUMBER = 99
SUBCOMMAND_MODULES = ("formplan_request", "formplan_values", "formplan_check", "formplan_user")  # each has `add_commands(inner)`; imported late, because they import this module
_NUMBER_ARG = re.compile(r"[1-9][0-9]?")


def job_dir(root: Path, job: str) -> Path:
    if not JOB_REF.fullmatch(job):
        raise store.TrackerError("job is not a valid job reference (an id like 2026-10-01-company-title, not a path)")
    folder = store.jobs_dir(root) / job
    if not (folder / "job.md").is_file():
        raise store.TrackerError("no such job")
    return folder


def check_job_status(job_folder: Path) -> None:
    status = store.read_job(job_folder).meta.get("status")
    if status not in FORM_PLAN_STATUSES:
        raise store.TrackerError(f"a job in status {status} takes no form plan (allowed: {', '.join(FORM_PLAN_STATUSES)})")


def must_be_yours(target: dict, is_slot: bool) -> bool:
    """A checkbox, a withheld label, or (for a field; a file slot's label is a file name, not a question) a protected label or a protected
    context (the heading or help text, which holds the real question when the label is generic, such as `Select`). `jf form-plan check` holds such a
    row to `yours`, and `jf form-plan values` releases nothing for it."""
    label = target.get("label")
    if label == WITHHELD or not isinstance(label, str):
        return True
    if is_slot:
        return False
    context = target.get("context")
    return target.get("widget") == "checkbox" or consent_labels.is_withheld_label(label) or (isinstance(context, str) and consent_labels.is_withheld_label(context))


def number(value: str) -> int:
    """The plan number from a command-line word: a plain whole number from 1 to 99 (no sign, no leading zero, no space)."""
    if not _NUMBER_ARG.fullmatch(value):
        raise store.TrackerError(f"the plan number must be a whole number from 1 to {MAX_NUMBER}")
    return int(value)


def plans_folder(job_folder: Path, create: bool = False) -> Path:
    """`<job>/form-plans`, refused when it is a link, not a folder, or leads out of the job folder."""
    folder = job_folder / FORM_PLANS_DIR
    if folder.is_symlink() or (folder.exists() and not folder.is_dir()) or (folder.exists() and folder.resolve().parent != job_folder.resolve()):
        raise store.TrackerError("the form-plans folder is not a plain folder")
    if create:
        folder.mkdir(exist_ok=True)
    return folder


def plan_dir(root: Path, job: str, n: int, create: bool = False) -> Path:
    """`<job>/form-plans/<n>`, refused when `n` is outside 1..99, or the job, `form-plans` or the number folder is a link or leads out of its parent."""
    if isinstance(n, bool) or not isinstance(n, int) or not 1 <= n <= MAX_NUMBER:
        raise store.TrackerError(f"the plan number must be a whole number from 1 to {MAX_NUMBER}")
    parent = plans_folder(job_dir(root, job), create=create)
    folder = parent / str(n)
    if folder.is_symlink() or (folder.exists() and not folder.is_dir()) or (folder.exists() and folder.resolve().parent != parent.resolve()):
        raise store.TrackerError("the plan folder is not a plain folder")
    if create:
        folder.mkdir(exist_ok=True)
    return folder


def write_whole(path: Path, text: str) -> None:
    """Replace the file whole or not at all (a temp file in the same folder, then a rename; a symbolic link at `path` is replaced, never written through)."""
    temp = path.with_name(f".{path.name}.{os.getpid()}.{secrets.token_hex(4)}.tmp")
    try:
        with open(temp, "x", encoding="utf-8") as handle:
            handle.write(text)
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def add_commands(sub) -> None:
    """Register `jf form-plan <subcommand>` on the top-level subparsers."""
    parser = sub.add_parser("form-plan", help="plan how to fill one application form with a headless run (request, values, check, status, edit, resolve, clear)")
    inner = parser.add_subparsers(dest="form_plan_command", required=True)
    for name in SUBCOMMAND_MODULES:
        importlib.import_module(f"{__package__}.{name}").add_commands(inner)
