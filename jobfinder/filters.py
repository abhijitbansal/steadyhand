"""Cheap pre-filters applied before a posting enters the tracker."""
from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path
import unicodedata

# Title vocabulary. Inclusive on purpose: /jf-score is the real judge, a missed exec role is the costly error.
_LEVEL = re.compile(
    r"\b(director|head|vp|avp|svp|evp|vice[- ]president|chief|cto|cio|cdo|caio)\b|\bdir\.", re.I
)
_STANDALONE = re.compile(
    r"\b(cto|cio|cdo|caio|chief technology officer|chief information officer|chief architect)\b", re.I
)
_STRONG_ENG = re.compile(
    r"(?<![\w&])(engineering|engineer|software|eng|r&d|sre|site reliability|devops)(?![\w&])", re.I
)
_FUNCTION = re.compile(
    r"(?<![\w&])(ai|ml|machine learning|infrastructure|platform|developer|devex|technology|technical|agent|"
    r"agents|applied|product engineering|data|research|cloud|pre-?training|post-?training|inference|training)(?![\w&])",
    re.I,
)
_NOT_ENGINEERING = r"(?![,\s]*(?:&|and)?\s*engineering)"
_HARD_EXCLUDE = re.compile(
    r"\b(sox|technical training|technical support|customer support|sales engineering|sales engineer|"
    r"solutions engineering|solutions engineer|customer engineering|field engineering|technical account|"
    r"chief of staff|program management|product management|product manager|developer relations)\b|\bfp&a\b"
    rf"|\bdirector,\s*product\b{_NOT_ENGINEERING}|\bdirector of product\b{_NOT_ENGINEERING}"
    rf"|\bproduct director\b{_NOT_ENGINEERING}",
    re.I,
)
_SOFT_EXCLUDE = re.compile(
    r"\b(sales|account|marketing|legal|counsel|finance|financial|accounting|people|recruiting|talent|hr|"
    r"communications|policy|partnerships|business development|customer success|creative|brand|real estate|"
    r"workplace|tax|procurement|revenue|go-to-market|gtm|data centers?|ux|user research|"
    r"supply chain|compliance|audit)\b",
    re.I,
)
_OPERATIONS = re.compile(r"\boperations\b", re.I)
_TECH_OPS = re.compile(r"\b(infrastructure|cloud|platform|ai|ml|machine learning)\b", re.I)

_NON_US = re.compile(
    r"\b(london|uk|united kingdom|dublin|ireland|ie|tokyo|japan|seoul|korea|singapore|india|bengaluru|bangalore|"
    r"mumbai|hyderabad|telangana|paris|france|germany|berlin|munich|zurich|switzerland|toronto|canada|"
    r"ontario|vancouver|sydney|australia|emea|apac|europe|eu|european union|latam|amsterdam|netherlands|"
    r"tel aviv|israel|brazil|sao paulo|(?<!new )mexico|poland|warsaw|spain|madrid|portugal|lisbon|argentina|"
    r"buenos aires|colombia|medellin|philippines|italy|milan|sweden|stockholm|uae|abu dhabi|dubai)\b|,\s*can\b"
)
_STATES = (
    "alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|hawaii|idaho|illinois|"
    "indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|"
    "missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|"
    "north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|"
    "texas|utah|vermont|virginia|washington|west virginia|wisconsin|wyoming"
)
_CITIES = (
    "nyc|san francisco|seattle|boston|chicago|austin|los angeles|denver|atlanta|"
    "miami|dallas|houston|san jose|palo alto|mountain view|sunnyvale|menlo park|redmond|pittsburgh|"
    "philadelphia|portland|salt lake city|raleigh|minneapolis|phoenix|san diego|irvine|long beach"
)
# US state codes that are not also ISO-3166 country codes; ambiguous ones (CA, IN, DE...) are not strong.
_SAFE_STATE_CODES = (
    "ak|ct|fl|hi|ia|ks|mi|nh|nj|nm|nv|ny|nd|oh|ok|or|ri|tx|ut|vt|wa|wi|wv|wy|dc"
)
_STRONG_US = re.compile(
    rf"(?<![\w.])(united states|usa|u\.s\.a\.|u\.s\.|us|remote-us|americas|{_STATES}|{_CITIES})(?![\w])"
    rf"|,\s*(?:{_SAFE_STATE_CODES})\b"
)


