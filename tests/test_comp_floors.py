"""Pay floors live in the private answers file as `_floor_pass` and `_floor_review` (phase 1, Task 4); never in code."""
import os
import re
import subprocess
from pathlib import Path

import pytest

from jobfinder import bank, cli, comp, criteria, hidden_input, private_answers

ROOT = Path(__file__).resolve().parent.parent
FIXTURE_FLOORS = {"_floor_pass": "180000", "_floor_review": "160000"}  # fictional, as in tests/fixtures/floors.answers.yaml


@pytest.fixture()
def floors(private_answers_file):
    return private_answers_file({"salary-expectation": "100000", **FIXTURE_FLOORS})


def test_comp_flag_without_floors_is_unknown(private_answers_file):
    private_answers_file({"salary-expectation": "100000"})
    assert comp.floors() is None
    assert comp.comp_flag(None, 999999) == "unknown"


def test_comp_flag_with_fixture_floors(floors):
    assert comp.floors() == (180000, 160000)
    assert comp.comp_flag(None, 190000) == "pass"
    assert comp.comp_flag(None, 170000) == "review"
    assert comp.comp_flag(None, 100000) == "below-floor"
    assert comp.comp_flag(None, None) == "unknown"


def test_floor_keys_bad_values(private_answers_file):
    private_answers_file({"_floor_pass": "abc", "_floor_review": "160000"})
    with pytest.raises(private_answers.PrivateAnswersError) as info:
        comp.floors()
    assert "_floor_pass" in str(info.value) and "abc" not in str(info.value)


def test_floor_review_above_pass_raises(private_answers_file):
    private_answers_file({"_floor_pass": "160000", "_floor_review": "180000"})
    with pytest.raises(private_answers.PrivateAnswersError, match="_floor_review"):
        comp.floors()


def test_floor_one_key_only_raises(private_answers_file):
    private_answers_file({"_floor_pass": "180000"})
    with pytest.raises(private_answers.PrivateAnswersError, match="_floor_pass.*_floor_review|_floor_review.*_floor_pass"):
        comp.floors()


def test_a_bank_key_may_not_start_with_an_underscore():
    """Final review M4: `_` keys in the private answers file are the floors; a bank entry named `_floor_pass` with comp: true
    would otherwise take the floor as its value."""
    errors = bank.validate_raw({"version": 1, "entries": [
        {"key": "_floor_pass", "question": "Desired salary?", "labels": ["salary"], "value": None, "policy": "always-ask", "comp": True}]})
    assert any("_floor_pass" in e and "underscore" in e for e in errors)


def test_bank_ignores_reserved_keys(floors):
    merged = bank.load_merged(ROOT / "examples" / "workspace")
    assert all(not entry.key.startswith("_") for entry in merged.entries)


def test_floors_set_never_echoes(private_answers_file, monkeypatch, capsys, tmp_path):
    path = private_answers_file({"salary-expectation": "100000"})
    answers = iter(["180000", "160000"])
    monkeypatch.setattr(hidden_input.getpass, "getpass", lambda prompt="": next(answers))
    monkeypatch.setattr(hidden_input.sys.stdin, "isatty", lambda: True, raising=False)  # a person at a terminal
    assert cli.main(["--root", str(tmp_path), "floors", "set"]) == 0
    out = capsys.readouterr()
    assert not re.search(r"\d{5,}", out.out + out.err)
    assert private_answers.load() == {"salary-expectation": "100000", **FIXTURE_FLOORS}
    assert private_answers.SYMBOLIC_PATH in out.out and str(path) not in out.out  # review L12: never the absolute path


def test_floors_set_explains_pass_and_review_in_base_salary_terms(private_answers_file, monkeypatch, capsys, tmp_path):
    """Owner feedback 2026-11-27: the prompts must say these are yearly base salary minimums and how pass differs from review."""
    private_answers_file({"salary-expectation": "100000"})
    prompts: list[str] = []
    answers = iter(["180000", "160000"])

    def fake_getpass(prompt=""):
        prompts.append(prompt)
        return next(answers)

    monkeypatch.setattr(hidden_input.getpass, "getpass", fake_getpass)
    monkeypatch.setattr(hidden_input.sys.stdin, "isatty", lambda: True, raising=False)
    assert cli.main(["--root", str(tmp_path), "floors", "set"]) == 0
    intro = capsys.readouterr().out
    assert "base salary" in intro.lower() and "top of" in intro.lower()
    assert "below-floor" in intro and "review" in intro.lower()
    assert len(prompts) == 2
    assert all("base salary" in p.lower() for p in prompts)
    assert "at or below" in prompts[1].lower()


