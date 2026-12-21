"""Deterministic check that outbound text leaks no comp, grievance, or confidential content."""
from __future__ import annotations

import os
import re
from dataclasses import dataclass
from decimal import Decimal
from functools import lru_cache
from pathlib import Path

import yaml

COMP_TERMS = (
    "salary", "salaries", "base pay", "base salary", "bonus", "bonuses", "rsu", "rsus", "stock refresh",
    "equity refresh", "stock award", "stock awards", "equity grant", "total comp", "compensation", "comp",
    "pay", "paid", "equity", "stock", "vesting", "ote",
)
# Grievance entries are regular expressions, matched against lowercased text.
GRIEVANCE_TERMS = (
    "disrespect", "disrespected", r"under[-\s]?paid", "undervalued", "mistreated", "toxic", "laid off", "pip",
    "revenge", "pay cut", "slashed my",
)
# Person-specific terms live in the instance file profile/guard-config.yaml (see GuardConfig).
CONFIG_PATH = Path("profile") / "guard-config.yaml"
CONFIG_KEYS = ("comp_terms_extra", "grievance_terms_extra", "exempt_phrases")
ROOT_ENV = "JF_ROOT"
PACKAGE_ROOT = Path(__file__).resolve().parent.parent


@dataclass(frozen=True)
class GuardConfig:
    """Instance terms layered over the generic defaults.

    comp_terms_extra: literal terms; grievance_terms_extra: regexes; exempt_phrases: literal phrases
    removed (case-insensitive) from a line before comp and grievance matching. Money is never exempt.
    """

    comp_terms_extra: tuple[str, ...] = ()
    grievance_terms_extra: tuple[str, ...] = ()
    exempt_phrases: tuple[str, ...] = ()

    @property
    def comp_terms(self) -> tuple[str, ...]:
        return COMP_TERMS + self.comp_terms_extra

    @property
    def grievance_terms(self) -> tuple[str, ...]:
        return GRIEVANCE_TERMS + self.grievance_terms_extra

_NUM = r"(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?"
_SUFFIX = r"(?:\s?(?:thousand|million|billion|k|m|b)\b)?"
_MONEY = re.compile(
    rf"(?P<sym>[$€£])\s?(?P<n1>{_NUM})(?P<s1>{_SUFFIX})"
    rf"|(?P<n2>{_NUM})(?P<s2>{_SUFFIX})\s?(?:usd|dollars?)\b"
    rf"|\busd\s?(?P<n3>{_NUM})(?P<s3>{_SUFFIX})",
    re.IGNORECASE,
)
_MULTIPLIERS = {"k": 10**3, "thousand": 10**3, "m": 10**6, "million": 10**6, "b": 10**9, "billion": 10**9}
_SYMBOL_CURRENCY = {"$": "USD", "€": "EUR", "£": "GBP"}
_EDGE_BEFORE, _EDGE_AFTER = r"(?<![a-z0-9])", r"(?![a-z0-9])"


def _money_amounts(text: str) -> list[tuple[str, str, Decimal]]:
    """Return (excerpt, currency, value) for every currency-marked amount in text."""
    amounts = []
    for match in _MONEY.finditer(text):
        group = match.groupdict()
        num = group["n1"] or group["n2"] or group["n3"]
        suffix = (group["s1"] or group["s2"] or group["s3"] or "").strip().lower()
        currency = _SYMBOL_CURRENCY[group["sym"]] if group["sym"] else "USD"
        value = Decimal(num.replace(",", "")) * _MULTIPLIERS.get(suffix, 1)
        amounts.append((match.group(0).strip(), currency, value))
    return amounts


@lru_cache(maxsize=1024)
def _term_pattern(term: str, *, regex: bool = False) -> re.Pattern:
    body = term if regex else r"\s+".join(re.escape(token) for token in term.lower().split())
    return re.compile(f"{_EDGE_BEFORE}(?:{body}){_EDGE_AFTER}")


def _exempted(line: str, config: GuardConfig) -> str:
    """Lowercased line with every exempt phrase blanked out."""
    lowered = line.lower()
    for phrase in config.exempt_phrases:
        lowered = re.sub(r"\s+".join(re.escape(t) for t in phrase.lower().split()), " ", lowered)
    return lowered


def _term_hits(line: str, terms, reason: str, *, regex: bool = False, config: GuardConfig | None = None) -> list[str]:
    lowered = _exempted(line, config) if config else line.lower()
    hits = []
    for term in terms:
        match = _term_pattern(term, regex=regex).search(lowered) if term.strip() else None
        if match:
            hits.append(f"{reason}: {' '.join(match.group(0).split())}")
    return hits


@lru_cache(maxsize=8)
def _allowed_values(fact_sheet: str, config: GuardConfig) -> frozenset[Decimal]:
    """USD values from fact-sheet lines that carry no comp term (comp figures are never citable). Cached on the sheet's whole text and
    the config, because `jf validate` checks every outbound text of every job against the same sheet; frozen, because callers share it."""
    values: set[Decimal] = set()
    for line in fact_sheet.splitlines():
        # No exemption here: exempt_phrases apply to the text being checked, never to what the fact sheet may cite.
        if _term_hits(line, config.comp_terms, "comp term"):
            continue
        values |= {value for _, currency, value in _money_amounts(line) if currency == "USD"}
    return frozenset(values)


