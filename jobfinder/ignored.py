"""The ignore list: `tracker/ignored.yaml`, postings and companies the owner does not want to see again.

An entry ignores one posting (by `source_id`, or by company and title when it has a title) or a whole company (by its
normalised name). `store.upsert_job` skips a new posting that is ignored, so later searches never bring it back; a job
that is already tracked keeps merging updates. `undo` removes an entry. Nothing here is read by
`jf local-data` or `jf export`: the reasons, titles and URLs are owner text and stay in this file until a later task
adds them to a bundle with the redaction its audits need.

Error text names the entry index and the key, never the value (the validate output reaches CI logs).
"""
from __future__ import annotations

import fcntl
import os
import re
import tempfile
from contextlib import contextmanager
from datetime import date, datetime
from pathlib import Path
from urllib.parse import urlsplit

import yaml

from . import history, model, normalize

IGNORED_PATH = Path("tracker") / "ignored.yaml"
VERSION = 1
SCOPES = ("posting", "company")
FOUND_VIA = model.SOURCES
ID_PREFIX = "i"
MAX_REASON, MAX_NAME, MAX_URL, MAX_SOURCE_ID = 300, 200, 2048, 200
DOCUMENT_KEYS = ("version", "next_id", "entries")
ENTRY_KEYS = ("id", "scope", "source_id", "company", "title", "url", "reason", "date", "found_via", "via")
_REQUIRED = ("id", "scope", "company", "reason", "date", "found_via", "via")
_OPTIONAL = ("source_id", "title", "url")
_MAX_LENGTHS = {"company": MAX_NAME, "title": MAX_NAME, "source_id": MAX_SOURCE_ID, "reason": MAX_REASON, "url": MAX_URL}
_NO_ROOT = "tracker/ignored.yaml"


def ignored_file(root: Path) -> Path:
    return root / IGNORED_PATH


def _is_date(value) -> bool:
    return isinstance(value, date) and not isinstance(value, datetime)


def _is_one_line(text: str) -> bool:
    return not any(ord(ch) < 32 or ord(ch) == 127 for ch in text)


# Legal suffixes dropped on top of `normalize.match_key`'s own (inc, llc, ltd, corp, co). Only the ignore key strips these:
# `match_key` also matches tracked jobs, and widening it would merge tracked jobs of different companies.
_EXTRA_SUFFIXES = re.compile(r"\b(corporation|incorporated|company|gmbh|plc)\b\.?")


def _company_key(name: str) -> str:
    """`Acme, Inc.`, `Acme GmbH` and `Acme` give the same key; a name with no Latin letters or digits compares by its folded text."""
    key = normalize.match_key(_EXTRA_SUFFIXES.sub("", name.lower()), "")
    if key == "x|":
        return "raw:" + " ".join(name.casefold().split())
    return key


def _posting_key(company: str, title: str) -> str:
    return f"{_company_key(company).removesuffix('|')}|{normalize.normalize_title(title)}"


def _id_number(entry_id) -> int | None:
    if isinstance(entry_id, str) and entry_id.startswith(ID_PREFIX) and entry_id[1:].isdigit() and entry_id[1:] == str(int(entry_id[1:])):
        return int(entry_id[1:])
    return None


def _url_ok(url: str) -> bool:
    try:
        parts = urlsplit(url)
    except ValueError:
        return False
    return parts.scheme in ("http", "https") and bool(parts.netloc) and not any(ch.isspace() for ch in url)


def _field_errors(where: str, entry: dict) -> list[str]:
    errors: list[str] = []
    for key in _REQUIRED + _OPTIONAL:
        value = entry.get(key)
        if key not in entry or (value is None and key in _OPTIONAL):
            continue  # a missing required key is reported by the caller
        if key == "date":
            if not _is_date(value):
                errors.append(f"{where}: date must be a date written YYYY-MM-DD")
        elif not isinstance(value, str):
            errors.append(f"{where}: {key} must be a string")
        elif key != "reason" and not value.strip():
            errors.append(f"{where}: {key} must not be empty")
        elif not _is_one_line(value):
            errors.append(f"{where}: {key} must be one line")
        elif key in _MAX_LENGTHS and len(value) > _MAX_LENGTHS[key]:
            errors.append(f"{where}: {key} is longer than {_MAX_LENGTHS[key]} characters")
    return errors


