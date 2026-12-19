"""The site-off strip is a fallback (the tailor run writes no placeholder with the site off), so it must never delete more than it can name.

One table of inputs (every shape the three reviews found, plus the real ones) and three invariants for each:
1. a line without the placeholder comes out byte for byte;
2. the visible text that disappears (compared character by character) is one listed label (with its emphasis marks and colon) and at most one
   separator per link, once the link is set aside; anything else lost, prose words included, means the line number is returned. What the link is comes
   from the standard library's HTML parser (an anchor whose first `href` attribute is exactly the placeholder), not from the code under test;
3. for a line that is not reported, the output has no more unmatched tags than the input (a stray closing tag counts), and `html_problems` finds
   nothing in it that it did not find in the input.
"""
import difflib
import re
import time
from html.parser import HTMLParser

import pytest

from jobfinder import tailor_guard
from jobfinder.html_safety import html_problems

PH = tailor_guard.PLACEHOLDER
LABEL = r"(?:howthisapplicationwasputtogether|case-study|casestudy)"  # lower case, with the spaces taken out
REMOVABLE = re.compile(rf"(?:[·,]|[*_]*{LABEL}[*_]*:[*_]*)*")  # what a strip may take away: separators and listed labels, nothing else
_SEP_ENTITY = re.compile(r"&(?:middot|bull|vert|verbar|VerticalLine|#0*183|#[xX]0*[bB]7|#0*8226|#[xX]0*2022|#0*124|#[xX]0*7[cC]);")
_PAD_ENTITY = re.compile(r"&nbsp;|&#0*160;|&#[xX]0*[aA]0;")
_P = re.escape(PH)
_MARKDOWN_LINK = re.compile(r"\[[^\]\n]*\]\(\s*" + _P + r"\s*\)|<" + _P + ">")
BLOCK = {"p", "div", "li", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "section", "header", "footer", "body", "table", "tr", "td", "th"}
VOID = {"br", "hr", "img", "meta", "input", "link", "area", "base", "col", "embed", "source", "track", "wbr"}


class _VisibleText(HTMLParser):
    """The visible text of one line, with the case-study link set aside: an anchor whose FIRST `href` is exactly the placeholder and that closes on the
    line with no other anchor and no block tag inside goes with its text. Any other anchor, and an anchor that does not close that way, keeps its text."""

    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.text, self.held = [], None  # `held`: the text since such an anchor opened, not yet known to be inside a whole anchor

    def _add(self, piece):
        (self.text if self.held is None else self.held).append(piece)

    def _release(self):
        if self.held is not None:
            self.text.extend(self.held)
            self.held = None

    def handle_starttag(self, tag, attrs):
        if tag == "a" or tag in BLOCK:
            self._release()
        hrefs = [value for name, value in attrs if name == "href"]
        if tag == "a" and hrefs and hrefs[0] == PH:
            self.held = []

    def handle_endtag(self, tag):
        if tag == "a" and self.held is not None:
            self.held = None  # the whole anchor: its text goes
        elif tag in BLOCK:
            self._release()

    def handle_data(self, data):
        self._add(data)

    def handle_entityref(self, name):
        self._add(f"&{name};")

    def handle_charref(self, name):
        self._add(f"&#{name};")

    def finish(self):
        self.close()
        self._release()
        return "".join(self.text)

REAL_CONTACT = ('<p class="contact">Springfield, IL (US-remote) · <a href="mailto:a@b.com">a@b.com</a> · <a href="https://github.com/x">github.com/x</a>'
                ' · {{CASE_LINK}}</p>\n')
REAL_BR_LABEL = ('<p class="contact">Springfield · <a href="mailto:a@b.com">a@b.com</a> · <a href="https://github.com/x">github.com/x</a>'
                 '<br>How this application was put together: <a href="{{CASE_LINK}}">{{CASE_LINK}}</a></p>\n')

