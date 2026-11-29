"""`jf email-seeds <job>`: the one Gmail search a headless check-email run may use for a job.

The query is built here, from what the tracker already holds, so the model never invents it: the hosts of the posting links
(minus job boards, mail platforms and generic hosts) and the contacts linked to the job (or at its company and linked to no job).
A company domain is searched as sender or recipient. A contact's domain becomes a company domain only when it is a posting host of
this job or its label is the company's name; any other contact is searched as that one exact address (a search firm, a free-mail
provider nobody listed). A mail platform's relay address (an ATS no-reply that an earlier message was filed from) is searched as a
sender only, because it carries mail for many companies, and only when its domain is exactly one of `platforms.RELAY_DOMAINS`; a
sender on any other host never becomes a seed, so a message a run filed cannot widen the next search.
The owner's own mail (domains and exact addresses from the fact sheet, the repository's configured e-mail, `JF_OWNER_DOMAINS`) and every
domain of the current employer (profile/employer.json, jobfinder/employer.py) are never seeds, and a job at the current employer
has no search at all.
Every value is checked against a strict pattern, so a contact file cannot smuggle a Gmail operator (`OR`, `in:anywhere`, a quote or
a bracket) into the query.

Prints `company: <name>` and `query: <gmail query>` (or one JSON object with `--json`, which the local manager reads before it
starts a run). Exit 0 with a query, 1 (`no domain or contact known`, or the job is at the current employer) with none, 2 on error. Nothing from a
message body, a note or the posting text is printed.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlsplit

from . import employer, frontmatter, platforms, store
from .platforms import (  # noqa: F401  (the lists live in platforms.py so the runner hook can load them without PyYAML)
    ATS_LABELS, FREE_MAIL_LABELS, GENERIC_HOST_LABELS, JOB_BOARD_LABELS, OWNER_DOMAINS_ENV, PLATFORM_LABELS, RELAY_DOMAINS, domain_label, registrable,
)
from .store import PLATFORM_DOMAINS, SKIPPABLE

MAX_DOMAINS = 8
MAX_ADDRESSES = 12
MAX_RELAYS = 6
MIN_LABEL_MATCH = 3  # a company-name label shorter than this never matches a domain
_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
ADDRESS = re.compile(rf"[a-z0-9][a-z0-9._+-]{{0,63}}@(?:{_LABEL}\.)+[a-z]{{2,24}}")
_CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f​-‏ -‮⁠-⁯﻿]")
_SQUASH = re.compile(r"[^a-z0-9]")
EMPLOYER_COMPANY_MESSAGE = "Check email is not available for this company: it is your current employer (profile/employer.json)"
EMPLOYER_FILE = Path("profile") / "employer.json"


@dataclass
class Seeds:
    company: str
    domains: list[str] = field(default_factory=list)
    addresses: list[str] = field(default_factory=list)
    relays: list[str] = field(default_factory=list)
    #: True when the job's company is the current employer: no search is built, whatever the tracker holds.
    employer: bool = False


def is_platform(domain: str) -> bool:
    label = domain_label(domain)
    return label in PLATFORM_LABELS or label in PLATFORM_DOMAINS


def clean_address(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    address = value.strip().lower()
    return address if ADDRESS.fullmatch(address) else None


def _excluded(domain: str, owner: frozenset[str], current: employer.Employer | None) -> bool:
    """A domain that is never a seed: the owner's own, or the current employer's."""
    return employer.is_employer_domain(domain, current) or (registrable(domain) or domain) in owner


def _host_domain(url: object) -> str | None:
    try:
        host = urlsplit(str(url)).hostname
    except ValueError:
        return None
    return registrable(host) if host else None


def _company_labels(company: str) -> set[str]:
    """The squashed leading words of a company name: `Acme AI Labs` -> acme, acmeai, acmeailabs."""
    words = [w for w in (_SQUASH.sub("", word) for word in re.split(r"[^A-Za-z0-9]+", company.lower())) if w]
    labels = {"".join(words[:n]) for n in range(1, len(words) + 1)}
    return {label for label in labels if len(label) >= MIN_LABEL_MATCH}


def _belongs_to_job(domain: str, posting_domains: set[str], company: str) -> bool:
    """A contact's domain is searched whole only when it is a posting host of this job or its label is the company's name."""
    return (registrable(domain) or domain) in posting_domains or domain_label(domain) in _company_labels(company)


def _contacts(root: Path, job_name: str, company: str) -> list[str]:
    """Addresses of the contacts linked to this job, and of contacts at its company that are linked to no job. A contact linked to another job is not used."""
    at_company = set(store.contacts_at(root, company)) if company else set()
    emails: list[str] = []
    for path in sorted(store.contacts_dir(root).glob("*.md")):
        try:
            meta = frontmatter.read(path).meta
        except SKIPPABLE:
            continue
        jobs = meta.get("jobs") or []
        if (job_name in jobs or (path in at_company and not jobs)) and (address := clean_address(meta.get("email"))):
            emails.append(address)
    return emails


def _filed_senders(job_dir: Path) -> list[str]:
    senders: list[str] = []
    for path in sorted((job_dir / "messages").glob("*.md")):
        try:
            meta = frontmatter.read(path).meta
        except SKIPPABLE:
            continue
        if meta.get("direction") == "in" and (address := clean_address(meta.get("counterpart"))):
            senders.append(address)
    return senders


def _unique(items: list[str], limit: int) -> list[str]:
    return list(dict.fromkeys(items))[:limit]


def seeds(root: Path, job_ref: str) -> Seeds:
    job_dir = store.resolve_job(root, job_ref)
    meta = store.read_job(job_dir).meta
    company = _CONTROL.sub("", str(meta.get("company") or "")).strip()
    from . import employer_cmd  # imports owner (PyYAML); this module must stay importable on its own

    problems = employer_cmd.problems(root)
    if problems:  # an unusable block, or one owner.yaml requires that is missing: never build a search without it
        raise store.TrackerError("; ".join(problems))
    current = employer.load(root / EMPLOYER_FILE)
    if employer.mentions_employer(company, current):
        return Seeds(company, employer=True)
    owner_boxes = platforms.owner_addresses(root)
    owner = platforms.owner_domains(root, addresses=owner_boxes)
    posting = [d for url in meta.get("urls") or [] if (d := _host_domain(url))]
    domains = [d for d in posting if not is_platform(d) and not _excluded(d, owner, current)]
    posting_domains = set(domains)
    addresses: list[str] = []
    relays: list[str] = []
    for address in _contacts(root, job_dir.name, company):
        domain = address.rsplit("@", 1)[1]
        if _excluded(domain, owner, current) or platforms.mailbox_key(address) in owner_boxes:
            continue
        if not is_platform(domain) and _belongs_to_job(domain, posting_domains, company):
            domains.append(registrable(domain) or domain)
        else:
            addresses.append(address)
    # A sender a run filed is not a seed: only a known mail platform's relay address is kept, and only as a sender.
    for address in _filed_senders(job_dir):
        domain = address.rsplit("@", 1)[1]
        if platforms.is_relay_domain(domain) and not _excluded(domain, owner, current):
            relays.append(address)
    return Seeds(company, _unique(domains, MAX_DOMAINS), _unique(addresses, MAX_ADDRESSES), _unique(relays, MAX_RELAYS))


def build_query(found: Seeds) -> str:
    terms = [t for d in found.domains for t in (f"from:{d}", f"to:{d}")]
    terms += [t for a in found.addresses for t in (f"from:{a}", f"to:{a}")]
    terms += [f"from:{r}" for r in found.relays]
    return f"({' OR '.join(terms)})" if terms else ""
