"""Candidate items: the vocabulary, the field checks that clean untrusted text, and the shape checks for `candidates.json`.

Candidate text (title, company, location, posted pay, description, reason, URL) is untrusted web or email text, and the run
that writes it may be web-connected. So the commands a run calls (`add`, `score`, `suggest-link`) give it NO signal that
depends on the answer bank, the comp figure, the guard or grievance terms, or the owner's tracked and ignored postings:

* Checks at add time are structural only and their errors depend on the input alone: types, allowlisted keys, size caps,
  URL syntax, scheme, credentials, private hosts, ports and LinkedIn. Text is cleaned (whitespace, invisible characters) and
  loses its money amounts (`export.redact_amounts`); a description or location that is too long is cut, not refused.
* Dedupe, tracked-job and ignore-list filtering happen silently: a dropped item is simply not stored, and the command prints
  only how many items it received.
* The bank, comp and guard probe (`refusal`) runs where the owner acts: `accept` refuses a candidate whose stored text or URL
  would trip an export audit, with a fixed message that names the field and nothing else; the owner can ignore it instead.
* What this does not cover: a suggested link (`suggest-link`) and a stored candidate can still hold a guarded literal.
  W5.7 must therefore MASK candidate and suggested-link text at bundle read (never abort), and `jf export` must keep
  auditing every string it writes.

Scoring: the web run reports the posted pay text and the non-pay subscores. The pay check and the final score are computed
here, with the screening floors that live as constants in the `comp` module and the weights of the `score` module; no file is
read for them, and the run never sees them. `accept` recomputes the score from the stored subscores and the job's own pay
check and never trusts a stored score, band or pay check.

No file is read or written in this module; `candidates.py` owns the files.
"""
from __future__ import annotations

import ipaddress
import json
import math
import re
import socket
import unicodedata
from datetime import date
from pathlib import Path

from . import apply_record, bank, comp, export, guard, history, localdata, model, platforms, private_answers, score, store

DIR = Path("tracker") / "candidates"
RUN_ID = re.compile(r"^\d{4}-\d{2}-\d{2}-find-[0-9a-f]{8}$")  # also a valid `JOB_REF` (local/lib/actions.ts), so the runner and the hook take it as the run's "job"
MODES = ("alerts", "boards", "free", "score", "link", "links", "page")
MAX_POSTING_FILES, MAX_MAIL_FILES = 25, 10
REQUEST_FILE, DOC_FILE, LINK_FILE, LINKS_FILE = "request.json", "candidates.json", "link.txt", "links.json"
TMP_GLOB = ".candidates-*.tmp"  # a write that died before its rename
SCRATCH_GLOBS = ("posting-*.json", "mail-*.txt", LINK_FILE, LINKS_FILE, REQUEST_FILE, TMP_GLOB)  # the model's files, the manager's request and a dead write: `finish` removes them
MAX_LINK_ITEMS, MAX_LINKS_BYTES = 10, 65_536  # a `links` run looks up at most this many results, and its links.json is at most this large
LINKS_INPUT_KEYS = frozenset({"id", "url"})  # one entry of links.json
MAX_COMPANY, MAX_TITLE, MAX_LOCATION, MAX_URL, MAX_SOURCE_ID = 120, 200, 120, 2048, 200
MAX_PAY, MAX_DESCRIPTION, MAX_REASON, MAX_TEXT = 200, 20000, 200, 500
MAX_PAYLOAD_BYTES, MAX_LINK_BYTES, MAX_ITEMS_PER_CALL, MAX_ITEMS_PER_RUN = 2_000_000, 4096, 100, 500
# candidates.json: the largest document jf reads, and the largest it writes (descriptions give way before it; room is left for the scores a score
# run adds). local/lib/runner-find.ts repeats the read cap, with a drift test.
MAX_DOC_READ_BYTES, MAX_DOC_WRITE_BYTES = 8_000_000, 6_000_000
ITEM_RESERVE_BYTES = 2_000  # kept free for every item slot a run has left, so late items are not squeezed out by early descriptions
ALERT_SOURCE = "linkedin-alert"  # items from a job alert email: title, company and place only
ADD_MODES = ("alerts", "boards", "free", "page")  # the run modes that bring in new items
LINK_PORTS = (None, 443)  # a suggested link is https, so no port or the https one
LINK_JOB_STATUSES = ("found", "scored", "skip", "pursue", "tailored")  # a job past these has an application link already
SUBSCORE_KEYS = ("function", "company", "title", "location", "team")
INPUT_KEYS = frozenset({"company", "title", "location", "url", "source", "source_id", "pay_text", "description", "subscores", "reason"})
ITEM_KEYS = (
    "id", "company", "title", "location", "url", "source", "source_id", "pay_text", "description", "subscores", "reason",
    "status", "job", "decided", "filtered",
)
# Other sources that found the same posting: a list of {source, source_id, url, found}. Absent on an item only one source found.
# apply_url_suggested: the company application page a link lookup found for a LinkedIn result (None or an http(s) URL); absent until one was found.
OPTIONAL_ITEM_KEYS = ("also_found", "apply_url_suggested")
SIGHTING_KEYS = frozenset({"source", "source_id", "url", "found"})
DOC_KEYS = ("run", "mode", "via", "started", "received", "items")
STATUSES = ("new", "accepted", "ignored", "merged")  # merged: another run's row holds this posting now
TITLE_FILTER = "title filter"
SCORE_INPUT_KEYS = frozenset({"id", "subscores", "pay_text", "reason"})
ITEM_ID = re.compile(r"^c[1-9]\d*$")
_LOCAL_SUFFIXES = (".localhost", ".local", ".internal", ".localdomain", ".lan", ".home.arpa")
# Public DNS names that resolve to whatever address is written in them (127.0.0.1.nip.io): a way round the private-host check. The hook has the same list.
WILDCARD_LOOPBACK = platforms.WILDCARD_LOOPBACK_DOMAINS
NOT_AN_ID = "is not a run id (expected YYYY-MM-DD-find-<8 hex>)"


