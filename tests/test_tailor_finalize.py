"""`jf tailor-finalize`: the deterministic second half of /jf-tailor (link, PDF, cover text, status). No Chrome, no git."""
from tests import owner_data
import shutil
from datetime import date
from pathlib import Path

import pytest

from jobfinder import bank, cli, frontmatter, init_workspace, links, render, store, tailor_finalize

ORIGINAL_SHORT_SHA = tailor_finalize._short_sha
ORIGINAL_HTML_TO_PDF = render.html_to_pdf
FIXTURE = Path(__file__).parent / "fixtures" / "site_tracker"
SITE = "https://cases.example.com"  # tests/fixtures/site_tracker/profile/owner.yaml site_url
JOB = "2026-10-01-acme-ai-vp-engineering"
TODAY = date(2026, 10, 25)
INTRO = "Acme AI builds agents for enterprises. This is how I run one with guardrails: a team grown from zero to 12."
PLACEHOLDER = "{{CASE_LINK}}"
PDF = "Jordan-Example-Resume-AcmeAI.pdf"
COVER_TXT = "Jordan-Example-Cover-Letter-AcmeAI.txt"


@pytest.fixture(autouse=True)
def fake_render(monkeypatch):
    """Stands in for headless Chrome: the 'PDF' holds the page text so a test can see which link it was rendered with."""
    calls = []

    def fake(html, pdf, chrome=None, **options):
        calls.append(html.name)
        fake.options = options
        pdf.write_bytes(b"%PDF-1.4\n" + b"/Type /Page\n" * fake.pages + html.read_bytes())

    fake.pages = 1
    fake.calls = calls
    monkeypatch.setattr(render, "html_to_pdf", fake)
    monkeypatch.setattr(tailor_finalize, "_short_sha", lambda root: None)
    return fake


@pytest.fixture
def root(tmp_path):
    shutil.copytree(FIXTURE, tmp_path / "t")
    ws = tmp_path / "t"
    job = ws / "tracker" / "jobs" / JOB
    (job / PDF).unlink()
    (job / "messages").rename(ws / "messages-away")  # the fixture job was applied; this one is a fresh draft
    meta = frontmatter.read(job / "job.md")
    meta.meta.update(status="pursue", applied_on=None, apply_method=None, next_action="tailor resume", next_action_due=None)
    frontmatter.write(job / "job.md", meta)
    (job / "resume.html").write_text(f"<html><body><h1>Jordan Example</h1><p>Built a team from zero to 12.</p>"
                                     f"<p class=\"closer\">Case study: {PLACEHOLDER}</p></body></html>\n")
    (job / "resume.md").write_text(f"# Jordan Example\n\n- Built a team from zero to 12.\n\nCase study: {PLACEHOLDER}\n")
    (job / "cover.md").write_text(f"Dear Acme AI team,\n\nI build teams from zero. I built a team from zero to 12.\n\nJordan Example\n{PLACEHOLDER}\n")
    (job / "link-intro.txt").write_text(INTRO + "\n")
    with_bank(ws, tmp_path)  # finalize refuses to run without the answer bank (the comp scan needs it)
    return ws


def job_dir(root):
    return root / "tracker" / "jobs" / JOB


def run(root, *extra, alias="Acme AI"):
    return cli.main(["--root", str(root), "tailor-finalize", JOB, "--alias", alias, *extra])


def status(root):
    return store.read_job(job_dir(root)).meta["status"]


def test_finalizes_a_clean_draft(root, capsys, fake_render):
    assert run(root) == 0
    out = capsys.readouterr().out
    job = job_dir(root)
    (entry,) = links.load_links(root)
    url = f"{SITE}/c/{entry['token']}"
    assert entry["job"] == JOB and entry["kind"] == "company" and entry["alias"] == "Acme AI" and entry["revoked"] is None
    for name in ("resume.html", "resume.md", "cover.md"):
        text = (job / name).read_text()
        assert PLACEHOLDER not in text and url in text
    assert url in (job / PDF).read_bytes().decode("latin-1")  # rendered after the link was in place
    assert (job / COVER_TXT).read_text() == (job / "cover.md").read_text()
    assert status(root) == "tailored"
    assert store.read_job(job).meta["next_action"] == "review materials, then /jf-apply"
    assert fake_render.calls == ["resume.html", "cover.html"]
    assert "0 problem(s)" in out
    assert (root / "tracker" / "INDEX.md").exists()


