"""`jf local-data`: unredacted owner data for the local manager, with comp masked.

This is the only bulk reader of owner text (message bodies, application fields) for the local pages, so it
fails closed: `assert_clean` audits the finished bundle and any problem aborts the command with nothing on stdout.
Two other paths carry a bank value, both gated by the extension pairing token: the fill plan (only an exact
`fill` match) and the copy route (one copy-only answer per click).
"""
from __future__ import annotations

import json
import os
import re
import stat
import unicodedata
from datetime import datetime
from decimal import Decimal
from pathlib import Path

import yaml

from . import apply_record, archetypes, bank, export, fetch_posting, frontmatter, guard, history, linktokens, model, owner, private_answers, search_scope, stages, store, tailor_guard, validate
from .frontmatter import SKIPPABLE

WITHHELD = "[withheld]"
JOB_PLAIN_KEYS = (
    *export.SHARED_KEYS, "location", "remote", "apply_method", "apply_url", "apply_url_source", "apply_url_suggested", "ats", "comp_posted", "sources",
)
FIELD_ROW_KEYS = ("label", "type", "value", "source", "read_back", "canonical_key")
# Owner text: money amounts are expected here (the owner's own mail and form answers), so the money check skips it.
OWNER_TEXT_PATH = re.compile(
    r"\.comp_posted$|\.candidates\[\d+\]\.items\[\d+\]\.pay_text$|\.messages\[\d+\]\.(?:body|subject)$|\.fields\[\d+\]\.(?:label|value(?:\[\d+\])?)$"
)
# The bank-literal scan is a backstop for masking, not a filter on public or correspondence text: it skips the
# posting's own comp_posted and human correspondence (non-ats-form message bodies and subjects).
HUMAN_CHANNELS = frozenset(model.CHANNELS) - {"ats-form"}
# link_token is random base64url checked against linktokens.TOKEN_RE before it enters the bundle; a bank number that happens
# to sit inside one must not abort every local page.
# The owner's contact lines (profile/owner.yaml) are what the public case pages print, so they are no secret: the bank's email
# answer is usually the same address, and withholding it must not take every local page down. The comp and money checks still run.
LITERAL_EXEMPT_PATH = re.compile(
    r"\.candidates\[\d+\]\.items\[\d+\]\.pay_text$|\.(?:comp_posted|link_token)$|^bundle\.owner\.(?:contact_email|website|linkedin)$"
)
MAX_SCOPE_TEXT = 400
# `enums` is constants written in code (statuses, the stage map and its UI prose), never owner data, so a withheld answer
# such as "Closed" or "Not available" must not match the stage labels. The forbidden-key, money and comp-literal checks
# still cover it.
ENUMS_PATH = re.compile(r"^bundle\.enums(?:\.|\[|$)")
MESSAGE_FILE_SHAPE = re.compile(r"^\d{4}-\d{2}-\d{2}-(?:in|out)-[a-z0-9-]+\.md$")
BANK_COMP_FLAG_PATH = re.compile(r"^bundle\.bank\[\d+\]\.comp$")
# A withheld (non-comp) bank value shorter than this ("Yes", "No") would match ordinary text everywhere.
MIN_WITHHELD_LITERAL = 4
PRIVATE_MISSING_MESSAGE = private_answers.MISSING_MESSAGE
ROOT = "bundle"


class LocalDataError(ValueError):
    """Raised when the bundle cannot be built or fails the pre-print audit; nothing may be printed."""


def _iso(value):
    return value.isoformat() if hasattr(value, "isoformat") else value


def _jsonable(value):
    if isinstance(value, (list, tuple)):
        return [_jsonable(item) for item in value]
    if isinstance(value, dict):
        return {str(key): _jsonable(item) for key, item in value.items()}
    return _iso(value)


def _clean_next_action(row: dict) -> dict:
    action = row.get("next_action")
    return {**row, "next_action": export.redact_amounts(action)} if isinstance(action, str) else row


def _messages(job_dir: Path) -> list[dict]:
    rows = []
    for path in sorted((job_dir / "messages").glob("*.md")):
        try:
            doc = frontmatter.read(path)
        except SKIPPABLE:
            continue  # jf validate reports unreadable files; this bundle never guesses at them
        meta = doc.meta
        rows.append({
            "file": path.name,
            "date": _iso(meta.get("date")),
            "direction": meta.get("direction"),
            "channel": meta.get("channel"),
            "counterpart": meta.get("counterpart"),
            "subject": meta.get("subject") or "",
            "body": doc.body.strip(),
        })
    return rows


def _is_comp_row(row: dict, comp_keys: frozenset[str]) -> bool:
    key = row.get("canonical_key")
    if isinstance(key, str) and key in comp_keys:
        return True
    text = f"{row.get('label') or ''} {row.get('canonical_key') or ''}".lower().replace("_", " ")
    return bool(apply_record.COMP_LABEL.search(text))


def _field_row(row: dict, comp_keys: frozenset[str]) -> dict:
    shaped = {key: _jsonable(row.get(key)) for key in FIELD_ROW_KEYS}
    if _is_comp_row(row, comp_keys) and validate.has_value(row.get("value")):
        shaped["value"] = [WITHHELD] if isinstance(row.get("value"), list) else WITHHELD
    return shaped


def _fields_doc(job_dir: Path) -> dict | None:
    try:
        doc = yaml.safe_load((job_dir / validate.FIELDS_FILE).read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, yaml.YAMLError):
        return None
    return doc if isinstance(doc, dict) and isinstance(doc.get("fields"), list) else None


def _fields(doc: dict | None, comp_keys: frozenset[str]) -> list[dict] | None:
    if doc is None:
        return None
    return [_field_row(row, comp_keys) for row in doc["fields"] if isinstance(row, dict)]


# Files the manager never serves: job.md (the tracker record, shown through fields) and fields.yaml, which holds the raw
# submitted answers including comp; its rows travel masked as `fields`.
NOT_MATERIALS = frozenset({"job.md", validate.FIELDS_FILE})