NBSP, EM_SPACE = " ", " "
# The fifth review. HTML whitespace is only tab, line feed, form feed, carriage return and space (F1); an anchor that starts inside another tag's
# quoted value is no anchor (F2); an unquoted value runs to whitespace or `>`, so `href={{CASE_LINK}}/` is not the placeholder (F3). Each keeps its
# text, loses the placeholder alone and is reported. The expected strings are written out because the HTML parser the invariant test relies on
# shares Python's wider idea of whitespace.
FIFTH_REVIEW = [
    (f'<p>a · <a title={NBSP}"x href=https://keep y" href="{{{{CASE_LINK}}}}">Keep text</a></p>\n',
     f'<p>a · <a title={NBSP}"x href=https://keep y" href="">Keep text</a></p>\n'),
    (f'<p>a · <a title={EM_SPACE}"x href=https://keep y" href="{{{{CASE_LINK}}}}">Keep text</a></p>\n',
     f'<p>a · <a title={EM_SPACE}"x href=https://keep y" href="">Keep text</a></p>\n'),
    (f'<p>a · <a title="x"{NBSP}href="{{{{CASE_LINK}}}}">Keep text</a></p>\n', f'<p>a · <a title="x"{NBSP}href="">Keep text</a></p>\n'),
    ("<span title=\"a><a href='{{CASE_LINK}}'>\">Real words</a>\n", "<span title=\"a><a href=''>\">Real words</a>\n"),
    ("<p><span title=\"a><a href='{{CASE_LINK}}'>\">Real words</a></p>\n", "<p><span title=\"a><a href=''>\">Real words</a></p>\n"),
    ("<p title=\"a>[x]({{CASE_LINK}})\">Hello</p>\n", "<p title=\"a>[x]()\">Hello</p>\n"),
    ("<a href={{CASE_LINK}}/>Text after</a>\n", "<a href=/>Text after</a>\n"),
    ("<p>a · <a href={{CASE_LINK}}/>Text after</a></p>\n", "<p>a · <a href=/>Text after</a></p>\n"),
]

