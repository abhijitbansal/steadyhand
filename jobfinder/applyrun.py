"""`jf apply-run`: what an apply run may know and when it may act; this module holds the run's state file and the commands around it.

A run is one job and one number. It has two places:

- **The state file** `<runs folder>/apply-<job>-<n>.json` (mode 0600, outside the repository), written only here, under a lock and whole. Claude
  has no way to it: its hook reads it before every browser call, and the manager reads and changes it. Beside it, `.hold` is the file
  the manager writes for each good report that the page is held (it names the `scan` the report is for), `.tab` the hook's note that the run opened its tab, and `.lock` the lock.
- **The run folder** `<job>/apply-runs/<n>/` (gitignored): `form-<page>.json` and `pending.json`, written here, and `ask-<k>.json`, written by the run.

The manager's commands take the runs folder as `--state-dir`: `new` (prints the number), `request` (one scanned page on stdin), `answer`, `status`,
`set-state`, `clear`. The run's commands, `form`, `ask` and `wait`, take the state file from `JF_RUN_APPLY_STATE`, and only the one named for
their own job and number. `applyrun_form.py` sorts a page, `applyrun_ask.py` asks and waits.

State: `state` is `working` (Claude may act while the hold reports), `paused` (the applicant has the page) or `ended` (for good). `page` is 0 until the
first scan. `scan` names the page's questions as they were sorted; `seen` is the scan the run last read with `form`; `asked` is the number of its last
question file; `options` holds digests of the
options the page really has; `scans` counts how often this page changed its texts, `shown` names them as they are, `figures` the sums read so far; `yours` names questions that became the applicant's; `waited_s` counts the run's waiting.
The applicant's `answers` go when the run ends; `reason` says why when `jf` ended it.

Exit codes: 0 ok, 2 error (message on stderr).
"""
from __future__ import annotations

import fcntl
import importlib
import json
import os
import re
import secrets
import shutil
import stat
import sys
import time
from collections.abc import Callable
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlsplit

from . import platforms, store
from .formplan import EXIT_OK, MAX_NUMBER, job_dir, number, write_whole

STATE_ENV = "JF_RUN_APPLY_STATE"
RUNS_DIR = "apply-runs"
STATES = ("working", "paused", "ended")
STATUSES = ("tailored",)
MAX_PAGES = 10
MAX_SCANS = 30  # changes of its questions one page may make, and ...
MAX_FIGURES = 200  # ... different sums a run may read: a page that tries figures in its texts gets no further
MAX_BODY_BYTES = 512 * 1024
MAX_STATE_BYTES = 4 * 1024 * 1024
FORM_WAIT_S = 60  # how long `form` waits for the panel's first scan
POLL_S = 1.0
OPEN, WAITING, STOPPED = "OPEN", "WAITING", "STOPPED"
WAITED, PAY_ASKED, PAGE_CHANGES = "stopped waiting", "pay asked", "page changes"  # why `jf` itself ended a run (local/lib/runner-apply.ts reads them)
_PAGE = re.compile(r"[1-9][0-9]?")
_TAB = re.compile(r"[1-9][0-9]{0,14}")
SENTENCES = {
    "state_dir": "the state folder must be the absolute path of a plain folder outside the repository",
    "state": "the run's state is missing or not readable",
    "env": f"{STATE_ENV} does not name this run's state file",
    "ended": "the run has ended",
    "new": "the start is not JSON of the expected shape (urls, files)",
    "urls": "an address must be a plain https address, and never a LinkedIn one",
    "files": "a file must be this job's own resume or cover letter, as Approve made it",
    "page": "the page number must be the current page or the one after it",
    "pages": f"a run takes at most {MAX_PAGES} pages",
    "used": f"all {MAX_NUMBER} run numbers of this job are used",
    "folder": "the apply-runs folder is not a plain folder",
    "clear": "the apply-runs folder could not be removed",
}


def refuse(kind: str) -> store.TrackerError:
    return store.TrackerError(SENTENCES[kind])


# ---- the state file --------------------------------------------------------------------------------------------------------

def state_path(runs: Path, job: str, n: int) -> Path:
    return Path(runs) / f"apply-{job}-{n}.json"


def hold_path(state_file: Path) -> Path:
    return state_file.with_suffix(".hold")


def tab_path(state_file: Path) -> Path:
    """The hook's note that the run opened its tab (scripts/hooks/runner_apply_guard.py)."""
    return state_file.with_suffix(".tab")