def _plain_file(path: Path) -> os.stat_result | None:
    """The file's own stat when it is a regular file and not a link (a symlink is never a material), else None."""
    try:
        info = path.lstat()
    except OSError:
        return None
    return info if stat.S_ISREG(info.st_mode) else None


def _usable_draft(path: Path) -> bool:
    """A draft is a plain file with content and a single link: a link `resume.md -> job.md`, a second name for another file
    (hard link) and a 0-byte file are all "missing"."""
    info = _plain_file(path)
    return info is not None and info.st_size > 0 and info.st_nlink == 1


def _materials(job_dir: Path) -> list[str]:
    drafts = set(tailor_guard.DRAFT_FILES)
    names = []
    for p in job_dir.iterdir():
        if p.name in NOT_MATERIALS or p.name.startswith(".") or _plain_file(p) is None:
            continue
        if p.name in drafts and not _usable_draft(p):
            continue
        names.append(p.name)
    return sorted(names)


def _record_missing(job_dir: Path, fields_doc: dict | None) -> list[str]:
    cover = fields_doc.get("cover_letter") if fields_doc else None
    return apply_record.record_readiness(job_dir, cover if cover == "none" else "file")


def _record_missing_no_cover(job_dir: Path) -> list[str]:
    """What a no-cover submission (`cover_letter: none`) still lacks: the same check without the cover .txt."""
    return apply_record.record_readiness(job_dir, "none")


ISO_DAY = re.compile(r"^\d{4}-\d{2}-\d{2}$")
# What `jf tailor-finalize` writes: the archetype name (profile/resumes/archetypes/<name>), then `@` and the short commit when
# the checkout has one. No run of five digits in the name, so an amount cannot pass as a version.
RESUME_VERSION = re.compile(r"(?![a-z0-9-]*\d{5})[a-z][a-z0-9-]{0,39}(?:@[0-9a-f]{7,40})?")
# The files `jf tailor-finalize` renders, `<file stem>-Resume-<Company>.pdf` and the cover letter beside it, for any valid
# profile/owner.yaml stem (the example workspace's older files say `Example-...`). Only the timeline's document list reads it.
OUTPUT_NAME = re.compile(r"^(?:[A-Z][A-Za-z0-9]*(?:-[A-Za-z0-9]+){0,5}?)-(Resume|Cover-Letter)-[A-Za-z0-9]+\.(pdf|txt)$")


def _day(value) -> str | None:
    """An ISO date string, or None: a timeline date is never free text."""
    text = _iso(value)
    return text if isinstance(text, str) and ISO_DAY.match(text) else None


def _newest_day(days: list[str | None]) -> str | None:
    return max((d for d in days if d), default=None)


def _timeline_documents(job_dir: Path, meta: dict) -> dict:
    """Which document files exist and the newest modified day. mtimes are approximate: a clone resets them."""
    drafts = [name for name in tailor_guard.DRAFT_FILES if _usable_draft(job_dir / name)]
    outputs = [p.name for p in job_dir.iterdir() if _plain_file(p) is not None and OUTPUT_NAME.match(p.name)]
    kinds = {(m.group(1), m.group(2)) for m in map(OUTPUT_NAME.match, outputs) if m}
    stamps = []
    for name in [*drafts, *outputs]:
        try:
            stamps.append(datetime.fromtimestamp((job_dir / name).stat().st_mtime).date().isoformat())
        except OSError:
            continue
    version = meta.get("resume_version")
    return {
        "files": len(drafts) + len(outputs),
        "draft_files": len(drafts),
        "resume_pdf": ("Resume", "pdf") in kinds,
        "cover_text": ("Cover-Letter", "txt") in kinds,
        "newest_on": _newest_day(stamps),
        "resume_version": version if isinstance(version, str) and RESUME_VERSION.fullmatch(version) else None,
    }


def _timeline_form(fields_doc: dict | None, messages: list[dict]) -> dict:
    """Counts of the recorded application rows by source, and the day the record was written (its ats-form message)."""
    rows = [row for row in (fields_doc or {}).get("fields", []) if isinstance(row, dict)]
    by_source = {source: 0 for source in validate.FIELD_SOURCES}
    for row in rows:
        if row.get("source") in by_source:  # an unknown source is never used as a key: it is a value-shaped string
            by_source[row["source"]] += 1
    recorded = [m["date"] for m in messages if m["channel"] == apply_record.RECORD_CHANNEL and m["direction"] == "out"]
    return {
        "rows": len(rows),
        "by_source": by_source,
        "read_back": sum(1 for row in rows if row.get("read_back") is True),
        "recorded_on": _newest_day(recorded),
    }


def _timeline_responses(messages: list[dict]) -> dict:
    """Human correspondence only: the application record (ats-form) is the Form step, not a response."""
    human = [m for m in messages if m["channel"] in HUMAN_CHANNELS]
    received = [m["date"] for m in human if m["direction"] == "in"]
    sent = [m["date"] for m in human if m["direction"] == "out"]
    return {
        "received": len(received), "sent": len(sent),
        "last_received_on": _newest_day(received), "last_sent_on": _newest_day(sent),
    }


def _timeline(job_dir: Path, meta: dict, fields_doc: dict | None, messages: list[dict]) -> dict:
    """What the job page's timeline needs beyond the job's own fields: counts and dates, never a value."""
    dated = [{**m, "date": _day(m["date"])} for m in messages]
    return {
        "documents": _timeline_documents(job_dir, meta),
        "form": _timeline_form(fields_doc, dated),
        "responses": _timeline_responses(dated),
    }


def _history(meta: dict) -> list[dict]:
    """The job's history, redacted like the owner bundle. Each row carries `index` (its stored position, which `jf undo` takes and
    an `undone` row's `ref` names) and `can_undo` (`history.can_undo`)."""
    return [{**row, "index": i, "can_undo": history.can_undo(meta, i)} for i, row in export.history_rows(meta.get("history"))]


