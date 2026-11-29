"""Markdown twins to a flat block list for the case page, plus the contact-line city strip."""
from __future__ import annotations

import re

from . import replay

HEADING = re.compile(r"^(#{1,6})\s+(.*)$")
BULLET = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s+(.*)$")
RULE = re.compile(r"^\s*(?:-{3,}|\*{3,}|_{3,})\s*$")
REF_DEFINITION = re.compile(r"^\s{0,3}\[[^\]]+\]:\s*\S+.*$")
COMMENT = re.compile(r"<!--.*?-->", re.DOTALL)
UNCLOSED_COMMENT = re.compile(r"<!--.*\Z", re.DOTALL)
# One level of nested brackets in link text; parentheses inside the target may nest two deep.
LINK_TEXT = r"((?:[^\[\]]|\[[^\[\]]*\])*)"
LINK_TARGET = r"\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)"
IMAGE = re.compile(r"!\[" + LINK_TEXT + r"\]" + LINK_TARGET)
LINK = re.compile(r"\[" + LINK_TEXT + r"\]" + LINK_TARGET)
REFERENCE_LINK = re.compile(r"\[" + LINK_TEXT + r"\]\[[^\]]*\]")
AUTOLINK = re.compile(r"<((?:https?|mailto):[^>\s]*)>")
TAG = re.compile(r"</?[A-Za-z!][^>]*>")
TAG_BEFORE_PUNCTUATION = re.compile(TAG.pattern + r"(?=[.,;:!?)])")
UNCLOSED_TAG = re.compile(r"</?[A-Za-z!][^>]*$")
CODE = re.compile(r"`([^`]*)`")
CODE_SLOT = re.compile(r"\x00(\d+)\x00")
STAR = re.compile(r"(\*{1,3})(?=\S)(.+?)(?<=\S)\1")
# Underscores mark emphasis only at word edges: snake_case_name stays whole, as in markdown.
UNDERSCORE = re.compile(r"(?<!\w)(_{1,3})(?=\S)(.+?)(?<=\S)\1(?!\w)")
EMPHASIS_PASSES = 3  # ***bold italic*** unwraps one marker pair per pass
MAX_HEADING_LEVEL = 3
SEGMENT = "·"
CITY_SEGMENT = re.compile(r"^[A-Z][A-Za-z .'-]+, [A-Z]{2}$")
CONTACT_MARKS = ("·", "|")
SEPARATOR_CLASS = r"(?:\s*[·,;|—–]\s*|\s+-\s+)"
NOTE = r"(?:\s*\((?:[^()]|\([^()]*\))*\))?"
EDGE_SEPARATORS = " ·,;|—–-"
SENTENCE_BREAK = re.compile(r"(?<=[.!?])\s+")


def inline_text(text: str) -> str:
    """Inline markdown and raw HTML reduced to their visible text; whitespace collapsed. Link targets never survive."""
    spans: list[str] = []

    def stash(match: re.Match) -> str:
        spans.append(match.group(1))
        return f"\x00{len(spans) - 1}\x00"

    text = CODE.sub(stash, text)
    text = IMAGE.sub(r"\1", text)
    text = LINK.sub(r"\1", text)
    text = REFERENCE_LINK.sub(r"\1", text)
    text = AUTOLINK.sub(r"\1", text)
    text = TAG_BEFORE_PUNCTUATION.sub("", text)
    text = TAG.sub(" ", text)
    text = UNCLOSED_TAG.sub(" ", text)
    for _ in range(EMPHASIS_PASSES):
        text = STAR.sub(r"\2", text)
        text = UNDERSCORE.sub(r"\2", text)
    text = CODE_SLOT.sub(lambda m: spans[int(m.group(1))], text)
    return " ".join(text.split())


