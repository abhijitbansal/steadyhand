"""The template clean room (spec 6.5): export Steadyhand into a new folder, then prove it works on its own.

    uv run python scripts/template_clean_room.py --out .scratch/clean-room-<stamp> [--with-node]

Steps, each printed with ok or FAIL; the first failure stops the run (exit 1): git init and commit with a throwaway identity,
uv sync, pytest, every `uv run jf guard` line of the copy's own .github/workflows/ci.yml, with --with-node the local manager,
extension and site suites, then the starter files for a fictional persona (jf init --here --starter), pytest again (a copy's CI
runs it once profile/ exists), jf onboard status (it must point at a setup step) and jf validate. Everything CI runs on a copy
with no profile/ comes before the starter.
Nothing is deleted: the folder stays under .scratch/ for inspection. Exit 2 when the export itself refuses or finds an owner term.
"""
from __future__ import annotations

import argparse
import json
import os
import shlex
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

import yaml

REPO = Path(__file__).resolve().parents[1]
GIT = ["git", "-c", "user.name=clean-room", "-c", "user.email=clean-room@example.invalid", "-c", "commit.gpgsign=false"]
SETUP_STEPS = {"machine", "repo-private", "session-branch", "starter", "owner"}


@dataclass(frozen=True)
class Result:
    name: str
    ok: bool
    detail: str = ""


def _run(argv: list[str], cwd: Path) -> subprocess.CompletedProcess:
    env = {k: v for k, v in os.environ.items() if k != "VIRTUAL_ENV"}  # the copy uses its own .venv, not this repository's
    return subprocess.run(argv, cwd=cwd, capture_output=True, text=True, check=False, env=env)


def _onboard_ok(done: subprocess.CompletedProcess) -> bool:
    try:
        return done.returncode == 0 and json.loads(done.stdout).get("next") in SETUP_STEPS
    except ValueError:
        return False


def ci_guard_commands(tree: Path) -> list[list[str]] | None:
    """Every `uv run jf guard` run line of the copy's CI workflow, as CI runs it (from the copy's root); None when it has none."""
    path = tree / ".github" / "workflows" / "ci.yml"
    if not path.is_file():
        return None
    workflow = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    lines = [step["run"] for job in (workflow.get("jobs") or {}).values() for step in job.get("steps") or []
             if isinstance(step.get("run"), str) and step["run"].startswith("uv run jf guard")]
    return [shlex.split(line) for line in lines] or None


def run_steps(tree: Path, run=_run, with_node: bool = False) -> list[Result]:
    steps: list[tuple[str, list[list[str]] | None, object]] = [
        ("git init", [[*GIT, "init", "-q"], [*GIT, "add", "-A"], [*GIT, "commit", "-q", "-m", "clean room"]], None),
        ("uv sync", [["uv", "sync"]], None),
        ("pytest", [["uv", "run", "pytest", "-q"]], None),
        ("ci guard", ci_guard_commands(tree), None),
    ]
    if with_node:
        steps += [("local tests", [["npm", "--prefix", "local", "ci"], ["npm", "--prefix", "local", "test"]], None),
                  ("extension tests", [["npm", "--prefix", "extension", "ci"], ["npm", "--prefix", "extension", "test"]], None),
                  # As the template's CI site job: the build data comes from the fixture tracker (site/data is never committed).
                  ("site tests", [["uv", "run", "jf", "--root", "tests/fixtures/site_tracker", "export", "--out", "site/data"],
                                  ["npm", "--prefix", "site", "ci"], ["npm", "--prefix", "site", "run", "typecheck"],
                                  ["npm", "--prefix", "site", "test"]], None)]
    steps += [
        ("starter", [["uv", "run", "jf", "init", "--here", "--starter"]], None),
        # A newcomer's CI runs the suite on a copy that has profile/ (the starter's, then their own): tests of the owner's own
        # data must stay off there. The first pytest cannot see that, because it runs before the starter files exist.
        ("pytest after starter", [["uv", "run", "pytest", "-q"]], None),
        ("onboard status", [["uv", "run", "jf", "onboard", "status", "--json"]], _onboard_ok),
        ("validate", [["uv", "run", "jf", "validate"]], None),
    ]
    results = []
    for name, commands, check in steps:
        if commands is None:  # a check that cannot run must not pass
            results.append(Result(name, False, "no `uv run jf guard` line in .github/workflows/ci.yml"))
            break
        ok, detail = True, ""
        for argv in commands:
            done = run(argv, tree)
            ok = check(done) if check else done.returncode == 0
            if not ok:
                detail = (done.stdout.strip() or done.stderr.strip()).splitlines()[-1:] or [f"exit {done.returncode}"]
                detail = detail[0]
                break
        results.append(Result(name, ok, detail))
        if not ok:
            break
    return results


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", required=True)
    parser.add_argument("--with-node", action="store_true")
    args = parser.parse_args(argv)
    sys.path.insert(0, str(REPO))
    from jobfinder import template_export

    out = Path(args.out).resolve()
    try:
        exported = template_export.export(REPO, out)
    except ValueError as exc:
        print(f"export refused: {exc}")
        return 2
    if exported.findings:
        print("\n".join(exported.findings) + "\nexport found owner terms; nothing written")
        return 2
    print(f"exported {exported.files} files to {out}")
    results = run_steps(out, with_node=args.with_node)
    for result in results:
        print(f"{'ok  ' if result.ok else 'FAIL'} {result.name}" + (f": {result.detail}" if result.detail else ""))
    return 0 if results and all(r.ok for r in results) and len(results) >= 8 else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
