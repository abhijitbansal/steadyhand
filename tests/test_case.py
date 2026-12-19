import shutil
from pathlib import Path

import pytest
import yaml

from jobfinder import case, cli, replay, store

FIXTURE = Path(__file__).parent / "fixtures" / "site_tracker"
JOB = "2026-10-01-acme-ai-vp-engineering"
ROW = {"need": "Grow a platform team", "evidence": "Built a team from zero to 12", "source": "started from nothing → built team to 12"}


@pytest.fixture
def root(tmp_path):
    shutil.copytree(FIXTURE, tmp_path / "t")
    return tmp_path / "t"


def _job(root):
    return root / "tracker" / "jobs" / JOB


def _write(root, why="Acme builds agents. This shows how one is run.", rows=None):
    rows = [ROW, ROW, ROW] if rows is None else rows
    lines = [f"why: {why!r}", "fit:"]
    for r in rows:
        lines += [f"  - need: {r['need']!r}", f"    evidence: {r['evidence']!r}", f"    source: {r['source']!r}"]
    (_job(root) / "case.yaml").write_text("\n".join(lines) + "\n", encoding="utf-8")


def test_fixture_case_is_valid(root):
    assert case.case_errors(root, _job(root)) == []


def test_missing_file_is_an_error(root):
    (_job(root) / "case.yaml").unlink()
    assert case.case_errors(root, _job(root)) == [f"{JOB}: case.yaml missing"]
    with pytest.raises(store.TrackerError):
        case.load_case(_job(root))


def test_untraced_source_is_a_finding(root):
    _write(root, rows=[ROW, ROW, {**ROW, "source": "Led a team of 900 engineers"}])
    assert "fit[2].source not found verbatim in profile/fact-sheet.md" in case.case_errors(root, _job(root))


def test_source_whitespace_is_normalised_but_curly_quotes_are_not(root):
    assert replay.traced("started from   nothing →\nbuilt team to 12", "x started from nothing → built team to 12 y")
    assert not replay.traced("“started from nothing”", "x started from nothing y")
    assert not replay.traced("", "anything")


def test_over_budget_why(root):
    _write(root, why="One. Two. Three. Four.")
    assert "why has more than 3 sentences" in case.case_errors(root, _job(root))
    _write(root, why="A" * 421)
    assert any(e.startswith("why is longer than 420 characters") for e in case.case_errors(root, _job(root)))


def test_row_count_budget(root):
    _write(root, rows=[ROW, ROW])
    assert "fit needs 3-4 rows (has 2)" in case.case_errors(root, _job(root))
    _write(root, rows=[ROW] * 5)
    assert "fit needs 3-4 rows (has 5)" in case.case_errors(root, _job(root))


def test_word_budget(root):
    long = {**ROW, "need": "one two three four five six seven eight nine ten eleven twelve thirteen"}
    _write(root, rows=[long, ROW, ROW])
    assert "fit[0].need is longer than 12 words" in case.case_errors(root, _job(root))


def test_guard_hit_in_evidence_and_why(root):
    _write(root, why="I want a bonus.", rows=[{**ROW, "evidence": "Saved $9M"}, ROW, ROW])
    errors = case.case_errors(root, _job(root))
    assert any(e.startswith("why: ") and "comp term: bonus" in e for e in errors)
    assert any(e.startswith("fit[0].evidence: ") and "not in fact sheet" in e for e in errors)


def test_shape_errors(root):
    (_job(root) / "case.yaml").write_text("why: ok\nfit: nope\nextra: 1\n", encoding="utf-8")
    errors = case.case_errors(root, _job(root))
    assert "fit must be a list of rows" in errors
    (_job(root) / "case.yaml").write_text("- a\n", encoding="utf-8")
    assert case.case_errors(root, _job(root)) == [f"{JOB}/case.yaml: top level must be a mapping"]
    _write(root, rows=[{"need": "", "evidence": "x", "source": "now used by 300+ people"}, ROW, ROW])
    assert "fit[0].need must be a non-empty string" in case.case_errors(root, _job(root))