def md_to_blocks(markdown: str) -> list[dict]:
    """Headings, list items and paragraphs only. Rules and blank lines separate; nothing carries markup.
    HTML comments are removed over the whole document first, so a multi-line private note never reaches a block."""
    markdown = UNCLOSED_COMMENT.sub("", COMMENT.sub(" ", markdown))
    out: list[dict] = []
    paragraph: list[str] = []

    def flush() -> None:
        if paragraph:
            out.append({"t": "p", "text": " ".join(paragraph)})
            paragraph.clear()

    for raw in markdown.splitlines():
        line = raw.rstrip()
        if not line.strip() or RULE.match(line) or REF_DEFINITION.match(line):
            flush()
            continue
        heading = HEADING.match(line)
        if heading:
            flush()
            out.append({"t": "h", "level": min(len(heading.group(1)), MAX_HEADING_LEVEL), "text": inline_text(heading.group(2))})
            continue
        bullet = BULLET.match(line)
        if bullet:
            flush()
            out.append({"t": "li", "text": inline_text(bullet.group(1))})
            continue
        text = inline_text(line)
        if text:
            paragraph.append(text)
    flush()
    return [block for block in out if block["text"]]


def city_token(fact_sheet: str) -> str:
    """The 'City, ST' segment of the identity line, 'Name · City, ST (note) · …' -> 'City, ST'; '' when none has that shape."""
    for part in replay.identity_line(fact_sheet).split(SEGMENT):
        candidate = part.split("(")[0].strip()
        if CITY_SEGMENT.match(candidate):
            return candidate
    return ""


CITY_FINDING = "names the home city; the web copy never carries it"


def city_word(city: str) -> re.Pattern | None:
    """Case-insensitive whole-word pattern for the name in a 'City, ST' token ('Springfield'); None when there is no city."""
    name = city.split(",")[0].strip()
    return re.compile(r"(?<!\w)" + re.escape(name) + r"(?!\w)", re.IGNORECASE) if name else None


def city_findings(fact_sheet: str, fields: list[tuple[str, object]]) -> list[str]:
    """'<field>: names the home city …' for each served text field holding the identity city word. Never echoes the city."""
    word = city_word(city_token(fact_sheet))
    if word is None:
        return []
    return [f"{name}: {CITY_FINDING}" for name, text in fields if isinstance(text, str) and word.search(text)]


def _token_patterns(token: str) -> list[re.Pattern]:
    """The token on word boundaries with an attached '(note)' and one adjoining separator. A parenthetical holding only the token
    goes whole. Leading separator first ('Globex, City · 2023' -> 'Globex · 2023'), then trailing ('City (US-remote) · email' -> 'email')."""
    bare = r"(?<!\w)" + re.escape(token) + r"(?!\w)"
    alone = re.compile(r"\s*\(\s*" + bare + r"\s*\)")
    with_note = bare + NOTE
    return [alone, re.compile(SEPARATOR_CLASS + with_note), re.compile(with_note + SEPARATOR_CLASS), re.compile(with_note)]


def _remove_token(text: str, token: str) -> str:
    changed = text
    *attached, bare = _token_patterns(token)
    for pattern in attached:
        changed = pattern.sub("", changed)
    changed = bare.sub(" ", changed)
    return " ".join(changed.split()).strip(EDGE_SEPARATORS) if changed != text else text


def _drop_city_sentences(text: str, word: str) -> str:
    mention = re.compile(r"(?<!\w)" + re.escape(word) + r"(?!\w)")
    if not mention.search(text):
        return text
    return " ".join(s for s in SENTENCE_BREAK.split(text) if not mention.search(s))


def _is_contact_like(block: dict) -> bool:
    return block.get("t") == "h" or any(mark in block["text"] for mark in CONTACT_MARKS)


def _strip_block(block: dict, city: str, word: str) -> dict:
    text = block["text"]
    stripped = _remove_token(text, city) if _is_contact_like(block) else _drop_city_sentences(text, word)
    return block if stripped == text else {**block, "text": stripped}


def strip_city(blocks: list[dict], city: str) -> list[dict]:
    """New list with the city gone from every block. Headings and contact-like lines lose the 'City, ST' token and one separator;
    prose loses the whole sentence naming the city; a block left empty is dropped. Untouched blocks come back as equal copies.
    The PDF is never touched."""
    if not city:
        return [dict(block) for block in blocks]
    word = city.split(",")[0].strip()
    return [dict(b) for b in (_strip_block(block, city, word) for block in blocks) if b["text"]]
