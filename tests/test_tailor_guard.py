"""`jf tailor-guard <job>`: the guard a headless run may call. One job id, fixed files, no excerpts, and nothing about compensation."""
from tests import owner_data
import shutil
from pathlib import Path

import pytest

from jobfinder import cli, guard, tailor_guard

from .test_tailor_finalize import JOB, PLACEHOLDER, job_dir, root, fake_render, with_bank  # noqa: F401 - fixtures

REPO = Path(__file__).resolve().parent.parent
DRAFT_NAMES = ["resume.md", "cover.md", "claims.md", "case.yaml", "link-intro.txt", "resume.html"]


def guard_cli(root, *argv):
    return cli.main(["--root", str(root), "tailor-guard", *argv])


# ---- the resume's top section: "Highlights for <title>", and no bullet repeated in Experience ----------------------------

TITLE = "VP Engineering"  # the title in the fixture job's job.md
HIGHLIGHTS = [
    "Manage team leads across design, support and release work (Vandelay, Initech)",
    "Run on-call and release practice for a whole company and for a single team's services (Vandelay, Initech)",
    "Scale a booking platform past its first hundred customers (Initech)",
    "Review accessibility and vendor contracts before launch (Vandelay)",
]
EXPERIENCE = [
    "Grew the support tooling group from 7 to 19 engineers, hiring for teaching experience as well as coding skill.",
    "Rebuilt the refund workflow around a managed queue, which cut escalations by 52% and shortened the average reply time to under an hour.",
    "Led the team that moved 23 clinic booking sites onto one shared platform: calendar sync, reminders, waitlists, payments and audit exports.",
    "Currently lead the team building a scheduling service at Vandelay for rooms, equipment and staff.",
]


def resume_md(heading=f"Highlights for {TITLE}", highlights=HIGHLIGHTS, experience=EXPERIENCE):
    top = "".join(f"- {text}\n" for text in highlights)
    jobs = "".join(f"- {text}\n" for text in experience)
    return (f"# Jordan Example\n\n{PLACEHOLDER}\n\n## {heading}\n\n{top}\n## Skills\n\n- Python\n\n"
            f"## Experience\n\n### Vandelay Industries\nSpringfield, IL\n\n{jobs}")


def resume_html(heading=f"Highlights for {TITLE}", highlights=HIGHLIGHTS, experience=EXPERIENCE, old_style=False):
    top = "".join(f"  <li>{text}</li>\n" for text in highlights)
    jobs = "".join(f"  <li>{text}</li>\n" for text in experience)
    opening = (f'<p class="summary"><strong>{heading}</strong></p>\n' if old_style else f'<h2 class="highlights">{heading}</h2>\n')
    return (f'<html><body>\n<h1>Jordan Example</h1>\n<p class="contact">{PLACEHOLDER}</p>\n{opening}<ul class="summary-list">\n{top}</ul>\n'
            f"<h2>Experience</h2>\n<ul>\n{jobs}</ul>\n</body></html>\n")


def write_resume(root, **kwargs):
    old_style = kwargs.pop("old_style", False)
    (job_dir(root) / "resume.md").write_text(resume_md(**kwargs))
    (job_dir(root) / "resume.html").write_text(resume_html(old_style=old_style, **kwargs))


def line_of(root, name, needle):
    lines = (job_dir(root) / name).read_text().splitlines()
    return next(number for number, line in enumerate(lines, 1) if needle in line)


def highlight_findings(root):
    return [finding for finding in tailor_guard.tailor_guard(root, JOB) if "highlights-" in finding]


@pytest.fixture(autouse=True)
def compliant_resume(root):
    """Every test in this file starts from a resume with the new top section, so a clean draft is still clean."""
    write_resume(root)


def test_a_resume_with_a_highlights_section_and_no_repeat_is_clean(root):
    assert highlight_findings(root) == []


def test_flags_missing_highlights_heading(root):
    write_resume(root, heading="Summary", old_style=True)
    old_paragraph = '<p class="summary">'
    assert highlight_findings(root) == [
        f"resume.md: line {line_of(root, 'resume.md', '## Summary')}: highlights-heading",
        f"resume.html: line {line_of(root, 'resume.html', old_paragraph)}: highlights-heading",
    ]


def test_a_resume_with_no_top_section_at_all_is_flagged_on_line_1(root):
    (job_dir(root) / "resume.md").write_text(f"# Jordan Example\n\n- Built a team from zero to 12.\n{PLACEHOLDER}\n")
    (job_dir(root) / "resume.html").write_text(f"<html><body><h1>Jordan Example</h1><p>Built a team. {PLACEHOLDER}</p></body></html>\n")
    assert highlight_findings(root) == ["resume.md: line 1: highlights-heading", "resume.html: line 1: highlights-heading"]


