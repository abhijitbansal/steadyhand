"""`jf upstream sync [--no-fetch]`: merge Steadyhand updates (the `upstream` remote's main) into the current session branch.

The template never tracks a person's data, so a normal update merges without touching it. Refused before anything merges:
main, master or a detached HEAD (start a session branch), uncommitted changes, no `upstream` remote, an update that touches a
data path (profile/, tracker/, research/, or a path named exactly so; compared without regard to case, because macOS folds it),
one that touches a path the copy's template/manifest.yaml lists under `exclude` and the copy does not already track (this
repository's notes, the owner-only export skill; a manifest that cannot be read refuses too), or one whose path differs from a
tracked path only in case. The site's content and config (site/content/, site/wrangler.jsonc) are the person's own: an
update to them is not applied (their version stays) and is listed. Files that guard the data or steer the sessions (.gitignore,
.github/, .claude/, .agents/, .cursor/, hook scripts, site/, AGENTS.md, CLAUDE.md, pyproject.toml, any package.json) merge but
are listed as "review before you push". The user's copy ships the template's own README and CODEOWNERS, so those
update normally: the owner's manifest `exclude` list describes the private repository, never a copy. A conflict is aborted
and reported, leaving the branch as it was. It never pushes. Exit 0 merged or nothing new, 1 refused, 2 error.

The update pull request must then be merged with a merge commit, never a squash: a squash drops the template's commits from the copy's
history, so the next update replays the first one's changes against the old base and conflicts (tests/test_upstream.py simulates both).
`sync` says so after a merge, and again when it aborts on a conflict.
"""
from __future__ import annotations

import subprocess
from dataclasses import dataclass, field
from pathlib import Path

import yaml

from . import repo_cmd, template_manifest

EXIT_OK, EXIT_REFUSED = 0, 1
PROTECTED = ("main", "master")
DATA_PATHS = ("profile/", "tracker/", "research/")
# The site's content and config start as the template's fictional twins and become the person's own (their story, their D1 id and
# route). An update that changes them is neither merged over their edits nor silently applied: their version stays and the path is
# listed. A file upstream adds under site/content/ is new to them and merges.
USER_SITE_PATHS = ("site/content/", "site/wrangler.jsonc")
# Merged like any file, but a bad release could use them to move the data out or run code on their machine: the person reads the
# diff before pushing. The site deploys publicly on a merge to main; package.json scripts run at `npm ci`; the agent files steer
# every session.
REVIEW_PATHS = (".gitignore", ".github/", ".claude/", ".agents/", ".cursor/", "scripts/hooks/", "site/", "agents.md", "claude.md", "pyproject.toml")
REVIEW_BASENAMES = ("package.json",)


@dataclass(frozen=True)
class SyncResult:
    merged: bool
    changed: list[str] = field(default_factory=list)
    problems: list[str] = field(default_factory=list)
    review: list[str] = field(default_factory=list)
    kept: list[str] = field(default_factory=list)  # upstream changed these site files; the person's version stayed


def _git(repo: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], cwd=repo, capture_output=True, text=True, check=False)


def _under(path: str, prefixes: tuple[str, ...]) -> bool:
    return path.lower().startswith(prefixes)


def _is_data(path: str) -> bool:
    """A data folder or anything in it, case aside; a path named exactly like the folder (a file, a link, a submodule) counts."""
    return _under(path + "/", DATA_PATHS)


def _never_shipped(repo: Path, changed: list[str]) -> list[str]:
    """Changed paths the copy's own template/manifest.yaml lists under `exclude`, that the copy does not already track. The
    exclude list also holds the owner's variants of files the template ships under the same name (README.md, the CODEOWNERS file,
    the auto-merge workflow, the site's content twins): the copy tracks those, so an update to them is the template updating
    itself. A path the copy does not track is one the template has no reason to send (this repository's notes, the owner-only
    export skill). Raises when the manifest cannot be read: a check that cannot run must not pass."""
    manifest = template_manifest.load(repo)
    return [path for path in changed
            if (manifest.never_ships(path) or manifest.never_ships(path.lower()))
            and _git(repo, "cat-file", "-e", f"HEAD:{path}").returncode != 0]


def _needs_review(path: str) -> bool:
    return _under(path, REVIEW_PATHS) or path.lower().rsplit("/", 1)[-1] in REVIEW_BASENAMES


def _merge_keeping_site_files(repo: Path, own: list[str]) -> tuple[bool, list[str]]:
    """Merge upstream/main but leave the person's version of each path in `own` that they already have. (merged, kept paths). A
    conflict in any other path aborts. A conflict only in `own` paths is resolved by keeping theirs."""
    merged = _git(repo, "merge", "--no-commit", "--no-ff", "upstream/main")
    if merged.returncode != 0:
        unresolved = [p for p in _git(repo, "diff", "--name-only", "--diff-filter=U", "-z").stdout.split("\0") if p]
        if not unresolved or any(p not in own for p in unresolved):
            _git(repo, "merge", "--abort")
            return False, []
    kept = [path for path in own if _git(repo, "cat-file", "-e", f"HEAD:{path}").returncode == 0]
    for path in kept:
        if _git(repo, "checkout", "HEAD", "--", path).returncode != 0:
            _git(repo, "merge", "--abort")
            return False, []
    if _git(repo, "commit", "--no-edit").returncode != 0:
        _git(repo, "merge", "--abort")
        return False, []
    return True, kept


