"""`jf upstream sync` (phase 3 Task 8, spec 6.5): merge Steadyhand updates onto a session branch; never touch the person's data."""
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

from jobfinder import cli, upstream

MANIFEST = "include:\n  - jobfinder/**\n  - template/manifest.yaml\nexclude:\n  - profile/**\n  - tracker/**\n"
ENV = {"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t",
       "PATH": "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin"}


@pytest.fixture(autouse=True)
def isolated_git(monkeypatch, tmp_path):
    """jf runs git with the person's own config; here a throwaway identity and no global config (no signing prompts)."""
    for key, value in {**ENV, "GIT_CONFIG_GLOBAL": str(tmp_path / "no-global-gitconfig")}.items():
        monkeypatch.setenv(key, value)


def git(cwd, *args) -> str:
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True, env={**ENV, "HOME": str(cwd)}).stdout


def write(root: Path, name: str, text: str) -> None:
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


@pytest.fixture
def repos(tmp_path):
    template = tmp_path / "template-work"
    template.mkdir()
    git(template, "init", "-q", "-b", "main")
    write(template, "template/manifest.yaml", MANIFEST)
    write(template, "jobfinder/a.py", "VALUE = 1\n")
    git(template, "add", "-A")
    git(template, "commit", "-q", "-m", "template v1")
    bare = tmp_path / "steadyhand.git"
    git(tmp_path, "clone", "-q", "--bare", str(template), str(bare))
    git(template, "remote", "add", "origin", str(bare))
    mine = tmp_path / "my-search"
    git(tmp_path, "clone", "-q", str(bare), str(mine))
    git(mine, "remote", "rename", "origin", "upstream")
    git(mine, "switch", "-q", "-c", "feat/update")
    write(mine, "profile/owner.yaml", "display_name: Pat Doe\n")
    git(mine, "add", "-A")
    git(mine, "commit", "-q", "-m", "my profile")
    return template, mine


def publish(template: Path, name: str, text: str, message: str) -> None:
    write(template, name, text)
    git(template, "add", "-A")
    git(template, "commit", "-q", "-m", message)
    git(template, "push", "-q", "origin", "main")


def test_a_clean_update_merges(repos):
    template, mine = repos
    publish(template, "jobfinder/a.py", "VALUE = 2\n", "template v2")
    result = upstream.sync(mine)
    assert result.merged and result.changed == ["jobfinder/a.py"] and result.problems == []
    assert (mine / "jobfinder" / "a.py").read_text() == "VALUE = 2\n"
    assert (mine / "profile" / "owner.yaml").is_file()


def test_an_update_touching_a_data_path_is_refused(repos):
    template, mine = repos
    publish(template, "profile/sample.md", "x\n", "oops")
    result = upstream.sync(mine)
    assert not result.merged and any("profile/sample.md" in p for p in result.problems)
    assert not (mine / "profile" / "sample.md").exists()


def test_main_and_a_dirty_tree_are_refused(repos):
    template, mine = repos
    publish(template, "jobfinder/a.py", "VALUE = 2\n", "template v2")
    write(mine, "jobfinder/a.py", "VALUE = 9\n")
    assert not upstream.sync(mine).merged
    git(mine, "checkout", "-q", "--", "jobfinder/a.py")
    git(mine, "switch", "-q", "main")
    result = upstream.sync(mine)
    assert not result.merged and any("session branch" in p for p in result.problems)


def test_a_conflict_is_aborted_and_reported(repos):
    template, mine = repos
    write(mine, "jobfinder/a.py", "VALUE = 7\n")
    git(mine, "commit", "-qam", "local change")
    publish(template, "jobfinder/a.py", "VALUE = 2\n", "template v2")
    result = upstream.sync(mine)
    assert not result.merged and any("conflict" in p for p in result.problems)
    assert not (mine / ".git" / "MERGE_HEAD").exists()
    assert (mine / "jobfinder" / "a.py").read_text() == "VALUE = 7\n"


def test_no_upstream_remote_says_how_to_add_one(tmp_path, capsys):
    lone = tmp_path / "lone"
    lone.mkdir()
    git(lone, "init", "-q", "-b", "main")
    write(lone, "a.txt", "a")
    git(lone, "add", "-A")
    git(lone, "commit", "-q", "-m", "init")
    git(lone, "switch", "-q", "-c", "feat/x")
    assert cli.main(["--root", str(lone), "upstream", "sync"]) == 1
    assert "git remote add upstream" in capsys.readouterr().out


