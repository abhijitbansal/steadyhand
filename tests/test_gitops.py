"""`jf git`: real temporary git repos with a bare remote; nothing here touches a real repository."""
import json
import os
import re
import subprocess
from pathlib import Path

import pytest

from jobfinder import cli, gitops

OWNER_ENV = {
    "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.com",
    "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.com",
}
BRANCH_FIRST = r"branch first: restart `jf local` without --no-branch"


def git(cwd: Path, *args: str) -> str:
    result = subprocess.run(["git", "-c", "commit.gpgsign=false", *args], cwd=cwd, capture_output=True, text=True,
                            check=True, env={**os.environ, **OWNER_ENV})
    return result.stdout.strip()


def write(root: Path, rel: str, text: str = "x\n") -> None:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


@pytest.fixture(autouse=True)
def git_identity(monkeypatch, tmp_path):
    for key, value in OWNER_ENV.items():
        monkeypatch.setenv(key, value)
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", os.devnull)
    monkeypatch.setenv("GIT_CONFIG_SYSTEM", os.devnull)
    # gitops scrubs the GIT_CONFIG_* variables, so keep the owner's real ~/.gitconfig out of the calls it makes.
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "home" / ".config"))


@pytest.fixture
def remote(tmp_path):
    path = tmp_path / "origin.git"
    subprocess.run(["git", "init", "--bare", "-b", "main", str(path)], check=True, capture_output=True)
    return path


@pytest.fixture
def repo(tmp_path, remote):
    """A workspace on branch jobs/x tracking origin/jobs/x, one pushed commit, origin/main exists too."""
    path = tmp_path / "ws"
    subprocess.run(["git", "init", "-b", "main", str(path)], check=True, capture_output=True)
    write(path, "tracker/jobs/a/job.md", "one\n")
    write(path, "research/learnings.md", "one\n")
    write(path, "site/app/x.ts", "one\n")
    git(path, "add", "-A")
    git(path, "commit", "-m", "one")
    git(path, "remote", "add", "origin", str(remote))
    git(path, "push", "-u", "origin", "main")
    git(path, "switch", "-c", "jobs/x")
    git(path, "push", "-u", "origin", "jobs/x")
    return path


def paths(result: dict) -> dict[str, dict]:
    return {row["path"]: row for row in result["changed"]}


def test_status_reports_branch_counts_and_allowed_flags(repo):
    write(repo, "tracker/jobs/a/job.md", "edited\n")
    write(repo, "tracker/jobs/b/job.md")
    write(repo, "site/app/x.ts", "edited\n")
    write(repo, "profile/private-comp.md")
    (repo / "research/learnings.md").unlink()
    write(repo, "local-note.txt")
    git(repo, "commit", "--allow-empty", "-m", "ahead")
    result = gitops.status(repo)
    assert result["branch"] == "jobs/x" and result["detached"] is False
    assert result["upstream"] == "origin/jobs/x"
    assert (result["ahead"], result["behind"]) == (1, 0)
    rows = paths(result)
    assert rows["tracker/jobs/a/job.md"] == {"path": "tracker/jobs/a/job.md", "state": "modified", "allowed": True}
    assert rows["tracker/jobs/b/job.md"]["state"] == "untracked" and rows["tracker/jobs/b/job.md"]["allowed"] is True
    assert rows["research/learnings.md"]["state"] == "deleted"
    assert rows["site/app/x.ts"]["allowed"] is False
    assert rows["profile/private-comp.md"]["allowed"] is False
    assert rows["local-note.txt"]["allowed"] is False
    assert all(set(row) == {"path", "state", "allowed"} for row in rows.values())  # names only, never content


def test_status_reports_added_renamed_and_behind(repo, tmp_path, remote):
    write(repo, "tracker/jobs/new.md")
    git(repo, "add", "tracker/jobs/new.md")
    git(repo, "mv", "tracker/jobs/a/job.md", "tracker/jobs/a/moved.md")
    other = tmp_path / "other"
    subprocess.run(["git", "clone", "-b", "jobs/x", str(remote), str(other)], check=True, capture_output=True)
    git(other, "commit", "--allow-empty", "-m", "elsewhere")
    git(other, "push", "origin", "jobs/x")
    git(repo, "fetch", "origin")
    result = gitops.status(repo)
    rows = paths(result)
    assert rows["tracker/jobs/new.md"]["state"] == "added"
    assert rows["tracker/jobs/a/moved.md"]["state"] == "renamed"
    assert rows["tracker/jobs/a/job.md"]["state"] == "deleted"  # the old name of a rename is committable too
    assert (result["ahead"], result["behind"]) == (0, 1)


def test_status_without_upstream_or_detached(repo):
    git(repo, "switch", "-c", "jobs/fresh")
    result = gitops.status(repo)
    assert result["upstream"] is None and (result["ahead"], result["behind"]) == (0, 0)
    git(repo, "checkout", "--detach")
    result = gitops.status(repo)
    assert result["branch"] is None and result["detached"] is True


def test_commit_refuses_on_main_and_detached(repo):
    write(repo, "tracker/jobs/a/job.md", "edited\n")
    git(repo, "switch", "main")
    before = git(repo, "rev-parse", "HEAD")
    with pytest.raises(gitops.Refusal, match=BRANCH_FIRST):
        gitops.commit(repo, ["tracker/jobs/a/job.md"], "update the tracker")
    git(repo, "checkout", "--detach")
    with pytest.raises(gitops.Refusal, match="detached HEAD"):
        gitops.commit(repo, ["tracker/jobs/a/job.md"], "update the tracker")
    assert git(repo, "rev-parse", "HEAD") == before
    assert git(repo, "status", "--porcelain") == "M tracker/jobs/a/job.md"


