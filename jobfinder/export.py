"""Sanitized site bundles: the only path by which tracker data leaves the machine."""
from __future__ import annotations

import json
import re
from collections import Counter
from datetime import datetime
from pathlib import Path
from urllib.parse import unquote

from . import frontmatter, guard, linktokens, owner, store
from .frontmatter import SKIPPABLE

SHARED_KEYS = (
    "id", "company", "title", "status", "score", "score_band", "found", "applied_on",
    "next_action", "next_action_due",
)
CONTACT_KEYS = (
    "name", "kind", "company", "channel", "email", "linkedin_url", "jobs", "last_touch",
    "next_action", "next_action_due",
)
# Comp without a currency mark: "base 400000-450000", "300k", "260,000".
COMP_REASON = re.compile(r"\bbase\b|\$|\b\d{1,3}(?:,\d{3})+\b|\b\d{5,}\b|\b\d+\s?k\b", re.IGNORECASE)
# Bare amounts the currency-marked redactor misses: "250K", "1.2M", "1.2mm", "250 thousand", "45 lakh",
# "260,000", "45,00,000", "300000", and whole ranges ("300-350K", "400 to 450k") where only the upper
# bound carries the mark. Order matters: redact_amounts applies these in turn, so ranges come before
# single amounts and Indian digit grouping before western grouping.
_BARE_NUM = r"\d+(?:\.\d+)?"
_AMOUNT_UNIT = r"\s?(?:k|mm|m|thousand|million|lakhs?|crores?)\b"
BARE_AMOUNTS = (
    re.compile(rf"\b{_BARE_NUM}\s*(?:-|\u2013|to)\s*{_BARE_NUM}{_AMOUNT_UNIT}", re.IGNORECASE),
    re.compile(rf"\b{_BARE_NUM}{_AMOUNT_UNIT}", re.IGNORECASE),
    re.compile(r"\b\d{1,2}(?:,\d{2})+,\d{3}\b"),
    re.compile(r"\b\d{1,3}(?:,\d{3})+\b"),
    re.compile(r"\b\d{5,}\b"),
)
AMOUNT_MARK = "[amount]"
# A link may carry a job id of five or more digits (gh_jid=123456, a Workday R-100234), so `\b\d{5,}\b`, the last pattern above, is left out for a link.
# A round figure of five to seven digits (250000, 1250000) standing alone (after `/`, `=`, `?`, `#` and the like) is still pay-shaped: job ids are not round.
# One that follows a letter, a digit, a dot, a comma or a hyphen is part of a longer id (JR-150000, R2026000, 1.250000) and is not read as pay.
LINK_BARE_AMOUNTS = BARE_AMOUNTS[:-1]
LINK_ROUND_FIGURE = re.compile(r"(?<![A-Za-z\d.,-])\d{2,4}000(?!\d)")
# Internal annotations: "(USER 2026-10-13)", "(USER 2026-10-13: note)" and "USER NOTE 2026-10-13 (x):".
# Shared with replay.py, which scrubs the same annotations from published evidence.
USER_ANNOTATION = re.compile(r"\(\s*USER\b[^)]*\)")
USER_NOTE = re.compile(r"USER NOTE\s+\d{4}-\d{2}-\d{2}(?:\s*\([^)]*\))?\s*:?")
EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
SHARED_WITHHELD = "see owner view"
# Fail closed: only these channels export a body. Anything else (form-field dumps with phone, address,
# self-ID answers; a missing or misspelled channel) exports the subject only.
UNSEALED_CHANNELS = frozenset({"email", "linkedin", "phone"})
PURSUED_OR_LATER = frozenset({
    "pursue", "tailored", "applied", "screen", "interview", "offer", "accepted", "declined",
    "rejected", "ghosted", "withdrawn",
})
PUBLIC_KEYS = (
    "as_of_week", "jobs_found", "scored", "skipped", "pursued", "applied", "by_status", "by_source",
)
SHARED_TOP_KEYS = frozenset({"generated_at", "jobs"})
# Shared-tier fields that hold free text (not posting text like company/title, not the mechanical id slug):
# only these get the comp-term, email and USER-annotation audit checks.
SHARED_FREE_TEXT_KEYS = frozenset({"next_action"})


def _iso(value):
    return value.isoformat() if hasattr(value, "isoformat") else value