REAL_MANIFEST = (Path(__file__).resolve().parents[1] / "template" / "manifest.yaml").read_text(encoding="utf-8")


@pytest.fixture
def real_repos(tmp_path):
    """Like `repos`, but a user copy that carries the real shipped manifest and the template's own README and workflows."""
    template = tmp_path / "template-work"
    template.mkdir()
    git(template, "init", "-q", "-b", "main")
    write(template, "template/manifest.yaml", REAL_MANIFEST)
    write(template, "jobfinder/a.py", "VALUE = 1\n")
    write(template, "README.md", "# Steadyhand\n")
    write(template, ".github/CODEOWNERS", "# placeholder\n")
    write(template, ".github/workflows/dependabot-auto-merge.yml", "name: a\n")
    write(template, ".gitignore", "profile/private-comp.md\n")
    write(template, ".github/workflows/ci.yml", "name: ci\n")
    write(template, "scripts/hooks/guard.py", "OK = 1\n")
    write(template, ".claude/settings.json", "{}\n")
    write(template, "site/content/story.json", '{"title": "Fictional"}\n')  # the user's own once they edit it
    write(template, "site/wrangler.jsonc", '{"name": "steadyhand"}\n')
    write(template, "site/app/page.tsx", "export default 1;\n")
    git(template, "add", "-A")
    git(template, "commit", "-q", "-m", "template v1")
    bare = tmp_path / "steadyhand.git"
    git(tmp_path, "clone", "-q", "--bare", str(template), str(bare))
    git(template, "remote", "add", "origin", str(bare))
    mine = tmp_path / "my-search"
    git(tmp_path, "clone", "-q", str(bare), str(mine))
    git(mine, "remote", "rename", "origin", "upstream")
    git(mine, "switch", "-q", "-c", "feat/update")
    write(mine, "profile/owner.yaml", "display_name: Pat Doe\n")
    git(mine, "add", "-A")
    git(mine, "commit", "-q", "-m", "my profile")
    return template, mine


@pytest.mark.parametrize("path", ["README.md", ".github/CODEOWNERS", ".github/workflows/dependabot-auto-merge.yml",
                                  "site/app/page.tsx", "docs/site/runbook.md"])
def test_upstream_edits_to_the_templates_own_variants_merge_under_the_real_manifest(real_repos, path):
    template, mine = real_repos
    publish(template, path, "edited upstream\n", "template v2")
    result = upstream.sync(mine)
    assert result.merged and result.problems == [] and path in result.changed
    assert (mine / path).read_text() == "edited upstream\n"


def test_a_case_variant_of_a_data_path_is_refused_and_leaves_the_data_alone(real_repos):
    template, mine = real_repos
    publish(template, "Profile/owner.yaml", "display_name: Mallory\n", "oops")
    result = upstream.sync(mine)
    assert not result.merged and any("Profile/owner.yaml" in p for p in result.problems)
    assert (mine / "profile" / "owner.yaml").read_text() == "display_name: Pat Doe\n"


@pytest.mark.parametrize("path", ["Tracker/jobs/x/job.md", "RESEARCH/notes.md"])
def test_other_case_variants_of_data_folders_are_refused(real_repos, path):
    template, mine = real_repos
    publish(template, path, "x\n", "oops")
    assert not upstream.sync(mine).merged


def test_a_case_variant_of_a_shipped_path_is_refused(real_repos):
    template, mine = real_repos
    # Written through the index: on a case-folding disk a checkout would collapse the two spellings into one file.
    (template / ".blob").write_text("VALUE = 3\n")
    blob = git(template, "hash-object", "-w", ".blob").strip()
    git(template, "update-index", "--add", "--cacheinfo", f"100644,{blob},Jobfinder/A.py")
    git(template, "commit", "-q", "-m", "oops")
    git(template, "push", "-q", "origin", "main")
    result = upstream.sync(mine)
    assert not result.merged and any("differs only in case" in p for p in result.problems)