@pytest.mark.parametrize("bad", [
    "site/app/x.ts", "profile/private-comp.md", "Profile/Private-Comp.md", "../x", "tracker/../site/app/x.ts",
    "/etc/passwd", "tracker//a", "tracker/./a", "profile/answer-bank.yaml/../private-comp.md",
    "tracker/jobs/a/job.md\n", "tracker\\x", ":(glob)tracker/**", "research/learnings.md.bak", "tracker/jobs/a/job.md/",
])
def test_commit_refuses_a_path_outside_the_allowlist_and_private_comp(repo, bad):
    write(repo, "site/app/x.ts", "edited\n")
    write(repo, "profile/private-comp.md")
    write(repo, "research/learnings.md.bak")
    write(repo, "tracker/jobs/a/job.md", "edited\n")
    before = git(repo, "rev-parse", "HEAD")
    with pytest.raises(gitops.Refusal):
        gitops.commit(repo, ["tracker/jobs/a/job.md", bad], "update the tracker")
    assert git(repo, "rev-parse", "HEAD") == before
    assert git(repo, "diff", "--cached", "--name-only") == ""  # a refusal stages nothing


def test_commit_refuses_empty_list_and_unchanged_path_and_dedupes(repo):
    with pytest.raises(gitops.Refusal, match="no paths"):
        gitops.commit(repo, [], "update the tracker")
    with pytest.raises(gitops.Refusal, match="no pending change"):
        gitops.commit(repo, ["tracker/jobs/a/job.md"], "update the tracker")  # allowed prefix but not changed
    write(repo, "tracker/jobs/a/job.md", "edited\n")
    assert gitops.commit(repo, ["tracker/jobs/a/job.md", "tracker/jobs/a/job.md"], "update the tracker")


def test_commit_only_commits_the_named_paths(repo):
    write(repo, "tracker/jobs/a/job.md", "edited\n")
    write(repo, "research/learnings.md", "edited\n")
    write(repo, "site/app/x.ts", "staged elsewhere\n")
    git(repo, "add", "site/app/x.ts")  # already staged by someone else: must not ride along
    short = gitops.commit(repo, ["tracker/jobs/a/job.md"], "update the tracker")
    assert git(repo, "rev-parse", "--short", "HEAD") == short
    assert git(repo, "show", "--name-only", "--format=", "HEAD") == "tracker/jobs/a/job.md"
    assert git(repo, "log", "-1", "--format=%s") == "update the tracker"
    assert git(repo, "diff", "--name-only") == "research/learnings.md"  # still dirty, not committed
    assert git(repo, "diff", "--cached", "--name-only") == "site/app/x.ts"  # still staged, not committed


def test_commit_a_new_file_and_a_deletion(repo):
    write(repo, "tracker/jobs/b/fields.yaml", "salary: synthetic\n")
    (repo / "research/learnings.md").unlink()
    gitops.commit(repo, ["tracker/jobs/b/fields.yaml", "research/learnings.md"], "record the application")
    assert set(git(repo, "show", "--name-only", "--format=", "HEAD").splitlines()) == {
        "tracker/jobs/b/fields.yaml", "research/learnings.md"}


@pytest.mark.parametrize("message", ["", "abcd", "x" * 121, "two\nlines here", "tab\there ok", "carriage\rreturn",
                                     "bell\x07 ring", "     ", "line one\n"])
def test_commit_message_must_be_one_line(repo, message):
    write(repo, "tracker/jobs/a/job.md", "edited\n")
    before = git(repo, "rev-parse", "HEAD")
    with pytest.raises(gitops.Refusal, match="message"):
        gitops.commit(repo, ["tracker/jobs/a/job.md"], message)
    assert git(repo, "rev-parse", "HEAD") == before


def test_commit_keeps_a_message_that_starts_with_a_hash_whatever_commit_cleanup_says(repo):
    git(repo, "config", "commit.cleanup", "strip")  # strip would drop a line starting with # and abort on the empty message
    write(repo, "tracker/jobs/a/job.md", "edited\n")
    gitops.commit(repo, ["tracker/jobs/a/job.md"], "# note: the first line is a heading")
    assert git(repo, "log", "-1", "--format=%s") == "# note: the first line is a heading"


def test_commit_refuses_a_symlink_new_or_replacing_a_file_and_commits_nothing(repo):
    """jf never creates a link inside tracker/: one there came from somewhere else and may point outside the repo."""
    (repo / "tracker/jobs/a/link.md").symlink_to("../../../site/app/x.ts")
    before = git(repo, "rev-parse", "HEAD")
    with pytest.raises(gitops.Refusal, match="symbolic link"):
        gitops.commit(repo, ["tracker/jobs/a/link.md"], "add a link to the tracker")
    (repo / "tracker/jobs/a/job.md").unlink()
    (repo / "tracker/jobs/a/job.md").symlink_to("../../../site/app/x.ts")  # a tracked file swapped for a link
    with pytest.raises(gitops.Refusal, match="symbolic link"):
        gitops.commit(repo, ["tracker/jobs/a/job.md"], "swap the job file for a link")
    assert git(repo, "rev-parse", "HEAD") == before
    assert git(repo, "diff", "--cached", "--name-only") == ""  # nothing was staged either


