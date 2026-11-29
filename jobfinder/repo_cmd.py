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
PRIVATE_REPO_STEPS = "gh repo create <name> --private --source . --push"
FROM_TEMPLATE_STEPS = f"git remote rename origin upstream, then {PRIVATE_REPO_STEPS}"
_WORDS = {"PRIVATE": "private", "INTERNAL": "private", "PUBLIC": "public"}


_GITHUB_SLUG = re.compile(r"github\.com[:/]([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+?)(?:\.git)?/?$")


def origin_slug(url: str) -> str | None:
    """`owner/name` of a GitHub remote URL (https, ssh or scp-style), or None for any other host."""
    match = _GITHUB_SLUG.search(url.strip())
    return f"{match.group(1)}/{match.group(2)}" if match else None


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
