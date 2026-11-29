"""Tests that pin this repository's own content (its four archetype names, its answer-bank entries, its resume count, its job
folders) must skip in a user's copy: a user who adds an archetype or edits the starter bank would otherwise fail `uv run pytest`
and the CI `test` job. They carry `owner_data.private_repo_only` (template/overlay/ exists only here)."""
import inspect

import pytest

from tests import owner_data, test_archetypes, test_bank, test_html_safety, test_tailor_guard

PINNED = [
    test_archetypes.test_the_owner_keeps_the_same_four_archetypes,
    test_html_safety.test_the_real_archetype_resumes_with_a_skills_line_of_scheme_words_pass,
    test_html_safety.test_the_real_archetype_and_master_resumes_pass,
    test_tailor_guard.test_there_are_real_claims_files_to_test_with,
    test_tailor_guard.test_at_least_five_real_claims_files_failed_the_old_whole_text_guard,
    *(fn for name, fn in inspect.getmembers(test_bank, inspect.isfunction) if name.startswith("test_committed_")),
]


def _skips_outside_the_private_repo(fn) -> bool:
    return any(mark.name == "skipif" and mark.args == owner_data.private_repo_only.mark.args
               and mark.kwargs == owner_data.private_repo_only.mark.kwargs for mark in getattr(fn, "pytestmark", []))


def test_the_list_is_not_empty_and_covers_the_committed_bank_tests():
    assert len(PINNED) >= 15


@pytest.mark.parametrize("fn", PINNED, ids=lambda fn: fn.__name__)
def test_an_owner_pin_test_skips_in_a_user_copy(fn):
    assert _skips_outside_the_private_repo(fn), f"{fn.__name__} pins this repository's own content: add owner_data.owner_instance(...)"
