"""`jf repo visibility`: is this copy's GitHub repository private (phase 2 Task 4, spec 6.3). /jf-start refuses to write profile
data into a public one."""
import json
import subprocess

import pytest

from jobfinder import cli, repo_cmd


def fake_run(origin_ok: bool = True, gh_out: str = '{"visibility":"PRIVATE"}', gh_code: int = 0, gh_raises: Exception | None = None):
    calls = []

    def run(argv, **kwargs):
        calls.append(argv)
        if argv[:2] == ["git", "remote"]:
            return subprocess.CompletedProcess(argv, 0 if origin_ok else 2, "git@github.com:someone/x.git\n" if origin_ok else "", "")
        if gh_raises:
            raise gh_raises
        return subprocess.CompletedProcess(argv, gh_code, gh_out, "")

    run.calls = calls
    return run


@pytest.mark.parametrize(("gh_out", "word"), [
    ('{"visibility":"PRIVATE"}', "private"),
    ('{"visibility":"INTERNAL"}', "private"),
    ('{"visibility":"PUBLIC"}', "public"),
    ('{"visibility":"SOMETHING"}', "unknown"),
    ("not json", "unknown"),
])
def test_visibility_maps_gh_answers(tmp_path, gh_out, word):
    assert repo_cmd.visibility(tmp_path, run=fake_run(gh_out=gh_out)) == word


def test_no_origin_remote_is_no_remote(tmp_path):
    run = fake_run(origin_ok=False)
    assert repo_cmd.visibility(tmp_path, run=run) == "no-remote"
    assert not any(argv[0] == "gh" for argv in run.calls)


def test_gh_missing_or_failing_is_unknown(tmp_path):
    assert repo_cmd.visibility(tmp_path, run=fake_run(gh_raises=FileNotFoundError("gh"))) == "unknown"
    assert repo_cmd.visibility(tmp_path, run=fake_run(gh_code=1)) == "unknown"
    assert repo_cmd.visibility(tmp_path, run=fake_run(gh_raises=subprocess.TimeoutExpired("gh", 15))) == "unknown"


@pytest.mark.parametrize("url", [
    "git@github.com:someone/my-search.git\n",
    "https://github.com/someone/my-search\n",
    "https://github.com/someone/my-search.git/\n",
    "https://user:token@github.com/someone/my-search.git\n",
    "ssh://git@github.com/someone/my-search.git\n",
    "ssh://git@ssh.github.com:443/someone/my-search.git\n",
    "git@github.com-personal:someone/my-search.git\n",  # an ~/.ssh/config host alias, common with two GitHub accounts
    "git@gh-work:someone/my-search.git\n",
    "ssh://git@gh-work/someone/my-search.git\n",
])
def test_origin_repo_args_name_origin_never_upstream(tmp_path, url):
    """With an `upstream` (the public template) and an `origin` (the private copy), gh without --repo picks the template."""
    calls = []

    def run(argv, **kwargs):
        calls.append(argv)
        return subprocess.CompletedProcess(argv, 0, url, "")

    assert repo_cmd.origin_repo_args(tmp_path, run=run) == ["--repo", "github.com/someone/my-search"]  # with the host: GH_HOST never redirects it
    assert calls == [["git", "remote", "get-url", "origin"]]


@pytest.mark.parametrize("url", [
    "https://gitlab.com/someone/my-search.git\n",
    "git@gitlab.com:someone/my-search.git\n",
    "git@bitbucket.org:someone/my-search.git\n",
    "https://notgithub.com/someone/my-search\n",
    "https://evil.example/github.com/someone/my-search\n",
    "git@ghe.corp.example:someone/my-search.git\n",
    "/Users/me/local/clone\n",
    "\n",
])
def test_origin_repo_args_is_none_when_origin_is_not_read_as_a_github_repository(tmp_path, url):
    """None, never `[]`: an empty list would let the caller run a bare gh, which asks the template."""
    run = lambda argv, **kwargs: subprocess.CompletedProcess(argv, 0, url, "")  # noqa: E731
    assert repo_cmd.origin_repo_args(tmp_path, run=run) is None


def test_origin_repo_args_is_none_without_an_origin_or_git(tmp_path):
    assert repo_cmd.origin_repo_args(tmp_path, run=fake_run(origin_ok=False)) is None

    def boom(argv, **kwargs):
        raise FileNotFoundError("git")

    assert repo_cmd.origin_repo_args(tmp_path, run=boom) is None


def test_the_name_your_repository_message_gives_the_command_and_a_placeholder():
    assert "gh repo set-default <owner>/<repo>" in repo_cmd.NAME_YOUR_REPOSITORY
    assert "origin" in repo_cmd.NAME_YOUR_REPOSITORY


@pytest.mark.parametrize(("word", "code"), [("private", 0), ("public", 1), ("no-remote", 1), ("unknown", 1)])
def test_cli_prints_the_word_and_exits(tmp_path, monkeypatch, capsys, word, code):
    monkeypatch.setattr(repo_cmd, "visibility", lambda root: word)
    assert cli.main(["--root", str(tmp_path), "repo", "visibility"]) == code
    assert capsys.readouterr().out.strip() == word
    assert cli.main(["--root", str(tmp_path), "repo", "visibility", "--json"]) == code
    assert json.loads(capsys.readouterr().out) == {"visibility": word}