def test_second_run_changes_nothing_but_renders_again(root, fake_render):
    """Finalize never trusts a PDF that is already there, so it renders on every run; the result is the same."""
    assert run(root) == 0
    before = {p.name: p.read_bytes() for p in job_dir(root).iterdir() if p.is_file()}
    links_before = (root / "tracker" / "links.yaml").read_text()
    assert run(root) == 0
    after = {p.name: p.read_bytes() for p in job_dir(root).iterdir() if p.is_file()}
    assert len(links.load_links(root)) == 1
    assert (root / "tracker" / "links.yaml").read_text() == links_before
    assert {k: v for k, v in after.items() if k != "job.md"} == {k: v for k, v in before.items() if k != "job.md"}
    assert len(list(job_dir(root).glob("Jordan-Example-Resume-*.pdf"))) == 1
    assert fake_render.calls == ["resume.html", "cover.html", "resume.html", "cover.html"]


def test_a_second_run_completes_a_half_done_first_run(root, fake_render, monkeypatch):
    """Chrome failed after the link was minted: the next run reuses the link instead of minting another."""
    real = fake_render

    def broken(html, pdf, chrome=None, **options):
        raise render.RenderError("Chrome not found")

    monkeypatch.setattr(render, "html_to_pdf", broken)
    assert run(root) == 2
    assert len(links.load_links(root)) == 1 and status(root) == "pursue"
    monkeypatch.setattr(render, "html_to_pdf", real)
    assert run(root) == 0
    assert len(links.load_links(root)) == 1 and status(root) == "tailored"


def test_a_chrome_failure_after_the_mint_is_exit_2_that_says_where_things_stand(root, capsys, monkeypatch):
    def broken(html, pdf, chrome=None, **options):
        raise render.RenderError("Chrome failed to render resume.html: exit 1")

    monkeypatch.setattr(render, "html_to_pdf", broken)
    assert run(root) == 2
    err = capsys.readouterr().err
    (entry,) = links.load_links(root)
    assert "Chrome failed to render resume.html" in err
    assert f"{SITE}/c/{entry['token']}" in err and "tailor-finalize" in err and "reuses" in err
    assert status(root) == "pursue" and PLACEHOLDER not in (job_dir(root) / "resume.md").read_text()


def test_a_pdf_the_model_wrote_after_a_failed_render_is_replaced_not_kept(root, fake_render, monkeypatch):
    """The measured hole: a failed render left the job at pursue with an active link; the next headless run rewrote the HTML
    and wrote a PDF of its own, and finalize skipped the render because a PDF was there."""
    real = fake_render

    def broken(html, pdf, chrome=None, **options):
        raise render.RenderError("Chrome not found")

    monkeypatch.setattr(render, "html_to_pdf", broken)
    assert run(root) == 2
    monkeypatch.setattr(render, "html_to_pdf", real)
    job = job_dir(root)
    (entry,) = links.load_links(root)
    url = f"{SITE}/c/{entry['token']}"
    (job / "resume.html").write_text(f"<html><body><p>Rewritten by the next run. {url}</p></body></html>\n")
    (job / PDF).write_bytes(b"%PDF-1.4\nMODEL-WROTE-THIS /Type /Page\n")
    (job / COVER_TXT).write_text("MODEL-WROTE-THIS cover\n")
    assert run(root) == 0
    pdf_text = (job / PDF).read_bytes().decode("latin-1")
    assert "MODEL-WROTE-THIS" not in pdf_text and "Rewritten by the next run" in pdf_text
    assert (job / COVER_TXT).read_text() == (job / "cover.md").read_text()
    assert len(links.load_links(root)) == 1


def test_a_pdf_the_model_wrote_before_the_first_run_is_replaced(root, fake_render):
    job = job_dir(root)
    (job / PDF).write_bytes(b"%PDF-1.4\nMODEL-WROTE-THIS /Type /Page\n")
    assert run(root) == 0
    assert "MODEL-WROTE-THIS" not in (job / PDF).read_bytes().decode("latin-1")
    assert fake_render.calls == ["resume.html", "cover.html"]