# ---- field checks (messages name the key, never the value) ----

def clean_line(value, key: str, limit: int, *, required: bool = False, redact: bool = False, truncate: bool = False) -> str | None:
    """One line: invisible format characters dropped, whitespace collapsed, other control characters refused.
    Too long is an error, unless `truncate`, which cuts the text at `limit`."""
    if value is None:
        if required:
            raise ValueError(f"{key} is required")
        return None
    if not isinstance(value, str):
        raise ValueError(f"{key} must be a string")
    text = " ".join("".join(ch for ch in value if unicodedata.category(ch) != "Cf").split())
    if any(unicodedata.category(ch) == "Cc" for ch in text):
        raise ValueError(f"{key} holds a control character")
    if redact:
        text = export.redact_amounts(text)
    if not text:
        if required:
            raise ValueError(f"{key} must not be empty")
        return None
    if len(text) > limit:
        if not truncate:
            raise ValueError(f"{key} is longer than {limit} characters")
        text = text[:limit].rstrip()
    return text


def clean_display(value, limit: int):
    """Stored one-line text cleaned again for a page, where a hand-edited file is not trusted: invisible format characters (bidi
    overrides included) and control characters (NUL) dropped, every run of whitespace (newlines too) one space, cut at `limit`.
    Never raises; a value that is not text comes back as it is."""
    if not isinstance(value, str):
        return value
    kept = "".join(ch for ch in value if ch.isspace() or unicodedata.category(ch) not in ("Cf", "Cc"))
    return " ".join(kept.split())[:limit].rstrip()


def clean_body(value, key: str, limit: int) -> str:
    """Several lines: newlines kept, invisible format characters dropped, other control characters refused; cut at `limit`."""
    if value is None:
        return ""
    if not isinstance(value, str):
        raise ValueError(f"{key} must be a string")
    text = "".join(ch for ch in value.replace("\r\n", "\n").replace("\r", "\n") if unicodedata.category(ch) != "Cf").strip()
    if any(unicodedata.category(ch) == "Cc" and ch not in "\n\t" for ch in text):
        raise ValueError(f"{key} holds a control character")
    return text[:limit].rstrip()


def _private_host(host: str) -> bool:
    """True for localhost, a local-only name, or an address that is not globally routable (numeric forms like 127.1 included)."""
    name = host.rstrip(".").lower()
    if name == "localhost" or name.endswith(_LOCAL_SUFFIXES) or any(name == d or name.endswith("." + d) for d in WILDCARD_LOOPBACK):
        return True
    try:
        address = ipaddress.ip_address(name.strip("[]"))
    except ValueError:
        try:
            address = ipaddress.ip_address(socket.inet_aton(name))
        except OSError:
            return False
    mapped = getattr(address, "ipv4_mapped", None)
    return not (mapped or address).is_global


