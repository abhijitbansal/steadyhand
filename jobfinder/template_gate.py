"""The template leak gate (spec 6.5): no owner term in any file `jf template export` writes, binaries' strings included.

Terms come from the owner's own files, so this module names none of them: profile/owner.yaml (name and its parts, file stem,
GitHub handle, site host, the host of `website` and the profile address of `linkedin`), e-mail addresses from owner.yaml, the fact
sheet, the answer bank and tracker/contacts (never private-comp.md, the private answers file or any other file AGENTS.md says no
agent reads), the phone number (digits, from the Identity line and the bank's phone entries; spaces, dots, dashes and brackets
between them are ignored), the full names in tracker/contacts, profile/employer.json, the confidential terms, the company
names on the tracker and the watch list, the past employers (the company of each role heading on the fact sheet, and its first word
when that has four or more letters and is not an ordinary word), the tracker's job ids, the case-study link tokens in
tracker/links.yaml (revoked ones too), and the city and state on the fact sheet's Identity line.
Company names (tracked and past employers) are checked in every shipped file, as written, lowercased, UPPER CASE and Title Case, and joined with a hyphen, an underscore or nothing
("Two Words", "two-words", "TwoWords"); a company whose name is an ordinary word (listed in profile/gate-common-words.txt, which never ships) is checked only where a person
reads it (docs, skills, commands, the README and showcase, examples), as written.
File names and symlink targets are scanned too. Text is read after Unicode NFKC, HTML entity and JSON \\u decoding, with
zero-width characters removed and whitespace runs folded; binaries are read as printable runs (8-bit, UTF-16 both ways), and
gzip, bzip2, xz, zip, PNG compressed text, PDF Flate streams and base64 `data:` URIs in a text file are unpacked and scanned
(the base64 characters themselves are not read as text, so they never spell a short name by chance); a container that cannot be read
(corrupt, encrypted, too large, a filter this module cannot decode) is a finding, never a pass.
Whole strings listed in template/leak-allow.txt are removed first (each line carries the owner ruling it rests on); one counts only
as a whole address, so it must not be followed by a character that carries the address on (`steadyhand-private`, `steadyhand/x.html`).
Findings are `<path>: <kind> <count>`, never the term; a path that holds a term has it replaced by `***`.
Text that paraphrases the owner's career without an exact term is `template_overlap`'s job; `jf template export` runs both.
Run the gate by hand on any folder (paths, kinds and counts only):
    uv run python -c "from pathlib import Path; from jobfinder import template_gate as g; r = Path('.'); print(*g.scan(Path('<folder>'), g.terms(r), g.read_allow(r / g.ALLOW_FILE)), sep='\\n')"
"""
from __future__ import annotations

import base64
import binascii
import bz2
import html
import io
import json
import lzma
import re
import struct
import unicodedata
import zipfile
import zlib
from collections import Counter
from collections.abc import Callable
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlsplit

import yaml

from . import case

KINDS = ("owner", "email", "employer", "confidential", "company", "location", "jobid", "token", "history", "phone", "profile", "contact")
# Kinds that are company names: matched as written, lowercased, upper-cased and title-cased; an ordinary word only where a person reads it.
NAME_KINDS = ("company", "history")
# Products the docs name as tools; never read as "jobs being looked at", whatever the tracker holds.
TOOL_NAMES = {"anthropic", "ashby", "chrome", "claude", "cloudflare", "gmail", "github", "google", "greenhouse", "lever", "linkedin",
              # application tracking systems the apply skills name as tools
              "oracle", "rippling", "workday", "icims", "smartrecruiters", "taleo", "avature"}
# Ordinary English words a tracked company may be called are listed in COMMON_WORDS_FILE (profile/, which never ships: the list
# would name tracked companies). Such a name is checked only in COMPANY_DIRS and COMPANY_FILES and only as written (a
# capital-letter hit in prose); everywhere else it would flag every sentence that uses the word. The file holds one lowercase
# word per line, `#` comments; with no file the set is empty and every company name is checked in every file.
COMMON_WORDS_FILE = Path("profile") / "gate-common-words.txt"
COMPANY_DIRS = ("docs/", ".agents/", ".claude/commands/", "pages/", "examples/")
COMPANY_FILES = ("README.md", "AGENTS.md", "CLAUDE.md", "PRODUCT.md", "LICENSE")
# Files that list tool and host vendors by name (the plugin trim, the generic-host and MCP tool lists, and the Cloudflare runtime
# types Wrangler generates, which name every Workers AI model vendor): a tracked company can share a vendor's name, so company terms
# are not read in them. Every other kind still is. Two are code-owner files, edited by the owner.
VENDOR_LISTS = ("jobfinder/platforms.py", "local/lib/runner-config.ts", "local/lib/runner-config-base.ts", "local/lib/runner-email-config.test.ts", ".claude/settings.json",
                "tests/test_project_settings.py", "tests/test_email_seeds.py", "site/cloudflare-env.d.ts")
