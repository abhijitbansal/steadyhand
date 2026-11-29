"""Case-study link tokens: the read-only helpers the export and local-data share.

A leaf module on purpose: `links` pulls in blocks -> replay -> export, so export and localdata must not import
`links` at load time (a fresh interpreter importing either one first hit a circular import). Everything here
needs only `store.TrackerError` and yaml.
"""
from __future__ import annotations

import re
from pathlib import Path

import yaml

from .store import TrackerError



def site_url(root: Path) -> str | None:
    """The case-study site address from profile/owner.yaml, or None when the site is off (or no owner file exists yet)."""
    from . import owner  # local import: owner imports store, which this module's importers already load

    found = owner.load_or_none(root)
    return found.site_url if found else None


def require_site_url(root: Path) -> str:
    """The site address, or a TrackerError for a command that needs one (minting or printing a link)."""
    url = site_url(root)
    if url is None:
        raise TrackerError("profile/owner.yaml: site_url is not set (the case-study site is off)")
    return url
# Mirrors TOKEN_RE in site/lib/scanners.ts: what the site will serve under /c/<token>.
TOKEN_RE = re.compile(r"[A-Za-z0-9_-]{22,64}")


def links_file(root: Path) -> Path:
    return root / "tracker" / "links.yaml"


def _where(exc: yaml.YAMLError) -> str:
    """` (line L, column C)` from the YAML error's mark, or "" when it has none. Never any source text."""
    mark = getattr(exc, "problem_mark", None) or getattr(exc, "context_mark", None)
    line, column = getattr(mark, "line", None), getattr(mark, "column", None)
    if isinstance(line, int) and isinstance(column, int):
        return f" (line {line + 1}, column {column + 1})"
    return ""


def load_links(root: Path) -> list[dict]:
    path = links_file(root)
    if not path.exists():
        return []
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    except yaml.YAMLError as exc:
        # PyYAML's message quotes the offending line, which may be a token: never let it reach stderr or CI logs.
        # Only the line and column survive, taken from the mark's numbers.
        raise TrackerError(f"tracker/links.yaml is not valid YAML{_where(exc)}") from None
    if not isinstance(data, dict):
        raise TrackerError("tracker/links.yaml: top level must be a mapping with a links list")
    entries = data.get("links") or []
    if not isinstance(entries, list) or not all(isinstance(e, dict) for e in entries):
        raise TrackerError("tracker/links.yaml: links must be a list of mappings")
    return entries


def entry_kind(entry: dict) -> str:
    """Entries written before v2 carry no kind and are company links."""
    return entry.get("kind") or "company"


def active_company_tokens(root: Path) -> dict[str, str]:
    """job id -> token of that job's newest active company link. Tokens are secret capabilities, so a token that is
    not well-formed (TOKEN_RE) is dropped here and never exported."""
    best: dict[str, tuple[str, str]] = {}
    for entry in load_links(root):
        token, job = entry.get("token"), entry.get("job")
        if entry.get("revoked") is not None or entry_kind(entry) != "company" or not isinstance(job, str):
            continue
        if not isinstance(token, str) or not TOKEN_RE.fullmatch(token):
            continue
        created = str(entry.get("created") or "")
        if job not in best or created >= best[job][0]:  # a tie goes to the later entry in the file
            best[job] = (created, token)
    return {job: token for job, (_, token) in best.items()}


def all_tokens(root: Path) -> frozenset[str]:
    """Every well-formed token in links.yaml (revoked and general too): what the export audit refuses to find outside
    the owner bundle. A malformed token is skipped: jf validate reports it, and a short one would match ordinary text."""
    return frozenset(t for e in load_links(root) if isinstance(t := e.get("token"), str) and TOKEN_RE.fullmatch(t))
