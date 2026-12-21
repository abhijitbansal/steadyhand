"""`jf fetch-posting <job>`: fill a job's empty `jd.md` from the job's own link. Deterministic: no agent, no browser.

Only a Greenhouse, Lever or Ashby link is read, and only through that vendor's public API: every request goes to one of the three hosts in
`API`, with a board name and a job id that passed a strict pattern, so an address that came from the web never decides where a request goes.
A careers page on a company's own site carries a Greenhouse id (`gh_jid`) but not the board. The board then comes from the job's own source
ids or `research/companies.yaml`; failing that it is guessed, and a guess counts only when the posting that comes back names the same company
or sits on the same site. Posting text that is already there is never replaced.
"""
from __future__ import annotations

import re
import sys
import time
import unicodedata
import urllib.request
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlsplit

import yaml

from . import apply_record, store
from .normalize import is_invisible, slugify
from .sources import ats

EXIT_OK, EXIT_FINDINGS = 0, 1
API = {
    "greenhouse": "https://boards-api.greenhouse.io/v1/boards/{board}/jobs/{id}",
    "lever": "https://api.lever.co/v0/postings/{board}/{id}?mode=json",
    "ashby": "https://api.ashbyhq.com/posting-api/job-board/{board}",  # Ashby has no public one-job address: the board is read and the id picked out
}
GREENHOUSE_HOSTS = frozenset({"boards.greenhouse.io", "job-boards.greenhouse.io"})
TIMEOUT_SECONDS = 10
ANSWER_SECONDS = 15  # for one answer from the request on, looked at after every read: TIMEOUT_SECONDS is per read, so a board that sends a byte now and then would never trip it
DEADLINE_SECONDS = 15  # no further board is asked after this; the manager stops the whole command after 60
MAX_BYTES = 32 * 1024 * 1024  # a large Ashby board is a few megabytes
CHUNK_BYTES = 64 * 1024
MAX_TEXT_CHARS = 20_000  # what a found posting may hold (candidates_schema.MAX_DESCRIPTION; a test keeps them equal)
MAX_GUESSES = 3
COMPANIES = Path("research") / "companies.yaml"

_GREENHOUSE_ID = re.compile(r"[0-9]{1,20}")
_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
_BOARD = re.compile(r"[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}")
_LEGAL_SUFFIX = re.compile(r"\b(inc|llc|ltd|corp|co)\b\.?", re.IGNORECASE)
_LATIN_ACCENT = re.compile("[\u0300-\u036f]")
_APOSTROPHES = "'\u2018\u2019\u02bc`"
_LINE_BREAKS = re.compile("\r\n|[\r\x0b\x0c\x85\u2028\u2029]")
_SHAPE_ERRORS = (KeyError, TypeError, AttributeError, ValueError)

ALREADY = "the job already has posting text"
NO_LINK = "none of the job's links is a Greenhouse, Lever or Ashby posting"
NOT_FOUND = "the job board did not return this posting; it may be closed"
NOT_THIS_JOB = "the job board returned a posting that could not be matched to this job"
NO_TEXT = "the job board returned this posting without any text"


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None  # a redirect is an error here: the three API hosts are the only places a request may go


_now = time.monotonic
_open = urllib.request.build_opener(_NoRedirect).open


@dataclass(frozen=True)
class Ref:
    """One posting to ask a vendor for. `guessed`: the board is a guess, so the answer must prove it is this job's."""

    vendor: str
    board: str
    id: str
    url: str
    guessed: bool = False


@dataclass(frozen=True)
class Result:
    written: bool
    reason: str = ""
    vendor: str | None = None


def get_json(url: str):
    """One GET, no retry, no redirect followed, and no more than MAX_BYTES read."""
    started = _now()
    return ats.fetch_json(url, timeout=TIMEOUT_SECONDS, retries=0, opener=lambda request, timeout: _Capped(_open(request, timeout=timeout), started))


class _Capped:
    """A response that refuses to hand over more than MAX_BYTES, or to take longer than ANSWER_SECONDS over it."""

    def __init__(self, response, started: float):
        self._response, self._started = response, started

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self._response.close()
        return False

    def read(self) -> bytes:
        chunks, size = [], 0
        while chunk := self._response.read1(CHUNK_BYTES):  # read1 returns what one read brings; read would wait for the whole chunk
            chunks.append(chunk)
            size += len(chunk)
            if size > MAX_BYTES:
                raise ValueError("the answer is too large")
            if _now() - self._started > ANSWER_SECONDS:
                raise ValueError("the answer took too long")
        return b"".join(chunks)