ALLOW_FILE = Path("template") / "leak-allow.txt"
_EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
_MIN_PART = 3
_CITY_STATE = re.compile(r"([A-Z][A-Za-z.' -]*),\s*([A-Za-z]+)")
MIN_DERIVED = 4  # a lowercase form of a company name is derived only from names this long (a two-letter name matches as written)


def default_company_scope(path: str) -> bool:
    return path.startswith(COMPANY_DIRS) or path in COMPANY_FILES


def _owner_terms(root: Path) -> set[str]:
    path = root / "profile" / "owner.yaml"
    if not path.is_file():
        return set()
    data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    name = str(data.get("display_name") or "").strip().lower()
    terms = {name, *(part for part in name.split() if len(part) >= _MIN_PART)}
    terms |= {str(data.get(key) or "").strip().lower() for key in ("file_stem", "github_handle")}
    host = urlsplit(str(data.get("site_url") or "")).hostname
    return {term for term in terms | {host or ""} if term}


def _emails(root: Path) -> set[str]:
    """Addresses from named files only: nothing else under profile/ is opened (private-comp.md is never read, AGENTS.md)."""
    found: set[str] = set()
    owner = root / "profile" / "owner.yaml"
    if owner.is_file():
        data = yaml.safe_load(owner.read_text(encoding="utf-8")) or {}
        found |= {str(data.get("contact_email") or "").strip().lower()} - {""}
    named = [root / "profile" / "fact-sheet.md", root / "profile" / "answer-bank.yaml"]
    named += sorted((root / "tracker" / "contacts").glob("*.md")) if (root / "tracker" / "contacts").is_dir() else []
    for path in named:
        if path.is_file():
            found |= {m.lower() for m in _EMAIL.findall(path.read_text(encoding="utf-8", errors="ignore"))}
    return found


def _location_terms(root: Path) -> set[str]:
    """City and state words (4+ letters) of the `City, State` token on the fact sheet's Identity line: the city, and the state when
    it is written in full (`Springfield, Illinois`); a code such as IL is too short. A state named only in a note after the token
    is not a term: a state is not identifying, and generic state lists in the filters would hit it."""
    path = root / "profile" / "fact-sheet.md"
    if not path.is_file():
        return set()
    lines = path.read_text(encoding="utf-8", errors="ignore").splitlines()
    heading = next((i for i, line in enumerate(lines) if line.strip().lower() == "## identity"), None)
    identity = next((line for line in lines[heading + 1:] if line.strip()), "") if heading is not None else ""
    for segment in identity.split("·"):
        match = _CITY_STATE.search(segment)
        if match:
            return {w.lower() for w in re.findall(r"[A-Za-z]{4,}", match.group(1) + " " + match.group(2))}
    return set()


def _job_ids(root: Path) -> set[str]:
    folder = root / "tracker" / "jobs"
    return {p.name.lower() for p in folder.iterdir() if p.is_dir()} if folder.is_dir() else set()


def _link_tokens(root: Path) -> set[str]:
    """Every case-study link token in tracker/links.yaml, revoked ones too: a token opens the owner's page (or shows it existed)."""
    path = root / "tracker" / "links.yaml"
    data = yaml.safe_load(path.read_text(encoding="utf-8")) if path.is_file() else None
    rows = data.get("links", []) if isinstance(data, dict) else data or []
    return {str(row["token"]).strip() for row in rows if isinstance(row, dict) and str(row.get("token") or "").strip()}


def _common_words(root: Path) -> set[str]:
    path = root / COMMON_WORDS_FILE
    lines = path.read_text(encoding="utf-8").splitlines() if path.is_file() else []
    return {line.strip().lower() for line in lines if line.strip() and not line.lstrip().startswith("#")}


def _employer_terms(root: Path) -> set[str]:
    path = root / "profile" / "employer.json"
    if not path.is_file():
        return set()
    data = json.loads(path.read_text(encoding="utf-8"))
    words = [data.get("name", ""), *data.get("domains", []), *data.get("brand_words", []), *data.get("company_words", [])]
    return {str(w).strip().lower() for w in words if str(w).strip()}