CASES = [
    *(text for text, _ in FIFTH_REVIEW),
    # the first review (F1 to F4, F6) and the shapes that were already fine
    '<p class="contact">City · <a href="mailto:a@b.com">a@b.com</a> &middot; Case study: <a href="{{CASE_LINK}}">{{CASE_LINK}}</a></p>\n',
    'a@b.com, linkedin.com/in/x, Case study: {{CASE_LINK}}\n',
    'Phone 555 1234 Case study: {{CASE_LINK}}\n',
    'Links: a.com, b.com and the case study: {{CASE_LINK}}\n',
    '<p>Read it (case study: {{CASE_LINK}}) please.</p>\n',
    '<a href="{{CASE_LINK}}">\nCase study</a>\n',
    '<p class="contact">City · email · <a href="{{CASE_LINK}}">\nCase study</a></p>\n',
    '<p class="contact">City &middot; a@b.com &middot; <a href="{{CASE_LINK}}">Case study</a></p>\n',
    '<p class="contact">City · a@b.com · Case study: <a href="{{CASE_LINK}}">{{CASE_LINK}}</a></p>\n',
    '<div class="contact">a@b.com<br>Case study: <a href="{{CASE_LINK}}">here</a></div>\n',
    'a@b.com · [Case study]({{CASE_LINK}})\n',
    '<p>How this application was put together: <a href="{{CASE_LINK}}">{{CASE_LINK}}</a></p>\n',
    'How this application was put together: {{CASE_LINK}}\n',
    # the second review (R1 to R11)
    'Riverton, Ohio Case study: {{CASE_LINK}}\n',
    'Lakeside, OH Case study: {{CASE_LINK}}\n',
    '<p class="contact">Jane Doe, Director Case study: <a href="{{CASE_LINK}}">here</a></p>\n',
    'a@b.com<br>Remote, Riverton Case study: {{CASE_LINK}}\n',
    'Jane Doe Senior Leader Case study: {{CASE_LINK}}\n',
    'Senior Leader Case study: {{CASE_LINK}}\n',
    '<p>I would love to discuss: {{CASE_LINK}}</p>\n',
    '<p>Thank you for your time; details: {{CASE_LINK}}</p>\n',
    'The case study: {{CASE_LINK}} shows the work.\n',
    'Results matter. Over 3 years I grew revenue by $40M across 12 teams, see: {{CASE_LINK}}\n',
    '<p>I led the platform. Over the last three years, my teams shipped every quarter and here is how: {{CASE_LINK}}</p>\n',
    '(case study: {{CASE_LINK}}) Thanks again.\n',
    '**Case study:** {{CASE_LINK}}\n',
    'a@b.com | **Case study:** {{CASE_LINK}}\n',
    'Case study:\n{{CASE_LINK}}\n',
    '<p>Case study:\n<a href="{{CASE_LINK}}">here</a></p>\n',
    '<ul><li>Email: a@b.com</li><li>Case study: <a href="{{CASE_LINK}}">here</a></li></ul>\n',
    '<p>a@b.com · <span>Case study:</span> <a href="{{CASE_LINK}}">here</a> · 555</p>\n',
    '<p><strong>Case study:</strong> <a href="{{CASE_LINK}}">link</a></p>\n',
    '<p>Read it ({{CASE_LINK}}) please.</p>\n',
    'a@b.com · <{{CASE_LINK}}>\n',
    'Thanks [case study: {{CASE_LINK}}] again.\n',
    '<a href="https://x.com/{{CASE_LINK}}">x</a> · a@b.com\n',
    '<html><body><p class="contact">City · <a href="{{CASE_LINK}}">Case study</p>\n<h2>Experience</h2>\n<ul><li>Led 40 engineers</li></ul>\n'
    '<p>Portfolio <a href="https://x.com">x</a></p></body></html>\n',
    '<p><a href="{{CASE_LINK}}">Case study</p>\n<p>Keep me: <a href="https://x.com">x</a></p>\n',
    '<p><a href="{{CASE_LINK}}">Case study</p><h2>Experience</h2><p>Led 40 engineers <a href="https://x.com">x</a></p>\n',
    '<p>Contact <a href="{{CASE_LINK}}">Case study <a href="https://x.com">x</a></p>\n',
    # other adversarial lines from the probes
    'More at {{CASE_LINK}}.\n',
    'I led the work. See how: {{CASE_LINK}} for details.\n',
    '<p>Dr. Smith: {{CASE_LINK}}</p>\n',
    '{{CASE_LINK}} is my case study.\n',
    '{{CASE_LINK}} · a@b.com\n',
    'a · {{CASE_LINK}} · b · {{CASE_LINK}}\n',
    '<a href="{{CASE_LINK}}" title="a>b">Case</a> · a@b.com\n',
    '<a\n  href="{{CASE_LINK}}">Case study</a>\nB\n',
    '<meta content="{{CASE_LINK}}">\n',
    '<p data-x="{{CASE_LINK}}">Hello world</p>\n',
    'City — a@b.com — Case study: {{CASE_LINK}}\n',
    'a@b.com; 555-1234; Case study: {{CASE_LINK}}\n',
    'Riverton, Ohio, Case study: {{CASE_LINK}}\n',
    'Case study: {{CASE_LINK}} · Also: {{CASE_LINK}}\n',
    '<p>a@b.com · <a href="{{CASE_LINK}}">x</a> · <a href="{{CASE_LINK}}">y</a> · 555</p>\n',
    '<p>Built a team from zero to 12.</p><p class="closer">Case study: {{CASE_LINK}}</p>\n',
    '<li>Led a team</li><li>More about my work: {{CASE_LINK}}</li>\n',
    'Best regards,\nJane Doe\nCase study: {{CASE_LINK}}\n',
    'a@b.com · Here is how this whole application was put together: {{CASE_LINK}}\n',
    'a@b.com · Case-study: {{CASE_LINK}}\n',
    '- Led a team of 40 engineers. Case study: {{CASE_LINK}}\n',
    'a@b.com · Case study: {{CASE_LINK}}\r\nNext\r\n',
    # the third review: a label left pointing at nothing (M1), a look-alike attribute (M2), a placeholder in another case (L4)
    '<p>Case study:<br>{{CASE_LINK}}</p>\n',
    '<p>How this application was put together:<br><a href="{{CASE_LINK}}">here</a></p>\n',
    '<p>I would love to discuss:<br>{{CASE_LINK}}</p>\n',
    '<li>Case study:</li><li>{{CASE_LINK}}</li>\n',
    '<tr><td>Case study:</td><td><a href="{{CASE_LINK}}">x</a></td></tr>\n',
    '<a href="https://keep" data-href="{{CASE_LINK}}">Keep text</a> · a\n',
    '<p>a · <a data-href="{{CASE_LINK}}" href="https://keep">Keep text</a> more</p>\n',
    'Contact a@b.com · {{case_link}} · {{CASE_LINK}}\n',
    '<a title=, {{case_link}}>x</a> · {{CASE_LINK}}\n',
    'See {{Case_Link}} here\n',
    # the fourth review: an `href` inside another attribute's value or a second `href` is not the anchor's link (M-A), misnested anchors (L1)
    '<a href="https://keep" title=" href={{CASE_LINK}}">Keep text</a> · a\n',
    '<p>a · <a href="https://keep" title="see href=\'{{CASE_LINK}}\'">Keep text</a></p>\n',
    '<p>a · <a href="https://keep" href="{{CASE_LINK}}">Keep text</a></p>\n',
    '<p><a href="{{CASE_LINK}}" title="a > b" href="https://keep">Keep text</a> · a</p>\n',
    '<p><a href="{{CASE_LINK}}"><b>Case</a> study</b> more</p>\n',
    '<p><span>x <a href="{{CASE_LINK}}">y</span></a> z</p>\n',
    # the real shapes
    REAL_CONTACT,
    REAL_BR_LABEL,
    'Jordan\n{{CASE_LINK}}\nMore text\n',
    'Dear team,\n\nI would welcome a chat.\n\n{{CASE_LINK}}\n\nJordan\n',
    'A\n\nMore about my work is here: {{CASE_LINK}}\n\nJordan\n',
    '[Case study]({{CASE_LINK}})\n',
]


