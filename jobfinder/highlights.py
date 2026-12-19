"""The top section of a tailored resume: `Highlights for <job title>`, and no bullet there that Experience says again.

Used by `jf tailor-guard` on the drafts of one job, never on an applied job's folder and never by `jf validate`. The checks read
`resume.md` and `resume.html` and return `(line, rule)` pairs: the rule name and the line, never any text from the resume.
"""
from __future__ import annotations

import html
import re

from . import blocks

RULE_HEADING = "highlights-heading"
RULE_REPEAT = "highlights-repeat"
HEADING_PREFIX = "Highlights for "
TARGET_ROLE_PLACEHOLDER = "{{TARGET_ROLE}}"  # in every archetype's Highlights heading; the tailor run puts the job title there

# A Highlights bullet repeats an Experience bullet when this share of the Highlights bullet's normalised words is also in that one
# Experience bullet. Measured on a resume that restates its Experience in its Summary, kept as a fictional fixture
# (`tests/fixtures/highlights/sample-resume.md`): its six Summary bullets score 0.17, 0.47, 0.78, 0.87, 0.88 and 0.93 against their closest
# Experience bullet, so four are caught; the 0.47 one joins two Experience bullets (from two employers) into one claim, which is what
# Highlights is meant to do. The archetype placeholders score 0.41 or lower (`tests/test_tailor_guard.py` runs every archetype through the rules).
HIGHLIGHT_REPEAT_THRESHOLD = 0.6

STOP_WORDS = frozenset(
    "a an and are as at be been by for from has have had how i in into is it its me my of on or our so than that the their then "
    "these this those to was we were what when where which while who whom why will with within without you your".split()
)
_TOKEN = re.compile(r"[a-z0-9]+")
_BRACKET_TAIL = re.compile(r"\s*\([^()]*\)\s*[.;]?\s*$")
_TAGS = re.compile(r"<[^>]*>")
_H2 = re.compile(r"<h2\b([^>]*)>(.*?)</h2>", re.DOTALL | re.IGNORECASE)
_LIST = re.compile(r"<ul\b[^>]*>(.*?)</ul>", re.DOTALL | re.IGNORECASE)
_ITEM = re.compile(r"<li\b[^>]*>(.*?)</li>", re.DOTALL | re.IGNORECASE)
_OLD_SUMMARY = re.compile(r"<p\b[^>]*\bclass\s*=\s*[\"'][^\"']*\bsummary\b[^\"']*[\"'][^>]*>", re.IGNORECASE)
_HIGHLIGHTS_CLASS = re.compile(r"\bclass\s*=\s*[\"'][^\"']*\bhighlights\b", re.IGNORECASE)
_MD_HEADING = re.compile(r"^##\s+(.*?)(?:\s+#+)?\s*$")  # closing hashes count only after a space: a title may end in `#` (`C#`)
_TRAILING = " .,;:!?#"

Bullets = list[tuple[int, str]]  # (line number, text)


def _stem(word: str) -> str:
    if len(word) > 4 and word.endswith("ies"):
        return word[:-3] + "y"
    for suffix in ("ing", "ed", "s"):
        if len(word) > len(suffix) + 2 and word.endswith(suffix) and not word.endswith("ss"):
            return word[: -len(suffix)]
    return word


def words(text: str) -> frozenset[str]:
    """Lowercase words with punctuation, stop words and one-letter words dropped, and a light plural and tense stem."""
    found = (match for match in _TOKEN.findall(text.lower().replace("'", "")) if match not in STOP_WORDS)
    return frozenset(_stem(word) for word in found if len(word) > 1 or word.isdigit())


def overlap(highlight: str, experience: str) -> float:
    """The share of the Highlights bullet's words that the Experience bullet also has (the trailing `(Employer)` tag is not counted)."""
    own = words(_BRACKET_TAIL.sub("", highlight))
    return len(own & words(experience)) / len(own) if own else 0.0


def repeated_lines(top: Bullets, experience: Bullets) -> list[int]:
    """Line numbers of the Highlights bullets that mostly repeat one Experience bullet."""
    return [
        line for line, text in top
        if any(overlap(text, other) >= HIGHLIGHT_REPEAT_THRESHOLD for _, other in experience)
    ]


def _plain(fragment: str) -> str:
    return " ".join(html.unescape(_TAGS.sub("", fragment)).split())


def _line_at(text: str, offset: int) -> int:
    return text.count("\n", 0, offset) + 1


def _norm(text: str) -> str:
    """Case-folded, whitespace collapsed, trailing punctuation and `#` dropped: a heading is compared in this form (so `Highlights  for VP.` and a title ending in `#` match)."""
    return " ".join(html.unescape(text).casefold().split()).rstrip(_TRAILING)


def _in_order_subset(heading_words: list[str], title_words: list[str]) -> bool:
    remaining = iter(title_words)
    return bool(heading_words) and all(word in remaining for word in heading_words)  # `in` on an iterator consumes it: the words keep their order


