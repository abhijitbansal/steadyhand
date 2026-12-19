"""`jf draft-preview`: renders a draft for review before Approve. It writes only where it is told, never in the job folder."""
import json
import shutil
from pathlib import Path

import pytest
import yaml

from jobfinder import bank, cli, frontmatter, init_workspace, render, store, tailor_guard

FIXTURE = Path(__file__).parent / "fixtures" / "site_tracker"
JOB = "2026-10-01-acme-ai-vp-engineering"
PLACEHOLDER = "{{CASE_LINK}}"


@pytest.fixture(autouse=True)
def fake_render(monkeypatch):
    """Stands in for headless Chrome: the 'PDF' holds the page text, so a test can see what was rendered and how."""

    def fake(html, pdf, chrome=None, **options):
        fake.options = options
        pdf.write_bytes(b"%PDF-1.4\n" + html.read_bytes())

    monkeypatch.setattr(render, "html_to_pdf", fake)
    return fake


@pytest.fixture
def root(tmp_path):
    shutil.copytree(FIXTURE, tmp_path / "t")
    ws = tmp_path / "t"
    job = ws / "tracker" / "jobs" / JOB
    meta = frontmatter.read(job / "job.md")
    meta.meta.update(status="pursue", applied_on=None, apply_method=None)
    frontmatter.write(job / "job.md", meta)
    (job / "resume.html").write_text(f"<html><body><h1>Jordan Example</h1><p>Case study: {PLACEHOLDER}</p></body></html>\n")
    (job / "resume.md").write_text(f"# Jordan Example\n\n- Built a team from zero to 12.\n\nCase study: {PLACEHOLDER}\n")
    (job / "cover.md").write_text(f"Dear Acme AI team,\n\nI built a team <from> zero to 12.\n\nJordan Example\n{PLACEHOLDER}\n")
    (job / "link-intro.txt").write_text("Acme AI builds agents for enterprises.\n")
    donor = tmp_path / "donor"
    init_workspace.scaffold(donor)  # the example bank, whose `comp: true` entry holds the literal 100000
    for name in ("answer-bank.yaml", "application-answers.md"):
        shutil.copy(donor / "profile" / name, ws / "profile" / name)
    assert any(e.comp for e in bank.load_bank(ws).entries)
    return ws


def job_dir(root):
    return root / "tracker" / "jobs" / JOB


def preview(root, doc, *extra):
    return cli.main(["--root", str(root), "draft-preview", JOB, "--doc", doc, *extra])


def test_the_resume_draft_renders_locked_down_with_the_stand_in_link(root, tmp_path, fake_render):
    out = tmp_path / "resume.pdf"
    assert preview(root, "resume", "--out", str(out)) == 0
    body = out.read_text()
    assert PLACEHOLDER not in body and tailor_guard.stand_in_url(root) in body
    assert fake_render.options.get("locked_down") is True


def test_the_cover_draft_renders_escaped_with_the_stand_in_link(root, tmp_path):
    out = tmp_path / "cover.pdf"
    assert preview(root, "cover", "--out", str(out)) == 0
    body = out.read_text()
    assert PLACEHOLDER not in body and tailor_guard.stand_in_url(root) in body
    assert "&lt;from&gt;" in body and "<from>" not in body


def test_a_preview_changes_nothing_in_the_job_folder(root, tmp_path):
    before = {p.name: p.read_bytes() for p in job_dir(root).iterdir() if p.is_file()}
    assert preview(root, "resume", "--out", str(tmp_path / "a.pdf")) == 0
    assert preview(root, "cover", "--out", str(tmp_path / "b.pdf")) == 0
    assert preview(root, "case") == 0
    assert {p.name: p.read_bytes() for p in job_dir(root).iterdir() if p.is_file()} == before
    assert store.read_job(job_dir(root)).meta["status"] == "pursue"


