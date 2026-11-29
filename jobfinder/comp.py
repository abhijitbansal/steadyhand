"""Parse posted base-pay ranges and apply the screening floors.

The floors are the owner's, kept in the private answers file as `_floor_pass` and `_floor_review` (`jf floors set`), never
in code: with no floors set, nothing is screened and every flag is `unknown`.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

FLOOR_KEYS = ("_floor_pass", "_floor_review")
_PLAIN_FIGURE = re.compile(r"[1-9][0-9]*")
_MIN_PLAUSIBLE = 30_000
_MAX_PLAUSIBLE = 1_500_000
_MULTIPLIER = {"k": 1_000, "m": 1_000_000}
_NUMBER = r"(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)"
_RANGE = re.compile(
    rf"([A-Za-z]*)\$\s*{_NUMBER}\s*([kKmM])?(?:\s*USD\b)?"
    rf"(?:\s*(-|–|—|to|and)\s*(?:USD?\s*)?\$?\s*{_NUMBER}\s*([kKmM])?(?:\s*USD\b)?)?"
)
_OK_PREFIXES = {"", "US", "USD"}
_OTHER_CURRENCY_AFTER = re.compile(
    r"\s*\(?\s*(CAD|AUD|NZD|EUR|GBP|MXN|CHF|JPY|INR|SGD|HKD|BRL|CNY|SEK|NOK|DKK|PLN|ZAR)\b"
)
_BETWEEN_BEFORE = re.compile(r"\bbetween\s*(?:USD\s*)?$", re.IGNORECASE)
_CLAUSE_SEP = re.compile(r"[;\u2022\u00b7|\n()]|\.\s|,\s")
_BASE_LABEL = re.compile(r"\b(base salary|base pay|base|salary|pay range)\b", re.IGNORECASE)
_LABEL_NEGATOR = re.compile(r"\b(of|on top of|in addition to)\s*$", re.IGNORECASE)
_BASE_AFTER_COLON = re.compile(r"^\s*:\s*(?:\S+\s+)?(base|salary)\b", re.IGNORECASE)
_BASE_NEXT = re.compile(r"^(base|salary)\b", re.IGNORECASE)
_NON_BASE_WORDS = (
    r"equity|bonus|ote|on-target|total compensation|total comp|tc|total cash|total target cash|target cash|ttc|"
    r"total rewards|stipend|sign-on|signing|"
    r"commission|relocation|rsus?|stock|grant|incentive|variable"
)
_NON_BASE_NEXT = re.compile(rf"^({_NON_BASE_WORDS})\b", re.IGNORECASE)
_NON_BASE_ANY = re.compile(rf"\b({_NON_BASE_WORDS})\b", re.IGNORECASE)
_CONNECTORS = {"+", "plus", "with", "and", "&"}
_WORDS_BEFORE = 5
_UP_TO = re.compile(r"\bup to\b", re.IGNORECASE)
_WORDS_AFTER_UP_TO = 3
_SENTENCE_SEP = re.compile(r"\.\s|\n")
_BASE, _NEUTRAL, _NON_BASE = "base", "neutral", "non-base"


@dataclass(frozen=True)
class _Candidate:
    low: int
    high: int
    start: int
    end: int
    is_range: bool


def _to_int(number: str, suffix: str) -> float:
    return float(number.replace(",", "")) * _MULTIPLIER.get(suffix.lower(), 1)


def _amount(match: re.Match[str], text: str) -> _Candidate | None:
    """Turn one regex match into a candidate, or None if rejected."""
    prefix, low_num, low_sfx, sep, high_num, high_sfx = match.groups()
    start, end = match.start(), match.end()
    if sep == "and" and not _BETWEEN_BEFORE.search(text[:start]):
        high_num = None  # "and" joins a range only after "between"; treat as separate amounts
        end = match.end(3) if low_sfx else match.end(2)
    is_explicit_usd = prefix.upper() in {"US", "USD"} or "USD" in match.group(0).upper()
    if prefix.upper() not in _OK_PREFIXES:
        return None
    if not is_explicit_usd and _OTHER_CURRENCY_AFTER.match(text, end):
        return None
    if high_num and not low_sfx and high_sfx and "," not in low_num and float(low_num) < 1000:
        low_sfx = high_sfx
    low = _to_int(low_num, low_sfx or "")
    high = _to_int(high_num, high_sfx or "") if high_num else low
    if not (_MIN_PLAUSIBLE <= low <= _MAX_PLAUSIBLE and _MIN_PLAUSIBLE <= high <= _MAX_PLAUSIBLE):
        return None
    return _Candidate(int(round(min(low, high))), int(round(max(low, high))), start, end, bool(high_num))


def _candidates(text: str) -> list[_Candidate]:
    found: list[_Candidate] = []
    pos = 0
    while (match := _RANGE.search(text, pos)):
        result = _amount(match, text)
        if result is None:
            pos = match.end()
            continue
        found.append(result)
        pos = max(result.end, match.start() + 1)
    return found


def _clause_around(text: str, cand: _Candidate) -> tuple[str, str]:
    """Return (clause text before the candidate, clause text after it)."""
    before_seps = list(_CLAUSE_SEP.finditer(text, 0, cand.start))
    after_sep = _CLAUSE_SEP.search(text, cand.end)
    before = text[before_seps[-1].end():cand.start] if before_seps else text[:cand.start]
    after = text[cand.end:after_sep.start()] if after_sep else text[cand.end:]
    return before, after


def _has_base_label(text: str) -> bool:
    """A base/salary label counts unless it reads "of base", "on top of base salary", "in addition to salary"."""
    return any(not _LABEL_NEGATOR.search(text[:m.start()]) for m in _BASE_LABEL.finditer(text))


def _non_base_before(before: str) -> bool:
    words = before.split()[-_WORDS_BEFORE:]
    tail = " ".join(words)
    hits = list(_NON_BASE_ANY.finditer(tail))
    if not hits:
        return False
    after_kw = tail[hits[-1].end():]
    if _BASE_AFTER_COLON.match(after_kw):
        return False  # "Total rewards: base salary $X" - the colon introduces the base figure
    return not any(word in _CONNECTORS for word in after_kw.lower().split())


def _is_label_form(before: str) -> bool:
    """Detect "Base salary + equity: $X" - base label, then a connector-led keyword ending in a colon."""
    stripped = before.rstrip()
    if not stripped.endswith(":"):
        return False
    kw = list(_NON_BASE_ANY.finditer(stripped))
    if not kw or stripped[kw[-1].end():].strip() != ":":
        return False
    lead = stripped[:kw[-1].start()].split()
    return bool(lead) and lead[-1].lower() in _CONNECTORS and _has_base_label(" ".join(lead))


def _classify(text: str, cand: _Candidate) -> str:
    before, after = _clause_around(text, cand)
    nxt = after.lstrip()
    if _BASE_NEXT.match(nxt):
        return _BASE
    if _NON_BASE_NEXT.match(nxt):
        return _NON_BASE
    if _non_base_before(before):
        return _BASE if _is_label_form(before) else _NON_BASE
    return _BASE if _has_base_label(before) else _NEUTRAL


def _sentence_of(text: str, cand: _Candidate) -> tuple[int, int]:
    """Return (start, end) offsets of the sentence holding the candidate (split on ". " / newline)."""
    before = list(_SENTENCE_SEP.finditer(text, 0, cand.start))
    after = _SENTENCE_SEP.search(text, cand.end)
    return (before[-1].end() if before else 0, after.start() if after else len(text))


def _after_up_to(text: str, cand: _Candidate) -> bool:
    """True when "up to" precedes the figure within a few words in the same sentence."""
    start, _ = _sentence_of(text, cand)
    words = text[start:cand.start].split()[-(_WORDS_AFTER_UP_TO + 2):]
    return bool(_UP_TO.search(" ".join(words)))


def _rank(cand: _Candidate) -> tuple[int, int]:
    return (cand.high, cand.low)


def _anchor(text: str, base: list[_Candidate], neutral: list[_Candidate]) -> _Candidate | None:
    """Pick base ranges, then base singles (ignoring "up to" ceilings), then neutral ranges, then neutral singles."""
    base_ranges = [c for c in base if c.is_range]
    if base_ranges:
        return max(base_ranges, key=_rank)
    if base:
        return max([c for c in base if not _after_up_to(text, c)] or base, key=_rank)
    pool = [c for c in neutral if c.is_range] or neutral
    return max(pool, key=_rank) if pool else None


def parse_base_range(text: str | None) -> tuple[int | None, int | None]:
    """Return the anchor's low and the highest base/neutral top in the anchor's sentence."""
    if not text:
        return (None, None)
    kinds = [(cand, _classify(text, cand)) for cand in _candidates(text)]
    base = [c for c, kind in kinds if kind == _BASE]
    neutral = [c for c, kind in kinds if kind == _NEUTRAL]
    anchor = _anchor(text, base, neutral)
    if anchor is None:
        return (None, None)
    sentence = _sentence_of(text, anchor)
    top = max(c.high for c in base + neutral if _sentence_of(text, c) == sentence)
    return (anchor.low, max(top, anchor.high))


_floors_cache: dict[tuple, tuple[int, int] | None] = {}


def clear_floors_cache() -> None:
    _floors_cache.clear()


def floors() -> tuple[int, int] | None:
    """(pass, review) from the private answers file, or None when neither key is set. Half a pair, a value that is not plain
    digits, or a review floor above the pass floor raises PrivateAnswersError naming the keys, never the values.

    Read once per version of the file (path, mtime, size): one `jf local-data` build calls this per candidate."""
    from . import private_answers  # private_answers imports bank, which imports store, which imports this module

    where = private_answers.path()
    try:
        stat = where.stat()
        version = (str(where), stat.st_mtime_ns, stat.st_size)
    except OSError:
        version = (str(where), None, None)
    if version not in _floors_cache:
        _floors_cache.clear()
        _floors_cache[version] = _read_floors(private_answers)
    return _floors_cache[version]


def _read_floors(private_answers) -> tuple[int, int] | None:
    try:
        held = private_answers.load_or_empty()
    except private_answers.PrivateAnswersError as exc:  # its text names the absolute path: say it with the symbolic one
        raise private_answers.PrivateAnswersError(private_answers.explain(exc)) from None
    present = [key for key in FLOOR_KEYS if key in held]
    if not present:
        return None
    where = private_answers.SYMBOLIC_PATH  # never the absolute path: it names the home folder in headless run output
    if len(present) != len(FLOOR_KEYS):
        raise private_answers.PrivateAnswersError(f"{where}: set both {FLOOR_KEYS[0]} and {FLOOR_KEYS[1]}, or neither")
    values = []
    for key in FLOOR_KEYS:
        value = held[key].strip() if isinstance(held[key], str) else ""
        if not _PLAIN_FIGURE.fullmatch(value):
            raise private_answers.PrivateAnswersError(f"{where}: {key} must be plain digits with no leading zero")
        values.append(int(value))
    floor_pass, floor_review = values
    if floor_review > floor_pass:
        raise private_answers.PrivateAnswersError(f"{where}: {FLOOR_KEYS[1]} must not be above {FLOOR_KEYS[0]}")
    return floor_pass, floor_review


def comp_flag(base_min: int | None, base_max: int | None) -> str:
    top = base_max if base_max is not None else base_min
    held = floors()
    if top is None or held is None:
        return "unknown"
    floor_pass, floor_review = held
    if top >= floor_pass:
        return "pass"
    if top >= floor_review:
        return "review"
    return "below-floor"
