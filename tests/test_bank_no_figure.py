"""`jf bank set-comp --none`: a newcomer records that they have no salary figure (owner decision Q2, 2026-12-16).

The scans that need the figure (`jf bank add|set`, the draft comp scan, `jf local-data`, the commit check) stay fail-closed: they
refuse while the private answers file says nothing about the comp entry. An explicit "no figure" record is an answer, so they
run with nothing to match. The record switches those scans off, so the person types it: like `set-comp` it needs a terminal
(an agent's Bash call and Claude Code's `!` prefix have none) and the typed word `none`. It can never overwrite a figure."""
import stat

import pytest

from jobfinder import bank, cli, comp, comp_scan, hidden_input, init_workspace, onboard, private_answers

FIGURE = "175000"  # fictional
KEY = "salary-expectation"


@pytest.fixture
def ws(tmp_path, private_answers_file):
    root = tmp_path / "copy"
    init_workspace.scaffold_starter(root, here=False)
    private_answers_file(None)  # a new copy has no private answers file yet
    return root


def no_terminal(monkeypatch):
    monkeypatch.setattr(hidden_input.sys.stdin, "isatty", lambda: False, raising=False)


def typing(monkeypatch, *answers):
    queue = iter(answers)
    monkeypatch.setattr(hidden_input.getpass, "getpass", lambda prompt="": next(queue))
    monkeypatch.setattr(hidden_input.sys.stdin, "isatty", lambda: True, raising=False)


def confirm_none(monkeypatch, times=1):
    """The person at a terminal types the word `none` `times` times (once per command)."""
    typing(monkeypatch, *(["none"] * times))


def run(root, *args):
    return cli.main(["--root", str(root), *args])


def test_none_records_the_choice_when_the_person_types_none_and_names_no_number(ws, monkeypatch, capsys):
    confirm_none(monkeypatch)
    assert run(ws, "bank", "set-comp", "--none") == 0
    out = capsys.readouterr()
    assert f"recorded no figure for {KEY} in {private_answers.SYMBOLIC_PATH}" in out.out
    assert private_answers.declined(private_answers.load(), KEY)
    assert stat.S_IMODE(private_answers.path().stat().st_mode) == private_answers.FILE_MODE
    assert FIGURE not in out.out + out.err


def test_none_without_a_terminal_refuses_and_writes_nothing(ws, monkeypatch, capsys):
    no_terminal(monkeypatch)
    assert run(ws, "bank", "set-comp", "--none") == 2
    err = capsys.readouterr().err
    assert "your own terminal window" in err and "uv run jf bank set-comp --none" in err
    assert not private_answers.path().exists()


def test_none_with_any_other_word_refuses_and_writes_nothing(ws, monkeypatch, capsys):
    typing(monkeypatch, "yes", "no", "")
    assert run(ws, "bank", "set-comp", "--none") == 2
    assert "none" in capsys.readouterr().err
    assert not private_answers.path().exists()


def test_none_accepts_the_word_in_any_case_with_spaces_around_it(ws, monkeypatch):
    typing(monkeypatch, "  None ")
    assert run(ws, "bank", "set-comp", "--none") == 0
    assert private_answers.declined(private_answers.load(), KEY)


def test_none_does_not_ask_for_the_word_from_a_pipe(ws, monkeypatch, capsys):
    """An agent can pipe `none` into stdin; without a terminal getpass is never reached, so that does nothing."""
    no_terminal(monkeypatch)
    monkeypatch.setattr(hidden_input.getpass, "getpass", lambda prompt="": pytest.fail("getpass was reached without a terminal"))
    assert run(ws, "bank", "set-comp", "--none") == 2
    assert not private_answers.path().exists()


def test_without_the_record_the_scans_stay_fail_closed(ws):
    assert comp_scan.comp_findings(ws, {"x": "anything"}) == [comp_scan.PRIVATE_MISSING]


def test_with_the_record_the_scans_run_with_nothing_to_match(ws, monkeypatch):
    confirm_none(monkeypatch)
    assert run(ws, "bank", "set-comp", "--none") == 0
    assert comp_scan.comp_findings(ws, {"x": f"we pay {FIGURE}"}) == []


def test_bank_set_refuses_before_and_works_after_the_record(ws, monkeypatch, capsys):
    assert run(ws, "bank", "set", "full-name", "--value", "Jane Doe") == 2
    assert "nothing written" in capsys.readouterr().err
    confirm_none(monkeypatch)
    assert run(ws, "bank", "set-comp", "--none") == 0
    assert run(ws, "bank", "set", "full-name", "--value", "Jane Doe") == 0
    assert "Jane Doe" in (ws / "profile" / "answer-bank.yaml").read_text()


def test_local_data_refuses_before_and_works_after_the_record(ws, monkeypatch, capsys):
    assert run(ws, "local-data") == 2
    capsys.readouterr()
    confirm_none(monkeypatch)
    assert run(ws, "bank", "set-comp", "--none") == 0
    capsys.readouterr()
    assert run(ws, "local-data") == 0


def test_validate_warns_with_the_fix_commands_until_the_choice_is_made(ws, monkeypatch, capsys):
    monkeypatch.delenv("CI", raising=False)
    assert run(ws, "validate") == 0
    warnings = [line for line in capsys.readouterr().out.splitlines() if line.startswith("warning:") and KEY in line]
    assert len(warnings) == 1
    assert "uv run jf bank set-comp" in warnings[0] and "--none" in warnings[0] and "restored" not in warnings[0]
    assert "own terminal window" in warnings[0]
    confirm_none(monkeypatch)
    assert run(ws, "bank", "set-comp", "--none") == 0
    capsys.readouterr()
    assert run(ws, "validate") == 0
    assert not [line for line in capsys.readouterr().out.splitlines() if line.startswith("warning:") and KEY in line]


