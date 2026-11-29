from pathlib import Path

from jobfinder import blocks

FIXTURE = Path(__file__).parent / "fixtures" / "site_tracker"
RESUME = FIXTURE / "tracker" / "jobs" / "2026-10-01-acme-ai-vp-engineering" / "resume.md"
CONTACT = "Springfield, IL (US-remote) · fixture@example.com · example.com · linkedin.com/in/jordan-example"


def test_fixture_resume_blocks():
    assert blocks.md_to_blocks(RESUME.read_text(encoding="utf-8")) == [
        {"t": "h", "level": 1, "text": "Jordan Example"},
        {"t": "p", "text": CONTACT},
        {"t": "p", "text": "Director of Software Engineering. Built a team from zero to 12; the org peaked at 90+."},
        {"t": "h", "level": 2, "text": "Experience"},
        {"t": "h", "level": 3, "text": "Acme-shaped platform work — Director"},
        {"t": "p", "text": "Springfield, IL · 2023 – present"},
        {"t": "li", "text": "Built the team from zero to 12, then the org grew to 90+."},
        {"t": "li", "text": "Replaced bought software with in-house tools: $2M+ in savings."},
        {"t": "li", "text": "AI coding assistant set up for the team, now used by 300+ people."},
        {"t": "p", "text": "Why this role: see the case study inline."},
    ]


def test_paragraph_lines_join_and_blank_lines_split():
    assert blocks.md_to_blocks("one\ntwo\n\nthree\n") == [{"t": "p", "text": "one two"}, {"t": "p", "text": "three"}]


def test_heading_levels_clamp_and_numbered_lists_are_items():
    assert blocks.md_to_blocks("#### deep\n1. first\n2) second\n* star\n+ plus\n") == [
        {"t": "h", "level": 3, "text": "deep"},
        {"t": "li", "text": "first"}, {"t": "li", "text": "second"}, {"t": "li", "text": "star"}, {"t": "li", "text": "plus"},
    ]


def test_inline_markup_reduces_to_text():
    assert blocks.inline_text("**bold** and *it* and ***both*** and `code` and [link](http://x) and ![alt](i.png) <em>raw</em>") == \
        "bold and it and both and code and link and alt raw"
    assert blocks.inline_text("a * b * c and snake_case_name") == "a * b * c and snake_case_name"


def test_rules_and_empty_lines_are_dropped():
    assert blocks.md_to_blocks("---\n***\n   \n<br>\n") == []


def test_city_token_from_identity_line():
    assert blocks.city_token("# Facts\n\n## Identity\nJordan Example · Springfield, IL · fixture@example.com\n") == "Springfield, IL"
    real = "## Identity\nJordan Example · Springfield, IL (Illinois on-site/hybrid or US-remote; note) · contact@example.com · linkedin.com/in/x\n"
    assert blocks.city_token(real) == "Springfield, IL"
    assert blocks.city_token("no identity here") == ""
    assert blocks.city_token("## Identity\nJordan Example\n") == ""


def test_strip_city_removes_the_city_from_every_block():
    stripped = blocks.strip_city(blocks.md_to_blocks(RESUME.read_text(encoding="utf-8")), "Springfield, IL")
    assert stripped[1] == {"t": "p", "text": "fixture@example.com · example.com · linkedin.com/in/jordan-example"}
    assert stripped[5] == {"t": "p", "text": "2023 – present"}
    assert "Springfield" not in str(stripped)


def test_strip_city_cleans_employer_headings_and_separators():
    given = [
        {"t": "h", "level": 3, "text": "Vandelay Industries, Springfield, IL"},
        {"t": "p", "text": "Vandelay Industries, Springfield, IL · Aug 2023 – present"},
        {"t": "li", "text": "Moved to Springfield, IL in 2023 and Springfield, IL again. Built a team."},
        {"t": "p", "text": "Springfield, IL (Illinois on-site; US-remote) · contact@example.com"},
    ]
    assert blocks.strip_city(given, "Springfield, IL") == [
        {"t": "h", "level": 3, "text": "Vandelay Industries"},
        {"t": "p", "text": "Vandelay Industries · Aug 2023 – present"},
        {"t": "li", "text": "Built a team."},
        {"t": "p", "text": "contact@example.com"},
    ]


