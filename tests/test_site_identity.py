"""The hosted site renders the workspace owner's own name, contact links, title and download names from profile/owner.yaml
(phase 4 Task 1). Runs the site's own TypeScript (tests/node/site_who.mts, Node's type stripping) on the identity bundle `jf export`
builds for this workspace's owner, and checks the result against the rule written out here, with no owner value typed into the
test: it holds for any owner, and skips in a copy with no owner file or no Node."""
import json
import re
import shutil
import subprocess
from pathlib import Path
from urllib.parse import urlsplit

import pytest
import yaml

from jobfinder import export, owner
from tests import owner_data

REPO = Path(__file__).resolve().parent.parent
PROBE = REPO / "tests" / "node" / "site_who.mts"
pytestmark = [
    owner_data.requires("site/lib/contact.ts"),
    pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed"),
]


def _rendered(tmp_path: Path, root: Path) -> dict:
    bundle = tmp_path / "identity.json"
    bundle.write_text(json.dumps(export.identity_bundle(owner.load(root))), encoding="utf-8")
    done = subprocess.run(["node", "--no-warnings", "--experimental-strip-types", str(PROBE), str(bundle)], capture_output=True,
                          text=True, check=True, timeout=60)
    return json.loads(done.stdout)


def _slug(text: str) -> str:
    return re.sub(r"-+$", "", re.sub(r"^-+|-+$", "", re.sub(r"[^A-Za-z0-9]+", "-", text)))[:50]


@owner_data.requires("profile/owner.yaml")
def test_the_site_renders_this_workspace_owners_own_identity(tmp_path):
    data = yaml.safe_load((REPO / "profile" / "owner.yaml").read_text(encoding="utf-8"))
    rendered = _rendered(tmp_path, REPO)
    assert rendered["name"] == data["display_name"]
    assert rendered["title"] == f"{data['display_name']} — build"
    expected = []
    if data.get("website"):
        parts = urlsplit(data["website"])
        expected.append({"label": parts.netloc.removeprefix("www.") + parts.path.rstrip("/"), "href": data["website"]})
    if data.get("linkedin"):
        expected.append({"label": "LinkedIn", "href": data["linkedin"]})
    if data.get("contact_email"):
        expected.append({"label": data["contact_email"], "href": f"mailto:{data['contact_email']}"})
    assert rendered["links"] == expected
    stem = data["file_stem"]
    assert rendered["generalResume"] == f"{stem}-Resume.pdf"
    assert rendered["companyResume"] == f"{stem}-Resume-Acme-Corp-VP-Engineering.pdf"
    assert rendered["companyCover"] == f"{stem}-Cover-Letter-Acme-Corp-VP-Engineering.pdf"


def test_the_example_workspace_gives_its_own_fictional_identity(tmp_path):
    rendered = _rendered(tmp_path, REPO / "examples" / "workspace")
    assert rendered["name"] == "Jordan Example" and rendered["generalResume"] == "Jordan-Example-Resume.pdf"
    assert [link["label"] for link in rendered["links"]] == ["jordan.example.com", "LinkedIn", "jordan@example.com"]


def test_a_starter_owner_with_no_contact_lines_has_no_links(tmp_path):
    assert _rendered(tmp_path, REPO / "examples" / "starter")["links"] == []