def clean_link(value, key: str, *, required: bool = True, no_money: bool = False) -> str | None:
    """An http(s) URL with a host and no credentials, on no private host, with the tracking params dropped and the rest kept.
    `no_money` also refuses pay in the URL (`export.holds_link_amount`): a check on the input alone."""
    if value is None and not required:
        return None
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{key} is required" if required else f"{key} must be a string")
    text = value.strip()
    if len(text) > MAX_URL:
        raise ValueError(f"{key} is longer than {MAX_URL} characters")
    if any(ch.isspace() or unicodedata.category(ch) in ("Cc", "Cf") for ch in text):
        raise ValueError(f"{key} must be one URL with no spaces or control characters")
    parsed = apply_record._parse_http(text)
    if parsed is None:
        raise ValueError(f"{key} must be an http(s) URL with a host and no credentials")
    if _private_host(parsed.host):
        raise ValueError(f"{key} must not point at this machine or a private network")
    if no_money and export.holds_link_amount(text):
        raise ValueError(f"{key} holds a money amount")
    return store._clean_url(text)


def clean_subscores(value, key: str = "subscores") -> dict[str, float] | None:
    if value is None:
        return None
    if not isinstance(value, dict) or set(value) != set(SUBSCORE_KEYS):
        raise ValueError(f"{key} must hold exactly {', '.join(SUBSCORE_KEYS)}")
    clean: dict[str, float] = {}
    for name in SUBSCORE_KEYS:
        number = value[name]
        if isinstance(number, bool) or not isinstance(number, (int, float)) or not math.isfinite(number) or not 0.0 <= number <= 1.0:
            raise ValueError(f"{key}.{name} must be a number from 0 to 1")
        clean[name] = float(number)
    return clean


def _comp_flag(pay_text: str | None) -> str:
    return comp.comp_flag(*comp.parse_base_range(pay_text))


def score_fields(subscores: dict | None, pay_text: str | None) -> dict:
    """The pay check from the posted pay text, and the final score and band from the subscores (same weights as `jf score`)."""
    flag = _comp_flag(pay_text)
    if subscores is None:
        return {"comp_flag": flag, "score": None, "band": None}
    result = score.combine(**subscores, comp_flag=flag)
    return {"comp_flag": flag, "score": result.score, "band": result.band}


def refusal(root: Path):
    """A predicate: would a bundle (`jf local-data`, `jf export`) abort on this text? Built once per call."""
    config = guard.load_config(root)
    try:
        probe = localdata.audit_probe(root)
    except private_answers.PrivateAnswersError as exc:
        raise ValueError(private_answers.explain(exc)) from None
    except bank.BankError:
        raise ValueError("answer bank invalid; run jf bank check") from None  # the parser's message quotes a line

    def refuses(text: str) -> bool:
        return probe(text) or bool(guard.grievance_hits(text, config)) or "private-comp" in text.lower()

    return refuses


def check_item(raw) -> dict:
    """The item fields from one posting object, or ValueError naming the first bad key. Structural only: see the module docstring."""
    if not isinstance(raw, dict):
        raise ValueError("expected an object")
    unknown = sorted(str(key)[:40] for key in raw if key not in INPUT_KEYS)
    if unknown:
        raise ValueError(f"unknown key(s): {', '.join(unknown[:5])}")
    fields = {
        "company": clean_line(raw.get("company"), "company", MAX_COMPANY, required=True, redact=True),
        "title": clean_line(raw.get("title"), "title", MAX_TITLE, required=True, redact=True),
        "location": clean_line(raw.get("location"), "location", MAX_LOCATION, redact=True, truncate=True) or "",
        "url": clean_link(raw.get("url"), "url"),
        "source": raw.get("source"),
        "source_id": clean_line(raw.get("source_id"), "source_id", MAX_SOURCE_ID, required=True),
        "pay_text": clean_line(raw.get("pay_text"), "pay_text", MAX_PAY),
        "description": clean_body(raw.get("description"), "description", MAX_DESCRIPTION),
        "subscores": clean_subscores(raw.get("subscores")),
        "reason": clean_line(raw.get("reason"), "reason", MAX_REASON, redact=True),
    }
    if fields["source"] not in model.SOURCES:
        raise ValueError(f"source must be one of {', '.join(model.SOURCES)}")
    return fields


