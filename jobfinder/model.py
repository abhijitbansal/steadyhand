"""Shared vocabularies and the job status state machine."""
from __future__ import annotations

from enum import StrEnum


class Status(StrEnum):
    FOUND = "found"
    SCORED = "scored"
    SKIP = "skip"
    PURSUE = "pursue"
    TAILORED = "tailored"
    APPLIED = "applied"
    SCREEN = "screen"
    INTERVIEW = "interview"
    OFFER = "offer"
    ACCEPTED = "accepted"
    DECLINED = "declined"
    REJECTED = "rejected"
    GHOSTED = "ghosted"
    WITHDRAWN = "withdrawn"


S = Status
TRANSITIONS: dict[Status, frozenset[Status]] = {
    S.FOUND: frozenset({S.SCORED, S.SKIP}),
    S.SCORED: frozenset({S.SCORED, S.SKIP, S.PURSUE}),
    S.SKIP: frozenset({S.PURSUE}),
    S.PURSUE: frozenset({S.TAILORED, S.SKIP, S.SCREEN, S.WITHDRAWN}),
    S.TAILORED: frozenset({S.APPLIED, S.SCREEN, S.WITHDRAWN}),
    S.APPLIED: frozenset({S.SCREEN, S.INTERVIEW, S.REJECTED, S.GHOSTED, S.WITHDRAWN}),
    S.SCREEN: frozenset({S.INTERVIEW, S.REJECTED, S.WITHDRAWN}),
    S.INTERVIEW: frozenset({S.INTERVIEW, S.OFFER, S.REJECTED, S.WITHDRAWN}),
    S.OFFER: frozenset({S.ACCEPTED, S.DECLINED, S.WITHDRAWN}),
    S.GHOSTED: frozenset({S.SCREEN, S.INTERVIEW, S.REJECTED}),
    S.ACCEPTED: frozenset(),
    S.DECLINED: frozenset(),
    S.REJECTED: frozenset(),
    S.WITHDRAWN: frozenset(),
}
# Statuses shown as closed/inactive; `skip` can still reopen to `pursue`.
TERMINAL: frozenset[Status] = frozenset({S.SKIP, S.ACCEPTED, S.DECLINED, S.REJECTED, S.WITHDRAWN})

# Statuses the local manager's Queue page lists: jobs being pursued or tailored, ready for an application.
QUEUE_STATUSES = ("pursue", "tailored")

REMOTE_VALUES = ("remote-us", "hybrid", "onsite", "unknown")
# Labels for these words live in site/lib/sources.ts (tests/test_sources_labels.py keeps the two in step).
SOURCES = ("ats", "linkedin-alert", "linkedin-browse", "recruiter-email", "manual", "referral", "web-search")
APPLY_METHODS = ("easy-apply", "ats", "referral", "recruiter", "email")
ATS_VENDORS = (
    "greenhouse", "ashby", "lever", "workday", "smartrecruiters", "icims", "taleo", "oracle",
    "successfactors", "avature", "linkedin", "custom",
)
# Where a job's apply_url came from: the posting (ats-detect), the submitted form, the owner, the extension's bind, a link search.
APPLY_URL_SOURCES = ("posting", "submission", "owner", "extension", "search")
COMP_FLAGS = ("pass", "review", "below-floor", "unknown")
SCORE_BANDS = ("pursue", "review", "skip")
CONTACT_KINDS = ("search-firm", "recruiter", "network", "hiring-manager")
CHANNELS = ("email", "linkedin", "ats-form", "phone")
DIRECTIONS = ("in", "out")
STATUS_VALUES = tuple(s.value for s in Status)


def _as_status(value: str) -> Status | None:
    try:
        return Status(value)
    except ValueError:
        return None


def can_transition(old: str, new: str) -> bool:
    old_status, new_status = _as_status(old), _as_status(new)
    if old_status is None or new_status is None:
        return False
    return new_status in TRANSITIONS[old_status]


def allowed_next(old: str) -> list[str]:
    old_status = _as_status(old)
    if old_status is None:
        return []
    return sorted(s.value for s in TRANSITIONS[old_status])
