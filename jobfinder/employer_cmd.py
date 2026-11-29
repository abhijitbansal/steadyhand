"""`jf employer check` and the validate hook for profile/employer.json (the predicate itself is jobfinder/employer.py, which
the runner hook loads by path and so must stay standard library only)."""
from __future__ import annotations

from pathlib import Path

from . import employer, owner

EMPLOYER_FILE = Path("profile") / "employer.json"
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
    return []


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