def test_a_link_that_is_deleted_can_still_be_committed(repo):
    (repo / "tracker/jobs/a/link.md").symlink_to("../../../site/app/x.ts")
    git(repo, "add", "tracker/jobs/a/link.md")
    git(repo, "commit", "-m", "a link came in from elsewhere")
    (repo / "tracker/jobs/a/link.md").unlink()
    gitops.commit(repo, ["tracker/jobs/a/link.md"], "remove the link")
    assert git(repo, "ls-files", "tracker/jobs/a/link.md") == ""


def test_a_file_replaced_by_a_directory_today(repo):
    """Pins today's behaviour (informational, not a goal). The deletion and the new file under its old name are two paths:
    ticking both makes git refuse the combined pathspec (a fixed sentence, no git output); ticking only the new file commits
    the deletion with it, because git commit --only on a path under a removed file takes the removal along."""
    (repo / "tracker/jobs/a/job.md").unlink()
    write(repo, "tracker/jobs/a/job.md/inner.txt", "inside\n")
    both = ["tracker/jobs/a/job.md", "tracker/jobs/a/job.md/inner.txt"]
    assert set(paths(gitops.status(repo))) == set(both)
    before = git(repo, "rev-parse", "HEAD")
    with pytest.raises(gitops.GitError, match="git refused the commit") as refused:
        gitops.commit(repo, both, "turn the job file into a folder")
    assert "does not have a commit checked out" not in str(refused.value)
    assert git(repo, "rev-parse", "HEAD") == before
    gitops.commit(repo, ["tracker/jobs/a/job.md/inner.txt"], "turn the job file into a folder")
    assert git(repo, "ls-files", "tracker/jobs/a") == "tracker/jobs/a/job.md/inner.txt"
    assert git(repo, "status", "--porcelain") == ""


def test_commit_accepts_the_length_bounds(repo):
    write(repo, "tracker/jobs/a/job.md", "edited\n")
    longest = gitops.commit(repo, ["tracker/jobs/a/job.md"], "x" * 120)
    assert re.fullmatch(r"[0-9a-f]{7,40}", longest)  # the short sha of the commit just made
    assert longest == git(repo, "rev-parse", "--short", "HEAD") and git(repo, "log", "-1", "--format=%s") == "x" * 120
    assert git(repo, "status", "--porcelain") == ""
    write(repo, "tracker/jobs/a/job.md", "edited again\n")
    shortest = gitops.commit(repo, ["tracker/jobs/a/job.md"], "12345")
    assert re.fullmatch(r"[0-9a-f]{7,40}", shortest) and shortest != longest
    assert shortest == git(repo, "rev-parse", "--short", "HEAD") and git(repo, "log", "-1", "--format=%s") == "12345"
    assert git(repo, "status", "--porcelain") == ""


def test_commit_refuses_when_the_workspace_is_not_the_checkout_root(repo):
    write(repo, "tracker/jobs/a/job.md", "edited\n")
    with pytest.raises(gitops.Refusal, match="checkout"):
        gitops.commit(repo / "tracker", ["jobs/a/job.md"], "update the tracker")


def recording_git(monkeypatch):
    calls: list[tuple[str, ...]] = []
    real = gitops._git

    def fake(root, *args, **kwargs):
        if "push" in args:
            calls.append(args)
            return subprocess.CompletedProcess(args, 0, "", "")
        return real(root, *args, **kwargs)

    monkeypatch.setattr(gitops, "_git", fake)
    return calls


def test_push_uses_upstream_or_sets_it_and_never_forces(repo, monkeypatch):
    calls = recording_git(monkeypatch)
    gitops.push(repo)
    assert calls == [("push", "origin", "HEAD:refs/heads/jobs/x")]
    git(repo, "switch", "-c", "jobs/fresh")
    gitops.push(repo)
    assert calls[1] == ("push", "-u", "origin", "HEAD:refs/heads/jobs/fresh")
    for call in calls:
        assert not any(arg in ("--force", "-f", "--force-with-lease", "--mirror", "--delete")
                       or arg.startswith("+") or ":+" in arg for arg in call)


def test_push_targets_the_upstream_branch_name_when_it_differs_from_the_local_name(repo, remote):
    git(repo, "switch", "-c", "wt-x")
    git(repo, "push", "origin", "wt-x:feat-y")
    git(repo, "branch", "-u", "origin/feat-y")
    write(repo, "tracker/jobs/a/job.md", "edited\n")
    gitops.commit(repo, ["tracker/jobs/a/job.md"], "update the tracker")
    gitops.push(repo)  # a real push: a bare `git push` would refuse under push.default=simple
    assert git(remote, "rev-parse", "feat-y") == git(repo, "rev-parse", "HEAD")
    assert subprocess.run(["git", "rev-parse", "--verify", "wt-x"], cwd=remote, capture_output=True).returncode != 0
    assert git(remote, "rev-parse", "main") == git(repo, "rev-parse", "main")  # trunk untouched


def test_push_without_upstream_sets_it_for_real(repo, remote):
    git(repo, "switch", "-c", "jobs/fresh")
    write(repo, "tracker/jobs/a/job.md", "edited\n")
    gitops.commit(repo, ["tracker/jobs/a/job.md"], "update the tracker")
    gitops.push(repo)
    assert git(remote, "rev-parse", "jobs/fresh") == git(repo, "rev-parse", "HEAD")
    assert git(repo, "rev-parse", "--abbrev-ref", "@{upstream}") == "origin/jobs/fresh"


