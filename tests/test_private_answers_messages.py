"""A missing or unusable private answers file is reported as that, never as "answer bank invalid; run jf bank check"
(which passes, because the tracked bank is fine). Messages name the file symbolically and the fix, never a value."""
import json

import pytest

from jobfinder import bank, candidates_schema, cli, comp_scan, localdata, private_answers

KEY = "salary-number"
FIGURE = "7391846"
BANK_TEXT = """\
version: 1
entries:
  - key: full-name
    question: Full name
    labels: ['name']
    value: Ada Example
    policy: fill
  - key: salary-number
    question: Salary expectations (number)
    labels: ['salary expectations']
    value: null
    policy: fill
    comp: true
    effective_from: 2026-10-19
    note: user-authored
"""
STALE = "answer bank invalid"


@pytest.fixture
def root(tmp_path):
    ws = tmp_path / "ws"
    (ws / "profile").mkdir(parents=True)
    (ws / bank.BANK_PATH).write_text(BANK_TEXT, encoding="utf-8")
    (ws / bank.ANSWERS_PATH).write_text(bank.render_markdown(bank.load_bank(ws)), encoding="utf-8")
    return ws


def break_private_file(where):
    where.write_text(f"{KEY}: [{FIGURE}\n", encoding="utf-8")  # a flow list that never closes: invalid YAML


def maskers(root):
    return [candidates_schema.refusal, localdata.link_masker, localdata.candidate_text_masker, localdata.request_text_masker]


@pytest.mark.parametrize("which", range(4))
def test_a_missing_private_file_is_named_not_called_an_invalid_bank(root, private_answers_file, which):
    private_answers_file(None)
    with pytest.raises(ValueError) as caught:
        maskers(root)[which](root)
    message = str(caught.value)
    assert private_answers.SYMBOLIC_PATH in message and "privatize-comp" in message and STALE not in message


@pytest.mark.parametrize("which", range(4))
def test_an_unusable_private_file_is_named_not_called_an_invalid_bank(root, private_answers_file, which):
    where = private_answers_file(None)
    where.parent.mkdir(parents=True, exist_ok=True)
    break_private_file(where)
    with pytest.raises(ValueError) as caught:
        maskers(root)[which](root)
    message = str(caught.value)
    assert private_answers.SYMBOLIC_PATH in message and STALE not in message and FIGURE not in message


def test_fill_plan_with_an_unusable_private_file_names_it_and_the_fix(root, private_answers_file, tmp_path, capsys):
    where = private_answers_file(None)
    where.parent.mkdir(parents=True, exist_ok=True)
    break_private_file(where)
    fields = tmp_path / "fields.json"
    fields.write_text(json.dumps([{"id": "a", "label": "Full name", "widget": "text"}]), encoding="utf-8")
    code = cli.main(["--root", str(root), "fill-plan", "--fields", str(fields)])
    err = capsys.readouterr().err
    assert code == 2 and private_answers.SYMBOLIC_PATH in err and STALE not in err and FIGURE not in err


def test_fill_plan_still_reports_a_broken_tracked_bank_as_such(root, private_answers_file, tmp_path, capsys):
    private_answers_file({KEY: FIGURE})
    (root / bank.BANK_PATH).write_text("entries: [", encoding="utf-8")
    fields = tmp_path / "fields.json"
    fields.write_text(json.dumps([{"id": "a", "label": "Full name", "widget": "text"}]), encoding="utf-8")
    assert cli.main(["--root", str(root), "fill-plan", "--fields", str(fields)]) == 2
    assert STALE in capsys.readouterr().err


def test_local_data_with_an_unusable_private_file_names_it(root, private_answers_file, capsys):
    where = private_answers_file(None)
    where.parent.mkdir(parents=True, exist_ok=True)
    break_private_file(where)
    assert cli.main(["--root", str(root), "local-data"]) == 2
    err = capsys.readouterr().err
    assert str(where) in err and STALE not in err and FIGURE not in err


def test_the_comp_scan_names_an_unusable_private_file_not_an_unreadable_bank(root, private_answers_file):
    where = private_answers_file(None)
    where.parent.mkdir(parents=True, exist_ok=True)
    break_private_file(where)
    findings = comp_scan.comp_findings(root, {"cover.md": "hello"})
    assert findings == [comp_scan.PRIVATE_UNUSABLE]
    assert private_answers.SYMBOLIC_PATH in findings[0] and FIGURE not in findings[0]
