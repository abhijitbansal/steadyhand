"""`jf session start`: the session-start routine of AGENTS.md and docs/reference/tooling.md (fetch, land pending bot work, branch off fresh origin/main)."""
import subprocess
from datetime import date

import pytest

from jobfinder import cli, session

TODAY = date(2026, 11, 3)


def git(cwd, *args):
    return subprocess.run(["git", "-C", str(cwd), *args], check=True, capture_output=True, text=True,
                          env={"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t",
                               "PATH": "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin", "HOME": str(cwd)}).stdout.strip()


@pytest.fixture
def repo(tmp_path):
    origin = tmp_path / "origin.git"
    subprocess.run(["git", "init", "-q", "--bare", "-b", "main", str(origin)], check=True)
    work = tmp_path / "work"
    subprocess.run(["git", "clone", "-q", str(origin), str(work)], check=True, capture_output=True)
    git(work, "checkout", "-q", "-b", "main")
    (work / "a.txt").write_text("a")
    git(work, "add", "a.txt")
    git(work, "commit", "-q", "-m", "init")
    git(work, "push", "-q", "-u", "origin", "main")
    return work


def start(repo, prefix="jobs", topic=None, bot_state=lambda b: "unknown", **kw):
    return session.start(repo, prefix=prefix, topic=topic, bot_state=bot_state, today=TODAY, **kw)


def push_bot_branch(repo, name="bot/run-2026-11-02"):
    git(repo, "checkout", "-q", "-b", name)
    (repo / "b.txt").write_text("b")
    git(repo, "add", "b.txt")
    git(repo, "commit", "-q", "-m", "bot")
    git(repo, "push", "-q", "origin", name)
    git(repo, "checkout", "-q", "main")
    git(repo, "branch", "-q", "-D", name)


def test_creates_a_dated_branch_off_origin_main(repo):
    result = start(repo)
    assert result.branch == "jobs/2026-11-03" and result.problems == []
    assert git(repo, "branch", "--show-current") == "jobs/2026-11-03"
    assert git(repo, "rev-parse", "HEAD") == git(repo, "rev-parse", "origin/main")


def test_topic_is_slugged_and_appended(repo):
    assert start(repo, prefix="feat", topic="Skills & Setup!!").branch == "feat/2026-11-03-skills-setup"


def test_existing_branch_name_gets_a_numeric_suffix(repo):
    git(repo, "branch", "jobs/2026-11-03")
    assert start(repo).branch == "jobs/2026-11-03-2"


def test_bot_is_not_an_allowed_prefix(repo):
    with pytest.raises(ValueError):
        start(repo, prefix="bot")


def test_dirty_tree_is_refused_and_no_branch_made(repo):
    (repo / "a.txt").write_text("changed")
    result = start(repo)
    assert result.branch is None and any("uncommitted" in p for p in result.problems)
    assert git(repo, "branch", "--show-current") == "main"


def test_new_commits_on_origin_main_are_picked_up(repo, tmp_path):
    other = tmp_path / "other"
    subprocess.run(["git", "clone", "-q", str(tmp_path / "origin.git"), str(other)], check=True, capture_output=True)
    (other / "c.txt").write_text("c")
    git(other, "add", "c.txt")
    git(other, "commit", "-q", "-m", "later")
    git(other, "push", "-q", "origin", "main")
    start(repo)
    assert (repo / "c.txt").exists()


def test_pending_bot_branch_blocks_the_new_branch(repo):
    push_bot_branch(repo)
    result = start(repo, bot_state=lambda b: "open")
    assert result.branch is None
    assert result.pending == ["origin/bot/run-2026-11-02 (open)"]
    assert git(repo, "branch", "--show-current") == "main"


def test_merged_bot_branch_does_not_block(repo):
    push_bot_branch(repo)
    assert start(repo, bot_state=lambda b: "merged").branch == "jobs/2026-11-03"


def test_unknown_bot_state_blocks_because_a_squash_merge_looks_unmerged(repo):
    push_bot_branch(repo)
    assert start(repo, bot_state=lambda b: "unknown").pending == ["origin/bot/run-2026-11-02 (state unknown: gh is missing, not logged in, or failed)"]


def test_ignore_bot_branches_creates_the_branch_anyway(repo):
    push_bot_branch(repo)
    assert start(repo, ignore_bot=True).branch == "jobs/2026-11-03"


def test_command_exit_codes(repo, capsys):
    assert cli.main(["--root", str(repo), "session", "start", "--prefix", "jobs", "--no-fetch", "--ignore-bot"]) == 0
    assert "jobs/" in capsys.readouterr().out
    (repo / "a.txt").write_text("dirty")
    assert cli.main(["--root", str(repo), "session", "start", "--prefix", "feat", "--no-fetch", "--ignore-bot"]) == 1


