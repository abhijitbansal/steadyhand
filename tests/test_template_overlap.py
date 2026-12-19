"""The owner-overlap gate (Steadyhand release plan, gate A1): a shipped text file that shares many six-word runs, or many distinctive
numbers, with the fact sheet, the master resume or an archetype resume is a finding, even when the employers are renamed.
Every text below is invented (Jane Doe, Example Co); the findings carry a path and a count, never text."""
import re

import pytest

from jobfinder import cli, template_overlap
from tests.test_template_export import MANIFEST, git

FACT_SHEET = """# Fact sheet

## Identity

Jane Doe · Springfield

## Example Co: Head of Widget Platform. 2019 to 2024, Springfield

- Rebuilt the widget intake pipeline so that every incoming order reached the packing floor within nine minutes of payment.
- Taught forty clerks to read the new dashboards, then handed the weekly review of late parcels to a rotating pair of shift leads.
- Negotiated a three year freight contract with carriers that lowered the cost per pallet while keeping the delivery window intact.
- Introduced a red tag audit for every damaged crate, which cut the number of returned crates in the second quarter of the program.
"""

MASTER = """# Jane Doe

## Highlights

- Ran the harbour logistics desk for a mid sized exporter and rewrote the customs checklist used by every night shift supervisor.
- Mentored nine junior planners through their first peak season, pairing each with a veteran from the cold storage team.
"""

ARCHETYPE_HTML = """<html><body><h1>Jane Doe</h1><ul>
<li>Designed the seasonal staffing model that matched forklift operators to inbound container arrivals across three depots.</li>
<li>Replaced the paper roster with a shared calendar and trained every depot lead to publish it before the Friday cutoff.</li>
</ul></body></html>
"""


def _write(root, rel, text):
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return path


@pytest.fixture
def owner_root(tmp_path):
    root = tmp_path / "owner"
    _write(root, "profile/fact-sheet.md", FACT_SHEET)
    _write(root, "profile/owner.yaml", "display_name: Jane Doe\nfile_stem: Jane-Doe\nmaster_resume_dir: profile/resumes/main\n")
    _write(root, "profile/resumes/main/resume.md", MASTER)
    _write(root, "profile/resumes/archetypes/ops-lead/resume.html", ARCHETYPE_HTML)
    return root


@pytest.fixture
def tree(tmp_path):
    out = tmp_path / "export"
    _write(out, "docs/guide.md", "# Guide\n\nNothing personal here, only how the tool is used day to day.\n")
    return out


def _swapped(text):
    return text.replace("Example Co", "Initech Ltd").replace("Springfield", "Shelbyville")


def test_a_clean_tree_has_no_findings(owner_root, tree):
    assert template_overlap.scan(tree, owner_root) == []


def test_a_fact_sheet_copy_with_names_swapped_is_flagged_by_path_and_count_only(owner_root, tree):
    _write(tree, "tests/fixtures/resume.md", _swapped(FACT_SHEET))
    findings = template_overlap.scan(tree, owner_root)
    assert len(findings) == 1
    match = re.fullmatch(r"tests/fixtures/resume\.md: overlap-runs (\d+)", findings[0])
    assert match and int(match.group(1)) >= template_overlap.MIN_RUNS
    assert not any(word in findings[0].lower() for word in ("pallet", "widget", "crate", "jane"))


@pytest.mark.parametrize("source", [MASTER, ARCHETYPE_HTML], ids=["master-resume", "archetype-html"])
def test_a_copy_of_the_master_or_an_archetype_resume_is_flagged(owner_root, tree, source):
    # The master folder is named in owner.yaml (profile/resumes/main); the archetype resume is html, read as text without its tags.
    _write(tree, "tests/fixtures/copy.md", source.replace("Jane Doe", "Alex Roe") * 3)
    assert [f.rsplit(" ", 1)[0] for f in template_overlap.scan(tree, owner_root)] == ["tests/fixtures/copy.md: overlap-runs"]


def test_shared_headings_and_a_short_phrase_are_ordinary_boilerplate(owner_root, tree):
    _write(tree, "examples/fact-sheet.md", "# Fact sheet\n\n## Identity\n\nJane Doe · Anytown\n\n## Roles\n\n"
           "- Rebuilt the widget intake pipeline so that every order shipped on time.\n- Taught forty clerks to read the dashboards.\n")
    assert template_overlap.scan(tree, owner_root) == []


def test_a_file_just_under_the_run_threshold_passes_and_one_at_it_fails(owner_root, tree):
    words = re.findall(r"[a-z0-9]+", FACT_SHEET.lower())
    runs_needed = template_overlap.MIN_RUNS
    # n consecutive source words give n - 5 six-word runs.
    _write(tree, "docs/under.md", " ".join(words[: runs_needed + 4]))
    _write(tree, "docs/at.md", " ".join(words[: runs_needed + 5]))
    assert template_overlap.scan(tree, owner_root) == ["docs/at.md: overlap-runs %d" % runs_needed]


def test_distinctive_numbers_at_the_threshold_are_flagged_and_one_fewer_is_not(owner_root, tmp_path):
    figures = [f"{3000 + 111 * i}" for i in range(template_overlap.MIN_NUMBERS + 3)]
    _write(owner_root, "profile/fact-sheet.md", "## Example Co: Head. 2019 to 2024\n\nFigures " + " ".join(figures) + "\n")
    out = tmp_path / "numbers"
    _write(out, "docs/a.md", "Figures: " + " and ".join(figures[: template_overlap.MIN_NUMBERS]) + "\n")
    _write(out, "docs/b.md", "Figures: " + " and ".join(figures[: template_overlap.MIN_NUMBERS - 1]) + "\n")
    assert template_overlap.scan(out, owner_root) == [f"docs/a.md: overlap-numbers {template_overlap.MIN_NUMBERS}"]


