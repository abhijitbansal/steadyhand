"""`jf bank set-comp`: the salary figure, typed by its owner at a terminal into the private answers file (phase 2 Task 6, spec 6.3).
It never echoes, never takes a value on the command line and never writes a tracked file."""
import re

import pytest

from jobfinder import cli, hidden_input, init_workspace, private_answers

FIGURE = "175000"  # fictional


@pytest.fixture
def ws(tmp_path, private_answers_file):
    root = tmp_path / "copy"
    init_workspace.scaffold_starter(root, here=False)
    private_answers_file(None)  # a new copy has no private answers file yet
    return root


def typing(monkeypatch, *answers):
    queue = iter(answers)
    monkeypatch.setattr(hidden_input.getpass, "getpass", lambda prompt="": next(queue))
    monkeypatch.setattr(hidden_input.sys.stdin, "isatty", lambda: True, raising=False)


def test_set_comp_saves_the_figure_privately_and_prints_no_number(ws, monkeypatch, capsys):
    bank_before = (ws / "profile" / "answer-bank.yaml").read_text()
    typing(monkeypatch, FIGURE, FIGURE)
    assert cli.main(["--root", str(ws), "bank", "set-comp"]) == 0
    out = capsys.readouterr()
    assert private_answers.load()["salary-expectation"] == FIGURE
    assert not re.search(r"\d{5,}", out.out + out.err)
    assert f"saved salary-expectation to {private_answers.SYMBOLIC_PATH}" in out.out
    assert (ws / "profile" / "answer-bank.yaml").read_text() == bank_before


def test_set_comp_keeps_other_private_keys(ws, private_answers_file, monkeypatch, capsys):
    private_answers_file({"_floor_pass": "180000", "_floor_review": "160000"})
    typing(monkeypatch, FIGURE, FIGURE)
    assert cli.main(["--root", str(ws), "bank", "set-comp"]) == 0
    assert private_answers.load() == {"_floor_pass": "180000", "_floor_review": "160000", "salary-expectation": FIGURE}


def test_set_comp_refuses_a_mismatch(ws, monkeypatch, capsys):
    typing(monkeypatch, FIGURE, "175001")
    assert cli.main(["--root", str(ws), "bank", "set-comp"]) == 2
    assert "salary-expectation" not in private_answers.load_or_empty()
    assert "did not match" in capsys.readouterr().err


def test_set_comp_refuses_without_a_comp_entry(ws, monkeypatch, capsys):
    path = ws / "profile" / "answer-bank.yaml"
    path.write_text(path.read_text().replace("    comp: true\n", ""))
    typing(monkeypatch, FIGURE, FIGURE)
    assert cli.main(["--root", str(ws), "bank", "set-comp"]) == 2
    assert "comp: true" in capsys.readouterr().err


def test_set_comp_refuses_a_tracked_value(ws, monkeypatch, capsys):
    path = ws / "profile" / "answer-bank.yaml"
    text = path.read_text()
    path.write_text(text.replace("  - key: salary-expectation\n    question: Salary expectations\n    labels: ['(?:expected |desired )?salary(?: expectations?)?']\n    value: null",
                                 "  - key: salary-expectation\n    question: Salary expectations\n    labels: ['(?:expected |desired )?salary(?: expectations?)?']\n    value: '150000'"))
    typing(monkeypatch, FIGURE, FIGURE)
    assert cli.main(["--root", str(ws), "bank", "set-comp"]) == 2
    err = capsys.readouterr().err
    assert "privatize-comp" in err and "150000" not in err


def test_set_comp_refuses_a_figure_another_entry_holds(ws, monkeypatch, capsys):
    path = ws / "profile" / "answer-bank.yaml"
    text = path.read_text()
    path.write_text(text.replace("  - key: phone\n    question: Phone\n    labels: ['(?:your )?(?:mobile |cell )?phone(?: number)?']\n    value: null\n    policy: always-ask",
                                 f"  - key: phone\n    question: Phone\n    labels: ['(?:your )?(?:mobile |cell )?phone(?: number)?']\n    value: '{FIGURE}'\n    policy: fill"))
    typing(monkeypatch, FIGURE, FIGURE)
    assert cli.main(["--root", str(ws), "bank", "set-comp"]) == 2
    out = capsys.readouterr()
    assert "phone" in out.err and FIGURE not in out.out + out.err
    assert "salary-expectation" not in private_answers.load_or_empty()


def test_set_comp_needs_a_terminal(ws, monkeypatch, capsys):
    monkeypatch.setattr(hidden_input.sys.stdin, "isatty", lambda: False, raising=False)
    assert cli.main(["--root", str(ws), "bank", "set-comp"]) == 2
    err = capsys.readouterr().err
    assert "your own terminal" in err and "uv run jf bank set-comp" in err
