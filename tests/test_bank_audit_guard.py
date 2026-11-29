"""W4 fix wave: `jf bank add|set` refuse what would take `jf local-data` down, and a few write-path gaps.

Synthetic workspace (`jf init`): the comp figure is 100000 and every example job is in "Remote - US".
"""
import json

import pytest

from jobfinder import bank, cli, init_workspace, localdata

COMP = "100000"
GENERATED_AT = "2026-10-26T12:00:00+00:00"


@pytest.fixture
def ws(tmp_path):
    dest = tmp_path / "ws"
    init_workspace.scaffold(dest)
    return dest


@pytest.fixture
def run(ws, capsys):
    def _run(*args):
        code = cli.main(["--root", str(ws), "bank", *args])
        captured = capsys.readouterr()
        return code, captured.out, captured.err
    return _run


@pytest.fixture
def local_data_code(ws, capsys):
    def _code():
        code = cli.main(["--root", str(ws), "local-data"])
        capsys.readouterr()
        return code
    return _code


def _text(ws):
    return (ws / "profile" / "answer-bank.yaml").read_text(encoding="utf-8")


def _answers(ws):
    return (ws / "profile" / "application-answers.md").read_bytes()


# --- F1: a withheld value that would trip the audit on the current tracker is refused ---

def test_add_refuses_a_withheld_value_that_appears_in_a_job_location(ws, run, local_data_code):
    before, rendered = _text(ws), _answers(ws)
    code, out, err = run("add", "--key", "work-location", "--label-text", "Work location", "--policy", "always-ask", "--value", "Remote")
    assert code == 2
    assert "location" in err and "choose other wording or policy fill" in err
    assert "Remote" not in out + err
    assert _text(ws) == before and _answers(ws) == rendered
    assert local_data_code() == 0


@pytest.mark.parametrize("policy", ["always-ask", "never-fill"])
def test_set_refuses_a_value_or_a_policy_move_that_would_collide(ws, run, local_data_code, policy):
    assert run("set", "phone", "--value", "Remote")[0] == 0  # policy fill: only the comp figure is audited
    assert local_data_code() == 0
    before, rendered = _text(ws), _answers(ws)
    code, out, err = run("set", "phone", "--policy", policy)  # moving an entry that has a value
    assert code == 2 and "location" in err and "Remote" not in out + err
    assert _text(ws) == before and _answers(ws) == rendered
    code, out, err = run("set", "email", "--policy", policy, "--value", "Remote")  # value and policy together
    assert code == 2 and "Remote" not in out + err
    assert _text(ws) == before
    assert local_data_code() == 0


def test_set_a_value_on_an_already_withheld_entry_is_checked_too(ws, run, local_data_code):
    assert run("set", "email", "--policy", "always-ask")[0] == 0
    before = _text(ws)
    code, _, err = run("set", "email", "--value", "Remote")
    assert code == 2 and "location" in err
    assert _text(ws) == before and local_data_code() == 0


def test_a_withheld_value_that_does_not_collide_is_accepted(ws, run, local_data_code):
    assert run("add", "--key", "pronouns", "--label-text", "Pronouns", "--policy", "always-ask", "--value", "they/them")[0] == 0
    assert run("add", "--key", "nick", "--label-text", "Nickname", "--policy", "never-fill", "--value", "No")[0] == 0  # under the literal minimum
    assert run("add", "--key", "where", "--label-text", "Where", "--policy", "fill", "--value", "Remote")[0] == 0  # fill is not a withheld policy
    assert local_data_code() == 0


def test_the_audit_itself_still_aborts_on_a_hand_edited_collision(ws, local_data_code):
    path = ws / "profile" / "answer-bank.yaml"
    path.write_text(_text(ws).replace("value: 555-0100\n    policy: fill", "value: Remote\n    policy: always-ask"), encoding="utf-8")
    assert local_data_code() == 2  # fail-closed, not masking


# --- F2: the key and the derived question are audited ---

@pytest.mark.parametrize("key", [COMP, "100k", f"{COMP}-x"])
def test_add_refuses_a_key_that_holds_the_comp_figure(ws, run, local_data_code, key):
    before = _text(ws)
    code, out, err = run("add", "--key", key, "--label-text", "Zork")
    assert code == 2 and "--key" in err and COMP not in out + err
    assert _text(ws) == before
    assert local_data_code() == 0


