"""`jf onboard status [--json]`: the ordered onboarding checklist `/jf-start` and the manager's Help page read (spec 6.3).

Each step is `done`, `todo`, `optional` or `unknown` (a probe that could not tell, with its reason), plus the command that
does it. Read-only and free: it runs `jf setup check`'s probes, `jf repo visibility` and the validate checks in process, and
it learns only whether the salary figure exists in the private answers file, never its value. Exit 0; 2 on an internal error.
"""
from __future__ import annotations

import json
import re
import shutil
from collections.abc import Callable
from dataclasses import asdict, dataclass
from pathlib import Path

from . import bank, criteria, employer, init_workspace, owner, private_answers, render, repo_cmd, setup_cmd
from .sources import ats

CORE_BANK_KEYS = ("full-name", "email", "phone", "linkedin", "work-authorization", "visa-sponsorship", "relocate")
STARTER = init_workspace.STARTER_DIR
_COMMENT = re.compile(r"<!--.*?-->", re.S)
IGNORED_MACHINE_CHECKS = ("port",)  # a running manager holds the port; that is not a missing tool
STARTER_COMMAND = "uv run jf init --here --starter"
SALARY_COMMAND = "uv run jf bank set-comp (in your own terminal window)"


@dataclass(frozen=True)
class Step:
    id: str
    title: str
    state: str  # done | todo | optional | unknown
    detail: str
    command: str | None


def _real_setup() -> list[setup_cmd.Check]:
    return setup_cmd.run_checks(which=shutil.which, node_version=setup_cmd._node_version, find_chrome=render.find_chrome,
                                port_state=setup_cmd._port_state, repo=setup_cmd.PACKAGE_ROOT, port=4827)


DEFAULT_PROBES: dict = {"setup": _real_setup, "visibility": repo_cmd.visibility}


def _starter_text(relative: str) -> str | None:
    path = STARTER / relative
    return path.read_text(encoding="utf-8") if path.is_file() else None


def _machine(root: Path, setup) -> tuple[str, str, str | None]:
    missing = [c.name for c in setup() if c.status == "fail" and c.name not in IGNORED_MACHINE_CHECKS]
    return ("todo", f"missing: {', '.join(missing)}", "/jf-setup") if missing else ("done", "tools and dependencies ready", None)


def _repo(root: Path, visibility) -> tuple[str, str, str | None]:
    word = visibility(root)
    if word == "private":
        return "done", "the repository is private", None
    if word == "public":
        return ("todo", "origin is public: if it is the template you cloned, rename it to upstream and push to a new private "
                "repository; if it is your own repository, make that one private in its GitHub settings", repo_cmd.FROM_TEMPLATE_STEPS)
    if word == "no-remote":
        return "todo", "no origin remote: create your private repository", repo_cmd.PRIVATE_REPO_STEPS
    return "unknown", "gh could not answer (install gh and sign in with gh auth login)", "uv run jf repo visibility"


def _starter(root: Path) -> tuple[str, str, str | None]:
    if (root / "profile").is_dir():
        return "done", "profile/ exists", None
    return "todo", "no profile/ yet: write the starter files first", STARTER_COMMAND


def _owner(root: Path) -> tuple[str, str, str | None]:
    found = owner.load_or_none(root)  # raises TrackerError on an unusable file: the caller turns it into todo
    if found is None:
        return "todo", "profile/owner.yaml is missing", "/jf-start"
    if found.display_name == "Your Name":
        return "todo", "profile/owner.yaml still holds the starter name", "/jf-start"
    return "done", f"workspace of {found.display_name}", None


def _fact_sheet(root: Path) -> tuple[str, str, str | None]:
    path = root / "profile" / "fact-sheet.md"
    if not path.is_file():
        return "todo", "profile/fact-sheet.md is missing", "/jf-start"
    lines = _COMMENT.sub("", path.read_text(encoding="utf-8")).splitlines()
    try:
        start = lines.index("## Identity") + 1
    except ValueError:
        return "todo", "no ## Identity section", "/jf-start"
    section = []
    for line in lines[start:]:
        if line.startswith("#"):
            break
        section.append(line)
    identity = next((line for line in section if line.strip()), "")
    return ("done", "identity line present", None) if identity else ("todo", "add your identity line and facts", "/jf-start")


def _master_resume(root: Path) -> tuple[str, str, str | None]:
    found = owner.load_or_none(root)
    folder = found.master_resume_dir if found else owner.DEFAULT_MASTER_DIR
    path = root / folder / "resume.md"
    if not path.is_file():
        return "todo", f"{folder}/resume.md is missing", "/jf-start"
    if path.read_text(encoding="utf-8") == _starter_text("profile/resumes/master/resume.md"):
        return "todo", f"{folder}/resume.md is still the starter", "/jf-start"
    return "done", f"{folder}/resume.md", None


def _criteria(root: Path) -> tuple[str, str, str | None]:
    source = root / criteria.SOURCE
    if not source.is_file():
        return "todo", f"{criteria.SOURCE} is missing", "/jf-start"
    if source.read_text(encoding="utf-8") == _starter_text(str(criteria.SOURCE)):
        return "todo", f"{criteria.SOURCE} is still the starter", "/jf-start"
    if criteria.check_sync(root):
        return "todo", f"{criteria.PUBLIC} is out of date", "uv run jf criteria render"
    return "done", "criteria written and rendered", None


