"""Public job-board APIs: Greenhouse, Lever, Ashby."""
from __future__ import annotations

import html
import json
import re
import time
import urllib.request
from dataclasses import dataclass
from pathlib import Path

import yaml

from ..comp import parse_base_range
from ..filters import is_us_or_remote
from ..store import Posting

ENDPOINTS = {
    "greenhouse": "https://boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true",
    "lever": "https://api.lever.co/v0/postings/{token}?mode=json",
    "ashby": "https://api.ashbyhq.com/posting-api/job-board/{token}?includeCompensation=true",
}
USER_AGENT = "steadyhand (personal job search)"
RETRY_BACKOFF_SECONDS = 2.0
_WORKPLACE = {"remote": "remote", "hybrid": "hybrid", "onsite": "onsite", "on-site": "onsite", "on site": "onsite"}
_ATS_NAMES = {"greenhouse", "lever", "ashby"}
_TIERS = (1, 2, 3)
_PARSE_ERRORS = (KeyError, TypeError, AttributeError, ValueError)


class Postings(list):
    """Parsed postings plus the per-posting parse errors that were skipped."""

    skipped: list[str]


class FetchError(RuntimeError):
    """Raised when a board cannot be fetched or parsed."""


@dataclass(frozen=True)
class Company:
    name: str
    slug: str
    tier: int
    ats: str | None
    token: str | None
    why: str = ""


def _validate_company(index: int, row) -> Company:
    if not isinstance(row, dict):
        raise ValueError(f"companies row {index}: expected a mapping, got {type(row).__name__}")
    name, slug, tier, why = row.get("name"), row.get("slug"), row.get("tier"), row.get("why", "")
    for label, value in (("name", name), ("slug", slug)):
        if not isinstance(value, str) or not value.strip():
            raise ValueError(f"companies row {index}: {label} must be a non-empty string")
    if isinstance(tier, str) and tier.strip().isdigit():
        tier = int(tier.strip())
    if isinstance(tier, bool) or not isinstance(tier, int) or tier not in _TIERS:
        raise ValueError(f"companies row {index}: tier must be an integer 1-3")
    ats_name = str(row.get("ats") or "").strip().lower()
    ats_name = ats_name if ats_name in _ATS_NAMES else None  # unknown boards (e.g. workday) stay as tracked-only rows
    token = row.get("token")
    if token is not None and not isinstance(token, (str, int)):
        raise ValueError(f"companies row {index}: token must be a string")
    if why is None:
        why = ""
    if not isinstance(why, str):
        raise ValueError(f"companies row {index}: why must be a string")
    return Company(name=name, slug=slug, tier=tier, ats=ats_name, token=None if token is None else str(token), why=why)


def load_companies(path: Path) -> list[Company]:
    rows = yaml.safe_load(path.read_text(encoding="utf-8")) or []
    if not isinstance(rows, list):
        raise ValueError("companies file: expected a list of rows")
    return [_validate_company(index, row) for index, row in enumerate(rows)]


def html_to_text(raw: str) -> str:
    """Plain text of a posting. Every pattern is linear: the text comes from the web, and a long run of spaces or of `<` must not hold the caller."""
    text = html.unescape(raw or "")
    text = re.sub(r"<\s*(?:/\s*)?li\b[^<>]*>", "\n", text, flags=re.I)
    text = re.sub(r"<\s*(br|/p|/div|/tr|/h\d)\b[^<>]*>", "\n", text, flags=re.I)
    text = re.sub(r"<[^<>]+>", "", text)
    text = html.unescape(text)
    text = "\n".join(line.strip(" \t") for line in text.split("\n"))
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def fetch_json(url: str, timeout: int = 20, retries: int = 1, opener=urllib.request.urlopen, sleep=time.sleep):
    last_error: Exception | None = None
    for attempt in range(retries + 1):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with opener(request, timeout=timeout) as response:
                return json.loads(response.read().decode("utf-8"))
        except Exception as exc:  # network, HTTP and JSON errors all mean "this source failed"
            last_error = exc
            if attempt < retries:
                sleep(RETRY_BACKOFF_SECONDS * (attempt + 1))
    raise FetchError(f"{url}: {last_error}")


def _format_comp(low: int | None, high: int | None) -> str | None:
    if not low:
        return None
    return f"${low:,}" if not high or high == low else f"${low:,} - ${high:,}"


_SENTENCE = re.compile(r"\.\s|\n")
_COMP_LABEL = re.compile(r"\b(base|salary|compensation|pay range)\b", re.IGNORECASE)


def _comp_from_text(text: str) -> str | None:
    """Description-derived comp: accept a range, or a single figure only in a comp-labelled sentence."""
    low, high = parse_base_range(text)
    if not low:
        return None
    if high != low:
        return _format_comp(low, high)
    labelled = (s for s in _SENTENCE.split(text) if _COMP_LABEL.search(s))
    return _format_comp(low, high) if any(parse_base_range(s) == (low, high) for s in labelled) else None


