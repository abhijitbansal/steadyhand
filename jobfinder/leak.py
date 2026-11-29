"""Prove built static assets carry no owner- or shared-tier text.

Needles come from the owner/shared bundles and from per-company dossiers (company names plus
the `why` text, long fit evidence and long highlight text); a built asset containing one (raw, or JSON/HTML
escaped) is a leak. Limitation: text that was reformatted, reflowed or truncated in the build
is not matched.
"""
from __future__ import annotations

import html
import json
import re
from pathlib import Path

from . import case, store

MIN_NEEDLE = 12  # shorter free-text strings (dates, statuses) are too generic to signal a leak
MIN_NAME = 4  # company / contact names are matched whole-word, so a short floor is safe
HTML_SAFE_JSON_ESCAPES = {
    "&": "\\u0026", "<": "\\u003c", ">": "\\u003e", " ": "\\u2028", " ": "\\u2029",
}
STATIC_ASSET_PREFIX = "_next/static/"  # the /mc client chunk lives here and is expected


def _strings(value, include_keys: bool = False):
    if isinstance(value, str):
        yield from (line.strip() for line in value.splitlines())
    elif isinstance(value, dict):
        for key, child in value.items():
            if include_keys:
                yield from _strings(key)
            yield from _strings(child, include_keys)
    elif isinstance(value, list):
        for child in value:
            yield from _strings(child, include_keys)


def _identities(bundle: dict, include_contacts: bool) -> set[str]:
    names = {job.get("company") for job in bundle.get("jobs") or [] if isinstance(job, dict)}
    if include_contacts:
        names |= {c.get("name") for c in bundle.get("contacts") or [] if isinstance(c, dict)}
    return {n.strip() for n in names if isinstance(n, str) and len(n.strip()) >= MIN_NAME}


def private_needles(owner: dict, shared: dict, public: dict) -> dict[str, tuple[str, str]]:
    """Map each private needle to (tier, kind): tier owner|shared (shared wins), kind name|text.

    Names (job company, owner contact name) have a 4-char floor; free-text lines a 12-char floor.
    Anything visible in the public bundle (values or dict keys) is not private and is dropped.
    """
    visible = set(_strings(public, include_keys=True))
    needles: dict[str, tuple[str, str]] = {}
    for tier, bundle in (("owner", owner), ("shared", shared)):
        names = _identities(bundle, include_contacts=tier == "owner") - visible
        for line in set(_strings(bundle)):
            if len(line) >= MIN_NEEDLE and line not in visible:
                needles[line] = (tier, "text")
        for name in names:
            needles[name] = (tier, "name")
    return needles


def allow_names(needles: dict[str, tuple[str, str]], names) -> dict[str, tuple[str, str]]:
    """Drop the name needles listed (exact, case-sensitive). A name that matches no name needle is an error."""
    allowed = set(names)
    unknown = sorted(n for n in allowed if needles.get(n, ("", ""))[1] != "name")
    if unknown:
        raise ValueError(f"leak-check: --allow-name {', '.join(unknown)} matches no name needle")
    return {needle: meta for needle, meta in needles.items() if needle not in allowed}


def forms(needle: str) -> set[str]:
    """Every way a built asset may store the needle: raw, JSON-escaped (also double), HTML-escaped."""
    single = {json.dumps(needle)[1:-1], json.dumps(needle, ensure_ascii=False)[1:-1]}
    # Next.js inlines JSON as HTML-safe: & < > and U+2028/9 become \uXXXX even with ensure_ascii off.
    single |= {_html_safe(s) for s in single}
    double = {json.dumps(s)[1:-1] for s in single}
    escaped = html.escape(needle, quote=True)
    return {needle, escaped, escaped.replace("&#x27;", "&#39;")} | single | double


def _html_safe(escaped_json: str) -> str:
    for char, code in HTML_SAFE_JSON_ESCAPES.items():
        escaped_json = escaped_json.replace(char, code)
    return escaped_json


