"""`jf init --starter`: an empty, valid workspace for a new person (phase 2 Task 5, spec 6.3). No fictional jobs."""
from pathlib import Path

import pytest

from jobfinder import cli, filters, highlights, init_workspace

REPO = Path(__file__).resolve().parent.parent
EXAMPLE_TERMS = ("Jordan", "Vandelay", "Springfield", "Initech", "Globex")


def test_starter_into_new_dir_validates(tmp_path, capsys):
    dest = tmp_path / "copy"
    assert cli.main(["init", "--starter", str(dest)]) == 0
    capsys.readouterr()
    code = cli.main(["--root", str(dest), "validate"])
    out = capsys.readouterr().out
    assert code == 0, out
    assert (dest / "profile" / "application-answers.md").is_file()
    assert (dest / "profile" / "search-criteria.public.md").is_file()
    assert not list((dest / "tracker" / "jobs").glob("*/job.md"))


def test_starter_here_writes_into_the_root(tmp_path, capsys):
    assert cli.main(["--root", str(tmp_path), "init", "--here", "--starter"]) == 0
    assert (tmp_path / "profile" / "owner.yaml").is_file() and (tmp_path / "research" / "companies.yaml").is_file()


@pytest.mark.parametrize("existing", ["profile", "tracker/jobs"])
def test_starter_here_refuses_an_existing_workspace(tmp_path, capsys, existing):
    (tmp_path / existing).mkdir(parents=True)
    marker = tmp_path / existing / "keep.txt"
    marker.write_text("mine")
    assert cli.main(["--root", str(tmp_path), "init", "--here", "--starter"]) == 2
    assert marker.read_text() == "mine"
    assert not (tmp_path / "profile" / "owner.yaml").exists()


def test_here_needs_starter(tmp_path, capsys):
    assert cli.main(["--root", str(tmp_path), "init", "--here"]) == 2


def test_starter_has_no_example_or_owner_terms():
    texts = [p.read_text(encoding="utf-8") for p in (REPO / "examples" / "starter").rglob("*") if p.is_file()]
    for term in EXAMPLE_TERMS:
        assert not any(term in text for text in texts), term


def test_starter_criteria_filters_are_off(tmp_path):
    init_workspace.scaffold_starter(tmp_path / "copy", here=False)
    assert filters.load_rules(tmp_path / "copy") == filters.OFF


def test_demo_init_unchanged(tmp_path, capsys):
    assert cli.main(["init", str(tmp_path / "demo")]) == 0
    assert (tmp_path / "demo" / "examples").exists() is False
    assert list((tmp_path / "demo" / "tracker" / "jobs").glob("*/job.md"))


def test_the_starter_master_resume_opens_with_the_highlights_heading_so_a_tailor_run_can_start_from_it():
    folder = REPO / "examples" / "starter" / "profile" / "resumes" / "master"
    html, md = (folder / "resume.html").read_text(encoding="utf-8"), (folder / "resume.md").read_text(encoding="utf-8")
    assert '<h2 class="highlights">Highlights for {{TARGET_ROLE}}</h2>' in html and "## Highlights for {{TARGET_ROLE}}" in md
    assert "Summary" not in html and "Summary" not in md
    role = "VP Engineering"
    assert highlights.html_findings(html.replace("{{TARGET_ROLE}}", role), role) == []
    assert highlights.markdown_findings(md.replace("{{TARGET_ROLE}}", role), role) == []
