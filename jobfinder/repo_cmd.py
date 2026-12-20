"""`jf repo visibility [--json]`: whether this copy's GitHub repository is private (spec 6.3).

`private` (gh says PRIVATE or INTERNAL), `public`, `no-remote` (no `origin`), or `unknown` (gh missing, not signed in, offline or an
answer it does not recognise). Read-only. Exit 0 only for `private`, so a script can branch on it; `/jf-start` refuses to write
profile data into a public repository.
"""
from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

EXIT_PRIVATE, EXIT_NOT_PRIVATE = 0, 1
GH_TIMEOUT_SECONDS = 15
# set-default makes a bare `gh pr create` ask your repository, not the template kept as `upstream`
PRIVATE_REPO_STEPS = "gh repo create <name> --private --source . --push, then gh repo set-default <you>/<name>"
FROM_TEMPLATE_STEPS = f"git remote rename origin upstream, then {PRIVATE_REPO_STEPS}"
_WORDS = {"PRIVATE": "private", "INTERNAL": "private", "PUBLIC": "public"}


NAME_YOUR_REPOSITORY = (
    "jf could not tell which GitHub repository is yours (the origin remote is missing or is not a github.com address), so it did not ask gh: "
    "check `git remote get-url origin`, or run the gh command yourself with `--repo <owner>/<repo>`; `gh repo set-default <owner>/<repo>` "
    "makes a bare gh ask your repository and not the template"
)

# scheme URLs (https://, ssh://, git://) and scp-style `user@host:owner/name`; the host is checked by _is_github_host
_REMOTE = re.compile(
    r"^(?:(?P<scheme>https?|ssh|git)://(?:[^@/\s]+@)?(?P<url_host>[^/:@\s]+)(?::\d+)?/|(?:[^@/\s:]+@)?(?P<scp_host>[^/:@\s]+):)"
    r"(?P<owner>[A-Za-z0-9_.-]+)/(?P<name>[A-Za-z0-9_.-]+?)(?:\.git)?/?$"
)


def _is_github_host(host: str, scheme: str | None) -> bool:
    """github.com itself, a subdomain of it (ssh.github.com), or over ssh a `~/.ssh/config` alias of it: `github.com-work`, or a bare
    alias such as `gh-work` (a host with no dot cannot be another site). Never `notgithub.com`, `gitlab.com` or `ghe.corp.example`."""
    host = host.lower()
    if host in {"github.com", "www.github.com"} or host.endswith(".github.com"):
        return True
    if scheme in {"http", "https"}:
        return False
    return host.startswith("github.com-") or "." not in host


def origin_slug(url: str) -> str | None:
    """`owner/name` of a GitHub remote URL (https, ssh, scp-style or an ssh host alias), or None for any other host."""
    match = _REMOTE.match(url.strip())
    if not match:
        return None
    host = match.group("url_host") or match.group("scp_host")
    if not _is_github_host(host, match.group("scheme")):
        return None
    return f"{match.group('owner')}/{match.group('name')}"


def origin_repo_args(repo: Path | None, run=subprocess.run) -> list[str] | None:
    """`["--repo", "github.com/owner/name"]` for this copy's `origin`, or None when that repository cannot be named.

    A copy keeps the public template as `upstream` and its own private repository as `origin`; a `gh` call without `--repo` then
    resolves to `upstream` (or refuses with "multiple remotes"). Every `gh` call about "this repo" appends these arguments, and when
    this returns None the caller does not run `gh` at all: it reports "unknown" with NAME_YOUR_REPOSITORY. The host is part of the
    value so a `GH_HOST` pointing elsewhere cannot redirect the call."""
    try:
        done = run(["git", "remote", "get-url", "origin"], cwd=repo, capture_output=True, text=True, check=False)
    except (OSError, subprocess.SubprocessError):
        return None
    slug = origin_slug(done.stdout) if done.returncode == 0 else None
    return ["--repo", f"github.com/{slug}"] if slug else None


def visibility(repo: Path, run=subprocess.run) -> str:
    """Asks about origin by name: without a repository argument gh prefers an `upstream` remote, which in a template copy is
    the public template."""
    origin = run(["git", "remote", "get-url", "origin"], cwd=repo, capture_output=True, text=True, check=False)
    if origin.returncode != 0:
        return "no-remote"
    slug = origin_slug(origin.stdout)
    if slug is None:
        return "unknown"
    try:
        done = run(["gh", "repo", "view", slug, "--json", "visibility"], cwd=repo, capture_output=True, text=True,
                   timeout=GH_TIMEOUT_SECONDS, check=False)
    except (OSError, subprocess.SubprocessError):
        return "unknown"
    if done.returncode != 0:
        return "unknown"
    try:
        answer = json.loads(done.stdout).get("visibility")
    except (ValueError, AttributeError):
        return "unknown"
    return _WORDS.get(answer, "unknown")


def cmd_visibility(root, args) -> int:
    word = visibility(Path(root))
    print(json.dumps({"visibility": word}) if args.json else word)
    return EXIT_PRIVATE if word == "private" else EXIT_NOT_PRIVATE


def add_commands(sub) -> None:
    parser = sub.add_parser("repo", help="facts about this copy's GitHub repository")
    actions = parser.add_subparsers(dest="repo_command", required=True)
    vis = actions.add_parser("visibility", help="private, public, no-remote or unknown (exit 0 only when private)")
    vis.add_argument("--json", action="store_true")
    vis.set_defaults(func=cmd_visibility)