def test_push_refuses_when_upstream_is_main(repo, monkeypatch):
    calls = recording_git(monkeypatch)
    git(repo, "switch", "-c", "wt-main")
    git(repo, "branch", "-u", "origin/main")
    with pytest.raises(gitops.Refusal, match="main"):
        gitops.push(repo)
    assert calls == []


def test_push_refuses_on_trunk_and_detached(repo, monkeypatch):
    calls = recording_git(monkeypatch)
    git(repo, "switch", "main")
    with pytest.raises(gitops.Refusal, match=BRANCH_FIRST):
        gitops.push(repo)
    git(repo, "checkout", "--detach")
    with pytest.raises(gitops.Refusal, match="detached HEAD"):
        gitops.push(repo)
    assert calls == []


def test_push_without_origin_is_a_git_error(repo):
    git(repo, "switch", "-c", "jobs/fresh")
    git(repo, "remote", "remove", "origin")
    with pytest.raises(gitops.GitError):
        gitops.push(repo)


def test_push_rejection_is_a_git_error_and_leaves_the_remote_alone(repo, tmp_path, remote):
    other = tmp_path / "other"
    subprocess.run(["git", "clone", "-b", "jobs/x", str(remote), str(other)], check=True, capture_output=True)
    git(other, "commit", "--allow-empty", "-m", "elsewhere")
    git(other, "push", "origin", "jobs/x")
    remote_head = git(remote, "rev-parse", "jobs/x")
    git(repo, "commit", "--allow-empty", "-m", "diverged")
    with pytest.raises(gitops.GitError):
        gitops.push(repo)
    assert git(remote, "rev-parse", "jobs/x") == remote_head  # never forced


def test_cli_git_status_json_and_commit_from_files(repo, capsys, tmp_path):
    write(repo, "tracker/jobs/a/job.md", "edited\n")
    write(repo, "tracker/jobs/a/fields.yaml", "salary: SYNTHETIC-VALUE\n")
    assert cli.main(["--root", str(repo), "git", "status", "--json"]) == 0
    data = json.loads(capsys.readouterr().out)
    assert data["branch"] == "jobs/x" and "tracker/jobs/a/fields.yaml" in paths(data)
    assert "SYNTHETIC-VALUE" not in json.dumps(data)

    paths_file, message_file = tmp_path / "paths.txt", tmp_path / "msg.txt"
    paths_file.write_text("tracker/jobs/a/job.md\ntracker/jobs/a/fields.yaml\n\n")
    message_file.write_text("record the application\nsecond line is ignored\n")
    argv = ["--root", str(repo), "git", "commit", "--paths-file", str(paths_file), "--message-file", str(message_file)]
    assert cli.main(argv) == 0
    out = capsys.readouterr().out
    assert out.strip() == git(repo, "rev-parse", "--short", "HEAD")
    assert "SYNTHETIC-VALUE" not in out
    assert git(repo, "log", "-1", "--format=%s") == "record the application"

    assert cli.main(["--root", str(repo), "git", "push"]) == 0
    out = capsys.readouterr().out
    assert "jobs/x" in out and "SYNTHETIC-VALUE" not in out
    assert git(repo, "rev-parse", "HEAD") == git(repo, "ls-remote", "origin", "refs/heads/jobs/x").split()[0]


def test_cli_exit_codes_refusal_is_1_and_git_error_is_2(repo, capsys, tmp_path):
    write(repo, "site/app/x.ts", "edited\n")
    paths_file, message_file = tmp_path / "p.txt", tmp_path / "m.txt"
    paths_file.write_text("site/app/x.ts\n")
    message_file.write_text("a fine message\n")
    base = ["--root", str(repo), "git", "commit", "--message-file", str(message_file)]
    assert cli.main([*base, "--paths-file", str(paths_file)]) == 1
    assert "refused" in capsys.readouterr().err
    assert cli.main(["--root", str(tmp_path / "nowhere"), "git", "status", "--json"]) == 2
    git(repo, "remote", "remove", "origin")
    git(repo, "switch", "-c", "jobs/fresh")
    assert cli.main(["--root", str(repo), "git", "push"]) == 2
    paths_file.write_text("")
    assert cli.main([*base, "--paths-file", str(paths_file)]) == 1
    assert cli.main([*base, "--paths-file", str(tmp_path / "missing")]) == 2


# ---- fix round 1: reviewer probes (temp repos only) ----

def dirty(repo: Path) -> None:
    write(repo, "tracker/jobs/a/job.md", "edited\n")


@pytest.mark.parametrize("merge", ["heads/main", "refs/heads/main", "MAIN", "Master", "heads/jobs/x", "refs/tags/v1", "main"])
def test_push_never_moves_remote_main_through_a_dwim_upstream(repo, remote, merge):
    """`origin/heads/main` and `origin/refs/heads/main` read as main to `git push origin HEAD:<name>`."""
    git(repo, "switch", "-c", "wt")
    git(repo, "update-ref", f"refs/remotes/origin/{merge.removeprefix('refs/heads/')}", "HEAD")
    git(repo, "config", "branch.wt.remote", "origin")
    git(repo, "config", "branch.wt.merge", f"refs/heads/{merge}")
    dirty(repo)
    gitops.commit(repo, ["tracker/jobs/a/job.md"], "update the tracker")
    main_before = git(remote, "rev-parse", "main")
    refs_before = git(remote, "for-each-ref", "--format=%(refname)")
    with pytest.raises(gitops.Refusal):
        gitops.push(repo)
    assert git(remote, "rev-parse", "main") == main_before
    assert git(remote, "for-each-ref", "--format=%(refname)") == refs_before