def test_out_inside_the_tracker_is_refused(root, capsys):
    assert preview(root, "resume", "--out", str(job_dir(root) / "Jordan-Example-Resume-X.pdf")) == 2
    assert not (job_dir(root) / "Jordan-Example-Resume-X.pdf").exists()
    assert "tracker" in capsys.readouterr().err


def test_out_that_is_not_a_pdf_is_refused(root, tmp_path):
    assert preview(root, "resume", "--out", str(tmp_path / "a.html")) == 2


def test_a_pdf_doc_needs_out_and_case_refuses_it(root, tmp_path):
    assert preview(root, "resume") == 2
    assert preview(root, "case", "--out", str(tmp_path / "a.pdf")) == 2


def test_a_missing_draft_file_is_an_error(root, tmp_path, capsys):
    (job_dir(root) / "cover.md").unlink()
    assert preview(root, "cover", "--out", str(tmp_path / "a.pdf")) == 2
    assert "cover.md" in capsys.readouterr().err


@pytest.mark.parametrize("status", ["found", "scored", "applied"])
def test_a_job_with_no_open_draft_is_refused(root, tmp_path, status):
    meta = frontmatter.read(job_dir(root) / "job.md")
    meta.meta["status"] = status
    frontmatter.write(job_dir(root) / "job.md", meta)
    assert preview(root, "resume", "--out", str(tmp_path / "a.pdf")) == 2


def test_a_refused_render_is_an_error_with_no_pdf(root, tmp_path, monkeypatch, capsys):
    def refuse(html, pdf, chrome=None, **options):
        raise render.RenderRefused("the page would fetch something")

    monkeypatch.setattr(render, "html_to_pdf", refuse)
    out = tmp_path / "a.pdf"
    assert preview(root, "resume", "--out", str(out)) == 2
    assert not out.exists() and "would fetch" in capsys.readouterr().err


def test_the_case_view_is_what_the_case_page_needs(root, capsys):
    assert preview(root, "case") == 0
    view = json.loads(capsys.readouterr().out)
    assert view["company"] == "Acme AI"
    assert view["intro"] == "Acme AI builds agents for enterprises."
    assert view["why"] and view["fit"][0]["need"] and view["fit"][0]["evidence"]
    assert view["timeline"] and view["appliedMonth"]
    assert view["resume"] and view["cover"]
    assert PLACEHOLDER not in json.dumps(view)


def test_the_case_view_says_whether_the_system_rows_show(root, capsys):
    assert preview(root, "case") == 0
    assert json.loads(capsys.readouterr().out)["showSystem"] is True
    path = job_dir(root) / "case.yaml"
    path.write_text(path.read_text() + "show_system: false\n")
    assert preview(root, "case") == 0
    assert json.loads(capsys.readouterr().out)["showSystem"] is False


def test_the_case_view_carries_the_highlights_bullets(root, capsys):
    resume = job_dir(root) / "resume.md"
    resume.write_text("# Jordan Example\n\n## Highlights for VP Engineering\n\n- Built a team from zero to 12. (Vandelay)\n\n## Experience\n\n- Built a team from zero to 12.\n")
    assert preview(root, "case") == 0
    assert json.loads(capsys.readouterr().out)["highlights"] == ["Built a team from zero to 12. (Vandelay)"]


def test_case_yaml_highlights_win_in_the_case_view(root, capsys):
    resume = job_dir(root) / "resume.md"
    resume.write_text("# Jordan Example\n\n## Highlights for VP Engineering\n\n- Built a team from zero to 12. (Vandelay)\n\n## Experience\n\n- Built a team from zero to 12.\n")
    items = [
        {"text": "Grew a team from zero to 12 (Vandelay)", "source": "started from nothing → built team to 12"},
        {"text": "AI harness used by 300+ people (Vandelay)", "source": "now used by 300+ people"},
        {"text": "Swapped bought software for in-house tools (Vandelay)", "source": "replacing bought software with in-house tools"},
        {"text": "Saved $2M+ with in-house tools (Vandelay)", "source": "$2M+ from replacing bought software"},
    ]
    case_yaml = job_dir(root) / "case.yaml"
    case_yaml.write_text(case_yaml.read_text() + yaml.safe_dump({"highlights": items}, allow_unicode=True))
    assert preview(root, "case") == 0
    assert json.loads(capsys.readouterr().out)["highlights"] == [i["text"] for i in items]


