"""Python callers take the file stem, site address, master resume folder and name from profile/owner.yaml (phase 1, Task 2)."""
import shutil
from pathlib import Path

import pytest

from jobfinder import cli, dossier, links, linktokens, store, tailor_guard
from jobfinder.store import TrackerError
from tests import owner_data

FIXTURE = Path(__file__).parent / "fixtures" / "site_tracker"
JOB = "2026-10-01-acme-ai-vp-engineering"
OWNER = """display_name: Jordan Example
file_stem: Jordan-Example
site_url: https://cases.example.com
master_resume_dir: profile/resumes/master-exec
"""


@pytest.fixture()
def root(tmp_path):
    shutil.copytree(FIXTURE, tmp_path / "t")
    return tmp_path / "t"


def set_owner(root: Path, text: str) -> None:
    (root / "profile" / "owner.yaml").write_text(text, encoding="utf-8")


def test_link_pdfs_uses_stem(root):
    job_dir = store.jobs_dir(root) / JOB
    assert links.resume_pdf(root, job_dir).name == "Jordan-Example-Resume-AcmeAI.pdf"
    (job_dir / "Jordan-Example-Resume-AcmeAI.pdf").rename(job_dir / "Other-Person-Resume-AcmeAI.pdf")
    with pytest.raises(TrackerError, match="Jordan-Example-Resume-"):
        links.resume_pdf(root, job_dir)


def test_site_url_from_owner(root):
    assert linktokens.site_url(root) == "https://cases.example.com"
    set_owner(root, OWNER.replace("site_url: https://cases.example.com", "site_url: null"))
    assert linktokens.site_url(root) is None


def test_site_url_none_refuses_link_create(root, capsys):
    set_owner(root, OWNER.replace("site_url: https://cases.example.com", "site_url: null"))
    assert cli.main(["--root", str(root), "link", "create", "--general", "--alias", "Recruiter"]) == 2
    assert "site_url is not set" in capsys.readouterr().err


def test_stand_in_url_follows_site(root):
    assert tailor_guard.stand_in_url(root).startswith("https://cases.example.com/c/")
    set_owner(root, OWNER.replace("site_url: https://cases.example.com", "site_url: null"))
    assert tailor_guard.stand_in_url(root).startswith("https://site.invalid/c/")


def test_master_resume_dir_from_owner(root):
    assert links.master_resume_dir(root) == Path("profile/resumes/master-exec")
    assert links.general_prerequisite_errors(root) == []
    set_owner(root, OWNER.replace("profile/resumes/master-exec", "profile/resumes/master"))
    assert links.general_prerequisite_errors(root) == ["profile/resumes/master/resume.md missing"]


def test_dossier_submitted_uses_name(root):
    rows = dossier.timeline({"applied_on": "2026-10-20", "found": "2026-10-01", "sources": ["greenhouse"]}, claims=3,
                            submitter=dossier.submitter(root))
    assert rows[-1]["text"] == "Reviewed and submitted by Jordan"


def test_missing_owner_file_is_a_clear_error(root):
    (root / "profile" / "owner.yaml").unlink()
    with pytest.raises(TrackerError, match="profile/owner.yaml"):
        links.resume_pdf(root, store.jobs_dir(root) / JOB)


@owner_data.requires_site
def test_site_preview_reads_stem():
    script = (Path(__file__).resolve().parent.parent / "scripts" / "site-preview.sh").read_text(encoding="utf-8")
    assert "Jordan" not in script and "links.pdf_path" in script