def _company_key(name) -> str:
    """A company name for comparing, in any script: no legal suffix, case, Latin accent or punctuation. Empty when nothing is left, and an empty key matches nothing."""
    bare = unicodedata.normalize("NFKD", _LEGAL_SUFFIX.sub("", str(name or "")).casefold())
    whole = unicodedata.normalize("NFC", _LATIN_ACCENT.sub("", bare))  # a voiced kana is one character again
    kept = (ch if unicodedata.category(ch)[0] in "LMN" else " " for ch in whole if ch not in _APOSTROPHES and not is_invisible(ch))  # M: a vowel sign is part of the name
    return "-".join("".join(kept).split())


def _same_company(one, other) -> bool:
    return _company_key(one) != "" and _company_key(one) == _company_key(other)


def _host(url) -> str:
    try:
        return (urlsplit(str(url or "")).hostname or "").removeprefix("www.")
    except ValueError:
        return ""


def _vendor_ref(url: str) -> Ref | None:
    """The posting a Greenhouse, Lever or Ashby page address names, or None. The board and the id are checked before either is used."""
    parts = urlsplit(url)
    host, path, query = parts.hostname or "", [unquote(p) for p in parts.path.split("/") if p], parse_qs(parts.query)
    if host in GREENHOUSE_HOSTS:
        if path[:2] == ["embed", "job_app"]:
            boards, ids = query.get("for", []), query.get("token", [])
            found = ("greenhouse", boards[0], ids[0]) if len(boards) == len(ids) == 1 else None
        else:
            found = ("greenhouse", path[0], path[2]) if len(path) >= 3 and path[1] == "jobs" else None
        pattern = _GREENHOUSE_ID
    elif host in ("jobs.lever.co", "jobs.ashbyhq.com"):
        found = ("lever" if host == "jobs.lever.co" else "ashby", path[0], path[1].lower()) if len(path) >= 2 else None
        pattern = _UUID
    else:
        return None
    if found is None or not _BOARD.fullmatch(found[1]) or not pattern.fullmatch(found[2]):
        return None
    return Ref(found[0], found[1], found[2], url)


def _greenhouse_id(url: str) -> str | None:
    ids = parse_qs(urlsplit(url).query).get(apply_record.GREENHOUSE_PARAM, [])
    return ids[0] if len(ids) == 1 and _GREENHOUSE_ID.fullmatch(ids[0]) else None


def _known_boards(meta: dict, companies: list[ats.Company], job_id: str) -> list[str]:
    """Greenhouse boards on record for this job: the one its own source id names, then the watch list's for the same company."""
    named = [str(s).split(":") for s in meta.get("source_ids") or []]
    boards = [parts[1] for parts in named if len(parts) == 3 and parts[0] == "greenhouse" and parts[2] == job_id]
    boards += [c.token for c in companies if c.ats == "greenhouse" and c.token and _same_company(c.name, meta.get("company"))]
    return [b for b in dict.fromkeys(boards) if _BOARD.fullmatch(b)]


def _guessed_boards(meta: dict, url: str) -> list[str]:
    company = str(meta.get("company") or "")
    labels = _host(url).split(".")
    names = [slugify(company).replace("-", ""), _company_key(company), labels[-2] if len(labels) >= 2 else ""]
    return [n for n in dict.fromkeys(names) if len(n) >= 3 and re.fullmatch(r"[a-z0-9-]+", n) and not n.isdigit()][:MAX_GUESSES]


def refs_for(meta: dict, companies: list[ats.Company], url: str | None = None) -> list[Ref]:
    """The postings worth asking for, best first: from `url` alone when given, else the job's `apply_url`, then its `urls`. No network."""
    urls = meta.get("urls")
    raw = [url] if url is not None else [meta.get("apply_url"), *(urls if isinstance(urls, list) else [])]
    refs: list[Ref] = []
    for item in raw:
        parsed = apply_record._parse_http(item)
        if parsed is None:
            continue
        ref = _vendor_ref(parsed.href)
        if ref is not None:
            refs.append(ref)
            continue
        job_id = None if parsed.host in GREENHOUSE_HOSTS else _greenhouse_id(parsed.href)
        if job_id is None:
            continue
        known = _known_boards(meta, companies, job_id)
        refs += [Ref("greenhouse", b, job_id, parsed.href) for b in known]
        refs += [Ref("greenhouse", b, job_id, parsed.href, guessed=True) for b in _guessed_boards(meta, parsed.href) if b not in known]
    return list(dict.fromkeys(refs))


def load_companies(root: Path) -> list[ats.Company]:
    """The watch list, or none when the file is missing or malformed: it only helps to name a board, so it never stops the command."""
    try:
        return ats.load_companies(root / COMPANIES)
    except (OSError, yaml.YAMLError, *_SHAPE_ERRORS):
        return []