def item_from_posting(posting: store.Posting) -> dict:
    """The `add` input for a board posting (`jf fetch-ats --candidates`): unscored, its posted pay kept as text."""
    return {
        "company": posting.company, "title": posting.title, "location": posting.location, "url": posting.url,
        "source": posting.source, "source_id": posting.source_id, "pay_text": posting.comp_posted, "description": posting.description,
    }


def dump(document: dict) -> str:
    """The text of `candidates.json`."""
    return json.dumps(document, indent=2, ensure_ascii=False) + "\n"


def _text_bytes(text: str) -> int:
    """The bytes a string takes inside the document (escapes counted, the two quote marks not)."""
    return len(json.dumps(text, ensure_ascii=False).encode("utf-8")) - 2


def _prefix_within(text: str, limit: int) -> str:
    """The longest start of `text` that takes at most `limit` bytes in the document."""
    low, high = 0, len(text)
    while low < high:
        middle = (low + high + 1) // 2
        low, high = (middle, high) if _text_bytes(text[:middle]) <= limit else (low, middle - 1)
    return text[:low].rstrip()


def fit_to_cap(document: dict, new_ids: set[str], size: int) -> tuple[dict, set[str]]:
    """Keep a document of `size` bytes (`dump(document)` as UTF-8) under `MAX_DOC_WRITE_BYTES` when items are added: `(document, dropped ids)`,
    the very same document when it already fits.

    First the descriptions of the items just added are cut, newest first, until the document leaves `ITEM_RESERVE_BYTES` for each item slot the
    run has left. If it is still over the cap (items with no description do not fit: an older jf wrote the file, or every field is at its
    longest), the newest of the new items are dropped. Nothing is refused and nothing is said: the run cannot read the file, so a cut or a
    drop tells it nothing, whereas a file jf cannot read hides every candidate of the run. Items stored earlier are never rewritten.
    """
    if not new_ids:
        return document, set()
    slots_left = max(MAX_ITEMS_PER_RUN - document["received"], 0)
    excess = size - (MAX_DOC_WRITE_BYTES - ITEM_RESERVE_BYTES * slots_left)
    if excess <= 0:
        return document, set()
    items = list(document["items"])
    for position in range(len(items) - 1, -1, -1):
        if excess <= 0:
            break
        stored = items[position]
        if stored["id"] not in new_ids or not stored["description"]:
            continue
        had = _text_bytes(stored["description"])
        kept = _prefix_within(stored["description"], max(had - excess, 0))
        items[position] = {**stored, "description": kept}
        excess -= had - _text_bytes(kept)
        size -= had - _text_bytes(kept)
    fitted = {**document, "items": items}
    if size <= MAX_DOC_WRITE_BYTES:
        return fitted, set()
    added = [position for position, stored in enumerate(items) if stored["id"] in new_ids]
    low, high = 0, len(added)  # the most new items that fit: the byte count only grows with each one kept
    while low < high:
        middle = (low + high + 1) // 2
        gone = set(added[middle:])
        trial = {**fitted, "items": [stored for position, stored in enumerate(items) if position not in gone]}
        low, high = (middle, high) if len(dump(trial).encode("utf-8")) <= MAX_DOC_WRITE_BYTES else (low, middle - 1)
    gone = set(added[low:])
    return {**fitted, "items": [stored for position, stored in enumerate(items) if position not in gone]}, {items[position]["id"] for position in gone}


def _sightings_ok(sightings) -> bool:
    def fine(row) -> bool:
        if not isinstance(row, dict) or set(row) != SIGHTING_KEYS or row["source"] not in model.SOURCES:
            return False
        if not isinstance(row["source_id"], str) or not row["source_id"].strip() or len(row["source_id"]) > MAX_SOURCE_ID:
            return False
        if not isinstance(row["url"], str) or len(row["url"]) > MAX_URL or apply_record._parse_http(row["url"]) is None:
            return False
        try:
            date.fromisoformat(row["found"])
        except (TypeError, ValueError):
            return False
        return True
    return isinstance(sightings, list) and all(fine(row) for row in sightings)