def _job(job_dir: Path, meta: dict, config: guard.GuardConfig | None, comp_keys: frozenset[str], link_token: str | None, companies: list) -> dict:
    fields_doc = _fields_doc(job_dir)
    jd_empty = store.jd_is_empty(job_dir / "jd.md")
    messages = _messages(job_dir)
    return {
        **_clean_next_action({key: _jsonable(meta.get(key)) for key in JOB_PLAIN_KEYS}),
        "sources": _jsonable(list(meta.get("sources") or [])),  # a list always, never null
        "urls": _jsonable(list(meta.get("urls") or [])),
        "contacts": _jsonable(list(meta.get("contacts") or [])),
        "score_reasons": [_jsonable(r) for r in meta.get("score_reasons") or [] if not export.is_comp_reason(str(r), config)],
        "messages": messages,
        "materials": _materials(job_dir),
        "record_missing": _record_missing(job_dir, fields_doc),
        "record_missing_no_cover": _record_missing_no_cover(job_dir),
        "fields": _fields(fields_doc, comp_keys),
        "link_token": link_token,
        "timeline": _timeline(job_dir, meta, fields_doc, messages),
        "history": _history(meta),
        # A boolean only (the posting text never travels): the runner refuses a tailor run for a job with no posting text.
        "jd_empty": jd_empty,
        # Whether `jf fetch-posting` has a board link to try for it (worked out from the job's links alone, no request made).
        "jd_fetchable": jd_empty and fetch_posting.is_fetchable(meta, companies),
    }


def _contacts(root: Path) -> list[dict]:
    rows = []
    for path in sorted(store.contacts_dir(root).glob("*.md")):
        try:
            meta = frontmatter.read(path).meta
        except SKIPPABLE:
            continue
        rows.append(_clean_next_action({"slug": path.stem, **{k: _jsonable(meta.get(k)) for k in export.CONTACT_KEYS}}))
    return rows


def _load_bank(root: Path, *, missing_ok: bool = False) -> bank.Bank:
    """The bank readers see: the tracked file plus the comp value from the private answers file. A comp entry with no
    value anywhere raises PrivateAnswersMissing (a BankError naming the file) unless `missing_ok`: a scan that silently
    scans nothing is not allowed."""
    if not (Path(root) / bank.BANK_PATH).is_file():
        return bank.Bank(entries=())
    return bank.load_merged(root, missing_ok=missing_ok)


def bank_rows(entries: bank.Bank) -> list[dict]:
    return [
        {
            "key": e.key, "question": e.question, "labels": list(e.labels), "policy": e.policy, "comp": e.comp,
            "has_value": validate.has_value(e.value),
        }
        for e in entries.entries
    ]


def _candidate_item(item: dict, found: str) -> dict:
    """One undecided candidate as the /find page needs it. Built key by key: the description (web or mail text) is never carried,
    and neither is the stored pay check (`comp_flag`), which the screening floors decide. Text is masked later (`_mask_find_data`)."""
    return {
        "id": item["id"], "company": item["company"], "title": item["title"], "location": item["location"], "url": item["url"],
        "source": item["source"], "pay_text": item["pay_text"], "reason": item["reason"],
        "score": item["score"], "band": item["band"], "filtered": item["filtered"],
        # the posting key (a LinkedIn result shows it: `linkedin:<id>`) and the company page a link lookup found; both masked like the url (`_mask_find_data`)
        "source_id": item["source_id"], "apply_url_suggested": item.get("apply_url_suggested"),
        # Every source that found it, first one first. Words from `model.SOURCES` and dates, checked on read: no text to mask.
        "sources": [{"source": item["source"], "found": found}, *({"source": s["source"], "found": s["found"]} for s in item.get("also_found", []))],
    }


def _candidates(root: Path) -> tuple[list[dict], int]:
    """(runs that still hold an undecided candidate, newest first; how many runs could not be read). A damaged run is skipped and
    counted, so the page can say so (`jf validate` reports it)."""
    from . import candidates  # late: candidates_schema imports this module

    runs = []
    read, unreadable = candidates.read_runs(root)
    for run in read:
        items = [_candidate_item(i, run["run"][:10]) for i in run["items"] if i["status"] == "new"]
        if items:
            runs.append({"run": run["run"], "mode": run["mode"], "via": run["via"], "started": run["started"], "received": run["received"], "items": items})
    return runs, unreadable


def _ignored(root: Path) -> tuple[list[dict], bool]:
    """(the ignore list, oldest first, without the posting key and link; whether the file could not be read). A malformed file reads as
    empty and is flagged: `jf validate` reports it, it must not take every local page down, and /find must not say "nothing is ignored"."""
    from . import ignored

    try:
        entries = ignored.load(root)
    except ValueError:
        return [], True
    keys = ("id", "scope", "company", "title", "reason", "date", "found_via", "via")
    # a company entry ignores every posting: an older jf also kept the candidate's title on it, which the page must not show as what is ignored
    return [{key: _jsonable(None if key == "title" and entry.get("scope") == "company" else entry.get(key)) for key in keys} for entry in entries], False


def _owner(root: Path) -> dict | None:
    me = owner.load_or_none(root)
    if me is None:
        return None
    # The runner builds a tailor run's read allowlist from the archetype names and the master folder (local/lib/runner-config.ts).
    # The contact lines are what the public case pages show; the manager's case preview shows the same ones.
    return {"display_name": me.display_name, "file_stem": me.file_stem, "master_resume_dir": me.master_resume_dir.as_posix(),
            "archetypes": list(archetypes.names(root)), "contact_email": me.contact_email, "website": me.website,
            "linkedin": me.linkedin}


