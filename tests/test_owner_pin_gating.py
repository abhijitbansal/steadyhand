"""Tests that pin this repository's own content (its archetype resumes, its answer-bank entries, its resume count, its job
folders) must skip in a user's copy: a user who adds an archetype or edits the starter bank would otherwise fail `uv run pytest`
and the CI `test` job. They carry `owner_data.private_repo_only` (template/overlay/ exists only here)."""
import inspect

import pytest

from tests import (owner_data, test_bank, test_bank_greenhouse_labels, test_doc_lint, test_employer_scan,
                   test_engine_owner_free, test_html_safety, test_init, test_tailor_guard)

# Tests of the OWNER's real data or name: a newcomer's copy has a profile/ too once /jf-start has run (the starter's, then their
# own), so `profile/` existing says nothing. They run only where template/overlay/ exists (this repository).
PINNED = [
    test_engine_owner_free.test_engine_owner_free,
    test_employer_scan.test_no_employer_terms_in_engine,
    test_init.test_example_workspace_has_no_owner_identity,
    test_doc_lint.test_real_tree_has_no_doc_problems,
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
    assert len(PINNED) >= 18


def test_the_tripwire_fires_when_the_owners_marker_exists_without_the_overlay(tmp_path):
    (tmp_path / ".github" / "workflows").mkdir(parents=True)
    (tmp_path / owner_data.OWNER_ONLY_MARKER).write_text("name: auto-merge\n", encoding="utf-8")
    assert owner_data.overlay_missing_in_owner_repo(tmp_path)
    (tmp_path / "template" / "overlay").mkdir(parents=True)
    assert not owner_data.overlay_missing_in_owner_repo(tmp_path)


def test_the_tripwire_stays_quiet_in_a_copy_that_has_no_owner_marker(tmp_path):
    assert not owner_data.overlay_missing_in_owner_repo(tmp_path)


def test_the_owner_marker_never_ships():
    """The tripwire keys on a file that exists only in the owner's repository: it must stay excluded in template/manifest.yaml."""
    import yaml
    manifest = yaml.safe_load((owner_data.REPO / "template" / "manifest.yaml").read_text(encoding="utf-8"))
    assert owner_data.OWNER_ONLY_MARKER in manifest["exclude"]
    assert owner_data.OWNER_ONLY_MARKER not in manifest["include"]


def test_owner_only_tests_cannot_silently_skip_in_the_owners_repository():
    """The owner's pin tests skip when template/overlay/ is absent. Where the owner-only marker file exists (this repository),
    a moved or deleted overlay would turn every one of them into a silent skip, so it fails here instead (review F13)."""
    assert not owner_data.overlay_missing_in_owner_repo(owner_data.REPO), \
        "template/overlay/ is missing but the owner-only marker exists: the owner pin tests would all skip"


def test_the_owners_greenhouse_bank_is_only_a_test_param_in_the_private_repository():
    """The `owner` param loads profile/answer-bank.yaml and expects the original owner's entries; a copy's bank is its own."""
    assert ("owner" in test_bank_greenhouse_labels.BANKS) == owner_data.HAS_OVERLAY


@pytest.mark.parametrize("fn", PINNED, ids=lambda fn: fn.__name__)
def test_an_owner_pin_test_skips_in_a_user_copy(fn):
    assert _skips_outside_the_private_repo(fn), f"{fn.__name__} pins this repository's own content: add owner_data.owner_instance(...)"
