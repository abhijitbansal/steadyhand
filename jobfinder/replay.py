"""Frozen, anonymized walk-through of one real job for the case study."""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path

from . import export, guard, score, store

REASON = re.compile(r"^(match|gap):\s*(.+?)\s*(?:<-|->)\s*.+$", re.IGNORECASE)
NOT_A_CLAIM = re.compile(r"\bJD\b|jd\.md|job description|not a claim", re.IGNORECASE)
QUOTED = re.compile(r'"([^"]+)"')
IDENTITY_LABEL = re.compile(r"^\s*Identity\s*:", re.IGNORECASE)
WORD_TOKEN = re.compile(r"[A-Za-z]{3,}")
MIN_IDENTITY_FRAGMENT = 8
IDENTITY_HEADING = re.compile(r"^##\s+Identity\s*$", re.IGNORECASE)
ROUTING_LABEL = re.compile(r"^[A-Za-z][\w/ ]{0,20}:\s+")
ELLIPSIS = re.compile(r"…|\.\.\.")
LEADING_LABEL = re.compile(r"^[A-Z][\w /-]{0,30}:\s+")
BARE_LABEL = re.compile(r'^[\w-]+\s+(?=")')
SPACE_BEFORE_CLOSE_QUOTE = re.compile(r'\s+"(?=\s*$|\s*[;,.)])')
ISO_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
TITLE_PLACEHOLDER = "the role"
AMOUNT_MARK = export.AMOUNT_MARK


class ReplayError(ValueError):
    """Raised when the replay cannot be built from the job's files."""


@dataclass(frozen=True)
class ReplayReport:
    data: dict
    trace_findings: list[str]
    dropped: list[tuple[str, str]]


def _norm(text: str) -> str:
    return " ".join(text.split())


def _requirements(reasons: list[str], config: guard.GuardConfig | None = None) -> tuple[list[dict], list[tuple[str, str]]]:
    """Requirement rows from match:/gap: reasons; comp reasoning is dropped and reported without its text."""
    rows, dropped = [], []
    for line in reasons:
        match = REASON.match(line)
        if not match:
            continue
        text, status = match.group(2), match.group(1).lower()
        if export.is_comp_reason(text, config):
            dropped.append(("comp", f"{status} requirement"))
            continue
        rows.append({"text": export.redact_amounts(text), "status": status})
    return rows, dropped


def scrub_evidence(evidence: str) -> str:
    """Published form of an evidence cell: no internal annotations, labels or absolute dates (tracing uses the raw text)."""
    text = export.strip_user_annotations(evidence)
    text = LEADING_LABEL.sub("", text.strip(), count=1)
    text = _norm(ISO_DATE.sub("", text))
    text = BARE_LABEL.sub("", text, count=1)
    return SPACE_BEFORE_CLOSE_QUOTE.sub('"', text)


def _table_cells(line: str) -> list[str] | None:
    parts = line.strip().split("|")
    if len(parts) < 3 or parts[0] or parts[-1]:
        return None
    cells = [c.strip() for c in parts[1:-1]]
    if len(cells) != 2 or not all(cells) or any(set(c) <= set("-: ") for c in cells):
        return None
    return cells


def _is_layout_row(line: str) -> bool:
    """A table header (first cell 'Claim') or alignment row; anything else starting with '|' is data."""
    raw = [c.strip() for c in line.strip().strip("|").split("|")]
    return raw[0].lower() == "claim" or all(set(c) <= set("-: ") for c in raw)


def _identity_line(fact_sheet: str) -> str:
    lines = iter(fact_sheet.splitlines())
    for line in lines:
        if IDENTITY_HEADING.match(line.strip()):
            return next((_norm(ln) for ln in lines if ln.strip()), "")
    return ""


def identity_line(fact_sheet: str) -> str:
    """Public view of the line under '## Identity' (name · city · contact)."""
    return _identity_line(fact_sheet)


