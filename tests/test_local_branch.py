"""`jf local` auto-branch: real temporary git repos (and a bare remote), no network."""
import subprocess
from datetime import date
from pathlib import Path
from types import SimpleNamespace

import pytest

from jobfinder import local, localbranch

TODAY = date(2026, 10, 25)
NAME = "jobs/2026-10-25-local"


def git(cwd: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", *args],
        cwd=cwd, capture_output=True, text=True, check=True,
    )
    return result.stdout.strip()


def head(cwd: Path) -> str:
    return git(cwd, "rev-parse", "--abbrev-ref", "HEAD")


def sha(cwd: Path, ref: str = "HEAD") -> str:
    return git(cwd, "rev-parse", ref)


@pytest.fixture
def remote(tmp_path):
    path = tmp_path / "origin.git"
    subprocess.run(["git", "init", "--bare", "-b", "main", str(path)], check=True, capture_output=True)
    return path


@pytest.fixture
def repo(tmp_path, remote):
    """A clone on main with one pushed commit; origin/main is that commit."""
    path = tmp_path / "ws"
    subprocess.run(["git", "init", "-b", "main", str(path)], check=True, capture_output=True)
    (path / "a.txt").write_text("one\n")
    git(path, "add", "a.txt")
    git(path, "commit", "-m", "one")
    git(path, "remote", "add", "origin", str(remote))
    git(path, "push", "-u", "origin", "main")
    return path


def run(root: Path, **kwargs):
    return localbranch.ensure_session_branch(root, TODAY, **kwargs)


def test_clean_main_branches_from_origin_main_after_a_read_only_fetch(repo, tmp_path, remote):
    other = tmp_path / "other"  # someone else advances origin/main; the local checkout has not fetched yet
    subprocess.run(["git", "clone", str(remote), str(other)], check=True, capture_output=True)
    (other / "b.txt").write_text("two\n")
    git(other, "add", "b.txt")
    git(other, "commit", "-m", "two")
    git(other, "push", "origin", "main")
    newest = sha(other)
    assert sha(repo) != newest
    result = run(repo)
    assert result.branch == NAME and result.created is True
    assert head(repo) == NAME
    assert sha(repo) == newest  # started from the fetched origin/main, not the stale local main
    assert subprocess.run(["git", "config", "--get", f"branch.{NAME}.remote"], cwd=repo, capture_output=True).returncode != 0
    assert any("origin/main" in line for line in result.notes)
    assert git(repo, "log", "--oneline", "-1").endswith("two")  # nothing was committed by the launcher


def test_dirty_tree_branches_from_local_head_and_carries_the_change(repo):
    (repo / "a.txt").write_text("edited\n")
    before = sha(repo)
    result = run(repo)
    assert result.branch == NAME
    assert sha(repo) == before
    assert (repo / "a.txt").read_text() == "edited\n"
    assert git(repo, "status", "--porcelain") == "M a.txt"


def test_untracked_file_counts_as_dirty(repo):
    (repo / "new.txt").write_text("x\n")
    result = run(repo)
    assert result.branch == NAME
    assert any("local HEAD" in line for line in result.notes)
    assert (repo / "new.txt").exists()


def test_fetch_failure_is_a_warning_and_branches_from_local_head(repo, remote, tmp_path):
    git(repo, "remote", "set-url", "origin", str(tmp_path / "gone.git"))
    result = run(repo)
    assert result.branch == NAME and result.created is True
    assert any(line.startswith("warning:") and "fetch" in line for line in result.notes)
    assert head(repo) == NAME


def test_feature_branch_is_left_alone(repo):
    git(repo, "switch", "-c", "feat/x")
    before = sha(repo)
    result = run(repo)
    assert result.branch == "feat/x" and result.created is False
    assert head(repo) == "feat/x" and sha(repo) == before
    assert any("feat/x" in line for line in result.notes)


def test_detached_head_gets_a_branch(repo):
    git(repo, "checkout", "--detach")
    result = run(repo)
    assert result.branch == NAME and result.created is True
    assert head(repo) == NAME


@pytest.mark.parametrize("marker", ["rebase-merge", "rebase-apply"])
def test_in_progress_directory_markers_skip(repo, marker):
    (repo / ".git" / marker).mkdir()
    result = run(repo)
    assert result.branch is None and result.created is False
    assert head(repo) == "main"
    assert any(line.startswith("warning:") and marker in line for line in result.notes)


@pytest.mark.parametrize("marker", ["MERGE_HEAD", "BISECT_LOG", "CHERRY_PICK_HEAD"])
def test_in_progress_file_markers_skip(repo, marker):
    (repo / ".git" / marker).write_text(sha(repo) + "\n")
    result = run(repo)
    assert result.branch is None
    assert head(repo) == "main"
    assert any(marker in line for line in result.notes)


def test_enclosing_repo_is_never_branched(repo):
    workspace = repo / "workspace"
    workspace.mkdir()
    result = run(workspace)
    assert result.branch is None and result.created is False
    assert head(repo) == "main"
    assert any("not the workspace root" in line for line in result.notes)


