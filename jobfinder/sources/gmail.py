"""Helpers for reading job-related email through the Gmail connector."""
from __future__ import annotations

import re
from datetime import date
from email.utils import parseaddr

_LINKEDIN_JOB = re.compile(r"linkedin\.com/(?:comm/)?jobs/view/(?:[^/?\s]*-)?(\d{6,})")
ATS_DOMAINS = {
    "greenhouse.io": "greenhouse",
    "greenhouse-mail.io": "greenhouse",
    "lever.co": "lever",
    "ashbyhq.com": "ashby",
    "myworkday.com": "workday",
    "workday.com": "workday",
    "smartrecruiters.com": "smartrecruiters",
    "icims.com": "icims",
    "jobvite.com": "jobvite",
    "rippling.com": "rippling",
}
PERSONAL_DOMAINS = {"gmail.com", "yahoo.com", "outlook.com", "hotmail.com", "icloud.com", "me.com", "aol.com"}
DEFAULT_LOOKBACK = "newer_than:30d"

ALERT_QUERY = "from:(jobalerts-noreply@linkedin.com OR jobs-listings@linkedin.com OR jobs-noreply@linkedin.com)"
REPLY_QUERY_TEMPLATE = (
    f"(from:({' OR '.join(ATS_DOMAINS)}) OR subject:(application OR interview OR \"next steps\" OR candidacy)) "
    "-from:me -in:sent"
)
RECRUITER_QUERY_TEMPLATE = (
    "(recruiter OR \"executive search\" OR \"search firm\" OR opportunity OR \"your background\") "
    "(director OR vp OR \"vice president\" OR \"head of\" OR cto) -from:me -category:promotions"
)


def extract_linkedin_job_ids(text: str) -> list[str]:
    seen: list[str] = []
    for job_id in _LINKEDIN_JOB.findall(text):
        if job_id not in seen:
            seen.append(job_id)
    return seen


def linkedin_job_url(job_id: str) -> str:
    return f"https://www.linkedin.com/jobs/view/{job_id}/"


def _domain(address: str) -> str:
    _, _, domain = parseaddr(address)[1].lower().rpartition("@")
    return domain if "." in domain else ""


def sender_kind(address: str) -> str:
    domain = _domain(address)
    if not domain:
        return "unknown"
    for ats_domain, name in ATS_DOMAINS.items():
        if domain == ats_domain or domain.endswith("." + ats_domain):
            return f"ats:{name}"
    if domain == "linkedin.com" or domain.endswith(".linkedin.com"):
        return "linkedin"
    if domain in PERSONAL_DOMAINS:
        return "personal"
    return f"company:{domain}"


def build_query(template: str, after: str | None) -> str:
    if not after:
        return f"{template} {DEFAULT_LOOKBACK}"
    return f"{template} after:{date.fromisoformat(after).strftime('%Y/%m/%d')}"
