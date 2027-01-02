"""`jf git status|commit|push`: the only way the local manager commits and pushes.

Names only: nothing here returns, prints or logs a diff or file content (a ticked `fields.yaml` is committed, never shown;
`apply-record` has already replaced the comp figure in it, and `commit` scans the named files for the figure before it runs git).
A commit names explicit paths from a short allowlist and uses literal pathspecs, so nothing the owner did not tick rides along.
A push goes to `origin` only, to a fully qualified `refs/heads/<upstream branch>` (or sets one with `-u`); it never forces,
merges or opens a PR. Both refuse on main or master (any letter case) or a HEAD that is not on a local branch, in the words
the runner uses. A failed git step reports a fixed sentence: git, hook and filter-driver output (which can hold file text) is never relayed.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

from .localbranch import GIT_TIMEOUT_SECONDS, _env

TRUNKS = ("main", "master")
COMMIT_ALLOWED_PREFIXES = ("tracker/", "profile/answer-bank.yaml", "profile/application-answers.md", "research/learnings.md")
NEVER = ("profile/private-comp.md",)
BANK_FILE = "profile/answer-bank.yaml"
# Files a commit scans for the comp figure: all of profile/, every fields.yaml and every messages/, answers/, form-plans/ and apply-runs/ file. Posting
# data (jd.md, job.md) is left out: an employer's pay range can coincide with the figure.
COMP_SCAN_PROFILE = "profile/"
COMP_SCAN_FIELDS = "fields.yaml"
COMP_SCAN_MESSAGES = "messages"
COMP_SCAN_ANSWERS = "answers"  # a drafted answer, its claims file and its request, in a job folder
COMP_SCAN_FORM_PLANS = "form-plans"  # a form plan's files (gitignored, so only a force-added one gets here), in a job folder
COMP_SCAN_APPLY_RUNS = "apply-runs"  # what an apply run was given and what it asked; gitignored too
MESSAGE_MIN_CHARS, MESSAGE_MAX_CHARS = 5, 120
COMMIT_TIMEOUT_SECONDS = 30.0
PUSH_TIMEOUT_SECONDS = 60.0
PUSH_REMOTE = "origin"
HEADS = "refs/heads/"
COMMIT_REFUSED_BY_GIT = "git refused the commit (a hook or git error); run git commit yourself to see why"
PUSH_REFUSED_BY_GIT = "git refused the push (rejected, a hook or git error); run git push yourself to see why"
# Ambient variables that redirect git or change what a path means; none may reach the git calls made here.
SCRUBBED_ENV = frozenset({
    "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_NAMESPACE", "GIT_PREFIX", "GIT_GLOB_PATHSPECS", "GIT_NOGLOB_PATHSPECS", "GIT_LITERAL_PATHSPECS", "GIT_ICASE_PATHSPECS",
    "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT", "GIT_QUARANTINE_PATH", "GIT_REPLACE_REF_BASE", "GIT_NO_REPLACE_OBJECTS",
    "GIT_EXEC_PATH", "GIT_SHALLOW_FILE", "GIT_GRAFT_FILE", "GIT_CONFIG",
    "GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM",
})
SCRUBBED_ENV_PREFIXES = ("GIT_CONFIG_KEY_", "GIT_CONFIG_VALUE_", "GIT_PUSH_OPTION")
BRANCH_FIRST = "branch first: restart `jf local` without --no-branch"
EXIT_OK, EXIT_REFUSED = 0, 1


class Refusal(Exception):
    """A rule said no. Nothing was changed. `jf` exits 1."""


class GitError(ValueError):
    """git itself failed. `jf` exits 2 (a ValueError, so `cli.main` reports it as an error)."""


def _clean_env() -> dict[str, str]:
    return {key: value for key, value in _env().items()
            if key not in SCRUBBED_ENV and not key.startswith(SCRUBBED_ENV_PREFIXES)}


def _git(root: Path, *args: str, timeout: float = GIT_TIMEOUT_SECONDS) -> subprocess.CompletedProcess:
    """`git -C root ...` without a shell and without the ambient redirecting variables. A launch failure reads as code 127."""
    try:
        return subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True, timeout=timeout,
                              env=_clean_env(), stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired) as exc:
        return subprocess.CompletedProcess(["git", *args], 127, "", f"{type(exc).__name__}")


def _must(root: Path, what: str, *args: str, timeout: float | None = None, fixed: str | None = None) -> str:
    """Run git or raise GitError with a fixed sentence. git's own stderr is never relayed: a clean-filter driver or a
    hook can write file text to it, on any step."""
    result = _git(root, *args, **({} if timeout is None else {"timeout": timeout}))
    if result.returncode != 0:
        raise GitError(fixed or f"{what} failed (exit {result.returncode})")
    return result.stdout


def _optional(root: Path, *args: str) -> str | None:
    result = _git(root, *args)
    out = result.stdout.strip() if result.returncode == 0 else ""
    return out or None


def committed_unchanged(root: Path, target: Path) -> bool:
    """True only for a regular file (not a link) inside the checkout at `root` that git tracks and that matches HEAD in the index and
    the working tree. Anything else (untracked, staged, edited, hidden with --assume-unchanged or --skip-worktree, outside the
    checkout, a folder, no commits) is False, so a caller that reads only such files reads nothing an agent has just written."""
    try:
        if target.is_symlink() or not target.is_file():
            return False
        spec = f":(literal){target.resolve().relative_to(root.resolve()).as_posix()}"
    except (OSError, ValueError):
        return False
    listed = _git(root, "ls-files", "-v", "--error-unmatch", "--", spec)
    if listed.returncode != 0 or not listed.stdout.startswith("H ") or listed.stdout.count("\n") != 1:
        return False
    return _git(root, "diff", "--quiet", "HEAD", "--", spec).returncode == 0


def _require_checkout(root: Path) -> None:
    top = _optional(root, "rev-parse", "--show-toplevel")
    if top is None:
        raise GitError(f"{root} is not inside a git repository")
    try:
        same = Path(top).resolve() == root.resolve()
    except OSError:
        same = False
    if not same:
        raise Refusal("the workspace is not the root of a git checkout")


def _head_ref(root: Path) -> str | None:
    return _optional(root, "symbolic-ref", "--quiet", "HEAD")


def _branch(root: Path) -> str | None:
    """The local branch HEAD is on; None for a detached HEAD or a HEAD symref that points outside refs/heads/."""
    ref = _head_ref(root)
    if ref is None or not ref.startswith(HEADS) or len(ref) == len(HEADS):
        return None
    return ref[len(HEADS):]


def _is_trunk(name: str) -> bool:
    return name.casefold() in TRUNKS  # a case-insensitive file system maps `Main` onto `main`


def _unsafe_name(name: str) -> bool:
    """A trunk, `HEAD` (any case), or a name starting `heads/` or `refs/`: each can alias another ref once shortened."""
    return _is_trunk(name) or name.casefold() == "head" or name.startswith(("refs/", "heads/"))


def _require_branch(root: Path, action: str) -> str:
    branch = _branch(root)
    if branch is None or _unsafe_name(branch):
        raise Refusal(f"{action} will not run on {branch or 'a detached HEAD'}: {BRANCH_FIRST}.")
    return branch


def path_allowed(path: str) -> bool:
    """True when `path` is a clean repo-relative path inside the commit allowlist and not a never-commit file."""
    if not path or not path.isprintable() or "\\" in path or path.startswith("/"):
        return False
    if any(part in ("", ".", "..") for part in path.split("/")):
        return False
    if path.lower() in (name.lower() for name in NEVER):
        return False
    return any(path.startswith(prefix) if prefix.endswith("/") else path == prefix for prefix in COMMIT_ALLOWED_PREFIXES)


def _state(index: str, worktree: str) -> str:
    pair = index + worktree
    if "?" in pair:
        return "untracked"
    if "R" in pair:
        return "renamed"
    if "D" in pair:
        return "deleted"
    if "A" in pair or "C" in pair:
        return "added"
    return "modified"


def _changed(root: Path) -> list[dict]:
    """Changed paths from `git status --porcelain=v1 -z`. A rename also lists its old name as deleted."""
    raw = _must(root, "git status", "status", "--porcelain=v1", "-z", "--untracked-files=all")
    tokens = raw.split("\0")
    rows: list[dict] = []
    index = 0
    while index < len(tokens):
        entry = tokens[index]
        index += 1
        if len(entry) < 4 or entry[2] != " ":
            continue
        code, path = entry[:2], entry[3:]
        rows.append({"path": path, "state": _state(code[0], code[1]), "allowed": path_allowed(path)})
        if "R" in code or "C" in code:  # the next token is the original path
            old = tokens[index] if index < len(tokens) else ""
            index += 1
            if old and "R" in code:
                rows.append({"path": old, "state": "deleted", "allowed": path_allowed(old)})
    return rows


def _upstream(root: Path) -> str | None:
    return _optional(root, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}")


def _counts(root: Path) -> tuple[int, int]:
    out = _optional(root, "rev-list", "--left-right", "--count", "@{upstream}...HEAD")
    if out is None:
        return 0, 0
    behind, ahead = (int(part) for part in out.split()[:2])
    return ahead, behind


def status(root: Path) -> dict:
    """Branch, upstream, ahead/behind and the changed paths with their state and allowlist flag; never content."""
    _require_checkout(root)
    branch = _branch(root)
    ahead, behind = _counts(root)
    return {"branch": branch, "detached": branch is None, "upstream": _upstream(root),
            "ahead": ahead, "behind": behind, "changed": _changed(root)}


def _check_message(message: str) -> None:
    ok = (isinstance(message, str) and message.isprintable() and message == message.strip()
          and MESSAGE_MIN_CHARS <= len(message) <= MESSAGE_MAX_CHARS)
    if not ok:
        raise Refusal(f"the commit message must be one printable line of {MESSAGE_MIN_CHARS} to {MESSAGE_MAX_CHARS} characters")


def _comp_scanned(path: str) -> bool:
    if path.startswith(COMP_SCAN_PROFILE):
        return True
    parts = path.split("/")
    return parts[0] == "tracker" and (parts[-1] == COMP_SCAN_FIELDS or COMP_SCAN_MESSAGES in parts[:-1] or COMP_SCAN_ANSWERS in parts[:-1]
                                  or COMP_SCAN_FORM_PLANS in parts[:-1] or COMP_SCAN_APPLY_RUNS in parts[:-1])


def _tracked_comp_value(root: Path) -> bool:
    """True when the bank file on disk gives a comp entry a value. A bank that does not parse is not this check's business."""
    from . import bank  # a late import keeps `jf git status` light

    try:
        return any(entry.comp and entry.value is not None for entry in bank.load_bank(root).entries)
    except bank.BankError:
        return False