def build(root: Path, generated_at: str, the_bank: bank.Bank | None = None) -> dict:
    """Owner data for the local manager. Comp keys, comp score reasons and comp field values never enter it.
    `the_bank` stands in for the bank on disk (the audit of a pending edit)."""
    root = Path(root)
    config = guard.load_config(root)
    entries = _guarded_bank(root, the_bank)
    comp_keys = frozenset(e.key for e in entries.entries if e.comp)
    site = linktokens.site_url(root)
    tokens = linktokens.active_company_tokens(root) if site is not None else {}  # site off: a left-over link is no link; the manager gates on site_on
    companies = fetch_posting.load_companies(root)
    candidate_runs, candidates_unreadable = _candidates(root)
    ignore_list, ignored_unreadable = _ignored(root)
    bundle = {
        "generated_at": generated_at,
        "enums": {
            "statuses": list(model.STATUS_VALUES),
            "channels": list(model.CHANNELS),
            "apply_methods": list(model.APPLY_METHODS),
            **stages.as_enums(),
        },
        # Where the case-study pages live; only advertised when there is a link to open.
        "site_url": site if tokens else None,
        # Whether the site is on at all (owner.yaml `site_url` set), whatever the tracker holds: `site_url` above is null for "on, but
        # no company link active" too, so the upload gate (local/lib/upload-gate.ts) skips its live-link check only when this is false.
        "site_on": site is not None,
        # Whose workspace this is: the manager builds the upload gate's file names from the stem (local/lib/upload-gate.ts).
        "owner": _owner(root),
        "jobs": [_job(path, doc.meta, config, comp_keys, tokens.get(doc.meta.get("id")), companies) for path, doc in store.load_jobs(root)],
        "contacts": _contacts(root),
        "bank": bank_rows(entries),
        "candidates": candidate_runs,
        "candidates_unreadable": candidates_unreadable,
        "ignored": ignore_list,
        "ignored_unreadable": ignored_unreadable,
        "search_scope": search_scope.read(root),
    }
    return _mask_find_data(_mask_record_literals(bundle, root, the_bank), root, config, the_bank)


# ---- masking --------------------------------------------------------------------

def _mask_spans(text: str, guarded: list[tuple[str, re.Pattern]]) -> list[tuple[int, int]]:
    """Merged [start, end) spans of every guarded literal in `text`; overlapping literals become one span."""
    spans = sorted(m.span() for _name, pattern in guarded for m in pattern.finditer(text))
    merged: list[tuple[int, int]] = []
    for start, end in spans:
        if merged and start < merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))
    return merged


def _mask_text(text: str, guarded: list[tuple[str, re.Pattern]], marker: str) -> str:
    """`text` with every guarded literal replaced by `marker`. Matching runs on the NFKC-folded text (full-width digits),
    and the text is only rewritten when something matched."""
    folded = _fold(text)
    spans = _mask_spans(folded, guarded)
    if not spans:
        return text
    out, at = [], 0
    for start, end in spans:
        out += [folded[at:start], marker]
        at = end
    return "".join(out) + folded[at:]


def _mask_value(value, guarded: list[tuple[str, re.Pattern]]):
    """A field value with every guarded literal replaced; a number that is one becomes the marker."""
    if isinstance(value, list):
        return [_mask_value(item, guarded) for item in value]
    if isinstance(value, str):
        return _mask_text(value, guarded, WITHHELD)
    if any(pattern.search(text) for text in _scan_texts(value) for _name, pattern in guarded):
        return WITHHELD
    return value


def _mask_record_literals(bundle: dict, root: Path, the_bank: bank.Bank | None = None) -> dict:
    """Mask the guarded bank literals where a normal record can leave one: ats-form message text, field labels and values.

    `jf apply-record` masks by label and key, but an applicant's own answer under an innocent label ("Annual target")
    is recorded as typed, a history note or reminder text can hold one the owner typed, an employer's question can quote the same number, and the Copy button releases always-ask
    guidance text that applicants paste into forms. Those must not make the whole bundle (and so every local page)
    fail, so they are masked here and the audit then runs on the masked bundle: forbidden keys and any literal left
    anywhere else still abort the command. Message text and labels use the record body's own marker
    (apply_record.COMP_WITHHELD); a whole field value keeps the bundle's `[withheld]`, which the comp-row masking
    already uses for values.
    """
    guarded = _guarded_bank_values(root, the_bank=the_bank)
    if not guarded:
        return bundle
    for job in bundle["jobs"]:
        for message in job["messages"]:
            if message.get("channel") in HUMAN_CHANNELS:
                continue  # correspondence is left as written (see HUMAN_CHANNELS)
            for part in ("body", "subject"):
                if isinstance(message.get(part), str):
                    message[part] = _mask_text(message[part], guarded, apply_record.COMP_WITHHELD)
        for row in job["fields"] or []:
            if isinstance(row.get("label"), str):
                row["label"] = _mask_text(row["label"], guarded, apply_record.COMP_WITHHELD)
            row["value"] = _mask_value(row["value"], guarded)
        for entry in job["history"]:
            for part in ("note", "action"):
                if isinstance(entry.get(part), str):
                    entry[part] = _mask_text(entry[part], guarded, WITHHELD)
    return bundle


def _find_maskers(root: Path, the_bank: bank.Bank | None):
    """(text, link): the two maskers for text a search run or a hand edit can carry into the bundle, which must never abort it.

    `text` turns money amounts into `[amount]` and guarded bank literals into `[withheld]`, and a comp figure written in a spelling the
    masking does not know (`100.000`, `100 thousand`) takes the whole value. `link` returns None for a URL that holds any of them."""
    guarded = _guarded_bank_values(root, the_bank=the_bank)
    has_comp = comp_literal_matcher(root)

    def text(value):
        if not isinstance(value, str):
            return value
        out = export.redact_amounts(value)
        out = _mask_text(out, guarded, WITHHELD) if guarded else out
        return WITHHELD if has_comp(out) else out

    def pay(value):
        """Posted pay is owner text: its money stays, but the comp figure and a withheld literal never travel."""
        if not isinstance(value, str):
            return value
        out = _mask_text(value, guarded, WITHHELD) if guarded else value
        return WITHHELD if has_comp(out) else out

    def link(value):
        if not isinstance(value, str):
            return value
        forms = {value, _fold(value)}
        trips = any(guard.money_amounts(form) or export.holds_link_amount(form) for form in forms) or any(p.search(form) for _name, p in guarded for form in forms)
        return None if trips or has_comp(value) else value

    return text, pay, link


