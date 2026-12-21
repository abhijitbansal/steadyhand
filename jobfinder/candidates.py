"""Candidate runs: postings a search run found, held in `tracker/candidates/<run>/candidates.json` until the owner decides.

A run is one search (an alerts sweep, a board fetch, a web search, a scoring pass, a link search). The manager mints it with
`new_run`, which is the only writer of `request.json`; the run adds items with `add`; the owner then accepts an item into the
tracker (`accept`) or puts it on the ignore list (`ignore`). Nothing here writes under `tracker/jobs/` except `accept` and
`suggest_link`, and both go through `store`.

The item vocabulary, the cleaning of untrusted text and the shape checks live in `candidates_schema.py`; the commands in
`candidates_cli.py`. This module owns the files: every read is size-capped and refuses a link, every write is atomic and
under a lock on the run folder.
"""
from __future__ import annotations

import fcntl
import hashlib
import json
import os
import re
import secrets
import stat
import sys
import tempfile
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, datetime, timezone
from functools import lru_cache
from pathlib import Path

from . import apply_record, history, ignored, localdata, normalize, platforms, private_answers, score, store, validate
from .candidates_schema import (  # noqa: F401  (ITEM_KEYS, MAX_MAIL_FILES, MAX_POSTING_FILES and item_from_posting are this module's interface)
    ADD_MODES, ALERT_SOURCE, DIR, DOC_FILE, ITEM_ID, ITEM_KEYS, LINK_FILE, LINK_JOB_STATUSES, LINK_PORTS, MAX_ITEMS_PER_CALL, MAX_ITEMS_PER_RUN,
    LINKS_FILE, LINKS_INPUT_KEYS, MAX_LINK_ITEMS, MAX_LINKS_BYTES,
    MAX_COMPANY, MAX_DESCRIPTION, MAX_DOC_READ_BYTES, MAX_DOC_WRITE_BYTES, MAX_LINK_BYTES, MAX_LOCATION, MAX_MAIL_FILES, MAX_PAY, MAX_PAYLOAD_BYTES, MAX_POSTING_FILES, MAX_REASON, MAX_TEXT,
    MAX_SOURCE_ID, MAX_TITLE, MODES, NOT_AN_ID,
    REQUEST_FILE, RUN_ID, SCORE_INPUT_KEYS, SCRATCH_GLOBS, TITLE_FILTER, check_item, clean_body, clean_line, clean_link, clean_subscores,
    doc_errors, dump, fit_to_cap, item_from_posting, refusal, score_fields,
)
from . import filters
from .filters import is_target


# ---- files ----

def _run_dir(root: Path, run) -> Path:
    if not isinstance(run, str) or not RUN_ID.fullmatch(run):
        raise ValueError(f"run {NOT_AN_ID}")
    return Path(root) / DIR / run


def _read_small(path: Path, limit: int, label: str) -> str:
    """UTF-8 text of a regular file of at most `limit` bytes. A symlink, a missing file or a big one is refused and never quoted."""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except OSError:
        raise ValueError(f"{label} cannot be read (missing, a link or not a file)") from None
    with os.fdopen(fd, "rb") as handle:
        if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
            raise ValueError(f"{label} cannot be read (missing, a link or not a file)")
        data = handle.read(limit + 1)
    if len(data) > limit:
        raise ValueError(f"{label} is larger than {limit} bytes")
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        raise ValueError(f"{label} is not UTF-8 text") from None


def read_payload(source: str, label: str = "payload") -> object:
    """The JSON a run hands to `add` or `score`: a file path, or `-` for stdin. Size-capped; a parse error quotes nothing."""
    text = sys.stdin.read(MAX_PAYLOAD_BYTES + 1) if source == "-" else _read_small(Path(source), MAX_PAYLOAD_BYTES, label)
    if len(text) > MAX_PAYLOAD_BYTES:
        raise ValueError(f"{label} is larger than {MAX_PAYLOAD_BYTES} bytes")
    try:
        return json.loads(text)
    except ValueError:
        raise ValueError(f"{label} is not valid JSON") from None


def _write_text(path: Path, text: str) -> None:
    handle, tmp_name = tempfile.mkstemp(dir=path.parent, prefix=".candidates-", suffix=".tmp")
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as tmp:
            tmp.write(text)
        os.replace(tmp_name, path)
    except BaseException:
        Path(tmp_name).unlink(missing_ok=True)
        raise


def _write_json(path: Path, document: dict) -> None:
    _write_text(path, dump(document))


@contextmanager
def _locked(run_dir: Path, *, shared: bool = False):
    """A lock on the run folder: exclusive for one read-modify-write (the manager and a run can both write), shared for a read.
    Never hold one while asking for another on a different run: a reader takes its lock alone and lets go."""
    if not run_dir.is_dir():
        raise ValueError("no such run")
    fd = os.open(run_dir, os.O_RDONLY)
    try:
        fcntl.flock(fd, fcntl.LOCK_SH if shared else fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)


def _read_request(run_dir: Path) -> dict:
    if not run_dir.is_dir():
        raise ValueError("no such run")
    try:
        request = json.loads(_read_small(run_dir / REQUEST_FILE, MAX_PAYLOAD_BYTES, REQUEST_FILE))
    except ValueError as exc:
        if "cannot be read" in str(exc):
            raise ValueError("no such run") from None
        raise ValueError(f"{REQUEST_FILE} is not valid JSON") from None
    if not isinstance(request, dict) or request.get("mode") not in MODES or request.get("via") not in history.HISTORY_VIAS:
        raise ValueError(f"{REQUEST_FILE} is malformed")
    if request["mode"] in ("score", "links") and not (isinstance(request.get("target_run"), str) and RUN_ID.fullmatch(request["target_run"])):
        raise ValueError(f"{REQUEST_FILE} is malformed")
    if request["mode"] == "links" and not (isinstance(request.get("items"), list) and all(isinstance(row, dict) and isinstance(row.get("id"), str) for row in request["items"])):
        raise ValueError(f"{REQUEST_FILE} is malformed")
    return request


