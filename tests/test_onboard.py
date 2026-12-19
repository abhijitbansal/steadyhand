"""`jf onboard status`: the ordered, resumable onboarding checklist /jf-start and the Help page read (phase 2 Task 8, spec 6.3).
Read-only and free; every probe failure is a step state, never a traceback."""
import json
import re

import pytest

from datetime import date

from jobfinder import candidates, cli, init_workspace, onboard, setup_cmd

STEP_IDS = ["machine", "repo-private", "session-branch", "starter", "owner", "fact-sheet", "master-resume", "criteria", "companies",
            "salary", "bank-core", "employer", "validate", "committed", "first-search"]
SAVED = onboard.RepoState(branch="jobs/2026-12-16-setup", unsaved=(), committed=True, pushed=True)


def ready_machine():
    return [setup_cmd.Check("uv", "ok", "uv 1"), setup_cmd.Check("port", "fail", "busy")]


def probes(visibility="private", machine=ready_machine, repo_state=SAVED):
    return dict(setup=machine, visibility=lambda root: visibility, repo_state=lambda root: repo_state)


@pytest.fixture
def starter(tmp_path, private_answers_file):
    root = tmp_path / "copy"
    init_workspace.scaffold_starter(root, here=False)
    private_answers_file(None)
    return root


def _states(steps):
    return {step.id: step.state for step in steps}


def test_steps_are_in_the_fixed_order(starter):
    assert [step.id for step in onboard.status(starter, **probes())] == STEP_IDS


def test_a_fresh_starter_needs_the_owner_first(starter):
    steps = onboard.status(starter, **probes())
    states = _states(steps)
    assert states["machine"] == "done" and states["repo-private"] == "done"  # a busy port is not a missing tool
    assert onboard.next_step(steps).id == "owner"
    assert states["fact-sheet"] == "todo" and states["master-resume"] == "todo" and states["criteria"] == "todo"
    assert states["companies"] == "todo" and states["bank-core"] == "todo" and states["salary"] == "todo"
    assert states["employer"] == "optional" and states["first-search"] == "todo"


def test_missing_tools_and_public_repo_are_todo(starter):
    broken = lambda: [setup_cmd.Check("node", "fail", "missing")]  # noqa: E731
    states = _states(onboard.status(starter, **probes(visibility="public", machine=broken)))
    assert states["machine"] == "todo" and states["repo-private"] == "todo"


def test_gh_failure_is_unknown_not_a_crash(starter):
    assert _states(onboard.status(starter, **probes(visibility="unknown")))["repo-private"] == "unknown"


def test_an_invalid_owner_file_is_todo_with_its_error(starter):
    (starter / "profile" / "owner.yaml").write_text("display_name: [not text]\nfile_stem: Your-Name\n")
    owner_step = next(s for s in onboard.status(starter, **probes()) if s.id == "owner")
    assert owner_step.state == "todo" and "display_name" in owner_step.detail


def test_a_probe_that_raises_becomes_unknown(starter):
    def boom():
        raise RuntimeError("probe broke")

    machine = next(s for s in onboard.status(starter, **probes(machine=boom)) if s.id == "machine")
    assert machine.state == "unknown" and "probe broke" in machine.detail


def test_a_filled_workspace_is_done(tmp_path, private_answers_file):
    root = tmp_path / "copy"
    init_workspace.scaffold_starter(root, here=False)
    profile = root / "profile"
    (profile / "owner.yaml").write_text("display_name: Pat Doe\nfile_stem: Pat-Doe\n")
    fact = (profile / "fact-sheet.md").read_text().replace(
        "## Identity\n", "## Identity\nPat Doe · Testville, US · pat@example.com\n")
    (profile / "fact-sheet.md").write_text(fact)
    (profile / "resumes" / "master" / "resume.md").write_text("# Pat Doe\n\n## Summary\n\n- Led a team.\n")
    (profile / "search-criteria.md").write_text("## Titles\nDirector.\nScore: Director = 1.\n\n## Location\nRemote.\nScore: remote = 1.\n")
    assert cli.main(["--root", str(root), "criteria", "render"]) == 0
    (root / "research" / "companies.yaml").write_text("- {name: Acme, slug: acme, tier: 1, ats: null, token: null}\n")
    bank = (profile / "answer-bank.yaml").read_text()
    for key in onboard.CORE_BANK_KEYS:
        bank = re.sub(rf"(  - key: {key}\n(?:    .*\n)*?)    value: null\n    policy: always-ask\n", r"\1    value: 'x'\n    policy: fill\n", bank)
    (profile / "answer-bank.yaml").write_text(bank)
    assert cli.main(["--root", str(root), "bank", "render"]) == 0
    private_answers_file({"salary-expectation": "175000"})
    run = candidates.new_run(root, "boards", "cli", date(2026, 11, 27))
    candidates.add(root, run, [], date(2026, 11, 27))
    candidates.finish(root, run)
    states = _states(onboard.status(root, **probes()))
    assert {k: v for k, v in states.items() if v != "done"} == {"employer": "optional"}