def link_masker(root: Path):
    """The bundle's test for a URL or a posting key that came from a search: the text back, or None when it holds a money amount, a guarded bank
    value or the comp figure (the owner's page shows such a link as withheld). Raises `ValueError` with a fixed message when the bank cannot be read."""
    try:
        return _find_maskers(root, None)[2]
    except private_answers.PrivateAnswersError as exc:
        raise ValueError(private_answers.explain(exc)) from None  # missing or unusable: say which, symbolically
    except bank.BankError:
        raise ValueError("answer bank invalid; run jf bank check") from None  # the parser's message quotes a line


def candidate_text_masker(root: Path):
    """The bundle's masker for a candidate's company, title or location: the text back, with money as `[amount]`, a guarded bank value as
    `[withheld]` and the comp figure (any spelling) taking the whole value. A caller that must store nothing the page would alter compares the
    result with its input. Raises `ValueError` with a fixed message when the bank cannot be read."""
    try:
        return _find_maskers(root, None)[0]
    except private_answers.PrivateAnswersError as exc:
        raise ValueError(private_answers.explain(exc)) from None  # missing or unusable: say which, symbolically
    except bank.BankError:
        raise ValueError("answer bank invalid; run jf bank check") from None  # the parser's message quotes a line


def request_text_masker(root: Path):
    """A function for the owner's search request, which a web-connected run reads: money becomes `[amount]`, and a text that holds a guarded
    bank value, the comp figure (any spelling) or a grievance term becomes `[withheld]` whole. It never raises on what the text says
    and never refuses it: a refusal would tell whoever starts a search whether the bank, the comp figure or a guard term matches. Raises
    `ValueError` with a fixed message when the bank cannot be read (a fact about the workspace, not about the text)."""
    try:
        text, _pay, _link = _find_maskers(root, None)
    except private_answers.PrivateAnswersError as exc:
        raise ValueError(private_answers.explain(exc)) from None  # missing or unusable: say which, symbolically
    except bank.BankError:
        raise ValueError("answer bank invalid; run jf bank check") from None  # the parser's message quotes a line
    try:
        config = guard.load_config(root)
    except ValueError:
        raise ValueError("guard config invalid; run jf validate") from None  # the loader's message quotes the owner's own terms

    guarded = _guarded_bank_values(root)

    def holds_bank_literal(value: str) -> bool:
        return any(_mask_spans(_fold(form), guarded) for form in (value, export.redact_amounts(value)))

    def mask(value: str) -> str:
        masked = text(value)
        if holds_bank_literal(value) or guard.grievance_hits(value, config) or guard.grievance_hits(masked, config):
            return WITHHELD  # whole text: a literal masked in place would show a run which of several guesses hit
        return masked

    return mask


def _mask_find_data(bundle: dict, root: Path, config: guard.GuardConfig | None, the_bank: bank.Bank | None = None) -> dict:
    """Mask (never abort on) what a search run or an ignore reason can carry: candidate title, company, location, reason and link, the
    ignore list's text, and the links a search suggested for a job. Candidate text is cleaned again first (a hand-edited file is not trusted).
    `pay_text` is owner text like `comp_posted`: its money amounts stay, but a withheld literal or the comp figure is masked."""
    from .candidates_schema import MAX_COMPANY, MAX_LOCATION, MAX_REASON, MAX_TITLE, clean_display  # late: it imports this module

    text, pay, link = _find_maskers(root, the_bank)
    caps = {"company": MAX_COMPANY, "title": MAX_TITLE, "location": MAX_LOCATION, "reason": MAX_REASON}
    for job in bundle["jobs"]:
        suggested = job.get("apply_url_suggested")
        urls = list(job.get("urls") or [])
        job["apply_url_suggested"] = link(suggested)
        job["urls"] = [url for url in (link(u) for u in urls) if url is not None]
        job["links_withheld"] = (suggested is not None and job["apply_url_suggested"] is None) or len(job["urls"]) < len(urls)
    for run in bundle["candidates"]:
        for item in run["items"]:
            for key in ("company", "title", "location"):
                item[key] = text(clean_display(item[key], caps[key]))
            item["pay_text"] = pay(item["pay_text"])
            reason = text(clean_display(item["reason"], caps["reason"]))
            item["reason"] = None if isinstance(reason, str) and (export.COMP_REASON.search(reason) or guard.has_comp_term(reason, config)) else reason
            item["url"] = link(item["url"])
            item["source_id"] = link(item["source_id"])
            item["apply_url_suggested"] = link(item["apply_url_suggested"]) if item["apply_url_suggested"] is not None else None
    for entry in bundle["ignored"]:
        for key in ("company", "title", "reason"):
            entry[key] = text(entry[key])
    scope = bundle["search_scope"]
    for section in scope["criteria"]:
        section["heading"] = text(clean_display(section["heading"], MAX_SCOPE_TEXT))
        section["lines"] = [text(clean_display(line, MAX_SCOPE_TEXT)) for line in section["lines"]]
    for company in scope["companies"]:
        company["name"] = text(clean_display(company["name"], MAX_COMPANY))
        company["why"] = text(clean_display(company["why"], MAX_SCOPE_TEXT))
    return bundle


# ---- audit ----------------------------------------------------------------------

def _fold(text: str) -> str:
    """NFKC: full-width digits and punctuation become ASCII, so a literal cannot hide behind them."""
    return unicodedata.normalize("NFKC", text)


GROUP_SEP = "[, \u00a0\u2009\u202f'_]"  # comma, space, no-break space, thin space, narrow no-break space, apostrophe, underscore


def _number_forms(digits: str) -> list[str]:
    """Regex alternatives for one whole number as written: plain, western grouping, Indian grouping, and `100k`."""
    n = int(digits)
    forms = [re.escape(digits)]
    western = f"{n:,}".split(",")
    if len(western) > 1:
        forms.append(GROUP_SEP.join(re.escape(part) for part in western))
    head, tail = f"{n}"[:-3], f"{n}"[-3:]
    if len(f"{n}") > 3:
        pairs = [head[max(0, i - 2):i] for i in range(len(head), 0, -2)][::-1]
        forms.append(GROUP_SEP.join([*(re.escape(p) for p in pairs), re.escape(tail)]))
    return forms


