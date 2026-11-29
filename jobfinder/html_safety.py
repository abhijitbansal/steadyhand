"""Static check of a model-written resume.html before headless Chrome renders it.

Chrome loads whatever a page names, and a page can name local files (`<iframe src="file:///...">`, `<embed>`, a
stylesheet `<link>`, a `url()` in CSS). Python's `html.parser` and Chrome disagree about comments, foreign content
(`<svg>`, `<math>`), CDATA and where a `<style>` ends, so a check built on the parser alone passes pages that Chrome reads
differently. This check therefore does not trust the parser to find the tags: it removes plain comments, refuses every
construct the two could read differently, requires each `<` in what is left to open an allow-listed tag, and runs
parser-independent sweeps for `url()`/`@import` and for dangerous URL schemes. It is the first of two layers: the render
(`render.html_to_pdf(locked_down=True)`) serves the checked text over loopback HTTP with a Content-Security-Policy header,
which a page cannot change and an http origin cannot reach `file:` under. Stdlib only.
"""
from __future__ import annotations

import html
import re
from html.parser import HTMLParser
from urllib.parse import urlsplit

PLACEHOLDER = "{{CASE_LINK}}"
# Every tag the real resumes use, plus ordinary text-level markup. Nothing here loads a resource except `img`, `a` and `meta`,
# and those are checked attribute by attribute below.
ALLOWED_TAGS = frozenset(
    "html head body meta title style a abbr address article aside b bdi bdo big blockquote br caption center cite code col "
    "colgroup dd del dfn div dl dt em figcaption figure font footer h1 h2 h3 h4 h5 h6 header hgroup hr i img ins kbd li main "
    "mark nav ol p pre q rp rt ruby s samp section small span strike strong sub sup table tbody td tfoot th thead time tr tt u "
    "ul var wbr".split()
)
# Attributes that make the browser fetch something; `href` counts only off anchors.
FETCH_ATTRS = frozenset({"src", "data", "poster", "background", "action", "formaction", "ping", "manifest", "longdesc", "xlink:href", "dynsrc", "lowsrc"})
NAVIGATION_TAGS = frozenset({"a", "area"})
NAVIGATION_SCHEMES = frozenset({"http", "https", "mailto", "tel"})
INLINE_IMAGE = re.compile(r"^data:image/(?:png|jpeg|gif|webp)[;,]", re.IGNORECASE)
_COMMENT_END = re.compile(r"--!?>")
_DOCTYPE = re.compile(r"<!doctype\b[^<>]*>", re.IGNORECASE)
_TAG_AFTER_LT = re.compile(r"/?([A-Za-z][A-Za-z0-9]*)")
_TITLE = re.compile(r"<title\b[^>]*>(.*?)(?:</title\s*>|$)", re.IGNORECASE | re.DOTALL)
_CSS_COMMENT = re.compile(r"/\*.*?\*/", re.DOTALL)
_CSS_ESCAPE = re.compile(r"\\([0-9a-fA-F]{1,6})\s?|\\(.)", re.DOTALL)
_CSS_URL = re.compile(r"url\s*\(\s*(['\"]?)(.*?)\1\s*\)", re.IGNORECASE | re.DOTALL)
_CSS_FETCHERS = re.compile(r"@import|image-set\s*\(|\bsrc\s*\(|expression\s*\(|-moz-binding|\bbehavior\s*:", re.IGNORECASE)
_URL_NOISE = re.compile(r"[\t\n\r]")
_EDGE_NOISE = re.compile(r"^[\x00-\x20]+|[\x00-\x20]+$")
# A scheme that reaches a local file, runs code, or opens a browser-internal page. Preceded by a letter or digit it is part of
# a word ("profile:"), so it does not count.
_SCHEMES = r"(?:file|filesystem|blob|ftp|javascript|vbscript|view-source|chrome|chrome-extension)"
# Two contexts make a scheme dangerous wherever the parser thinks it sits: assigned to something (`=` then an optional quote,
# whatever follows the colon), and written as a URL (colon followed directly by something that is not a space or a tag, as in
# `file:///x` or `javascript:alert(1)`). Plain wording such as "JavaScript: React", "Chrome: built an extension" or
# "<b>FTP:</b> legacy" is text a resume says, and is neither.
_ASSIGNED_SCHEME = re.compile(rf"=\s*[\"']?\s*{_SCHEMES}\s*:", re.IGNORECASE)
_URL_SCHEME = re.compile(rf"(?<![a-z0-9]){_SCHEMES}\s*:(?![\s<]|$)", re.IGNORECASE)


def strip_plain_comments(text: str) -> tuple[str, list[str]]:
    """Remove comments that hold only text. Comments Chrome and Python's parser could read differently are problems:
    abrupt ones (`<!-->`, `<!--->`), ones ended by `--!>`, unfinished ones, and any that contain `<` or `>`."""
    out: list[str] = []
    problems: list[str] = []
    pos = 0
    while (start := text.find("<!--", pos)) >= 0:
        out.append(text[pos:start])
        body_from = start + 4
        rest = text[body_from:]
        if rest.startswith(">") or rest.startswith("->"):
            problems.append("an HTML comment that ends abruptly (<!--> or <!--->) is not allowed")
            return text, problems
        end = _COMMENT_END.search(rest)
        if end is None:
            problems.append("an unfinished HTML comment is not allowed")
            return text, problems
        if end.group().endswith("!>"):
            problems.append("an HTML comment closed by --!> is not allowed")
            return text, problems
        if "<" in rest[: end.start()] or ">" in rest[: end.start()]:
            problems.append("an HTML comment that contains < or > is not allowed")
            return text, problems
        pos = body_from + end.end()
    out.append(text[pos:])
    return "".join(out), problems