def _soft_excluded(text: str) -> bool:
    if _SOFT_EXCLUDE.search(text):
        return True
    return bool(_OPERATIONS.search(text)) and not _TECH_OPS.search(text)


def is_target_title(title: str) -> bool:
    text = title.lower()
    if _HARD_EXCLUDE.search(text):
        return False
    if _STANDALONE.search(text):
        return True
    if not _LEVEL.search(text):
        return False
    if _STRONG_ENG.search(text):
        return True
    return bool(_FUNCTION.search(text)) and not _soft_excluded(text)


def _normalize(text: str) -> str:
    folded = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode("ascii")
    return folded.lower()


def has_non_us(text: str) -> bool:
    return bool(_NON_US.search(_normalize(text)))


def has_strong_us(text: str) -> bool:
    return bool(_STRONG_US.search(_normalize(text)))


def is_us_or_remote(location: str) -> bool:
    """Strong US signal keeps; else any non-US token drops; else unknown/empty keeps."""
    return has_strong_us(location) or not has_non_us(location)


@dataclass(frozen=True)
class FilterRules:
    """Which preset each pre-filter uses, from one line in a section of `profile/search-criteria.md`."""
    title: str
    location: str


TITLE_PRESETS = ("engineering-leadership", "off")
LOCATION_PRESETS = ("us", "off")
OFF = FilterRules("off", "off")
CRITERIA_FILES = (Path("profile") / "search-criteria.public.md", Path("profile") / "search-criteria.md")
# (line key, the section it must sit in, allowed words)
_LINES = {"title filter": ("titles", TITLE_PRESETS), "location filter": ("location", LOCATION_PRESETS)}
_FILTER_LINE = re.compile(r"^\s*(?:[-*]\s+)?(?:\*\*)?(title filter|location filter)\s*:\s*(?:\*\*)?\s*(.*?)\s*$", re.I)
_COMMENT = re.compile(r"<!--.*?-->", re.S)
_HEADING = re.compile(r"^##\s+(.*)$")


def parse_rules(text: str) -> FilterRules:
    """`Title filter:` inside `## Titles` and `Location filter:` inside `## Location`; a missing line is `off`. A line outside
    its section is ignored; an unknown word raises CriteriaError naming the line and the allowed words."""
    from .criteria import CriteriaError  # criteria reaches store, which imports this module

    found: dict[str, str] = {}
    section = ""
    for line in _COMMENT.sub("", text).splitlines():
        heading = _HEADING.match(line)
        if heading:
            section = heading.group(1).strip().split(" ")[0].lower()
            continue
        match = _FILTER_LINE.match(line)
        if not match:
            continue
        key, word = match.group(1).lower(), match.group(2).lower()
        wanted_section, allowed = _LINES[key]
        if section != wanted_section:
            continue
        if word not in allowed:
            raise CriteriaError(f"search criteria: '{match.group(1)}: {match.group(2)}' is not one of {', '.join(allowed)}")
        if key in found:
            raise CriteriaError(f"search criteria: '{match.group(1)}' appears more than once in its section")
        found[key] = word
    return FilterRules(found.get("title filter", "off"), found.get("location filter", "off"))


def load_rules(root: Path) -> FilterRules:
    """The rules from the rendered public criteria when present (what find runs read), else the source file, else off."""
    for name in CRITERIA_FILES:
        path = Path(root) / name
        if path.is_file():
            return parse_rules(path.read_text(encoding="utf-8"))
    return OFF


def is_target(title: str, location: str, rules: FilterRules) -> bool:
    title_ok = rules.title == "off" or is_target_title(title)
    location_ok = rules.location == "off" or is_us_or_remote(location)
    return title_ok and location_ok