def _characters(text):
    """The visible characters of `text`, line by line through the HTML parser, with the link set aside: spaces and `&nbsp;` gone and every separator
    (`·`, `|`, `•` or its entity) written as `·`."""
    pieces = []
    for line in text.splitlines():
        parser = _VisibleText()
        parser.feed(line)
        pieces.append(_MARKDOWN_LINK.sub("", parser.finish()).replace(PH, ""))
    visible = _PAD_ENTITY.sub("", _SEP_ENTITY.sub("·", "".join(pieces)))
    return re.sub(r"\s+", "", visible.replace("|", "·").replace("•", "·"))


def _removed(before, after):
    """The visible characters the strip took away, or None when it also added or changed some."""
    kept = _characters(before)
    ops = difflib.SequenceMatcher(None, kept, _characters(after), autojunk=False).get_opcodes()
    if any(tag in ("insert", "replace") for tag, *_ in ops):
        return None
    return "".join(kept[start:end] for tag, start, end, *_ in ops if tag == "delete")


def _removal_is_allowed(before, after):
    """True when what vanished is separators (at most one per link) and listed labels, and `*`, `_` and `:` only inside a label."""
    removed = _removed(before, after)
    if removed is None or not REMOVABLE.fullmatch(removed.lower()):
        return False
    return sum(removed.count(mark) for mark in "·,") <= before.count(PH)


def _unmatched_tags(text):
    """How many tags lack a partner, name by name: opening and closing tags of one name are counted and the gap added up (void tags aside).
    A stray closing tag therefore always scores worse than no tag, even where the input held a misnested pair."""
    opened = {}
    for closing, name in re.findall(r"<(/?)([a-zA-Z][a-zA-Z0-9]*)\b[^<>]*>", text):
        if name.lower() not in VOID:
            opened[name.lower()] = opened.get(name.lower(), 0) + (-1 if closing else 1)
    return sum(abs(gap) for gap in opened.values())


def _is_subsequence(wanted, lines):
    remaining = iter(lines)
    return all(any(line == want for line in remaining) for want in wanted)