def test_heading_must_name_the_job_title(root):
    assert highlight_findings(root) == []
    write_resume(root, heading="Highlights for Director")
    assert highlight_findings(root) == [
        f"resume.md: line {line_of(root, 'resume.md', 'Highlights for Director')}: highlights-heading",
        f"resume.html: line {line_of(root, 'resume.html', 'Highlights for Director')}: highlights-heading",
    ]


def test_the_heading_may_use_html_entities_for_the_title(root):
    path = job_dir(root) / "job.md"
    path.write_text(path.read_text().replace(f"title: {TITLE}", "title: Research & Development Lead"))
    write_resume(root, heading="Highlights for Research & Development Lead")
    (job_dir(root) / "resume.html").write_text(resume_html(heading="Highlights for Research &amp; Development Lead"))
    assert highlight_findings(root) == []


def set_title(root, title):
    path = job_dir(root) / "job.md"
    path.write_text(path.read_text().replace(f"title: {TITLE}", f"title: {title}"))


@pytest.mark.parametrize("heading", ["highlights for vp engineering", "Highlights  for   VP\tEngineering.", "HIGHLIGHTS FOR VP ENGINEERING:", "Highlights for VP Engineering!"])
def test_the_heading_is_compared_after_case_spacing_and_trailing_punctuation(root, heading):
    write_resume(root, heading=heading)
    assert highlight_findings(root) == []


def test_a_markdown_heading_may_carry_closing_hashes(root):
    (job_dir(root) / "resume.md").write_text(resume_md(heading=f"Highlights for {TITLE} ##"))
    assert highlight_findings(root) == []


def test_a_title_ending_in_a_hash_parses(root):
    set_title(root, "Engineering Manager, C#")
    write_resume(root, heading="Highlights for Engineering Manager, C#")
    assert highlight_findings(root) == []
    write_resume(root, heading="Highlights for Engineering Manager, C")  # the hash is trailing punctuation: still the same heading
    assert highlight_findings(root) == []
    write_resume(root, heading="Highlights for Director")
    assert len(highlight_findings(root)) == 2


def test_a_title_with_a_pay_amount_may_be_dropped_from_the_heading_in_order(root):
    set_title(root, "VP Engineering $250K base")
    write_resume(root, heading="Highlights for VP Engineering")
    assert highlight_findings(root) == []
    write_resume(root, heading="Highlights for Engineering base")
    assert highlight_findings(root) == []
    for heading in ("Highlights for Engineering VP", "Highlights for Director", "Highlights for VP Engineering Lead", "Highlights for"):
        write_resume(root, heading=heading)
        assert len(highlight_findings(root)) == 2, heading


def test_a_title_with_a_confidential_term_may_drop_it_from_the_heading(root):
    (root / "profile" / "confidential-terms.txt").write_text("Globexcorp\n")
    set_title(root, "VP Engineering Globexcorp")
    write_resume(root, heading="Highlights for VP Engineering")
    assert highlight_findings(root) == []


def test_a_clean_title_is_not_shortened_in_the_heading(root):
    write_resume(root, heading="Highlights for Engineering")
    assert len(highlight_findings(root)) == 2


def test_a_resume_with_no_experience_section_fails_the_repeat_check_closed(root):
    (job_dir(root) / "resume.md").write_text(f"# Jordan Example\n\n## Highlights for {TITLE}\n\n- Lead managers across design (Vandelay)\n\n## Work history\n\n- Built the team (Vandelay)\n")
    (job_dir(root) / "resume.html").write_text(
        f'<html><body><h2 class="highlights">Highlights for {TITLE}</h2>\n<ul>\n<li>Lead managers (Vandelay)</li>\n</ul>\n<h2>Work history</h2>\n<ul><li>Built (Vandelay)</li></ul>\n</body></html>\n')
    assert highlight_findings(root) == [
        f"resume.md: line {line_of(root, 'resume.md', '## Highlights')}: highlights-repeat",
        f"resume.html: line {line_of(root, 'resume.html', 'Highlights for')}: highlights-repeat",
    ]


def test_flags_repeated_bullet(root):
    repeated = "Rebuilt the refund workflow around a managed queue, which cut escalations by 52% (Vandelay)"
    write_resume(root, highlights=[HIGHLIGHTS[0], repeated, *HIGHLIGHTS[1:]])
    assert highlight_findings(root) == [
        f"resume.md: line {line_of(root, 'resume.md', repeated)}: highlights-repeat",
        f"resume.html: line {line_of(root, 'resume.html', repeated)}: highlights-repeat",
    ]


def test_a_bullet_that_shares_only_an_employer_and_a_number_is_not_a_repeat(root):
    write_resume(root, highlights=[*HIGHLIGHTS, "Shipped a data pipeline for 12 depots (Vandelay)"])
    assert highlight_findings(root) == []