def test_money_percent_plus_and_suffix_forms_count_as_numbers(owner_root, tmp_path):
    _write(owner_root, "profile/fact-sheet.md", "Saved $4.2M, 137 sites, 2,350 orders, 18,000 units, 61% faster, 340+ people, 7.5k parcels.\n")
    out = tmp_path / "forms"
    _write(out, "docs/a.md", "Figures: $4.2M and 137 and 2,350 and 18,000 and 61% and 340+ and 7.5k.\n")
    assert template_overlap.scan(out, owner_root, min_numbers=7) == ["docs/a.md: overlap-numbers 7"]


def test_small_numbers_and_years_are_never_distinctive(owner_root, tmp_path):
    _write(owner_root, "profile/fact-sheet.md", "Years 2019 2020 2021 2022 2023 2024 and counts 12 27 45 90 100.\n")
    out = tmp_path / "years"
    _write(out, "docs/a.md", "2019 2020 2021 2022 2023 2024 12 27 45 90 100 1999 2005 2010\n")
    assert template_overlap.scan(out, owner_root) == []


def test_binary_and_lock_files_are_not_read(owner_root, tree):
    text = _swapped(FACT_SHEET).encode()
    (tree / "docs" / "shot.png").write_bytes(b"\x89PNG\r\n\x1a\n\x00" + text + b"\xff")
    _write(tree, "uv.lock", _swapped(FACT_SHEET))
    _write(tree, "site/package-lock.json", _swapped(FACT_SHEET))
    assert template_overlap.scan(tree, owner_root) == []


def test_no_owner_files_mean_no_findings(tmp_path, tree):
    _write(tree, "docs/copy.md", _swapped(FACT_SHEET))
    assert template_overlap.scan(tree, tmp_path / "nowhere") == []


def test_every_resume_folder_under_profile_is_a_source(owner_root, tree):
    _write(owner_root, "profile/resumes/2026-old/resume.md", MASTER.replace("harbour", "river"))
    _write(tree, "tests/copy.md", MASTER.replace("harbour", "river") * 2)
    assert len(template_overlap.scan(tree, owner_root)) == 1


def test_the_export_refuses_on_an_overlap_and_writes_nothing(tmp_path, capsys):
    root = tmp_path / "private"
    _write(root, "template/manifest.yaml", MANIFEST.replace("  - jobfinder/**\n", "  - jobfinder/**\n  - tests/**\n"))
    _write(root, "jobfinder/a.py", "VALUE = 1\n")
    _write(root, "profile/owner.yaml", "display_name: Quentin Marlowe\nfile_stem: Quentin-Marlowe\n")
    _write(root, "profile/fact-sheet.md", FACT_SHEET)
    _write(root, "tests/fixture.md", _swapped(FACT_SHEET))
    git(root, "init", "-q")
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", "init")
    out = tmp_path / "steadyhand"
    assert cli.main(["--root", str(root), "template", "export", "--out", str(out)]) == 1
    printed = capsys.readouterr().out
    assert re.search(r"tests/fixture\.md: overlap-runs \d+", printed) and "nothing written" in printed
    assert "pallet" not in printed and not out.exists()


def test_an_overlap_finding_masks_an_owner_term_in_the_file_name(owner_root, tree):
    _write(tree, "tests/fixtures/marlowe-resume.md", _swapped(FACT_SHEET))
    findings = template_overlap.scan(tree, owner_root, mask=lambda rel: rel.replace("marlowe", "***"))
    assert len(findings) == 1 and findings[0].startswith("tests/fixtures/***-resume.md: overlap-runs ")


def test_the_export_never_prints_an_owner_term_found_in_an_overlap_path(tmp_path, capsys):
    root = tmp_path / "private"
    _write(root, "template/manifest.yaml", MANIFEST.replace("  - jobfinder/**\n", "  - jobfinder/**\n  - tests/**\n"))
    _write(root, "jobfinder/a.py", "VALUE = 1\n")
    _write(root, "profile/owner.yaml", "display_name: Quentin Marlowe\nfile_stem: Quentin-Marlowe\n")
    _write(root, "profile/fact-sheet.md", FACT_SHEET)
    _write(root, "tests/Marlowe-resume.md", _swapped(FACT_SHEET))
    git(root, "init", "-q")
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", "init")
    out = tmp_path / "steadyhand"
    assert cli.main(["--root", str(root), "template", "export", "--out", str(out)]) == 1
    printed = capsys.readouterr().out
    assert re.search(r"tests/\*\*\*-resume\.md: overlap-runs \d+", printed), printed
    assert "Marlowe" not in printed and "marlowe" not in printed.lower() and not out.exists()


def test_style_and_script_blocks_of_an_owner_html_resume_are_not_career_text(owner_root, tmp_path):
    values = [3000 + 111 * i for i in range(template_overlap.MIN_NUMBERS + 2)]
    css = "".join(f".c{i} {{ width: {v}px; }}\n" for i, v in enumerate(values))
    _write(owner_root, "profile/resumes/archetypes/ops-lead/resume.html",
           f"<html><head><style>{css}</style><script>var sizes = [{', '.join(map(str, values))}];</script></head><body><p>Hello.</p></body></html>")
    out = tmp_path / "css"
    _write(out, "site/app/theme.css", css)
    _write(out, "site/app/sizes.js", f"var sizes = [{', '.join(map(str, values))}];")
    assert template_overlap.scan(out, owner_root) == []
