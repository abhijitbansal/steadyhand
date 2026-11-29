"""The archetype resumes: the folders under profile/resumes/archetypes (spec 6.8a).

Standard library only: the runner hook (scripts/hooks/runner_bash_guard.py) loads this file by path to build the `resume_version`
values a tailor run may record, and `jf local-data` hands the same list to the manager, which builds the run's read allowlist from
it. A name is a real directory (never a symlink) of lowercase letters, digits and hyphens, at most 41 characters, so a folder
name can never smuggle a path or a pattern into an allow rule.
"""
from __future__ import annotations

import re
from pathlib import Path

ARCHETYPES_DIR = Path("profile") / "resumes" / "archetypes"
NAME = re.compile(r"[a-z0-9][a-z0-9-]{0,40}")


def names(root: Path) -> tuple[str, ...]:
    base = Path(root) / ARCHETYPES_DIR
    if not base.is_dir() or base.is_symlink():
        return ()
    found = [entry.name for entry in base.iterdir() if entry.is_dir() and not entry.is_symlink() and NAME.fullmatch(entry.name)]
    return tuple(sorted(found))