def _confidential(root: Path) -> set[str]:
    path = root / "profile" / "confidential-terms.txt"
    lines = path.read_text(encoding="utf-8").splitlines() if path.is_file() else []
    return {line.strip().lower() for line in lines if line.strip() and not line.lstrip().startswith("#")}


def _companies(root: Path) -> set[str]:
    names: set[str] = set()
    for job in (root / "tracker" / "jobs").glob("*/job.md"):
        parts = job.read_text(encoding="utf-8").split("---")
        meta = yaml.safe_load(parts[1]) if len(parts) > 2 else {}
        names.add(str((meta or {}).get("company") or ""))
    for run in (root / "tracker" / "candidates").glob("*/candidates.json"):
        doc = json.loads(run.read_text(encoding="utf-8"))
        items = doc.get("items", []) if isinstance(doc, dict) else doc
        names |= {str(item.get("company") or "") for item in items if isinstance(item, dict)}
    for name in ("tracker/ignored.yaml", "research/companies.yaml"):
        path = root / name
        data = yaml.safe_load(path.read_text(encoding="utf-8")) if path.is_file() else None
        rows = data.get("entries", []) if isinstance(data, dict) else data or []
        names |= {str(row.get("company") or row.get("name") or "") for row in rows if isinstance(row, dict)}
    # As written on the tracker: company names are matched case-sensitively (Fetch the company, never "git fetch").
    return {n.strip() for n in names if len(n.strip()) > 1 and n.strip().lower() not in TOOL_NAMES}


MIN_FIRST_WORD = 4  # the first word of a past employer is a term of its own only from this length
MIN_PHONE_DIGITS, MAX_PHONE_DIGITS = 10, 15
_PHONE_RUN = re.compile(r"\+?\d[\d\s().-]{7,}\d")
_PHONE_KEY = re.compile(r"phone|mobile|\bcell\b|telephone", re.I)


def _history_terms(root: Path, common: set[str]) -> set[str]:
    """The company of every role heading on the fact sheet (the rule `jobfinder/case.py` uses for the employer tag), and its first
    word when that has four or more letters and is not an ordinary word. Tool names are exempt, as for tracked companies."""
    path = root / "profile" / "fact-sheet.md"
    if not path.is_file():
        return set()
    names: set[str] = set()
    for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        company = case._role_company(line[3:]) if line.startswith("## ") else None
        if not company:
            continue
        first = company.split()[0].strip(",.:;")
        names |= {company} | ({first} if len(first) >= MIN_FIRST_WORD and first.lower() not in common else set())
    return {n for n in names if n.lower() not in TOOL_NAMES}


def _phone_digits(text: str) -> set[str]:
    """The digits of each phone-like run in `text` (10 to 15 digits; a leading country code 1 before ten digits is dropped)."""
    found = set()
    for run in _PHONE_RUN.findall(text):
        digits = re.sub(r"\D", "", run)
        digits = digits[1:] if len(digits) == MIN_PHONE_DIGITS + 1 and digits.startswith("1") else digits
        if MIN_PHONE_DIGITS <= len(digits) <= MAX_PHONE_DIGITS:
            found.add(digits)
    return found


def _phone_terms(root: Path) -> set[str]:
    """The owner's phone as digits: from the fact sheet's Identity line and the answer bank's phone entries (never the private answers
    file). Matching ignores spaces, dots, dashes and brackets."""
    found: set[str] = set()
    sheet = root / "profile" / "fact-sheet.md"
    if sheet.is_file():
        lines = sheet.read_text(encoding="utf-8", errors="ignore").splitlines()
        heading = next((i for i, line in enumerate(lines) if line.strip().lower() == "## identity"), None)
        if heading is not None:
            found |= _phone_digits(next((line for line in lines[heading + 1:] if line.strip()), ""))
    bank = root / "profile" / "answer-bank.yaml"
    data = yaml.safe_load(bank.read_text(encoding="utf-8")) if bank.is_file() else None
    entries = data.get("entries", []) if isinstance(data, dict) else []
    for entry in entries if isinstance(entries, list) else []:
        if isinstance(entry, dict) and not entry.get("comp") and _PHONE_KEY.search(f"{entry.get('key')} {entry.get('question')}"):
            found |= _phone_digits(str(entry.get("value") or ""))
    return found