def _case_clashes(repo: Path, changed: list[str]) -> list[str]:
    """Changed paths that name a tracked file with different capitals: on a case-folding disk they overwrite it."""
    tracked = _git(repo, "ls-files", "-z").stdout.split("\0")
    spelled = {name.lower(): name for name in tracked if name}
    return [path for path in changed if spelled.get(path.lower(), path) != path]


def sync(repo: Path, fetch: bool = True) -> SyncResult:
    repo = Path(repo)
    branch = _git(repo, "branch", "--show-current").stdout.strip()
    if not branch or branch in PROTECTED:
        return SyncResult(False, problems=["start a session branch first (uv run jf session start --prefix feat --topic update)"])
    if _git(repo, "status", "--porcelain", "--untracked-files=no").stdout.strip():
        return SyncResult(False, problems=["the tree has uncommitted changes; commit them first"])
    if _git(repo, "remote", "get-url", "upstream").returncode != 0:
        return SyncResult(False, problems=["no upstream remote; add the template: git remote add upstream <Steadyhand repository URL>"])
    if fetch and _git(repo, "fetch", "upstream").returncode != 0:
        return SyncResult(False, problems=["git fetch upstream failed (offline, or the address is wrong)"])
    # --no-renames: a rename is a delete plus an add, so both sides are judged (a rename hides the deleted path otherwise).
    diff = _git(repo, "diff", "--no-renames", "--name-only", "-z", "HEAD...upstream/main")
    if diff.returncode != 0:
        return SyncResult(False, problems=["upstream/main is not there; run git fetch upstream"])
    changed = sorted(filter(None, diff.stdout.split("\0")))
    if not changed:
        return SyncResult(False, [], [])
    data = [path for path in changed if _is_data(path)]
    problems = [f"the update touches {path}, which is your data; nothing merged" for path in data]
    problems += [f"the update touches {path}, which differs only in case from a file you track; nothing merged"
                 for path in _case_clashes(repo, changed) if path not in data]
    try:
        problems += [f"the update touches {path}, which template/manifest.yaml says never ships; nothing merged"
                     for path in _never_shipped(repo, [p for p in changed if p not in data])]
    except (OSError, ValueError, yaml.YAMLError):
        problems.append("template/manifest.yaml is missing or unreadable, so the update cannot be checked; nothing merged")
    if problems:
        return SyncResult(False, changed, problems)
    own = [path for path in changed if _under(path, USER_SITE_PATHS)]
    kept: list[str] = []
    if own:
        ok, kept = _merge_keeping_site_files(repo, own)
    else:
        ok = _git(repo, "merge", "--no-edit", "upstream/main").returncode == 0
        if not ok:
            _git(repo, "merge", "--abort")
    if not ok:
        return SyncResult(False, changed, ["the update has a conflict with your changes; merge aborted, nothing changed"])
    return SyncResult(True, changed, [], [path for path in changed if _needs_review(path)], kept)


def _repo_flag(root: Path) -> str:
    """`--repo github.com/owner/name` from `origin`, or a `<owner>/<repo>` placeholder. A bare `gh pr merge <number>` asks `upstream`, the
    public template, whose pull request with that number is not yours."""
    args = repo_cmd.origin_repo_args(root)
    return " ".join(args) if args else "--repo <owner>/<repo>"


def merge_commit_advice(root: Path) -> str:
    return (
        "when you open the pull request for this update branch, merge it with a merge commit, not squash "
        f"(gh pr merge <number> --merge {_repo_flag(root)}, or the Merge pull request button; keep squash for your other pull requests). "
        "A squash hides the template's commits from git, so the next update repeats this one's changes and conflicts. "
        "If merge commits are off in your repository, turn them on under Settings, General, Pull Requests."
    )


def squash_conflict_hint(root: Path) -> str:
    return (
        "note: if you squash-merged an earlier update pull request, that is the likely cause: git no longer knows the update was applied. "
        f"Merge update pull requests with a merge commit (gh pr merge <number> --merge {_repo_flag(root)}). To recover now, merge by hand and keep your side "
        "where the two sides made the same change."
    )


def cmd_sync(root, args) -> int:
    result = sync(Path(root), fetch=not args.no_fetch)
    for problem in result.problems:
        print(f"refused: {problem}")
    if any("conflict" in problem for problem in result.problems):
        print(squash_conflict_hint(Path(root)))
    if result.problems:
        return EXIT_REFUSED
    if not result.merged:
        print("nothing new upstream")
        return EXIT_OK
    print(f"merged {len(result.changed)} changed file(s) from upstream/main; run the tests, then push your branch")
    print(merge_commit_advice(Path(root)))
    if result.review:
        print("review before you push:")
        for path in result.review:
            print(f"  {path}")
    if result.kept:
        print("kept your version of these site files (upstream changed them; see what with `git diff HEAD upstream/main -- <path>`):")
        for path in result.kept:
            print(f"  {path}  (git diff HEAD upstream/main -- {path})")
    return EXIT_OK


def add_commands(sub) -> None:
    parser = sub.add_parser("upstream", help="updates from the Steadyhand template")
    actions = parser.add_subparsers(dest="upstream_command", required=True)
    go = actions.add_parser("sync", help="merge upstream/main into this session branch (never your data; never pushes)")
    go.add_argument("--no-fetch", action="store_true")
    go.set_defaults(func=cmd_sync)