def _plain(meta: dict, keys) -> dict:
    return {key: _iso(meta.get(key)) for key in keys}


def redact_amounts(text: str) -> str:
    text = guard.redact_money(text, AMOUNT_MARK)
    for pattern in BARE_AMOUNTS:
        text = pattern.sub(AMOUNT_MARK, text)
    return text


def holds_link_amount(text: str) -> bool:
    """True when a URL or a posting key carries pay: a currency-marked amount, a grouped, ranged or unit-marked one (`250,000`, `200-250K`, `1.2M`,
    `250 thousand`), or a round figure of five to seven digits standing alone (`/120000`, `?id=250000`), as written or percent-decoded. A job id is not pay: a
    round-looking one after a letter, digit, dot, comma or hyphen (`JR-150000`, `R2026000`) is read as an id. Judges the text alone, so it
    can serve a command a web run calls (`suggest-link`) as well as the owner's page."""
    for form in {text, unquote(text)}:
        if guard.redact_money(form) != form or any(pattern.search(form) for pattern in LINK_BARE_AMOUNTS) or LINK_ROUND_FIGURE.search(form):
            return True
    return False


def _clean_next_action(row: dict) -> dict:
    action = row.get("next_action")
    return {**row, "next_action": redact_amounts(action)} if isinstance(action, str) else row


def strip_user_annotations(text: str) -> str:
    return USER_NOTE.sub("", USER_ANNOTATION.sub("", text))


def _shared_next_action(row: dict, config: guard.GuardConfig | None = None) -> dict:
    """Shared tier: comp wording or an email withholds the whole action; otherwise drop internal annotations."""
    action = row.get("next_action")
    if not isinstance(action, str):
        return row
    if is_comp_reason(action, config) or EMAIL.search(action):
        return {**row, "next_action": SHARED_WITHHELD}
    return {**row, "next_action": redact_amounts(" ".join(strip_user_annotations(action).split()))}


def is_comp_reason(line: str, config: guard.GuardConfig | None = None) -> bool:
    return bool(COMP_REASON.search(line) or guard.money_amounts(line) or guard.has_comp_term(line, config))


def message_rows(job_dir: Path) -> list[dict]:
    rows = []
    for path in sorted((job_dir / "messages").glob("*.md")):
        try:
            doc = frontmatter.read(path)
        except SKIPPABLE:
            continue  # jf validate reports unreadable files; the export never guesses at them
        meta = doc.meta
        sealed = meta.get("channel") not in UNSEALED_CHANNELS
        rows.append({
            "date": _iso(meta.get("date")),
            "direction": meta.get("direction"),
            "channel": meta.get("channel"),
            "counterpart": meta.get("counterpart"),
            "subject": redact_amounts(meta.get("subject") or ""),
            "body": None if sealed else redact_amounts(doc.body.strip()),
        })
    return rows


def _contacts(root: Path) -> list[dict]:
    rows = []
    for path in sorted(store.contacts_dir(root).glob("*.md")):
        try:
            meta = frontmatter.read(path).meta
        except SKIPPABLE:
            continue
        rows.append(_clean_next_action({"slug": path.stem, **_plain(meta, CONTACT_KEYS)}))
    return rows


# The keys a history entry may carry (jobfinder/history.py); anything else in a hand-edited entry stays out of a bundle.
HISTORY_ENTRY_KEYS = (
    "date", "kind", "via", "note", "from", "to", "action", "due", "from_due", "to_due", "prev_due", "next_due", "ref",
)
HISTORY_TEXT_KEYS = frozenset({"note", "action"})  # owner text: a money amount is redacted, as in next_action


def _history_value(key: str, value):
    if key in HISTORY_TEXT_KEYS and value is not None:
        return redact_amounts(str(value))
    value = _iso(value)
    return value if value is None or isinstance(value, (str, int, float)) else str(value)


def history_rows(entries) -> list[tuple[int, dict]]:
    """(position in the job's history, cleaned entry) for each mapping entry; never raises on a hand-edited value.

    Dates become ISO strings, `note` and `action` lose money amounts, a deleted comment loses its `note`, unknown keys are dropped. A non-mapping entry
    is skipped, so the position is what names an entry (an `undone` entry's `ref`), not the row's place in the list.
    """
    if not isinstance(entries, list):
        return []
    deleted = _deleted_comments(entries)
    return [
        (i, {key: _history_value(key, entry[key]) for key in HISTORY_ENTRY_KEYS if key in entry and not (key == "note" and i in deleted)})
        for i, entry in enumerate(entries) if isinstance(entry, dict)
    ]


