"""`jf employer check` and the validate hook for profile/employer.json (the predicate itself is jobfinder/employer.py, which
the runner hook loads by path and so must stay standard library only)."""
from __future__ import annotations

import re
from pathlib import Path

from . import employer, owner

EMPLOYER_FILE = Path("profile") / "employer.json"
RULES_FILE = Path("profile") / "rules.md"
# The one parseable line of the person's rules file (the starter writes it): `- Outreach cleared: no`. It is read after the
# Markdown around it is stripped: blockquote `>`, a list marker (`-`, `*`, `+`, `1.`, `1)`), and emphasis or code marks (`**`, `*`,
# `__`, backticks), so `- **Outreach cleared:** yes` counts. Anything after the first word is ignored.
OUTREACH_LINE = re.compile(r"^Outreach cleared:\s*(\w+)", re.IGNORECASE)
_FENCE = re.compile(r"^\s*(```|~~~)")
_LINE_PREFIX = re.compile(r"^(?:\s+|>|[-*+]\s+|\d+[.)]\s+)")
_MARKS = re.compile(r"\*|__|`")
EXIT_OK, EXIT_FINDINGS = 0, 1


def problems(root: Path) -> list[str]:
    """Why the employer block is not usable: the file is invalid, or profile/owner.yaml says it is required and it is absent.
    Messages name the file and the rule, never a configured domain or word."""
    try:
        found = employer.load(Path(root) / EMPLOYER_FILE)
    except employer.EmployerConfigError as exc:
        return [str(exc)]
    me = owner.load_or_none(root)
    if found is None and me is not None and me.current_employer:
        return [f"{EMPLOYER_FILE} is missing, and profile/owner.yaml says current_employer: true (the current-employer block "
                "is required; Check email runs are refused until it is restored)"]
    if found is None:
        return []
    said = rules_outreach(root)
    if said is None and found.outreach_cleared:
        return [f"{EMPLOYER_FILE} has outreach_cleared: true but profile/rules.md has no `Outreach cleared: yes` line; "
                "profile/rules.md is the authority (it records why): add the line there, or set outreach_cleared back to false"]
    if said is not None and said != found.outreach_cleared:
        return [f"profile/rules.md says `Outreach cleared: {'yes' if said else 'no'}` but {EMPLOYER_FILE} has outreach_cleared: "
                f"{'true' if found.outreach_cleared else 'false'}; profile/rules.md is the authority (it records why): make the two agree"]
    return []


def _outreach_lines(text: str):
    """Each line outside a fenced code block, with its Markdown prefix and marks stripped."""
    fence = None
    for raw in text.splitlines():
        opening = _FENCE.match(raw)
        if opening and fence is None:
            fence = opening.group(1)
            continue
        if opening and opening.group(1) == fence:
            fence = None
            continue
        if fence is not None:
            continue
        line = raw
        while (stripped := _LINE_PREFIX.sub("", line, count=1)) != line:
            line = stripped
        yield _MARKS.sub("", line).strip()


def rules_outreach(root: Path) -> bool | None:
    """What the person's own rules file says about outreach to current colleagues: True or False from its `Outreach cleared: yes|no`
    line, None when the file or the line is absent. Anything but a plain yes counts as no, and when several lines disagree the
    answer is no (only an all-yes file reads as cleared)."""
    try:
        text = (Path(root) / RULES_FILE).read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return None
    answers = [m.group(1).lower() == "yes" for m in map(OUTREACH_LINE.match, _outreach_lines(text)) if m]
    return None if not answers else all(answers)


def validate_errors(root: Path) -> list[str]:
    try:
        return problems(root)
    except Exception as exc:  # noqa: BLE001 - an unreadable owner file is reported by owner.validate_errors on its own terms
        return [] if "owner.yaml" in str(exc) else [str(exc)]


def cmd_employer_check(root: Path, args) -> int:
    found = problems(root)
    for line in found:
        print(line)
    if not found:
        print("employer block: ok")
    return EXIT_FINDINGS if found else EXIT_OK


def add_commands(sub) -> None:
    p = sub.add_parser("employer", help="the current-employer block (profile/employer.json)")
    esub = p.add_subparsers(dest="employer_command", required=True)
    esub.add_parser("check", help="exit 1 when the block is invalid, or required and missing").set_defaults(func=cmd_employer_check)