def test_terminal_refusal_points_to_a_real_terminal_not_the_bang_prefix(monkeypatch):
    """The `!` prefix in Claude Code gives no terminal, so telling the owner to use it cannot work."""
    monkeypatch.setattr(hidden_input.sys.stdin, "isatty", lambda: False, raising=False)
    with pytest.raises(ValueError) as info:
        hidden_input.read_digits("floor: ", command="uv run jf floors set")
    message = str(info.value)
    assert "! uv run" not in message and "your own terminal" in message and "uv run jf floors set" in message


def test_validate_floor_warning_names_your_own_terminal(tmp_path, private_answers_file, monkeypatch):
    from jobfinder import validate

    monkeypatch.delenv("CI", raising=False)
    (tmp_path / "profile").mkdir()
    private_answers_file({"salary-expectation": "100000"})
    warning = next(w for w in validate.validate_warnings(tmp_path) if "floors" in w)
    assert "! uv run" not in warning and "your own terminal" in warning


def test_validate_floor_warning_says_to_keep_the_private_file_prefix_the_workspace_runs_with(tmp_path, private_answers_file, monkeypatch):
    """A demo workspace runs with its own example file; a hint without that prefix would write floors into the person's real file.
    The hint names the variable, never the path."""
    from jobfinder import validate

    monkeypatch.delenv("CI", raising=False)
    (tmp_path / "profile").mkdir()
    private_answers_file({"salary-expectation": "100000"})
    named = os.environ["JF_PRIVATE_ANSWERS"]
    warning = next(w for w in validate.validate_warnings(tmp_path) if "floors" in w)
    assert "uv run jf floors set" in warning and "keep the JF_PRIVATE_ANSWERS prefix" in warning and named not in warning


def test_floors_set_refuses_review_above_pass(private_answers_file, monkeypatch, tmp_path):
    private_answers_file({"salary-expectation": "100000"})
    answers = iter(["160000", "180000"])
    monkeypatch.setattr(hidden_input.getpass, "getpass", lambda prompt="": next(answers))
    monkeypatch.setattr(hidden_input.sys.stdin, "isatty", lambda: True, raising=False)  # a person at a terminal
    assert cli.main(["--root", str(tmp_path), "floors", "set"]) == 2
    assert "_floor_pass" not in private_answers.load()


@pytest.mark.parametrize("typed", ["0180000", "180,000", "abc", "", "-5"])
def test_read_digits_rejects_non_plain_figures(monkeypatch, typed):
    monkeypatch.setattr(hidden_input.getpass, "getpass", lambda prompt="": typed)
    monkeypatch.setattr(hidden_input.sys.stdin, "isatty", lambda: True, raising=False)  # a person at a terminal
    with pytest.raises(ValueError, match="plain digits"):
        hidden_input.read_digits("floor: ")


def _git(root: Path, *args: str) -> None:
    env = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.com", "GIT_COMMITTER_NAME": "t",
           "GIT_COMMITTER_EMAIL": "t@example.com", "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_SYSTEM": os.devnull}
    subprocess.run(["git", "-c", "commit.gpgsign=false", *args], cwd=root, check=True, capture_output=True, env=env)


@pytest.fixture()
def repo(tmp_path):
    """A workspace that is a git checkout: scan reads only committed files with no uncommitted change."""
    _git(tmp_path, "init", "-b", "main")
    (tmp_path / "seed.txt").write_text("seed\n")
    _git(tmp_path, "add", "seed.txt")
    _git(tmp_path, "commit", "-m", "seed")
    return tmp_path


def _commit(repo: Path, name: str, text: str) -> Path:
    path = repo / name
    path.write_text(text)
    _git(repo, "add", name)
    _git(repo, "commit", "-m", f"add {name}")
    return path


def test_floors_scan_finds_forms(floors, repo, capsys):
    hit = _commit(repo, "hit.md", "Pay floor 180,000 and review at 160k.\n")
    clean = _commit(repo, "clean.md", "Nothing here but 42.\n")
    assert cli.main(["--root", str(repo), "floors", "scan", str(hit), str(clean)]) == 1
    out = capsys.readouterr().out
    assert str(hit) in out and str(clean) not in out and "180" not in out
    assert cli.main(["--root", str(repo), "floors", "scan", str(clean)]) == 0


def _refused(repo, capsys, path) -> str:
    """Scan one path; it must exit 2 with a message that names the path and never a number or the file's text."""
    assert cli.main(["--root", str(repo), "floors", "scan", str(path)]) == 2
    out = capsys.readouterr()
    assert out.out == "" and not re.search(r"\d{5,}", out.err) and "floor found" not in out.err
    return out.err


def test_floors_scan_refuses_an_untracked_file(floors, repo, capsys):
    """Review A-F3: a file an agent writes is a yes/no oracle for the floors (bisect with candidate numbers); never scan one."""
    probe = repo / "probe.md"
    probe.write_text("Pay floor 180,000.\n")
    assert str(probe) in _refused(repo, capsys, probe)