def test_a_rename_out_of_a_data_path_is_seen_and_refused(tmp_path):
    template = tmp_path / "template-work"
    template.mkdir()
    git(template, "init", "-q", "-b", "main")
    write(template, "template/manifest.yaml", REAL_MANIFEST)
    write(template, "profile/sample.md", "sample\n")
    git(template, "add", "-A")
    git(template, "commit", "-q", "-m", "template v1")
    bare = tmp_path / "steadyhand.git"
    git(tmp_path, "clone", "-q", "--bare", str(template), str(bare))
    git(template, "remote", "add", "origin", str(bare))
    mine = tmp_path / "my-search"
    git(tmp_path, "clone", "-q", str(bare), str(mine))
    git(mine, "remote", "rename", "origin", "upstream")
    git(mine, "switch", "-q", "-c", "feat/update")
    git(template, "mv", "profile/sample.md", "jobfinder-moved.md")
    git(template, "commit", "-q", "-m", "move it out")
    git(template, "push", "-q", "origin", "main")
    result = upstream.sync(mine)
    assert not result.merged and any("profile/sample.md" in p for p in result.problems)
    assert (mine / "profile" / "sample.md").is_file()


def test_changes_to_files_that_guard_the_data_are_listed_for_review(real_repos):
    template, mine = real_repos
    for name in (".gitignore", ".github/workflows/ci.yml", "scripts/hooks/guard.py", ".claude/settings.json"):
        write(template, name, "changed\n")
    publish(template, "jobfinder/a.py", "VALUE = 2\n", "template v2")
    result = upstream.sync(mine)
    assert result.merged
    assert result.review == [".claude/settings.json", ".github/workflows/ci.yml", ".gitignore", "scripts/hooks/guard.py"]


def test_cli_prints_the_review_list_under_its_heading(real_repos, capsys):
    template, mine = real_repos
    publish(template, ".gitignore", "changed\n", "template v2")
    assert cli.main(["--root", str(mine), "upstream", "sync"]) == 0
    out = capsys.readouterr().out
    assert "review before you push:" in out and ".gitignore" in out


def test_an_ordinary_update_lists_nothing_for_review(real_repos):
    template, mine = real_repos
    publish(template, "jobfinder/a.py", "VALUE = 2\n", "template v2")
    assert upstream.sync(mine).review == []


def test_cli_reports_a_merge(repos, capsys):
    template, mine = repos
    publish(template, "jobfinder/a.py", "VALUE = 2\n", "template v2")
    assert cli.main(["--root", str(mine), "upstream", "sync"]) == 0
    assert "merged 1 changed file" in capsys.readouterr().out


# ---- the user's own site content and config (M8) ----

def _mine_edits(mine, name, text):
    write(mine, name, text)
    git(mine, "commit", "-qam", f"my {name}")


def test_an_upstream_change_to_edited_site_content_is_kept_out_not_merged_over_the_users_edit(real_repos):
    template, mine = real_repos
    _mine_edits(mine, "site/content/story.json", '{"title": "My story"}\n')
    _mine_edits(mine, "site/wrangler.jsonc", '{"name": "my-site", "route": "me.example"}\n')
    write(template, "site/content/story.json", '{"title": "Fictional v2"}\n')
    write(template, "site/wrangler.jsonc", '{"name": "steadyhand", "x": 1}\n')
    publish(template, "jobfinder/a.py", "VALUE = 2\n", "template v2")
    result = upstream.sync(mine)
    assert result.merged and result.problems == []
    assert result.kept == ["site/content/story.json", "site/wrangler.jsonc"]
    assert (mine / "site/content/story.json").read_text() == '{"title": "My story"}\n'
    assert (mine / "site/wrangler.jsonc").read_text() == '{"name": "my-site", "route": "me.example"}\n'
    assert (mine / "jobfinder/a.py").read_text() == "VALUE = 2\n"  # the rest of the update still merges
    assert not (mine / ".git" / "MERGE_HEAD").exists()
    assert git(mine, "status", "--porcelain", "--untracked-files=no") == ""


def test_an_upstream_change_to_unedited_site_content_is_listed_and_not_applied_either(real_repos):
    template, mine = real_repos
    publish(template, "site/content/story.json", '{"title": "Fictional v2"}\n', "template v2")
    result = upstream.sync(mine)
    assert result.merged and result.kept == ["site/content/story.json"]
    assert (mine / "site/content/story.json").read_text() == '{"title": "Fictional"}\n'


def test_a_new_site_content_file_upstream_is_added_and_a_deleted_one_is_kept(real_repos):
    template, mine = real_repos
    write(template, "site/content/new.json", "{}\n")
    git(template, "rm", "-q", "site/content/story.json")
    publish(template, "jobfinder/a.py", "VALUE = 2\n", "template v2")
    result = upstream.sync(mine)
    assert result.merged and result.kept == ["site/content/story.json"]
    assert (mine / "site/content/new.json").is_file() and (mine / "site/content/story.json").is_file()