def test_show_system_accepts_a_boolean_and_refuses_anything_else(root):
    base = ("why: ok\nfit:\n  - {need: a, evidence: b, source: 'now used by 300+ people'}\n"
            "  - {need: a, evidence: b, source: 'now used by 300+ people'}\n"
            "  - {need: a, evidence: b, source: 'now used by 300+ people'}\n")
    (_job(root) / "case.yaml").write_text(base + "show_system: false\n", encoding="utf-8")
    assert case.case_errors(root, _job(root)) == []
    (_job(root) / "case.yaml").write_text(base + "show_system: 'no'\n", encoding="utf-8")
    assert "show_system must be true or false" in case.case_errors(root, _job(root))


def test_unknown_key_is_rejected(root):
    (_job(root) / "case.yaml").write_text(
        "why: ok\nfit:\n  - {need: a, evidence: b, source: 'now used by 300+ people'}\n"
        "  - {need: a, evidence: b, source: 'now used by 300+ people'}\n"
        "  - {need: a, evidence: b, source: 'now used by 300+ people'}\nscore: 99\n", encoding="utf-8")
    assert "unknown key(s): score" in case.case_errors(root, _job(root))


def test_validate_cases_prefixes_path_and_skips_folders_without_a_file(root):
    _write(root, why="One. Two. Three. Four.")
    errors = case.validate_cases(root)
    assert errors == [f"tracker/jobs/{JOB}/case.yaml: why has more than 3 sentences"]


def test_cli_validate_reports_case_findings(root, capsys):
    assert cli.main(["--root", str(root), "validate"]) == 0
    _write(root, rows=[ROW, ROW, {**ROW, "source": "never written"}])
    assert cli.main(["--root", str(root), "validate"]) == 1
    assert "case.yaml: fit[2].source not found verbatim" in capsys.readouterr().out


@pytest.mark.parametrize("text,count", [
    ("One. Two. Three. Four", 4),
    ('He said "go." Then left. Then came. Then sat.', 4),
    ("One. Two. Three. “Four.”", 4),
    ("We use e.g. agents. Two. Three.", 3),
    ("Dr. Who i.e. a doctor, vs. none. Two.", 2),
    ("One. Two. Three.", 3),
    ("", 0),
])
def test_sentence_count(text, count):
    assert case.sentence_count(text) == count


def test_why_boundaries_pass_at_exactly_three_sentences_and_420_chars(root):
    _write(root, why="One. Two. Three.")
    assert case.case_errors(root, _job(root)) == []
    _write(root, why="A" * 420)
    assert case.case_errors(root, _job(root)) == []
    _write(root, why="One. Two. Three. Four")
    assert "why has more than 3 sentences" in case.case_errors(root, _job(root))


@pytest.mark.parametrize("quote", ["built team to 2", "used by 50", "a", "AI … 5"])
def test_traced_rejects_truncated_numbers_and_fragments(quote):
    sheet = "- Growth: started from nothing → built team to 12.\n- AI harness now used by 300+ people."
    assert not replay.traced(quote, sheet)


def test_traced_number_edges():
    assert not replay.traced("built team to 12.", "built team to 12.5 people")
    assert replay.traced("built team to 12.", "built team to 12. Then more")
    assert not replay.traced("$2M", "saved $2M5")
    assert not replay.traced("$2M", "saved x$2M")
    assert replay.traced("saved $2M+ (", "saved $2M+ (Shelbyville)")


def test_source_fragments_need_two_words_each(root):
    _write(root, rows=[{**ROW, "source": "started from nothing … team … 12"}, ROW, ROW])
    assert "fit[0].source fragments need at least 2 words each" in case.case_errors(root, _job(root))


def test_traced_accepts_boundary_aligned_and_rewrapped_quotes():
    sheet = "- Growth: started from nothing → built team to 12.\n- AI harness now used by 300+ people."
    assert replay.traced("built team   to\n12", sheet)
    assert replay.traced("used by 300+ …  built team to 12", sheet)


def test_claims_map_shares_the_boundary_rule():
    sheet = "- Growth: built team to 12.\n"
    assert replay._claim_findings([{"claim": "c", "evidence": '"built team to 12"'}], sheet) == []
    assert replay._claim_findings([{"claim": "c", "evidence": '"built team to 2"'}], sheet) != []


def test_source_needs_three_words(root):
    _write(root, rows=[{**ROW, "source": "Growth"}, ROW, ROW])
    assert "fit[0].source needs at least 3 words" in case.case_errors(root, _job(root))