def test_symlinked_root_still_matches_its_checkout(repo, tmp_path):
    link = tmp_path / "link"
    link.symlink_to(repo)
    result = run(link)
    assert result.branch == NAME


@pytest.mark.parametrize("taken", ["local", "remote"])
def test_taken_name_gets_a_numeric_suffix(repo, taken):
    if taken == "local":
        git(repo, "branch", NAME)
    else:
        git(repo, "push", "origin", f"main:refs/heads/{NAME}")
        git(repo, "fetch", "origin")
    result = run(repo)
    assert result.branch == NAME + "-2"
    assert head(repo) == NAME + "-2"


def test_several_taken_names_skip_ahead(repo):
    git(repo, "branch", NAME)
    git(repo, "branch", NAME + "-2")
    assert run(repo).branch == NAME + "-3"


def test_not_a_git_repo_is_quiet(tmp_path):
    plain = tmp_path / "plain"
    plain.mkdir()
    result = run(plain)
    assert result.branch is None and result.created is False
    assert not any(line.startswith("warning:") for line in result.notes)


def test_missing_root_does_not_raise(tmp_path):
    assert run(tmp_path / "nope").branch is None


def test_git_missing_is_a_note_not_an_error(repo, monkeypatch):
    monkeypatch.setattr(localbranch.shutil, "which", lambda name: None)
    result = run(repo)
    assert result.branch is None
    assert head(repo) == "main"


def test_repo_without_commits_is_skipped(tmp_path):
    empty = tmp_path / "empty"
    subprocess.run(["git", "init", "-b", "main", str(empty)], check=True, capture_output=True)
    result = run(empty)
    assert result.branch is None


def test_no_remote_branches_from_local_head(tmp_path):
    solo = tmp_path / "solo"
    subprocess.run(["git", "init", "-b", "main", str(solo)], check=True, capture_output=True)
    (solo / "a.txt").write_text("x\n")
    git(solo, "add", "a.txt")
    git(solo, "commit", "-m", "one")
    result = run(solo)
    assert result.branch == NAME


def test_master_is_treated_like_main(tmp_path):
    old = tmp_path / "old"
    subprocess.run(["git", "init", "-b", "master", str(old)], check=True, capture_output=True)
    (old / "a.txt").write_text("x\n")
    git(old, "add", "a.txt")
    git(old, "commit", "-m", "one")
    assert run(old).branch == NAME


def test_falls_back_to_checkout_b_when_switch_is_unavailable(repo, monkeypatch):
    real = localbranch._git

    def no_switch(root, *args, **kwargs):
        if args and args[0] == "switch":
            return subprocess.CompletedProcess(["git", *args], 1, "", "git: 'switch' is not a git command. See 'git --help'.")
        return real(root, *args, **kwargs)

    monkeypatch.setattr(localbranch, "_git", no_switch)
    result = run(repo)
    assert result.branch == NAME and head(repo) == NAME


def test_a_failing_switch_is_a_warning_and_keeps_the_branch(repo, monkeypatch):
    real = localbranch._git

    def broken(root, *args, **kwargs):
        if args and args[0] == "switch":
            return subprocess.CompletedProcess(["git", *args], 1, "", "fatal: something else")
        return real(root, *args, **kwargs)

    monkeypatch.setattr(localbranch, "_git", broken)
    result = run(repo)
    assert result.branch == "main" and result.created is False
    assert any(line.startswith("warning:") for line in result.notes)
    assert head(repo) == "main"


def test_never_commits_or_pushes(repo, remote):
    remote_before = git(remote, "rev-parse", "main")
    log_before = git(repo, "rev-list", "--count", "--all")
    run(repo)
    assert git(remote, "rev-parse", "main") == remote_before
    assert git(remote, "for-each-ref", "--format=%(refname)", "refs/heads") == "refs/heads/main"
    assert git(repo, "rev-list", "--count", "--all") == log_before


# --- wiring into the launcher ------------------------------------------------------------------

class Args(SimpleNamespace):
    pass


def test_build_env_carries_the_branch_only_when_there_is_one(tmp_path):
    token_file = tmp_path / "pair-token"
    assert "JF_LOCAL_BRANCH" not in local.build_env(tmp_path, 4827, "u" * 24, token_file)
    env = local.build_env(tmp_path, 4827, "u" * 24, token_file, branch=NAME)
    assert env["JF_LOCAL_BRANCH"] == NAME


def test_add_commands_registers_no_branch_flag():
    from jobfinder import cli

    args = cli.build_parser().parse_args(["local", "--no-branch"])
    assert args.no_branch is True
    assert cli.build_parser().parse_args(["local"]).no_branch is False


def test_a_failing_status_is_not_a_clean_tree_and_branches_from_local_head(repo, monkeypatch):
    real = localbranch._git
    local_commit = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()

    def no_status(root, *args, **kwargs):
        if args and args[0] == "status":
            return subprocess.CompletedProcess(["git", *args], 127, "", "TimeoutExpired")
        return real(root, *args, **kwargs)

    monkeypatch.setattr(localbranch, "_git", no_status)
    result = run(repo)
    assert result.branch == NAME and result.created
    assert any("local HEAD" in line for line in result.notes)
    tip = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    assert tip == local_commit
