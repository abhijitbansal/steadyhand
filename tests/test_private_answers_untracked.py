"""The private answers file (the bank's comp figure) lives outside the repo: git must never track a file of that name at any depth,
and .gitignore must keep it out of `git add`. The fictional `private-answers.example.yaml` is a different name and may be tracked.
These tests ask git about paths; nothing here opens a private file."""

import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
NAME = "private-answers.yaml"


def _git(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True)


def test_no_file_named_private_answers_yaml_is_tracked_at_any_depth():
    tracked = _git("ls-files", "--", NAME, f"*/{NAME}")
    assert tracked.returncode == 0, tracked.stderr
    assert tracked.stdout.strip() == "", f"a {NAME} is tracked: run git rm --cached on it"


@pytest.mark.parametrize("path", [NAME, f"profile/{NAME}", f"jf-local/{NAME}", f"a/b/c/{NAME}"])
def test_gitignore_keeps_the_private_answers_file_out_of_git_add(path):
    ignored = _git("check-ignore", "-q", "--no-index", "--", path)
    assert ignored.returncode == 0, f".gitignore does not ignore {path}"


def test_gitignore_does_not_hide_the_fictional_example_file():
    ignored = _git("check-ignore", "-q", "--no-index", "--", "examples/workspace/private-answers.example.yaml")
    assert ignored.returncode == 1
