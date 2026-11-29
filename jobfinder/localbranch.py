"""`jf local` puts the session on its own branch when it starts on main, master or a detached HEAD.

It runs a read-only `git fetch origin`, then `git switch -c jobs/<date>-local`. It never commits, pushes or opens a PR.
Only the checkout that holds the workspace (JF_ROOT) is touched; an enclosing repository is left alone.
"""
from __future__ import annotations

import os
import shutil
import subprocess
from dataclasses import dataclass
from datetime import date
from pathlib import Path

TRUNKS = ("main", "master")
FETCH_TIMEOUT_SECONDS = 20.0
GIT_TIMEOUT_SECONDS = 10.0
MAX_NAME_SUFFIX = 99
IN_PROGRESS_MARKERS = ("rebase-merge", "rebase-apply", "MERGE_HEAD", "BISECT_LOG", "CHERRY_PICK_HEAD", "REVERT_HEAD")


@dataclass(frozen=True)
class BranchResult:
    """`branch` is the branch the session runs on (None when unknown or skipped); `notes` are stderr lines in order."""
    branch: str | None
    created: bool
    notes: tuple[str, ...]


def _env() -> dict[str, str]:
    env = dict(os.environ)
    env["GIT_TERMINAL_PROMPT"] = "0"  # a fetch must fail, not ask for a password on the launcher's terminal
    env.setdefault("GIT_SSH_COMMAND", "ssh -o BatchMode=yes")
    env["GIT_OPTIONAL_LOCKS"] = "0"
    return env


def _git(root: Path, *args: str, timeout: float = GIT_TIMEOUT_SECONDS) -> subprocess.CompletedProcess:
    """Run `git -C root ...` without a shell. A launch failure or timeout reads as a failed command (code 127)."""
    try:
        return subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, timeout=timeout,
                              env=_env(), stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired) as exc:
        return subprocess.CompletedProcess(["git", *args], 127, "", f"{type(exc).__name__}")


def _out(root: Path, *args: str) -> str | None:
    result = _git(root, *args)
    return result.stdout.strip() if result.returncode == 0 else None


def _ref_exists(root: Path, ref: str) -> bool:
    return _git(root, "show-ref", "--verify", "--quiet", ref).returncode == 0


def _skip(note: str, *, warn: bool = True) -> BranchResult:
    return BranchResult(None, False, (f"warning: {note}" if warn else note,))


def _in_progress(root: Path) -> str | None:
    git_dir = _out(root, "rev-parse", "--absolute-git-dir")
    if not git_dir:
        return None
    return next((marker for marker in IN_PROGRESS_MARKERS if (Path(git_dir) / marker).exists()), None)


def _free_name(root: Path, today: date) -> str | None:
    base = f"jobs/{today.isoformat()}-local"
    for index in range(1, MAX_NAME_SUFFIX + 1):
        name = base if index == 1 else f"{base}-{index}"
        if not (_ref_exists(root, f"refs/heads/{name}") or _ref_exists(root, f"refs/remotes/origin/{name}")):
            return name
    return None


def _start_point(root: Path, current: str | None, fetched: bool) -> tuple[str | None, str]:
    """(ref to branch from, human note). Only a clean tree after a successful fetch uses the remote trunk; a status that
    cannot be read is not a clean tree."""
    status = _out(root, "status", "--porcelain")
    if status is None:
        return None, "local HEAD (could not read the working tree's status)"
    if status:
        return None, "local HEAD (working tree has changes; they come along)"
    if not fetched:
        return None, "local HEAD (could not fetch origin)"
    for trunk in ((current,) if current in TRUNKS else TRUNKS):
        if _ref_exists(root, f"refs/remotes/origin/{trunk}"):
            return f"origin/{trunk}", f"origin/{trunk}"
    return None, "local HEAD (no origin trunk found)"


def _create(root: Path, name: str, start: str | None) -> subprocess.CompletedProcess:
    # --no-track: the new branch must not inherit origin/main as its upstream.
    args = ("-c", name, "--no-track", start) if start else ("-c", name)
    result = _git(root, "switch", *args)
    if result.returncode != 0 and "not a git command" in result.stderr:  # git older than 2.23
        result = _git(root, "checkout", "--no-track", "-b", name, *([start] if start else []))
    return result


def ensure_session_branch(root: Path, today: date) -> BranchResult:
    """Branch off when HEAD is main, master or detached; otherwise report the current branch and change nothing."""
    if shutil.which("git") is None:
        return _skip("git is not installed; not creating a session branch")
    top = _out(root, "rev-parse", "--show-toplevel")
    if top is None:
        return _skip("not inside a git repository; no session branch", warn=False)
    try:
        same = Path(top).resolve() == root.resolve()
    except OSError:
        same = False
    if not same:
        return _skip(f"{root} is inside the repository at {top} but is not the workspace root of a checkout; "
                     "not creating a session branch there")
    if _git(root, "rev-parse", "--verify", "--quiet", "HEAD").returncode != 0:
        return _skip("the repository has no commits yet; not creating a session branch", warn=False)
    marker = _in_progress(root)
    if marker:
        return _skip(f"a git operation is in progress ({marker}); not creating a session branch")
    current = _out(root, "symbolic-ref", "--quiet", "--short", "HEAD")  # None when detached
    if current is not None and current not in TRUNKS:
        return BranchResult(current, False, (f"branch: {current} in {top} (left as it is)",))

    fetched = _git(root, "fetch", "--quiet", "origin", timeout=FETCH_TIMEOUT_SECONDS).returncode == 0
    notes = [] if fetched else ["warning: git fetch origin failed (offline or no origin); using local state"]
    name = _free_name(root, today)
    if name is None:
        return BranchResult(current, False, (*notes, "warning: no free jobs/<date>-local branch name; staying put"))
    start, described = _start_point(root, current, fetched)
    result = _create(root, name, start)
    if result.returncode != 0:
        detail = result.stderr.strip().splitlines()[:1]
        return BranchResult(current, False, (*notes, f"warning: could not create {name} ({'; '.join(detail) or 'git failed'}); "
                                                      f"staying on {current or 'a detached HEAD'}"))
    return BranchResult(name, True, (*notes, f"branch: created {name} from {described} in {top}; "
                                              "nothing is committed or pushed, and no PR is opened"))