def item_errors(where: str, item) -> list[str]:
    if not isinstance(item, dict):
        return [f"{where}: expected a mapping"]
    errors = [f"{where}: unknown key(s)"] if any(key not in ITEM_KEYS and key not in OPTIONAL_ITEM_KEYS for key in item) else []
    missing = [f"{where}: {key} is missing" for key in ITEM_KEYS if key not in item]
    if missing:
        return errors + missing

    def bad(key: str, what: str) -> None:
        errors.append(f"{where}: {key} {what}")

    for key, limit in (("company", MAX_COMPANY), ("title", MAX_TITLE), ("source_id", MAX_SOURCE_ID)):
        if not isinstance(item[key], str) or not item[key].strip() or len(item[key]) > limit:
            bad(key, f"must be text of 1 to {limit} characters")
    for key, limit in (("location", MAX_LOCATION), ("description", MAX_DESCRIPTION)):
        if not isinstance(item[key], str) or len(item[key]) > limit:
            bad(key, f"must be text of at most {limit} characters")
    for key, limit in (("pay_text", MAX_PAY), ("reason", MAX_REASON)):
        if item[key] is not None and (not isinstance(item[key], str) or len(item[key]) > limit):
            bad(key, f"must be text of at most {limit} characters or empty")
    if not isinstance(item["id"], str) or not ITEM_ID.fullmatch(item["id"]):
        bad("id", "must look like c<number>")
    if not isinstance(item["url"], str) or len(item["url"]) > MAX_URL or apply_record._parse_http(item["url"]) is None:
        bad("url", "must be an http(s) URL with a host and no credentials")
    if item["source"] not in model.SOURCES:
        bad("source", f"must be one of {', '.join(model.SOURCES)}")
    suggested = item.get("apply_url_suggested")
    if suggested is not None and (not isinstance(suggested, str) or len(suggested) > MAX_URL or apply_record._parse_http(suggested) is None):
        bad("apply_url_suggested", "must be empty or an http(s) URL with a host and no credentials")
    if not _sightings_ok(item.get("also_found", [])):
        bad("also_found", f"must be a list of {', '.join(sorted(SIGHTING_KEYS))} with a known source and a date")
    try:
        clean_subscores(item["subscores"])
    except ValueError:
        bad("subscores", f"must be empty or hold exactly {', '.join(SUBSCORE_KEYS)} as numbers from 0 to 1")
    if item["status"] not in STATUSES:
        bad("status", f"must be one of {', '.join(STATUSES)}")
    elif (item["status"] == "accepted") != isinstance(item["job"], str):
        bad("job", "is set exactly when the status is accepted")
    if item["filtered"] not in (None, TITLE_FILTER):
        bad("filtered", f"must be empty or '{TITLE_FILTER}'")
    decided = item["decided"]
    if decided is not None:
        try:
            date.fromisoformat(decided)
        except (TypeError, ValueError):
            bad("decided", "must be a date written YYYY-MM-DD or empty")
    if item["status"] in STATUSES and (decided is None) != (item["status"] == "new"):
        bad("decided", "is set exactly when the item has been decided")
    return errors


def doc_errors(run: str, doc) -> list[str]:
    where = f"{DIR.as_posix()}/{run}/{DOC_FILE}"
    if not isinstance(doc, dict):
        return [f"{where}: expected a mapping"]
    errors = [f"{where}: unknown key '{str(key)[:40]}'" for key in doc if key not in DOC_KEYS]
    errors += [f"{where}: {key} is missing" for key in DOC_KEYS if key not in doc]
    if errors:
        return errors
    if doc["run"] != run:
        errors.append(f"{where}: run does not match the folder")
    if doc["mode"] not in MODES:
        errors.append(f"{where}: mode must be one of {', '.join(MODES)}")
    if doc["via"] not in history.HISTORY_VIAS:
        errors.append(f"{where}: via must be one of {', '.join(history.HISTORY_VIAS)}")
    if doc["started"] is not None and not isinstance(doc["started"], str):
        errors.append(f"{where}: started must be text or empty")
    if isinstance(doc["received"], bool) or not isinstance(doc["received"], int) or doc["received"] < 0:
        errors.append(f"{where}: received must be a whole number of at least 0")
    if not isinstance(doc["items"], list):
        return errors + [f"{where}: items must be a list"]
    seen: set = set()
    for index, item in enumerate(doc["items"]):
        errors += item_errors(f"{where}[{index}]", item)
        item_id = item.get("id") if isinstance(item, dict) else None
        if isinstance(item_id, str):
            errors += [f"{where}[{index}]: duplicate id"] if item_id in seen else []
            seen.add(item_id)
    return errors
