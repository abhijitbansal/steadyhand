from jobfinder.sources.gmail import build_query, extract_linkedin_job_ids, linkedin_job_url, sender_kind

ALERT = """
Director of Engineering - Acme  https://www.linkedin.com/comm/jobs/view/4012345678/?trackingId=abc
VP Eng https://www.linkedin.com/jobs/view/vp-engineering-at-globex-4098765432?refId=x
dup https://www.linkedin.com/comm/jobs/view/4012345678/
"""


def test_extract_linkedin_job_ids_unique_in_order():
    assert extract_linkedin_job_ids(ALERT) == ["4012345678", "4098765432"]


def test_linkedin_job_url():
    assert linkedin_job_url("4012345678") == "https://www.linkedin.com/jobs/view/4012345678/"


def test_sender_kind():
    assert sender_kind("no-reply@us.greenhouse-mail.io") == "ats:greenhouse"
    assert sender_kind("Acme Talent <notifications@ashbyhq.com>") == "ats:ashby"
    assert sender_kind("jobalerts-noreply@linkedin.com") == "linkedin"
    assert sender_kind("someone@gmail.com") == "personal"
    assert sender_kind("Jane <jane@acme.ai>") == "company:acme.ai"


def test_build_query_adds_after_date():
    assert build_query("from:x", "2026-10-01") == "from:x after:2026/10/01"
    assert build_query("from:x", None) == "from:x newer_than:30d"


def test_sender_kind_uses_real_address_not_display_name():
    assert sender_kind('"jobs@linkedin.com via Greenhouse" <no-reply@greenhouse.io>') == "ats:greenhouse"


def test_sender_kind_unknown_for_garbage():
    assert sender_kind("") == "unknown"
    assert sender_kind("garbage") == "unknown"
    assert sender_kind("Name <nobody>") == "unknown"


def test_reply_query_covers_every_ats_domain():
    from jobfinder.sources.gmail import ATS_DOMAINS, REPLY_QUERY_TEMPLATE

    assert all(domain in REPLY_QUERY_TEMPLATE for domain in ATS_DOMAINS)


def test_build_query_rejects_bad_date():
    import pytest

    for bad in ["10/01/2026", "yesterday", "2026-13-01"]:
        with pytest.raises(ValueError):
            build_query("from:x", bad)