def read_state(path: Path) -> dict:
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
        with os.fdopen(fd, "rb") as handle:
            about = os.fstat(handle.fileno())
            if not stat.S_ISREG(about.st_mode) or about.st_uid != os.getuid() or about.st_size > MAX_STATE_BYTES:
                raise refuse("state")
            data = json.loads(handle.read())
    except (OSError, ValueError):
        raise refuse("state") from None
    if not isinstance(data, dict) or data.get("v") != 1 or data.get("state") not in STATES:
        raise refuse("state")
    return data


def _write_private(path: Path, text: str) -> None:
    temp = path.with_name(f".{path.name}.{os.getpid()}.{secrets.token_hex(4)}.tmp")
    try:
        fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


@contextmanager
def _locked(path: Path):
    fd = os.open(path.with_suffix(".lock"), os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)


def update_state(path: Path, change: Callable[[dict], dict]) -> dict:
    """`change` gets the state as it is now and returns the next one; readers see the old file or the new one, never a part."""
    with _locked(path):
        changed = change(read_state(path))
        _write_private(path, json.dumps(changed, ensure_ascii=False))
        return changed


def _state_dir(root: Path, value: str) -> Path:
    folder = Path(value)
    if not folder.is_absolute() or folder.is_symlink() or not folder.is_dir() or folder.resolve().is_relative_to(Path(root).resolve()):
        raise refuse("state_dir")
    return folder


def managers_state(root: Path, args) -> Path:
    job_dir(root, args.job)
    return state_path(_state_dir(root, args.state_dir), args.job, number(args.n))


def runs_state(root: Path, args) -> Path:
    """The state file the manager named for this run, and only when it is this job's and this number's."""
    job_dir(root, args.job)
    path = Path(os.environ.get(STATE_ENV) or "")
    if not path.is_absolute() or path.name != state_path(Path(), args.job, number(args.n)).name:
        raise refuse("env")
    _state_dir(root, str(path.parent))
    now = read_state(path)
    if (now.get("job"), now.get("n")) != (args.job, int(args.n)):
        raise refuse("env")
    return path


def ended(now: dict, reason: str | None = None) -> dict:
    """The state of a run that is over: nothing is open and no answer is kept."""
    return {**now, "state": "ended", "reason": reason or now["reason"], "pending": None, "answers": {}}


# ---- the run folder --------------------------------------------------------------------------------------------------------

def _runs_folder(job_folder: Path) -> Path:
    folder = job_folder / RUNS_DIR
    if folder.is_symlink() or (folder.exists() and not folder.is_dir()):
        raise refuse("folder")
    return folder


def run_dir(root: Path, job: str, n: int) -> Path:
    folder = _runs_folder(job_dir(root, job)) / str(n)
    if folder.is_symlink() or not folder.is_dir():
        raise refuse("folder")
    return folder


def form_path(folder: Path, page: int) -> Path:
    return folder / f"form-{page}.json"


def write_json(path: Path, data) -> None:
    write_whole(path, json.dumps(data, indent=2, ensure_ascii=False) + "\n")


def read_form(folder: Path, page: int) -> dict:
    path = form_path(folder, page)
    try:
        if path.is_symlink():
            raise refuse("folder")
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise store.TrackerError("the page's form file is missing or not readable") from None


def clear_folder(root: Path, job: str) -> None:
    """Remove every run folder of the job. A link is unlinked, never followed."""
    folder = job_dir(root, job) / RUNS_DIR
    _remove(folder)


def _remove(folder: Path) -> None:
    try:
        if folder.is_symlink() or (os.path.lexists(folder) and not folder.is_dir()):
            folder.unlink()
        elif folder.is_dir():
            shutil.rmtree(folder)
    except OSError:
        raise refuse("clear") from None


def clear_after_write(root: Path, job: str) -> None:
    """After a job left `tailored`: a failure is a warning, never a failed command. A run still going loses its folder and stops on its next call."""
    try:
        clear_folder(root, job)
    except store.TrackerError as exc:
        print(f"warning: {exc}", file=sys.stderr)


# ---- new -------------------------------------------------------------------------------------------------------------------

def read_body() -> str:
    return sys.stdin.read(MAX_BODY_BYTES + 1)