def test_evidence_numbers_must_come_from_source(root):
    _write(root, rows=[{**ROW, "evidence": "Saved 9M"}, ROW, ROW])
    assert "fit[0].evidence: number not in source" in case.case_errors(root, _job(root))
    _write(root, rows=[{**ROW, "evidence": "Went from 0 → 12"}, ROW, ROW])
    assert "fit[0].evidence: number not in source" in case.case_errors(root, _job(root))
    _write(root, rows=[{**ROW, "evidence": "Team of 12"}, ROW, ROW])
    assert case.case_errors(root, _job(root)) == []


def test_city_word_in_why_is_a_finding_that_never_names_the_city(root):
    _write(root, why="Acme builds agents. I run one from SPRINGFIELD today.")
    errors = case.case_errors(root, _job(root))
    assert "why: names the home city; the web copy never carries it" in errors
    assert not any("springfield" in e.lower() for e in errors)


def test_city_word_in_fit_evidence_and_need_is_a_finding(root):
    _write(root, rows=[{**ROW, "evidence": "Built a Springfield team from zero to 12"}, {**ROW, "need": "Lead the springfield office"}, ROW])
    errors = case.case_errors(root, _job(root))
    assert "fit[0].evidence: names the home city; the web copy never carries it" in errors
    assert "fit[1].need: names the home city; the web copy never carries it" in errors


def test_city_check_is_a_whole_word_match(root):
    _write(root, why="Acme builds agents. Springfieldish is not a word.")
    assert case.case_errors(root, _job(root)) == []


FACT_SHEET = (Path(__file__).parent / "fixtures" / "site_tracker" / "profile" / "fact-sheet.md").read_text(encoding="utf-8")


@pytest.mark.parametrize("source, problems", [
    ("started from nothing → built team to 12", []),
    ("Growth", ["needs at least 3 words", "fragments need at least 2 words each"]),
    ("started from nothing … team … 12", ["fragments need at least 2 words each"]),
    ("Led a team of 900 engineers", ["not found verbatim in profile/fact-sheet.md"]),
    ("   ", []),
])
def test_source_problems_is_the_public_per_source_check(source, problems):
    assert case.source_problems(source, FACT_SHEET) == problems


# ---- page-only Highlights (optional `highlights:` list) ----

HL = [
    {"text": "Grew a team from zero to 12 (Vandelay)", "source": "started from nothing → built team to 12"},
    {"text": "Swapped bought software for in-house tools (Vandelay)", "source": "replacing bought software with in-house tools"},
    {"text": "AI harness used by 300+ people (Vandelay)", "source": "now used by 300+ people"},
    {"text": "Saved $2M+ with in-house tools (Vandelay)", "source": "$2M+ from replacing bought software"},
]
INITECH_HL = {"text": "Led the team behind clinic booking systems across 23 clinics (Initech)", "source": "led the team that built clinic booking systems across 23 clinics"}
DEVOPS_HL = {"text": "Team runs its own release pipeline; ran release company-wide at Initech (Vandelay, Initech)", "source": "the Vandelay team runs its own release pipeline; at Initech ran release for all"}
FIXTURE_CASE = (FIXTURE / "tracker" / "jobs" / JOB / "case.yaml").read_text(encoding="utf-8")
SECTIONED_SHEET = """# Fact sheet (fixture)
## Vandelay Industries — Director. 2023–present, Springfield IL.
- Growth arc: started from nothing → built team to 12 → org peaked at 90+.
### Vandelay scale
- Savings: $2M+ from replacing bought software with in-house tools.
- AI harness/tooling built for the team now used by 300+ people.
- USER NOTE: the Vandelay team runs its own release pipeline; at Initech ran release for all.
## Initech — Director. 2019–2023, Springfield IL.
- USER NOTE: led the team that built clinic booking systems across 23 clinics.
## Identity
Jordan Example · Springfield, IL · fixture@example.com
## Usage rules
- Hiring: hired engineers with teaching experience, with a lesson demo built into the interview.
"""


def _with_highlights(root, items, sections=True):
    """A case.yaml of the fixture plus `highlights`; by default the fact sheet is swapped for one with `## Vandelay Industries — ...` and `## Initech — ...` role headings."""
    if sections:
        (root / "profile" / "fact-sheet.md").write_text(SECTIONED_SHEET, encoding="utf-8")
    (_job(root) / "case.yaml").write_text(FIXTURE_CASE + yaml.safe_dump({"highlights": items}, allow_unicode=True), encoding="utf-8")