def _deleted_comments(entries: list) -> set[int]:
    """Positions of `comment` entries a later `undone` entry deletes: their text never leaves the machine."""
    refs = {e.get("ref") for e in entries if isinstance(e, dict) and e.get("kind") == "undone"}
    return {i for i, e in enumerate(entries) if i in refs and isinstance(e, dict) and e.get("kind") == "comment"}


def clean_history(entries) -> list[dict]:
    return [row for _, row in history_rows(entries)]


def _owner_job(job_dir: Path, meta: dict, config: guard.GuardConfig | None = None, link_token: str | None = None) -> dict:
    return {
        **_clean_next_action(_plain(meta, SHARED_KEYS)),
        "link_token": link_token,
        "sources": list(meta.get("sources") or []),
        "urls": list(meta.get("urls") or []),
        "contacts": list(meta.get("contacts") or []),
        "score_reasons": [r for r in meta.get("score_reasons") or [] if not is_comp_reason(r, config)],
        "messages": message_rows(job_dir),
        "history": clean_history(meta.get("history")),
    }


def _public(metas: list[dict], generated_at: str) -> dict:
    statuses = Counter(m.get("status") for m in metas)
    sources = Counter(s for m in metas for s in m.get("sources") or [])
    week = datetime.fromisoformat(generated_at).date().isocalendar()
    values = {
        "as_of_week": f"{week.year}-W{week.week:02d}",
        "jobs_found": len(metas),
        "scored": sum(1 for m in metas if m.get("score") is not None),
        "skipped": statuses.get("skip", 0),
        "pursued": sum(1 for m in metas if m.get("status") in PURSUED_OR_LATER),
        "applied": sum(1 for m in metas if m.get("applied_on")),
        "by_status": dict(sorted(statuses.items())),
        "by_source": dict(sorted(sources.items())),
    }
    return {key: values[key] for key in PUBLIC_KEYS}


def build_bundles(root: Path, generated_at: str) -> dict[str, dict]:
    jobs = [(path, doc.meta) for path, doc in store.load_jobs(root)]
    metas = [meta for _, meta in jobs]
    config = guard.load_config(root)
    tokens = linktokens.active_company_tokens(root)
    return {
        "public": _public(metas, generated_at),
        "shared": {"generated_at": generated_at, "jobs": [_shared_next_action(_plain(m, SHARED_KEYS), config) for m in metas]},
        "owner": {
            "generated_at": generated_at,
            "jobs": [_owner_job(path, meta, config, tokens.get(meta.get("id"))) for path, meta in jobs],
            "contacts": _contacts(root),
        },
    }


# comp_posted, comp_flag, compensation, salary, total_comp, bare comp/base, base_min/base_max; never "company".
FORBIDDEN_KEY = re.compile(r"^(?:comp(?:_|$|ensation)|base(?:_|$)|salary|total_comp)", re.IGNORECASE)
# link_token is a case-study link's secret capability: it exists in the owner bundle only. history and its notes are owner text.
OWNER_ONLY_KEYS = frozenset({"body", "messages", "score_reasons", "contacts", "urls", "apply_url", "apply_url_source", "apply_url_suggested", "link_token", "history", "note", "sources"})


class ExportError(ValueError):
    """Raised when a bundle fails the pre-write audit; nothing is written."""


def nodes(value, where: str, key: str | None = None):
    """Yield (where, key, value) for the value and everything nested in it."""
    yield where, key, value
    if isinstance(value, dict):
        for child_key, child in value.items():
            yield from nodes(child, f"{where}.{child_key}", str(child_key))
    elif isinstance(value, list):
        for i, child in enumerate(value):
            yield from nodes(child, f"{where}[{i}]")


def _string_problems(text: str, free_text: bool, config: guard.GuardConfig | None = None) -> list[str]:
    # Finding types only: CI logs must never carry the matched value.
    # free_text (shared SHARED_FREE_TEXT_KEYS): also comp wording, email addresses and internal annotations.
    problems = []
    if free_text and guard.has_comp_term(text, config):
        problems.append("comp term")
    if free_text and EMAIL.search(text):
        problems.append("email address")
    if free_text and (USER_ANNOTATION.search(text) or USER_NOTE.search(text)):
        problems.append("USER annotation")
    if guard.money_amounts(text):
        problems.append("money amount")
    if "private-comp" in text.lower():
        problems.append("references private-comp")
    if guard.grievance_hits(text, config):
        problems.append("grievance term")
    return problems


