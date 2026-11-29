"""`jf floors set` and `jf floors scan`: the owner's pay floors, typed by the owner and kept in the private answers file.

`set` is user-typed only (the owner runs `uv run jf floors set` in a terminal window; Claude Code's `!` prefix gives no
terminal): an agent asks the owner to run it and never passes a value. `scan` says which git-tracked files (no uncommitted
change) hold a floor in any spelling a reader would see, by path only, never the value; it refuses any other file.
"""
from __future__ import annotations

import sys
from datetime import date
from pathlib import Path

from . import comp, comp_scan, criteria, gitops, hidden_input, private_answers, store

EXIT_OK, EXIT_FINDINGS = 0, 1

FLOORS_INTRO = """\
Pay floors are two yearly base salary minimums that jf uses to screen job postings.
Each posting is judged by the top of its posted base salary range. Bonus and equity are not counted.

  Pass floor    The base salary you would take without a second thought.
                A posting whose range reaches it is marked "pass".
  Review floor  The lowest base salary still worth a look. It must be at or below the pass floor.
                A posting whose range reaches it, but not the pass floor, is marked "review" for you to check.

  A posting whose range stays under the review floor is marked "below-floor" and lands in the skip band.
  A posting with no pay listed is marked "unknown" and is not screened.

Type the full yearly figure as digits only: no $ sign, commas, spaces or "k". Nothing you type is shown.
"""
PASS_PROMPT = "Pass floor (base salary you would take without a second thought): "
REVIEW_PROMPT = "Review floor (lowest base salary still worth a look, at or below the pass floor): "


def cmd_floors_set(root: Path, args) -> int:
    print(FLOORS_INTRO)
    floor_pass = hidden_input.read_digits(PASS_PROMPT)
    floor_review = hidden_input.read_digits(REVIEW_PROMPT)
    if int(floor_review) > int(floor_pass):
        raise ValueError("the review floor must not be above the pass floor; nothing saved")
    held = private_answers.load_or_empty()
    private_answers.save({**held, comp.FLOOR_KEYS[0]: floor_pass, comp.FLOOR_KEYS[1]: floor_review})
    print(f"saved floors to {private_answers.SYMBOLIC_PATH}")
    changed, total = store.restamp_comp_flags(root, date.today())
    print(f"pay flags changed on {changed} of {total} jobs; rescore changed jobs with /jf-score")
    return EXIT_OK


def cmd_floors_restamp(root: Path, args) -> int:
    """Recompute every stored pay flag from the floors already set (no input). Counts only; bands need a rescore."""
    if comp.floors() is None:  # unusable floors raise PrivateAnswersError here: exit 2, nothing written
        print(f"no floors are set in {private_answers.SYMBOLIC_PATH}, so there is nothing to restamp (jf floors set)", file=sys.stderr)
        return EXIT_FINDINGS
    changed, total = store.restamp_comp_flags(root, date.today())
    print(f"pay flags changed on {changed} of {total} jobs; rescore changed jobs with /jf-score")
    return EXIT_OK


def cmd_floors_scan(root: Path, args) -> int:
    """Answers only which of the named files hold a floor, and only for files git tracks with no uncommitted change. A file an agent
    writes, stages or edits would otherwise be a yes/no oracle for the floors (bisect them with candidate numbers), so every path is
    checked before any is read, and a refusal names the path and nothing else."""
    for name in args.paths:
        if not gitops.committed_unchanged(root, Path(name)):
            raise ValueError(f"refusing {name}: floors scan reads only a git-tracked file with no uncommitted change")
    if comp.floors() is None:
        raise ValueError(f"no floors are set in {private_answers.SYMBOLIC_PATH}, so there is nothing to scan for (jf floors set)")
    hits = []
    for name in args.paths:
        text = Path(name).read_text(encoding="utf-8", errors="replace")
        if any(criteria._holds_floor(form) for form in comp_scan.readable_forms(text)):
            hits.append(name)
    for name in hits:
        print(f"floor found in {name}")
    return EXIT_FINDINGS if hits else EXIT_OK


def add_commands(sub) -> None:
    p = sub.add_parser("floors", help="the owner's pay floors (kept in the private answers file)")
    fsub = p.add_subparsers(dest="floors_command", required=True)
    fsub.add_parser("set", help="type the pass and review floors (hidden input; run it yourself)").set_defaults(func=cmd_floors_set)
    fsub.add_parser("restamp", help="recompute every job's stored pay flag from the floors already set (counts only)").set_defaults(func=cmd_floors_restamp)
    scan = fsub.add_parser("scan", help="exit 1 when any git-tracked, unchanged file holds a floor; prints paths only; refuses other files (exit 2)")
    scan.add_argument("paths", nargs="+")
    scan.set_defaults(func=cmd_floors_scan)
