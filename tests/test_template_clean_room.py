"""scripts/template_clean_room.py (phase 3 Task 4, spec 6.5): the exported template, on its own, passes its suites and onboarding."""
import importlib.util
import json
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("template_clean_room", REPO / "scripts" / "template_clean_room.py")
clean_room = importlib.util.module_from_spec(spec)
sys.modules["template_clean_room"] = clean_room  # dataclasses look the module up by name
spec.loader.exec_module(clean_room)


def fake_runner(fail_on: str | None = None, onboard_next: str = "owner"):
    calls = []

    def run(argv, cwd):
        calls.append(" ".join(argv))
        if fail_on and fail_on in " ".join(argv):
            return subprocess.CompletedProcess(argv, 1, "", "boom")
        out = json.dumps({"steps": [], "next": onboard_next}) if "onboard" in argv else ""
        return subprocess.CompletedProcess(argv, 0, out, "")

    run.calls = calls
    return run


CI = """\
jobs:
  test:
    steps:
      - run: uv run pytest -q
      - run: uv run jf guard site/content/story.json site/content/chrome.json
  pages:
    steps:
      - run: uv run jf guard --quiet-terms pages/index.html
"""


def with_ci(tmp_path: Path) -> Path:
    workflows = tmp_path / ".github" / "workflows"
    workflows.mkdir(parents=True)
    (workflows / "ci.yml").write_text(CI, encoding="utf-8")
    return tmp_path


def test_steps_run_in_order_and_pass(tmp_path):
    run = fake_runner()
    results = clean_room.run_steps(with_ci(tmp_path), run=run, with_node=False)
    assert [r.name for r in results] == ["git init", "uv sync", "pytest", "ci guard", "starter", "pytest after starter",
                                         "onboard status", "validate"]
    assert all(r.ok for r in results)
    assert any("init --here --starter" in call for call in run.calls)


def test_pytest_runs_again_after_the_starter_files_exist(tmp_path):
    """CI of a real copy runs `uv run pytest -q` once `/jf-start` has written profile/: tests of the owner's own data must not turn on."""
    run = fake_runner()
    clean_room.run_steps(with_ci(tmp_path), run=run, with_node=False)
    pytests = [i for i, call in enumerate(run.calls) if call == "uv run pytest -q"]
    starter = next(i for i, call in enumerate(run.calls) if "init --here --starter" in call)
    assert len(pytests) == 2 and pytests[0] < starter < pytests[1]


def test_a_failing_pytest_after_the_starter_fails_the_run(tmp_path):
    calls = []

    def run(argv, cwd):
        calls.append(" ".join(argv))
        failing = " ".join(argv) == "uv run pytest -q" and any("init --here --starter" in c for c in calls)
        out = json.dumps({"steps": [], "next": "owner"}) if "onboard" in argv else ""
        return subprocess.CompletedProcess(argv, 1 if failing else 0, out, "54 failed" if failing else "")

    results = clean_room.run_steps(with_ci(tmp_path), run=run, with_node=False)
    assert results[-1].name == "pytest after starter" and not results[-1].ok and results[-1].detail == "54 failed"
    assert [r.name for r in results].count("onboard status") == 0


def test_the_ci_guard_lines_run_as_the_copys_ci_runs_them(tmp_path):
    run = fake_runner()
    clean_room.run_steps(with_ci(tmp_path), run=run, with_node=False)
    assert "uv run jf guard site/content/story.json site/content/chrome.json" in run.calls
    assert "uv run jf guard --quiet-terms pages/index.html" in run.calls


def test_a_copy_without_a_ci_workflow_fails_the_guard_step(tmp_path):
    results = clean_room.run_steps(tmp_path, run=fake_runner(), with_node=False)
    assert results[-1].name == "ci guard" and not results[-1].ok


def test_node_steps_are_added_on_request(tmp_path):
    names = [r.name for r in clean_room.run_steps(with_ci(tmp_path), run=fake_runner(), with_node=True)]
    assert {"local tests", "extension tests", "site tests"} <= set(names)  # the hosted site ships since phase 4


def test_every_ci_shaped_step_runs_before_the_starter_writes_profile(tmp_path):
    """CI runs on a copy with no profile/; the starter creates one, so a step after it cannot see a missing-profile failure."""
    names = [r.name for r in clean_room.run_steps(with_ci(tmp_path), run=fake_runner(), with_node=True)]
    starter = names.index("starter")
    assert all(names.index(step) < starter for step in ("pytest", "ci guard", "local tests", "extension tests", "site tests"))


def test_a_failing_step_stops_the_run_and_fails(tmp_path):
    results = clean_room.run_steps(with_ci(tmp_path), run=fake_runner(fail_on="pytest"), with_node=False)
    assert [r.ok for r in results] == [True, True, False]


def test_onboarding_must_point_at_a_setup_step(tmp_path):
    results = clean_room.run_steps(with_ci(tmp_path), run=fake_runner(onboard_next=None), with_node=False)
    assert not results[-1].ok and results[-1].name == "onboard status"