def _check_url(value) -> str:
    try:
        parts = urlsplit(value) if isinstance(value, str) and value.isprintable() and " " not in value else None
        plain = parts is not None and parts.scheme == "https" and bool(parts.hostname) and "@" not in parts.netloc and not parts.fragment
    except ValueError:
        plain = False
    if not plain or platforms.is_linkedin_host(parts.hostname):
        raise refuse("urls")
    return value


def _check_file(root: Path, job_folder: Path, value) -> str:
    from .formplan_user import upload_names  # late: it pulls in the form-plan checks

    path = Path(value) if isinstance(value, str) else Path()
    named = any(pattern is not None and pattern.fullmatch(path.name) for pattern in upload_names(root))
    if not path.is_absolute() or not named or path.is_symlink() or not path.is_file() or path.parent.resolve() != job_folder.resolve():
        raise refuse("files")
    return str(path)


def _check_start(root: Path, job_folder: Path, text: str) -> tuple[list[str], list[str]]:
    try:
        data = json.loads(text)
    except ValueError:
        raise refuse("new") from None
    if not isinstance(data, dict) or set(data) != {"urls", "files"}:
        raise refuse("new")
    for value in data.values():
        if not isinstance(value, list) or not 1 <= len(value) <= 2:
            raise refuse("new")
    return [_check_url(url) for url in data["urls"]], [_check_file(root, job_folder, path) for path in data["files"]]


def start(root: Path, job: str, runs: Path, text: str) -> int:
    job_folder = job_dir(root, job)
    status = store.read_job(job_folder).meta.get("status")
    if status not in STATUSES:
        raise store.TrackerError(f"a job in status {status} takes no apply run (allowed: {', '.join(STATUSES)})")
    urls, files = _check_start(root, job_folder, text)
    parent = _runs_folder(job_folder)
    for n in range(1, MAX_NUMBER + 1):
        path = state_path(runs, job, n)
        if os.path.lexists(path) or os.path.lexists(parent / str(n)):
            continue
        (parent / str(n)).mkdir(parents=True)
        _write_private(path, json.dumps({
            "v": 1, "job": job, "n": n, "state": "working", "reason": None, "page": 0, "seen": "", "asked": 0, "urls": urls, "files": files, "tab": None, "rev": 0,
            "scan": "", "options": {}, "yours": [], "pending": None, "answers": {}, "waited_s": 0}, ensure_ascii=False))
        return n
    raise refuse("used")


def cmd_new(root: Path, args) -> int:
    print(start(root, args.job, _state_dir(root, args.state_dir), read_body()))
    return EXIT_OK


# ---- request and form ------------------------------------------------------------------------------------------------------

def request_page(root: Path, path: Path, folder: Path, page: int, text: str) -> dict:
    """Sort one scanned page. A page whose questions changed needs a new hold report, and drops a question asked about the old ones."""
    from . import applyrun_form  # late: it pulls in the bank

    def change(now: dict) -> dict:
        if now["state"] == "ended":
            raise refuse("ended")
        if page > MAX_PAGES:
            raise refuse("pages")
        if page not in (now["page"], now["page"] + 1) or page < 1:
            raise refuse("page")
        document, options = applyrun_form.build_page(root, inventory, page, now["files"], now["yours"])
        shown, figures = applyrun_form.shown_digest(inventory), sorted({*now.get("figures", []), *applyrun_form.figures(inventory)})
        scans = 1 if page != now["page"] else now.get("scans", 0) + (shown != now.get("shown"))
        if scans > MAX_SCANS or len(figures) > MAX_FIGURES:
            hold_path(path).unlink(missing_ok=True)
            return ended(now, PAGE_CHANGES)
        write_json(form_path(folder, page), document)
        counted = {**now, "rev": now["rev"] + 1, "scans": scans, "shown": shown, "figures": figures}
        if document["scan"] == now["scan"]:
            return counted
        hold_path(path).unlink(missing_ok=True)
        return {**counted, "page": page, "scan": document["scan"], "options": options, "pending": None}

    inventory = applyrun_form.parse_page(text)
    return update_state(path, change)


def cmd_request(root: Path, args) -> int:
    if not _PAGE.fullmatch(args.page):
        raise refuse("page")
    path = managers_state(root, args)
    request_page(root, path, run_dir(root, args.job, int(args.n)), int(args.page), read_body())
    return EXIT_OK