def traced(quote: str, fact_sheet: str) -> bool:
    """True when every ellipsis-separated fragment of the quote is a verbatim, whitespace-normalised substring of the fact sheet,
    starting and ending at a word or number boundary ('used by 50' does not trace to 'used by 300+').
    Curly quotes, changed punctuation or re-wording do not trace; only whitespace is forgiven (the claims-map rule)."""
    haystack = _norm(fact_sheet)
    parts = [p for p in (_norm(p) for p in ELLIPSIS.split(quote.strip().strip('"'))) if p]
    return bool(parts) and all(_bounded(p, haystack) for p in parts)


def _bounded(fragment: str, haystack: str) -> bool:
    """Boundary checks apply only on a side where the fragment itself starts or ends with a word character."""
    before = r"(?<!\w)" if re.match(r"[\w$£€]", fragment) else ""
    core = re.sub(r"\W+$", "", fragment)
    if not core:
        return fragment in haystack
    # the number/word must not continue past its end even when punctuation follows it in the fragment ('27.' vs '27.5')
    return bool(re.search(before + re.escape(core) + r"(?!\w)(?![.,]\d)" + re.escape(fragment[len(core):]), haystack))


def _is_identity_row(evidence: str, identity: str) -> bool:
    if IDENTITY_LABEL.search(evidence):
        return True
    if not identity:
        return False
    parts = [_norm(p) for q in QUOTED.findall(evidence) for p in ELLIPSIS.split(q)]
    return any(len(p) >= MIN_IDENTITY_FRAGMENT and WORD_TOKEN.search(p) and _in_identity(p, identity) for p in parts)


def _in_identity(fragment: str, identity: str) -> bool:
    """Plain case-insensitive substring test: no word bounds, so punctuation-edged fragments still match."""
    return fragment.casefold() in identity.casefold()


def _claims(path: Path, identity: str = "") -> tuple[list[dict], list[tuple[str, str]]]:
    if not path.exists():
        raise ReplayError(f"{path.parent.name}: claims.md missing; tailor the job before replaying it")
    rows, dropped = [], []
    for line in path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped.startswith("|") or _is_layout_row(stripped):
            continue
        cells = _table_cells(stripped)
        if not cells:
            dropped.append(("malformed", stripped))
            continue
        claim, evidence = cells
        reason = ("jd" if NOT_A_CLAIM.search(evidence) else "no-quote" if not QUOTED.search(evidence)
                  else "identity" if _is_identity_row(evidence, identity) else None)
        if reason:
            dropped.append((reason, claim))
            continue
        rows.append({"claim": ROUTING_LABEL.sub("", claim, count=1), "evidence": evidence})
    return rows, dropped


def traced_claims(path: Path, fact_sheet: str) -> list[dict]:
    """Claim rows that cite a fact-sheet quote; JD, identity, unquoted and malformed rows are left out. Missing file raises ReplayError."""
    return [row for row in _claims(path, _identity_line(fact_sheet))[0] if _row_traced(row, fact_sheet)]


def _name_pattern(name: str, flags: int = re.IGNORECASE) -> re.Pattern:
    return re.compile(rf"(?<!\w){re.escape(name)}(?!\w)", flags)


def _replace(value, subs: list[tuple[str, str]]):
    if isinstance(value, str):
        for name, replacement in subs:
            value = _name_pattern(name).sub(lambda _: replacement, value)
        return value
    if isinstance(value, dict):
        return {k: _replace(v, subs) for k, v in value.items()}
    if isinstance(value, list):
        return [_replace(v, subs) for v in value]
    return value


def replacements(meta: dict, alias: str, redact: list[str]) -> list[tuple[str, str]]:
    subs = {meta.get("title") or "": TITLE_PLACEHOLDER, meta.get("company") or "": alias, **{r: alias for r in redact}}
    return sorted(((n, r) for n, r in subs.items() if n), key=lambda pair: len(pair[0]), reverse=True)


