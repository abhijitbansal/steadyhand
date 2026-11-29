"""Repo-level guard: the tracked bank and its rendered copy carry no `comp: true` value.

Structure only: nothing here reads or prints a value. The checks are functions over a bank file's text, so the guard is
shown to fire on a bad fixture before it is trusted on the real files (testing rule: a guardrail must be seen failing).
"""
from tests import owner_data
from pathlib import Path

import yaml

from jobfinder import bank, private_answers

REPO_ROOT = Path(__file__).resolve().parent.parent
FICTIONAL = "7391846"


def tracked_comp_values(bank_text: str) -> list[str]:
    """Keys of `comp: true` entries that carry a value in this bank text."""
    entries = yaml.safe_load(bank_text)["entries"]
    return [item["key"] for item in entries if item.get("comp") is True and item.get("value") not in (None, "")]


def rendered_comp_rows(markdown: str, bank_text: str) -> list[str]:
    """The rendered rows of the comp entries."""
    questions = [item["question"] for item in yaml.safe_load(bank_text)["entries"] if item.get("comp") is True]
    return [line for line in markdown.splitlines() if any(line.startswith(f"| {q} |") for q in questions)]


FIXTURE_BANK = f"""\
version: 1
entries:
  - key: salary-number
    question: Salary expectations
    labels: ['salary']
    value: '{FICTIONAL}'
    policy: fill
    comp: true
"""


def test_the_guard_fires_on_a_bank_that_still_holds_a_comp_value():
    assert tracked_comp_values(FIXTURE_BANK) == ["salary-number"]
    assert tracked_comp_values(FIXTURE_BANK.replace(f"'{FICTIONAL}'", "null")) == []


def test_the_guard_fires_on_a_rendered_row_that_is_not_the_placeholder():
    bad = f"| Salary expectations | {FICTIONAL} |\n"
    assert rendered_comp_rows(bad, FIXTURE_BANK) == [bad.rstrip("\n")]
    good = bank.render_markdown(bank.parse_bank(FIXTURE_BANK))
    (row,) = rendered_comp_rows(good, FIXTURE_BANK)
    assert private_answers.SYMBOLIC_PATH in row and FICTIONAL not in row


@owner_data.requires("profile/answer-bank.yaml")
def test_the_tracked_bank_holds_no_comp_value():
    text = (REPO_ROOT / bank.BANK_PATH).read_text(encoding="utf-8")
    assert tracked_comp_values(text) == [], "run `uv run jf bank privatize-comp`"


@owner_data.requires("profile/answer-bank.yaml")
def test_the_rendered_answers_show_the_placeholder_for_every_comp_entry():
    text = (REPO_ROOT / bank.BANK_PATH).read_text(encoding="utf-8")
    rows = rendered_comp_rows((REPO_ROOT / bank.ANSWERS_PATH).read_text(encoding="utf-8"), text)
    assert rows, "the comp question has a row"
    assert all(row.endswith(f"| (kept private: {private_answers.SYMBOLIC_PATH}) |") for row in rows)
