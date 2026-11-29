"""The title and location pre-filters follow `profile/search-criteria.md` (phase 2 Task 2, spec 6.8a).

One line in `## Titles` (`Title filter: engineering-leadership | off`) and one in `## Location` (`Location filter: us | off`)
pick the preset; a missing line means no filter, so a template user is never filtered by another person's shape."""
import json
from datetime import date

import pytest

from jobfinder import candidates, cli, criteria, filters, init_workspace, replay, revalidate, score, store

TODAY = date(2026, 11, 27)
ENG_US = filters.FilterRules("engineering-leadership", "us")
CRITERIA = """# Search criteria

## Titles
Director and VP.
Score: VP = 1.
{title_line}

## Functions
Engineering.
{functions_line}

## Location
US remote.
Score: remote = 1.
{location_line}
"""


def _criteria(title_line="", location_line="", functions_line="") -> str:
    return CRITERIA.format(title_line=title_line, location_line=location_line, functions_line=functions_line)


def _write_criteria(root, text: str) -> None:
    (root / "profile").mkdir(parents=True, exist_ok=True)
    (root / "profile" / "search-criteria.md").write_text(text, encoding="utf-8")


def test_parse_rules_reads_both_lines():
    text = _criteria("Title filter: engineering-leadership", "Location filter: US")
    assert filters.parse_rules(text) == ENG_US


def test_parse_rules_absent_lines_are_off():
    assert filters.parse_rules(_criteria()) == filters.OFF


def test_parse_rules_unknown_word_names_the_line():
    with pytest.raises(criteria.CriteriaError) as info:
        filters.parse_rules(_criteria("Title filter: leadership"))
    assert "Title filter" in str(info.value) and "engineering-leadership, off" in str(info.value)


def test_parse_rules_ignores_a_filter_line_in_another_section():
    assert filters.parse_rules(_criteria(functions_line="Title filter: engineering-leadership")) == filters.OFF


def test_is_target_off_keeps_everything():
    assert filters.is_target("Barista", "Paris", filters.OFF)
    assert not filters.is_target("Barista", "Remote - US", ENG_US)


def test_load_rules_without_criteria_is_off(tmp_path):
    assert filters.load_rules(tmp_path) == filters.OFF


def test_render_keeps_filter_lines():
    rendered = criteria.render_public(_criteria("Title filter: engineering-leadership", "Location filter: us"))
    assert "Title filter: engineering-leadership" in rendered and "Location filter: us" in rendered


@pytest.mark.parametrize("reason", [score.GATE_LOCATION, "location does not fit (an older wording)"])
def test_replay_matches_new_and_legacy_location_gates(reason):
    assert score.is_location_gate(reason)
    assert not score.is_location_gate(score.GATE_COMP)


def test_gate_location_names_no_place():
    assert score.GATE_LOCATION == "location does not fit the search criteria"


# ---- call sites: each loads the rules, none falls back to off ----

def _fetch_setup(root, monkeypatch, postings):
    from jobfinder.sources import ats
    (root / "research").mkdir(parents=True, exist_ok=True)
    (root / "research" / "companies.yaml").write_text("- {name: Acme AI, slug: acme, tier: 1, ats: greenhouse, token: acme}\n")
    monkeypatch.setattr(ats, "fetch_company", lambda company: postings)


def _posting(title: str, n: int = 1) -> store.Posting:
    return store.Posting("Acme AI", title, f"https://x/{n}", "ats", f"greenhouse:acme:{n}", "Remote - US")


@pytest.mark.parametrize(("lines", "kept"), [(("Title filter: engineering-leadership", ""), 0), (("", ""), 1)])
def test_fetch_ats_applies_the_criteria_title_filter(tmp_path, monkeypatch, capsys, lines, kept):
    _write_criteria(tmp_path, _criteria(*lines))
    _fetch_setup(tmp_path, monkeypatch, [_posting("Staff Barista")])
    assert cli.main(["--root", str(tmp_path), "fetch-ats"]) == 0
    assert len(json.loads(capsys.readouterr().out)["new"]) == kept


def _cand(n: int, title: str) -> dict:
    return dict(company="Zeta Labs", title=title, location="Remote - US", url=f"https://boards.example/z/{n}",
                source="web-search", source_id=f"web:z:{n}", pay_text=None, description="d", subscores=None, reason=None)


def test_candidates_add_marks_filtered_from_the_criteria(tmp_path):
    _write_criteria(tmp_path, _criteria("Title filter: engineering-leadership"))
    run = candidates.new_run(tmp_path, "free", "cli", TODAY, text="find roles")
    candidates.ingest(tmp_path, run, [_cand(1, "Staff Barista"), _cand(2, "VP Engineering")], TODAY)
    rows = {row["title"]: row["filtered"] for row in candidates.list_items(tmp_path, run=run)}
    assert rows == {"Staff Barista": "title filter", "VP Engineering": None}


def test_candidates_add_without_criteria_lines_filters_nothing(tmp_path):
    _write_criteria(tmp_path, _criteria())
    run = candidates.new_run(tmp_path, "free", "cli", TODAY, text="find roles")
    candidates.ingest(tmp_path, run, [_cand(1, "Staff Barista")], TODAY)
    assert candidates.list_items(tmp_path, run=run)[0]["filtered"] is None


def test_revalidate_reports_outside_filters_from_the_criteria(tmp_path, monkeypatch):
    ws = tmp_path / "ws"
    init_workspace.scaffold(ws)
    _write_criteria(ws, _criteria("Title filter: engineering-leadership", "Location filter: us"))
    monkeypatch.setattr(revalidate, "_resolve", lambda host: ["93.184.216.34"])
    job_dir, _ = store.upsert_job(ws, store.Posting("Revalco", "Staff Barista", "https://boards.example/job/9", "ats", "r:9", "Remote - US"), TODAY)
    rows = revalidate.check(ws, fetch=False)
    assert next(row for row in rows if row["id"] == job_dir.name)["filters"] == "outside-filters"
