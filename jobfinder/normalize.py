"""Slugs and title normalization used for folder names and duplicate detection."""
from __future__ import annotations

import re
import unicodedata

_TOKEN_MAP = {
    "sr": "senior",
    "snr": "senior",
    "vp": "vice president",
    "svp": "senior vice president",
    "evp": "executive vice president",
    "eng": "engineering",
    "engg": "engineering",
    "mgr": "manager",
    "dir": "director",
    "&": "and",
}
_DROP_WORDS = {"of", "the", "a", "an", "for"}
_SUFFIX_SPLIT = re.compile(r"\s+[-–—|]\s+")
_LOCATION_WORDS = {
    "remote", "hybrid", "onsite", "on", "site", "in", "office",
    "us", "usa", "united", "states", "anywhere",
}
_US_STATES = (
    "al ak az ar ca co ct de dc fl ga hi id il in ia ks ky la me md ma mi mn ms mo mt ne nv nh nj nm ny "
    "nc nd oh ok or pa ri sc sd tn tx ut vt va wa wv wi wy"
).split()
_CITY_STATE = re.compile(rf"^[a-z .]+,\s*({'|'.join(_US_STATES)})$")
_PARENS = re.compile(r"\(([^)]*)\)")


def _is_location(part: str) -> bool:
    text = part.strip().lower()
    if _CITY_STATE.match(text):
        return True
    tokens = re.findall(r"[a-z]+", text.replace("-", " "))
    return bool(tokens) and all(t in _LOCATION_WORDS for t in tokens)


def slugify(text: str, max_len: int = 40) -> str:
    ascii_text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_text.lower()).strip("-")
    return slug[:max_len].rstrip("-") or "x"


def normalize_title(title: str) -> str:
    text = _PARENS.sub(lambda m: " " if _is_location(m.group(1)) else f" {m.group(1)} ", title.lower())
    parts = _SUFFIX_SPLIT.split(text)
    kept = [parts[0]] + [p for p in parts[1:] if not _is_location(p)]
    words: list[str] = []
    for token in re.findall(r"[a-z0-9&+]+", " ".join(kept)):
        words.extend(_TOKEN_MAP.get(token, token).split())
    return " ".join(w for w in words if w not in _DROP_WORDS)


def match_key(company: str, title: str) -> str:
    company_slug = slugify(re.sub(r"\b(inc|llc|ltd|corp|co)\b\.?", "", company.lower()), max_len=60)
    return f"{company_slug}|{normalize_title(title)}"