def _address_terms(url: str) -> set[str]:
    """The host of a profile address (without `www.`); for a host that is a tool (linkedin.com, github.com) the host and path
    together and the last path part, because the bare host is in every doc."""
    parts = urlsplit(url.strip())
    host = (parts.hostname or "").removeprefix("www.")
    if not host:
        return set()
    path = parts.path.strip("/")
    if host.split(".")[0] not in TOOL_NAMES:
        return {host}
    return {f"{host}/{path}", path.rsplit("/", 1)[-1]} if path else set()


def _profile_terms(root: Path) -> set[str]:
    path = root / "profile" / "owner.yaml"
    if not path.is_file():
        return set()
    data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    found: set[str] = set()
    for key in ("website", "linkedin"):
        found |= _address_terms(str(data.get(key) or ""))
    return {t.lower() for t in found if t}


def _contact_terms(root: Path) -> set[str]:
    """Full names (two words or more) of tracker/contacts: one word is too common to be a term."""
    folder = root / "tracker" / "contacts"
    names: set[str] = set()
    for path in sorted(folder.glob("*.md")) if folder.is_dir() else []:
        parts = path.read_text(encoding="utf-8", errors="ignore").split("---")
        try:
            meta = yaml.safe_load(parts[1]) if len(parts) > 2 else None
        except yaml.YAMLError:
            continue
        name = " ".join(str(meta.get("name") or "").split()) if isinstance(meta, dict) else ""
        if len(name.split()) >= 2:
            names.add(name.lower())
    return names


def terms(root: Path) -> dict[str, set[str]]:
    root = Path(root)
    common = _common_words(root)
    return {"owner": _owner_terms(root), "email": _emails(root), "employer": _employer_terms(root),
            "confidential": _confidential(root), "company": _companies(root), "location": _location_terms(root),
            "jobid": _job_ids(root), "token": _link_tokens(root), "common_words": common, "history": _history_terms(root, common),
            "phone": _phone_terms(root), "profile": _profile_terms(root), "contact": _contact_terms(root)}


def read_allow(path: Path) -> list[str]:
    if not Path(path).is_file():
        return []
    lines = Path(path).read_text(encoding="utf-8").splitlines()
    return [line.strip() for line in lines if line.strip() and not line.lstrip().startswith("#")]


# An allowed string ends where the address does: a letter, digit or one of these (`/ ? # @ % = & + _ ~ -`), or a dot before one, would
# carry on the address (`.../steadyhand-private`, `.../steadyhand/page.html`, `.../steadyhand/../x`), so it is not the allowed whole.
_URL_CONTINUES = r"(?![A-Za-z0-9_~/?#@%=&+-]|\.[A-Za-z0-9_-])"


@lru_cache(maxsize=8)
def _allow_pattern(allow: tuple[str, ...]) -> re.Pattern | None:
    if not allow:
        return None
    return re.compile("(?:" + "|".join(re.escape(a) for a in sorted(allow, key=len, reverse=True)) + ")" + _URL_CONTINUES)


def allowed_removed(text: str, allow: list[str]) -> str:
    """`text` with each allowed whole string replaced by a space; an allowed string that only starts a longer address stays."""
    pattern = _allow_pattern(tuple(allow))
    return pattern.sub(" ", text) if pattern else text


_JOIN = r"[\s_-]*"  # "Two Words" also reads as two-words, two_words and TwoWords


def _regex(term: str) -> str:
    return _JOIN.join(re.escape(word) for word in term.split())


CAMEL_MIN = 4  # a camel-case join counts as a word edge only for terms this long: a short term would flag ordinary words
# A word edge: no letter or digit beside the term, or (camel case) a lowercase letter or digit before an uppercase one.
_LEFT_EDGE = r"(?:(?<![A-Za-z0-9])|(?<=[a-z0-9])(?=[A-Z]))"
_RIGHT_EDGE = r"(?:(?![A-Za-z0-9])|(?<=[a-z0-9])(?=[A-Z]))"
_STRICT_LEFT, _STRICT_RIGHT = r"(?<![A-Za-z0-9])", r"(?![A-Za-z0-9])"


def _edged(term: str, case_sensitive: bool, camel: bool = True) -> str:
    """One term with its word edges. `VandelayResume` and `resumeVandelay` are edges for a 4+ character term; `Vandelays`,
    `VANDELAYRESUME` and a lowercase run-on (`vandelayresume`) are not. With `camel` off only strict edges count."""
    body = _regex(term) if case_sensitive else f"(?i:{_regex(term)})"
    long = camel and len(term) >= CAMEL_MIN
    return (_LEFT_EDGE if long else _STRICT_LEFT) + body + (_RIGHT_EDGE if long else _STRICT_RIGHT)