def _entry_errors(where: str, entry) -> list[str]:
    if not isinstance(entry, dict):
        return [f"{where}: expected a mapping"]
    unknown = sorted(str(key) for key in entry if key not in ENTRY_KEYS)
    errors = [f"{where}: unknown key(s): {', '.join(unknown)}"] if unknown else []
    errors += [f"{where}: {key} is missing" for key in _REQUIRED if key not in entry]
    errors += _field_errors(where, entry)
    if entry.get("id") is not None and _id_number(entry.get("id")) is None:
        errors.append(f"{where}: id must look like {ID_PREFIX}<number>")
    scope = entry.get("scope")
    if scope is not None and scope not in SCOPES:
        errors.append(f"{where}: scope must be one of {', '.join(SCOPES)}")
    if scope == "posting" and not entry.get("source_id"):
        errors.append(f"{where}: a posting entry needs a source_id")
    if scope == "company" and entry.get("source_id") is not None:
        errors.append(f"{where}: a company entry takes no source_id")
    url = entry.get("url")
    if isinstance(url, str) and _is_one_line(url) and url.strip() and not _url_ok(url):
        errors.append(f"{where}: url must be an http(s) URL")
    if isinstance(entry.get("found_via"), str) and entry["found_via"] not in FOUND_VIA:
        errors.append(f"{where}: found_via must be one of {', '.join(FOUND_VIA)}")
    if isinstance(entry.get("via"), str) and entry["via"] not in history.HISTORY_VIAS:
        errors.append(f"{where}: via must be one of {', '.join(history.HISTORY_VIAS)}")
    return errors


def _document_errors(doc) -> tuple[list[str], list]:
    if not isinstance(doc, dict):
        return [f"{_NO_ROOT}: expected a mapping with version and entries"], []
    errors = [f"{_NO_ROOT}: unknown key '{key}'" for key in sorted(str(k) for k in doc if k not in DOCUMENT_KEYS)]
    if doc.get("version") != VERSION:
        errors.append(f"{_NO_ROOT}: version must be {VERSION}")
    entries = doc.get("entries")
    if not isinstance(entries, list):
        return errors + [f"{_NO_ROOT}: entries must be a list"], []
    seen: set[str] = set()
    for index, entry in enumerate(entries):
        errors += _entry_errors(f"{_NO_ROOT}[{index}]", entry)
        entry_id = entry.get("id") if isinstance(entry, dict) else None
        if not isinstance(entry_id, str):
            continue  # reported by _entry_errors; a list or dict id is unhashable
        if entry_id in seen:
            errors.append(f"{_NO_ROOT}[{index}]: duplicate id")
        seen.add(entry_id)
    errors += _next_id_errors(doc.get("next_id"), entries)
    return errors, entries


def _next_id_errors(value, entries: list) -> list[str]:
    if value is None:
        return []
    if not isinstance(value, int) or isinstance(value, bool) or value < 1:
        return [f"{_NO_ROOT}: next_id must be a whole number of at least 1"]
    used = max((n for n in (_id_number(e.get("id")) for e in entries if isinstance(e, dict)) if n is not None), default=0)
    return [f"{_NO_ROOT}: next_id must be greater than every entry id"] if value <= used else []


def _read_document(root: Path):
    """The parsed file, or None when it is absent. A YAML syntax error becomes a ValueError that quotes nothing."""
    path = ignored_file(root)
    if not path.exists():
        return None
    try:
        return yaml.safe_load(path.read_text(encoding="utf-8"))
    except yaml.YAMLError as exc:
        raise ValueError(f"{_NO_ROOT} is not valid YAML") from exc


def validate_errors(root: Path) -> list[str]:
    """Shape problems of the file; a missing file is fine. Never quotes a value."""
    try:
        doc = _read_document(root)
    except (ValueError, OSError, UnicodeDecodeError) as exc:
        return [str(exc) if isinstance(exc, ValueError) else f"{_NO_ROOT}: cannot read file"]
    return [] if doc is None else _document_errors(doc)[0]


def _checked(root: Path) -> tuple[int, list[dict]]:
    """(next id number, entries). A missing file is empty; a malformed one raises, so an ignore is never silently lost."""
    doc = _read_document(root)
    if doc is None:
        return 1, []
    errors, entries = _document_errors(doc)
    if errors:
        raise ValueError(f"{errors[0]} (run jf validate)")
    used = max((n for n in (_id_number(e["id"]) for e in entries) if n is not None), default=0)
    return max(doc.get("next_id") or 1, used + 1), entries


def load(root: Path) -> list[dict]:
    """The entries, oldest first."""
    return _checked(root)[1]


