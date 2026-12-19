"""`consent_labels.is_withheld_label`: a Python copy of `local/lib/bank-add-labels.ts` `isProtectedLabel`, pinned to the same table.

`tests/fixtures/bank-add-labels.json` already drives the manager (`local/lib/ext-bank-add.test.ts`) and the panel
(`extension/test/bank-save-labels.test.js`); this test makes `jf form-plan check` a third reader of it, so none can drift.
"""
import json
from pathlib import Path

import pytest

from jobfinder import consent_labels

TABLE = json.loads((Path(__file__).parent / "fixtures" / "bank-add-labels.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("label", TABLE["refuse"])
def test_a_refused_label_is_withheld(label):
    assert consent_labels.is_withheld_label(label), label


@pytest.mark.parametrize("label", TABLE["allow"])
def test_an_allowed_label_is_not_withheld(label):
    assert not consent_labels.is_withheld_label(label), label


def test_the_table_has_both_kinds_of_case():
    assert len(TABLE["refuse"]) > 50 and len(TABLE["allow"]) > 10


def test_matching_is_case_blind_for_words_but_not_for_the_capital_only_sin():
    assert consent_labels.is_withheld_label("SOCIAL SECURITY NUMBER")
    assert consent_labels.is_withheld_label("SIN")
    assert not consent_labels.is_withheld_label("sin")


def test_the_withheld_marker_itself_is_not_judged_here():
    # a `[withheld]` label is treated as the applicant's by formplan_check, not by the word list
    assert not consent_labels.is_withheld_label("[withheld]")