def _remote_for(location: str, workplace: str | None) -> str | None:
    """Map an ATS workplace type to a Posting.remote value; None lets the store infer."""
    if workplace in ("hybrid", "onsite"):
        return workplace
    if workplace == "remote":
        return "remote-us" if is_us_or_remote(location) else "unknown"
    return None


def _workplace(raw) -> str | None:
    return _WORKPLACE.get(str(raw or "").strip().lower())


def _text(job: dict, key: str) -> str:
    value = job.get(key)
    return "" if value is None else str(value)


def _require(**fields: str) -> None:
    missing = [name for name, value in fields.items() if not value]
    if missing:
        raise ValueError(f"missing {', '.join(missing)}")


def _greenhouse_posting(company: Company, job: dict) -> Posting:
    description = html_to_text(_text(job, "content"))
    title, url = _text(job, "title"), _text(job, "absolute_url")
    _require(id=_text(job, "id"), title=title, url=url)
    return Posting(
        company=company.name,
        title=title,
        url=url,
        source="ats",
        source_id=f"greenhouse:{company.token}:{job['id']}",
        location=_text(job.get("location") or {}, "name"),
        comp_posted=_comp_from_text(description),
        description=description,
    )


def _lever_salary(salary) -> str | None:
    """Use Lever's structured range only when it is clearly a USD yearly figure."""
    if not isinstance(salary, dict):
        return None
    low, high = salary.get("min"), salary.get("max")
    numeric = all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in (low, high))
    currency_ok = str(salary.get("currency") or "USD").upper() == "USD"
    interval_ok = "year" in str(salary.get("interval") or "year").lower()
    if numeric and low and high and currency_ok and interval_ok:
        return f"${int(low):,} - ${int(high):,}"
    return None


def _lever_posting(company: Company, job: dict) -> Posting:
    description = _text(job, "descriptionPlain")
    title, url = _text(job, "text"), _text(job, "hostedUrl")
    _require(id=_text(job, "id"), title=title, url=url)
    location = _text(job.get("categories") or {}, "location")
    return Posting(
        company=company.name,
        title=title,
        url=url,
        source="ats",
        source_id=f"lever:{company.token}:{job['id']}",
        location=location,
        comp_posted=_lever_salary(job.get("salaryRange")) or _comp_from_text(description),
        description=description,
        remote=_remote_for(location, _workplace(job.get("workplaceType"))),
    )


def _ashby_posting(company: Company, job: dict) -> Posting:
    description = _text(job, "descriptionPlain")
    title, url = _text(job, "title"), _text(job, "jobUrl") or _text(job, "applyUrl")
    _require(id=_text(job, "id"), title=title, url=url)
    location = _text(job, "location")
    workplace = _workplace(job.get("workplaceType")) or ("remote" if job.get("isRemote") else None)
    summary = _text(job.get("compensation") or {}, "compensationTierSummary").strip()
    return Posting(
        company=company.name,
        title=title,
        url=url,
        source="ats",
        source_id=f"ashby:{company.token}:{job['id']}",
        location=location,
        comp_posted=summary or _comp_from_text(description),
        description=description,
        remote=_remote_for(location, workplace),
    )


def _parse_each(company: Company, jobs, build) -> Postings:
    """Parse every job on its own; fail the board only when most postings are unparseable (schema change)."""
    postings, errors = Postings(), []
    for job in jobs or []:
        try:
            postings.append(build(company, job))
        except _PARSE_ERRORS as exc:
            errors.append(f"{type(exc).__name__}: {exc}")
    total = len(postings) + len(errors)
    if errors and len(errors) * 2 > total:
        raise FetchError(f"{company.slug}: {len(errors)}/{total} postings failed to parse ({errors[0]})")
    postings.skipped = errors
    return postings


def parse_greenhouse(company: Company, data) -> list[Posting]:
    return _parse_each(company, data.get("jobs"), _greenhouse_posting)


def parse_lever(company: Company, data) -> list[Posting]:
    return _parse_each(company, data, _lever_posting)


def parse_ashby(company: Company, data) -> list[Posting]:
    return _parse_each(company, data.get("jobs"), _ashby_posting)


PARSERS = {"greenhouse": parse_greenhouse, "lever": parse_lever, "ashby": parse_ashby}


def fetch_company(company: Company, fetch=fetch_json) -> list[Posting]:
    if not company.ats or not company.token or company.ats not in ENDPOINTS:
        raise FetchError(f"{company.slug}: no ATS board configured")
    try:
        data = fetch(ENDPOINTS[company.ats].format(token=company.token))
        return PARSERS[company.ats](company, data)
    except FetchError:
        raise
    except _PARSE_ERRORS as exc:
        raise FetchError(f"{company.slug}: unexpected {company.ats} response shape ({exc})") from exc
