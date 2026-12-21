import json
import time
from pathlib import Path

import pytest

from jobfinder.sources import ats
from jobfinder.sources.ats import Company

FIX = Path(__file__).parent / "fixtures"
ACME = Company(name="Acme AI", slug="acme", tier=1, ats="greenhouse", token="acme")


def load(name):
    return json.loads((FIX / name).read_text())


def test_parse_greenhouse():
    postings = ats.parse_greenhouse(ACME, load("greenhouse.json"))
    first = postings[0]
    assert (first.title, first.source, first.source_id) == ("Head of Engineering, Agent Platform", "ats", "greenhouse:acme:101")
    assert "agent platform" in first.description.lower() and "<" not in first.description
    assert first.comp_posted and "$320,000" in first.comp_posted


def test_parse_lever_uses_salary_range_and_workplace():
    p = ats.parse_lever(Company("Acme AI", "acme", 1, "lever", "acme"), load("lever.json"))[0]
    assert (p.source_id, p.remote, p.comp_posted) == ("lever:acme:a1b2", "hybrid", "$240,000 - $290,000")


def test_parse_ashby_remote_and_comp():
    p = ats.parse_ashby(Company("Acme AI", "acme", 1, "ashby", "acme"), load("ashby.json"))[0]
    assert (p.remote, p.comp_posted, p.url) == ("remote-us", "$300K – $380K • Offers Equity", "https://jobs.ashbyhq.com/acme/z9")


def test_fetch_json_retries_once_then_raises():
    calls = []

    def failing_opener(request, timeout):
        calls.append(request)
        raise OSError("boom")

    with pytest.raises(ats.FetchError, match="boom"):
        ats.fetch_json("https://x", opener=failing_opener, sleep=lambda s: None)
    assert len(calls) == 2
    assert calls[0].get_header("User-agent") == ats.USER_AGENT


def test_fetch_company_uses_endpoint_and_parser():
    seen = {}

    def fake_fetch(url):
        seen["url"] = url
        return load("greenhouse.json")

    postings = ats.fetch_company(ACME, fetch=fake_fetch)
    assert seen["url"] == "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true"
    assert len(postings) == 2


def test_fetch_company_without_ats_raises():
    with pytest.raises(ats.FetchError, match="no ATS"):
        ats.fetch_company(Company("X", "x", 3, None, None))


def test_load_companies(tmp_path):
    path = tmp_path / "companies.yaml"
    path.write_text("- name: Acme AI\n  slug: acme\n  tier: 1\n  ats: greenhouse\n  token: acme\n  why: fit\n")
    assert ats.load_companies(path) == [Company("Acme AI", "acme", 1, "greenhouse", "acme", "fit")]


def test_greenhouse_bad_job_skipped_not_whole_board():
    data = {"jobs": [
        {"id": 1, "title": "Bad", "absolute_url": "https://x/1", "content": None, "location": None},
        {"id": 2, "title": "VP Engineering", "absolute_url": "https://x/2", "content": "<p>ok</p>", "location": {"name": "Austin, TX"}},
        {"id": 3, "absolute_url": "https://x/3"},
    ]}
    postings = ats.parse_greenhouse(ACME, data)
    assert [p.source_id for p in postings] == ["greenhouse:acme:1", "greenhouse:acme:2"]


def test_greenhouse_null_content_kept_and_titleless_job_skipped():
    data = {"jobs": [
        {"id": 1, "title": "A", "absolute_url": "https://x/1", "content": None},
        {"id": 2, "title": "B", "absolute_url": "https://x/2", "content": "hi"},
    ]}
    assert len(ats.parse_greenhouse(ACME, data)) == 2
    data["jobs"][0].pop("title")
    assert [p.title for p in ats.parse_greenhouse(ACME, data)] == ["B"]


def test_ashby_null_description_keeps_rest():
    company = Company("Acme AI", "acme", 1, "ashby", "acme")
    data = {"jobs": [
        {"id": "a", "jobUrl": "https://x/a", "descriptionPlain": None, "location": "Austin, TX"},
        {"id": "b", "title": "VP Engineering", "jobUrl": "https://x/b", "descriptionPlain": None},
    ]}
    assert [p.source_id for p in ats.parse_ashby(company, data)] == ["ashby:acme:b"]


def test_fetch_company_catches_value_error():
    def bad_fetch(url):
        raise ValueError("bad json")

    with pytest.raises(ats.FetchError):
        ats.fetch_company(ACME, fetch=bad_fetch)


@pytest.mark.parametrize(
    "salary",
    [
        {"min": "240000", "max": "290000", "currency": "USD", "interval": "per-year-salary"},
        {"min": 240000, "max": 290000, "currency": "EUR", "interval": "per-year-salary"},
        {"min": 100, "max": 150, "currency": "USD", "interval": "per-hour-wage"},
    ],
)
def test_lever_salary_range_rejected_falls_back_to_text(salary):
    data = [{"id": "x", "text": "VP Eng", "hostedUrl": "https://x", "categories": {}, "salaryRange": salary,
             "descriptionPlain": "The annual base salary is $287,000-$315,000."}]
    p = ats.parse_lever(Company("A", "a", 1, "lever", "a"), data)[0]
    assert p.comp_posted == "$287,000 - $315,000"


def test_comp_from_text_uses_base_parser_not_first_dollar_range():
    text = "Manage $50M to $300M budgets. The annual base salary is $287,000\u2014$315,000."
    data = {"jobs": [{"id": 1, "title": "T", "absolute_url": "https://x", "content": text}]}
    assert ats.parse_greenhouse(ACME, data)[0].comp_posted == "$287,000 - $315,000"


