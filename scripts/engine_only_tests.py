"""Run the Python tests in a copy of the repository without the owner's data (profile/, tracker/, research/): what a fresh
Steadyhand copy has. Prints the copy's path (left in place; it is under .scratch/, which git ignores) and exits with pytest's code.

    uv run python scripts/engine_only_tests.py [pytest args...]

No file is deleted: the copy is built from `git ls-files` minus the data folders, so nothing is ever removed here.
"""
from __future__ import annotations

import shutil
import subprocess
import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
OWNER_DATA = ("profile/", "tracker/", "research/")


def build_copy() -> Path:
    dest = REPO / ".scratch" / f"engine-only-{time.strftime('%Y%m%d-%H%M%S')}"
    dest.mkdir(parents=True)
    # Tracked files plus new ones not yet committed (never ignored ones), so a working tree under change is tested as it stands.
    listed = subprocess.run(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], cwd=REPO, capture_output=True,
                            check=True).stdout.decode()
    for rel in (p for p in listed.split("\0") if p and not p.startswith(OWNER_DATA)):
        source = REPO / rel
        if source.is_symlink():
            (dest / rel).parent.mkdir(parents=True, exist_ok=True)
            (dest / rel).symlink_to(source.readlink())
        elif source.is_file():
            (dest / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, dest / rel)
    git = ["git", "-c", "user.name=engine-only", "-c", "user.email=engine-only@example.invalid", "-c", "commit.gpgsign=false"]
    subprocess.run([*git, "init", "-q"], cwd=dest, check=True)
    subprocess.run([*git, "add", "-A"], cwd=dest, check=True)
    subprocess.run([*git, "commit", "-q", "-m", "engine-only copy"], cwd=dest, check=True)
    return dest


def main(argv: list[str]) -> int:
    dest = build_copy()
    print(f"engine-only copy: {dest}", flush=True)
    return subprocess.run(["uv", "run", "--project", str(dest), "pytest", "-q", *argv], cwd=dest).returncode


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