def test_valid_highlights_pass_at_four_and_five_items(root):
    _with_highlights(root, HL)
    assert case.case_errors(root, _job(root)) == []
    _with_highlights(root, HL + [{"text": "Org peaked at 90+ (Vandelay)", "source": "org peaked at 90+"}])
    assert case.case_errors(root, _job(root)) == []


@pytest.mark.parametrize("items", [HL[:3], HL + HL[:2]])
def test_highlights_need_four_or_five_items(root, items):
    _with_highlights(root, items)
    assert f"highlights needs 4-5 items (has {len(items)})" in case.case_errors(root, _job(root))


def test_highlights_must_be_a_list_of_items(root):
    _with_highlights(root, "nope")
    assert "highlights must be a list of items" in case.case_errors(root, _job(root))


@pytest.mark.parametrize("text", ["Built a team from zero to 12", "Built a team (Vandelay) from zero to 12"])
def test_highlight_without_the_employer_tag_is_a_finding(root, text):
    _with_highlights(root, [{**HL[0], "text": text}, *HL[1:]])
    assert "highlights[0].text must end with the employer in parentheses, or two distinct employers joined with a comma" in case.case_errors(root, _job(root))


def test_highlight_with_an_untraced_source_is_a_finding(root):
    _with_highlights(root, [HL[0], HL[1], HL[2], {**HL[3], "source": "Led a team of 900 engineers"}])
    assert "highlights[3].source not found verbatim in profile/fact-sheet.md" in case.case_errors(root, _job(root))


def test_highlight_source_and_text_must_be_non_empty_strings(root):
    _with_highlights(root, [HL[0], HL[1], HL[2], {"text": "", "source": 5}])
    errors = case.case_errors(root, _job(root))
    assert "highlights[3].text must be a non-empty string" in errors
    assert "highlights[3].source must be a non-empty string" in errors


def test_highlight_unknown_item_key_is_a_finding(root):
    _with_highlights(root, [HL[0], HL[1], HL[2], {**HL[3], "extra": 1}])
    assert "highlights[3] has unknown key(s): extra" in case.case_errors(root, _job(root))


def test_highlight_number_must_come_from_its_source(root):
    _with_highlights(root, [HL[0], HL[1], HL[2], {**HL[3], "text": "Saved $9M with in-house tools (Initech)"}])
    assert "highlights[3].text: number not in source" in case.case_errors(root, _job(root))


def test_highlight_city_finding_never_echoes_the_city(root):
    _with_highlights(root, [{**HL[0], "text": "Ran the Springfield team from zero to 12 (Vandelay)"}, *HL[1:]])
    errors = case.case_errors(root, _job(root))
    assert "highlights[0].text: names the home city; the web copy never carries it" in errors
    assert not any("springfield" in e.lower() for e in errors)


def test_highlight_text_runs_the_outbound_guard(root):
    (root / "profile" / "confidential-terms.txt").write_text("zebrawidget\n", encoding="utf-8")
    _with_highlights(root, [{**HL[0], "text": "Shipped zebrawidget to 12 teams (Vandelay)"}, *HL[1:]])
    errors = case.case_errors(root, _job(root))
    assert any(e.startswith("highlights[0].text: ") and "confidential term" in e for e in errors)


def test_duplicate_highlight_text_is_a_finding(root):
    _with_highlights(root, [HL[0], HL[1], HL[2], dict(HL[0])])
    assert "highlights[3].text repeats highlights[0]" in case.case_errors(root, _job(root))


def test_cli_validate_names_the_job_and_rule_for_a_bad_highlight(root, capsys):
    _with_highlights(root, HL[:3])
    assert cli.main(["--root", str(root), "validate"]) == 1
    assert f"tracker/jobs/{JOB}/case.yaml: highlights needs 4-5 items (has 3)" in capsys.readouterr().out


def test_an_empty_highlights_list_is_a_finding(root):
    _with_highlights(root, [])
    assert "highlights needs 4-5 items (has 0)" in case.case_errors(root, _job(root))