@lru_cache(maxsize=1)
def _ascii_fold_table() -> dict[int, str]:
    """Every non-ASCII character that `re.IGNORECASE` matches to an ASCII letter (the Kelvin sign, the long s, the dotted and dotless
    i), mapped to that letter. Read from `re` itself over every code point, so it cannot drift from what the full pattern matches."""
    every = "".join(map(chr, range(0x80, 0x110000)))
    table = {}
    for match in re.finditer("[a-z]", every, re.IGNORECASE):
        char = match.group()
        table[ord(char)] = next(letter for letter in "abcdefghijklmnopqrstuvwxyz" if re.fullmatch(letter, char, re.IGNORECASE))
    return table


@lru_cache(maxsize=4)
def _fold(text: str) -> str:
    """Text in which an ASCII word that `re.IGNORECASE` would match shows as its lowercase self: a necessary test, never a sufficient one
    (lowercasing other characters may add letters, which only costs a full match). The table's characters are replaced before `lower`,
    which would turn the dotted capital I into two characters. Cached: every kind folds the same text."""
    if text.isascii():
        return text.lower()
    for code, letter in _ascii_fold_table().items():
        text = text.replace(chr(code), letter)
    return text.lower()


class _TermPattern:
    """One kind's terms as one ordered alternation. `regex` is the definition; `findall` returns exactly what `regex.findall` returns,
    faster: per text it drops each alternative whose needle cannot occur there, then runs the same ordered alternation over the rest. The
    needle is the term's longest word: every word of a term is a contiguous literal in each of its matches, so a dropped alternative
    matches nowhere in that text and no position's first-matching alternative changes. `sub` uses `regex`."""

    MAX_SUBSETS = 512  # compiled subsets kept; past this the cache starts again rather than grow with every distinct text

    def __init__(self, alternatives: list[tuple[str, str, bool]]):
        self.regex = re.compile("|".join(body for body, _, _ in alternatives))
        self._bodies = [body for body, _, _ in alternatives]
        self._ascii: dict[str, list[tuple[int, str, bool]]] = {}  # lowercase needle: (index, needle, case sensitive)
        self._other: list[tuple[int, Callable[[str], bool]]] = []
        self._subsets: dict[tuple[int, ...], re.Pattern] = {}
        for index, (_, word, case_sensitive) in enumerate(alternatives):
            if not word:
                self._other.append((index, lambda text: True))
            elif word.isascii():
                self._ascii.setdefault(word.lower(), []).append((index, word, case_sensitive))
            elif case_sensitive:
                self._other.append((index, lambda text, word=word: word in text))
            else:
                first = re.compile(re.escape(word), re.IGNORECASE)
                self._other.append((index, lambda text, first=first: first.search(text) is not None))

    def sub(self, repl: str, text: str) -> str:
        return self.regex.sub(repl, text)

    def findall(self, text: str) -> list[str]:
        folded = _fold(text)
        keep = [index for index, occurs in self._other if occurs(text)]
        for needle, members in self._ascii.items():
            if needle in folded:
                keep += [index for index, word, case_sensitive in members if not case_sensitive or word in text]
        if not keep:
            return []
        if len(keep) == len(self._bodies):
            return self.regex.findall(text)
        subset = tuple(sorted(keep))
        if subset not in self._subsets:
            if len(self._subsets) >= self.MAX_SUBSETS:
                self._subsets.clear()
            self._subsets[subset] = re.compile("|".join(self._bodies[index] for index in subset))
        return self._subsets[subset].findall(text)


def _pattern(words: set[str], *, case_sensitive: bool = False, camel: bool = True) -> _TermPattern | None:
    ordered = sorted(words, key=len, reverse=True)
    if not ordered:
        return None
    return _TermPattern([(_edged(w, case_sensitive, camel), max(w.split() or [""], key=len), case_sensitive) for w in ordered])


MIN_BINARY_TERM = 4  # inside binaries, shorter terms (a two-letter company) match random printable runs
_RUN_8BIT = re.compile(rb"[\x20-\x7e]{%d,}" % 6)
_RUN_16LE = re.compile(rb"(?:[\x20-\x7e]\x00){%d,}" % 6)
_RUN_16BE = re.compile(rb"(?:\x00[\x20-\x7e]){%d,}" % 6)
_ZERO_WIDTH = re.compile("[­͏᠎​-‏‪-‮⁠-⁤﻿]")
_JSON_ESCAPE = re.compile(r"\\u([0-9a-fA-F]{4})")