def test_a_guarded_term_in_a_case_yaml_highlight_stops_the_case_view(root, capsys):
    (root / "profile" / "confidential-terms.txt").write_text("zebrawidget\n")
    items = [{"text": "Shipped zebrawidget to 27 teams (Vandelay)", "source": "started from nothing → built team to 12"}] * 4
    case_yaml = job_dir(root) / "case.yaml"
    case_yaml.write_text(case_yaml.read_text() + yaml.safe_dump({"highlights": items}, allow_unicode=True))
    assert preview(root, "case") == 2
    err = capsys.readouterr().err
    assert "highlights[0].text" in err and "confidential term" in err


def test_the_case_view_has_an_empty_highlights_list_without_the_heading(root, capsys):
    assert preview(root, "case") == 0
    assert json.loads(capsys.readouterr().out)["highlights"] == []


def test_the_case_view_keeps_the_guards_of_the_real_page(root, capsys):
    resume = job_dir(root) / "resume.md"
    (root / "profile" / "confidential-terms.txt").write_text("zebrawidget\n")
    resume.write_text(resume.read_text() + "\n- We shipped zebrawidget.\n")
    assert preview(root, "case") == 2
    err = capsys.readouterr().err
    assert "confidential term" in err and "zebrawidget" not in err


@pytest.mark.parametrize("name", ["cover.md", "resume.html", "resume.md", "case.yaml", "link-intro.txt"])
@pytest.mark.parametrize("doc", ["resume", "cover", "case"])
def test_a_symlinked_draft_file_is_never_read(root, tmp_path, capsys, name, doc):
    secret = tmp_path / "secret.txt"
    secret.write_text("secret-marker-text")
    (job_dir(root) / name).unlink()
    (job_dir(root) / name).symlink_to(secret)
    out = tmp_path / "out.pdf"
    args = [] if doc == "case" else ["--out", str(out)]
    assert preview(root, doc, *args) == 2
    captured = capsys.readouterr()
    assert "symbolic link" in captured.err and "secret-marker-text" not in captured.out + captured.err
    assert not out.exists()


def test_out_anywhere_in_the_workspace_is_refused(root):
    target = root / "profile" / "resume.pdf"
    target.write_text("master")
    assert preview(root, "resume", "--out", str(target)) == 2
    assert target.read_text() == "master"


def test_out_in_another_letter_case_is_still_refused(root, tmp_path):
    shouting = str(job_dir(root) / "A.pdf").replace("/tracker/", "/TRACKER/")
    assert preview(root, "resume", "--out", shouting) == 2


def test_a_refused_render_leaves_an_existing_out_file_alone(root, tmp_path, monkeypatch):
    def refuse(html, pdf, chrome=None, **options):
        pdf.unlink(missing_ok=True)
        raise render.RenderRefused("no")

    monkeypatch.setattr(render, "html_to_pdf", refuse)
    out = tmp_path / "a.pdf"
    out.write_text("earlier")
    assert preview(root, "resume", "--out", str(out)) == 2
    assert out.read_text() == "earlier"


@pytest.mark.parametrize("args", [("resume",), ("cover",), ("case",)])
def test_the_comp_figure_in_any_draft_refuses_the_preview_without_echoing_it(root, tmp_path, capsys, args):
    (job_dir(root) / "claims.md").write_text("I expect 100000.\n")
    extra = [] if args[0] == "case" else ["--out", str(tmp_path / "a.pdf")]
    assert preview(root, args[0], *extra) == 2
    captured = capsys.readouterr()
    assert "100000" not in captured.out + captured.err


