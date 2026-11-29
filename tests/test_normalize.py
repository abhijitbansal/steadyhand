import pytest

from jobfinder.normalize import match_key, normalize_title, slugify


def test_slugify_basic_and_unicode():
    assert slugify("Senior Director, AI Platform!") == "senior-director-ai-platform"
    assert slugify("Café Société") == "cafe-societe"
    assert slugify("???") == "x"


def test_slugify_truncates_without_trailing_dash():
    assert slugify("aaaa bbbb", max_len=5) == "aaaa"


@pytest.mark.parametrize(
    "a,b",
    [
        ("Sr. Director, AI Platform (Remote)", "Senior Director of AI Platform - Remote, US"),
        ("VP, Engineering", "Vice President of Engineering"),
        ("Head of Eng - Agents", "Head of Engineering — Agents"),
        ("Director, R&D Software | Hybrid", "Director R&D Software"),
    ],
)
def test_equivalent_titles_normalize_equal(a, b):
    assert normalize_title(a) == normalize_title(b)


def test_non_location_suffix_is_kept():
    assert normalize_title("Director - AI Platform") == "director ai platform"
    assert normalize_title("Director - Developer Productivity") != normalize_title("Director - AI Platform")


def test_match_key_combines_company_and_title():
    assert match_key("Acme, Inc.", "VP Eng") == match_key("acme inc", "Vice President Engineering")


@pytest.mark.parametrize(
    "a,b",
    [
        ("Director - Hybrid Cloud", "Director - US Public Sector"),
        ("Director - Data, AI", "Director"),
        ("Director, Engineering - Remote First Platform", "Director, Engineering"),
        ("Head of AI (Applied)", "Head of AI (Research)"),
    ],
)
def test_non_location_parts_are_kept(a, b):
    assert normalize_title(a) != normalize_title(b)


@pytest.mark.parametrize(
    "a",
    [
        "Director, Engineering - Remote, US",
        "Director, Engineering (Remote)",
        "Director, Engineering - Shelbyville, MI",
    ],
)
def test_location_parts_are_dropped(a):
    assert normalize_title(a) == normalize_title("Director of Engineering")