def test_current_resume_trips_repeat(root):
    """A resume whose Summary bullets restate its Experience bullets (the fixture's Globex and Hooli roles) is the shape the repeat rule exists for."""
    text = (REPO / "tests" / "fixtures" / "highlights" / "sample-resume.md").read_text(encoding="utf-8")
    (job_dir(root) / "resume.md").write_text(text.replace("## Summary", f"## Highlights for {TITLE}"))
    findings = highlight_findings(root)
    assert findings and all(f.startswith("resume.md: line ") and f.endswith(": highlights-repeat") for f in findings)
    assert len(findings) == 4  # four of the six Summary bullets restate an Experience bullet (0.78 to 0.93); the other two are 0.47 and 0.17


def test_finding_has_no_excerpt(root):
    repeated = "Zebra transformation: built parallel heavy quokka reduced roles about marmoset savings (Vandelay)"
    write_resume(root, highlights=[repeated, *HIGHLIGHTS], experience=[*EXPERIENCE, repeated.replace(" (Vandelay)", ".")])
    out = "\n".join(highlight_findings(root))
    assert "highlights-repeat" in out
    for word in ("zebra", "quokka", "marmoset", "savings", "parallel", "transformation"):
        assert word not in out.lower()


def test_the_cli_prints_the_new_rules_like_the_others(root, capsys):
    write_resume(root, heading="Summary")
    assert guard_cli(root, JOB) == 1
    out = capsys.readouterr().out
    assert "resume.md: line " in out and "highlights-heading" in out and "guard: 2 finding(s)" in out


ARCHETYPE_DIR = REPO / "profile" / "resumes" / "archetypes"


# This repository's own archetype resumes: a template copy has none, and a user's copy holds different ones.
@owner_data.owner_instance("profile/resumes/archetypes")
@pytest.mark.parametrize("archetype", sorted(path.name for path in ARCHETYPE_DIR.iterdir()) if ARCHETYPE_DIR.is_dir() else ["(none)"])
def test_every_archetype_passes_the_highlights_rules_once_the_role_is_filled_in(root, archetype):
    html = (REPO / "profile" / "resumes" / "archetypes" / archetype / "resume.html").read_text(encoding="utf-8")
    assert "Highlights for {{TARGET_ROLE}}" in html and '<p class="summary">' not in html
    (job_dir(root) / "resume.html").write_text(html.replace("{{TARGET_ROLE}}", TITLE).replace("{{CASE_LINK}}", PLACEHOLDER))
    assert [f for f in highlight_findings(root) if f.startswith("resume.html")] == []
    start = html.index('<ul class="summary-list">')
    assert 4 <= html.count("<li>", start, html.index("</ul>", start)) <= 5


def test_tailor_guard_passes_a_clean_draft(root, capsys):
    assert guard_cli(root, JOB) == 0
    assert capsys.readouterr().out.strip() == "guard: clean"


@pytest.mark.parametrize("argument", [
    "profile/private-comp.md", f"tracker/jobs/{JOB}/resume.md", f"tracker/jobs/{JOB}/", "../../profile/private-comp.md",
    f"{JOB}/../../../profile", "/etc/hosts", "", "Acme", JOB.upper(), f"{JOB}\n", "acme-ai", f"{JOB}\n\n",
])
def test_tailor_guard_takes_a_job_id_and_never_a_path(root, capsys, argument):
    assert guard_cli(root, argument) == 2
    captured = capsys.readouterr()
    assert "job" in captured.err.lower() and captured.out == ""


def test_a_job_id_with_a_trailing_newline_is_not_a_job_id():
    with pytest.raises(Exception, match="not a valid job reference"):
        tailor_guard.tailor_guard(Path("/nonexistent"), f"{JOB}\n")


def test_tailor_guard_refuses_a_second_argument(root):
    with pytest.raises(SystemExit) as stopped:
        guard_cli(root, JOB, "profile/private-comp.md")
    assert stopped.value.code == 2


def test_tailor_guard_refuses_a_job_that_does_not_exist(root):
    assert guard_cli(root, "2026-10-01-no-such-job") == 2


def test_tailor_guard_names_the_rule_and_line_but_never_prints_an_amount(root, capsys):
    path = job_dir(root) / "resume.md"
    path.write_text(path.read_text() + "\n- Paid $987,654 last year and wants a bigger bonus.\n")
    assert guard_cli(root, JOB) == 1
    captured = capsys.readouterr()
    text = captured.out + captured.err
    assert "resume.md: line " in text and "dollar amount not in fact sheet" in text
    assert "987" not in text and "654" not in text and "$" not in text


# ---- compensation: tailor-guard says nothing about it, in any state of the draft or the bank ----------------------------

COMP_LITERALS = ["I would want 100000 a year.", "A target of 100,000 total.", "Around 100k all in.", "Target 0.1 million.", "100​000"]