def test_push_uses_a_fully_qualified_ref_so_dwim_cannot_pick_another_branch(repo, remote):
    git(repo, "switch", "-c", "wt")
    git(repo, "push", "origin", "wt:refs/heads/feat-z")
    git(repo, "branch", "-u", "origin/feat-z")
    dirty(repo)
    gitops.commit(repo, ["tracker/jobs/a/job.md"], "update the tracker")
    main_before = git(remote, "rev-parse", "main")
    # a branch and a tag both named feat-z on the remote: a short name would be ambiguous, the full ref is not
    git(remote, "tag", "feat-z", main_before)
    gitops.push(repo)
    assert git(remote, "rev-parse", "refs/heads/feat-z") == git(repo, "rev-parse", "HEAD")
    assert git(remote, "rev-parse", "main") == main_before


def test_push_refuses_an_upstream_on_a_remote_other_than_origin(repo, tmp_path):
    other = tmp_path / "evil.git"
    subprocess.run(["git", "init", "--bare", "-b", "main", str(other)], check=True, capture_output=True)
    git(repo, "remote", "add", "evil", str(other))
    git(repo, "switch", "-c", "jobs/y")
    git(repo, "update-ref", "refs/remotes/evil/jobs/y", "HEAD")
    git(repo, "config", "branch.jobs/y.remote", "evil")
    git(repo, "config", "branch.jobs/y.merge", "refs/heads/jobs/y")
    with pytest.raises(gitops.Refusal, match="origin only"):
        gitops.push(repo)
    assert git(other, "for-each-ref", "--format=%(refname)") == ""


def test_push_refuses_a_half_configured_upstream(repo):
    git(repo, "switch", "-c", "jobs/y")
    git(repo, "config", "branch.jobs/y.remote", "origin")
    with pytest.raises(gitops.Refusal):
        gitops.push(repo)


def test_push_config_refspec_and_mirror_cannot_redirect_the_push(repo, remote):
    dirty(repo)
    gitops.commit(repo, ["tracker/jobs/a/job.md"], "update the tracker")
    main_before = git(remote, "rev-parse", "main")
    git(repo, "config", "remote.origin.push", "+HEAD:refs/heads/main")
    gitops.push(repo)
    assert git(remote, "rev-parse", "main") == main_before
    assert git(remote, "rev-parse", "jobs/x") == git(repo, "rev-parse", "HEAD")
    git(repo, "config", "--unset", "remote.origin.push")
    git(repo, "config", "remote.origin.mirror", "true")
    with pytest.raises(gitops.GitError):
        gitops.push(repo)
    assert git(remote, "rev-parse", "main") == main_before


def test_case_variant_of_a_trunk_is_a_trunk(repo, monkeypatch):
    """On a case-insensitive file system `git checkout Main` moves the local main."""
    dirty(repo)
    monkeypatch.setattr(gitops, "_head_ref", lambda root: "refs/heads/Main")
    before = git(repo, "rev-parse", "HEAD")
    with pytest.raises(gitops.Refusal, match=BRANCH_FIRST):
        gitops.commit(repo, ["tracker/jobs/a/job.md"], "update the tracker")
    with pytest.raises(gitops.Refusal, match=BRANCH_FIRST):
        gitops.push(repo)
    assert git(repo, "rev-parse", "HEAD") == before


def test_head_symref_outside_refs_heads_is_not_a_branch(repo, remote):
    dirty(repo)
    git(repo, "symbolic-ref", "HEAD", "refs/remotes/origin/main")
    before = git(repo, "rev-parse", "refs/remotes/origin/main")
    assert gitops.status(repo)["detached"] is True
    with pytest.raises(gitops.Refusal, match="detached HEAD"):
        gitops.commit(repo, ["tracker/jobs/a/job.md"], "update the tracker")
    with pytest.raises(gitops.Refusal, match="detached HEAD"):
        gitops.push(repo)
    assert git(repo, "rev-parse", "refs/remotes/origin/main") == before


SECRET = "SYNTHETIC-HOOK-SECRET-9137"


def install_hook(repo: Path, name: str) -> None:
    hook = repo / ".git" / "hooks" / name
    hook.write_text(f"#!/bin/sh\necho {SECRET} >&2\necho {SECRET}\nexit 1\n")
    hook.chmod(0o755)


def test_a_failed_commit_reports_a_fixed_message_never_hook_output(repo, capsys, tmp_path):
    install_hook(repo, "pre-commit")
    dirty(repo)
    before = git(repo, "rev-parse", "HEAD")
    with pytest.raises(gitops.GitError) as caught:
        gitops.commit(repo, ["tracker/jobs/a/job.md"], "update the tracker")
    assert str(caught.value) == gitops.COMMIT_REFUSED_BY_GIT and SECRET not in str(caught.value)
    assert git(repo, "rev-parse", "HEAD") == before
    paths_file, message_file = tmp_path / "p.txt", tmp_path / "m.txt"
    paths_file.write_text("tracker/jobs/a/job.md\n")
    message_file.write_text("update the tracker\n")
    code = cli.main(["--root", str(repo), "git", "commit", "--paths-file", str(paths_file), "--message-file", str(message_file)])
    captured = capsys.readouterr()
    assert code == 2 and SECRET not in captured.out + captured.err and "git refused the commit" in captured.err


