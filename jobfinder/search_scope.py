"""What a search looks for, for the manager's /find page: the comp-free criteria copy and the watched companies.

Only `profile/search-criteria.public.md` is read, never `profile/search-criteria.md`, which holds the pay sections. The company rows come
through the same loader `jf fetch-ats` uses, so `board` says what a search really polls. `localdata` masks the text before it leaves.
"""
from __future__ import annotations

import re
from pathlib import Path

import yaml

from .sources import ats

CRITERIA_FILE = Path("profile") / "search-criteria.public.md"
COMPANIES_FILE = Path("research") / "companies.yaml"


def _sections(text: str) -> list[dict]:
    """The `## ` sections as {heading, lines}: list dashes dropped, blank lines and comments left out."""
    sections: list[dict] = []
    for raw in text.splitlines():
        line = raw.strip()
        if line.startswith("## "):
            sections.append({"heading": line[3:].strip(), "lines": []})
        elif sections and line and not line.startswith("<!--"):
            sections[-1]["lines"].append(re.sub(r"^[-*]\s+", "", line))
    return sections


def read(root: Path) -> dict:
    """A missing file is an empty part; a damaged one is flagged, and must not take the pages down."""
    criteria, companies, unreadable = [], [], False
    try:
        criteria = _sections((root / CRITERIA_FILE).read_text(encoding="utf-8"))
    except FileNotFoundError:
        pass
    except (OSError, UnicodeDecodeError):
        unreadable = True
    try:
        companies = [
            {"name": company.name, "tier": company.tier, "board": company.ats is not None, "why": company.why or None}
            for company in ats.load_companies(root / COMPANIES_FILE)
        ]
    except FileNotFoundError:
        pass
    except (OSError, UnicodeDecodeError, ValueError, yaml.YAMLError):
        unreadable = True
    return {"criteria": criteria, "companies": companies, "unreadable": unreadable}