def test_salary_reports_existence_only(starter, private_answers_file, capsys):
    private_answers_file({"salary-expectation": "175000"})
    assert _states(onboard.status(starter, **probes()))["salary"] == "done"
    assert cli.main(["--root", str(starter), "onboard", "status", "--json"]) == 0
    out = capsys.readouterr().out
    assert not re.search(r"\d{5,}", out)


def test_cli_json_shape_and_next(starter, monkeypatch, capsys):
    monkeypatch.setattr(onboard, "DEFAULT_PROBES", probes())
    assert cli.main(["--root", str(starter), "onboard", "status", "--json"]) == 0
    data = json.loads(capsys.readouterr().out)
    assert data["next"] == "owner" and [s["id"] for s in data["steps"]] == STEP_IDS
    assert set(data["steps"][0]) == {"id", "title", "state", "detail", "command"}


def test_cli_text_names_the_next_command(starter, monkeypatch, capsys):
    monkeypatch.setattr(onboard, "DEFAULT_PROBES", probes())
    assert cli.main(["--root", str(starter), "onboard", "status"]) == 0
    out = capsys.readouterr().out
    assert "next: /jf-start" in out
    assert "      do: /jf-start" in out  # each open step shows the command that does it, not only the JSON


def test_the_salary_choice_comes_before_the_standing_answers_and_the_first_search(starter):
    ids = [step.id for step in onboard.status(starter, **probes())]
    assert ids.index("salary") < ids.index("bank-core") < ids.index("first-search")


def test_the_salary_step_offers_both_choices_and_is_done_by_either(starter, private_answers_file):
    step = next(s for s in onboard.status(starter, **probes()) if s.id == "salary")
    assert step.state == "todo" and "set-comp" in step.command and "--none" in step.command
    private_answers_file({"salary-expectation": "175000"})
    assert next(s for s in onboard.status(starter, **probes()) if s.id == "salary").state == "done"
    private_answers_file({"_no_figure.salary-expectation": "yes"})
    declined = next(s for s in onboard.status(starter, **probes()) if s.id == "salary")
    assert declined.state == "done" and "your choice" in declined.detail


# ---- the session branch and the commit (a guided setup that leaves nothing uncommitted on main) ----

def _step(root, step_id, **kw):
    return next(s for s in onboard.status(root, **probes(**kw)) if s.id == step_id)


def test_on_main_the_session_branch_step_is_todo_with_the_command(starter):
    for branch in ("main", "master", None):
        step = _step(starter, "session-branch", repo_state=onboard.RepoState(branch, (), False, False))
        assert step.state == "todo" and step.command == "uv run jf session start --prefix jobs --topic setup"
    assert _step(starter, "session-branch").state == "done"
    # once setup is saved the step never comes back, whichever branch a later session is on
    assert _step(starter, "session-branch", repo_state=onboard.RepoState("main", (), True, True)).state == "done"


def test_a_folder_that_is_no_checkout_is_unknown_for_both_git_steps(starter):
    assert _step(starter, "session-branch", repo_state=None).state == "unknown"
    assert _step(starter, "committed", repo_state=None).state == "unknown"


def test_uncommitted_starter_files_keep_the_committed_step_open(starter):
    unsaved = onboard.RepoState("jobs/x", ("profile/owner.yaml", "research/companies.yaml"), False, False)
    step = _step(starter, "committed", repo_state=unsaved)
    assert step.state == "todo" and "2 file(s)" in step.detail and step.command == "/jf-start"