@pytest.mark.parametrize("text", CASES, ids=range(len(CASES)))
def test_the_strip_removes_only_the_link_a_listed_label_and_a_separator_or_reports_the_line(text):
    stripped, inside = tailor_guard.strip_case_link_checked(text)
    assert PH not in stripped
    untouched = [line for line in text.splitlines(keepends=True) if PH not in line]
    assert _is_subsequence(untouched, stripped.splitlines(keepends=True)), (text, stripped)
    assert inside or _removal_is_allowed(text, stripped), f"silently removed {_removed(text, stripped)!r}: {text!r} -> {stripped!r}"
    assert inside or _unmatched_tags(stripped) <= _unmatched_tags(text), (text, stripped)  # a reported line may keep imperfect markup
    if "<" in text:
        assert set(html_problems(stripped)) <= set(html_problems(text)), (text, stripped)


def test_the_tag_count_scores_a_stray_closing_tag_worse_than_a_misnested_pair():
    misnested = "<p><a href=\"x\"><b>Case</a> study</b> more</p>"
    assert _unmatched_tags("<p> study</b> more</p>") > _unmatched_tags(misnested) == 0
    assert _unmatched_tags("<p><span>x  z</p>") > _unmatched_tags("<p><span>x <a href=\"x\">y</span></a> z</p>") == 0


@pytest.mark.parametrize("text,expected", [
    (REAL_CONTACT, '<p class="contact">Springfield, IL (US-remote) · <a href="mailto:a@b.com">a@b.com</a> · <a href="https://github.com/x">github.com/x</a></p>\n'),
    (REAL_BR_LABEL, '<p class="contact">Springfield · <a href="mailto:a@b.com">a@b.com</a> · <a href="https://github.com/x">github.com/x</a></p>\n'),
    ("Jordan\n{{CASE_LINK}}\nMore text\n", "Jordan\nMore text\n"),
    ("Dear team,\n\nI would welcome a chat.\n\n{{CASE_LINK}}\n\nJordan\n", "Dear team,\n\nI would welcome a chat.\n\n\nJordan\n"),
    ("Intro\nHow this application was put together: {{CASE_LINK}}\nNext\n", "Intro\nNext\n"),
    ("[Case study]({{CASE_LINK}})\n", ""),
    ("**Case study:** {{CASE_LINK}}\n", ""),
    ("a@b.com | **Case study:** {{CASE_LINK}}\n", "a@b.com\n"),
    ("Riverton, Ohio, Case study: {{CASE_LINK}}\n", "Riverton, Ohio\n"),
])
def test_the_real_shapes_are_stripped_cleanly_and_silently(text, expected):
    assert tailor_guard.strip_case_link_checked(text) == (expected, [])


@pytest.mark.parametrize("text", [
    "Riverton, Ohio Case study: {{CASE_LINK}}\n",  # R1: the comma is part of the text, not a separator next to the label
    "Lakeside, OH Case study: {{CASE_LINK}}\n",
    "Jane Doe Senior Leader Case study: {{CASE_LINK}}\n",  # R3: a label counts only at the start of a block or after a separator
    "<p>I would love to discuss: {{CASE_LINK}}</p>\n",  # R3: not a listed label
    "The case study: {{CASE_LINK}} shows the work.\n",
    "Results matter. Over 3 years I grew revenue by $40M, see: {{CASE_LINK}}\n",  # R4
    "<p><a href=\"{{CASE_LINK}}\">Case study</p>\n<h2>Experience</h2>\n",  # R2: an anchor that never closes
    "Case study:\n{{CASE_LINK}}\n",  # R5: the label on the line before is left, so the owner is told
])
def test_a_shape_the_strip_cannot_name_is_reported(text):
    stripped, inside = tailor_guard.strip_case_link_checked(text)
    assert inside, (text, stripped)


def test_an_unclosed_anchor_never_reaches_the_next_anchor_or_the_next_line():
    text = ('<html><body><p class="contact">City · <a href="{{CASE_LINK}}">Case study</p>\n<h2>Experience</h2>\n<ul><li>Led 40 engineers</li></ul>\n'
            '<p>Portfolio <a href="https://x.com">x</a></p></body></html>\n')
    stripped, inside = tailor_guard.strip_case_link_checked(text)
    assert stripped.splitlines()[1:] == text.splitlines()[1:] and inside == [1]
    assert stripped.splitlines()[0].startswith('<html><body><p class="contact">City ·')


def test_a_comma_inside_the_text_before_a_label_is_never_taken_as_a_separator():
    stripped, inside = tailor_guard.strip_case_link_checked("Riverton, Ohio Case study: {{CASE_LINK}}\n")
    assert stripped.startswith("Riverton, Ohio") and inside == [1]


