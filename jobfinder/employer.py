"""The one current-employer predicate, configured per person in profile/employer.json. Standard library only: the runner hook
(scripts/hooks/runner_bash_guard.py) loads this file by path.

The block keeps every message and draft away from the applicant's current employer: the Gmail seeds, a filed counterpart, a
contact's address and company, and a draft's recipient all go through these functions. With no file there is no employer to
block, unless profile/owner.yaml says there is one (`required`: `jf email-seeds` and the runner hook then refuse), and a value
that is not text, or a name that is not plain ASCII, still counts as the employer's (fail closed).

profile/employer.json (every key required, every list non-empty, ASCII only):
    {"name": "Hooli", "domains": ["hooli.example"], "name_label": "hooli", "brand_words": ["hooli", "hoolilabs"],
     "company_words": ["hooli"], "outreach_cleared": false}

- domains: the domain and every subdomain (hooli.example, mail.hooli.example).
- name_label: <label>.<cc>, <label>.co.<cc> and <label>.com.<cc> for any two-letter country code (hooli.de, hooli.co.uk).
- brand_words: a registrable label that, with hyphens and dots removed, is one of these (hooli-labs.com, hoolilabs.org).
- company_words: a whole word in a company name or a registrable label (Hooli, Hooli Labs; never Ahoolinable).
- outreach_cleared: whether outreach to current colleagues is cleared (profile/rules.md records why).
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import NamedTuple

# Same list as jobfinder/platforms.py (a test compares them); this file must load by itself.
_SECOND_LEVEL = frozenset({"co", "com", "org", "net", "ac", "gov", "edu", "ne", "or", "go", "gob"})
_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
_DOMAIN = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+")
_WORD = re.compile(r"[a-z0-9]+")
KEYS = ("name", "domains", "name_label", "brand_words", "company_words", "outreach_cleared")


class EmployerConfigError(ValueError):
    """profile/employer.json exists but cannot be used; every check that depends on it must refuse."""


class Employer(NamedTuple):
    """Immutable. A NamedTuple, not a dataclass: the hook loads this file by path without registering it in sys.modules,
    which a dataclass needs while it is being built."""

    name: str
    domains: tuple[str, ...]
    name_label: str
    brand_words: tuple[str, ...]
    company_words: tuple[str, ...]
    outreach_cleared: bool


def _words(data: dict, key: str, shape: re.Pattern) -> tuple[str, ...]:
    value = data.get(key)
    if not isinstance(value, list) or not value:
        raise EmployerConfigError(f"profile/employer.json: {key} must be a non-empty list")
    items = []
    for item in value:
        if not isinstance(item, str) or not item.isascii() or not shape.fullmatch(item.strip().lower()):
            raise EmployerConfigError(f"profile/employer.json: {key} holds an entry that is not a plain ASCII name")
        items.append(item.strip().lower())
    return tuple(items)


def parse(data: object) -> Employer:
    if not isinstance(data, dict):
        raise EmployerConfigError("profile/employer.json must be a JSON object")
    missing = [key for key in KEYS if key not in data]
    extra = sorted(set(data) - set(KEYS))
    if missing or extra:
        raise EmployerConfigError(f"profile/employer.json: keys must be exactly {', '.join(KEYS)}")
    name, label, cleared = data["name"], data["name_label"], data["outreach_cleared"]
    if not isinstance(name, str) or not name.strip() or not name.isascii():
        raise EmployerConfigError("profile/employer.json: name must be non-empty ASCII text")
    if not isinstance(label, str) or not label.isascii() or not _LABEL.fullmatch(label.strip().lower()):
        raise EmployerConfigError("profile/employer.json: name_label must be one plain ASCII domain label")
    if not isinstance(cleared, bool):
        raise EmployerConfigError("profile/employer.json: outreach_cleared must be true or false")
    return Employer(name=name.strip(), domains=_words(data, "domains", _DOMAIN), name_label=label.strip().lower(),
                    brand_words=_words(data, "brand_words", _WORD), company_words=_words(data, "company_words", _WORD),
                    outreach_cleared=cleared)


def load(path: Path) -> Employer | None:
    """The employer block, or None when the file is absent. Anything else wrong raises EmployerConfigError."""
    try:
        text = Path(path).read_text(encoding="utf-8")
    except FileNotFoundError:
        return None
    except (OSError, UnicodeDecodeError) as exc:
        raise EmployerConfigError(f"profile/employer.json cannot be read ({type(exc).__name__})") from None
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        raise EmployerConfigError("profile/employer.json is not valid JSON") from None
    return parse(data)


_NOT_EMPLOYED = frozenset({"false", "no", "off", "null", "~", ""})  # the values YAML reads as false or empty
# The key anywhere in the text, quoted or not, indented or in flow style (`{current_employer: true}`): every spelling YAML reads.
_CURRENT_EMPLOYER = re.compile(r"current_employer[\"']?[ \t]*:[ \t]*([^#\r\n,}]*)")


def required(root: Path) -> bool:
    """True when profile/owner.yaml does not say plainly that there is no current employer (a `current_employer` key with anything
    but false, no, off, null or empty, or the file cannot be read): then profile/employer.json must exist, and a caller that finds it
    absent refuses (fail closed). A text match, not a YAML parse: the runner hook loads this file by path and has no PyYAML.
    jobfinder/owner.py is the strict reader and `jf employer check` reports the same gap. No owner file: not required."""
    try:
        text = (Path(root) / "profile" / "owner.yaml").read_text(encoding="utf-8")
    except FileNotFoundError:
        return False
    except (OSError, UnicodeDecodeError):
        return True
    return any(value.strip().strip("'\"").lower() not in _NOT_EMPLOYED for value in _CURRENT_EMPLOYER.findall(text))


def _company_word(e: Employer) -> re.Pattern:
    words = "|".join(re.escape(word) for word in sorted(e.company_words, key=len, reverse=True))
    return re.compile(rf"(?<![a-z0-9])(?:{words})(?![a-z0-9])")


def is_employer_domain(domain: object, e: Employer | None) -> bool:
    """True for a configured domain or a subdomain of one, <name_label>.<cc>, <name_label>.co.<cc>, <name_label>.com.<cc>,
    and any domain whose registrable label is a brand word or holds a company word. Case-insensitive. A value that is not
    text, or a name that is not plain ASCII, is the employer's whatever the config says (fail closed)."""
    if not isinstance(domain, str):
        return True
    text = domain.strip().lower().rstrip(".")
    if not text.isascii():
        return True
    if e is None:
        return False
    labels = text.split(".")
    if any(text == known or text.endswith("." + known) for known in e.domains):
        return True
    country = len(labels[-1]) == 2 and labels[-1].isalpha()
    if country and len(labels) >= 2 and labels[-2] == e.name_label:
        return True
    if country and len(labels) >= 3 and labels[-3] == e.name_label and labels[-2] in ("co", "com"):
        return True
    return _brand_label(labels, e)


def _brand_label(labels: list[str], e: Employer) -> bool:
    if len(labels) < 2:
        return False
    keep = 3 if len(labels) >= 3 and len(labels[-1]) == 2 and labels[-2] in _SECOND_LEVEL else 2
    label = labels[-keep]
    return re.sub(r"[^a-z0-9]", "", label) in e.brand_words or mentions_employer(label, e)


def is_employer_address(address: object, e: Employer | None) -> bool:
    """True when the part after the last `@` is the employer's (or the value has no domain at all, which is refused too)."""
    if not isinstance(address, str) or "@" not in address:
        return True
    return is_employer_domain(address.rsplit("@", 1)[1], e)


def mentions_employer(company: object, e: Employer | None) -> bool:
    """True when a company name holds a company word as a whole word (Hooli, Hooli-Labs, hooli.labs; not Ahoolinable)."""
    return e is not None and isinstance(company, str) and _company_word(e).search(company.lower()) is not None
