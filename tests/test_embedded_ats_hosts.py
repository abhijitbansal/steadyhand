"""The embedded ATS host list (extension/src/ats-hosts.js mirrors it; extension/test/safety.test.js pins the match)."""

from __future__ import annotations

from jobfinder import platforms


def test_first_host_is_comeet():
    assert platforms.EMBEDDED_ATS_HOSTS[0] == "comeet.co"


def test_fourteen_entries():
    assert len(platforms.EMBEDDED_ATS_HOSTS) == 14


def test_all_lower_case_and_unique():
    hosts = platforms.EMBEDDED_ATS_HOSTS
    assert all(host == host.lower() for host in hosts)
    assert len(set(hosts)) == len(hosts)


def test_none_is_a_linkedin_host():
    assert not any(platforms.is_linkedin_host(host) for host in platforms.EMBEDDED_ATS_HOSTS)