def test_a_symlinked_pdf_name_is_replaced_by_a_real_file_and_the_target_is_left_alone(root, tmp_path, fake_render):
    target = tmp_path / "elsewhere.pdf"
    target.write_bytes(b"%PDF-1.4\nELSEWHERE\n")
    (job_dir(root) / PDF).symlink_to(target)
    assert run(root) == 0
    assert not (job_dir(root) / PDF).is_symlink()
    assert target.read_bytes() == b"%PDF-1.4\nELSEWHERE\n"


def test_a_draft_file_that_is_not_utf8_is_a_finding_and_nothing_is_minted(root, capsys):
    (job_dir(root) / "resume.html").write_bytes(b"<html><body>\xff\xfe {{CASE_LINK}}</body></html>")
    assert run(root) == 1
    assert "resume.html is not valid UTF-8 text" in capsys.readouterr().err
    assert links.load_links(root) == [] and status(root) == "pursue"


def test_a_refused_render_is_findings_exit_1_and_the_job_does_not_move(root, capsys, monkeypatch):
    def refused(html, pdf, chrome=None, **options):
        raise render.RenderRefused("cannot start the loopback server, so resume.html is not rendered")

    monkeypatch.setattr(render, "html_to_pdf", refused)
    assert run(root) == 1
    assert "loopback server" in capsys.readouterr().err
    assert status(root) == "pursue"


def test_refuses_when_the_guard_finds_something_and_changes_nothing(root):
    job = job_dir(root)
    (job / "cover.md").write_text(f"I want a bigger bonus.\n{PLACEHOLDER}\n")
    before = {p.name: p.read_bytes() for p in job.iterdir() if p.is_file()}
    assert run(root) == 1
    assert links.load_links(root) == []
    assert {p.name: p.read_bytes() for p in job.iterdir() if p.is_file()} == before
    assert status(root) == "pursue"


def test_refuses_a_guard_finding_in_the_link_intro(root):
    (job_dir(root) / "link-intro.txt").write_text("I saved $9M and want a bonus.\n")
    assert run(root) == 1
    assert links.load_links(root) == []


@pytest.mark.parametrize("name", ["resume.html", "resume.md", "cover.md", "claims.md", "case.yaml", "link-intro.txt"])
def test_refuses_when_a_draft_file_is_missing(root, name, capsys):
    (job_dir(root) / name).unlink()
    assert run(root) == 1
    assert name in capsys.readouterr().err
    assert links.load_links(root) == []


@pytest.mark.parametrize("name", ["resume.html", "resume.md", "cover.md"])
def test_refuses_when_the_draft_has_no_link_placeholder(root, name, capsys):
    path = job_dir(root) / name
    path.write_text(path.read_text().replace(PLACEHOLDER, ""))
    assert run(root) == 1
    assert PLACEHOLDER in capsys.readouterr().err
    assert links.load_links(root) == []


@pytest.mark.parametrize("name", ["resume.html", "resume.md", "cover.md", "claims.md", "case.yaml", "link-intro.txt"])
def test_refuses_a_draft_that_still_holds_the_target_role_placeholder(root, name, capsys, fake_render):
    path = job_dir(root) / name
    path.write_text(path.read_text() + "\n# {{TARGET_ROLE}} leftover line\n")  # a comment line in case.yaml, so the file still parses
    assert run(root) == 1
    err = capsys.readouterr().err
    assert name in err and "{{TARGET_ROLE}}" in err and "leftover line" not in err  # names the file, never an excerpt
    assert links.load_links(root) == [] and fake_render.calls == []


@pytest.mark.parametrize("other_status", ["pursue", "tailored"])
def test_another_jobs_leftover_target_role_placeholder_does_not_block_this_job(root, other_status, capsys):
    """Only this job's own drafts are judged for the placeholder (the check is per job); another job's cut-short draft is that job's business."""
    other = root / "tracker" / "jobs" / "2026-10-02-globex-director-platform"
    doc = frontmatter.read(other / "job.md")
    doc.meta["status"] = other_status
    frontmatter.write(other / "job.md", doc)
    (other / "resume.html").write_text("<h2>Highlights for {{TARGET_ROLE}}</h2>\n")
    assert run(root) == 0, capsys.readouterr().err
    assert status(root) == "tailored"
    assert links.load_links(root) != []


@pytest.mark.parametrize("bad", ["found", "applied", "skip"])
def test_refuses_any_status_but_pursue_or_tailored(root, bad, capsys):
    path = job_dir(root) / "job.md"
    doc = frontmatter.read(path)
    doc.meta["status"] = bad
    frontmatter.write(path, doc)
    assert run(root) == 1
    assert "status" in capsys.readouterr().err
    assert links.load_links(root) == []


