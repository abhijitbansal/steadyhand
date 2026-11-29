"""One rule for "this host is LinkedIn" (W5.10 F4) and one list of wildcard-DNS loopback names (F5), shared by the hook, `jf` and the site/extension copies.

The rule lives in `jobfinder/platforms.py` and is repeated in local/lib/apply-url.ts (ext-find.ts imports it), extension/src/match.js, dom.js and page.js,
which cannot import it. Each copy runs the same fixture (tests/fixtures/linkedin-hosts.json) in its own test run; this file also checks that the pattern is the
same text in every copy.
"""
import json
import re
from pathlib import Path

import pytest

from jobfinder import apply_record, candidates, candidates_schema, platforms

REPO = Path(__file__).resolve().parents[1]
FIXTURE = json.loads((REPO / "tests" / "fixtures" / "linkedin-hosts.json").read_text(encoding="utf-8"))
COPIES = ["local/lib/apply-url.ts", "extension/src/match.js", "extension/src/dom.js", "extension/src/page.js"]


@pytest.mark.parametrize("host", FIXTURE["linkedin"])
def test_a_linkedin_host_in_any_spelling_is_linkedin(host):
    assert platforms.is_linkedin_host(host)


@pytest.mark.parametrize("host", FIXTURE["not_linkedin"])
def test_a_look_alike_is_not_linkedin(host):
    assert not platforms.is_linkedin_host(host)


@pytest.mark.parametrize("value", [None, 5, b"linkedin.com", ["linkedin.com"], "linkedin.com\n", "linkedin.com\nevil"])
def test_a_value_that_is_not_one_host_name_is_not_linkedin(value):
    assert not platforms.is_linkedin_host(value)


def test_the_fixture_carries_the_pattern_of_platforms():
    assert FIXTURE["pattern"] == platforms.LINKEDIN_HOST_PATTERN


@pytest.mark.parametrize("path", COPIES)
def test_every_copy_of_the_rule_carries_the_same_pattern(path):
    assert platforms.LINKEDIN_HOST_PATTERN in (REPO / path).read_text(encoding="utf-8"), path


def test_the_pattern_names_the_second_level_labels_of_platforms():
    listed = re.search(r"\(\?:((?:[a-z]+\|)+[a-z]+)\)\\\.\[a-z\]\{2\}", platforms.LINKEDIN_HOST_PATTERN)
    assert listed is not None and set(listed.group(1).split("|")) == set(platforms.SECOND_LEVEL)


@pytest.mark.parametrize("url", ["https://lnkd.in/abc", "https://media.licdn.com/x", "https://linkedin.de/jobs/view/1", "https://www.linkedin.co.uk/jobs/view/1"])
def test_suggest_link_refuses_every_linkedin_host(tmp_path, url):
    from tests.test_candidates import link_job, link_run, write_link, TODAY

    job = link_job(tmp_path)
    run = link_run(tmp_path, job)
    write_link(tmp_path, run, url)
    with pytest.raises(ValueError, match="LinkedIn"):
        candidates.suggest_link(tmp_path, run, TODAY)


@pytest.mark.parametrize("url", ["https://lnkd.in/abc", "https://media.licdn.com/x", "https://www.linkedin.de/jobs/view/1"])
def test_a_job_with_only_a_linkedin_url_has_no_company_link_to_open(url):
    assert apply_record.usable_apply_url({"apply_url": None, "urls": [url]}) is None
    assert apply_record.usable_apply_url({"apply_url": None, "urls": [url, "https://jobs.acme.example/vp"]}) == "https://jobs.acme.example/vp"


# ---- F5: one list of wildcard-DNS loopback names ----

def test_the_schema_and_the_hook_share_one_list():
    from tests.test_runner_find_guard import guard

    assert guard.WILDCARD_LOOPBACK_SUFFIXES == platforms.WILDCARD_LOOPBACK_DOMAINS == candidates_schema.WILDCARD_LOOPBACK
    assert {"nip.io", "sslip.io", "localtest.me", "lvh.me", "localho.st", "traefik.me", "xip.io", "vcap.me", "lacolhost.com", "1u.ms"} == set(platforms.WILDCARD_LOOPBACK_DOMAINS)


@pytest.mark.parametrize("url", [
    "http://127.0.0.1.vcap.me:4827/api/health", "http://127-0-0-1.1u.ms:4827/", "http://lacolhost.com:4827/", "http://app.lacolhost.com/", "http://127.0.0.1.xip.io/",
    "http://127.0.0.1.nip.io:4827/", "http://localtest.me/",
])
def test_an_item_url_on_any_wildcard_loopback_name_is_refused(url):
    with pytest.raises(ValueError, match="this machine or a private network"):
        candidates_schema.clean_link(url, "url")