def _holds_figure(root: Path):
    """A predicate for the comp figure, or None when this machine cannot say what it is: no private answers file, or one
    without a usable value for the comp key (PrivateAnswersMissing in every case; the structural bank check still runs).
    A private answers file or bank that exists but cannot be read refuses the commit: a scan that silently scans nothing
    is not allowed."""
    from . import bank, localdata, private_answers

    try:
        return localdata.comp_literal_matcher(root)
    except private_answers.PrivateAnswersMissing:
        return None
    except bank.BankError:
        raise Refusal(f"the compensation check cannot be read (the answer bank or {private_answers.SYMBOLIC_PATH} is unusable); "
                      "fix it with `jf validate`, then commit again") from None


def _check_comp(root: Path, paths: list[str]) -> None:
    """Refuse a commit that would carry the owner's comp figure; the sentence names file paths only, never the value."""
    from . import comp_scan, private_answers

    if BANK_FILE in paths and _tracked_comp_value(root):
        raise Refusal(f"{BANK_FILE} still holds a value on its comp entry; run `jf bank privatize-comp` "
                      f"(the figure belongs in {private_answers.SYMBOLIC_PATH})")
    targets = [path for path in paths if _comp_scanned(path) and (root / path).is_file()]
    holds_figure = _holds_figure(root) if targets else None
    if holds_figure is None:
        return
    hits = []
    for path in targets:
        text = (root / path).read_bytes().decode("utf-8", errors="replace")
        if any(holds_figure(form) for form in comp_scan.readable_forms(text)):
            hits.append(path)
    if hits:
        raise Refusal(f"the compensation figure is in {', '.join(hits)}; remove it before committing "
                      f"(it belongs in {private_answers.SYMBOLIC_PATH})")