def _unescape_css(text: str) -> str:
    """CSS lets `\\75rl(` spell `url(`: decode escapes and drop comments before looking for fetchers."""
    def char(match: re.Match) -> str:
        if match.group(1):
            code = int(match.group(1), 16)
            return chr(code) if 0 < code <= 0x10FFFF else "\ufffd"
        return match.group(2)
    return _CSS_ESCAPE.sub(char, _CSS_COMMENT.sub("", text))


def css_problems(css: str) -> list[str]:
    plain = _unescape_css(html.unescape(css))
    problems = []
    if _CSS_FETCHERS.search(plain):
        problems.append("a CSS @import, image-set(), src() or similar is not allowed")
    if any(not INLINE_IMAGE.match(_URL_NOISE.sub("", m.group(2)).strip()) for m in _CSS_URL.finditer(plain)):
        problems.append("a CSS url() other than a small inline image is not allowed")
    return problems


def _url_problem(attr: str, value: str, navigation: bool) -> str | None:
    clean = _EDGE_NOISE.sub("", _URL_NOISE.sub("", value))  # browsers drop tabs and newlines, and trim control characters and spaces
    if clean.startswith("#") or (navigation and clean in ("", PLACEHOLDER)):
        return None
    if INLINE_IMAGE.match(clean):
        return None
    try:
        scheme = urlsplit(clean).scheme.lower()
    except ValueError:
        return f"{attr} with an unreadable URL is not allowed"
    if navigation and scheme in NAVIGATION_SCHEMES:
        return None
    if scheme == "":
        return f"{attr} with a relative URL is not allowed (it resolves to a local file)"
    return f"{attr} with a {scheme}: URL is not allowed"


class _Attributes(HTMLParser):
    """Looks only at attributes. Which tags exist is decided by the allow-list sweep, not by this parser."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.problems: list[str] = []

    def _add(self, problem: str) -> None:
        if problem not in self.problems:
            self.problems.append(problem)

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        for name, raw in attrs:
            value = raw or ""
            if name.startswith("on"):
                self._add(f"the {name} event attribute is not allowed")
            elif name == "http-equiv":
                self._add("<meta http-equiv> is not allowed")
            elif name == "srcset":
                self._add("srcset is not allowed")
            elif name == "style":
                for problem in css_problems(value):
                    self._add(problem)
            elif name == "href" or name in FETCH_ATTRS:
                problem = _url_problem(name, value, navigation=name == "href" and tag in NAVIGATION_TAGS)
                if problem:
                    self._add(problem)


def _tag_problems(text: str) -> list[str]:
    """Every `<` must open the doctype or an allow-listed tag, and the last tag must be finished."""
    problems: list[str] = []
    position = 0
    while (start := text.find("<", position)) >= 0:
        position = start + 1
        if _DOCTYPE.match(text, start):
            continue
        named = _TAG_AFTER_LT.match(text, start + 1)
        if text.startswith("<!", start) or text.startswith("<?", start):
            problems.append("a declaration, CDATA section or processing instruction (<! or <?) is not allowed")
        elif named is None:
            problems.append("a stray < is not allowed (write &lt;)")
        elif named.group(1).lower() not in ALLOWED_TAGS:
            problems.append(f"<{named.group(1).lower()}> is not allowed")
    if text.rfind("<") > text.rfind(">"):
        problems.append("an unfinished tag is not allowed")
    return list(dict.fromkeys(problems))


def _sweeps(text: str) -> list[str]:
    """Parser-independent reads of the whole text: CSS fetchers anywhere, and dangerous URL schemes anywhere."""
    plain = html.unescape(text)
    problems = css_problems(plain)
    squeezed = _URL_NOISE.sub("", plain)
    if any(pattern.search(form) for pattern in (_ASSIGNED_SCHEME, _URL_SCHEME) for form in (plain, squeezed)):
        problems.append("a file:, javascript: or similar URL is not allowed anywhere in the page")
    for match in _TITLE.finditer(text):
        if "<" in match.group(1):
            problems.append("a <title> that contains < is not allowed")
    return problems


def prepare(text: str) -> tuple[str, list[str]]:
    """(page to render, problems). The page is the input with plain comments removed; problems is empty when it is plain.
    The same text is checked and rendered, so what was approved is what Chrome reads."""
    stripped, problems = strip_plain_comments(text)
    if problems:
        return text, problems
    problems = _tag_problems(stripped)
    attributes = _Attributes()
    try:
        attributes.feed(stripped)
        attributes.close()
    except Exception:  # noqa: BLE001 - a page the parser cannot read is not a page to render
        problems.append("the page could not be parsed, so it is not allowed")
    problems += attributes.problems + _sweeps(stripped)
    return stripped, list(dict.fromkeys(problems))


def html_problems(text: str) -> list[str]:
    """What in this page would make Chrome fetch or run something. Empty means the page is plain."""
    return prepare(text)[1]
