"""Shared by the owner-term scans (test_employer_scan.py, and Task 6's test_engine_owner_free.py): which tracked engine files
still name the owner or the current employer.

Terms come from the owner's own files (profile/employer.json, profile/owner.yaml); with neither present (a template copy, CI on a
fresh fork) there is nothing to scan for and the tests skip. The scope
in the scan is what the template ships (template/manifest.yaml) plus template/overlay/. A path that is known to still hold a term is listed in tests/owner_scan_pending.txt with the task or phase that removes it; the scan
fails on an unlisted hit and on a listed path that no longer holds one, so the list only shrinks.
"""
from __future__ import annotations

import re
import subprocess
from fnmatch import fnmatch
from pathlib import Path

from jobfinder import template_gate, template_manifest

REPO = Path(__file__).resolve().parents[1]
OVERLAY_PREFIX = template_manifest.OVERLAY + "/"
ALLOWED = template_gate.read_allow(REPO / template_gate.ALLOW_FILE)  # whole strings an owner ruling allows (the gate uses the same file)
PENDING_FILE = REPO / "tests" / "owner_scan_pending.txt"
PENDING_LINE = re.compile(r"^(?P<glob>\S+)\s+#\s*(?P<scan>employer|owner)\s+removed in (?P<when>Task [5-9]|phase [3-5])\b")


def in_scope(path: str) -> bool:
    """What ships in the template (template/manifest.yaml) plus the overlay that ships under other names."""
    return template_manifest.load(REPO).ships(path) or path.startswith(OVERLAY_PREFIX)


def tracked_engine_files() -> list[str]:
    out = subprocess.run(["git", "ls-files", "-z"], cwd=REPO, capture_output=True, check=True).stdout.decode()
    return sorted(p for p in out.split("\0") if p and in_scope(p))


def word_pattern(terms: list[str]) -> re.Pattern | None:
    words = sorted({t.lower() for t in terms if t}, key=len, reverse=True)
    if not words:
        return None
    return re.compile(r"(?<![a-z0-9])(?:" + "|".join(re.escape(w) for w in words) + r")(?![a-z0-9])", re.I)


def hits(pattern: re.Pattern) -> list[str]:
    found = []
    for rel in tracked_engine_files():
        try:
            text = (REPO / rel).read_text(encoding="utf-8")
        except (UnicodeDecodeError, FileNotFoundError, IsADirectoryError):
            continue  # binaries and gitlinks: the export gate reads their strings; media is checked frame by frame (AGENTS.md)
        if pattern.search(template_gate.allowed_removed(text, ALLOWED)):
            found.append(rel)
    return found


def pending(scan: str) -> list[str]:
    """The globs listed for this scan. A malformed line is a test failure, not a silent skip."""
    globs = []
    for number, line in enumerate(PENDING_FILE.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip() or line.startswith("# "):
            continue
        match = PENDING_LINE.match(line)
        assert match, f"tests/owner_scan_pending.txt:{number}: write '<glob>  # <employer|owner> removed in <Task N|phase N>'"
        if match["scan"] == scan:
            globs.append(match["glob"])
    return globs


def problems(scan: str, pattern: re.Pattern) -> list[str]:
    listed = pending(scan)
    found = hits(pattern)
    unlisted = [p for p in found if not any(fnmatch(p, g) for g in listed)]
    stale = [g for g in listed if not any(fnmatch(p, g) for p in found)]
    return [f"{p}: holds a {scan} term and is not in tests/owner_scan_pending.txt" for p in unlisted] + [
        f"{g}: listed in tests/owner_scan_pending.txt but no longer holds a {scan} term (remove the line)" for g in stale]