def test_command_rejects_an_unknown_prefix(repo, capsys):
    with pytest.raises(SystemExit) as exc:
        cli.main(["--root", str(repo), "session", "start", "--prefix", "bot"])
    assert exc.value.code == 2


def test_new_branch_has_no_upstream_so_the_manager_can_push_it(repo):
    start(repo)
    done = subprocess.run(["git", "-C", str(repo), "config", "--get", "branch.jobs/2026-11-03.merge"], capture_output=True, text=True)
    assert done.returncode == 1 and done.stdout == ""


def test_a_merge_in_progress_is_refused(repo):
    (repo / ".git" / "MERGE_HEAD").write_text("0" * 40 + "\n")
    result = start(repo)
    assert result.branch is None and any("MERGE_HEAD" in p for p in result.problems)


class _Done:
    def __init__(self, code, out=""):
        self.returncode, self.stdout = code, out


@pytest.mark.parametrize("code,out,state", [(0, '[{"state":"MERGED"}]', "merged"), (0, '[{"state":"CLOSED"}]', "closed"),
                                            (0, '[{"state":"OPEN"}]', "open"), (0, "[]", "open"), (1, "", "unknown"), (0, "not json", "unknown")])
def test_gh_bot_state_maps_results_and_never_reads_a_failure_as_open(monkeypatch, tmp_path, code, out, state):
    seen = {}
    _git_remotes(tmp_path, origin="git@github.com:me/my-search.git")
    monkeypatch.setattr(session.shutil, "which", lambda name: "/usr/bin/gh")
    monkeypatch.setattr(session.subprocess, "run", lambda argv, **kw: seen.update(kw) or _Done(code, out))
    assert session.gh_bot_state("bot/run-x", tmp_path) == state
    assert seen["cwd"] == tmp_path


def _git_remotes(path, **remotes):
    subprocess.run(["git", "init", "-q", str(path)], check=True)
    for name, url in remotes.items():
        subprocess.run(["git", "-C", str(path), "remote", "add", name, url], check=True)


def test_gh_bot_state_names_the_origin_repo_so_an_upstream_remote_is_not_asked(monkeypatch, tmp_path):
    _git_remotes(tmp_path, upstream="https://github.com/template/steadyhand.git", origin="git@github.com-personal:me/my-search.git")
    argv_seen = []
    monkeypatch.setattr(session.shutil, "which", lambda name: "/usr/bin/gh")
    monkeypatch.setattr(session.subprocess, "run", lambda argv, **kw: argv_seen.append(argv) or _Done(0, "[]"))
    session.gh_bot_state("bot/run-x", tmp_path)
    assert argv_seen[-1][-2:] == ["--repo", "github.com/me/my-search"]


@pytest.mark.parametrize("origin", ["https://gitlab.com/me/my-search.git", None])
def test_gh_bot_state_is_unknown_and_runs_no_gh_when_origin_is_not_read(monkeypatch, tmp_path, origin):
    """A bare gh would ask the `upstream` template: never run one."""
    _git_remotes(tmp_path, upstream="https://github.com/template/steadyhand.git", **({"origin": origin} if origin else {}))
    argv_seen = []
    monkeypatch.setattr(session.shutil, "which", lambda name: "/usr/bin/gh")
    monkeypatch.setattr(session.subprocess, "run", lambda argv, **kw: argv_seen.append(argv) or _Done(0, "[]"))
    assert session.gh_bot_state("bot/run-x", tmp_path) == "unknown"
    assert argv_seen == []


def test_a_closed_unmerged_pr_still_counts_as_pending(repo):
    push_bot_branch(repo)
    assert start(repo, bot_state=lambda b: "closed").pending == ["origin/bot/run-2026-11-02 (closed)"]


def test_a_subfolder_of_a_checkout_is_refused_because_git_would_branch_the_enclosing_repo(repo):
    sub = repo / "nested"
    sub.mkdir()
    with pytest.raises(ValueError, match="top of a git checkout"):
        start(sub)


def test_unknown_state_message_does_not_blame_a_missing_tool(repo):
    push_bot_branch(repo)
    (line,) = start(repo, bot_state=lambda b: "unknown").pending
    assert "not logged in" in line


def test_session_start_without_origin_says_how_to_add_a_private_remote(tmp_path):
    """A fresh template copy may have no origin yet: say how to make the private repository, not just that fetch failed."""
    work = tmp_path / "solo"
    subprocess.run(["git", "init", "-q", "-b", "main", str(work)], check=True)
    (work / "a.txt").write_text("a")
    git(work, "add", "a.txt")
    git(work, "commit", "-q", "-m", "init")
    with pytest.raises(ValueError) as info:
        start(work)
    assert "jf repo visibility" in str(info.value) and "gh repo create" in str(info.value) and "--private" in str(info.value)