def commit(root: Path, paths: list[str], message: str) -> str:
    """Commit exactly `paths` (each allowed and currently changed). Returns the short sha."""
    _require_checkout(root)
    _require_branch(root, "Commit")
    if not paths:
        raise Refusal("no paths to commit")
    _check_message(message)
    for path in paths:
        if not path_allowed(path):
            raise Refusal(f"{path!r} is outside what Commit may include (tracker/, the answer bank and its rendering, research/learnings.md)")
    changed = {row["path"] for row in _changed(root)}
    for path in paths:
        if path not in changed:
            raise Refusal(f"{path} has no pending change")
    for path in paths:
        if (root / path).is_symlink():
            raise Refusal(f"{path} is a symbolic link; Commit does not include links (jf never makes one in the tracker)")
    unique = list(dict.fromkeys(paths))
    _check_comp(root, unique)
    # --literal-pathspecs: a name is a name, never a glob or a pathspec magic. `commit -- paths` commits only those paths.
    # --cleanup=verbatim: the message was checked to be one printable line; commit.cleanup=strip would drop a line that starts with #.
    _must(root, "git add", "--literal-pathspecs", "add", "--", *unique)
    _must(root, "git commit", "--literal-pathspecs", "commit", "--cleanup=verbatim", "-m", message, "--", *unique,
          timeout=COMMIT_TIMEOUT_SECONDS, fixed=COMMIT_REFUSED_BY_GIT)
    return _must(root, "git rev-parse", "rev-parse", "--short", "HEAD").strip()


