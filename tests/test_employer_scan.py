"""No engine file names the current employer (phase 1, Task 5): its name, domains and brand words live only in the owner's
profile/employer.json. Paths still being cleaned are in tests/owner_scan_pending.txt, each with the task that removes it."""
import json

import pytest

from tests import owner_data, owner_scan

EMPLOYER_FILE = owner_scan.REPO / "profile" / "employer.json"


def employer_terms() -> list[str]:
    data = json.loads(EMPLOYER_FILE.read_text(encoding="utf-8"))
    return [data["name"], *data["domains"], *data["brand_words"], *data["company_words"]]


@owner_data.private_repo_only  # a copy that blocks its own employer (/jf-start step 10) must not fail on the engine naming that company
@pytest.mark.skipif(not EMPLOYER_FILE.is_file(), reason="no profile/employer.json: nothing to scan for (a template copy)")
def test_no_employer_terms_in_engine():
    pattern = owner_scan.word_pattern(employer_terms())
    assert owner_scan.problems("employer", pattern) == []


def test_the_pending_list_is_well_formed():
    owner_scan.pending("employer")
    owner_scan.pending("owner")