def test_strip_city_without_a_city_returns_an_equal_copy():
    given = [{"t": "p", "text": "no city here · contact@example.com"}]
    assert blocks.strip_city(given, "") == given
    assert blocks.strip_city(given, "Springfield, IL") == given
    assert blocks.strip_city(given, "Springfield, IL") is not given


# --- fix round 1: leak barrier and city everywhere ---

CITY = "Springfield, IL"


def _text(markdown: str) -> list[str]:
    return [b["text"] for b in blocks.md_to_blocks(markdown)]


def test_multiline_html_comment_is_removed_whole():
    assert _text("<!--\nprivate note\n-->\nvisible\n") == ["visible"]
    assert _text("a <!-- x\ny --> b\n") == ["a b"]
    assert _text("visible <!-- unclosed\nsecret\n") == ["visible"]


def test_tags_become_spaces_and_unclosed_tags_end_at_line_end():
    assert blocks.inline_text("line one<br>line two") == "line one line two"
    assert blocks.inline_text("keep <img src=x onerror=alert(1)") == "keep"
    assert blocks.inline_text("<a href='x'>hi</a>") == "hi"


def test_literal_angle_brackets_in_prose_survive():
    assert blocks.inline_text("latency < 50ms and > 99% uptime") == "latency < 50ms and > 99% uptime"


def test_code_span_content_survives_tag_stripping():
    assert blocks.inline_text("use `<div>` here") == "use <div> here"


def test_autolink_becomes_its_url_text():
    assert blocks.inline_text("see <https://example.com> now") == "see https://example.com now"


def test_link_targets_never_reach_the_output():
    assert blocks.inline_text("[a [b] c](http://x)") == "a [b] c"
    assert blocks.inline_text("[x](http://a.com/(foo)) end") == "x end"
    assert blocks.inline_text("[click](javascript:alert(1))") == "click"
    assert blocks.inline_text("see [text][ref] and [other][] here") == "see text and other here"


def test_reference_definition_lines_are_dropped():
    assert _text("[ref]: https://evil.example/secret \"t\"\nvisible\n") == ["visible"]


def test_city_token_rejects_non_city_segments():
    assert blocks.city_token("## Identity\nJordan Example · contact@x.com · linkedin.com/in/x\n") == ""
    assert blocks.city_token("## Identity\nJordan Example, Springfield, IL, contact@x.com\n") == ""
    assert blocks.city_token("## Identity\nJordan Example · contact@x.com · Springfield, IL\n") == "Springfield, IL"


def _strip(text: str, kind: str = "p") -> str:
    out = blocks.strip_city([{"t": kind, "text": text}], CITY)
    return out[0]["text"] if out else ""


def test_strip_city_handles_other_separators_and_parentheticals():
    assert _strip("Vandelay Industries — Springfield, IL", "h") == "Vandelay Industries"
    assert _strip("Vandelay | Springfield, IL | 2023") == "Vandelay | 2023"
    assert _strip("Vandelay - Springfield, IL - 2023", "h") == "Vandelay - 2023"
    assert _strip("Vandelay (Springfield, IL)", "h") == "Vandelay"
    assert _strip("Springfield, IL; remote · x") == "remote · x"
    assert _strip("Los Angeles, CA, Springfield, IL, Austin, TX · x") == "Los Angeles, CA, Austin, TX · x"
    assert _strip("Springfield, IL (on-site (hybrid) ok) · x") == "x"
    assert _strip("Vandelay, Springfield, IL · Aug 2023", "h") == "Vandelay · Aug 2023"


def test_strip_city_respects_word_boundaries_and_leaves_untouched_blocks_alone():
    assert _strip("Springfield, ILT · alumni") == "Springfield, ILT · alumni"
    assert _strip("Spring team,") == "Spring team,"
    assert _strip("  trailing ·  ") == "  trailing ·  "


def test_strip_city_drops_whole_prose_sentences_naming_the_city():
    assert _strip("I live in Springfield, and I would like to help. Thank you.") == "Thank you."
    assert _strip("I live in Springfield, and I would like to help.") == ""
    cover = [
        {"t": "p", "text": "Dear Acme AI hiring team,"},
        {"t": "p", "text": "I live in Springfield, and I would like to help a Shelbyville-based team."},
        {"t": "p", "text": "Thank you for your time, Jordan Example"},
    ]
    assert blocks.strip_city(cover, CITY) == [cover[0], cover[2]]