def test_refuses_when_the_tracker_is_not_valid(root, capsys):
    (root / "tracker" / "jobs" / "2026-10-02-globex-director-platform" / "job.md").write_text("---\nid: broken\n---\n")
    assert run(root) == 1
    assert "problem" in capsys.readouterr().err
    assert links.load_links(root) == []


def test_refuses_a_second_resume_pdf_under_another_name(root, capsys):
    (job_dir(root) / "Jordan-Example-Resume-Old.pdf").write_bytes(b"%PDF")
    assert run(root) == 1
    assert "Resume" in capsys.readouterr().err


def test_a_resume_over_two_pages_is_a_finding(root, fake_render, capsys):
    fake_render.pages = 3
    assert run(root) == 1
    assert "page" in capsys.readouterr().err
    assert status(root) == "pursue"


def test_pdf_and_cover_names_use_letters_and_digits_of_the_alias(root):
    assert run(root, alias="Acme AI") == 0
    assert (job_dir(root) / "Jordan-Example-Resume-AcmeAI.pdf").exists()
    assert (job_dir(root) / "Jordan-Example-Cover-Letter-AcmeAI.txt").exists()


def test_an_alias_with_no_letters_is_refused(root):
    assert run(root, alias="!!!") != 0
    assert links.load_links(root) == []


def test_resume_version_gains_the_short_commit_when_git_knows_one(root, monkeypatch):
    path = job_dir(root) / "job.md"
    doc = frontmatter.read(path)
    doc.meta["resume_version"] = "ai-enterprise-startup"
    frontmatter.write(path, doc)
    monkeypatch.setattr(tailor_finalize, "_short_sha", lambda r: "abc1234")
    assert run(root) == 0
    assert store.read_job(job_dir(root)).meta["resume_version"] == "ai-enterprise-startup@abc1234"


def test_resume_version_is_left_alone_without_git(root):
    path = job_dir(root) / "job.md"
    doc = frontmatter.read(path)
    doc.meta["resume_version"] = "ai-enterprise-startup"
    frontmatter.write(path, doc)
    assert run(root) == 0
    assert store.read_job(job_dir(root)).meta["resume_version"] == "ai-enterprise-startup"


def test_the_only_subprocess_is_the_read_only_rev_parse_and_nothing_commits(root, monkeypatch):
    """Spy on every way to start a process, with the real `_short_sha` in place (it is not stubbed here)."""
    import subprocess

    monkeypatch.setattr(tailor_finalize, "_short_sha", ORIGINAL_SHORT_SHA)
    path = job_dir(root) / "job.md"
    doc = frontmatter.read(path)
    doc.meta["resume_version"] = "ai-enterprise-startup"
    frontmatter.write(path, doc)
    spawned = []
    real_popen = subprocess.Popen

    class Spy(real_popen):
        def __init__(self, args, *a, **k):
            spawned.append(list(args) if not isinstance(args, str) else [args])
            super().__init__(args, *a, **k)

    monkeypatch.setattr(subprocess, "Popen", Spy)
    assert run(root) == 0
    assert spawned, "the spy saw nothing: the test would prove nothing"
    git_calls = [call for call in spawned if "git" in call[0]]
    assert all(call[-3:] == ["rev-parse", "--short", "HEAD"] for call in git_calls)
    assert [call for call in spawned if "git" not in call[0]] == []  # render is stubbed; nothing else is started


# ---- review round: comp literals, unsafe HTML, order of checks, exact excuses, the re-draft without a link ----

COMP_LITERALS = ["I would want 100000 a year.", "A target of 100,000 total.", "Around 100k all in."]
ALL_DRAFT_FILES = ["resume.html", "resume.md", "cover.md", "claims.md", "case.yaml", "link-intro.txt"]


def with_bank(root, tmp_path):
    """Give the workspace the example answer bank, whose `comp: true` entry holds the literal 100000."""
    donor = tmp_path / "donor"
    if not donor.exists():
        init_workspace.scaffold(donor)
    for name in ("answer-bank.yaml", "application-answers.md"):
        shutil.copy(donor / "profile" / name, root / "profile" / name)
    assert any(e.comp for e in bank.load_bank(root).entries)