def test_floors_scan_refuses_a_tracked_file_with_uncommitted_changes(floors, repo, capsys):
    path = _commit(repo, "doc.md", "Nothing here.\n")
    path.write_text("Pay floor 180,000.\n")  # unstaged edit
    _refused(repo, capsys, path)
    _git(repo, "add", "doc.md")  # staged edit
    _refused(repo, capsys, path)


def test_floors_scan_refuses_a_new_file_that_is_only_staged(floors, repo, capsys):
    path = repo / "staged.md"
    path.write_text("Pay floor 180,000.\n")
    _git(repo, "add", "staged.md")
    _refused(repo, capsys, path)


def test_floors_scan_refuses_a_file_hidden_from_git_status(floors, repo, capsys):
    path = _commit(repo, "doc.md", "Nothing here.\n")
    _git(repo, "update-index", "--assume-unchanged", "doc.md")
    path.write_text("Pay floor 180,000.\n")
    _refused(repo, capsys, path)


def test_floors_scan_refuses_paths_outside_the_workspace_directories_and_links(floors, repo, tmp_path_factory, capsys):
    outside = tmp_path_factory.mktemp("elsewhere") / "x.md"
    outside.write_text("Pay floor 180,000.\n")
    _refused(repo, capsys, outside)
    (repo / "sub").mkdir()
    _refused(repo, capsys, repo / "sub")
    _refused(repo, capsys, repo / "missing.md")
    target = _commit(repo, "real.md", "Pay floor 180,000.\n")
    link = repo / "link.md"
    link.symlink_to(target)
    _git(repo, "add", "link.md")
    _git(repo, "commit", "-m", "link")
    _refused(repo, capsys, link)


def test_floors_scan_refuses_any_path_when_the_workspace_is_not_a_git_checkout(floors, tmp_path, capsys):
    path = tmp_path / "doc.md"
    path.write_text("Nothing.\n")
    _refused(tmp_path, capsys, path)


def test_floors_scan_cannot_bisect_a_floor_with_files_it_writes(floors, repo, capsys):
    """Every probe file is untracked, so the exit code never depends on the floor."""
    codes = set()
    for guess in ("100000", "170000", "180000", "190000"):
        probe = repo / f"probe-{guess}.md"
        probe.write_text(f"Pay {guess}.\n")
        codes.add(cli.main(["--root", str(repo), "floors", "scan", str(probe)]))
        capsys.readouterr()
    assert codes == {2}


def test_criteria_refuses_floor_in_public_copy(floors):
    assert criteria._holds_floor("Never below $180,000.")
    assert criteria._holds_floor("Review band starts at 160k.")
    assert not criteria._holds_floor("Team of 40.")


def test_no_floor_constants_in_code():
    source = (ROOT / "jobfinder" / "comp.py").read_text(encoding="utf-8")
    assert not re.search(r"^FLOOR_(PASS|REVIEW)\s*=", source, re.M)


def test_read_digits_refuses_without_a_terminal(monkeypatch):
    """Final review M3: getpass falls back to stdin without a TTY, so an agent could pipe a figure in; only a person types it."""
    monkeypatch.setattr(hidden_input.sys.stdin, "isatty", lambda: False, raising=False)
    monkeypatch.setattr(hidden_input.getpass, "getpass", lambda prompt="": "180000")
    with pytest.raises(ValueError, match="terminal"):
        hidden_input.read_digits("floor: ")


def test_validate_warns_when_no_floors_are_set_outside_ci(tmp_path, private_answers_file, monkeypatch):
    """Final review H2: with no floors, every flag is unknown and the below-floor gate never fires; say so, by key only."""
    from jobfinder import validate

    monkeypatch.delenv("CI", raising=False)
    (tmp_path / "profile").mkdir()
    private_answers_file({"salary-expectation": "100000"})
    assert any("jf floors set" in w for w in validate.validate_warnings(tmp_path))
    private_answers_file({"salary-expectation": "100000", **FIXTURE_FLOORS})
    assert not any("floors" in w for w in validate.validate_warnings(tmp_path))
    monkeypatch.setenv("CI", "true")
    private_answers_file({"salary-expectation": "100000"})
    assert not any("floors" in w for w in validate.validate_warnings(tmp_path))


def test_an_unusable_floors_file_is_an_error_in_the_candidate_list_not_a_silent_blank(tmp_path, private_answers_file):
    """Final review H3: candidates._derived caught ValueError, so half a floor pair blanked every flag, score and band."""
    from datetime import date

    from jobfinder import candidates
    from tests.test_candidates import scored

    today = date(2026, 10, 26)
    run = candidates.new_run(tmp_path, "free", "cli", today, text="find director roles")
    candidates.ingest(tmp_path, run, [scored(1, pay_text="$170,000 - $190,000")], today)
    private_answers_file({"salary-expectation": "100000", "_floor_pass": "180000"})
    with pytest.raises(private_answers.PrivateAnswersError, match="_floor_review"):
        candidates.list_items(tmp_path, run=run)