def test_the_case_view_runs_what_a_link_needs(root, capsys):
    (job_dir(root) / "case.yaml").write_text("why: too short\nfit: []\n")
    assert preview(root, "case") == 2
    assert "fit needs" in capsys.readouterr().err


def test_a_guard_hit_in_the_intro_refuses_the_case_view(root, capsys):
    (root / "profile" / "confidential-terms.txt").write_text("zebrawidget\n")
    (job_dir(root) / "link-intro.txt").write_text("We shipped zebrawidget.\n")
    assert preview(root, "case") == 2
    err = capsys.readouterr().err
    assert "link-intro.txt" in err and "zebrawidget" not in err


@pytest.mark.parametrize("present", [True, False])
def test_a_blank_or_missing_intro_is_an_empty_intro(root, capsys, present):
    intro = job_dir(root) / "link-intro.txt"
    intro.write_text("\n") if present else intro.unlink()
    assert preview(root, "case") == 0
    assert json.loads(capsys.readouterr().out)["intro"] == ""



def test_with_the_site_off_the_preview_shows_no_link(root, tmp_path):
    """Phase 4 Task 4: the preview shows what Approve will produce: with site_url: null the placeholder and its label go."""
    path = root / "profile" / "owner.yaml"
    text = path.read_text()
    path.write_text("\n".join(line for line in text.splitlines() if not line.startswith("site_url:")) + "\nsite_url: null\n")
    out = tmp_path / "resume.pdf"
    assert preview(root, "resume", "--out", str(out)) == 0
    body = out.read_text()
    assert PLACEHOLDER not in body and tailor_guard.STAND_IN_HOST not in body and "Case study" not in body


def _site_off(root):
    path = root / "profile" / "owner.yaml"
    text = path.read_text()
    path.write_text("\n".join(line for line in text.splitlines() if not line.startswith("site_url:")) + "\nsite_url: null\n")


def test_with_the_site_off_the_resume_and_cover_preview_need_no_case_yaml(root, tmp_path):
    _site_off(root)
    (job_dir(root) / "case.yaml").unlink(missing_ok=True)
    (job_dir(root) / "link-intro.txt").unlink(missing_ok=True)
    for doc in ("resume", "cover"):
        out = tmp_path / f"{doc}.pdf"
        assert preview(root, doc, "--out", str(out)) == 0
        assert PLACEHOLDER not in out.read_text() and "Case study" not in out.read_text()


def test_with_the_site_off_the_case_view_says_the_site_is_off(root, capsys):
    _site_off(root)
    assert preview(root, "case") == 2
    captured = capsys.readouterr()
    assert captured.err.strip() == "error: the case-study site is off (site_url is not set)" and captured.out == ""


def test_with_the_site_on_a_missing_case_yaml_still_stops_the_preview(root, tmp_path, capsys):
    (job_dir(root) / "case.yaml").unlink(missing_ok=True)
    assert preview(root, "resume", "--out", str(tmp_path / "r.pdf")) == 2
    assert "case.yaml" in capsys.readouterr().err


def test_with_the_site_off_an_old_link_url_is_not_in_the_preview(root, tmp_path):
    _site_off(root)
    token = "Tk3-_abcdefghijklmnopqr"
    (root / "tracker" / "links.yaml").write_text(
        f"links:\n- token: {token}\n  kind: company\n  job: {JOB}\n  alias: Acme AI\n  intro: x\n  created: 2026-10-03\n  revoked: null\n")
    (job_dir(root) / "resume.html").write_text(f'<html><body><h1>Jordan Example</h1><p>Hi</p><p>https://cases.example.com/c/{token}</p></body></html>\n')
    out = tmp_path / "resume.pdf"
    assert preview(root, "resume", "--out", str(out)) == 0
    assert token not in out.read_text()