# A name may directly follow a JSON escape (\n, \t, \uXXXX), which ends in an alphanumeric.
_NAME_START = r"(?:(?<![A-Za-z0-9])|(?<=\\[nrtbf])|(?<=\\u[0-9a-fA-F]{4}))"
_NAME_END = r"(?![A-Za-z0-9])"


def _matcher(needle: str, kind: str):
    """Return a callable text -> bool; forms and patterns are built once per needle."""
    all_forms = sorted(forms(needle), key=len, reverse=True)
    if kind == "name":
        pattern = re.compile(_NAME_START + "(?:" + "|".join(re.escape(f) for f in all_forms) + ")" + _NAME_END)
        return lambda text: pattern.search(text) is not None
    return lambda text: any(form in text for form in all_forms)


# The hosted icons live under the Access-protected /mc segment so no public page links them (Access answers any path outside
# its bypass list with a login redirect). Static art, not dashboard output; still scanned for private text like any file.
_MC_ICON_FILES = frozenset({"icon.svg", "apple-icon.png", "icon.svg.cache", "apple-icon.png.cache"})


def _is_mission_control(relative: str) -> bool:
    if relative.startswith(STATIC_ASSET_PREFIX):
        return False
    segments = relative.split("/")
    if len(segments) >= 2 and segments[-2] == "mc" and segments[-1] in _MC_ICON_FILES:
        return False
    return any(seg == "mc" or seg.startswith("mc.") for seg in segments)


def scan(directory: Path, needles: dict[str, tuple[str, str]]) -> list[str]:
    if not directory.is_dir():
        raise FileNotFoundError(f"assets directory not found: {directory}")
    checks = [
        (_matcher(needle, needles[needle][1]), f"contains private {needles[needle][0]} text "
         f"(needle {needles[needle][1]}, {len(needle)} chars)")
        for needle in sorted(needles)
    ]
    findings = []
    for path in sorted(p for p in directory.rglob("*") if p.is_file()):
        if _is_mission_control(path.relative_to(directory).as_posix()):
            findings.append(f"{path}: mission control output in static assets")
        text = path.read_bytes().decode("utf-8", errors="ignore")
        findings += [f"{path}: {message}" for matches, message in checks if matches(text)]
    return findings


MIN_WHY_LINE = 20  # a why line shorter than this is too generic to be its own needle
MIN_EVIDENCE = 21  # fit evidence or highlight text shorter than this is too generic to signal a leak
DOSSIER_TIER = "dossier"


def dossier_needles(root: Path) -> dict[str, tuple[str, str]]:
    """Per-company needles from every tracker/jobs/*/case.yaml: company name, the why text, long fit evidence, long highlight text.

    They prove company content reaches the page only through D1 and R2, never the static build.
    """
    needles: dict[str, tuple[str, str]] = {}
    for path in sorted((root / "tracker" / "jobs").glob(f"*/{case.FILE}")):
        data = case.load_case(path.parent)
        company = str(store.read_job(path.parent).meta.get("company") or "").strip()
        if len(company) >= MIN_NAME:
            needles[company] = (DOSSIER_TIER, "name")
        why = str(data.get("why") or "")
        lines = (line.strip() for line in why.splitlines())
        for text in {why.strip(), *(line for line in lines if len(line) >= MIN_WHY_LINE)}:
            if text:
                needles[text] = (DOSSIER_TIER, "text")
        for row in data.get("fit") or []:
            evidence = str(row.get("evidence") or "").strip() if isinstance(row, dict) else ""
            if len(evidence) >= MIN_EVIDENCE:
                needles[evidence] = (DOSSIER_TIER, "text")
        highlights = data.get("highlights")
        for item in highlights if isinstance(highlights, list) else []:
            text = str(item.get("text") or "").strip() if isinstance(item, dict) else ""
            if len(text) >= MIN_EVIDENCE:
                needles[text] = (DOSSIER_TIER, "text")
    return needles
