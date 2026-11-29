"""The Python form_url must agree with the fixture the local manager and the extension also run."""

import json
from pathlib import Path

import pytest

from jobfinder.apply_record import form_url, usable_apply_url

FIXTURE = json.loads((Path(__file__).parent / "fixtures" / "apply-url" / "cases.json").read_text())
PAIRS = [(c["in"], c["out"]) for c in FIXTURE["form_url"]]
CASES = [pytest.param(c["job"], c["expect"].get("url"), id=c["name"]) for c in FIXTURE["cases"]]


@pytest.mark.parametrize(("raw", "expected"), PAIRS)
def test_every_fixture_case_matches_python_form_url(raw: str, expected: str) -> None:
    assert form_url(raw) == expected


@pytest.mark.parametrize(("raw", "expected"), PAIRS)
def test_form_url_is_idempotent(raw: str, expected: str) -> None:
    assert form_url(form_url(raw)) == expected


def test_fixture_has_ashby_and_lever_rewrites() -> None:
    rewritten = [pair for pair in PAIRS if pair[0] != pair[1]]
    assert any("ashbyhq.com" in raw and out.endswith("/application") for raw, out in rewritten)
    assert any("lever.co" in raw and out.endswith("/apply") for raw, out in rewritten)


@pytest.mark.parametrize("raw", ["http://[::1/acme/0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b", "https://[bad/x", "https://jobs.lever.co:99999/a/b"])
def test_form_url_returns_an_unparseable_url_unchanged(raw: str) -> None:
    """urlsplit raises ValueError on an unterminated IPv6 host or an out-of-range port; the URL comes back as given."""
    assert form_url(raw) == raw


@pytest.mark.parametrize(("job", "expected"), CASES)
def test_usable_apply_url_matches_the_shared_fixture(job: dict, expected: str | None) -> None:
    """A case that expects a reason (linkedin-only, no-url) has no usable link; one that expects a url has exactly that url."""
    assert usable_apply_url(job) == expected


def test_a_pending_suggestion_is_not_a_usable_link() -> None:
    job = {"apply_url": None, "urls": ["https://www.linkedin.com/jobs/view/1"], "apply_url_suggested": "https://jobs.example.test/acme/1"}
    assert usable_apply_url(job) is None