def build_replay_report(root: Path, job_ref: str, alias: str, redact: list[str]) -> ReplayReport:
    """The single entry point: replay data plus trace findings that must be empty before publishing."""
    job_dir = store.resolve_job(root, job_ref)
    meta = store.read_job(job_dir).meta
    reasons = list(meta.get("score_reasons") or [])
    messages = export.message_rows(job_dir)
    applied = meta.get("applied_on")
    if not meta.get("found"):
        raise ReplayError(f"{job_dir.name}: 'found' date missing; cannot compute replay days")
    fact_sheet = _fact_sheet(root)
    requirements, dropped_requirements = _requirements(reasons, guard.load_config(root))
    claims, dropped = _claims(job_dir / "claims.md", _identity_line(fact_sheet))
    data = {
        "alias": alias,
        "steps": [
            {"key": "discovery", "title": "Discovery", "day": 0,
             "sources": sorted(set(meta.get("sources") or [])), "postings_merged": len(meta.get("source_ids") or [])},
            {"key": "requirements", "title": "Requirements", "remote": meta.get("remote"),
             "location_gate": "fail" if any(score.is_location_gate(g) for g in reasons) else "pass",
             "requirements": requirements},
            {"key": "score", "title": "Score", "weights": {k: v for k, v in score.WEIGHTS.items() if k != "comp"},
             "withheld": ["a private factor"], "total": meta.get("score"), "band": meta.get("score_band"),
             "gates": [g for g in reasons if score.is_location_gate(g)]},
            {"key": "tailoring", "title": "Tailoring", "claims": claims},
            {"key": "human_gate", "title": "Human gate", "agent_stopped_at": "Submit",
             "applied_day": (applied - meta["found"]).days if applied else None,
             "messages": {"in": sum(m["direction"] == "in" for m in messages),
                          "out": sum(m["direction"] == "out" for m in messages)}},
        ],
    }
    trace = _claim_findings(claims, fact_sheet)  # raw evidence vs raw fact sheet, before any replacement
    published = [{**row, "evidence": scrub_evidence(row["evidence"])} for row in claims]
    data["steps"][3]["claims"] = published
    return ReplayReport(_replace(data, replacements(meta, alias, redact)), trace, dropped_requirements + dropped)


def _fact_sheet(root: Path) -> str:
    return (root / "profile" / "fact-sheet.md").read_text(encoding="utf-8")


def _amounts(text: str) -> list[str]:
    found = [excerpt for excerpt, _, _ in guard.money_amounts(text)]
    for pattern in export.BARE_AMOUNTS:
        found += [m.group(0) for m in pattern.finditer(text)]
    return found


def _in_text(needle: str, haystack: str) -> bool:
    """Word-bounded amount lookup ('.'/',' between digits are not bounds). Identity matching uses _in_identity."""
    return bool(re.search(rf"(?<![\w])(?<!\d[.,]){re.escape(needle)}(?![\w])(?![.,]\d)", haystack, re.IGNORECASE))


def _row_traced(row: dict, fact_sheet: str) -> bool:
    quotes = QUOTED.findall(row.get("evidence", ""))
    return bool(quotes) and all(traced(q, fact_sheet) for q in quotes)


def _claim_findings(claims: list[dict], fact_sheet: str) -> list[str]:
    findings = []
    for row in claims:
        if not _row_traced(row, fact_sheet):
            findings.append(f"replay claim not traced to fact sheet: {row.get('claim')}")
    return findings


def check_replay(root: Path, data: dict, names: list[str], exact_names: tuple[str, ...] | list[str] = ()) -> list[str]:
    values = list(_flat(data))
    text = "\n".join(values)
    findings = [f"replay names {n!r}" for n in names if n and _name_pattern(n).search(text)]
    findings += [f"replay names {n!r}" for n in exact_names if n and _name_pattern(n, 0).search(text)]
    fact_sheet = _fact_sheet(root)
    haystack = _norm(fact_sheet)
    if any(not _in_text(a, haystack) for v in values for a in _amounts(v)):
        findings.append("replay contains a bare amount")
    terms = guard.load_terms(root / "profile" / "confidential-terms.txt")
    return findings + guard.check_outbound(text, fact_sheet, terms, config=guard.load_config(root))


def _flat(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for child in value.values():
            yield from _flat(child)
    elif isinstance(value, list):
        for child in value:
            yield from _flat(child)