def test_a_null_highlights_value_is_a_finding(root):
    _with_highlights(root, None)
    assert "highlights must be a list of items" in case.case_errors(root, _job(root))


@pytest.mark.parametrize("tag", ["(Vandelay,Initech)", "(Vandelay , Initech)", "( Vandelay)", "(Vandelay, Initech )", "[Vandelay]", "(Vandelay, Vandelay)", "(Vandelay, Initech, Globex)", "()"])
def test_a_malformed_employer_tag_is_a_finding(root, tag):
    _with_highlights(root, [{**HL[0], "text": f"Grew a team from zero to 12 {tag}"}, *HL[1:]])
    assert "highlights[0].text must end with the employer in parentheses, or two distinct employers joined with a comma" in case.case_errors(root, _job(root))


@pytest.mark.parametrize("tail", ["  ", "\t", " \n"])
def test_trailing_whitespace_after_the_employer_tag_is_allowed(root, tail):
    _with_highlights(root, [{**HL[0], "text": f"Grew a team from zero to 12 (Vandelay){tail}"}, *HL[1:]])
    assert case.case_errors(root, _job(root)) == []


def test_an_initech_fact_tagged_vandelay_is_a_finding(root):
    _with_highlights(root, [*HL[:3], {**INITECH_HL, "text": INITECH_HL["text"].replace("(Initech)", "(Vandelay)")}])
    assert "highlights[3].text tag must include Initech: its source is in the Initech section of the fact sheet" in case.case_errors(root, _job(root))


def test_a_vandelay_fact_tagged_initech_is_a_finding(root):
    _with_highlights(root, [{**HL[0], "text": "Grew a team from zero to 12 (Initech)"}, *HL[1:]])
    assert "highlights[0].text tag must include Vandelay Industries: its source is in the Vandelay Industries section of the fact sheet" in case.case_errors(root, _job(root))


def test_a_vandelay_fact_tagged_with_initech_too_is_a_finding(root):
    _with_highlights(root, [{**HL[0], "text": "Grew a team from zero to 12 (Vandelay, Initech)"}, *HL[1:]])
    assert "highlights[0].text tag names Initech, but its source is not from the Initech section or about Initech" in case.case_errors(root, _job(root))


def test_tags_that_match_their_sections_pass(root):
    _with_highlights(root, [HL[0], HL[1], INITECH_HL, DEVOPS_HL])  # release: a Vandelay line that names Initech
    assert case.case_errors(root, _job(root)) == []


def test_a_source_outside_the_employer_sections_does_not_constrain_the_tag(root):
    hiring = {"text": "Hired engineers with teaching experience, with a lesson demo built into the interview (Vandelay)", "source": "hired engineers with teaching experience, with a lesson demo built into the interview"}
    _with_highlights(root, [*HL[:3], hiring])
    assert case.case_errors(root, _job(root)) == []


def test_the_tag_is_not_judged_when_the_fact_sheet_has_no_employer_sections(root):
    items = [HL[0], HL[1], {**HL[2], "text": "AI harness used by 300+ people (Vandelay, Initech)"}, {**HL[3], "text": "Saved $2M+ with in-house tools (Initech)"}]
    _with_highlights(root, items, sections=False)
    assert case.case_errors(root, _job(root)) == []


def test_a_highlight_that_restates_a_fit_evidence_line_is_a_finding(root):
    _with_highlights(root, [{**HL[0], "text": "  built a TEAM from zero   to 12 (Vandelay)"}, *HL[1:]])
    assert "highlights[0].text repeats fit[0].evidence" in case.case_errors(root, _job(root))


def test_a_fit_repeat_with_a_closing_full_stop_is_still_a_finding(root):
    _with_highlights(root, [HL[0], HL[1], {**HL[2], "text": "Harness used by 300+ people. (Vandelay)"}, HL[3]])
    assert "highlights[2].text repeats fit[2].evidence" in case.case_errors(root, _job(root))


# ---- the employer tag is derived from the fact sheet's role headings, never from a fixed list ----

UNKNOWN = "highlights[0].text tag names {name}, which is not an employer in the fact sheet's role headings"


def _first(text):
    return [{**HL[0], "text": text}, *HL[1:]]


def _with_sheet(root, items, sheet):
    _with_highlights(root, items)
    (root / "profile" / "fact-sheet.md").write_text(sheet, encoding="utf-8")