@contextmanager
def _locked(root: Path):
    """An exclusive lock on the tracker directory for one read-modify-write, so two `jf ignore` runs never lose an entry."""
    directory = ignored_file(root).parent
    directory.mkdir(parents=True, exist_ok=True)
    fd = os.open(directory, os.O_RDONLY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)  # closing releases the lock


def _write(root: Path, entries: list[dict], next_id: int) -> None:
    path = ignored_file(root)
    document = {"version": VERSION, "next_id": next_id, "entries": entries}
    text = yaml.safe_dump(document, sort_keys=False, allow_unicode=True, width=4096)
    handle, tmp_name = tempfile.mkstemp(dir=path.parent, prefix=".ignored-", suffix=".tmp")
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as tmp:
            tmp.write(text)
        os.replace(tmp_name, path)
    except BaseException:
        Path(tmp_name).unlink(missing_ok=True)
        raise


def _clean(value: str | None, key: str, required: bool = False) -> str | None:
    if value is None or not value.strip():
        if required:
            raise ValueError(f"{key} must not be empty")
        return None
    text = value.strip()
    if not _is_one_line(text):
        raise ValueError(f"{key} must be one line")
    if len(text) > _MAX_LENGTHS[key]:
        raise ValueError(f"{key} is longer than {_MAX_LENGTHS[key]} characters")
    return text


def _repeats(existing: dict, scope: str, company: str, source_id: str | None) -> bool:
    if existing["scope"] != scope:
        return False
    if scope == "posting":
        return existing.get("source_id") == source_id
    return _company_key(existing["company"]) == _company_key(company)


def add_entry(
    root: Path, *, scope: str, company: str, title: str | None = None, url: str | None = None,
    source_id: str | None = None, reason: str, found_via: str, today: date,
) -> dict:
    """Add one entry and return it. The reason is stored as typed (one line, at most 300); a repeat of an active entry raises.

    Ids only go up: `next_id` in the file is kept past every id ever issued, so an undone id is never reused.
    """
    if scope not in SCOPES:
        raise ValueError(f"scope must be one of {', '.join(SCOPES)}")
    if found_via not in FOUND_VIA:
        raise ValueError(f"found_via must be one of {', '.join(FOUND_VIA)}")
    company_text = _clean(company, "company", required=True)
    source = _clean(source_id, "source_id")
    if scope == "posting" and source is None:
        raise ValueError("a posting entry needs a source_id")
    if scope == "company" and source is not None:
        raise ValueError("a company entry takes no source_id")
    link = _clean(url, "url")
    if link is not None and not _url_ok(link):
        raise ValueError("url must be an http(s) URL")
    why = _clean(reason, "reason") or ""
    with _locked(root):
        next_id, entries = _checked(root)
        for existing in entries:
            if _repeats(existing, scope, company_text, source):
                raise ValueError(f"already ignored as {existing['id']}")
        fresh = {
            "id": f"{ID_PREFIX}{next_id}", "scope": scope, "source_id": source, "company": company_text,
            "title": _clean(title, "title"), "url": link, "reason": why, "date": today, "found_via": found_via,
            "via": history.current_via(),
        }
        entry = {key: value for key, value in fresh.items() if value is not None}
        _write(root, [*entries, entry], next_id + 1)
    return entry


def undo(root: Path, entry_id: str) -> dict:
    """Remove one entry by id and return it. The id stays used."""
    with _locked(root):
        next_id, entries = _checked(root)
        found = next((e for e in entries if e["id"] == entry_id), None)
        if found is None:
            raise ValueError(f"no ignore entry {entry_id!r}")
        _write(root, [e for e in entries if e is not found], next_id)
    return found


def _matches(entry: dict, posting) -> bool:
    if entry["scope"] == "company":
        return _company_key(entry["company"]) == _company_key(posting.company)
    if entry["source_id"] == posting.source_id:
        return True
    title = entry.get("title")  # the same posting seen through another source
    return bool(title and normalize.normalize_title(title) and _posting_key(entry["company"], title) == _posting_key(posting.company, posting.title))


def is_ignored(root: Path, posting, entries: list[dict] | None = None) -> bool:
    """True when an entry ignores this posting: its `source_id`, its company and title (the posting seen through another
    source), or its company (legal suffixes and punctuation do not matter). Pass `entries` (from `load`) to read the file once per run."""
    return any(_matches(entry, posting) for entry in (load(root) if entries is None else entries))
