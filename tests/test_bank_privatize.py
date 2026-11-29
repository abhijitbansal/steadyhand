"""`jf bank privatize-comp`: move the `comp: true` figure out of the tracked bank into the private answers file.

Fictional figure only. Assertions on output check that the figure never prints.
"""
import stat

import pytest

from jobfinder import bank, cli, private_answers

FIGURE = "7391846"
OTHER_FIGURE = "5550123"

BANK_TEXT = """\
# fixture bank
version: 1
entries:
  - key: full-name
    question: Full name
    labels: ['(?:full |legal )?name']
    value: Ada Example
    policy: fill
  # a comment between entries stays
  - key: salary-number
    question: Salary expectations (number required)
    labels: ['salary expectations? \\(number\\)']
    value: '{value}'
    policy: fill
    comp: true
    effective_from: 2026-10-19
    note: user-authored
  - key: email
    question: Email
    labels: ['e-?mail']
    value: ada@example.com
    policy: fill
"""


def make_root(tmp_path, value=FIGURE):
    root = tmp_path / "ws"
    (root / "profile").mkdir(parents=True)
    text = BANK_TEXT.format(value=value) if value is not None else BANK_TEXT.replace("value: '{value}'", "value: null")
    (root / bank.BANK_PATH).write_text(text, encoding="utf-8")
    (root / bank.ANSWERS_PATH).write_text("stale\n", encoding="utf-8")
    return root


def run(root, *args):
    return cli.main(["--root", str(root), "bank", *args])


def tracked(root):
    return (root / bank.BANK_PATH).read_text(encoding="utf-8")


def test_moves_the_figure_to_the_private_file(tmp_path, private_answers_file, capsys):
    where = private_answers_file(None)
    root = make_root(tmp_path)
    before = tracked(root)
    assert run(root, "privatize-comp") == 0
    out = capsys.readouterr()
    assert FIGURE not in out.out + out.err
    assert "salary-number" in out.out and str(where) in out.out
    assert private_answers.load() == {"salary-number": FIGURE}
    assert stat.S_IMODE(where.stat().st_mode) == 0o600
    after = tracked(root)
    assert FIGURE not in after
    comp = bank.load_bank(root).get("salary-number")
    assert comp.comp is True and comp.value is None and comp.policy == "fill" and comp.note == "user-authored"
    # every other entry and the comment between entries are byte for byte what they were
    assert after.split("  - key: salary-number")[0] == before.split("  - key: salary-number")[0]
    assert after.endswith("    value: ada@example.com\n    policy: fill\n")
    markdown = (root / bank.ANSWERS_PATH).read_text(encoding="utf-8")
    assert FIGURE not in markdown and private_answers.SYMBOLIC_PATH in markdown
    assert bank.check_sync(root) == []


def test_already_private_and_equal_only_blanks_the_tracked_value(tmp_path, private_answers_file, capsys):
    private_answers_file({"salary-number": FIGURE})
    root = make_root(tmp_path)
    assert run(root, "privatize-comp") == 0
    assert FIGURE not in capsys.readouterr().out
    assert FIGURE not in tracked(root)
    assert private_answers.load() == {"salary-number": FIGURE}


def test_already_private_and_different_refuses_and_writes_nothing(tmp_path, private_answers_file, capsys):
    where = private_answers_file({"salary-number": OTHER_FIGURE})
    root = make_root(tmp_path)
    before_bank, before_private = tracked(root), where.read_text(encoding="utf-8")
    assert run(root, "privatize-comp") == 2
    err = capsys.readouterr().err
    assert "salary-number" in err and "different" in err and FIGURE not in err and OTHER_FIGURE not in err
    assert tracked(root) == before_bank and where.read_text(encoding="utf-8") == before_private
    assert (root / bank.ANSWERS_PATH).read_text(encoding="utf-8") == "stale\n"


def test_both_blank_and_key_present_reports_already_private(tmp_path, private_answers_file, capsys):
    private_answers_file({"salary-number": FIGURE})
    root = make_root(tmp_path, value=None)
    before = tracked(root)
    assert run(root, "privatize-comp") == 0
    assert "already private: salary-number" in capsys.readouterr().out
    assert tracked(root) == before
    assert (root / bank.ANSWERS_PATH).read_text(encoding="utf-8") == "stale\n"


def test_no_value_anywhere_exits_1_naming_the_path(tmp_path, private_answers_file, capsys):
    where = private_answers_file(None)
    root = make_root(tmp_path, value=None)
    assert run(root, "privatize-comp") == 1
    err = capsys.readouterr().err
    assert "salary-number has no value anywhere" in err and str(where) in err
    assert not where.exists()


@pytest.mark.parametrize("bad", ["100,000", "abc", "１２３４５", "0250000"])
def test_refuses_a_tracked_value_that_is_not_plain_digits(tmp_path, private_answers_file, capsys, bad):
    where = private_answers_file(None)
    root = make_root(tmp_path, value=bad)
    before = tracked(root)
    assert run(root, "privatize-comp") == 2
    assert "plain digits" in capsys.readouterr().err
    assert tracked(root) == before and not where.exists()


def test_a_second_run_changes_nothing(tmp_path, private_answers_file, capsys):
    where = private_answers_file(None)
    root = make_root(tmp_path)
    assert run(root, "privatize-comp") == 0
    first = (tracked(root), where.read_bytes(), (root / bank.ANSWERS_PATH).read_bytes())
    assert run(root, "privatize-comp") == 0
    assert (tracked(root), where.read_bytes(), (root / bank.ANSWERS_PATH).read_bytes()) == first


def test_keeps_other_keys_already_in_the_private_file(tmp_path, private_answers_file):
    where = private_answers_file({"other-key": "keep me"})
    root = make_root(tmp_path)
    assert run(root, "privatize-comp") == 0
    assert private_answers.load() == {"other-key": "keep me", "salary-number": FIGURE}
    assert stat.S_IMODE(where.stat().st_mode) == 0o600


def test_set_and_remove_still_refuse_the_comp_entry(tmp_path, private_answers_file, capsys):
    private_answers_file({"salary-number": FIGURE})
    root = make_root(tmp_path, value=None)
    assert run(root, "set", "salary-number", "--value", "1") == 2
    assert run(root, "remove", "salary-number") == 2
    assert bank.COMP_EDIT_MESSAGE in capsys.readouterr().err


def test_a_bank_without_a_comp_entry_is_reported(tmp_path, private_answers_file, capsys):
    private_answers_file(None)
    root = make_root(tmp_path)
    (root / bank.BANK_PATH).write_text(
        "version: 1\nentries:\n  - key: a\n    question: A\n    labels: ['a']\n    value: x\n    policy: fill\n",
        encoding="utf-8",
    )
    assert run(root, "privatize-comp") == 1
    assert "no comp entry" in capsys.readouterr().err


def test_the_comp_edit_message_points_at_the_private_file_not_the_tracked_bank():
    assert private_answers.SYMBOLIC_PATH in bank.COMP_EDIT_MESSAGE
    assert "privatize-comp" in bank.COMP_EDIT_MESSAGE
    assert "edited in profile/answer-bank.yaml" not in bank.COMP_EDIT_MESSAGE