@pytest.mark.parametrize("name", DRAFT_NAMES)
@pytest.mark.parametrize("literal", COMP_LITERALS)
def test_tailor_guard_output_is_the_same_for_a_draft_with_a_comp_literal_as_for_a_clean_one(root, tmp_path, capsys, name, literal):
    """No yes/no, no file name, no count: the run could otherwise bisect the number by which file the guard names."""
    assert guard_cli(root, JOB) == 0
    clean = capsys.readouterr()
    path = job_dir(root) / name
    path.write_text(path.read_text() + (f"\n# {literal}\n" if name == "case.yaml" else f"\n{literal}\n"))  # a YAML comment stays YAML
    assert guard_cli(root, JOB) == 0
    dirty = capsys.readouterr()
    assert (dirty.out, dirty.err) == (clean.out, clean.err) == ("guard: clean\n", "")
    assert "ompensation" not in dirty.out + dirty.err and "100" not in dirty.out + dirty.err


def test_tailor_guard_does_not_open_the_answer_bank_and_works_without_one(root, monkeypatch, capsys):
    with_bank(root, root.parent)
    opened = []
    real = Path.read_text

    def spy(self, *args, **kwargs):
        opened.append(self.name)
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", spy)
    assert guard_cli(root, JOB) == 0
    assert "answer-bank.yaml" not in opened and "application-answers.md" not in opened
    (root / "profile" / "answer-bank.yaml").unlink()
    capsys.readouterr()
    assert guard_cli(root, JOB) == 0
    assert capsys.readouterr().out.strip() == "guard: clean"


def test_tailor_guard_imports_nothing_that_could_scan_for_compensation():
    names = set(vars(tailor_guard))
    assert not names & {"bank", "localdata", "comp_scan", "comp_findings", "comp_literal_matcher", "BANK_MISSING", "BANK_UNREADABLE"}


# ---- what it does guard -------------------------------------------------------------------------------------------------

def test_tailor_guard_reports_unsafe_html_without_quoting_it(root, capsys):
    path = job_dir(root) / "resume.html"
    path.write_text(path.read_text().replace("</body>", "<!--><iframe src=file:///etc/hosts></iframe>--></body>"))
    assert guard_cli(root, JOB) == 1
    out = capsys.readouterr().out
    assert "resume.html:" in out and "etc/hosts" not in out


def test_tailor_guard_reports_a_missing_required_file_and_allows_a_missing_intro(root, capsys):
    (job_dir(root) / "link-intro.txt").unlink()
    (job_dir(root) / "claims.md").unlink()
    assert guard_cli(root, JOB) == 1
    out = capsys.readouterr().out
    assert "claims.md: is missing" in out and "link-intro" not in out


def test_tailor_guard_does_not_follow_a_symbolic_link_out_of_the_job(root, tmp_path, capsys):
    outside = tmp_path / "outside.txt"
    outside.write_text("SECRET-LINE target $555,555\n")
    for name in ("claims.md", "case.yaml"):
        (job_dir(root) / name).unlink()
        (job_dir(root) / name).symlink_to(outside)
    assert guard_cli(root, JOB) == 1
    captured = capsys.readouterr()
    assert "claims.md: is a symbolic link" in captured.out and "case.yaml: is a symbolic link" in captured.out
    assert "SECRET" not in captured.out + captured.err and "555" not in captured.out + captured.err