def _is_binary(data: bytes) -> bool:
    if b"\x00" in data:
        return True
    try:
        data.decode("utf-8")
    except UnicodeDecodeError:
        return True
    return False


def _readings(data: bytes) -> list[str]:
    """A text file whole; a binary as its printable runs of 6+ characters, 8-bit and UTF-16 both ways, as strings(1) reads it.
    Compressed image and video bytes spell short words by chance, and a real embedded name sits in a longer run."""
    if b"\x00" not in data:  # a NUL byte marks a binary even when the bytes happen to be valid UTF-8 (UTF-16 text)
        try:
            return [data.decode("utf-8")]
        except UnicodeDecodeError:
            pass
    narrow = "\n".join(m.group().decode("ascii") for m in _RUN_8BIT.finditer(data))
    little = "\n".join(m.group().decode("utf-16-le") for m in _RUN_16LE.finditer(data))
    big = "\n".join(m.group().decode("utf-16-be") for m in _RUN_16BE.finditer(data))
    return [narrow, little, big]


def _normalise(text: str) -> str:
    text = _JSON_ESCAPE.sub(lambda m: chr(int(m.group(1), 16)), text)
    text = text.encode("utf-16", "surrogatepass").decode("utf-16", "replace")  # a 😀 pair becomes one character
    text = unicodedata.normalize("NFKC", html.unescape(text))
    return re.sub(r"\s+", " ", _ZERO_WIDTH.sub("", text))


def _variants(text: str) -> list[str]:
    folded = _normalise(text)
    return [text] if folded == text else [text, folded]


# Containers: unpacked so a term inside compressed bytes is seen. Anything that cannot be unpacked raises _Unreadable.
MAX_INFLATED = 64 * 1024 * 1024
MAX_DEPTH = 4
MAX_MEMBERS = 5000
_PNG = b"\x89PNG\r\n\x1a\n"
_PDF_UNREADABLE = (b"/Encrypt", b"/LZWDecode", b"/ASCII85Decode", b"/ASCIIHexDecode", b"/RunLengthDecode", b"/Crypt")


class _Unreadable(Exception):
    pass


def _inflate(data: bytes, wbits: int) -> bytes:
    inflater = zlib.decompressobj(wbits)
    try:
        out = inflater.decompress(data, MAX_INFLATED)
    except zlib.error as error:
        raise _Unreadable from error
    if inflater.unconsumed_tail or not inflater.eof:  # bigger than the cap, or cut short
        raise _Unreadable
    return out


def _gunzip(data: bytes) -> list[bytes]:
    parts = []
    while data.startswith(b"\x1f\x8b"):
        inflater = zlib.decompressobj(31)
        try:
            parts.append(inflater.decompress(data, MAX_INFLATED))
        except zlib.error as error:
            raise _Unreadable from error
        if inflater.unconsumed_tail or not inflater.eof:
            raise _Unreadable
        data = inflater.unused_data
    return parts


def _stream(decompressor, data: bytes) -> list[bytes]:
    try:
        out = decompressor.decompress(data, MAX_INFLATED)
    except (OSError, ValueError, EOFError, lzma.LZMAError) as error:
        raise _Unreadable from error
    if not decompressor.eof or len(out) >= MAX_INFLATED:
        raise _Unreadable
    return [out]


def _zip_members(data: bytes) -> list[bytes]:
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
        infos = [info for info in archive.infolist() if not info.is_dir()]
        if len(infos) > MAX_MEMBERS:
            raise _Unreadable
        out = []
        for info in infos:
            if info.flag_bits & 1:  # encrypted
                raise _Unreadable
            with archive.open(info) as member:
                body = member.read(MAX_INFLATED + 1)
            if len(body) > MAX_INFLATED:
                raise _Unreadable
            out.append(body)
        return out
    except (zipfile.BadZipFile, RuntimeError, NotImplementedError, zlib.error, OSError, EOFError, lzma.LZMAError, ValueError) as error:
        raise _Unreadable from error