def test_a_failed_push_reports_a_fixed_message_never_hook_output(repo, capsys):
    install_hook(repo, "pre-push")
    git(repo, "commit", "--allow-empty", "-m", "ahead")
    code = cli.main(["--root", str(repo), "git", "push"])
    captured = capsys.readouterr()
    assert code == 2 and SECRET not in captured.out + captured.err and "git refused the push" in captured.err


def test_ambient_git_variables_cannot_redirect_the_calls(repo, tmp_path, monkeypatch):
    elsewhere = tmp_path / "elsewhere"
    subprocess.run(["git", "init", "-b", "other", str(elsewhere)], check=True, capture_output=True)
    monkeypatch.setenv("GIT_DIR", str(elsewhere / ".git"))
    monkeypatch.setenv("GIT_WORK_TREE", str(elsewhere))
    monkeypatch.setenv("GIT_INDEX_FILE", str(tmp_path / "bogus-index"))
    monkeypatch.setenv("GIT_ICASE_PATHSPECS", "1")
    monkeypatch.setenv("GIT_GLOB_PATHSPECS", "1")
    dirty(repo)
    result = gitops.status(repo)
    assert result["branch"] == "jobs/x" and "tracker/jobs/a/job.md" in paths(result)
    gitops.commit(repo, ["tracker/jobs/a/job.md"], "update the tracker")
    monkeypatch.undo()
    assert git(repo, "show", "--name-only", "--format=", "HEAD") == "tracker/jobs/a/job.md"


def test_the_scrubbed_environment_drops_config_injection(monkeypatch):
    monkeypatch.setenv("GIT_CONFIG_COUNT", "1")
    monkeypatch.setenv("GIT_CONFIG_KEY_0", "remote.origin.push")
    monkeypatch.setenv("GIT_CONFIG_VALUE_0", "+HEAD:refs/heads/main")
    monkeypatch.setenv("GIT_CONFIG_PARAMETERS", "'x.y=z'")
    monkeypatch.setenv("GIT_PUSH_OPTION_COUNT", "1")
    env = gitops._clean_env()
    assert not [key for key in env if key.startswith(("GIT_CONFIG_KEY", "GIT_CONFIG_VALUE", "GIT_PUSH_OPTION"))]
    assert "GIT_CONFIG_COUNT" not in env and "GIT_CONFIG_PARAMETERS" not in env
    assert env.get("GIT_AUTHOR_NAME") == "t"  # identity and the sandbox's config switches pass through


@pytest.mark.parametrize("which", ["paths", "message"])
def test_crlf_files_are_refused_with_a_clear_message(repo, capsys, tmp_path, which):
    dirty(repo)
    paths_file, message_file = tmp_path / "p.txt", tmp_path / "m.txt"
    paths_file.write_bytes(b"tracker/jobs/a/job.md\r\n" if which == "paths" else b"tracker/jobs/a/job.md\n")
    message_file.write_bytes(b"update the tracker\r\n" if which == "message" else b"update the tracker\n")
    before = git(repo, "rev-parse", "HEAD")
    code = cli.main(["--root", str(repo), "git", "commit", "--paths-file", str(paths_file), "--message-file", str(message_file)])
    assert code == 1 and "use LF line endings" in capsys.readouterr().err
    assert git(repo, "rev-parse", "HEAD") == before


# ---- W2.9 review minors on W2.8 ----

def test_a_clean_filter_that_prints_file_text_is_never_relayed_from_git_add(repo, capsys, tmp_path):
    """A clean-filter driver runs under `git add` and can write file content to stderr."""
    (repo / ".gitattributes").write_text("tracker/** filter=leak\n")
    git(repo, "config", "filter.leak.required", "true")
    git(repo, "config", "filter.leak.clean", f"sh -c 'echo {SECRET} >&2; exit 1'")
    dirty(repo)
    with pytest.raises(gitops.GitError) as caught:
        gitops.commit(repo, ["tracker/jobs/a/job.md"], "update the tracker")
    assert SECRET not in str(caught.value)
    paths_file, message_file = tmp_path / "p.txt", tmp_path / "m.txt"
    paths_file.write_text("tracker/jobs/a/job.md\n")
    message_file.write_text("update the tracker\n")
    code = cli.main(["--root", str(repo), "git", "commit", "--paths-file", str(paths_file), "--message-file", str(message_file)])
    captured = capsys.readouterr()
    assert code == 2 and SECRET not in captured.out + captured.err


@pytest.mark.parametrize("step", ["status", "rev-parse", "remote"])
def test_no_step_relays_git_stderr(repo, monkeypatch, step):
    """Every git step reports a fixed message: add, status, rev-parse and remote included."""
    real = gitops._git

    def failing(root, *args, **kwargs):
        hits_step = step in args and "--show-toplevel" not in args and "--short" not in args
        hits_short_rev_parse = step == "rev-parse" and "--short" in args
        if hits_step or hits_short_rev_parse:
            return subprocess.CompletedProcess(args, 1, "", f"{SECRET}\nsecond line")
        return real(root, *args, **kwargs)

    monkeypatch.setattr(gitops, "_git", failing)
    git(repo, "switch", "-c", "jobs/fresh")
    with pytest.raises(gitops.GitError) as caught:
        if step == "status":
            gitops.status(repo)
        elif step == "remote":
            gitops.push(repo)
        else:
            dirty(repo)
            gitops.commit(repo, ["tracker/jobs/a/job.md"], "update the tracker")
    assert SECRET not in str(caught.value) and "second line" not in str(caught.value)