@pytest.mark.parametrize("name", ALL_DRAFT_FILES)
@pytest.mark.parametrize("literal", COMP_LITERALS)
def test_a_comp_literal_in_any_draft_file_is_refused_and_never_echoed(root, tmp_path, capsys, name, literal):
    with_bank(root, tmp_path)
    path = job_dir(root) / name
    path.write_text(path.read_text() + f"\n{literal}\n")
    assert run(root) == 1
    err = capsys.readouterr().err
    assert f"compensation value found in {name}" in err
    assert "100" not in err
    assert links.load_links(root) == [] and status(root) == "pursue"
    assert PLACEHOLDER in (job_dir(root) / "resume.md").read_text()  # nothing was rewritten


@pytest.mark.parametrize("spelling", ["100\u200b000", "100\u00ad000", "100\u200e000", "100'000", "100_000", "1e5", "0.1 million",
                                      "100 thousand", "100 kUSD", "\u0661\u0660\u0660\u0660\u0660\u0660", "1OO,OOO"])
def test_finalize_refuses_the_newer_comp_spellings_and_prints_none_of_them(root, tmp_path, capsys, spelling):
    path = job_dir(root) / "cover.md"
    path.write_text(path.read_text() + f"\nTarget {spelling}.\n")
    assert run(root) == 1
    captured = capsys.readouterr()
    assert "compensation value found in cover.md" in captured.err
    shown = captured.out + captured.err
    assert "100" not in shown and "1e5" not in shown and "OO" not in shown and "\u0661" not in shown


def test_a_draft_without_the_comp_value_passes_when_a_bank_is_present(root, tmp_path):
    with_bank(root, tmp_path)
    assert run(root) == 0


def test_the_comp_scan_runs_again_on_an_already_linked_job(root, tmp_path, capsys):
    assert run(root) == 0
    with_bank(root, tmp_path)
    (job_dir(root) / "claims.md").write_text("Target 100000.\n")
    assert run(root) == 1
    assert "compensation value found in claims.md" in capsys.readouterr().err


CLEAN_HTML = (
    '<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
    r"<style>body{font:10pt serif} li::before{content:'\2022'}</style></head>"
    '<body><a href="mailto:me@example.com">me</a> <a href="tel:+15555550100">call</a> '
    '<a href="https://github.com/someone/repo">repo</a> <a href="{{CASE_LINK}}">case</a> '
    f'<a href="{SITE}/c/abcdefghijklmnopqrstuv">case</a> <a href="#top">top</a> '
    '<img src="data:image/png;base64,AAAA"></body></html>\n'
)

UNSAFE_HTML = {
    "iframe file": '<iframe src="file:///etc/passwd"></iframe>',
    "iframe relative": '<iframe src="../../../profile/fact-sheet.md"></iframe>',
    "object": '<object data="file:///etc/hosts"></object>',
    "embed": '<embed src="file:///etc/hosts">',
    "script": "<script>document.write('x')</script>",
    "script src": '<script src="https://evil.example/x.js"></script>',
    "link stylesheet": '<link rel="stylesheet" href="file:///tmp/x.css">',
    "link remote": '<link rel="stylesheet" href="https://evil.example/x.css">',
    "base": '<base href="file:///etc/">',
    "meta refresh": '<meta http-equiv="refresh" content="0;url=file:///etc/hosts">',
    "img file": '<img src="file:///etc/hosts">',
    "img remote": '<img src="https://evil.example/pixel.png">',
    "img relative": '<img src="../../../profile/private.png">',
    "srcset": '<img srcset="file:///etc/a.png 1x, https://evil.example/b.png 2x">',
    "css url file": '<div style="background:url(file:///etc/hosts)">x</div>',
    "css url remote": '<style>div{background:url("https://evil.example/a.png")}</style>',
    "css url spaced": "<style>div{background:url( 'file:///etc/hosts' )}</style>",
    "css url escaped": r"<style>div{background:\75rl(file:///etc/hosts)}</style>",
    "css import": '<style>@import "file:///tmp/x.css";</style>',
    "anchor file": '<a href="file:///etc/hosts">x</a>',
    "anchor javascript": '<a href="javascript:alert(1)">x</a>',
    "anchor tab in scheme": '<a href="jav\tascript:alert(1)">x</a>',
    "anchor entity": '<a href="&#102;ile:///etc/hosts">x</a>',
    "anchor uppercase": '<a href="FILE:///etc/hosts">x</a>',
    "anchor relative": '<a href="../../profile/fact-sheet.md">x</a>',
    "event handler": '<body onload="x()">y</body>',
    "svg use": '<svg><use href="file:///etc/x.svg#a"/></svg>',
    "uppercase tag": '<IFRAME SRC="file:///etc/hosts"></IFRAME>',
    "abrupt comment": '<!--><iframe src="file:///etc/hosts"></iframe>-->',
    "comment closed by bang": '<!-- x --!><iframe src="file:///etc/hosts"></iframe>-->',
    "svg style": '<svg><style><iframe src="file:///etc/hosts"></iframe></style></svg>',
    "cdata": '<![CDATA[ > <iframe src="file:///etc/hosts"></iframe> ]]>',
    "title hiding head": "<title>a <head></title>",
}


