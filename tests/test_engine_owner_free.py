"""No engine file names the owner (phase 1, Task 6): the name, file stem, contact address and site host live only in the owner's
profile/owner.yaml. Paths still being cleaned are in tests/owner_scan_pending.txt, each with the task that removes it."""
from urllib.parse import urlsplit

import pytest
import yaml

from tests import owner_data, owner_scan

OWNER_FILE = owner_scan.REPO / "profile" / "owner.yaml"


def owner_terms() -> list[str]:
    data = yaml.safe_load(OWNER_FILE.read_text(encoding="utf-8"))
    name = data["display_name"]
    terms = [name, *name.split(), data["file_stem"], data.get("contact_email"), data.get("github_handle")]
    if data.get("site_url"):
        terms.append(urlsplit(data["site_url"]).hostname)
    return [t for t in terms if t]


@owner_data.private_repo_only  # a copy has a profile/owner.yaml too once /jf-start ran: its name is no engine leak
@pytest.mark.skipif(not OWNER_FILE.is_file(), reason="no profile/owner.yaml: nothing to scan for (a template copy)")
def test_engine_owner_free():
    assert owner_scan.problems("owner", owner_scan.word_pattern(owner_terms())) == []
