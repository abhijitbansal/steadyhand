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


@pytest.mark.parametrize(("url", "args"), [
    ("git@github.com:someone/my-search.git\n", ["--repo", "someone/my-search"]),
    ("https://github.com/someone/my-search\n", ["--repo", "someone/my-search"]),
    ("https://gitlab.com/someone/my-search.git\n", []),
    ("/Users/me/local/clone\n", []),
])
def test_origin_repo_args_name_origin_never_upstream(tmp_path, url, args):
    """With an `upstream` (the public template) and an `origin` (the private copy), gh without --repo picks the template."""
    calls = []

    def run(argv, **kwargs):
        calls.append(argv)
        return subprocess.CompletedProcess(argv, 0, url, "")

    assert repo_cmd.origin_repo_args(tmp_path, run=run) == args
    assert calls == [["git", "remote", "get-url", "origin"]]


def test_origin_repo_args_are_empty_without_an_origin_or_git(tmp_path):
    assert repo_cmd.origin_repo_args(tmp_path, run=fake_run(origin_ok=False)) == []

    def boom(argv, **kwargs):
        raise FileNotFoundError("git")

    assert repo_cmd.origin_repo_args(tmp_path, run=boom) == []


@pytest.mark.parametrize(("word", "code"), [("private", 0), ("public", 1), ("no-remote", 1), ("unknown", 1)])
def test_cli_prints_the_word_and_exits(tmp_path, monkeypatch, capsys, word, code):
    monkeypatch.setattr(repo_cmd, "visibility", lambda root: word)
    assert cli.main(["--root", str(tmp_path), "repo", "visibility"]) == code
    assert capsys.readouterr().out.strip() == word
    assert cli.main(["--root", str(tmp_path), "repo", "visibility", "--json"]) == code
    assert json.loads(capsys.readouterr().out) == {"visibility": word}