def test_add_refuses_a_question_derived_from_a_key(ws, run, local_data_code):
    before = _text(ws)
    # "100-000" is not the figure, but the derived default question "100 000" is
    code, out, err = run("add", "--key", "100-000", "--label-text", "Zork", "--policy", "always-ask")
    assert code == 2 and "--question" in err and COMP not in out + err
    assert _text(ws) == before and local_data_code() == 0


# --- F3: labels and questions are checked against every spelling of the comp figure ---

SPELLINGS = ["100 thousand", "0100000", "1e5", "100.000", "0.1 million"]


@pytest.mark.parametrize("text", SPELLINGS)
@pytest.mark.parametrize("flag", ["--label-text", "--label", "--question"])
def test_labels_and_questions_refuse_the_other_spellings_of_the_figure(ws, run, flag, text):
    before = _text(ws)
    code, out, err = run("set", "phone", flag, text)
    assert code == 2 and flag in err and text not in out + err
    assert _text(ws) == before


def test_ordinary_labels_still_pass(run):
    assert run("set", "phone", "--label-text", "Phone 123", "--question", "Room 42")[0] == 0


# --- F4: leading zeros are masked and audited like the figure itself ---

@pytest.mark.parametrize("text", ["0100000", "00100000", "0100,000", "100000"])
def test_literal_patterns_accept_leading_zeros(text):
    assert any(p.search(text) for p in localdata._literal_patterns(COMP))


@pytest.mark.parametrize("text", ["0120000", "1000000", "01000000", "10100000"])
def test_literal_patterns_leave_other_numbers_alone(text):
    assert not any(p.search(text) for p in localdata._literal_patterns(COMP))


def test_the_audit_aborts_on_a_leading_zero_figure_in_a_job_location(ws):
    bundle = localdata.build(ws, GENERATED_AT)
    bundle["jobs"][0]["location"] = "0100000"
    with pytest.raises(localdata.LocalDataError):
        localdata.assert_clean(bundle, ws)


# --- F5: add keeps the file's own indent ---

ZERO_INDENT = """version: 1
entries:
- key: full-name
  question: Full name
  labels: ['(?:full |legal |your )?name']
  value: Jordan Example
  policy: fill
- key: salary-expectation
  question: Salary expectations
  labels: ['(?:expected |desired )?salary(?: expectations?)?']
  value: '100000'
  policy: always-ask
  comp: true
"""


def test_add_uses_the_indent_of_the_existing_entries(ws, run):
    (ws / "profile" / "answer-bank.yaml").write_text(ZERO_INDENT, encoding="utf-8")
    assert run("render")[0] == 0
    code, _, err = run("add", "--key", "zz", "--label-text", "Zork", "--policy", "always-ask")
    assert code == 0, err
    assert _text(ws).startswith(ZERO_INDENT) and "\n- key: zz\n" in _text(ws)
    assert [e.key for e in bank.load_bank(ws).entries] == ["full-name", "salary-expectation", "zz"]
    assert run("check")[0] == 0


def test_add_still_uses_two_spaces_on_the_example_layout(ws, run):
    assert run("add", "--key", "zz", "--label-text", "Zork", "--policy", "always-ask")[0] == 0
    assert "\n  - key: zz\n" in _text(ws)


# --- F6: set drops `preauthorised` when the policy leaves fill-if-preauthorised ---

def test_set_drops_preauthorised_when_the_policy_moves_away(ws, run):
    assert "preauthorised: true" in _text(ws)
    assert run("set", "privacy-notice-ack", "--question", "Privacy ack")[0] == 0
    assert "preauthorised: true" in _text(ws)  # a change that keeps the policy keeps the flag
    assert run("set", "privacy-notice-ack", "--policy", "fill")[0] == 0
    entry = bank.load_bank(ws).get("privacy-notice-ack")
    assert entry.policy == "fill" and entry.preauthorised is False
    assert "preauthorised" not in json.dumps(_text(ws).split("privacy-notice-ack", 1)[1].split("- key:")[0])
