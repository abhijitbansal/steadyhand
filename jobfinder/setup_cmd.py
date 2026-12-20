"""`jf setup check|install`: a read-only prerequisite probe and the one-time dependency install.

Agent-facing: no prompts, unknown arguments are rejected by argparse with the accepted ones listed, exit 0 ok, 1 findings
(a required tool or dependency is missing), 2 error. `check` touches nothing and talks only to 127.0.0.1, except that it asks `gh auth status` whether gh is signed in (gh may call GitHub; no repository
or file is sent); `install` prints each
command before it runs it and never runs `npm install` (npm 11.5.1 crashes on a fresh install of these pins, so it is `npm ci`).
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
from collections.abc import Callable
from dataclasses import asdict, dataclass
from pathlib import Path

from . import local, render

EXIT_OK, EXIT_FINDINGS, EXIT_ERROR = 0, 1, 2
PACKAGE_ROOT = local.PACKAGE_ROOT
NODE_MANAGER_MIN = (20, 9, 0)  # Next 16.4.3 declares engines.node >=20.9.0: below it the manager does not build or start
NODE_TEST_RANGES = (((22, 22, 2), (23, 0, 0)), ((24, 15, 0), (25, 0, 0)), ((26, 0, 0), (10**6, 0, 0)))  # jsdom 30 engines: ^22.22.2 || ^24.15.0 || >=26
NODE_MINIMUM = "24.15"  # also the repository's .nvmrc; CI runs Node 24, and 22.22.2 passes the extension tests too
GH_FIX = "install the GitHub CLI (https://cli.github.com), then run: gh auth login"
REQUIRED_TOOLS = (("uv", "install uv: https://docs.astral.sh/uv/"), ("node", f"install Node.js {NODE_MINIMUM} or newer (it includes npm)"),
                  ("npm", f"install Node.js {NODE_MINIMUM} or newer (it includes npm)"), ("git", "install git"), ("gh", GH_FIX))
OPTIONAL_TOOLS = (("python3", "install Python 3 (the headless runs' shell hook starts with a bare python3)"),
                  ("claude", "install Claude Code; without it Generate, Check email, Find jobs and the Doctor's billed check say so and the rest works"))
INSTALL_STEPS = (["uv", "sync"], ["npm", "--prefix", "local", "ci"])
TEST_INSTALL_STEPS = (["npm", "--prefix", "extension", "ci"], ["npm", "--prefix", "site", "ci"])
INSTALL_FIX = "run: uv run jf setup install"  # also the fix for stale modules after a pull


class ChromeNotFound(RuntimeError):
    """Injected stand-in for render.RenderError so tests need no real Chrome."""


@dataclass(frozen=True)
class Check:
    name: str
    status: str  # ok | warn | fail
    detail: str
    fix: str = ""


def _parse_node(version: str) -> tuple[int, int, int] | None:
    match = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)", version.strip())
    return tuple(int(part) for part in match.groups()) if match else None


def _node_check(version: str) -> Check:
    parsed = _parse_node(version)
    if parsed is None:
        return Check("node", "warn", f"could not read the version from {version!r}", "run: node --version")
    text = "v" + ".".join(map(str, parsed))
    if parsed < NODE_MANAGER_MIN:
        return Check("node", "fail", f"{text}: the local manager needs Node 20.9 or newer", f"install Node.js {NODE_MINIMUM} or newer")
    if any(low <= parsed < high for low, high in NODE_TEST_RANGES):
        return Check("node", "ok", f"{text} (the tested minimum is {NODE_MINIMUM}, as .nvmrc says)")
    return Check("node", "warn", f"{text}: the manager runs, but the extension tests need 22.22.2+, 24.15+ or 26+", f"install Node.js {NODE_MINIMUM} or newer")


def _tool_checks(which: Callable[[str], str | None]) -> list[Check]:
    checks = []
    for tools, missing_status in ((REQUIRED_TOOLS, "fail"), (OPTIONAL_TOOLS, "warn")):
        for name, fix in tools:
            path = which(name)
            checks.append(Check(name, "ok", path) if path else Check(name, missing_status, f"{name} not found on PATH", fix))
    return checks


def _dependency_check(label: str, folder: Path, missing_status: str, fix: str) -> Check:
    modules = folder / "node_modules"
    if not modules.is_dir():
        return Check(label, missing_status, f"{folder.name}/node_modules is missing", fix)
    lock, installed = folder / "package-lock.json", modules / ".package-lock.json"  # npm writes the second one on every install
    if lock.is_file() and installed.is_file() and lock.stat().st_mtime > installed.stat().st_mtime:
        return Check(label, "warn", f"{folder.name}/package-lock.json is newer than the install: the modules are stale", fix)
    return Check(label, "ok", f"{folder.name}/node_modules present")


def _port_check(state: str, port: int) -> Check:
    name = f"port {port}"
    if state == "free":
        return Check(name, "ok", "free")
    if state == "manager":
        return Check(name, "ok", "a local manager is already running on this port (it may belong to another checkout): do not start a second one")
    return Check(name, "warn", f"another process holds 127.0.0.1:{port}", f"start with a different port: uv run jf local --port <n>")


def run_checks(*, which: Callable[[str], str | None], node_version: Callable[[], str], find_chrome: Callable[[], str],
               port_state: Callable[[int], str], repo: Path, port: int,
               gh_signed_in: Callable[[], bool] = lambda: True) -> list[Check]:
    checks = _tool_checks(which)
    if which("node"):
        checks = [_node_check(node_version()) if c.name == "node" else c for c in checks]
    if which("gh"):  # a signed-out gh makes `jf repo visibility` answer unknown and every PR step fail
        checks.append(Check("gh sign-in", "ok", "gh is signed in") if gh_signed_in()
                      else Check("gh sign-in", "warn", "gh is not signed in to GitHub", "run: gh auth login"))
    try:
        checks.append(Check("chrome", "ok", find_chrome()))
    except (render.RenderError, ChromeNotFound):
        checks.append(Check("chrome", "warn", "Google Chrome not found: PDF rendering and the extension need it",
                            "install Chrome, or set JF_CHROME to the binary path"))
    checks.append(_dependency_check("local dependencies", repo / "local", "fail", INSTALL_FIX))
    checks.append(_dependency_check("extension dependencies", repo / "extension", "warn", "run: uv run jf setup install --with-tests (only the extension tests need them)"))
    checks.append(_port_check(port_state(port), port))
    return checks


def _node_version() -> str:
    try:
        return subprocess.run(["node", "--version"], capture_output=True, text=True, timeout=10, check=False).stdout
    except (OSError, subprocess.SubprocessError):
        return ""


def _gh_signed_in() -> bool:
    try:
        return subprocess.run(["gh", "auth", "status"], capture_output=True, text=True, timeout=15, check=False).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def _port_state(port: int) -> str:
    if local.port_is_free(port):
        return "free"
    return "manager" if local.answers_as_manager(port) else "busy"


def _render(checks: list[Check]) -> str:
    lines = []
    for c in checks:
        lines.append(f"{c.status:<4}  {c.name}: {c.detail}")
        if c.fix and c.status != "ok":
            lines.append(f"      fix: {c.fix}")
    return "\n".join(lines)


def cmd_check(root, args) -> int:
    local._check_port(args.port)  # a ValueError exits 2 with a plain message
    checks = run_checks(which=shutil.which, node_version=_node_version, find_chrome=render.find_chrome,
                        port_state=_port_state, repo=PACKAGE_ROOT, port=args.port, gh_signed_in=_gh_signed_in)
    ok = all(c.status != "fail" for c in checks)
    if args.json:
        print(json.dumps({"ok": ok, "checks": [asdict(c) for c in checks]}))
    else:
        print(_render(checks))
    return EXIT_OK if ok else EXIT_FINDINGS


def _run_in_repo(argv: list[str], cwd: Path) -> int:
    return subprocess.run(argv, cwd=cwd, check=False).returncode


def install(run: Callable[[list[str], Path], int], with_tests: bool, port_state: Callable[[int], str] = lambda port: "free") -> int:
    if port_state(local.DEFAULT_PORT) == "manager":
        print("error: the local manager is running; stop it first (npm ci replaces local/node_modules under it)", file=sys.stderr)
        return EXIT_ERROR
    steps = INSTALL_STEPS + (TEST_INSTALL_STEPS if with_tests else ())
    for argv in steps:
        print("+ " + " ".join(argv), flush=True)
        if run(argv, PACKAGE_ROOT) != 0:
            print(f"error: `{' '.join(argv)}` failed; fix the output above, then run uv run jf setup install again", file=sys.stderr)
            return EXIT_ERROR
    return EXIT_OK


def cmd_install(root, args) -> int:
    return install(_run_in_repo, args.with_tests, _port_state)


def add_commands(sub) -> None:
    parser = sub.add_parser("setup", help="check the prerequisites of the local manager and install its dependencies")
    actions = parser.add_subparsers(dest="setup_command", required=True)
    check = actions.add_parser("check", help="read-only probe of uv, node, npm, git, gh, Chrome, claude, dependencies and the port")
    check.add_argument("--json", action="store_true", help="one JSON object instead of text")
    check.add_argument("--port", type=int, default=local.DEFAULT_PORT, help=f"port to probe (default {local.DEFAULT_PORT})")
    check.set_defaults(func=cmd_check)
    install_parser = actions.add_parser("install", help="uv sync and npm --prefix local ci (never npm install)")
    install_parser.add_argument("--with-tests", action="store_true", help="also npm ci the extension and the site (their tests)")
    install_parser.set_defaults(func=cmd_install)