@pytest.mark.parametrize("ref", ["refs/heads/heads/x", "refs/heads/refs/x", "refs/heads/heads/main"])
def test_first_push_refuses_a_local_branch_name_that_starts_with_heads_or_refs(repo, remote, monkeypatch, ref):
    """`-u` pushes to the local name: `heads/...` and `refs/...` names can alias another ref once shortened."""
    calls = recording_git(monkeypatch)
    monkeypatch.setattr(gitops, "_head_ref", lambda root: ref)
    with pytest.raises(gitops.Refusal):
        gitops.push(repo)
    assert not [call for call in calls if call[0] == "push"]


@pytest.mark.parametrize("name", ["HEAD", "head", "Head"])
def test_a_branch_or_upstream_named_head_is_refused(repo, remote, monkeypatch, name):
    calls = recording_git(monkeypatch)
    dirty(repo)
    monkeypatch.setattr(gitops, "_head_ref", lambda root: f"refs/heads/{name}")
    with pytest.raises(gitops.Refusal):
        gitops.push(repo)
    with pytest.raises(gitops.Refusal):
        gitops.commit(repo, ["tracker/jobs/a/job.md"], "update the tracker")
    monkeypatch.undo()
    recording_git(monkeypatch)
    git(repo, "switch", "-c", "wt-head")
    git(repo, "push", "origin", f"wt-head:refs/heads/{name}")
    git(repo, "config", "branch.wt-head.remote", "origin")
    git(repo, "config", "branch.wt-head.merge", f"refs/heads/{name}")
    with pytest.raises(gitops.Refusal):
        gitops.push(repo)


def test_the_legacy_git_config_variable_is_scrubbed(monkeypatch):
    monkeypatch.setenv("GIT_CONFIG", "/tmp/evil-config")
    assert "GIT_CONFIG" not in gitops._clean_env()