def test_tailor_guard_opens_only_files_inside_the_job_folder_and_the_guard_inputs(root, monkeypatch):
    opened = []
    real = Path.read_text

    def spy(self, *args, **kwargs):
        opened.append(self.resolve())
        return real(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", spy)
    assert guard_cli(root, JOB) == 0
    allowed_outside = {root / "profile" / name for name in ("fact-sheet.md", "confidential-terms.txt")}
    for path in opened:
        inside_job = job_dir(root).resolve() in path.parents
        assert inside_job or path in {p.resolve() for p in allowed_outside} or "guard" in path.name or path.suffix in {".yaml", ".yml"}, path
    assert not any(p.name in ("private-comp.md", "answer-bank.yaml") for p in opened)


def test_a_non_utf8_draft_file_is_a_finding_not_a_crash(root, capsys):
    (job_dir(root) / "cover.md").write_bytes(b"Dear team \xff\xfe\n")
    assert guard_cli(root, JOB) == 1
    assert "cover.md: is not valid UTF-8 text" in capsys.readouterr().out


# ---- the same files finalize and validate check: not whole claims.md / case.yaml, not verbatim sources ------------------

def _real_drafts():
    return sorted(path.parent for path in (REPO / "tracker" / "jobs").glob("*/claims.md") if (path.parent / "case.yaml").is_file())


def _install_real_draft(root, source):
    """The repo's fact sheet and one committed job's claims.md and case.yaml, copied into the temp workspace (read-only inputs)."""
    shutil.copy(REPO / "profile" / "fact-sheet.md", root / "profile" / "fact-sheet.md")
    shutil.copy(REPO / "profile" / "confidential-terms.txt", root / "profile" / "confidential-terms.txt")
    for name in ("claims.md", "case.yaml"):
        shutil.copy(source / name, job_dir(root) / name)


@owner_data.owner_instance("tracker/jobs")
def test_there_are_real_claims_files_to_test_with():
    assert len(_real_drafts()) >= 7


@pytest.mark.parametrize("source", _real_drafts(), ids=lambda path: path.name[:30])
def test_a_real_claims_file_and_case_yaml_with_verbatim_fact_sheet_quotes_pass(root, capsys, source):
    """Quotes of the fact sheet are not new outbound text: running the guard over the whole file failed seven of nine."""
    _install_real_draft(root, source)
    assert guard_cli(root, JOB) == 0, capsys.readouterr().out


@owner_data.owner_instance("tracker/jobs")
def test_at_least_five_real_claims_files_failed_the_old_whole_text_guard():
    """Guards this test file: the cases above only mean something if the old way failed on real files."""
    fact = (REPO / "profile" / "fact-sheet.md").read_text(encoding="utf-8")
    terms = guard.load_terms(REPO / "profile" / "confidential-terms.txt")
    config = guard.load_config(REPO)
    failing = [d for d in _real_drafts() if guard.check_outbound((d / "claims.md").read_text(encoding="utf-8"), fact, terms, config=config)]
    assert len(failing) >= 5


def test_a_claims_file_with_no_traced_row_is_a_finding(root, capsys):
    (job_dir(root) / "claims.md").write_text("# Claims\n\n- everything is fine\n")
    assert guard_cli(root, JOB) == 1
    assert "claims.md: no claim row cites a fact-sheet quote" in capsys.readouterr().out


def test_a_case_yaml_with_a_money_amount_in_why_is_a_finding_without_the_amount(root, capsys):
    text = (job_dir(root) / "case.yaml").read_text()
    (job_dir(root) / "case.yaml").write_text(text.replace("why:", "why: I earn $987,654 and want a bigger bonus.\nold_why:", 1))
    assert guard_cli(root, JOB) == 1
    out = capsys.readouterr().out
    assert "case.yaml:" in out and "987" not in out and "$" not in out


def test_case_yaml_that_is_not_yaml_is_a_finding_without_an_excerpt(root, capsys):
    (job_dir(root) / "case.yaml").write_text("why: [unclosed SECRET-EXCERPT\n")
    assert guard_cli(root, JOB) == 1
    out = capsys.readouterr().out
    assert "case.yaml: is not valid YAML" in out and "SECRET" not in out


def test_a_fit_source_that_is_not_a_fact_sheet_quote_is_a_finding(root, capsys):
    text = (job_dir(root) / "case.yaml").read_text()
    first_source = next(line for line in text.splitlines() if "source:" in line)
    (job_dir(root) / "case.yaml").write_text(text.replace(first_source, "    source: invented quote that is nowhere in the sheet", 1))
    assert guard_cli(root, JOB) == 1
    assert "not found verbatim" in capsys.readouterr().out


HIGHLIGHT_BULLETS = [
    "Led a 40-person platform org through a full re-architecture (Vandelay)",
    "Shipped an AI-assisted review tool used by every team (Initech)",
    "Built the hiring plan for a new AI-native team (Vandelay, Initech)",
    "Cut cycle time with a single shared release process (Vandelay)",
]


def test_markdown_bullets_returns_the_highlights_bullets_in_order():
    from jobfinder import highlights
    text = "# Name\n\n## Highlights for VP Engineering\n\n" + "\n".join(f"- {b}" for b in HIGHLIGHT_BULLETS) + "\n\n## Experience\n\n- Did a thing at Vandelay\n"
    assert highlights.markdown_bullets(text) == HIGHLIGHT_BULLETS


def test_markdown_bullets_is_empty_when_the_resume_has_only_a_summary():
    from jobfinder import highlights
    assert highlights.markdown_bullets("# Name\n\n## Summary\n\n- A bullet\n\n## Experience\n\n- Another\n") == []


def test_markdown_bullets_never_returns_experience_bullets():
    from jobfinder import highlights
    text = "## Highlights for X\n\nNo bullets here.\n\n## Experience\n\n- Experience bullet one\n- Experience bullet two\n"
    assert highlights.markdown_bullets(text) == []


def test_markdown_bullets_reads_only_the_first_highlights_section():
    from jobfinder import highlights
    text = "## Highlights for A\n\n- one (Vandelay)\n\n## Highlights for B\n\n- two (Vandelay)\n"
    assert highlights.markdown_bullets(text) == ["one (Vandelay)"]


def test_markdown_bullets_joins_an_indented_continuation_line_onto_its_bullet():
    from jobfinder import highlights
    text = "## Highlights for X\n\n- Cut release cycle time by 40%\n  across three plants (Vandelay)\n- Second bullet (Initech)\n\n## Experience\n\n- Did a thing\n"
    assert highlights.markdown_bullets(text) == ["Cut release cycle time by 40% across three plants (Vandelay)", "Second bullet (Initech)"]


def test_a_continuation_line_ends_at_a_blank_line_a_heading_or_an_unindented_line():
    from jobfinder import highlights
    text = "## Highlights for X\n\n- One\n\n  stray indented paragraph\n- Two\nunindented text\n  after it\n\n## Experience\n\n- Did a thing\n  and more\n"
    assert highlights.markdown_bullets(text) == ["One", "Two"]


def test_markdown_bullets_accepts_the_markers_the_resume_tab_accepts():
    from jobfinder import highlights
    text = "## Highlights for X\n\n+ Plus bullet (Vandelay)\n1. Numbered bullet (Initech)\n2) Paren bullet (Vandelay)\n\n## Experience\n\n- Did a thing\n"
    assert highlights.markdown_bullets(text) == ["Plus bullet (Vandelay)", "Numbered bullet (Initech)", "Paren bullet (Vandelay)"]


def test_a_horizontal_rule_inside_highlights_is_not_a_bullet():
    from jobfinder import highlights
    text = "## Highlights for X\n\n- One (Vandelay)\n\n---\n\n- Two (Vandelay)\n\n## Experience\n\n- Did a thing\n"
    assert highlights.markdown_bullets(text) == ["One (Vandelay)", "Two (Vandelay)"]


def test_a_wrapped_highlights_bullet_is_checked_for_repeats_on_its_whole_text():
    from jobfinder import highlights
    text = ("## Highlights for X\n\n- Led the platform\n  re-architecture across three plants (Vandelay)\n\n## Experience\n\n"
            "- Led the platform re-architecture across three plants\n")
    assert highlights.markdown_findings(text, "X") == [(3, highlights.RULE_REPEAT)]


def test_a_plus_or_numbered_highlights_bullet_that_repeats_experience_is_a_finding():
    from jobfinder import highlights
    text = "## Highlights for X\n\n1. Led the platform re-architecture across three plants (Vandelay)\n\n## Experience\n\n+ Led the platform re-architecture across three plants\n"
    assert highlights.markdown_findings(text, "X") == [(3, highlights.RULE_REPEAT)]


def test_the_link_placeholder_does_not_trip_the_guard(root, capsys):
    path = job_dir(root) / "cover.md"
    assert PLACEHOLDER in path.read_text()
    assert guard_cli(root, JOB) == 0


# ---- the site is off: strip_case_link leaves no broken link, separator or empty href ----

@pytest.mark.parametrize("text,expected", [
    ('a@b.c · <a href="{{CASE_LINK}}">case study</a>\n', "a@b.c\n"),  # the element goes with the separator before it
    ('<p>a@b.c | <a class="x" href="{{CASE_LINK}}">case study</a></p>\n', "<p>a@b.c</p>\n"),
    ("{{CASE_LINK}} | linkedin\n", "linkedin\n"),  # a separator after a placeholder at line start goes
    ("<p>{{CASE_LINK}} · linkedin</p>\n", "<p>linkedin</p>\n"),
    ("[case study]({{CASE_LINK}})\n", ""),  # an empty markdown link goes, and the line it leaves empty
    ("a@b.c · [case study]({{CASE_LINK}})\n", "a@b.c\n"),
    ("Springfield · a@b.c · {{CASE_LINK}}\n", "Springfield · a@b.c\n"),  # unchanged behaviour
    ("Case study: {{CASE_LINK}}\n", ""),
    ("Jordan\n{{CASE_LINK}}\n", "Jordan\n"),
])
def test_the_placeholder_goes_with_its_link_markup_and_one_separator(text, expected):
    stripped, inside = tailor_guard.strip_case_link_checked(text)
    assert stripped == expected and inside == []
    assert tailor_guard.strip_case_link(text) == expected
    assert "{{" not in stripped and 'href=""' not in stripped and "]()" not in stripped


def test_a_placeholder_inside_a_sentence_is_removed_alone_and_reported_by_line():
    text = "Dear team,\nSee how I would start at {{CASE_LINK}}.\nJordan\n"
    stripped, inside = tailor_guard.strip_case_link_checked(text)
    assert stripped == "Dear team,\nSee how I would start at .\nJordan\n"  # nothing but the placeholder is removed
    assert inside == [2]


def test_a_placeholder_at_line_start_that_opens_a_sentence_is_reported():
    stripped, inside = tailor_guard.strip_case_link_checked("{{CASE_LINK}} is my case study.\n")
    assert stripped == " is my case study.\n" and inside == [1]


# ---- site off: a label goes with its link, a line with other visible text is never dropped, the HTML stays balanced ----

REAL_HEADER = ('<p class="contact">Springfield · <a href="mailto:a@b.com">a@b.com</a> · <a href="https://github.com/x">github.com/x</a>'
               '<br>How this application was put together: <a href="{{CASE_LINK}}">{{CASE_LINK}}</a></p>\n')
REAL_HEADER_STRIPPED = ('<p class="contact">Springfield · <a href="mailto:a@b.com">a@b.com</a> · <a href="https://github.com/x">github.com/x</a>'
                        '</p>\n')


@pytest.mark.parametrize("text,expected", [
    (REAL_HEADER, REAL_HEADER_STRIPPED),  # the real header: the contact line stays, label and link go
    ("Springfield, MI · a@b.com · Case study: {{CASE_LINK}}\n", "Springfield, MI · a@b.com\n"),
    ("Springfield · a@b.com · Case study: {{CASE_LINK}} · github.com/x\n", "Springfield · a@b.com · github.com/x\n"),
    ("Case study: {{CASE_LINK}} · gh\n", "gh\n"),
    ('<p class="contact">Springfield · <a href="https://g">gh</a><br>{{CASE_LINK}}</p>\n', '<p class="contact">Springfield · <a href="https://g">gh</a></p>\n'),
    ('<p class="contact">Springfield · gh\n<br>How this application was put together: <a href="{{CASE_LINK}}">x</a></p>\n<h2>H</h2>\n',
     '<p class="contact">Springfield · gh\n</p>\n<h2>H</h2>\n'),  # the closing tag on the label's line is kept
    ('<p class="closer">Case study: {{CASE_LINK}}</p>\n', ""),  # an empty element that held only the label goes with it
    ('<p><strong>Case study:</strong> <a href="{{CASE_LINK}}">here</a> · gh</p>\n', "<p><strong></strong>gh</p>\n"),
])
def test_a_label_goes_with_its_link_and_the_rest_of_the_line_stays(text, expected):
    stripped, inside = tailor_guard.strip_case_link_checked(text)
    assert stripped == expected and inside == []
    assert "{{" not in stripped


# Replaces the tests that pinned the old heuristic (a closing sentence before the link was removed, and any phrase before a colon was taken as a label):
# only a listed label is removed now, and any other text before the link stays and is reported.
def test_a_closing_sentence_that_holds_the_link_keeps_its_words_and_the_line_is_reported():
    text = "Dear team,\nI would welcome a conversation about how I could help grow. More about my work, including the system that prepared this application, is here: {{CASE_LINK}}\nJordan\n"
    stripped, inside = tailor_guard.strip_case_link_checked(text)
    assert stripped == ("Dear team,\nI would welcome a conversation about how I could help grow. More about my work, including the system that prepared this application, is here: \n"
                        "Jordan\n")
    assert inside == [2]


def test_a_line_of_only_a_listed_label_and_link_is_dropped_without_a_note_and_any_other_phrase_stays():
    assert tailor_guard.strip_case_link_checked("A\n\nCase study: {{CASE_LINK}}\n\nJordan\n") == ("A\n\n\nJordan\n", [])
    stripped, inside = tailor_guard.strip_case_link_checked("A\n\nMore about my work is here: {{CASE_LINK}}\n\nJordan\n")
    assert stripped == "A\n\nMore about my work is here: \n\nJordan\n" and inside == [3]


def test_the_stripped_html_keeps_every_open_tag_closed():
    html = "<body>\n<p>\nSpringfield · gh<br>Case study: <a href=\"{{CASE_LINK}}\">x</a>\n</p>\n</body>\n"
    stripped, _ = tailor_guard.strip_case_link_checked(html)
    assert stripped.count("<p>") == stripped.count("</p>") == 1 and "Case study" not in stripped


# ---- the site is off: case.yaml and link-intro.txt are optional, and checked when they are there ----

def _site_off(root):
    path = root / "profile" / "owner.yaml"
    path.write_text(path.read_text().replace("site_url: https://cases.example.com", "site_url: null"))


def test_required_files_drop_case_yaml_only_with_the_site_off():
    assert "case.yaml" in tailor_guard.required_files(True) and tailor_guard.required_files(True) == tailor_guard.REQUIRED_FILES
    assert tailor_guard.required_files(False) == ("resume.html", "resume.md", "cover.md", "claims.md")


def test_with_the_site_off_a_draft_with_no_case_yaml_and_no_intro_is_clean(root, capsys):
    _site_off(root)
    (job_dir(root) / "case.yaml").unlink()
    (job_dir(root) / "link-intro.txt").unlink(missing_ok=True)
    assert guard_cli(root, JOB) == 0
    assert capsys.readouterr().out.strip() == "guard: clean"


def test_with_the_site_off_a_case_yaml_that_is_there_is_still_checked(root, capsys):
    _site_off(root)
    (job_dir(root) / "case.yaml").write_text("not: [valid\n")
    assert guard_cli(root, JOB) == 1
    assert "case.yaml: is not valid YAML" in capsys.readouterr().out


def test_with_the_site_on_a_missing_case_yaml_is_still_a_finding(root, capsys):
    (job_dir(root) / "case.yaml").unlink()
    assert guard_cli(root, JOB) == 1
    assert "case.yaml: is missing" in capsys.readouterr().out


# ---- site off: the strip never deletes more than the link, its markup, one separator and a short label ----

@pytest.mark.parametrize("sep", ["&middot;", "&#183;", "&#xB7;", "&#xb7;", "&bull;", "&#8226;", "&vert;", "&#124;", "&nbsp;&middot;&nbsp;", "&#160;&bull; "])
def test_an_entity_separator_is_a_label_boundary_and_the_contact_text_stays(sep):
    text = f'<p class="contact">City · <a href="mailto:a@b.com">a@b.com</a> {sep} Case study: <a href="{{{{CASE_LINK}}}}">link</a></p>\n'
    stripped, inside = tailor_guard.strip_case_link_checked(text)
    assert stripped == '<p class="contact">City · <a href="mailto:a@b.com">a@b.com</a></p>\n' and inside == []


@pytest.mark.parametrize("sep", ["&middot;", "&#183;", "&bull;", "&vert;", "&nbsp;&middot;&nbsp;"])
def test_no_entity_separator_is_left_dangling_before_the_link_or_at_the_line_start(sep):
    before = f'<p>City {sep} a@b.com {sep} <a href="{{{{CASE_LINK}}}}">Case study</a></p>\n'
    assert tailor_guard.strip_case_link_checked(before) == ("<p>City " + sep + " a@b.com</p>\n", [])
    opening = f'<p>{{{{CASE_LINK}}}} {sep} linkedin</p>\n'
    assert tailor_guard.strip_case_link_checked(opening) == ("<p>linkedin</p>\n", [])


@pytest.mark.parametrize("text,expected,reported", [
    ("City, a@b.com, Case study: {{CASE_LINK}}\n", "City, a@b.com\n", False),  # the label is the text after the last comma
    ("<p>Phone 555, Case study: <a href=\"{{CASE_LINK}}\">x</a></p>\n", "<p>Phone 555</p>\n", False),
    ("a@b.com, linkedin.com/in/x, Case study: {{CASE_LINK}}\n", "a@b.com, linkedin.com/in/x\n", False),
    ("Phone 555 1234 Case study: {{CASE_LINK}}\n", "Phone 555 1234 Case study: \n", True),  # cannot tell: only the link goes
    ("Links: a.com, b.com and the case study: {{CASE_LINK}}\n", "Links: a.com, b.com and the case study: \n", True),
    ('<p><a href="mailto:a@b.com">a@b.com</a> Case study: <a href="{{CASE_LINK}}">x</a></p>\n', '<p><a href="mailto:a@b.com">a@b.com</a> Case study: </p>\n', True),
])
def test_a_label_that_does_not_look_like_a_label_is_never_deleted(text, expected, reported):
    stripped, inside = tailor_guard.strip_case_link_checked(text)
    assert stripped == expected and inside == ([1] if reported else [])


def test_a_link_in_brackets_inside_prose_is_removed_alone_and_the_line_is_reported():
    # Replaces the paren-label tests: no narrowing at a bracket; the prose and the bracket words stay.
    stripped, inside = tailor_guard.strip_case_link_checked("<p>Read it (case study: {{CASE_LINK}}) please.</p>\n")
    assert stripped == "<p>Read it (case study: ) please.</p>\n" and inside == [1]
    stripped, inside = tailor_guard.strip_case_link_checked("<p>Read it (case study: {{CASE_LINK}} and more.</p>\n")
    assert stripped == "<p>Read it (case study:  and more.</p>\n" and inside == [1]


def test_an_anchor_split_over_lines_loses_only_its_placeholder_and_the_line_is_reported():
    # Replaces the multi-line anchor join: a match never crosses a newline, so the text of the anchor stays.
    text = 'A\n<p>Springfield · <a href="{{CASE_LINK}}">\nCase study</a></p>\nB\n'
    stripped, inside = tailor_guard.strip_case_link_checked(text)
    assert stripped == 'A\n<p>Springfield · <a href="">\nCase study</a></p>\nB\n' and inside == [2]


def test_a_placeholder_in_an_attribute_that_is_not_matched_whole_is_reported():
    stripped, inside = tailor_guard.strip_case_link_checked('A\n<a\n  href="{{CASE_LINK}}">Case study</a>\nB\n')
    assert "{{" not in stripped and inside == [3]  # an empty href may remain: the owner is told which line to read


@pytest.mark.parametrize("text,expected", [
    ('<html><body><h1>Jordan Example</h1><p>Built a team from zero to 12.</p><p class="closer">Case study: {{CASE_LINK}}</p></body></html>\n',
     '<html><body><h1>Jordan Example</h1><p>Built a team from zero to 12.</p><p class="closer"></p></body></html>\n'),
    ('<p class="contact">City · a@b.com</p><p>Case study: <a href="{{CASE_LINK}}">x</a></p>\n', '<p class="contact">City · a@b.com</p><p></p>\n'),
])
def test_a_label_never_reaches_back_across_a_block_tag(text, expected):
    stripped, inside = tailor_guard.strip_case_link_checked(text)
    assert stripped == expected and inside == []


def test_a_phrase_that_is_not_a_listed_label_stays_in_its_list_item():
    stripped, inside = tailor_guard.strip_case_link_checked("<li>Led a team</li><li>More about my work: {{CASE_LINK}}</li>\n")
    assert stripped == "<li>Led a team</li><li>More about my work: </li>\n" and inside == [1]
