"""`jf session start`: the session-start routine of AGENTS.md and docs/reference/tooling.md (Git) as one command.

Refuses a dirty tree, runs a read-only `git fetch origin`, lists pending bot work (a `bot/run-*` branch on origin whose PR is not
merged; without `gh` the state is unknown and counts as pending, because a squash merge leaves the branch looking unmerged), and
only when none is pending makes `<prefix>/<yyyy-mm-dd>[-topic]` off `origin/main` with no upstream. It never commits, pushes, merges or deletes a branch (its `fetch --prune` only drops remote-tracking refs the remote no longer has).
Exit 0 branch made, 1 refused (dirty tree or pending bot work), 2 error.
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

from . import local, repo_cmd
from .localbranch import FETCH_TIMEOUT_SECONDS, _git, _in_progress, _out, _ref_exists

EXIT_OK, EXIT_REFUSED, EXIT_ERROR = 0, 1, 2
PREFIXES = ("jobs", "feat", "docs")
BOT_REF_PREFIX = "refs/remotes/origin/bot/"
TOPIC_MAX = 40
MAX_SUFFIX = 99
GH_TIMEOUT_SECONDS = 20.0


@dataclass(frozen=True)
class StartResult:
    branch: str | None
    problems: list[str] = field(default_factory=list)
    pending: list[str] = field(default_factory=list)


def _slug(topic: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", topic.lower()).strip("-")[:TOPIC_MAX].strip("-")


def gh_bot_state(branch: str, repo: Path | None = None) -> str:
    """`merged`, `open`, `closed` or `unknown` for the newest PR whose head is `branch` (name without `origin/`).

    gh runs inside `repo` and names origin's repository with `--repo`: without it gh prefers an `upstream` remote, the public template.
    When origin cannot be named gh is not run at all. Any gh failure is `unknown`, never `open`."""
    if not shutil.which("gh"):
        return "unknown"
    repo_args = repo_cmd.origin_repo_args(repo)
    if repo_args is None:
        return "unknown"
    try:
        done = subprocess.run(["gh", "pr", "list", "--state", "all", "--head", branch, "--limit", "1", "--json", "state", *repo_args],
                              capture_output=True, text=True, timeout=GH_TIMEOUT_SECONDS, check=False, cwd=repo)
        if done.returncode != 0:
            return "unknown"
        rows = json.loads(done.stdout)
    except (OSError, subprocess.SubprocessError, ValueError):
        return "unknown"
    if not rows:
        return "open"  # a pushed branch with no PR is work nobody has landed
    state = rows[0].get("state")
    return {"MERGED": "merged", "CLOSED": "closed"}.get(state, "open")


def _pending_bot_work(repo: Path, bot_state: Callable[[str], str]) -> list[str]:
    listing = _out(repo, "for-each-ref", "--format=%(refname)", BOT_REF_PREFIX)
    if listing is None:
        raise ValueError("git for-each-ref failed; cannot tell whether bot work is pending")
    pending = []
    for ref in filter(None, listing.splitlines()):
        short = ref.removeprefix("refs/remotes/")  # origin/bot/run-...
        state = bot_state(short.removeprefix("origin/"))
        if state == "merged":
            continue
        pending.append(f"{short} ({state})" if state != "unknown" else f"{short} (state unknown: gh is missing, not logged in, or failed)")
    return pending


def _free_name(repo: Path, base: str) -> str:
    for n in range(1, MAX_SUFFIX + 1):
        name = base if n == 1 else f"{base}-{n}"
        if not _ref_exists(repo, f"refs/heads/{name}") and not _ref_exists(repo, f"refs/remotes/origin/{name}"):
            return name
    raise ValueError(f"no free branch name from {base} to {base}-{MAX_SUFFIX}")


def start(repo: Path, *, prefix: str, topic: str | None = None, fetch: bool = True, ignore_bot: bool = False,
          bot_state: Callable[[str], str] | None = None, today: date | None = None) -> StartResult:
    if prefix not in PREFIXES:
        raise ValueError(f"prefix must be one of {', '.join(PREFIXES)} (bot/ is for the scheduled run only)")
    top = _out(repo, "rev-parse", "--show-toplevel")
    if top is None or Path(top).resolve() != Path(repo).resolve():
        raise ValueError(f"{repo} is not the top of a git checkout; run from the repository root or point --root at it")
    busy = _in_progress(repo)
    if busy:
        return StartResult(None, [f"a {busy} is in progress; finish or abort it first"])
    dirty = _out(repo, "status", "--porcelain")
    if dirty is None:
        raise ValueError(f"{repo} is not a git checkout")
    if dirty:
        return StartResult(None, ["the tree has uncommitted changes; commit or stash them first"])
    if _out(repo, "remote", "get-url", "origin") is None:
        raise ValueError("this copy has no origin remote; create your private repository first ("
                         f"{repo_cmd.PRIVATE_REPO_STEPS}), then check it with jf repo visibility")
    if fetch and _git(repo, "fetch", "origin", "--prune", timeout=FETCH_TIMEOUT_SECONDS).returncode != 0:
        raise ValueError("git fetch origin failed (offline or no remote); pass --no-fetch to branch from the last fetch")
    if not _ref_exists(repo, "refs/remotes/origin/main"):
        raise ValueError("origin/main does not exist; fetch the remote first")
    state_of = bot_state or (lambda branch: gh_bot_state(branch, repo))
    pending = [] if ignore_bot else _pending_bot_work(repo, state_of)
    if pending:
        return StartResult(None, ["land pending bot work first (open the PR, confirm CI, hand the owner the merge line), or pass --ignore-bot"], pending)
    day = (today or local._today()).isoformat()
    slug = _slug(topic) if topic else ""
    name = _free_name(repo, f"{prefix}/{day}" + (f"-{slug}" if slug else ""))
    made = _git(repo, "switch", "-c", name, "--no-track", "origin/main")  # a branch must never inherit origin/main as its upstream (gitops refuses to push it)
    if made.returncode != 0:
        raise ValueError("git switch failed; run it yourself to see why")
    return StartResult(name)


def cmd_start(root, args) -> int:
    result = start(root, prefix=args.prefix, topic=args.topic, fetch=not args.no_fetch, ignore_bot=args.ignore_bot)
    for line in result.pending:
        print(f"pending: {line}")
    for line in result.problems:
        print(f"refused: {line}")
    if result.branch:
        print(f"branch: {result.branch} (from origin/main)")
    return EXIT_OK if result.branch else EXIT_REFUSED


def add_commands(sub) -> None:
    parser = sub.add_parser("session", help="session-start routine: fetch, check pending bot work, branch off origin/main")
    actions = parser.add_subparsers(dest="session_command", required=True)
    go = actions.add_parser("start", help="make <prefix>/<date>[-topic] off a fresh origin/main (never commits, pushes or deletes)")
    go.add_argument("--prefix", required=True, choices=PREFIXES, help="jobs for tracker work, feat or docs for code, site and docs")
    go.add_argument("--topic", help="short topic appended to the branch name")
    go.add_argument("--no-fetch", action="store_true", help="skip git fetch origin (offline)")
    go.add_argument("--ignore-bot", action="store_true", help="branch even when bot/run-* work is pending")
    go.set_defaults(func=cmd_start)