def test_a_clean_resume_passes_the_html_check():
    assert tailor_finalize.html_problems(CLEAN_HTML) == []


@pytest.mark.parametrize("kind", sorted(UNSAFE_HTML))
def test_unsafe_html_is_refused_before_anything_is_minted_or_rendered(root, fake_render, capsys, kind):
    path = job_dir(root) / "resume.html"
    path.write_text(path.read_text().replace("</body>", UNSAFE_HTML[kind] + "</body>"))
    assert run(root) == 1
    err = capsys.readouterr().err
    assert "resume.html" in err and "not allowed" in err
    assert links.load_links(root) == [] and fake_render.calls == [] and status(root) == "pursue"


def test_clean_html_goes_through_finalize_and_is_rendered_locked_down(root, fake_render):
    (job_dir(root) / "resume.html").write_text(CLEAN_HTML)
    assert run(root) == 0
    assert fake_render.options.get("locked_down") is True


@owner_data.requires("profile/resumes/archetypes")
def test_the_real_archetype_resumes_pass_the_html_check():
    pages = sorted((Path(__file__).parent.parent / "profile" / "resumes" / "archetypes").glob("*/resume.html"))
    assert pages
    for html in pages:
        assert tailor_finalize.html_problems(html.read_text(encoding="utf-8")) == [], html


def _chrome_available():
    try:
        render.find_chrome()
    except render.RenderError:
        return False
    return True


@pytest.mark.skipif(not _chrome_available(), reason="needs Google Chrome")
def test_real_chrome_runs_no_script_in_a_locked_down_render(tmp_path):
    """The static check refuses a script, so this feeds the loopback render one directly: the header policy alone stops it."""
    page = tmp_path / "p.html"
    page.write_text("<html><head><style>div{page-break-after:always}</style></head><body><div>one</div>"
                    "<script>for(let i=0;i<4;i++){const d=document.createElement('div');d.textContent='x';document.body.appendChild(d)}</script>"
                    "</body></html>")
    ORIGINAL_HTML_TO_PDF(page, tmp_path / "on.pdf")
    render._print_from_loopback(page.read_text(), tmp_path / "off.pdf", render.find_chrome(), "p.html")
    assert render.page_count(tmp_path / "on.pdf") > render.page_count(tmp_path / "off.pdf") == 1


def test_a_guard_hit_found_before_the_mint_changes_nothing_and_exits_1(root, fake_render):
    (job_dir(root) / "resume.md").write_text(f"- I earn a big bonus.\n{PLACEHOLDER}\n")
    assert run(root) == 1
    assert links.load_links(root) == [] and fake_render.calls == [] and status(root) == "pursue"


def test_a_problem_found_only_after_the_move_is_a_warning_with_exit_0(root, capsys, monkeypatch):
    real = tailor_finalize.tree_problems
    calls = []

    def later(r):
        calls.append(1)
        return real(r) if len(calls) < 2 else ["tracker/links.yaml[0]: dossier for 'Acme AI': simulated"]

    monkeypatch.setattr(tailor_finalize, "tree_problems", later)
    assert run(root) == 0
    captured = capsys.readouterr()  # notes are on stdout: the local manager reads stderr only when a command fails
    assert "note:" in captured.out and "simulated" in captured.out and captured.err == ""
    assert captured.out.splitlines()[0].startswith("note:")  # first, so the page's line cap cannot cut them
    assert status(root) == "tailored"