def _load(run_dir: Path) -> dict:
    """The run's document; a run that has only a request starts empty. A damaged file raises (a write must never lose items)."""
    try:
        text = _read_small(run_dir / DOC_FILE, MAX_DOC_READ_BYTES, DOC_FILE)
    except ValueError as exc:
        if "cannot be read" not in str(exc):
            raise
        request = _read_request(run_dir)
        return {"run": run_dir.name, "mode": request["mode"], "via": request["via"], "started": request.get("started"), "received": 0, "items": []}
    try:
        doc = json.loads(text)
    except ValueError:
        raise ValueError(f"{DIR.as_posix()}/{run_dir.name}/{DOC_FILE} is not valid JSON") from None
    problems = doc_errors(run_dir.name, doc)
    if problems:
        raise ValueError(f"{problems[0]} (run jf validate)")
    return doc


def _read_run(run_dir: Path) -> dict:
    """`_load` under a shared lock."""
    with _locked(run_dir, shared=True):
        return _load(run_dir)


def require_run(root: Path, run, mode: str | None = None) -> None:
    """Raise unless the run exists (its request or its document is there); with `mode`, unless it is a run of that mode."""
    run_dir = _run_dir(root, run)
    if not (run_dir / DOC_FILE).exists():
        _read_request(run_dir)
    if mode is not None and _read_run(run_dir)["mode"] != mode:
        raise ValueError(f"fetch-ats --candidates needs a {mode} run")


def _runs(root: Path) -> list[str]:
    base = Path(root) / DIR
    return sorted((p.name for p in base.iterdir() if p.is_dir() and RUN_ID.fullmatch(p.name)), reverse=True) if base.is_dir() else []


def _open_page_run(root: Path, today: date) -> str | None:
    """The page run of this day that can still take an item, newest first. "Add this page as a job" puts every page of a day in one run,
    so a click does not mint a folder of its own. A run that cannot be read is skipped (`jf validate` reports it)."""
    for name in _runs(root):
        if not name.startswith(f"{today.isoformat()}-"):
            continue
        try:
            doc = _read_run(_run_dir(Path(root), name))
        except ValueError:
            continue
        if doc["mode"] == "page" and doc["received"] < MAX_ITEMS_PER_RUN:
            return name
    return None


