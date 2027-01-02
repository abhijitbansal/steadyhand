"""The runner hook fails closed on an unusable profile/employer.json (final review H4). The settings run it as
`python3 scripts/hooks/runner_bash_guard.py || exit 2`, so a hook that cannot start blocks every call of the run."""
import importlib.util
import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
FILES = ("scripts/hooks/runner_bash_guard.py", "scripts/hooks/runner_find_guard.py", "scripts/hooks/runner_form_plan_guard.py", "scripts/hooks/runner_apply_guard.py", "jobfinder/employer.py", "jobfinder/platforms.py",
         "jobfinder/archetypes.py")
CALL = json.dumps({"tool_name": "Bash", "tool_input": {"command": "uv run jf validate"}})


def _repo_copy(tmp_path: Path, employer_text: str | None) -> Path:
    for rel in FILES:
        (tmp_path / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(REPO / rel, tmp_path / rel)
    if employer_text is not None:
        (tmp_path / "profile").mkdir()
        (tmp_path / "profile" / "employer.json").write_text(employer_text, encoding="utf-8")
    return tmp_path


def _run(repo: Path):
    return subprocess.run([sys.executable, str(repo / FILES[0])], input=CALL, capture_output=True, text=True, timeout=60,
                          env={"PATH": "/usr/bin:/bin", "JF_RUN_KIND": "tailor", "CLAUDE_PROJECT_DIR": str(repo)})


@pytest.mark.parametrize("text", ["{not json", json.dumps({"name": "Vandelay"}), json.dumps([1, 2])])
def test_the_hook_cannot_start_with_an_unusable_employer_file(tmp_path, text):
    done = _run(_repo_copy(tmp_path, text))
    assert done.returncode != 0
    assert "EmployerConfigError" in done.stderr


def _load_hook(repo: Path):
    spec = importlib.util.spec_from_file_location(f"hook_{abs(hash(str(repo)))}", repo / FILES[0])
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _owner(repo: Path, flag: str) -> None:
    (repo / "profile").mkdir(exist_ok=True)
    (repo / "profile" / "owner.yaml").write_text(f"display_name: Jordan Example\nfile_stem: Jordan-Example\ncurrent_employer: {flag}\n", encoding="utf-8")


@pytest.mark.parametrize("flag", ["true", "True", "yes", "'true'", "maybe", "true  # my employer"])
def test_the_hook_knows_the_employer_block_is_required_but_missing(tmp_path, flag):
    """Final review A-F5: with no profile/employer.json the hook blocked no employer address; the owner file says one is required."""
    repo = _repo_copy(tmp_path, None)
    _owner(repo, flag)
    assert _load_hook(repo).EMPLOYER_MISSING is True


@pytest.mark.parametrize("flag", ["false", "False", "no", "off", "null", "false  # not employed"])
def test_the_hook_does_not_need_the_block_when_the_owner_says_there_is_no_employer(tmp_path, flag):
    repo = _repo_copy(tmp_path, None)
    _owner(repo, flag)
    assert _load_hook(repo).EMPLOYER_MISSING is False


@pytest.mark.parametrize("text", [
    "display_name: X\n\"current_employer\": true\n", "display_name: X\n'current_employer': yes\n",
    "  display_name: X\n  current_employer: true\n", "{display_name: X, current_employer: true}\n",
    "{\"display_name\": \"X\", \"current_employer\": true}\n", "current_employer: false\ncurrent_employer: true\n",
])
def test_every_spelling_of_the_flag_that_owner_py_accepts_counts_as_required(tmp_path, text):
    """The first version anchored the key at column 0 and read a quoted, indented or flow-style flag as 'not required' (fail open)."""
    repo = _repo_copy(tmp_path, None)
    (repo / "profile").mkdir()
    (repo / "profile" / "owner.yaml").write_text(text, encoding="utf-8")
    assert _load_hook(repo).EMPLOYER_MISSING is True


@pytest.mark.parametrize("text", [
    "display_name: X\n\"current_employer\": false\n", "  display_name: X\n  current_employer: no\n", "{display_name: X, current_employer: false}\n",
    "{\"display_name\": \"X\", \"current_employer\": false}\n", "display_name: X\n",
])
def test_a_plainly_false_or_absent_flag_in_any_spelling_is_not_required(tmp_path, text):
    repo = _repo_copy(tmp_path, None)
    (repo / "profile").mkdir()
    (repo / "profile" / "owner.yaml").write_text(text, encoding="utf-8")
    assert _load_hook(repo).EMPLOYER_MISSING is False


def test_a_present_employer_file_means_nothing_is_missing(tmp_path):
    repo = _repo_copy(tmp_path, (REPO / "tests" / "fixtures" / "employer" / "vandelay.json").read_text(encoding="utf-8"))
    _owner(repo, "true")
    assert _load_hook(repo).EMPLOYER_MISSING is False


def test_no_owner_file_means_the_block_is_not_required(tmp_path):
    assert _load_hook(_repo_copy(tmp_path, None)).EMPLOYER_MISSING is False


def test_an_unreadable_owner_file_counts_as_required(tmp_path):
    repo = _repo_copy(tmp_path, None)
    (repo / "profile").mkdir()
    (repo / "profile" / "owner.yaml").write_bytes(b"\xff\xfe current_employer: false\n")
    assert _load_hook(repo).EMPLOYER_MISSING is True


def test_the_hook_starts_with_a_valid_or_absent_employer_file(tmp_path):
    fixture = (REPO / "tests" / "fixtures" / "employer" / "vandelay.json").read_text(encoding="utf-8")
    for case, text in (("valid", fixture), ("absent", None)):
        done = _run(_repo_copy(tmp_path / case, text))
        assert "EmployerConfigError" not in done.stderr, case
        assert "Traceback" not in done.stderr, (case, done.stderr[-400:])