@pytest.mark.parametrize("name", ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG_NOSYSTEM"])
def test_the_global_and_system_config_redirects_are_scrubbed(monkeypatch, name):
    monkeypatch.setenv(name, "/tmp/evil-config")
    assert name not in gitops._clean_env()


# ---- the comp figure never rides along in a commit ---------------------------------------------------------------------

FIGURE = "7391846"
BANK_WITH_COMP = """\
version: 1
entries:
  - key: full-name
    question: Full name
    labels: ['name']
    value: Ada Example
    policy: fill
  - key: salary-number
    question: Salary expectations (number)
    labels: ['salary expectations']
    value: {value}
    policy: fill
    comp: true
    effective_from: 2026-10-19
    note: user-authored
"""


def comp_workspace(repo, private_answers_file, *, private=True, tracked="null"):
    """Commit a bank with a comp entry into the repo, then point JF_PRIVATE_ANSWERS at a file with the figure (or none)."""
    write(repo, "profile/answer-bank.yaml", BANK_WITH_COMP.format(value=tracked))
    git(repo, "add", "-A")
    git(repo, "commit", "-m", "bank")
    private_answers_file({"salary-number": FIGURE} if private else None)
    return git(repo, "rev-parse", "HEAD")


@pytest.mark.parametrize("path, text", [
    ("tracker/jobs/a/fields.yaml", f"fields:\n- value: '{FIGURE}'\n"),
    ("tracker/jobs/a/messages/2026-10-20-out.md", "Salary: $7,391,846 per year\n"),
    ("tracker/jobs/a/answers/draft-1.md", f"I would want {FIGURE} a year.\n"),
    ("tracker/jobs/a/answers/draft-1.claims.yaml", f"- claim: pay\n  source: {FIGURE}\n"),
    ("tracker/jobs/a/answers/request-1.json", f'{{"question": "Is {FIGURE} fine?"}}\n'),
    ("profile/application-answers.md", f"| Salary | {FIGURE} |\n"),
])
def test_commit_refuses_a_file_that_holds_the_comp_figure_and_names_only_the_path(repo, private_answers_file, path, text):
    head = comp_workspace(repo, private_answers_file)
    write(repo, path, text)
    with pytest.raises(gitops.Refusal) as caught:
        gitops.commit(repo, [path], "record the application")
    message = str(caught.value)
    assert path in message and FIGURE not in message and "7,391,846" not in message
    assert git(repo, "rev-parse", "HEAD") == head  # nothing was committed


@pytest.mark.parametrize("name, text", [
    ("plan.json", f'{{"rows": [{{"reason": "about {FIGURE}"}}]}}\n'),
    ("user.json", f'{{"answers": {{"f1": "{FIGURE}"}}}}\n'),
    ("draft-1.md", f"I would want {FIGURE} a year.\n"),
    ("draft-1.user.md", f"I would want $7,391,846 a year.\n"),
    ("values.json", f'{{"rows": [{{"value": "{FIGURE}"}}]}}\n'),
    ("request.json", f'{{"fields": [{{"label": "Is {FIGURE} fine?"}}]}}\n'),
])
def test_commit_scan_covers_form_plans(repo, private_answers_file, name, text):
    head = comp_workspace(repo, private_answers_file)
    path = f"tracker/jobs/a/form-plans/1/{name}"  # the folder is gitignored; a force-added file still meets the scan
    write(repo, path, text)
    with pytest.raises(gitops.Refusal) as caught:
        gitops.commit(repo, [path], "record the application")
    message = str(caught.value)
    assert path in message and FIGURE not in message and "7,391,846" not in message
    assert git(repo, "rev-parse", "HEAD") == head


def test_commit_one_clean_and_one_dirty_path_refuses_the_whole_commit(repo, private_answers_file):
    head = comp_workspace(repo, private_answers_file)
    write(repo, "tracker/jobs/a/job.md", "edited\n")
    write(repo, "tracker/jobs/a/fields.yaml", f"value: {FIGURE}\n")
    with pytest.raises(gitops.Refusal, match="tracker/jobs/a/fields.yaml"):
        gitops.commit(repo, ["tracker/jobs/a/job.md", "tracker/jobs/a/fields.yaml"], "record the application")
    assert git(repo, "rev-parse", "HEAD") == head


def test_commit_does_not_scan_posting_data_where_an_employer_range_can_coincide(repo, private_answers_file):
    comp_workspace(repo, private_answers_file)
    write(repo, "tracker/jobs/a/jd.md", f"Pay range {FIGURE} to 9000000\n")
    write(repo, "tracker/jobs/a/job.md", f"---\nnote: {FIGURE}\n---\n")
    gitops.commit(repo, ["tracker/jobs/a/jd.md", "tracker/jobs/a/job.md"], "add the posting")
    assert git(repo, "show", "--name-only", "--format=", "HEAD").splitlines() == ["tracker/jobs/a/jd.md", "tracker/jobs/a/job.md"]


def test_commit_of_a_file_without_the_figure_goes_through(repo, private_answers_file):
    comp_workspace(repo, private_answers_file)
    write(repo, "tracker/jobs/a/fields.yaml", "fields:\n- value: '42'\n")
    gitops.commit(repo, ["tracker/jobs/a/fields.yaml"], "record the application")


def test_commit_refuses_a_bank_whose_comp_entry_still_holds_a_value_even_with_the_private_file(repo, private_answers_file):
    comp_workspace(repo, private_answers_file)
    write(repo, "profile/answer-bank.yaml", BANK_WITH_COMP.format(value="'1111111'"))  # an old figure, not the private one
    with pytest.raises(gitops.Refusal, match="profile/answer-bank.yaml") as caught:
        gitops.commit(repo, ["profile/answer-bank.yaml"], "edit the bank")
    assert "1111111" not in str(caught.value)


def test_commit_refuses_a_bank_with_a_comp_value_when_the_private_file_is_missing(repo, private_answers_file):
    comp_workspace(repo, private_answers_file, private=False)
    write(repo, "profile/answer-bank.yaml", BANK_WITH_COMP.format(value=f"'{FIGURE}'"))
    with pytest.raises(gitops.Refusal, match="profile/answer-bank.yaml") as caught:
        gitops.commit(repo, ["profile/answer-bank.yaml"], "edit the bank")
    assert FIGURE not in str(caught.value)


def test_commit_proceeds_without_the_private_file_when_the_bank_has_no_comp_value(repo, private_answers_file):
    comp_workspace(repo, private_answers_file, private=False)
    write(repo, "tracker/jobs/a/fields.yaml", f"value: {FIGURE}\n")  # cannot be checked here; the record step withheld it already
    write(repo, "profile/answer-bank.yaml", BANK_WITH_COMP.format(value="null").replace("Ada Example", "Ada Lovelace"))
    gitops.commit(repo, ["tracker/jobs/a/fields.yaml", "profile/answer-bank.yaml"], "record and edit")


def test_the_cli_commit_exits_1_on_the_comp_refusal(repo, private_answers_file, tmp_path, capsys):
    comp_workspace(repo, private_answers_file)
    write(repo, "tracker/jobs/a/fields.yaml", f"value: {FIGURE}\n")
    paths_file, message_file = tmp_path / "paths.txt", tmp_path / "message.txt"
    paths_file.write_text("tracker/jobs/a/fields.yaml\n")
    message_file.write_text("record the application\n")
    code = cli.main(["--root", str(repo), "git", "commit", "--paths-file", str(paths_file), "--message-file", str(message_file)])
    err = capsys.readouterr().err
    assert code == 1 and "tracker/jobs/a/fields.yaml" in err and FIGURE not in err


def test_commit_refuses_when_the_private_file_exists_but_is_unusable(repo, private_answers_file):
    head = comp_workspace(repo, private_answers_file)
    private_answers_file(None).write_text("salary-number: [1, 2]\n", encoding="utf-8")
    write(repo, "tracker/jobs/a/fields.yaml", f"value: {FIGURE}\n")
    with pytest.raises(gitops.Refusal, match="cannot be read") as caught:
        gitops.commit(repo, ["tracker/jobs/a/fields.yaml"], "record the application")
    assert FIGURE not in str(caught.value)
    assert git(repo, "rev-parse", "HEAD") == head


@pytest.mark.parametrize("typed", ["'0250000'", "'250_000'", "'+250000'", "'250,000'", "'250k'"])
def test_commit_refuses_when_the_private_comp_value_is_not_plain_digits(repo, private_answers_file, typed):
    head = comp_workspace(repo, private_answers_file)
    private_answers_file(None).write_text(f"salary-number: {typed}\n", encoding="utf-8")
    write(repo, "tracker/jobs/a/fields.yaml", "value: 250000\n")
    with pytest.raises(gitops.Refusal, match="cannot be read") as caught:
        gitops.commit(repo, ["tracker/jobs/a/fields.yaml"], "record the application")
    assert "250" not in str(caught.value)
    assert git(repo, "rev-parse", "HEAD") == head
