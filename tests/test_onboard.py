"""`jf onboard status`: the ordered, resumable onboarding checklist /jf-start and the Help page read (phase 2 Task 8, spec 6.3).
Read-only and free; every probe failure is a step state, never a traceback."""
import json
import re

import pytest

from datetime import date

from jobfinder import candidates, cli, init_workspace, onboard, setup_cmd

STEP_IDS = ["machine", "repo-private", "starter", "owner", "fact-sheet", "master-resume", "criteria", "companies", "bank-core", "salary",
            "employer", "validate", "first-search"]


def ready_machine():
    return [setup_cmd.Check("uv", "ok", "uv 1"), setup_cmd.Check("port", "fail", "busy")]


def probes(visibility="private", machine=ready_machine):
    return dict(setup=machine, visibility=lambda root: visibility)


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
    assert "next: /jf-start" in capsys.readouterr().out