def _png_members(data: bytes) -> list[bytes]:
    out, pos = [], len(_PNG)
    try:
        while pos + 8 <= len(data):
            length, kind = struct.unpack(">I4s", data[pos:pos + 8])
            body = data[pos + 8:pos + 8 + length]
            if len(body) != length:
                raise _Unreadable
            pos += 12 + length
            if kind in (b"zTXt", b"iCCP"):
                out.append(_inflate(body.partition(b"\0")[2][1:], zlib.MAX_WBITS))
            elif kind == b"iTXt":
                rest = body.partition(b"\0")[2]
                flag, rest = rest[0], rest[2:]
                rest = rest.partition(b"\0")[2].partition(b"\0")[2]  # language tag, translated keyword
                out.append(_inflate(rest, zlib.MAX_WBITS) if flag else rest)
            elif kind == b"IEND":
                break
    except (IndexError, struct.error) as error:
        raise _Unreadable from error
    return out


def _pdf_members(data: bytes) -> list[bytes]:
    if any(marker in data for marker in _PDF_UNREADABLE):
        raise _Unreadable
    out = []
    for match in re.finditer(rb"(?<!end)stream\r?\n", data):
        end = data.find(b"endstream", match.end())
        if end < 0:
            raise _Unreadable
        head = data[max(data.rfind(b"obj", 0, match.start()), 0):match.start()]
        if b"/FlateDecode" in head:
            out.append(_inflate(data[match.end():end].rstrip(b"\r\n"), zlib.MAX_WBITS))
    return out


def _members(data: bytes) -> list[bytes]:
    if data.startswith(b"\x1f\x8b"):
        return _gunzip(data)
    if data.startswith((b"PK\x03\x04", b"PK\x05\x06")):
        return _zip_members(data)
    if data.startswith(_PNG):
        return _png_members(data)
    if data.startswith(b"%PDF-"):
        return _pdf_members(data)
    if data.startswith(b"BZh") and data[4:10] == b"1AY&SY":
        return _stream(bz2.BZ2Decompressor(), data)
    if data.startswith(b"\xfd7zXZ\x00"):
        return _stream(lzma.LZMADecompressor(), data)
    if data.startswith((b"7z\xbc\xaf\x27\x1c", b"Rar!\x1a\x07")):  # archives this module cannot open
        raise _Unreadable
    return []


# Browsers read `;base64,` in any case, strip whitespace inside the payload and accept the URL-safe alphabet (-_) and missing padding.
_DATA_URI = re.compile(rb"data:[\w.+/-]*(?:;[\w.+-]+=[^;,\s\"']*)*;base64,([A-Za-z0-9+/_\s-]+={0,2})", re.I)
_URL_SAFE = bytes.maketrans(b"-_", b"+/")


def _decode_payload(raw: bytes) -> bytes | None:
    """The bytes of a data-URI payload as a browser reads it, or None when it does not decode."""
    text = re.sub(rb"\s+", b"", raw).translate(_URL_SAFE)
    if b"=" not in text:  # padding is optional; a one-character tail cannot be a byte
        text = text[: len(text) - 1] if len(text) % 4 == 1 else text
        text += b"=" * (-len(text) % 4)
    try:
        return base64.b64decode(text, validate=True)
    except (binascii.Error, ValueError):
        return None


def _split_data_uris(data: bytes) -> tuple[bytes, list[bytes]]:
    """A text file with each base64 `data:` payload taken out, and the decoded payloads. A payload that does not decode stays
    in the text, read as it is. A payload with whitespace in it also stays in the text: where it ends and prose begins cannot be
    told, and a term in that prose must still be seen."""
    if b";base64," not in data.lower() or _is_binary(data):
        return data, []
    payloads: list[bytes] = []

    def take(match: re.Match) -> bytes:
        decoded = _decode_payload(match.group(1))
        if decoded is None:
            return match.group(0)
        payloads.append(decoded)
        if re.search(rb"\s", match.group(1)):
            return match.group(0)
        return match.group(0)[: match.start(1) - match.start(0)]

    return _DATA_URI.sub(take, data), payloads


def _blobs(data: bytes, depth: int = 0) -> list[bytes]:
    """The bytes themselves and, recursively, everything unpacked from them."""
    data, embedded = _split_data_uris(data)
    inner = _members(data) + embedded
    if inner and depth >= MAX_DEPTH:
        raise _Unreadable
    blobs = [data]
    for member in inner:
        blobs += _blobs(member, depth + 1)
    return blobs


_PHONE_SEP = r"[\s().-]*"