def test_comp_from_text_none_when_no_range():
    data = {"jobs": [{"id": 1, "title": "T", "absolute_url": "https://x", "content": "No pay info."}]}
    assert ats.parse_greenhouse(ACME, data)[0].comp_posted is None


@pytest.mark.parametrize(
    "location,expected",
    [("Australia - Remote", "unknown"), ("San Francisco", "remote-us")],
)
def test_ashby_remote_respects_location(location, expected):
    data = {"jobs": [{"id": "r", "title": "VP Engineering", "location": location, "isRemote": True,
                      "workplaceType": "Remote", "jobUrl": "https://x"}]}
    assert ats.parse_ashby(Company("A", "a", 1, "ashby", "a"), data)[0].remote == expected


@pytest.mark.parametrize("junk", [" " * 1_000_000, "<" * 1_000_000, "<" + " " * 1_000_000, "<li" * 300_000, "\n \t" * 300_000])
def test_html_to_text_stays_quick_on_hostile_text(junk):
    started = time.perf_counter()
    ats.html_to_text(f"a{junk}b")
    assert time.perf_counter() - started < 5  # quadratic patterns took 30 s for 180,000 spaces


def test_html_to_text_block_tags_become_newlines():
    out = ats.html_to_text("<div>One</div><ul><li>Two</li><li>Three</li></ul><table><tr><td>x</td></tr></table>")
    assert [line for line in out.split("\n") if line][:3] == ["One", "Two", "Three"]


@pytest.mark.parametrize(
    "row",
    [
        "- {slug: a, tier: 1}",
        "- {name: A, slug: a, tier: 4}",
        "- {name: A, slug: a, tier: x}",
        "- {name: A, slug: a, tier: 1, why: 5}",
        "- just a string",
    ],
)
def test_load_companies_rejects_bad_rows(tmp_path, row):
    path = tmp_path / "c.yaml"
    path.write_text("- {name: Ok, slug: ok, tier: 1}\n" + row + "\n")
    with pytest.raises(ValueError, match="row 1"):
        ats.load_companies(path)


def test_load_companies_lowercases_ats(tmp_path):
    path = tmp_path / "c.yaml"
    path.write_text("- {name: A, slug: a, tier: 2, ats: Greenhouse, token: a}\n")
    assert ats.load_companies(path)[0].ats == "greenhouse"


def test_majority_parse_failure_raises_fetch_error():
    data = {"jobs": [{"id": i, "title": "VP Engineering", "url": "https://x"} for i in range(3)]}
    with pytest.raises(ats.FetchError, match=r"acme: 3/3 postings failed to parse"):
        ats.fetch_company(ACME, fetch=lambda url: data)


def test_minority_parse_failure_still_returns_rest():
    good = {"id": 1, "title": "A", "absolute_url": "https://x/1"}
    data = {"jobs": [good, {"id": 2, "title": "B", "absolute_url": "https://x/2"}, {"id": 3, "title": "C"}]}
    assert len(ats.fetch_company(ACME, fetch=lambda url: data)) == 2


def test_empty_board_is_not_an_error():
    assert ats.fetch_company(ACME, fetch=lambda url: {"jobs": []}) == []


def test_remote_us_wins_over_non_us_token():
    data = {"jobs": [{"id": "r", "title": "VP Engineering", "location": "Remote - US or Canada", "isRemote": True,
                      "jobUrl": "https://x"}]}
    assert ats.parse_ashby(Company("A", "a", 1, "ashby", "a"), data)[0].remote == "remote-us"


def test_load_companies_coerces_ats_and_tier(tmp_path):
    path = tmp_path / "c.yaml"
    path.write_text(
        "- {name: A, slug: a, tier: '1', ats: '', token: a}\n"
        "- {name: B, slug: b, tier: 2, ats: workday, token: b}\n"
    )
    rows = ats.load_companies(path)
    assert [(r.tier, r.ats) for r in rows] == [(1, None), (2, None)]


def test_id_zero_is_a_valid_id():
    data = {"jobs": [{"id": 0, "title": "VP Engineering", "absolute_url": "https://x/0"}]}
    assert [p.source_id for p in ats.parse_greenhouse(ACME, data)] == ["greenhouse:acme:0"]


@pytest.mark.parametrize(
    "text,expected",
    [
        ("We offer a $50,000 training budget.", None),
        ("We raised a $1.2M seed.", None),
        ("The base salary is $250,000.", "$250,000"),
        ("Pay is $200,000 - $260,000 per year.", "$200,000 - $260,000"),
    ],
)
def test_description_comp_needs_range_or_comp_label(text, expected):
    data = {"jobs": [{"id": 1, "title": "T", "absolute_url": "https://x", "content": text}]}
    assert ats.parse_greenhouse(ACME, data)[0].comp_posted == expected


def test_structured_ashby_comp_is_unchanged_by_description_gate():
    data = {"jobs": [{"id": "a", "title": "T", "jobUrl": "https://x", "descriptionPlain": "no pay here",
                      "compensation": {"compensationTierSummary": "$50,000 training"}}]}
    assert ats.parse_ashby(ACME, data)[0].comp_posted == "$50,000 training"


def test_minority_parse_failure_is_recorded_on_the_result():
    good = [{"id": i, "title": "A", "absolute_url": f"https://x/{i}"} for i in (1, 2, 3)]
    data = {"jobs": [*good, {"id": 4, "title": "B"}]}
    result = ats.fetch_company(ACME, fetch=lambda url: data)
    assert len(result) == 3
    assert len(result.skipped) == 1 and "missing url" in result.skipped[0]