def test_the_note_names_the_line_without_claiming_it_was_a_sentence():
    assert "sentence" not in tailor_guard.STRIP_NOTE


@pytest.mark.parametrize("text", [
    "<p>Case study:<br>{{CASE_LINK}}</p>\n",  # M1: the label stays on the line, pointing at nothing
    "<p>How this application was put together:<br><a href=\"{{CASE_LINK}}\">here</a></p>\n",
    "<p>I would love to discuss:<br>{{CASE_LINK}}</p>\n",
    "<li>Case study:</li><li>{{CASE_LINK}}</li>\n",
    "<tr><td>Case study:</td><td><a href=\"{{CASE_LINK}}\">x</a></td></tr>\n",
])
def test_a_label_or_lead_in_left_with_nothing_after_it_on_the_same_line_is_reported(text):
    stripped, inside = tailor_guard.strip_case_link_checked(text)
    assert inside == [1] and "{{" not in stripped and ":" in stripped, (text, stripped)


@pytest.mark.parametrize("text", [
    '<a href="https://keep" data-href="{{CASE_LINK}}">Keep text</a> · a\n',  # M2: data-href is no href
    '<p>a · <a data-href="{{CASE_LINK}}" href="https://keep">Keep text</a> more</p>\n',
    '<a href="https://keep" x-href="{{CASE_LINK}}">Keep text</a>\n',
])
def test_only_a_real_href_makes_an_anchor_the_case_link_and_the_other_anchor_and_its_text_stay(text):
    stripped, inside = tailor_guard.strip_case_link_checked(text)
    assert "Keep text" in stripped and "https://keep" in stripped and inside == [1], (text, stripped)


@pytest.mark.parametrize("text,expected", FIFTH_REVIEW, ids=range(len(FIFTH_REVIEW)))
def test_a_shape_that_is_not_exactly_an_anchor_to_the_placeholder_keeps_its_text_and_is_reported(text, expected):
    assert tailor_guard.strip_case_link_checked(text) == (expected, [1])


def test_the_placeholder_is_matched_exactly_and_never_in_another_case():
    text = "Contact a@b.com · {{case_link}} · {{CASE_LINK}}\nSee {{Case_Link}} here\n"
    stripped, inside = tailor_guard.strip_case_link_checked(text)
    assert stripped == "Contact a@b.com · {{case_link}}\nSee {{Case_Link}} here\n" and inside == []
    attribute = '<a title=, {{case_link}}>x</a> · {{CASE_LINK}}\n'
    assert tailor_guard.strip_case_link_checked(attribute)[0] == '<a title=, {{case_link}}>x</a>\n'


@pytest.mark.parametrize("name,text", [
    ("spaces", " " * 50_000 + PH + "\n"),
    ("break then spaces", "<br>" + " " * 50_000 + PH + "\n"),
    ("anchor starts", "<a " * 16_000 + PH + "\n"),
    ("nbsp", "&nbsp;" * 8_000 + PH + "\n"),
    ("lone angle brackets", "<" * 50_000 + PH + "\n"),
    ("open square brackets", "[" * 50_000 + PH + "\n"),
    ("inline tags before a label", "<b>" * 20_000 + "Case study: " + PH + "\n"),
    ("spaces before a label", "a" + " " * 50_000 + "Case study: " + PH + "\n"),
    ("tabs and a separator", "a" + "\t" * 50_000 + "·" + PH + "\n"),
    ("empty bare values", "<a" + " k=  " * 20_000 + PH + "\n"),
    ("quoted attributes", "<a " + 'k="v" ' * 20_000 + PH + "\n"),
    ("quoted attributes, then the link", "<a " + 'k="v" ' * 30 + 'href="' + PH + '" ' + "k=  " * 20_000 + ">x</a>\n"),
])
def test_a_long_run_of_spaces_or_tags_cannot_make_the_strip_slow(name, text):
    started = time.monotonic()
    stripped, _ = tailor_guard.strip_case_link_checked(text)
    assert time.monotonic() - started < 1.0, name
    assert PH not in stripped