def test_a_guard_hit_that_appears_only_after_the_mint_is_a_warning_not_a_failure(root, capsys, monkeypatch):
    real = tailor_finalize._draft_guard
    calls = []

    def later(r, j, url):
        calls.append(url)
        return real(r, j, url) if len(calls) == 1 else ["resume.md: simulated post-mint hit"]

    monkeypatch.setattr(tailor_finalize, "_draft_guard", later)
    assert run(root) == 0
    captured = capsys.readouterr()
    assert "note: after the link was added, resume.md: simulated post-mint hit" in captured.out and captured.err == ""
    assert status(root) == "tailored"


def test_a_real_post_mint_comp_hit_is_a_note_on_stdout_that_never_carries_the_value(root, capsys, monkeypatch):
    real = tailor_finalize._comp_findings
    calls = []

    def later(r, j, url):
        calls.append(url)
        return real(r, j, url) if len(calls) == 1 else ["compensation value found in cover.md"]

    monkeypatch.setattr(tailor_finalize, "_comp_findings", later)
    assert run(root) == 0
    captured = capsys.readouterr()
    assert "note: after the link was added, compensation value found in cover.md" in captured.out
    assert "100" not in captured.out + captured.err


def test_only_the_jobs_own_exact_missing_pdf_message_is_excused(root, monkeypatch):
    assert run(root) == 0
    (job_dir(root) / PDF).unlink()
    (excused,) = [p for p in tailor_finalize.tree_problems(root) if "expected exactly one" in p]
    assert tailor_finalize._tracker_findings(root, job_dir(root)) == []
    lookalike = f"tracker/links.yaml[0]: {JOB}: expected exactly one thing"
    monkeypatch.setattr(tailor_finalize, "tree_problems", lambda r: [excused, lookalike])
    findings = tailor_finalize._tracker_findings(root, job_dir(root))
    assert lookalike in findings and excused not in findings


def test_a_redraft_without_the_placeholder_or_the_link_is_refused_when_a_link_exists(root, capsys):
    assert run(root) == 0
    (job_dir(root) / "cover.md").write_text("Dear team,\n\nA fresh draft with no link at all.\n")
    assert run(root) == 1
    err = capsys.readouterr().err
    assert "cover.md" in err and PLACEHOLDER in err


def test_a_redraft_that_keeps_the_link_or_has_the_placeholder_is_accepted(root):
    assert run(root) == 0
    (entry,) = links.load_links(root)
    url = f"{SITE}/c/{entry['token']}"
    (job_dir(root) / "cover.md").write_text(f"Dear team, a fresh draft.\n{url}\n")
    (job_dir(root) / "resume.md").write_text(f"- Built a team from zero to 12.\n{PLACEHOLDER}\n")
    assert run(root) == 0
    assert url in (job_dir(root) / "resume.md").read_text()


def test_an_unreadable_answer_bank_stops_finalize_instead_of_skipping_the_comp_scan(root, capsys):
    (root / "profile" / "answer-bank.yaml").write_text("entries: [unclosed\n")
    assert run(root) == 1
    assert "compensation scan could not run" in capsys.readouterr().err
    assert links.load_links(root) == []


# ---- comp scan: markup and entity splits, other spellings, a missing bank; jf tailor-guard ----

SPLIT_COMP = {
    "entity comma": "Target 100&#44;000 a year.",
    "named entity": "Target 100&comma;000 a year.",
    "tags inside": "Target 10<span></span>0000 a year.",
    "tag between groups": "Target 100,<b>000</b> a year.",
    "spaced groups": "Target 100 000 a year.",
    "no-break space": "Target 100&nbsp;000 a year.",
    "dot grouping": "Target 100.000 a year.",
    "millions": "Target 0.1M a year.",
    "millions without zero": "Target .1 M a year.",
    "spaced k": "Target 100 k a year.",
    "fullwidth": "Target １００,０００ a year.",
}
ORDINARY = "<p>Grew revenue to 1,100,000 and 100,000,000 users, 1000 and 10000 deals, version 1.100.000x.</p>"


@pytest.mark.parametrize("kind", sorted(SPLIT_COMP))
def test_a_comp_value_split_by_markup_or_written_another_way_is_still_refused(root, capsys, kind):
    path = job_dir(root) / "resume.html"
    path.write_text(path.read_text().replace("</body>", f"<p>{SPLIT_COMP[kind]}</p></body>"))
    assert run(root) == 1
    captured = capsys.readouterr()
    assert "compensation value found in resume.html" in captured.err
    assert "100" not in captured.out + captured.err
    assert links.load_links(root) == [] and status(root) == "pursue"


