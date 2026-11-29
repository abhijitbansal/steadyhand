"""profile/private-comp.md lives only on the owner's machine: git must never track it again, and .gitignore must keep it out of `git add`.
These tests ask git about the path; nothing here opens the file."""

import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
COMP_FILE = "profile/private-comp.md"


def _git(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True)


def test_the_private_comp_file_is_not_tracked():
    tracked = _git("ls-files", "--", COMP_FILE)
    assert tracked.returncode == 0, tracked.stderr
    assert tracked.stdout.strip() == "", f"{COMP_FILE} is tracked: run git rm --cached -- {COMP_FILE}"


def test_gitignore_keeps_the_private_comp_file_out_of_git_add():
    ignored = _git("check-ignore", "-q", "--no-index", "--", COMP_FILE)
    assert ignored.returncode == 0, f".gitignore no longer ignores {COMP_FILE}"