def _companies(root: Path) -> tuple[str, str, str | None]:
    path = root / "research" / "companies.yaml"
    rows = ats.load_companies(path) if path.is_file() else []
    return ("done", f"{len(rows)} companies", None) if rows else ("todo", "no target companies yet", "/jf-companies")


def _bank_core(root: Path) -> tuple[str, str, str | None]:
    entries = {entry.key: entry for entry in bank.load_bank(root).entries}
    missing = [key for key in CORE_BANK_KEYS if key not in entries or not isinstance(entries[key].value, str) or not entries[key].value.strip()]
    return ("todo", f"no answer yet: {', '.join(missing)}", "/jf-bank") if missing else ("done", "core answers present", None)


def _salary(root: Path) -> tuple[str, str, str | None]:
    comps = [entry.key for entry in bank.load_bank(root).entries if entry.comp]
    if not comps:
        return "todo", "the answer bank has no comp entry", "/jf-bank"
    try:
        held = private_answers.load_or_empty()
    except private_answers.PrivateAnswersError as exc:
        return "unknown", private_answers.explain(exc), SALARY_COMMAND
    have = [key for key in comps if key in held]  # existence only; the value is never read out
    return ("done", "salary figure set (value not shown)", None) if len(have) == len(comps) else ("todo", "salary figure not set", SALARY_COMMAND)


def _employer(root: Path) -> tuple[str, str, str | None]:
    found = owner.load_or_none(root)
    required = bool(found and found.current_employer)
    block = employer.load(root / "profile" / "employer.json")  # raises EmployerConfigError on a bad file
    if block is not None:
        return "done", "current-employer block set", None
    if required:
        return "todo", "owner.yaml says current_employer: true but profile/employer.json is missing", "/jf-start"
    return "optional", "no current-employer block (add profile/employer.json to block your employer)", None


def _validate(root: Path) -> tuple[str, str, str | None]:
    from . import cli  # cli imports this module

    errors = cli.validate_errors(root)
    return ("done", "jf validate is clean", None) if not errors else ("todo", f"{len(errors)} problem(s)", "uv run jf validate")


def _first_search(root: Path) -> tuple[str, str, str | None]:
    runs = list((root / "tracker" / "candidates").glob("*/candidates.json"))
    return ("done", f"{len(runs)} search run(s)", None) if runs else ("todo", "no search yet", "/jf-find-jobs")


def status(root: Path, *, setup: Callable | None = None, visibility: Callable | None = None) -> list[Step]:
    root = Path(root)
    setup = setup or DEFAULT_PROBES["setup"]
    visibility = visibility or DEFAULT_PROBES["visibility"]
    plan = [
        ("machine", "Machine ready", lambda: _machine(root, setup)),
        ("repo-private", "Private repository", lambda: _repo(root, visibility)),
        ("starter", "Starter files", lambda: _starter(root)),
        ("owner", "Who you are (profile/owner.yaml)", lambda: _owner(root)),
        ("fact-sheet", "Fact sheet", lambda: _fact_sheet(root)),
        ("master-resume", "Master resume", lambda: _master_resume(root)),
        ("criteria", "Search criteria", lambda: _criteria(root)),
        ("companies", "Target companies", lambda: _companies(root)),
        ("bank-core", "Core answers", lambda: _bank_core(root)),
        ("salary", "Salary figure (private)", lambda: _salary(root)),
        ("employer", "Current-employer block", lambda: _employer(root)),
        ("validate", "Workspace validates", lambda: _validate(root)),
        ("first-search", "First search", lambda: _first_search(root)),
    ]
    steps = []
    for step_id, title, probe in plan:
        try:
            state, detail, command = probe()
        except private_answers.PrivateAnswersError as exc:  # its own text names the absolute path; explain() does not
            state, detail, command = "todo", private_answers.explain(exc), SALARY_COMMAND
        except (owner.TrackerError, employer.EmployerConfigError, bank.BankError, ValueError) as exc:
            state, detail, command = "todo", str(exc).splitlines()[0], "/jf-start"
        except Exception as exc:  # one broken probe must never hide the rest of the list
            state, detail, command = "unknown", f"{type(exc).__name__}: {exc}", None
        steps.append(Step(step_id, title, state, detail, command))
    return steps


def next_step(steps: list[Step]) -> Step | None:
    return next((step for step in steps if step.state == "todo"), None)


_MARK = {"done": "[x]", "todo": "[ ]", "optional": "[-]", "unknown": "[?]"}


def cmd_status(root, args) -> int:
    steps = status(Path(root), **DEFAULT_PROBES)
    upcoming = next_step(steps)
    if args.json:
        print(json.dumps({"steps": [asdict(step) for step in steps], "next": upcoming.id if upcoming else None}, indent=2))
        return 0
    for step in steps:
        print(f"{_MARK[step.state]} {step.title}: {step.detail}")
    print(f"next: {upcoming.command}" if upcoming and upcoming.command else "next: nothing left; run /jf-find-jobs or /jf-local")
    return 0


def add_commands(sub) -> None:
    parser = sub.add_parser("onboard", help="the onboarding checklist /jf-start works from")
    actions = parser.add_subparsers(dest="onboard_command", required=True)
    show = actions.add_parser("status", help="each setup step: done, todo, optional or unknown, and the next command")
    show.add_argument("--json", action="store_true")
    show.set_defaults(func=cmd_status)