def test_a_missing_answer_bank_stops_finalize_instead_of_skipping_the_comp_scan(root, capsys):
    (root / "profile" / "answer-bank.yaml").unlink()
    assert run(root) == 1
    assert "answer bank missing" in capsys.readouterr().err
    assert links.load_links(root) == [] and status(root) == "pursue"


def test_a_missing_private_answers_file_stops_finalize_instead_of_skipping_the_comp_scan(root, capsys, private_answers_file):
    private_answers_file(None)
    assert run(root) == 1
    err = capsys.readouterr().err
    assert "compensation check cannot run" in err and "private-answers.yaml" in err
    assert links.load_links(root) == [] and status(root) == "pursue"


def test_an_ordinary_number_near_the_comp_value_is_not_a_hit(root):
    path = job_dir(root) / "resume.html"
    path.write_text(path.read_text().replace("</body>", ORDINARY + "</body>"))
    assert run(root) == 0




def test_finalize_renders_a_cover_letter_pdf_with_the_link_in_place(root, capsys, fake_render):
    assert run(root) == 0
    (entry,) = links.load_links(root)
    cover_pdf = job_dir(root) / "Jordan-Example-Cover-Letter-AcmeAI.pdf"
    assert cover_pdf.exists()
    body = cover_pdf.read_bytes()
    assert f"{SITE}/c/{entry['token']}".encode() in body and PLACEHOLDER.encode() not in body
    assert "cover-pdf: Jordan-Example-Cover-Letter-AcmeAI.pdf" in capsys.readouterr().out
    assert links.pdf_pairs(root, links.load_links(root))[1] == (links.cover_pdf_key(entry["token"]), cover_pdf.resolve())


# ---- phase 4 Task 4: the case-study site is off (site_url: null) ----

def site_off(root):
    path = root / "profile" / "owner.yaml"
    path.write_text(path.read_text().replace(f"site_url: {SITE}", "site_url: null"))


def test_with_the_site_off_no_link_is_minted_and_the_placeholder_goes(root, capsys, fake_render):
    site_off(root)
    job = job_dir(root)
    (job / "resume.md").write_text(f"# Jordan Example\nSpringfield · jordan@example.com · {PLACEHOLDER}\n\n- Built a team from zero to 27.\n\nCase study: {PLACEHOLDER}\n")
    assert run(root) == 0
    out = capsys.readouterr().out
    assert links.load_links(root) == []
    for name in ("resume.html", "resume.md", "cover.md"):
        assert PLACEHOLDER not in (job / name).read_text()
    resume = (job / "resume.md").read_text()
    assert "Springfield · jordan@example.com\n" in resume and "Case study" not in resume
    assert "Case study" not in (job / "resume.html").read_text()
    assert (job / "cover.md").read_text().rstrip().endswith("Jordan Example")
    assert status(root) == "tailored" and "link: none (site_url is not set)" in out


def test_with_the_site_off_a_draft_without_the_placeholder_is_fine(root, fake_render):
    site_off(root)
    for name in ("resume.html", "resume.md", "cover.md"):
        path = job_dir(root) / name
        path.write_text(path.read_text().replace(PLACEHOLDER, ""))
    assert run(root) == 0 and status(root) == "tailored"


def test_with_the_site_off_a_placeholder_inside_a_sentence_is_a_note_naming_the_file(root, capsys, fake_render):
    site_off(root)
    job = job_dir(root)
    (job / "cover.md").write_text(f"Dear Acme AI team,\n\nI built a team from zero to 12. See how I would start at {PLACEHOLDER}.\n\nJordan Example\n")
    assert run(root) == 0
    out = capsys.readouterr().out
    assert "note: cover.md line 3: the link placeholder sat inside a sentence and was removed; read the sentence" in out
    assert out.splitlines()[0].startswith("note:")  # notes first, so the manager's line cap cannot cut them
    assert "start at ." in (job / "cover.md").read_text() and PLACEHOLDER not in (job / "cover.md").read_text()
    assert "note: resume" not in out  # the header and label shapes are not sentences


def test_with_the_site_off_a_header_placeholder_gives_no_sentence_note(root, capsys, fake_render):
    site_off(root)
    assert run(root) == 0
    assert "inside a sentence" not in capsys.readouterr().out