# A comma-grouped number ("1,250,000") is one number: a literal never matches the tail or head of it. At the start the
# match may not follow a digit, nor exactly one further group ("1,|250,000", "12,|100,000": it would be 1,250,000);
# two or more further groups ("200,000,|250,000") read as a range typed without a space and still match. At the end it
# may not be followed by a further group ("100,000|,000"); decimals ("100,000.000") and cents still match. Only comma
# grouping is recognised: dot grouping ("1.250.000", "250.000") is not (follow-ups section 2). The plain form (100000)
# only needs the digit boundaries: "90000,100000" is a list.
GROUPED_START = r"(?<!\d)(?<!(?<![\d,])\d,)(?<!(?<![\d,])\d{2},)(?<!(?<![\d,])\d{3},)"
GROUPED_END = r"(?!\d)(?!,\d{3}(?!\d))"


def _literal_patterns(text: str) -> list[re.Pattern]:
    """Patterns for one guarded literal, matched on NFKC-folded text.

    A number is matched however it is written (1,000s separators, Indian grouping, a space or thin space, and `100k`
    for an exact thousand) and never inside a longer number: not beside another digit, and a grouped form not as a
    piece of a longer grouped number. Any other text matches case-insensitively with whitespace runs collapsed, and
    only as whole tokens: no letter or digit directly before or after (`Male` is not in `Female`, but is in
    `gender_male`), checked on each side where the literal itself starts or ends with a letter; a digit end checks
    for digits only.
    """
    literal = _fold(text.strip())
    if literal.isdigit():
        plain, *grouped = _number_forms(literal)
        # Leading zeros (`0100000`) are the same number to a reader, so they never hide a literal.
        patterns = [re.compile(rf"(?<!\d)0*{plain}(?!\d)")]
        if grouped:
            patterns.append(re.compile(rf"{GROUPED_START}0*(?:{'|'.join(grouped)}){GROUPED_END}"))
        n = int(literal)
        if n >= 1000 and n % 1000 == 0:
            patterns.append(re.compile(rf"(?<![\w]){n // 1000}[kK](?![\w])"))
        return patterns
    words = [re.escape(word) for word in literal.split()]
    return [re.compile(rf"{_edge(literal[:1], before=True)}{r'\s+'.join(words)}{_edge(literal[-1:], before=False)}", re.IGNORECASE)]


def _edge(char: str, *, before: bool) -> str:
    """The boundary for one end of a text literal: a letter end may not touch a letter or digit (`_` and other
    punctuation count as separators, so `gender_male` still hits); a digit end may not touch another digit only
    (`2020USD` still hits); a punctuation end needs no boundary."""
    if char.isdigit():
        return r"(?<!\d)" if before else r"(?!\d)"
    if char.isalpha():
        return r"(?<![^\W_])" if before else r"(?![^\W_])"
    return ""


def _guarded_bank_values(root: Path, comp_only: bool = False, the_bank: bank.Bank | None = None) -> list[tuple[str, re.Pattern]]:
    """(bank key, pattern) for every literal the bundle must not carry: comp entries, and long withheld-policy values
    (`comp_only` keeps just the comp entries). `the_bank` stands in for the bank on disk (the audit of a pending edit); it
    already carries the private comp value (`bank.with_private`)."""
    guarded = []
    for entry in (the_bank if the_bank is not None else _load_bank(root)).entries:
        text = "" if entry.value is None else str(entry.value).strip()
        if not text:
            continue
        withheld = not comp_only and entry.policy in bank.WITHHELD_POLICIES and len(text) >= MIN_WITHHELD_LITERAL
        if entry.comp or withheld:
            guarded += [(entry.key, pattern) for pattern in _literal_patterns(text)]
    return guarded


_KILO = r"(?:k(?:usd|eur|gbp|cad)?|thousand|grand)"
_MEGA = r"(?:m|mm|mn|million)"
# Characters that print as nothing or glue digits together without changing how a reader sees the number: Unicode format
# characters (category Cf: zero-width space and joiners, soft hyphen, marks, word joiner, BOM, tag characters) plus the
# combining grapheme joiner and the variation selectors.
_INVISIBLE_MARKS = re.compile("[\u034f\u180b-\u180d\ufe00-\ufe0f]")
_OH_RUN = re.compile(r"(?<![A-Za-z])(?=[0-9Oo,.'_ ]*\d)[0-9Oo][0-9Oo,.'_]*(?![A-Za-z])|(?<![A-Za-z])(?=[Oo]+[,.'_]?[0-9])[Oo]+")


def comp_fold(text: str) -> str:
    """The text as a reader sees its digits: NFKC, invisible characters removed, any script's decimal digits as 0-9, and
    typographic apostrophes as `'`. Used by the draft comp scan only."""
    seen = unicodedata.normalize("NFKC", text)
    seen = "".join(char for char in seen if unicodedata.category(char) != "Cf")
    seen = _INVISIBLE_MARKS.sub("", seen)
    seen = "".join(str(unicodedata.decimal(char)) if char.isdecimal() and not char.isascii() else char for char in seen)
    return seen.replace("\u2019", "'").replace("\u02bc", "'")


def comp_letter_o_form(text: str) -> str:
    """`1OO,OOO` read with the letter O as zero, in runs that look like a number only. A second form to scan, never a replacement."""
    return _OH_RUN.sub(lambda match: match.group().replace("O", "0").replace("o", "0"), text)


