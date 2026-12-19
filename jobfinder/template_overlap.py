"""The owner-overlap gate (Steadyhand release plan, gate A1). `template_gate` matches exact owner terms, so it cannot see a fixture
that is the owner's real resume with the employers renamed. This check compares what ships with the owner's career text instead:
profile/fact-sheet.md and every resume under profile/resumes/ (the master named by `master_resume_dir` in profile/owner.yaml, the
archetypes and any other folder; `resume.md` and `resume.html`, html read without its tags and its style and script blocks).

A shipped text file is a finding when it shares at least MIN_RUNS six-word runs (lowercased word tokens, any order) or at least
MIN_NUMBERS distinctive numbers with those files. Findings are `<path>: overlap-runs <count>` and `<path>: overlap-numbers <count>`,
never text, in the format of `template_gate` (and `jf template export` runs both).

Thresholds, measured on this repository (2026-12-16) with the shipped set: the offenders were a fixture at 129 shared runs, a test
file at 41 and another at 18; ordinary shared boilerplate (the starter fact sheet's headings and phrases the starter format shares
with the owner's sheet) is at most 11, AGENTS.md 9, and the highest number-only noise (docs, generated motion JSON, an e2e spec) 4 of the 23 numbers. MIN_RUNS = 15
sits above that boilerplate and below the smallest offender, and is about 20 consecutive identical words. MIN_NUMBERS = 7 is a
safety net for a paraphrase that keeps the figures: a distinctive number is one with three or more characters that is not a whole
number from 0 to 100 or a year from 1990 to 2030 (so `2,350`, `$4.2M`, `61%`, `340+` count; `12`, `2024` do not). The check is per
file: the same text spread over many small files, each under the threshold, passes it.

The sources never ship and are read only to build in-memory sets; nothing of them is printed or written. With no fact sheet or
resume in the root there is nothing to compare and the scan returns no findings.

Run by hand against any folder (path and counts only):
    uv run python -c "from pathlib import Path; from jobfinder import template_gate as g, template_overlap as o; r = Path('.'); print(*o.scan(Path('<folder>'), r, mask=g.path_masker(g.terms(r))), sep='\\n')"
(the mask keeps an owner term in a file name out of the output, as `jf template export` does)
"""
from __future__ import annotations

import html
import re
from pathlib import Path
from typing import Callable

MIN_RUNS = 15
MIN_NUMBERS = 7
RUN_WORDS = 6
MIN_NUMBER_CHARS = 3

_WORD = re.compile(r"[a-z0-9]+")
_TAG = re.compile(r"<[^>]+>")
_STYLE_OR_SCRIPT = re.compile(r"<(style|script)\b[^>]*>.*?</\1\s*>", re.DOTALL | re.IGNORECASE)
_NUMBER = re.compile(r"(?<![\w.])(?:\$?\d[\d,.]*\s?(?:%|[kKmMbB]\b|\+)|\d{2,}[\d,.]*)")
_COMMON_NUMBERS = frozenset({str(n) for n in range(101)} | {str(y) for y in range(1990, 2031)})
# Not read: binaries and files that hold no prose of their own (hashes and versions in a lock file share digits by chance).
_SKIPPED_NAMES = frozenset({"uv.lock", "package-lock.json"})
_SKIPPED_SUFFIXES = frozenset({".lock"})
_SKIPPED_PARTS = frozenset({"node_modules"})


def _readable(text: str, path: Path) -> str:
    if path.suffix.lower() not in {".html", ".htm"}:
        return text
    return html.unescape(_TAG.sub(" ", _STYLE_OR_SCRIPT.sub(" ", text)))  # a stylesheet is not career text and shares sizes by chance


def _runs(text: str) -> set[str]:
    words = _WORD.findall(text.lower())
    return {" ".join(words[i:i + RUN_WORDS]) for i in range(len(words) - RUN_WORDS + 1)}


def _numbers(text: str) -> set[str]:
    found = {m.group().strip().rstrip(".,") for m in _NUMBER.finditer(text)}
    return {n for n in found if len(n) >= MIN_NUMBER_CHARS and n not in _COMMON_NUMBERS}


def sources(root: Path) -> list[Path]:
    """The owner's career text: the fact sheet and every resume folder under profile/ (master, archetypes, others)."""
    profile = Path(root) / "profile"
    found = [profile / "fact-sheet.md"]
    for folder in (*sorted(profile.glob("resumes/*")), *sorted(profile.glob("resumes/archetypes/*"))):
        found += [folder / "resume.md", folder / "resume.html"]
    return [p for p in found if p.is_file()]


def _read(path: Path) -> str | None:
    try:
        return _readable(path.read_text(encoding="utf-8"), path)
    except (UnicodeDecodeError, OSError):
        return None


def scan(tree: Path, root: Path, min_runs: int = MIN_RUNS, min_numbers: int = MIN_NUMBERS,
         mask: Callable[[str], str] = lambda rel: rel) -> list[str]:
    """Findings for each text file of `tree` that shares `min_runs` six-word runs or `min_numbers` distinctive numbers with the
    owner's files under `root`. Path and count only; `mask` turns a path into what a finding may show (`jf template export`
    passes the gate's own mask, so an owner term in a file name is never printed)."""
    texts = [t for t in (_read(p) for p in sources(root)) if t is not None]
    owner_runs = set().union(*(_runs(t) for t in texts)) if texts else set()
    owner_numbers = set().union(*(_numbers(t) for t in texts)) if texts else set()
    if not owner_runs and not owner_numbers:
        return []
    findings = []
    for path in sorted(p for p in Path(tree).rglob("*") if p.is_file() and not p.is_symlink()):
        if path.name in _SKIPPED_NAMES or path.suffix in _SKIPPED_SUFFIXES or _SKIPPED_PARTS & set(path.parts):
            continue
        text = _read(path)
        if text is None:
            continue
        rel = mask(path.relative_to(tree).as_posix())
        shared_runs, shared_numbers = len(_runs(text) & owner_runs), len(_numbers(text) & owner_numbers)
        if shared_runs >= min_runs:
            findings.append(f"{rel}: overlap-runs {shared_runs}")
        if shared_numbers >= min_numbers:
            findings.append(f"{rel}: overlap-numbers {shared_numbers}")
    return findings