def new_run(
    root: Path, mode: str, via: str, today: date, *, text: str | None = None, job_ref: str | None = None, target_run: str | None = None,
) -> str:
    """Mint `<today>-find-<8 hex>`, create its folder and write `request.json`; returns the run id.

    A `link` run records the job it was started for (the only job `suggest_link` serves). A `score` run records the run whose
    items it scores (`target_run`: an alerts, boards, free or page run). A `links` run records an alerts run's LinkedIn results that still need
    an application link (`linkable_items`, at most MAX_LINK_ITEMS) in its own request: five fields each, so it never reads the target's file."""
    if mode not in MODES:
        raise ValueError(f"mode must be one of {', '.join(MODES)}")
    if via not in history.LIVE_VIAS:
        raise ValueError(f"via must be one of {', '.join(history.LIVE_VIAS)}")
    cleaned = clean_line(text, "text", MAX_TEXT, redact=True)
    if cleaned is not None and mode == "free":
        cleaned = localdata.request_text_masker(root)(cleaned)  # before anything is written; masked, never refused
    if mode == "free" and cleaned is None:
        raise ValueError("free mode needs a request text")
    if mode != "free" and cleaned is not None:
        raise ValueError("a request text goes with free mode only")
    request: dict = {"mode": mode, "text": cleaned, "via": via, "started": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    if mode == "link":
        if not job_ref:
            raise ValueError("link mode needs a job")
        job_dir = store.resolve_job(root, job_ref)
        meta = store.read_job(job_dir).meta
        request.update(job=job_dir.name, company=meta.get("company"), title=meta.get("title"))
    elif job_ref:
        raise ValueError("a job only goes with link mode")
    if mode == "page":
        open_run = _open_page_run(root, today)
        if open_run is not None:
            return open_run
    if mode == "score":
        if not target_run:
            raise ValueError("score mode needs a target run")
        if _read_run(_run_dir(root, target_run))["mode"] not in ADD_MODES:
            raise ValueError(f"the target run must be a {', '.join(ADD_MODES)} run")
        request["target_run"] = target_run
    elif mode == "links":
        if not target_run:
            raise ValueError("links mode needs a target run")
        target_doc = _read_run(_run_dir(root, target_run))
        if target_doc["mode"] != "alerts":
            raise ValueError("the target run must be an alerts run")
        rows = linkable_items(target_doc)
        if not rows:
            raise ValueError("nothing to look up: no result of that run needs an application link")
        request["target_run"] = target_run
        mask = localdata.candidate_text_masker(root)  # the text a web-connected run reads is masked the way `jf local-data` masks a candidate's
        request["items"] = [
            {"id": row["id"], "company": mask(row["company"]), "title": mask(row["title"]), "location": mask(row["location"]), "linkedin_id": row["source_id"].split(":", 1)[1]}
            for row in rows
        ]
    elif target_run:
        raise ValueError("only score and links mode take a target run")
    base = Path(root) / DIR
    base.mkdir(parents=True, exist_ok=True)
    while True:
        run = f"{today.isoformat()}-find-{secrets.token_hex(4)}"
        try:
            (base / run).mkdir()
            break
        except FileExistsError:
            continue
    _write_json(base / run / REQUEST_FILE, request)
    return run


# ---- add ----

def _tracked(root: Path) -> tuple[set[str], set[str]]:
    """(source ids, company-and-title keys) of every tracked job: the two ways `store.find_job` matches one."""
    ids: set[str] = set()
    keys: set[str] = set()
    for _path, doc in store.load_jobs(root):
        ids.update(s for s in doc.meta.get("source_ids") or [] if isinstance(s, str))
        keys.add(normalize.match_key(doc.meta.get("company") or "", doc.meta.get("title") or ""))
    return ids, keys


def _sighting(item: dict, found: str) -> dict:
    return {"source": item["source"], "source_id": item["source_id"], "url": item["url"], "found": found}


def _absorb(kept: dict, other: dict, found: str, room, *, trusted: bool = False) -> None:
    """Record on `kept` that `other` is the same posting: its source (once per source id), and the text `kept` lacks if it fits in `room()`
    bytes. Pay, scores and a reason come over only when `trusted`, for rows already in the tracker's own files: they decide a row's score
    and band, and a new item from a web run does not get to set those on another row."""
    known = {kept["source_id"], *(s["source_id"] for s in kept.get("also_found", []))}
    new = [_sighting(other, found)] if other["source_id"] not in known else []
    new += [s for s in other.get("also_found", []) if s["source_id"] not in known and s["source_id"] != other["source_id"]]
    if new:
        kept["also_found"] = [*kept.get("also_found", []), *new]
    if not kept.get("description") and other.get("description") and len(other["description"].encode("utf-8")) * 2 < room():
        kept["description"] = other["description"]
    if trusted:
        if not kept.get("pay_text") and other.get("pay_text"):
            kept["pay_text"] = other["pay_text"]
        if kept.get("subscores") is None and other.get("subscores") is not None:
            kept["subscores"], kept["reason"] = other["subscores"], other.get("reason")
        if kept.get("apply_url_suggested") is None and other.get("apply_url_suggested") is not None:
            kept["apply_url_suggested"] = other["apply_url_suggested"]


@lru_cache(maxsize=4096)
def _key(company: str, title: str) -> str:
    return normalize.match_key(company, title)


@lru_cache(maxsize=4096)
def _kept_by_filters(title: str, location: str, rules: filters.FilterRules) -> bool:
    return is_target(title, location, rules)


def _same_posting(row: dict, other: dict, rules: filters.FilterRules) -> bool:
    """The same source id, or the same company and title from a source the row has not got. Two ids from one source stay two rows: a
    board or an alert lists separate requisitions (one per city, say) under one title."""
    sources = {row["source"], *(s["source"] for s in row.get("also_found", []))}
    ids = {row["source_id"], *(s["source_id"] for s in row.get("also_found", []))}
    if other["source_id"] in ids:
        return True
    if other["source"] in sources or row.get("filtered") is not None or not _kept_by_filters(other["title"], other["location"], rules):
        return False  # a row the filters dropped must not swallow a posting they keep
    return _key(row["company"], row["title"]) == _key(other["company"], other["title"])


def _pending_elsewhere(root: Path, run: str) -> list[tuple[str, dict]]:
    """(run, item) for each undecided item of the other runs. A damaged run is skipped here; `jf validate` reports it."""
    rows: list[tuple[str, dict]] = []
    for other in _runs(root):
        if other == run:
            continue
        try:
            doc = _read_run(Path(root) / DIR / other)
        except ValueError:
            continue
        rows.extend((other, row) for row in doc["items"] if row["status"] == "new")
    return rows


def _room(doc: dict) -> int:
    return MAX_DOC_WRITE_BYTES - len(dump(doc).encode("utf-8"))


def _absorb_elsewhere(root: Path, run: str, rows: list[tuple[str, dict]], rules: filters.FilterRules, *, trusted: bool = False) -> set[str]:
    """Add sightings, as (found day, item), to one other run's rows under its own lock; returns the source ids it placed. A row decided
    since the view was read is left alone. The other run going away or being damaged since then is not this run's business to hear."""
    placed: set[str] = set()
    try:
        run_dir = _run_dir(root, run)
        with _locked(run_dir):
            doc = _load(run_dir)
            for found, other in rows:
                kept = next((i for i in doc["items"] if i["status"] == "new" and _same_posting(i, other, rules)), None)
                if kept is not None:
                    _absorb(kept, other, found, lambda: _room(doc), trusted=trusted)
                    placed.add(other["source_id"])
            _write_text(run_dir / DOC_FILE, dump(doc))
    except (ValueError, OSError):
        return set()
    return placed


def merge_duplicates(root: Path, today: date) -> int:
    """Fold undecided rows of the same posting (same source id, or the same company and title from another source) into the oldest run's
    row, and return how many rows were folded. A second call finds nothing. A row is marked only after its kept row holds its source,
    and only if it is still undecided."""
    root = Path(root)
    rules = filters.load_rules(root)
    keepers: list[tuple[str, dict]] = []
    folds: list[tuple[str, dict, str]] = []
    docs = []
    for run in _runs(root):
        try:
            docs.append((run, _read_run(root / DIR / run)))
        except ValueError:
            continue  # `jf validate` reports it
    for run, doc in sorted(docs, key=lambda pair: (pair[1]["started"] or "", pair[0])):  # the oldest first: same-day ids sort by chance
        for row in doc["items"]:
            if row["status"] != "new":
                continue
            hit = next((keeper for keeper in keepers if _same_posting(keeper[1], row, rules)), None)
            if hit is None:
                keepers.append((run, row))
            else:
                _absorb(hit[1], row, run[:10], lambda: MAX_DOC_WRITE_BYTES, trusted=True)  # so a third source is judged against the first two
                folds.append((hit[0], row, run))
    placed: set[str] = set()
    for kept_run in sorted({fold[0] for fold in folds}):
        placed |= _absorb_elsewhere(root, kept_run, [(fold[2][:10], fold[1]) for fold in folds if fold[0] == kept_run], rules, trusted=True)
    count = 0
    for run in sorted({fold[2] for fold in folds}):
        run_dir = _run_dir(root, run)
        with _locked(run_dir):
            doc = _load(run_dir)
            current = {i["id"]: i for i in doc["items"]}
            for _kept_run, row, row_run in folds:
                if row_run == run and row["source_id"] in placed and current.get(row["id"], {}).get("status") == "new":
                    _decide(doc, row["id"], "merged", today)
                    count += 1
            _write_json(run_dir / DOC_FILE, doc)
    return count


@dataclass(frozen=True)
class _TrackerView:
    """What `ingest` checks new items against: the ignore list, the tracked jobs and the other runs' undecided items."""
    ignore_entries: list
    tracked_ids: set
    tracked_keys: set
    elsewhere: list


def _tracker_view(root: Path, run: str) -> _TrackerView:
    tracked_ids, tracked_keys = _tracked(root)
    return _TrackerView(ignored.load(root), tracked_ids, tracked_keys, _pending_elsewhere(root, run))


def _items_list(items) -> list:
    if isinstance(items, dict):
        items = [items]
    if not isinstance(items, list):
        raise ValueError("expected a list of items (or one object)")
    return items


def ingest(root: Path, run: str, items, today: date, *, modes: tuple[str, ...] = ADD_MODES, view: _TrackerView | None = None) -> dict:
    """Add the items (a list, or one object) to the run, and return the detailed counts. A bad item is rejected alone.

    Library use only: no command prints this. The counts depend on the tracker and the ignore list, and a run must not learn
    those (see the module docstring of `candidates_schema`); `add` is the uniform view.

    Returns `{"added", "ids", "skipped_tracked", "skipped_ignored", "duplicate", "rejected": [[index, reason], ...]}`.
    An item is skipped when a tracked job or the ignore list has it, and a duplicate when this run or another run's undecided
    items have its `source_id`, or its company and title from another source: the row that has it records the new source (`also_found`). Items that a title filter would drop are kept, marked `filtered`. Every item received counts
    against the run's cap, kept or not. `view` lets `add_many` read the tracker once for all its chunks.
    """
    root = Path(root)
    rules = filters.load_rules(root)
    items = _items_list(items)
    if len(items) > MAX_ITEMS_PER_CALL:
        raise ValueError(f"at most {MAX_ITEMS_PER_CALL} items per call")
    run_dir = _run_dir(root, run)
    view = view if view is not None else _tracker_view(root, run)  # before our own lock: one lock at a time
    ignore_entries, tracked_ids, tracked_keys, elsewhere = view.ignore_entries, view.tracked_ids, view.tracked_keys, view.elsewhere
    result = {"added": 0, "ids": [], "skipped_tracked": 0, "skipped_ignored": 0, "duplicate": 0, "rejected": []}
    with _locked(run_dir):
        doc = _load(run_dir)
        if doc["mode"] not in modes:
            raise ValueError(f"a {doc['mode']} run takes no new items")
        if doc["received"] + len(items) > MAX_ITEMS_PER_RUN:
            raise ValueError(f"at most {MAX_ITEMS_PER_RUN} items per run")
        doc["received"] += len(items)
        seen = {i["source_id"] for i in doc["items"]}
        for_others: dict[str, list[dict]] = {}
        number = max((int(i["id"][1:]) for i in doc["items"]), default=0)
        for index, raw in enumerate(items):
            try:
                fields = check_item(raw)
            except ValueError as exc:
                result["rejected"].append([index, str(exc)])
                continue
            if doc["mode"] == "alerts" or fields["source"] == ALERT_SOURCE:
                fields = {**fields, "description": ""}  # an alert shows title, company and place; mail text never reaches the committed file
            posting = store.Posting(fields["company"], fields["title"], fields["url"], fields["source"], fields["source_id"], fields["location"])
            match_key = normalize.match_key(fields["company"], fields["title"])
            if fields["source_id"] in tracked_ids or match_key in tracked_keys:
                result["skipped_tracked"] += 1
            elif ignored.is_ignored(root, posting, ignore_entries):
                result["skipped_ignored"] += 1
            elif (mine := next((r for r in doc["items"] if r["status"] == "new" and _same_posting(r, fields, rules)), None)) is not None:
                _absorb(mine, fields, today.isoformat(), lambda: _room(doc))
                result["duplicate"] += 1
            elif (other := next((run_row for run_row in elsewhere if _same_posting(run_row[1], fields, rules)), None)) is not None:
                for_others.setdefault(other[0], []).append(fields)
                other[1]["also_found"] = [*other[1].get("also_found", []), _sighting(fields, today.isoformat())]  # the view shows it, so a next item from this source is judged right
                result["duplicate"] += 1
            elif fields["source_id"] in seen:
                result["duplicate"] += 1
            else:
                number += 1
                seen.add(fields["source_id"])
                doc["items"].append({
                    "id": f"c{number}", **fields, "status": "new", "job": None, "decided": None,
                    "filtered": None if is_target(fields["title"], fields["location"], rules) else TITLE_FILTER,
                })
                result["ids"].append(f"c{number}")
                result["added"] += 1
        text = dump(doc)
        fitted, dropped = fit_to_cap(doc, set(result["ids"]), len(text.encode("utf-8")))
        if fitted is not doc:
            text = dump(fitted)
        result["ids"] = [i for i in result["ids"] if i not in dropped]
        result["added"] = len(result["ids"])
        _write_text(run_dir / DOC_FILE, text)
    unplaced: list[dict] = []
    for other_run, rows in for_others.items():  # after our own lock: one lock at a time
        placed = _absorb_elsewhere(root, other_run, [(today.isoformat(), row) for row in rows], rules)
        unplaced += [row for row in rows if row["source_id"] not in placed]
    if unplaced:  # the row went away since the view was read (decided, or its run damaged): the item must not go with it
        _add_rows(run_dir, unplaced, result, rules)
    return result


def _add_rows(run_dir: Path, rows: list[dict], result: dict, rules: filters.FilterRules) -> None:
    """Keep items that were counted as duplicates of a row that has gone, as new rows of this run."""
    with _locked(run_dir):
        doc = _load(run_dir)
        seen = {i["source_id"] for i in doc["items"]}
        number = max((int(i["id"][1:]) for i in doc["items"]), default=0)
        new_ids = set()
        for fields in rows:
            if fields["source_id"] in seen:
                continue
            number += 1
            seen.add(fields["source_id"])
            doc["items"].append({
                "id": f"c{number}", **fields, "status": "new", "job": None, "decided": None,
                "filtered": None if is_target(fields["title"], fields["location"], rules) else TITLE_FILTER,
            })
            new_ids.add(f"c{number}")
        text = dump(doc)
        fitted, dropped = fit_to_cap(doc, new_ids, len(text.encode("utf-8")))
        if fitted is not doc:
            text = dump(fitted)
        kept_ids = sorted(new_ids - set(dropped))
        result["ids"] = [*result["ids"], *kept_ids]
        result["added"] = len(result["ids"])
        result["duplicate"] -= len(kept_ids)
        _write_text(run_dir / DOC_FILE, text)


def add(root: Path, run: str, items, today: date) -> dict:
    """What a run sees of an add: `{"received": n, "rejected": [[index, reason], ...]}`, where a reason is structural and
    depends on that item alone. Dropped items (tracked, ignored, repeated) leave no trace in the output."""
    items = _items_list(items)
    return {"received": len(items), "rejected": ingest(root, run, items, today)["rejected"]}


def add_many(root: Path, run: str, items, today: date, *, modes: tuple[str, ...] = ADD_MODES) -> dict:
    """`add` for a list of any length (`jf fetch-ats --candidates`): chunks of `MAX_ITEMS_PER_CALL`, indexes over the whole list.

    A list that does not fit under the run's cap is cut to what fits, and the result says `"capped": true`."""
    items = _items_list(items)
    run_dir = _run_dir(root, run)
    with _locked(run_dir, shared=True):
        room = max(MAX_ITEMS_PER_RUN - _load(run_dir)["received"], 0)
    capped = len(items) > room
    items = items[:room]
    rejected: list = []
    view = _tracker_view(Path(root), run) if items else None  # one read of the tracker for every chunk
    for start in range(0, len(items), MAX_ITEMS_PER_CALL):
        chunk = ingest(root, run, items[start:start + MAX_ITEMS_PER_CALL], today, modes=modes, view=view)
        rejected += [[start + index, reason] for index, reason in chunk["rejected"]]
    return {"received": len(items), "rejected": rejected, **({"capped": True} if capped else {})}


# ---- list ----

def _derived(item: dict) -> dict:
    """The pay check, score and band of an item, worked out from its stored subscores and pay text. Never stored: a file a
    scoring run can read must not tell it what the screening floors made of a posted pay."""
    try:
        return score_fields(item["subscores"], item["pay_text"])
    except private_answers.PrivateAnswersError:
        raise  # an unusable floors file must refuse loudly, never blank every flag, score and band (it is a ValueError too)
    except ValueError:
        return {"comp_flag": None, "score": None, "band": None}


def list_items(root: Path, *, run: str | None = None, only_new: bool = False) -> list[dict]:
    """Items as dicts with their `run`, newest run first (by start time). One run is read strictly; across runs a damaged one is
    skipped (`jf validate` reports it)."""
    runs: list[tuple[str, str, list[dict]]] = []
    for name in [run] if run else _runs(root):
        run_dir = _run_dir(root, name)
        if run:
            require_run(root, name)
        try:
            doc = _read_run(run_dir)
        except ValueError:
            if run:
                raise
            continue
        runs.append((doc["started"] or "", name, [{"run": name, **i, **_derived(i)} for i in doc["items"] if not only_new or i["status"] == "new"]))
    return [row for _started, _name, rows in sorted(runs, key=lambda r: r[:2], reverse=True) for row in rows]


def read_runs(root: Path) -> tuple[list[dict], int]:
    """Every readable run, newest first, and how many runs could not be read. A run is `{run, mode, via, started, received, items}`
    with each item's derived pay check, score and band added (as `list_items` does). A damaged run is skipped and counted
    (`jf validate` reports it). The owner-side reader of `jf local-data`."""
    runs, unreadable = [], 0
    for name in _runs(root):
        folder = _run_dir(root, name)
        if not (folder / DOC_FILE).exists() and not (folder / REQUEST_FILE).exists():
            continue  # nothing in it: not a run, and not a damaged one (an older `finish` left these)
        try:
            doc = _read_run(folder)
        except ValueError:
            unreadable += 1
            continue
        runs.append({
            "run": name, "mode": doc["mode"], "via": doc["via"], "started": doc["started"], "received": doc["received"],
            "items": [{**i, **_derived(i)} for i in doc["items"]],
        })
    return sorted(runs, key=lambda r: (r["started"] or "", r["run"]), reverse=True), unreadable


def list_new(root: Path) -> list[dict]:
    """Every undecided item of every run, newest run first."""
    return list_items(root, only_new=True)


# ---- decide ----

def _find(doc: dict, item_id: str) -> dict:
    found = next((i for i in doc["items"] if i["id"] == item_id), None)
    if found is None:
        raise ValueError(f"no candidate {str(item_id)[:20]}")
    if found["status"] != "new":
        raise ValueError(f"{item_id} is already {found['status']}")
    return found


def _decide(doc: dict, item_id: str, status: str, today: date, job: str | None = None) -> None:
    doc["items"] = [{**i, "status": status, "job": job, "decided": today.isoformat()} if i["id"] == item_id else i for i in doc["items"]]


def _refuse_if_unsafe(root: Path, fields: dict) -> None:
    """The owner-side audit probe: a stored field or URL that `jf local-data` or `jf export` would abort on. The message names
    the field only. A run never calls this, so it learns nothing from it."""
    refuses = refusal(root)
    for key in ("company", "title", "location", "reason", "url"):
        if fields[key] and refuses(fields[key]):
            raise ValueError(f"{key} holds text the exports refuse; ignore this candidate instead")


def _accepted_fields(item: dict) -> dict:
    """The item's stored text cleaned again (a hand-edited file is not trusted) and its subscores and URL checked again."""
    return {
        "company": clean_line(item["company"], "company", MAX_COMPANY, required=True, redact=True),
        "title": clean_line(item["title"], "title", MAX_TITLE, required=True, redact=True),
        "location": clean_line(item["location"], "location", MAX_LOCATION, redact=True, truncate=True) or "",
        "reason": clean_line(item["reason"], "reason", MAX_REASON, redact=True),
        "url": clean_link(item["url"], "url"),
        "subscores": clean_subscores(item["subscores"]),
        "pay_text": clean_line(item["pay_text"], "pay_text", MAX_PAY),
        "description": clean_body(item["description"], "description", MAX_DESCRIPTION),
        "source_id": clean_line(item["source_id"], "source_id", MAX_SOURCE_ID, required=True),
    }


def accept(root: Path, run: str, item_id: str, today: date, note: str | None = None) -> Path:
    """Land the item as a job: `scored` with the run's band when it carries subscores, else `found`.

    Refused, before anything is written, when a stored field or the URL would trip an export audit (`_refuse_if_unsafe`). The
    score and band are recomputed here from the subscores and the job's own pay check; the stored score, band and pay check
    are never used. The item is forced past the ignore list (accepting is explicit). A job tracked since the item was added
    is merged, not re-scored, unless it is still at `found`. The `note` goes on the found-to-scored history entry, so it
    needs a scored item.
    """
    root = Path(root)
    run_dir = _run_dir(root, run)
    with _locked(run_dir):
        doc = _load(run_dir)
        item = _find(doc, item_id)
        if note and item["subscores"] is None:
            raise ValueError("a note needs a scored candidate")
        fields = _accepted_fields(item)
        _refuse_if_unsafe(root, fields)
        suggested = item.get("apply_url_suggested")
        if suggested is not None:
            try:
                suggested = clean_suggested_link(suggested, "apply_url_suggested")  # a hand-edited or older file is not trusted
            except ValueError:
                suggested = item["apply_url_suggested"] = None  # dropped, never carried to the job; the Add still goes ahead, as the job page's Confirm leaves an http suggestion alone
        also = [(s["source"], clean_line(s["source_id"], "source_id", MAX_SOURCE_ID, required=True)) for s in item.get("also_found", [])]  # a hand-edited file is not trusted
        if any(re.search(r"[\r\n]", s["source_id"]) for s in item.get("also_found", [])):
            raise ValueError("a source id must be one line")
        posting = store.Posting(
            fields["company"], fields["title"], fields["url"], item["source"], fields["source_id"], fields["location"],
            comp_posted=fields["pay_text"], description=fields["description"],
        )
        job_dir, _outcome = store.upsert_job(root, posting, today, force=True)
        # Every source that found it goes on the job, but not its address: the row showed only the first one, and a job's posting
        # addresses decide what Check email may search and write to, so one the owner never saw must not join them.
        store.add_sources(root, job_dir.name, also, today)
        meta = store.read_job(job_dir).meta
        if suggested is not None and not meta.get("apply_url") and not meta.get("apply_url_suggested"):
            store.update_fields(root, job_dir.name, {"apply_url_suggested": suggested}, today)  # only a suggestion: the owner confirms it on the job's page
        if fields["subscores"] is not None and meta.get("status") == "found":
            flag = store.current_comp_flag(meta)
            result = score.combine(**fields["subscores"], comp_flag=flag)
            reasons = [*result.gates, *([fields["reason"]] if fields["reason"] else [])]
            store.record_score(root, job_dir.name, result.score, result.band, reasons, today, note, comp_flag_now=flag)
        _decide(doc, item_id, "accepted", today, job_dir.name)
        _write_json(run_dir / DOC_FILE, doc)
    return job_dir


def _ignore_fields(root: Path, item: dict, scope: str) -> dict:
    """What an Ignore copies from the candidate into `tracker/ignored.yaml` (a committed file): nothing about one posting for a company entry, and
    for a posting entry the title (none when the bundle's text masker would change it), plus the link and the posting key only when the owner's page would have shown them (`localdata.link_masker`). A
    posting key that holds a figure becomes `masked:<12 hex>`, so the entry still exists and the company and title still match the posting.
    When both the key and the title are withheld, nothing could match the posting again, so the posting entry is refused (ValueError)."""
    if scope == "company":
        return {"title": None, "url": None, "source_id": None}
    link = localdata.link_masker(root)
    source_id = item["source_id"]
    kept_id = source_id if link(source_id) is not None else f"masked:{hashlib.sha1(source_id.encode('utf-8')).hexdigest()[:12]}"
    title = item["title"]
    kept_title = title if localdata.candidate_text_masker(root)(title) == title else None
    if kept_title is None and kept_id != source_id:
        # Neither the posting key nor the title survives, so the entry could never match this posting again.
        raise ValueError("this posting cannot be ignored by itself (its title and posting key are withheld); ignore the company instead")
    return {"title": kept_title, "url": link(item["url"]), "source_id": kept_id}


def ignore(root: Path, run: str, item_id: str, scope: str, reason: str, today: date) -> dict:
    """Put the item's posting or company on the ignore list and mark the item. A repeat of an active entry still marks it."""
    root = Path(root)
    if scope not in ignored.SCOPES:
        raise ValueError(f"scope must be one of {', '.join(ignored.SCOPES)}")
    run_dir = _run_dir(root, run)
    with _locked(run_dir):
        doc = _load(run_dir)
        item = _find(doc, item_id)
        fields = _ignore_fields(root, item, scope)
        try:
            entry = ignored.add_entry(root, scope=scope, company=item["company"], reason=reason or "", found_via=item["source"], today=today, **fields)
        except ValueError as exc:
            repeat = re.fullmatch(r"already ignored as (i\d+)", str(exc))
            if not repeat:
                raise
            entry = {"id": repeat.group(1)}
        _decide(doc, item_id, "ignored", today)
        _write_json(run_dir / DOC_FILE, doc)
    return entry


def _score_updates(scores) -> list[dict]:
    if not isinstance(scores, list):
        raise ValueError("expected a list of scores")
    updates = []
    for index, entry in enumerate(scores):
        where = f"scores[{index}]"
        try:
            if not isinstance(entry, dict):
                raise ValueError("expected an object")
            unknown = sorted(str(key)[:40] for key in entry if key not in SCORE_INPUT_KEYS)
            if unknown:
                raise ValueError(f"unknown key(s): {', '.join(unknown[:5])}")
            if not isinstance(entry.get("id"), str) or not ITEM_ID.fullmatch(entry["id"]):
                raise ValueError("id must look like c<number>")
            update: dict = {"id": entry["id"]}
            if "subscores" in entry:
                if entry["subscores"] is None:
                    raise ValueError("subscores must be an object")
                update["subscores"] = clean_subscores(entry["subscores"])
            if "pay_text" in entry:
                update["pay_text"] = clean_line(entry["pay_text"], "pay_text", MAX_PAY)
            if "reason" in entry:
                update["reason"] = clean_line(entry["reason"], "reason", MAX_REASON, redact=True)
        except ValueError as exc:
            raise ValueError(f"{where}: {exc}") from None
        updates.append(update)
    return updates


def score_items(root: Path, run: str, scores, today: date) -> int:
    """Fill subscores, pay text and reason on the undecided items of the score run's target run, by id; unknown ids are skipped.

    `run` must be a score run (`new_run(..., "score", target_run=...)`). Every entry is checked, structurally, before anything
    is written. Nothing derived is stored: the pay check, score and band are worked out at `list` and `accept`. Returns how many
    items changed. `today` is accepted for symmetry with the other writers; a score carries no date.
    """
    root = Path(root)
    request = _read_request(_run_dir(root, run))
    if request["mode"] != "score":
        raise ValueError("this run does not score candidates")
    target_dir = _run_dir(root, request["target_run"])
    updates = _score_updates(scores)
    with _locked(target_dir):
        doc = _load(target_dir)
        by_id = {u["id"]: u for u in updates}
        changed = 0
        for position, item in enumerate(doc["items"]):
            update = by_id.get(item["id"])
            if update is None or item["status"] != "new":
                continue
            doc["items"][position] = {**item, **{k: v for k, v in update.items() if k != "id"}}
            changed += 1
        if changed:
            _write_json(target_dir / DOC_FILE, doc)
    return changed


# ---- link search ----

NO_LINK = "this run cannot suggest a link"
JOB_ID = re.compile(r"^\d{4}-\d{2}-\d{2}-[a-z0-9-]{1,120}$")


def _link_job(root: Path, request: dict) -> Path | None:
    """The job folder a link run was started for, by its exact id, or None. Nothing the run sends picks the job."""
    job = request.get("job")
    if request["mode"] != "link" or not isinstance(job, str) or not JOB_ID.fullmatch(job):
        return None
    job_dir = store.jobs_dir(root) / job
    try:
        status = store.read_job(job_dir).meta.get("status")
    except ValueError:
        return None
    return job_dir if status in LINK_JOB_STATUSES else None


def suggest_link(root: Path, run: str, today: date) -> Path:
    """Read the run's `link.txt` (one https URL, not LinkedIn) and store it as `apply_url_suggested` of the job in the run's
    `request.json`. The run names no job: a command that took one would let a web-connected run test which jobs exist.

    Every failure that depends on the tracker (not a link run, job gone, job past tailored) gives the same message. The URL gets
    the structural checks of an item URL plus: no port but 80 and 443, no pay in it (a currency amount, a grouped or unit-marked one, a round figure). No check looks at owner data such as
    the comp figure (a run must learn nothing from the result); W5.7 masks a suggested link at bundle read. The owner confirms
    it later.
    """
    root = Path(root)
    run_dir = _run_dir(root, run)
    job_dir = _link_job(root, _read_request(run_dir))
    if job_dir is None:
        raise ValueError(NO_LINK)
    lines = [line for line in _read_small(run_dir / LINK_FILE, MAX_LINK_BYTES, LINK_FILE).splitlines() if line.strip()]
    if len(lines) != 1:
        raise ValueError(f"{LINK_FILE} must hold exactly one URL")
    url = clean_suggested_link(lines[0], f"{LINK_FILE} URL")
    return store.update_fields(root, job_dir.name, {"apply_url_suggested": url}, today)


def clean_suggested_link(value, label: str) -> str:
    """The checks every suggested application link passes, from the input alone: an item URL (https, a host, no credentials, no private host, tracking
    params dropped), no pay in it, not LinkedIn, no port but 443 (https on port 80 is no https address). Messages name `label` and never the value."""
    url = clean_link(value, label, no_money=True)
    parsed = apply_record._parse_http(url)
    if parsed.scheme != "https":
        raise ValueError(f"{label} must be an https address")
    if platforms.is_linkedin_host(parsed.host):
        raise ValueError(f"{label} is on LinkedIn; that is not an application link")
    if parsed.port not in LINK_PORTS:
        raise ValueError(f"{label} uses a port other than 443")
    return url


# ---- batch link lookup ----

NO_LINKS = "this run cannot suggest links"


def linkable_items(doc: dict) -> list[dict]:
    """The rows of an alerts run that a link lookup serves: undecided, not dropped by the title filter, a LinkedIn result (its posting key starts
    `linkedin:`) with no suggested link yet, in candidate id order, at most MAX_LINK_ITEMS. Never ordered by score: a score includes the pay-floor gate,
    and a web-connected run must learn nothing of what the screening floors made of a posted pay (see `_derived`)."""
    rows = [
        item for item in doc["items"]
        if item["status"] == "new" and item["filtered"] is None and item["source_id"].startswith("linkedin:") and item.get("apply_url_suggested") is None
    ]
    return sorted(rows, key=lambda item: int(item["id"][1:]))[:MAX_LINK_ITEMS]


def _link_entries(raw, allowed_ids: set[str]) -> tuple[dict[str, str], int]:
    """(id -> cleaned URL for each entry that passes, how many entries were refused). A refusal depends on the entry and the request alone."""
    if not isinstance(raw, list):
        raise ValueError(f"{LINKS_FILE} must be a list")
    if len(raw) > MAX_LINK_ITEMS:
        raise ValueError(f"{LINKS_FILE} holds more than {MAX_LINK_ITEMS} entries; at most {MAX_LINK_ITEMS}")
    accepted: dict[str, str] = {}
    seen: set[str] = set()
    refused = 0
    for entry in raw:
        item_id = entry.get("id") if isinstance(entry, dict) else None
        try:
            if not isinstance(entry, dict) or set(entry) != LINKS_INPUT_KEYS or not isinstance(item_id, str) or item_id not in allowed_ids or item_id in seen:
                raise ValueError("entry refused")
            seen.add(item_id)
            accepted[item_id] = clean_suggested_link(entry["url"], "url")
        except ValueError:
            refused += 1
    return accepted, refused


def suggest_links(root: Path, run: str, today: date) -> dict:
    """Store the links in a `links` run's `links.json` on the rows of its target run, and return `{"received": n, "refused": m}`.

    Reads only the run's own `request.json` (which items it was asked about) and `links.json`: a list of `{id, url}` of at most MAX_LINK_ITEMS entries.
    An entry is refused for its shape alone (not an object, another key, an id the request did not hold, a repeated id, a URL `clean_suggested_link`
    refuses); more entries than allowed refuse the whole file. Under the target run's lock a link is set on a row that is still undecided and has none;
    a row decided since is skipped without a word. The counts never depend on the tracker, so the run learns nothing from them. `today` is accepted for symmetry."""
    root = Path(root)
    run_dir = _run_dir(root, run)
    request = _read_request(run_dir)
    if request["mode"] != "links":
        raise ValueError(NO_LINKS)
    try:
        raw = json.loads(_read_small(run_dir / LINKS_FILE, MAX_LINKS_BYTES, LINKS_FILE))
    except ValueError as exc:
        if "cannot be read" in str(exc) or "larger than" in str(exc):
            raise
        raise ValueError(f"{LINKS_FILE} is not valid JSON") from None
    accepted, refused = _link_entries(raw, {row["id"] for row in request["items"]})
    target_dir = _run_dir(root, request["target_run"])
    with _locked(target_dir):
        doc = _load(target_dir)
        changed = False
        for item in doc["items"]:
            url = accepted.get(item["id"])
            if url is not None and item["status"] == "new" and item.get("apply_url_suggested") is None:
                item["apply_url_suggested"] = url
                changed = True
        if changed:
            _write_json(target_dir / DOC_FILE, doc)
    return {"received": len(raw), "refused": refused}


def finish(root: Path, run: str) -> None:
    """End a run: remove its `request.json` and every scratch file (`SCRATCH_GLOBS`), keep `candidates.json`; a folder left with
    no document is removed too. Run it again and nothing changes (a removed folder is "no such run"). The manager calls it when a run ends; `jf validate` flags what a crash left behind."""
    run_dir = _run_dir(Path(root), run)
    with _locked(run_dir):
        found = sorted({p for pattern in SCRATCH_GLOBS for p in run_dir.glob(pattern)})
        folders = [p.name for p in found if p.is_dir() and not p.is_symlink()]
        if folders:
            raise ValueError(f"{folders[0]} is a folder, not a scratch file; remove it by hand")
        for path in found:
            path.unlink()  # a link is removed, never followed
        if not (run_dir / DOC_FILE).exists() and not any(run_dir.iterdir()):
            run_dir.rmdir()  # nothing was found or kept (a score or link run, a search with no result, an add that failed): no empty folder


# ---- validate ----

def _scratch_errors(root: Path, run_dir: Path) -> list[str]:
    """A headless find run writes numbered scratch files and the manager deletes them; one left behind (a crash) holds web or
    mail text that must not reach `git add`. The run that is writing them right now is skipped, and so, inside a headless tailor run, is
    a find run that a verified-live manager lists as active: link runs go beside tailor runs, and a tailor run must not fail over their files."""
    kind = os.environ.get(validate.RUN_KIND_ENV)
    if kind == "find-jobs" and os.environ.get(validate.RUN_JOB_ENV) == run_dir.name:
        return []
    if kind == "tailor" and run_dir.name in validate.active_run_jobs("find-jobs"):
        return []
    found = sorted({path for pattern in SCRATCH_GLOBS for path in run_dir.glob(pattern)})
    return [f"{path.relative_to(root).as_posix()}: leftover find-jobs scratch file; delete it" for path in found]


def validate_errors(root: Path) -> list[str]:
    """Shape problems of the run folders and their documents, and leftover scratch files. Never quotes a value."""
    root = Path(root)
    base = root / DIR
    if not base.is_dir():
        return []
    errors: list[str] = []
    for entry in sorted(base.iterdir()):
        if not entry.is_dir() or not RUN_ID.fullmatch(entry.name):
            errors.append(f"{DIR.as_posix()}/{entry.name[:80]}: not a run folder (expected YYYY-MM-DD-find-<8 hex>)")
            continue
        errors += _scratch_errors(root, entry)
        rel = f"{DIR.as_posix()}/{entry.name}/{DOC_FILE}"
        try:
            text = _read_small(entry / DOC_FILE, MAX_DOC_READ_BYTES, DOC_FILE)
        except ValueError as exc:
            if (entry / DOC_FILE).exists() or (entry / DOC_FILE).is_symlink():
                errors.append(f"{rel}: {exc}")
            continue
        try:
            errors += doc_errors(entry.name, json.loads(text))
        except ValueError:
            errors.append(f"{rel}: not valid JSON")
    return errors