def _scientific_forms(n: int) -> list[str]:
    """`1e5`, `1.0e5`, `10e4`, `100e3`, `0.1e6`: every mantissa and exponent that spells n."""
    forms = []
    for exponent in range(0, 13):
        mantissa = format(Decimal(n).scaleb(-exponent).normalize(), "f")
        if "." in mantissa:
            whole, fraction = mantissa.split(".")
            lead = r"0?" if whole == "0" else re.escape(whole)
            forms.append(rf"{lead}\.{fraction}0*e\+?{exponent}")
        else:
            forms.append(rf"{mantissa}(?:\.0*)?e\+?{exponent}")
    return forms


def _comp_extra_patterns(text: str) -> list[re.Pattern]:
    """Spellings only the outbound-draft comp scan recognises (the masking keeps comma grouping only; follow-ups section 2):
    dot grouping (`250.000`, `1.250.000`), `250 k`, `250 thousand`, `250 kUSD`, `250 grand`, millions (`0.25M`, `.25 m`,
    `0.25 million`) and scientific notation (`2.5e5`). An all-digit literal only. Runs on `comp_fold`ed text."""
    literal = comp_fold(text.strip())
    if not literal.isdigit() or int(literal) < 1000:
        return []
    n = int(literal)
    dotted = ".".join(f"{n:,}".split(","))
    patterns = [re.compile(rf"(?<!\d)(?<!\d\.){re.escape(dotted)}(?!\d)(?!\.\d{{3}}(?!\d))")]
    patterns += [re.compile(rf"(?<![\w.]){form}(?![\w])", re.IGNORECASE) for form in _scientific_forms(n)]
    if n % 1000 == 0:
        patterns.append(re.compile(rf"(?<![\w.,']){n // 1000}(?:\.0+)?\s?{_KILO}(?![a-z])", re.IGNORECASE))
        whole, _, fraction = f"{n / 1_000_000:.6f}".rstrip("0").partition(".")
        leading = r"0?" if whole == "0" else re.escape(whole)
        tail = rf"\.{fraction}0*" if fraction else r"(?:\.0*)?"
        patterns.append(re.compile(rf"(?<![\w.]){leading}{tail}\s?{_MEGA}(?![a-z])", re.IGNORECASE))
    return patterns


def comp_literal_matcher(root: Path, the_bank: bank.Bank | None = None):
    """A predicate for outbound drafts: does this text carry any `comp: true` bank value, written however the masking
    recognises it (plain, grouped, `100k`) or the extra draft spellings above, with invisible characters, other scripts'
    digits and a letter O for zero seen through? The value itself never leaves this function.
    No bank means nothing to match; callers that must fail closed check that the bank file exists first. A comp entry with
    no value anywhere (tracked or private) raises PrivateAnswersMissing, unless `the_bank` (already merged) is passed.
    """
    the_bank = the_bank if the_bank is not None else _load_bank(Path(root))
    guarded = _guarded_bank_values(Path(root), comp_only=True, the_bank=the_bank)
    extras = [pattern for entry in the_bank.entries if entry.comp and str(entry.value or "").strip()
              for pattern in _comp_extra_patterns(str(entry.value))]
    patterns = [pattern for _name, pattern in guarded] + extras

    def has_comp(text: str) -> bool:
        seen = comp_fold(text)
        forms = {seen, _fold(text), comp_letter_o_form(seen)}
        return any(pattern.search(form) for form in forms for pattern in patterns)

    return has_comp


def audit_probe(root: Path):
    """A predicate for untrusted text bound for a job field or a URL that a bundle carries: would `assert_clean` abort on it?

    True for a money amount, a guarded bank value (comp or withheld, as the audit matches it) or a comp figure in any spelling
    the draft scan knows, as written or NFKC-folded. Built once, tested many times; the value never leaves this function.
    """
    guarded = _guarded_bank_values(Path(root))
    comp_literal = comp_literal_matcher(root)

    def trips(text: str) -> bool:
        forms = {text, _fold(text)}
        if any(guard.money_amounts(form) for form in forms):
            return True
        return any(pattern.search(form) for _name, pattern in guarded for form in forms) or comp_literal(text)

    return trips


def _scan_texts(value) -> list[str]:
    """Strings the literal scan tests for a node: the text itself, or a number as written and as an integer."""
    if isinstance(value, str):
        return [value]
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        texts = [str(value)]
        if isinstance(value, float) and value.is_integer():
            texts.append(str(int(value)))
        return texts
    return []


def _correspondence_paths(bundle: dict) -> set[str]:
    """Paths of message bodies and subjects on the known human channels; ats-form and unknown channels stay scanned."""
    paths = set()
    for ji, job in enumerate(bundle.get("jobs") or []):
        for mi, message in enumerate(job.get("messages") or []):
            if isinstance(message, dict) and message.get("channel") in HUMAN_CHANNELS:
                paths |= {f"{ROOT}.jobs[{ji}].messages[{mi}].body", f"{ROOT}.jobs[{ji}].messages[{mi}].subject"}
    return paths


def _history_vocabulary_paths(ji: int, job: dict) -> set[str]:
    """A history row's kind, via, from and to are words from the tracker's vocabulary; its note and action are text."""
    paths: set[str] = set()
    for hi, row in enumerate(job.get("history") or []):
        if not isinstance(row, dict):
            continue
        base = f"{ROOT}.jobs[{ji}].history[{hi}]"
        for key, allowed in (("kind", history.HISTORY_KINDS), ("via", history.HISTORY_VIAS), ("from", model.STATUS_VALUES), ("to", model.STATUS_VALUES)):
            if row.get(key) in allowed:
                paths.add(f"{base}.{key}")
    return paths