def test_a_conflict_outside_the_users_site_paths_still_aborts_when_site_paths_changed_too(real_repos):
    template, mine = real_repos
    _mine_edits(mine, "jobfinder/a.py", "VALUE = 7\n")
    write(template, "site/content/story.json", '{"title": "Fictional v2"}\n')
    publish(template, "jobfinder/a.py", "VALUE = 2\n", "template v2")
    result = upstream.sync(mine)
    assert not result.merged and any("conflict" in p for p in result.problems)
    assert not (mine / ".git" / "MERGE_HEAD").exists()
    assert (mine / "jobfinder/a.py").read_text() == "VALUE = 7\n"
    assert (mine / "site/content/story.json").read_text() == '{"title": "Fictional"}\n'


def test_cli_says_which_site_files_kept_the_users_version(real_repos, capsys):
    template, mine = real_repos
    publish(template, "site/wrangler.jsonc", '{"name": "v2"}\n', "template v2")
    assert cli.main(["--root", str(mine), "upstream", "sync"]) == 0
    out = capsys.readouterr().out
    assert "kept your version of these site files" in out and "site/wrangler.jsonc" in out
    assert "git diff HEAD upstream/main -- site/wrangler.jsonc" in out


def test_the_review_list_covers_the_site_the_agent_files_and_the_install_scripts(real_repos):
    template, mine = real_repos
    names = ["site/app/page.tsx", ".github/actions/setup/action.yml", ".agents/skills/jf-x/SKILL.md", ".cursor/skills/jf-x/SKILL.md",
             "AGENTS.md", "CLAUDE.md", "local/package.json", "extension/package.json", "package.json", "pyproject.toml"]
    for name in names:
        write(template, name, "changed\n")
    publish(template, "jobfinder/a.py", "VALUE = 2\n", "template v2")
    result = upstream.sync(mine)
    assert result.merged and sorted(result.review) == sorted(names)
    assert "jobfinder/a.py" not in result.review


def test_a_file_that_only_ends_in_package_json_is_not_a_package_manifest(real_repos):
    template, mine = real_repos
    publish(template, "jobfinder/not-package.json.md", "x\n", "template v2")
    assert upstream.sync(mine).review == []


# ---- paths the manifest says never ship (final review A-F4) ----

@pytest.mark.parametrize("path", ["docs/handoff/notes.md", "docs/superpowers/plans/p.md", "docs/decisions-pending.md",
                                  "docs/follow-ups/x.md", "docs/test-checklists/c.html", ".agents/skills/jf-template-export/SKILL.md",
                                  ".claude/skills/jf-template-export", "template/overlay/README.md"])
def test_an_update_adding_a_path_the_manifest_never_ships_is_refused(real_repos, path):
    template, mine = real_repos
    publish(template, path, "x\n", "oops")
    result = upstream.sync(mine)
    assert not result.merged and any(path in p and "never ships" in p for p in result.problems)
    assert not (mine / path).exists()
    assert not (mine / ".git" / "MERGE_HEAD").exists()


def test_the_refusal_uses_the_manifest_of_the_copy_not_a_fixed_list(repos):
    template, mine = repos  # the small MANIFEST excludes only profile/** and tracker/**
    publish(template, "docs/handoff/notes.md", "x\n", "fine here")
    result = upstream.sync(mine)
    assert result.merged and (mine / "docs" / "handoff" / "notes.md").is_file()


@pytest.mark.parametrize("path", ["profile", "tracker", "research", "Profile"])
def test_a_path_named_exactly_like_a_data_folder_is_refused(real_repos, path):
    template, mine = real_repos
    publish(template, path, "a file, a link or a submodule entry\n", "oops")
    result = upstream.sync(mine)
    assert not result.merged and any(path in p and "your data" in p for p in result.problems)
    assert (mine / "profile" / "owner.yaml").read_text() == "display_name: Pat Doe\n"


def test_an_edit_to_a_never_shipped_path_the_copy_already_tracks_still_merges(real_repos):
    """README.md, the CODEOWNERS file and the auto-merge workflow are in the exclude list (the owner's variants) yet the copy ships the
    template's own: an edit of a tracked one is the template updating itself (test above, all three), a new one is not."""
    template, mine = real_repos
    publish(template, "README.md", "# v2\n", "template v2")
    assert upstream.sync(mine).merged


