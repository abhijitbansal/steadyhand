"""The file stem reaches Node and the site through jf, never through a YAML parser of their own (phase 1, Task 3)."""
import json
import shutil
from pathlib import Path

import pytest

from jobfinder import cli, export, init_workspace, localdata

FIXTURE = Path(__file__).parent / "fixtures" / "site_tracker"


@pytest.fixture()
def root(tmp_path):
    shutil.copytree(FIXTURE, tmp_path / "t")
    return tmp_path / "t"


def test_export_writes_identity_bundle_with_six_keys(root, tmp_path):
    out = tmp_path / "data"
    export.write_bundles(root, out, "2026-11-27T00:00:00+00:00")
    identity = json.loads((out / "identity.json").read_text())
    assert identity == {"display_name": "Jordan Example", "file_stem": "Jordan-Example", "show_credit": True,
                        "contact_email": "jordan@example.com", "website": "https://jordan.example.com",
                        "linkedin": "https://linkedin.com/in/jordan-example"}


def test_identity_bundle_writes_every_key_with_null_for_what_is_unset(root, tmp_path):
    """The site reads the bundle with typeof guards, but a missing key would still break its type check: all six always."""
    (root / "profile" / "owner.yaml").write_text("display_name: Sam Q\nfile_stem: Sam-Q\n", encoding="utf-8")
    out = tmp_path / "data"
    export.write_bundles(root, out, "2026-11-27T00:00:00+00:00")
    identity = json.loads((out / "identity.json").read_text())
    assert identity == {"display_name": "Sam Q", "file_stem": "Sam-Q", "show_credit": True,
                        "contact_email": None, "website": None, "linkedin": None}


def test_export_without_owner_file_refuses(root, tmp_path):
    (root / "profile" / "owner.yaml").unlink()
    with pytest.raises(Exception, match="profile/owner.yaml"):
        export.write_bundles(root, tmp_path / "data", "2026-11-27T00:00:00+00:00")


def test_local_data_carries_owner_name_and_stem(tmp_path):
    ws = tmp_path / "ws"
    init_workspace.scaffold(ws)
    bundle = localdata.build(ws, "2026-11-27T00:00:00+00:00")
    assert bundle["owner"] == {"display_name": "Jordan Example", "file_stem": "Jordan-Example", "archetypes": [],
                               "master_resume_dir": "profile/resumes/master-exec", "contact_email": "jordan@example.com",
                               "website": "https://jordan.example.com", "linkedin": "https://linkedin.com/in/jordan-example"}


def test_the_contact_lines_do_not_trip_the_bank_audit_when_the_email_answer_is_withheld(tmp_path, capsys):
    """The owner's contact email is a public line of the case pages and is usually also the bank's email answer. Setting that
    answer to always-ask must not make `jf local-data` abort on the same address in `owner`."""
    ws = tmp_path / "ws"
    init_workspace.scaffold(ws)
    assert cli.main(["--root", str(ws), "bank", "set", "email", "--policy", "always-ask"]) == 0
    capsys.readouterr()
    assert cli.main(["--root", str(ws), "local-data"]) == 0
    assert json.loads(capsys.readouterr().out)["owner"]["contact_email"] == "jordan@example.com"


def test_local_data_owner_is_null_without_owner_file(tmp_path):
    ws = tmp_path / "ws"
    init_workspace.scaffold(ws)
    (ws / "profile" / "owner.yaml").unlink()
    assert localdata.build(ws, "2026-11-27T00:00:00+00:00")["owner"] is None