def _heading_matches(expected: str, heading: str | None, title: str, title_flagged: bool) -> bool:
    if heading is None:
        return False
    if _norm(heading) == _norm(expected):
        return True
    prefix = _norm(HEADING_PREFIX)
    if not title_flagged or not _norm(heading).startswith(f"{prefix} "):
        return False
    # The title holds pay or a term the outbound guard flags, so the heading cannot repeat it whole: it may leave words out, never reorder or add them.
    return _in_order_subset(_norm(heading)[len(prefix) + 1:].split(), _norm(title).split())


def _heading_findings(expected: str, heading: str | None, line: int, title: str, title_flagged: bool) -> list[tuple[int, str]]:
    return [] if _heading_matches(expected, heading, title, title_flagged) else [(line, RULE_HEADING)]


def _markdown_sections(text: str) -> list[tuple[int, str, Bullets]]:
    """The `## ` sections of a resume.md as (heading line, heading text, bullets); a bullet before the first heading belongs to none."""
    sections: list[tuple[int, str, Bullets]] = []
    open_bullet = False  # the last line was a bullet or its continuation: an indented line extends it
    for number, raw in enumerate(text.splitlines(), 1):
        line = raw.rstrip()
        heading = _MD_HEADING.match(line)
        if heading:
            sections.append((number, " ".join(heading.group(1).split()), []))
            open_bullet = False
            continue
        bullet = None if blocks.RULE.match(line) else blocks.BULLET.match(line)  # the markers and rules md_to_blocks reads: the Resume tab and the guard see one list
        if bullet and sections:
            sections[-1][2].append((number, bullet.group(1)))
            open_bullet = True
        elif open_bullet and line[:1].isspace() and line.strip():
            first, text_so_far = sections[-1][2][-1]
            sections[-1][2][-1] = (first, f"{text_so_far} {' '.join(line.split())}")
        else:
            open_bullet = False
    return sections


def markdown_bullets(text: str) -> list[str]:
    """The bullets of the first `## Highlights ...` section of a resume.md, as written and in order; `[]` when there is no such heading or no bullet."""
    section = next((s for s in _markdown_sections(text) if s[1].lower().startswith("highlights")), None)
    return [bullet for _, bullet in section[2]] if section else []


def markdown_findings(text: str, title: str, *, title_flagged: bool = False) -> list[tuple[int, str]]:
    """Findings for `resume.md`: the `## Highlights for <title>` heading and the repeated bullets. `title_flagged` says the outbound guard would flag the
    title (pay, a confidential or grievance term): the heading may then drop words of it."""
    expected = f"{HEADING_PREFIX}{title}"
    sections = _markdown_sections(text)
    top = next((s for s in sections if s[1].lower().startswith("highlights") or s[1].lower() == "summary"), None)
    if top is None:
        return [(1, RULE_HEADING)]
    findings = _heading_findings(expected, top[1], top[0], title, title_flagged)
    experience_sections = [s for s in sections if _norm(s[1]) == "experience"]
    if not experience_sections:
        return findings + [(top[0], RULE_REPEAT)]  # no Experience section to compare with: fail closed, never skip the check
    experience = [b for s in experience_sections for b in s[2]]
    return findings + [(line, RULE_REPEAT) for line in repeated_lines(top[2], experience)]


def html_findings(text: str, title: str, *, title_flagged: bool = False) -> list[tuple[int, str]]:
    """Findings for `resume.html`: an `<h2 class="highlights">Highlights for <title></h2>` and the repeated bullets (see `markdown_findings` for `title_flagged`)."""
    expected = f"{HEADING_PREFIX}{title}"
    h2s = [(m.start(), m.end(), m.group(1), _plain(m.group(2))) for m in _H2.finditer(text)]
    top = next((h for h in h2s if _HIGHLIGHTS_CLASS.search(h[2]) or h[3].lower().startswith("highlights")), None)
    old = _OLD_SUMMARY.search(text)
    if top is None and old is None:
        return [(1, RULE_HEADING)]
    if old is not None and (top is None or old.start() < top[0]):
        findings, start = [(_line_at(text, old.start()), RULE_HEADING)], old.end()  # the old bold title line is always flagged
    else:
        findings, start = _heading_findings(expected, top[3], _line_at(text, top[0]), title, title_flagged), top[1]
    listing = _LIST.search(text, start)
    bullets = [
        (_line_at(text, listing.start(1) + item.start()), _plain(item.group(1)))
        for item in _ITEM.finditer(listing.group(1))
    ] if listing else []
    experience: Bullets = []
    found_experience = False
    for index, (_, end, _, name) in enumerate(h2s):
        if _norm(name) == "experience":
            found_experience = True
            stop = h2s[index + 1][0] if index + 1 < len(h2s) else len(text)
            experience += [(0, _plain(item.group(1))) for item in _ITEM.finditer(text, end, stop)]
    if not found_experience:
        return findings + [(_line_at(text, top[0] if top is not None else start), RULE_REPEAT)]  # fail closed, never skip the check
    return findings + [(line, RULE_REPEAT) for line in repeated_lines(bullets, experience)]