def _upstream_target(root: Path, branch: str) -> str | None:
    """The branch name on origin that `branch` tracks, or None when it tracks nothing.

    Read from `branch.<b>.remote` and `branch.<b>.merge`, never from the abbreviated `@{upstream}` name: git resolves a
    short name through DWIM, so `origin/heads/main` can end up naming the remote's main. Only origin and a plain
    `refs/heads/<name>` that is not a trunk are accepted.
    """
    remote = _optional(root, "config", "--get", f"branch.{branch}.remote")
    merge = _optional(root, "config", "--get", f"branch.{branch}.merge")
    if remote is None and merge is None:
        return None
    if remote != PUSH_REMOTE:
        raise Refusal(f"Push goes to {PUSH_REMOTE} only: the upstream of {branch} is on {remote or 'no remote'}.")
    if merge is None or not merge.startswith(HEADS):
        raise Refusal(f"the upstream of {branch} is not a plain branch on {PUSH_REMOTE}")
    target = merge[len(HEADS):]
    if not target or _unsafe_name(target):
        raise Refusal(f"Push will not run: the upstream of {branch} is {PUSH_REMOTE}/{target}: {BRANCH_FIRST}.")
    return target


def push(root: Path) -> str:
    """Push HEAD to its upstream branch on origin as a fully qualified ref, or set the upstream with `-u`. Never forces."""
    _require_checkout(root)
    branch = _require_branch(root, "Push")
    target = _upstream_target(root, branch)
    if PUSH_REMOTE not in _must(root, "git remote", "remote").split():
        raise GitError(f"git push failed: there is no remote named {PUSH_REMOTE}")
    flags = ("-u",) if target is None else ()
    target = target or branch
    result = _git(root, "push", *flags, PUSH_REMOTE, f"HEAD:{HEADS}{target}", timeout=PUSH_TIMEOUT_SECONDS)
    if result.returncode != 0:
        raise GitError(PUSH_REFUSED_BY_GIT)
    return f"pushed {branch} to {PUSH_REMOTE}/{target}"


def _print_status(data: dict) -> None:
    print(f"branch: {data['branch'] or '(detached HEAD)'}")
    print(f"upstream: {data['upstream'] or '(none)'} ahead {data['ahead']} behind {data['behind']}")
    for row in data["changed"]:
        print(f"{row['state']}\t{'allowed' if row['allowed'] else 'not-allowed'}\t{row['path']}")


def _read_text(path: str) -> str:
    text = Path(path).read_bytes().decode("utf-8")  # bytes: text mode would fold CRLF into LF before the check
    if "\r" in text:
        raise Refusal(f"{os.path.basename(path)} has a carriage return: use LF line endings")
    return text


def _read_paths(path: str) -> list[str]:
    return [line for line in _read_text(path).split("\n") if line]


def _read_message(path: str) -> str:
    return _read_text(path).split("\n", 1)[0]


def _guarded(action):
    def run(root: Path, args) -> int:
        try:
            return action(root, args)
        except Refusal as exc:
            print(f"refused: {exc}", file=sys.stderr)
            return EXIT_REFUSED
    return run


def _cmd_status(root: Path, args) -> int:
    data = status(root)
    if args.json:
        print(json.dumps(data, indent=2))
    else:
        _print_status(data)
    return EXIT_OK


def _cmd_commit(root: Path, args) -> int:
    print(commit(root, _read_paths(args.paths_file), _read_message(args.message_file)))
    return EXIT_OK


def _cmd_push(root: Path, args) -> int:
    print(push(root))
    return EXIT_OK


def add_commands(sub) -> None:
    """Register `jf git status|commit|push`."""
    p = sub.add_parser("git", help="status, commit named paths and push the session branch (the local manager's Commit and push)")
    gsub = p.add_subparsers(dest="git_command", required=True)
    s = gsub.add_parser("status", help="branch, upstream, ahead/behind and changed file names (never content)")
    s.add_argument("--json", action="store_true")
    s.set_defaults(func=_guarded(_cmd_status))
    c = gsub.add_parser("commit", help="commit the listed paths only; exit 1 on a refusal, 2 on a git error")
    c.add_argument("--paths-file", required=True, help="one repo-relative path per line")
    c.add_argument("--message-file", required=True, help="the first line is the commit message")
    c.set_defaults(func=_guarded(_cmd_commit))
    gsub.add_parser("push", help="push HEAD to its upstream branch (or set it with -u origin HEAD); never forces").set_defaults(
        func=_guarded(_cmd_push))