@pytest.mark.parametrize("tag", ["(Vandelay Industries)", "(Vandelay)"])
def test_an_employer_is_named_by_its_full_company_name_or_its_first_word(root, tag):
    _with_highlights(root, _first(f"Grew a team from zero to 12 {tag}"))
    assert case.case_errors(root, _job(root)) == []


def test_two_employers_are_joined_with_a_comma_in_either_naming(root):
    devops = {**DEVOPS_HL, "text": DEVOPS_HL["text"].replace("(Vandelay, Initech)", "(Vandelay Industries, Initech)")}
    _with_highlights(root, [HL[0], HL[1], INITECH_HL, devops])
    assert case.case_errors(root, _job(root)) == []


@pytest.mark.parametrize("name", ["Acme", "vandelay", "Vandelay Industry"])
def test_a_tag_naming_a_company_with_no_role_heading_is_a_finding(root, name):
    _with_highlights(root, _first(f"Grew a team from zero to 12 ({name})"))
    assert UNKNOWN.format(name=name) in case.case_errors(root, _job(root))


def test_a_name_that_is_the_first_word_of_two_employers_must_be_written_in_full(root):
    sheet = SECTIONED_SHEET.replace("## Identity", "## Vandelay Labs — Lead. 2018–2019, Springfield IL.\n- Led a lab.\n## Identity")
    _with_sheet(root, _first("Grew a team from zero to 12 (Vandelay)"), sheet)
    assert "highlights[0].text tag names Vandelay, which is the first word of more than one employer: write the full company name" in case.case_errors(root, _job(root))
    _with_sheet(root, _first("Grew a team from zero to 12 (Vandelay Industries)"), sheet)
    assert not [e for e in case.case_errors(root, _job(root)) if e.startswith("highlights[0]")]


def test_the_first_listed_employer_may_always_be_in_the_tag_but_the_others_need_a_source_that_fits(root):
    sheet = SECTIONED_SHEET.replace("## Identity", "## Globex — Lead. 2015–2019, Springfield IL.\n- Built a prototype lab.\n## Identity")
    with_current = {**INITECH_HL, "text": INITECH_HL["text"].replace("(Initech)", "(Vandelay, Initech)")}
    _with_sheet(root, [*HL[:3], with_current], sheet)
    assert case.case_errors(root, _job(root)) == []
    with_third = {**INITECH_HL, "text": INITECH_HL["text"].replace("(Initech)", "(Initech, Globex)")}
    _with_sheet(root, [*HL[:3], with_third], sheet)
    assert "highlights[3].text tag names Globex, but its source is not from the Globex section or about Globex" in case.case_errors(root, _job(root))


def test_a_tag_naming_a_later_employer_needs_a_source_even_outside_the_employer_sections(root):
    hiring = {"text": "Hired engineers with teaching experience, with a lesson demo built into the interview (Initech)", "source": "hired engineers with teaching experience, with a lesson demo built into the interview"}
    _with_highlights(root, [*HL[:3], hiring])
    assert "highlights[3].text tag names Initech, but its source is not from the Initech section or about Initech" in case.case_errors(root, _job(root))


def test_a_heading_with_a_dash_but_no_dates_is_not_a_role_heading(root):
    sheet = SECTIONED_SHEET.replace("## Identity", '## Public work (site.example — "Foundry")\n- Built a tool for ten teams.\n## Identity')
    _with_sheet(root, _first("Grew a team from zero to 12 (Public)"), sheet)
    assert UNKNOWN.format(name="Public") in case.case_errors(root, _job(root))


def test_employers_with_other_names_follow_the_same_rule(root):
    sheet = SECTIONED_SHEET.replace("Vandelay Industries", "Globex Corporation").replace("Vandelay", "Globex").replace("Initech", "Acme Widgets")
    _with_sheet(root, [{**item, "text": item["text"].replace("(Vandelay)", "(Globex)")} for item in HL], sheet)
    assert case.case_errors(root, _job(root)) == []
    _with_sheet(root, _first("Grew a team from zero to 12 (Acme)"), sheet)
    assert "highlights[0].text tag must include Globex Corporation: its source is in the Globex Corporation section of the fact sheet" in case.case_errors(root, _job(root))