def _confidential_hits(text: str, terms) -> list[tuple[int, str]]:
    lowered = text.lower()
    hits = []
    for term in terms:
        tokens = [t for t in re.split(r"[\s-]+", term.lower()) if t]
        if not tokens:
            continue
        pattern = re.compile(_EDGE_BEFORE + r"[\s-]+".join(re.escape(t) for t in tokens) + _EDGE_AFTER)
        for match in pattern.finditer(lowered):
            lineno = text.count("\n", 0, match.start()) + 1
            hits.append((lineno, f"confidential term: {' '.join(tokens)}"))
    return hits


def check_outbound(text: str, fact_sheet: str, extra_terms=(), config: GuardConfig | None = None) -> list[str]:
    config = config or default_config()
    allowed = _allowed_values(fact_sheet, config)
    found: list[tuple[int, str]] = []
    for lineno, line in enumerate(text.splitlines(), start=1):
        problems = [
            f"dollar amount not in fact sheet: {excerpt}"
            for excerpt, currency, value in _money_amounts(line)
            if currency != "USD" or value not in allowed
        ]
        problems += _term_hits(line, config.comp_terms, "comp term", config=config)
        problems += _term_hits(line, config.grievance_terms, "grievance term", regex=True, config=config)
        found += [(lineno, problem) for problem in problems]
    found += _confidential_hits(text, extra_terms)
    found.sort(key=lambda item: item[0])
    unique = list(dict.fromkeys(found))
    return [f"line {lineno}: {problem}" for lineno, problem in unique]


def load_terms(path: Path) -> list[str]:
    if not path.exists():
        return []
    lines = (line.strip() for line in path.read_text(encoding="utf-8").splitlines())
    return [line for line in lines if line and not line.startswith("#")]


def money_amounts(text: str) -> list[tuple[str, str, Decimal]]:
    """Public view of every currency-marked amount in text."""
    return _money_amounts(text)


def redact_money(text: str, mark: str = "[amount]") -> str:
    return _MONEY.sub(mark, text)


def has_comp_term(text: str, config: GuardConfig | None = None) -> bool:
    config = config or default_config()
    return bool(_term_hits(text, config.comp_terms, "comp term", config=config))


def grievance_hits(text: str, config: GuardConfig | None = None) -> list[str]:
    config = config or default_config()
    return _term_hits(text, config.grievance_terms, "grievance term", regex=True, config=config)


def _string_list(path: Path, key: str, value) -> tuple[str, ...]:
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        raise ValueError(f"{path}: {key} must be a list of strings")
    return tuple(item for item in value if item.strip())


def load_config(root: Path) -> GuardConfig:
    """Read the optional profile/guard-config.yaml under root; a bad file is an error, never ignored."""
    path = Path(root) / CONFIG_PATH
    if not path.exists():
        return GuardConfig()
    try:
        raw = yaml.safe_load(path.read_text(encoding="utf-8"))
    except yaml.YAMLError as exc:
        raise ValueError(f"{path}: invalid YAML: {exc}") from exc
    if raw is None:
        return GuardConfig()
    if not isinstance(raw, dict):
        raise ValueError(f"{path}: must be a mapping with keys {', '.join(CONFIG_KEYS)}")
    unknown = sorted(str(key) for key in raw if key not in CONFIG_KEYS)
    if unknown:
        raise ValueError(f"{path}: unknown key(s) {', '.join(unknown)}; accepted: {', '.join(CONFIG_KEYS)}")
    config = GuardConfig(**{key: _string_list(path, key, raw[key]) for key in CONFIG_KEYS if key in raw})
    for pattern in config.grievance_terms_extra:
        try:
            re.compile(pattern)
        except re.error as exc:
            raise ValueError(f"{path}: grievance_terms_extra has invalid regex {pattern!r}: {exc}") from exc
    return config


@lru_cache(maxsize=None)
def _config_for(root: Path, stamp: int | None) -> GuardConfig:
    """Cached per root and file mtime, so an edited config file is picked up and a missing one is stable."""
    return load_config(root)


def default_config(root: Path | None = None) -> GuardConfig:
    """Instance config for root: its profile/guard-config.yaml, or the generic defaults when it has none.

    Callers that know their root (every `jf --root X` command) pass it. With no root the lookup is $JF_ROOT,
    else the repo this package lives in; only code with no root of its own (library helpers, tests) uses that.
    """
    resolved = Path(root or os.environ.get(ROOT_ENV) or PACKAGE_ROOT).resolve()
    try:
        stamp = (resolved / CONFIG_PATH).stat().st_mtime_ns
    except OSError:
        stamp = None
    return _config_for(resolved, stamp)