def test_none_never_overwrites_a_saved_figure(ws, private_answers_file, monkeypatch, capsys):
    path = private_answers_file({KEY: FIGURE, "_floor_pass": "180000"})
    before = path.read_text()
    confirm_none(monkeypatch)
    assert run(ws, "bank", "set-comp", "--none") == 2
    out = capsys.readouterr()
    assert "already" in out.err and FIGURE not in out.out + out.err
    assert path.read_text() == before


def test_none_refuses_an_unusable_file_instead_of_replacing_it(ws, private_answers_file, monkeypatch, capsys):
    path = private_answers_file(None)
    path.parent.mkdir(parents=True)
    path.write_text("not: [valid\n")
    confirm_none(monkeypatch)
    assert run(ws, "bank", "set-comp", "--none") == 2
    assert path.read_text() == "not: [valid\n"


def test_none_refuses_while_the_tracked_bank_still_holds_a_value(ws, monkeypatch, capsys):
    bank_file = ws / "profile" / "answer-bank.yaml"
    text = bank_file.read_text()
    marker = "  - key: salary-expectation\n    question: Salary expectations\n    labels: ['(?:expected |desired )?salary(?: expectations?)?']\n    value: null"
    assert marker in text
    bank_file.write_text(text.replace(marker, marker.replace("value: null", "value: '150000'")))
    confirm_none(monkeypatch)
    assert run(ws, "bank", "set-comp", "--none") == 2
    err = capsys.readouterr().err
    assert "privatize-comp" in err and "150000" not in err
    assert not private_answers.path().exists()


def test_none_twice_changes_nothing(ws, monkeypatch, capsys):
    confirm_none(monkeypatch, times=2)
    assert run(ws, "bank", "set-comp", "--none") == 0
    first = private_answers.path().read_text()
    assert run(ws, "bank", "set-comp", "--none") == 0
    assert private_answers.path().read_text() == first
    assert "already" in capsys.readouterr().out


def test_none_keeps_other_private_keys(ws, private_answers_file, monkeypatch):
    private_answers_file({"_floor_pass": "180000", "_floor_review": "160000"})
    confirm_none(monkeypatch)
    assert run(ws, "bank", "set-comp", "--none") == 0
    held = private_answers.load()
    assert held["_floor_pass"] == "180000" and held["_floor_review"] == "160000" and private_answers.declined(held, KEY)
    assert comp.floors() == (180000, 160000)  # the record is no floor and breaks none


def test_typing_a_figure_later_replaces_the_record_and_turns_the_scans_on(ws, monkeypatch):
    confirm_none(monkeypatch)
    assert run(ws, "bank", "set-comp", "--none") == 0
    typing(monkeypatch, FIGURE, FIGURE)
    assert run(ws, "bank", "set-comp") == 0
    held = private_answers.load()
    assert held[KEY] == FIGURE and not private_answers.declined(held, KEY)
    assert comp_scan.comp_findings(ws, {"x": f"we pay {FIGURE}"}) == ["compensation value found in x"]


def test_a_figure_wins_over_a_stale_record(ws, private_answers_file):
    private_answers_file({KEY: FIGURE, f"{private_answers.DECLINED_PREFIX}{KEY}": "yes"})
    assert comp_scan.comp_findings(ws, {"x": f"we pay {FIGURE}"}) == ["compensation value found in x"]


def test_a_record_for_another_key_does_not_cover_the_comp_entry(ws, private_answers_file):
    private_answers_file({f"{private_answers.DECLINED_PREFIX}other-key": "yes"})
    assert comp_scan.comp_findings(ws, {"x": "anything"}) == [comp_scan.PRIVATE_MISSING]


def test_only_the_word_yes_counts_as_a_record(ws, private_answers_file):
    private_answers_file({f"{private_answers.DECLINED_PREFIX}{KEY}": "no"})
    assert comp_scan.comp_findings(ws, {"x": "anything"}) == [comp_scan.PRIVATE_MISSING]


def test_the_merged_bank_leaves_a_declined_comp_entry_without_a_value(ws, private_answers_file):
    private_answers_file({f"{private_answers.DECLINED_PREFIX}{KEY}": "yes"})
    entry = next(e for e in bank.load_merged(ws).entries if e.key == KEY)
    assert entry.comp and entry.value is None


@pytest.mark.parametrize("message", [
    comp_scan.PRIVATE_MISSING,
    private_answers.MISSING_MESSAGE,
    str(bank._cannot_check()),
    onboard.SALARY_COMMAND,
], ids=["comp_scan", "private_answers", "bank", "onboard"])
def test_every_message_that_names_none_says_the_person_types_it_in_their_own_terminal(message):
    """A refusal an agent reads must not read as a command for the agent to run (review F3)."""
    assert "uv run jf bank set-comp --none" in message and "own terminal window" in message
    assert "the person types" in message


def test_onboarding_salary_step_is_done_by_the_record_and_says_so(ws, monkeypatch):
    def salary():
        return next(s for s in onboard.status(ws, setup=lambda: [], visibility=lambda root: "private") if s.id == "salary")

    assert salary().state == "todo" and "--none" in salary().command
    confirm_none(monkeypatch)
    assert run(ws, "bank", "set-comp", "--none") == 0
    step = salary()
    assert step.state == "done" and "no figure" in step.detail