def is_fetchable(meta: dict, companies: list[ats.Company]) -> bool:
    return bool(refs_for(meta, companies))


def _clean(text: str) -> str:
    """Text from the web as a tailor run may read it: characters that cannot be seen (bidi overrides, zero width, NUL, escapes, lone surrogates) dropped, and cut at MAX_TEXT_CHARS."""
    lines = _LINE_BREAKS.sub("\n", text)
    return "".join(ch for ch in lines if ch in "\n\t" or not (is_invisible(ch) or unicodedata.category(ch) in ("Cc", "Cs", "Co")))[:MAX_TEXT_CHARS].strip()


def _lever_text(job: dict) -> str:
    """Lever keeps the duties and requirements in `lists` and the closing text in `additionalPlain`, outside `descriptionPlain`."""
    parts = [str(job.get("descriptionPlain") or "")]
    for item in job.get("lists") or []:
        parts.append(f"{item.get('text') or ''}\n{ats.html_to_text(str(item.get('content') or ''))}")
    parts.append(str(job.get("additionalPlain") or ""))
    return "\n\n".join(part.strip() for part in parts if part.strip())


def _text_of(ref: Ref, answer, meta: dict) -> str:
    """The posting's text; ValueError when the answer is not the posting that was asked for, or not provably this job's when the board was a guess."""
    job = answer
    if ref.vendor == "ashby":
        job = next((j for j in answer["jobs"] if str(j.get("id")).lower() == ref.id), None)
    if not isinstance(job, dict) or str(job.get("id")).lower() != ref.id:
        raise ValueError(NOT_THIS_JOB)
    if ref.guessed and not _same_company(job.get("company_name"), meta.get("company")) and _host(job.get("absolute_url")) != _host(ref.url):
        raise ValueError(NOT_THIS_JOB)
    if ref.vendor == "greenhouse":
        return ats.html_to_text(str(job.get("content") or ""))
    return _lever_text(job) if ref.vendor == "lever" else str(job.get("descriptionPlain") or "").strip()


def _first_answer(refs: list[Ref], meta: dict, fetch: Callable) -> Iterator[tuple[Ref, str, str]]:
    """(ref, text, reason) for each posting asked, in order; `text` is empty when that one gave none."""
    started = _now()
    for ref in refs:
        if _now() - started > DEADLINE_SECONDS:
            return
        try:
            answer = fetch(API[ref.vendor].format(board=quote(ref.board, safe=""), id=ref.id))
        except ats.FetchError:
            yield ref, "", NOT_FOUND
            continue
        try:
            text = _clean(_text_of(ref, answer, meta))
        except _SHAPE_ERRORS:
            yield ref, "", NOT_THIS_JOB
            continue
        yield ref, text, "" if text else NO_TEXT


def fetch_posting(root: Path, job_ref: str, today: date, *, url: str | None = None, fetch: Callable | None = None) -> Result:
    """Write the posting's text into the job's `jd.md` when that holds none. Nothing else of the job changes but its `updated` day."""
    job_dir = store.resolve_job(root, job_ref)
    jd_path = job_dir / "jd.md"
    if not store.jd_is_empty(jd_path):
        return Result(False, ALREADY)
    meta = store.read_job(job_dir).meta
    refs = refs_for(meta, load_companies(root), url)
    if not refs:
        return Result(False, NO_LINK)
    reason = NOT_FOUND
    for ref, text, why in _first_answer(refs, meta, fetch or get_json):
        if not text:
            reason = why if why != NOT_FOUND else reason
            continue
        if not store.jd_is_empty(jd_path):
            return Result(False, ALREADY)  # the person pasted it while the board was answering
        store.fill_posting_text(job_dir, ref.url, text, today)
        return Result(True, vendor=ref.vendor)
    return Result(False, reason)


def cmd_fetch_posting(root, args) -> int:
    result = fetch_posting(root, args.job, apply_record._today(), url=args.url)
    if result.written:
        print(f"posting text written from {result.vendor}")
        return EXIT_OK
    print(f"not fetched: {result.reason}", file=sys.stderr)  # stderr: the manager shows a refused command's reason from there
    return EXIT_FINDINGS


def add_commands(sub) -> None:
    p = sub.add_parser("fetch-posting", help="fill a job's empty jd.md from its Greenhouse, Lever or Ashby link; never overwrites posting text")
    p.add_argument("job")
    p.add_argument("--url", help="read this posting address instead of the job's own links")
    p.set_defaults(func=cmd_fetch_posting)