def owner_note_problems(root: Path, note: str) -> list[str]:
    """Finding types the owner-bundle audit would raise for this history note once its amounts are redacted.

    Lets a writer refuse a note before it reaches `job.md`, instead of the export failing at deploy. Types only, never the text.
    """
    return _string_problems(_history_value("note", note), False, guard.load_config(root))


def _shape_problems(name: str, bundle: dict) -> list[str]:
    """Allowed-shape check: shared and public bundles are allowlisted, not denylisted."""
    if name == "shared":
        problems = [
            f"{name}: unexpected key '{key}' in shared bundle"
            for key in bundle if key not in SHARED_TOP_KEYS
        ]
        for i, job in enumerate(bundle.get("jobs") or []):
            problems += [
                f"{name}.jobs[{i}]: unexpected key '{key}' in shared bundle"
                for key in job if key not in SHARED_KEYS
            ]
        return problems
    if name == "public":
        return [
            f"{name}: unexpected key '{key}' in public bundle" for key in bundle if key not in PUBLIC_KEYS
        ] + [f"{name}: missing key '{key}' in public bundle" for key in PUBLIC_KEYS if key not in bundle]
    return [
        f"{name}.jobs[{i}].link_token: malformed token"
        for i, job in enumerate(bundle.get("jobs") or [])
        if job.get("link_token") is not None
        and not (isinstance(job["link_token"], str) and linktokens.TOKEN_RE.fullmatch(job["link_token"]))
    ]


def audit(
    bundles: dict[str, dict], company_names: set[str], config: guard.GuardConfig | None = None,
    secret_tokens: frozenset[str] = frozenset(),
) -> list[str]:
    """Findings name the path and the finding type, never the matched text (a link token is a secret)."""
    findings = []
    for name, bundle in bundles.items():
        findings += _shape_problems(name, bundle)
        for where, key, value in nodes(bundle, name):
            if key is not None and FORBIDDEN_KEY.match(key):
                findings.append(f"{where}: forbidden key")
            if key in OWNER_ONLY_KEYS and name != "owner":
                findings.append(f"{where}: owner-only field in {name} bundle")
            if isinstance(value, str) and name != "owner" and any(token in value for token in secret_tokens):
                findings.append(f"{where}: link token in {name} bundle")
            if isinstance(value, str):
                findings += [f"{where}: {problem}" for problem in _string_problems(value, name == "shared" and key in SHARED_FREE_TEXT_KEYS, config)]
        if name == "public":
            # String values only: keys like by_source's "linkedin-alert" are source labels, not company names.
            text = "\n".join(v for _, _, v in nodes(bundle, name) if isinstance(v, str)).lower()
            findings += [
                f"public: names company {company!r}"
                for company in sorted(company_names)
                if re.search(rf"(?<!\w){re.escape(company.lower())}(?!\w)", text)
            ]
    return findings


def identity_bundle(me: owner.Owner) -> dict:
    """Whose pages the site renders: only what those pages already show. All six keys, null when unset, so the site's reader
    never meets a missing key."""
    return {"display_name": me.display_name, "file_stem": me.file_stem, "show_credit": me.show_credit,
            "contact_email": me.contact_email, "website": me.website, "linkedin": me.linkedin}


def write_bundles(root: Path, out: Path, generated_at: str) -> list[Path]:
    bundles = build_bundles(root, generated_at)
    names = {doc.meta.get("company") for _, doc in store.load_jobs(root)} - {None, ""}
    findings = audit(bundles, names, guard.load_config(root), linktokens.all_tokens(root))
    if findings:
        raise ExportError("export audit failed, nothing written:\n" + "\n".join(findings))
    bundles = {**bundles, "identity": identity_bundle(owner.load(root))}
    out.mkdir(parents=True, exist_ok=True)
    paths = []
    for name, bundle in bundles.items():
        path = out / f"{name}.json"
        path.write_text(json.dumps(bundle, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        paths.append(path)
    return paths