def test_committed_but_not_pushed_points_at_the_push(starter):
    step = _step(starter, "committed", repo_state=onboard.RepoState("jobs/x", (), True, False))
    assert step.state == "todo" and "not pushed" in step.detail and step.command == "uv run jf git push"
    assert _step(starter, "committed").state == "done"


def test_a_later_edit_does_not_bring_a_saved_setup_back(starter):
    later_edit = onboard.RepoState("jobs/2026-12-20-find", ("profile/answer-bank.yaml",), True, True)
    assert _step(starter, "committed", repo_state=later_edit).state == "done"


def test_the_real_git_probe_sees_uncommitted_starter_files_and_a_clean_commit(tmp_path):
    import subprocess

    root = tmp_path / "copy"
    init_workspace.scaffold_starter(root, here=False)
    git = ["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"]
    subprocess.run([*git, "init", "-q", "-b", "main"], cwd=root, check=True)
    state = onboard._repo_state(root)
    assert state.branch == "main" and any(path == "profile/owner.yaml" for path in state.unsaved) and not state.committed and not state.pushed
    subprocess.run([*git, "add", "-A"], cwd=root, check=True)
    subprocess.run([*git, "commit", "-q", "-m", "setup"], cwd=root, check=True)
    state = onboard._repo_state(root)
    assert state.unsaved == () and state.committed and not state.pushed
    assert onboard._repo_state(tmp_path) is None  # tmp_path itself is no checkout


def test_a_fresh_untracked_session_branch_after_a_pushed_setup_is_done(tmp_path):
    """jf session start branches with --no-track: the committed step must not ask for a push again, nor flip on a later edit."""
    import subprocess

    remote = tmp_path / "remote.git"
    root = tmp_path / "copy"
    init_workspace.scaffold_starter(root, here=False)
    git = ["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"]
    subprocess.run([*git, "init", "-q", "--bare", "-b", "main", str(remote)], check=True)
    subprocess.run([*git, "init", "-q", "-b", "main"], cwd=root, check=True)
    subprocess.run([*git, "add", "-A"], cwd=root, check=True)
    subprocess.run([*git, "commit", "-q", "-m", "setup"], cwd=root, check=True)
    subprocess.run([*git, "remote", "add", "origin", str(remote)], cwd=root, check=True)
    subprocess.run([*git, "push", "-q", "origin", "main"], cwd=root, check=True)
    subprocess.run([*git, "fetch", "-q", "origin"], cwd=root, check=True)
    subprocess.run([*git, "switch", "-q", "-c", "jobs/2026-12-20-find", "--no-track", "origin/main"], cwd=root, check=True)
    (root / "profile" / "rules.md").write_text("# edited later\n", encoding="utf-8")
    state = onboard._repo_state(root)
    assert state.unsaved == ("profile/rules.md",) and state.committed and state.pushed
    assert _step(root, "committed", repo_state=state).state == "done"
    assert _step(root, "session-branch", repo_state=state).state == "done"


# ---- a bare clone: no profile/ yet ----

def test_a_bare_clone_waits_for_the_starter_without_false_done_or_a_raw_path(tmp_path, private_answers_file):
    private_answers_file(None)
    steps = onboard.status(tmp_path, **probes())
    by_id = {s.id: s for s in steps}
    for step_id in ("bank-core", "salary", "validate", "committed"):
        assert by_id[step_id].state == "todo" and by_id[step_id].detail == "waits for the starter files", step_id
        assert by_id[step_id].command == "uv run jf init --here --starter"
    assert onboard.next_step(steps).id == "starter"
    text = " ".join(f"{s.detail} {s.command}" for s in steps)
    assert str(tmp_path) not in text and "No such file" not in text


def test_a_probe_error_never_carries_this_machines_path(tmp_path, private_answers_file):
    private_answers_file(None)
    init_workspace.scaffold_starter(tmp_path / "copy", here=False)
    root = tmp_path / "copy"
    (root / "profile" / "answer-bank.yaml").write_text("entries: [not a mapping")
    steps = onboard.status(root, **probes())
    assert all(str(root) not in s.detail for s in steps)