def wait_until(path: Path, ready: Callable[[dict], bool], seconds: float) -> tuple[dict, bool]:
    """`(the state, whether it is ready)`: looks once a second until `ready`, the run's end or `seconds` have gone by."""
    end = time.monotonic() + seconds
    while True:
        now = read_state(path)
        if now["state"] == "ended" or ready(now):
            return now, now["state"] != "ended"
        if time.monotonic() >= end:
            return now, False
        time.sleep(POLL_S)


def cmd_form(root: Path, args) -> int:
    """`OPEN <address>` lines until the run has its tab, then the page's questions once the panel has scanned it."""
    path = runs_state(root, args)
    folder = run_dir(root, args.job, int(args.n))
    now = read_state(path)
    if now["state"] == "working" and now["page"] == 0 and not os.path.lexists(tab_path(path)):
        print("\n".join(f"{OPEN} {url}" for url in now["urls"]))
        return EXIT_OK
    now, ready = wait_until(path, lambda s: s["page"] > 0 and s["state"] == "working", FORM_WAIT_S)
    if not ready:
        print(STOPPED if now["state"] == "ended" else WAITING)
        return EXIT_OK
    document = read_form(folder, now["page"])
    update_state(path, lambda s: {**s, "seen": document["scan"]})
    print(json.dumps(document, indent=2, ensure_ascii=False))
    return EXIT_OK


# ---- set-state and clear ---------------------------------------------------------------------------------------------------

def cmd_set_state(root: Path, args) -> int:
    """`ended` is for good. Pausing drops the hold report, so that going on needs a new one. The tab is set once."""
    path = managers_state(root, args)
    if args.tab is not None and not _TAB.fullmatch(args.tab):
        raise store.TrackerError("the tab must be a plain number")

    def change(now: dict) -> dict:
        if now["state"] == "ended" and args.state != "ended":
            raise refuse("ended")
        tab = None if args.tab is None else int(args.tab)
        if tab is not None and now["tab"] not in (None, tab):
            raise store.TrackerError("the run already has another tab")
        if args.state != "working":
            hold_path(path).unlink(missing_ok=True)
        after = {**now, "state": args.state, "tab": now["tab"] if tab is None else tab}
        return ended(after) if args.state == "ended" else after

    update_state(path, change)
    return EXIT_OK


def cmd_clear(root: Path, args) -> int:
    path = managers_state(root, args)
    _remove(_runs_folder(job_dir(root, args.job)) / str(int(args.n)))
    for one in (path, hold_path(path), tab_path(path), path.with_suffix(".lock")):
        one.unlink(missing_ok=True)
    return EXIT_OK


# ---- the command line ------------------------------------------------------------------------------------------------------

def _command(inner, name: str, func, text: str, *, manager: bool, numbered: bool = True):
    p = inner.add_parser(name, help=text)
    p.add_argument("job", help="a job id such as 2026-10-01-company-title (not a path)")
    if numbered:
        p.add_argument("n", help=f"the run number, 1 to {MAX_NUMBER}")
    if manager:
        p.add_argument("--state-dir", required=True, help="the manager's runs folder, outside the repository")
    p.set_defaults(func=func)
    return p


def add_commands(sub) -> None:
    """Register `jf apply-run <subcommand>` on the top-level subparsers."""
    parser = sub.add_parser("apply-run", help="the questions, answers and state of a run that fills one application form (new, request, form, ask, wait, answer, status, set-state, clear)")
    inner = parser.add_subparsers(dest="apply_run_command", required=True)
    _command(inner, "new", cmd_new, "start a run for a tailored job ({urls, files} on stdin); prints its number", manager=True, numbered=False)
    p = _command(inner, "request", cmd_request, "sort one scanned page (inventory on stdin) into form-<page>.json", manager=True)
    p.add_argument("--page", required=True, help="the page's number: the current page again, or the next one")
    _command(inner, "form", cmd_form, "for the run: the address to OPEN, then the current page's questions as JSON, or WAITING or STOPPED", manager=False)
    p = _command(inner, "set-state", cmd_set_state, "hand the page over, take it back, or end the run", manager=True)
    p.add_argument("state", choices=STATES)
    p.add_argument("--tab", help="the run's own browser tab")
    _command(inner, "clear", cmd_clear, "remove the run's folder and its state", manager=True)
    importlib.import_module(f"{__package__}.applyrun_ask").add_commands(inner, _command)