def _phone_pattern(numbers: set[str]) -> re.Pattern | None:
    """A phone number as digits with any spaces, dots, dashes or brackets between them, an optional `+1` before ten digits, and no
    other digit on either side."""
    if not numbers:
        return None
    body = "|".join(_PHONE_SEP.join(digits) for digits in sorted(numbers, key=len, reverse=True))
    return re.compile(r"(?<!\d)(?:\+?1" + _PHONE_SEP + r")?(?:" + body + r")(?!\d)")


def _forms(name: str) -> set[str]:
    """A company name as written, lowercased, upper-cased and title-cased (a short name only as written)."""
    return {name, name.lower(), name.upper(), name.title()} if len(name) >= MIN_DERIVED else {name}


class _Matchers:
    """One pattern per kind. A company name that is an ordinary word gets its own pattern, used only in company scope, as written."""

    def __init__(self, found_terms: dict[str, set[str]], min_len: int = 0):
        def long(kind: str) -> set[str]:
            return {t for t in found_terms.get(kind, set()) if len(t) >= min_len}
        ordinary = found_terms.get("common_words", set())
        self.patterns: dict[str, _TermPattern | re.Pattern | None] = {}
        self.scoped: dict[str, _TermPattern | None] = {}
        for kind in KINDS:
            if kind == "phone":
                self.patterns[kind] = _phone_pattern(long(kind))
            elif kind in NAME_KINDS:
                common = {name for name in long(kind) if name.lower() in ordinary}
                self.patterns[kind] = _pattern({form for name in long(kind) - common for form in _forms(name)}, case_sensitive=True)
                # An ordinary word is a mention only as a word of its own: a camel-case identifier (WebFetch, showModal) is not one.
                self.scoped[kind] = _pattern(common, case_sensitive=True, camel=False)
            else:
                self.patterns[kind] = _pattern(long(kind))


def _count(pattern: _TermPattern | re.Pattern | None, texts: list[str]) -> int:
    return max((len(pattern.findall(text)) for text in texts), default=0) if pattern else 0


def _mask(rel: str, matchers: _Matchers) -> str:
    """A path as a finding line shows it: every term in it replaced by `***`."""
    for pattern in matchers.patterns.values():
        rel = pattern.sub("***", rel) if pattern else rel
    return rel


def path_masker(found_terms: dict[str, set[str]]) -> Callable[[str], str]:
    """The gate's own path mask for another check's findings (the overlap gate): every owner term in a path becomes `***`."""
    matchers = _Matchers(found_terms)
    return lambda rel: _mask(rel, matchers)


def _name_findings(rel: str, text: str, matchers: _Matchers, label: str) -> list[str]:
    counts = {kind: _count(matchers.patterns[kind], _variants(text)) for kind in KINDS}
    if not any(counts.values()):
        return []
    shown = _mask(rel, matchers)
    return [f"{shown}: {label}-{kind} {count}" for kind, count in counts.items() if count]


def scan(tree: Path, found_terms: dict[str, set[str]], allow: list[str],
         company_scope: Callable[[str], bool] = default_company_scope, require_terms: bool = False) -> list[str]:
    if require_terms and not any(found_terms.get(kind) for kind in KINDS):
        raise ValueError("no owner terms found (profile/owner.yaml missing?): a gate with nothing to look for proves nothing")
    text_matchers, binary_matchers = _Matchers(found_terms), _Matchers(found_terms, MIN_BINARY_TERM)
    findings = []
    for path in sorted(p for p in Path(tree).rglob("*") if p.is_file() or p.is_symlink()):
        rel = path.relative_to(tree).as_posix()
        shown = _mask(rel, text_matchers)
        findings += _name_findings(rel, rel, text_matchers, "filename")
        if path.is_symlink():
            findings += _name_findings(rel, str(path.readlink()), text_matchers, "symlink")
            continue
        counts: Counter[str] = Counter()
        data = path.read_bytes()
        try:
            blobs = _blobs(data)
        except _Unreadable:
            findings.append(f"{shown}: unreadable 1")
            blobs = [data]  # what can be read is still scanned
        for blob in blobs:
            matchers = binary_matchers if _is_binary(blob) else text_matchers
            for text in _readings(blob):
                variants = _variants(allowed_removed(text, allow))
                for kind in KINDS:
                    counts[kind] += 0 if kind == "company" and rel in VENDOR_LISTS else _count(matchers.patterns[kind], variants)
                if company_scope(rel) and rel not in VENDOR_LISTS:
                    for kind in NAME_KINDS:
                        counts[kind] += _count(matchers.scoped[kind], variants)
        findings += [f"{shown}: {kind} {counts[kind]}" for kind in KINDS if counts[kind]]
    return findings