def _vocabulary_paths(bundle: dict, bank_keys: frozenset[str]) -> set[str]:
    """Paths whose value is a word from the tracker's own vocabulary, not an answer: a status, a channel, a direction, a
    canonical key, a human message's file name and the bank listing's key, question and label regexes. They match ordinary withheld
    answers ("Applied", "Email"), so only comp literals are audited there. A value outside the vocabulary stays fully scanned."""
    paths: set[str] = set()
    for ji, job in enumerate(bundle.get("jobs") or []):
        if job.get("status") in model.STATUS_VALUES:
            paths.add(f"{ROOT}.jobs[{ji}].status")
        paths |= _history_vocabulary_paths(ji, job)
        for fi, row in enumerate(job.get("fields") or []):
            if isinstance(row, dict) and row.get("canonical_key") in bank_keys:
                paths.add(f"{ROOT}.jobs[{ji}].fields[{fi}].canonical_key")
        for mi, message in enumerate(job.get("messages") or []):
            if not isinstance(message, dict):
                continue
            base = f"{ROOT}.jobs[{ji}].messages[{mi}]"
            if message.get("channel") in model.CHANNELS:
                paths.add(f"{base}.channel")
            if message.get("channel") in HUMAN_CHANNELS and MESSAGE_FILE_SHAPE.match(str(message.get("file"))):
                paths.add(f"{base}.file")
    for ci, contact in enumerate(bundle.get("contacts") or []):
        if isinstance(contact, dict) and contact.get("channel") in model.CHANNELS:
            paths.add(f"{ROOT}.contacts[{ci}].channel")
    for bi, row in enumerate(bundle.get("bank") or []):
        paths |= {f"{ROOT}.bank[{bi}].key", f"{ROOT}.bank[{bi}].question"}
        paths |= {f"{ROOT}.bank[{bi}].labels[{li}]" for li in range(len(row.get("labels") or []))}
    return paths


def _key_problem(where: str, key: str) -> bool:
    if not export.FORBIDDEN_KEY.match(key):
        return False
    return not (key == "comp_posted" or BANK_COMP_FLAG_PATH.match(where))


def comp_literal_patterns(root: Path) -> list[re.Pattern]:
    """The patterns of every `comp: true` entry's value, for callers that test many texts."""
    return [pattern for _name, pattern in _guarded_bank_values(root, comp_only=True)]


def holds_comp_literal(patterns: list[re.Pattern], text: str) -> bool:
    """True when `text` carries a compensation literal as written or NFKC-folded."""
    return any(pattern.search(candidate) for pattern in patterns for candidate in {text, _fold(text)})


def comp_value_not_plain(root: Path) -> bool:
    """True when a comp entry's value is not plain digits with no leading zero (the detectors need that)."""
    return bool(bank.comp_values_not_plain(_load_bank(Path(root))))


def _guarded_bank(root: Path, the_bank: bank.Bank | None = None) -> bank.Bank:
    """The bank for the pages: a hand-edited non-comp entry that holds the comp figure is a comp row (no Show button)."""
    return bank.guarded(Path(root), the_bank if the_bank is not None else _load_bank(Path(root)))


def text_would_fail_audit(root: Path, text: str) -> bool:
    """True when a bank key, label or question holding `text` would make `assert_clean` abort, or slip past it: a money
    amount or a comp literal in any spelling the draft scan knows (a superset of what the audit's own patterns see).

    `jf bank add|set` ask this before writing, because one such label takes `jf local-data`, and so every local page, down.
    """
    if any(guard.money_amounts(candidate) for candidate in {text, _fold(text)}):
        return True
    return comp_literal_matcher(root)(text)


def audit_findings(bundle: dict, root: Path, the_bank: bank.Bank | None = None) -> list[str]:
    """Every finding of the audit, each naming the path and the bank key, never the matched text.
    `the_bank` stands in for the bank on disk (the audit of a pending edit)."""
    findings: list[str] = []
    guarded = _guarded_bank_values(root, the_bank=the_bank)
    comp_only = _guarded_bank_values(root, comp_only=True, the_bank=the_bank)
    exempt = _correspondence_paths(bundle)
    vocabulary = _vocabulary_paths(bundle, frozenset(e.key for e in (the_bank if the_bank is not None else _load_bank(root)).entries))
    for where, key, value in export.nodes(bundle, ROOT):
        if key is not None and _key_problem(where, key):
            findings.append(f"{where}: forbidden key")
        if isinstance(value, str) and not OWNER_TEXT_PATH.search(where) and guard.money_amounts(value):
            findings.append(f"{where}: money amount")
        if where in exempt or LITERAL_EXEMPT_PATH.search(where):
            continue
        patterns = comp_only if where in vocabulary or ENUMS_PATH.match(where) else guarded
        texts = [folded for text in _scan_texts(value) for folded in {text, _fold(text)}]
        findings += sorted({f"{where}: answer-bank value of '{name}'" for name, pattern in patterns for text in texts if pattern.search(text)})
    return findings


def assert_clean(bundle: dict, root: Path) -> None:
    """Fail unless the bundle is free of comp keys, stray money amounts and the bank's guarded literal values.

    Findings name the path and the bank key, never the matched text.
    """
    findings = audit_findings(bundle, root)
    if findings:
        raise LocalDataError("local-data audit failed, nothing printed:\n" + "\n".join(findings))


_INDEX = re.compile(r"\[\d+\]")
_PATH_NOUN = {"jobs": "a job", "contacts": "a contact", "bank": "a bank entry"}


def path_class(finding: str) -> str:
    """`bundle.jobs[3].location: answer-bank value of 'x'` -> `a job's location`: the kind of place, never an index or text."""
    where = _INDEX.sub("", finding.split(":", 1)[0])
    parts = [part for part in where.split(".") if part and part != ROOT]
    if not parts:
        return "the tracker data"
    noun = _PATH_NOUN.get(parts[0], parts[0])
    return f"{noun}'s {' '.join(parts[1:])}" if len(parts) > 1 else noun


def new_audit_findings(root: Path, candidate: bank.Bank) -> list[str]:
    """The audit's findings with `candidate` as the bank that the audit does not already report with the bank on disk.

    One bundle per bank, the real audit over each, so what it refuses is what `jf local-data` would abort on.
    A tracker that already fails the audit does not block an edit that adds nothing new.
    """
    root = Path(root)
    candidate = bank.with_private(candidate)  # the candidate is built from tracked text; the audit must still see the figure
    now = set(audit_findings(build(root, "audit"), root))
    return [finding for finding in audit_findings(build(root, "audit", candidate), root, candidate) if finding not in now]