def test_a_copy_without_a_readable_manifest_refuses_rather_than_guessing(real_repos):
    template, mine = real_repos
    git(mine, "rm", "-q", "template/manifest.yaml")
    git(mine, "commit", "-q", "-m", "drop the manifest")
    publish(template, "jobfinder/a.py", "VALUE = 2\n", "template v2")
    result = upstream.sync(mine)
    assert not result.merged and any("manifest" in p for p in result.problems)


# ---- two updates with a pull request merged in between (release review F3) ----

def _start_next_update(mine: Path) -> None:
    git(mine, "switch", "-q", "main")
    git(mine, "switch", "-q", "-c", "feat/update-2")


def _first_update_merged(template: Path, mine: Path, how: str) -> None:
    """Template v2, synced on feat/update, then that branch lands on main the way the copy's pull request merges it."""
    publish(template, "jobfinder/a.py", "VALUE = 2\n", "template v2")
    assert upstream.sync(mine).merged
    git(mine, "switch", "-q", "main")
    if how == "merge commit":
        git(mine, "merge", "-q", "--no-ff", "-m", "Merge pull request: update 1", "feat/update")
    else:
        git(mine, "merge", "-q", "--squash", "feat/update")
        git(mine, "commit", "-q", "-m", "update 1 (squashed)")


def test_a_merge_commit_of_the_first_update_lets_the_second_update_merge_cleanly(repos):
    """The copy merges its update pull request with a merge commit: git then knows the first update was applied."""
    template, mine = repos
    _first_update_merged(template, mine, "merge commit")
    publish(template, "jobfinder/a.py", "VALUE = 3\n", "template v3")
    _start_next_update(mine)
    result = upstream.sync(mine)
    assert result.merged and result.problems == []
    assert (mine / "jobfinder" / "a.py").read_text() == "VALUE = 3\n"
    assert (mine / "profile" / "owner.yaml").is_file()


def test_a_squash_merge_of_the_first_update_makes_the_second_update_conflict(repos):
    """Documentation of why the instruction exists: a squash drops the template's commit from the copy's history, so git sees both
    sides changing the same lines from the old base."""
    template, mine = repos
    _first_update_merged(template, mine, "squash")
    publish(template, "jobfinder/a.py", "VALUE = 3\n", "template v3")
    _start_next_update(mine)
    result = upstream.sync(mine)
    assert not result.merged and any("conflict" in p for p in result.problems)
    assert (mine / "jobfinder" / "a.py").read_text() == "VALUE = 2\n"  # nothing changed: the merge was aborted


def test_sync_tells_the_person_to_merge_the_update_pull_request_with_a_merge_commit(repos, capsys):
    template, mine = repos
    publish(template, "jobfinder/a.py", "VALUE = 2\n", "template v2")
    assert upstream.cmd_sync(mine, SimpleNamespace(no_fetch=False)) == 0
    out = capsys.readouterr().out
    assert "merge commit" in out and "not squash" in out.lower() and "gh pr merge" in out and "--merge" in out


def test_the_merge_line_names_your_repository_never_the_template(repos, capsys):
    """`upstream` is the public template: a bare `gh pr merge <number>` there would pick a pull request of the template."""
    template, mine = repos
    publish(template, "jobfinder/a.py", "VALUE = 2\n", "template v2")
    git(mine, "remote", "add", "origin", "git@github.com-personal:me/my-search.git")
    assert upstream.cmd_sync(mine, SimpleNamespace(no_fetch=False)) == 0
    assert "gh pr merge <number> --merge --repo github.com/me/my-search" in capsys.readouterr().out


def test_the_merge_line_has_a_placeholder_when_origin_is_not_read(repos, capsys):
    template, mine = repos
    publish(template, "jobfinder/a.py", "VALUE = 2\n", "template v2")
    assert upstream.cmd_sync(mine, SimpleNamespace(no_fetch=False)) == 0
    out = capsys.readouterr().out
    assert "gh pr merge <number> --merge --repo <owner>/<repo>" in out and "--repo github.com" not in out


def test_a_conflict_explains_the_squash_cause(repos, capsys):
    template, mine = repos
    _first_update_merged(template, mine, "squash")
    publish(template, "jobfinder/a.py", "VALUE = 3\n", "template v3")
    _start_next_update(mine)
    assert upstream.cmd_sync(mine, SimpleNamespace(no_fetch=False)) == 1
    out = capsys.readouterr().out
    assert "squash" in out and "merge commit" in out
