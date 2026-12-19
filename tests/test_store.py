import io
from datetime import date

import pytest

from jobfinder import cli, frontmatter, history, store
from jobfinder.store import Posting, TrackerError

TODAY = date(2026, 10, 10)


def posting(**overrides):
    args = dict(
        company="Acme AI",
        title="VP, Engineering",
        url="https://boards.greenhouse.io/acme/jobs/1",
        source="ats",
        source_id="greenhouse:acme:1",
        location="Remote - US",
        comp_posted="$260,000 - $320,000",
        description="Lead engineering.",
    )
    args.update(overrides)
    return Posting(**args)


def meta_of(path):
    return frontmatter.read(path / "job.md").meta


def test_upsert_creates_job_with_jd(tmp_path):
    path, outcome = store.upsert_job(tmp_path, posting(), TODAY)
    assert outcome == "new"
    assert path.name == "2026-10-10-acme-ai-vp-engineering"
    meta = meta_of(path)
    assert (meta["status"], meta["remote"], meta["comp_flag"], meta["base_max"]) == ("found", "remote-us", "pass", 320000)
    assert "Lead engineering." in (path / "jd.md").read_text()


def test_upsert_same_posting_twice_is_unchanged(tmp_path):
    store.upsert_job(tmp_path, posting(), TODAY)
    _, outcome = store.upsert_job(tmp_path, posting(), TODAY)
    assert outcome == "unchanged"
    assert len(store.load_jobs(tmp_path)) == 1


def test_upsert_merges_cross_source_duplicate(tmp_path):
    store.upsert_job(tmp_path, posting(title="Sr. Director, AI Platform (Remote)"), TODAY)
    path, outcome = store.upsert_job(
        tmp_path,
        posting(
            title="Senior Director of AI Platform - Remote, US",
            url="https://www.linkedin.com/jobs/view/4012345678",
            source="linkedin-alert",
            source_id="linkedin:4012345678",
        ),
        TODAY,
    )
    assert outcome == "merged"
    meta = meta_of(path)
    assert meta["source_ids"] == ["greenhouse:acme:1", "linkedin:4012345678"]
    assert meta["sources"] == ["ats", "linkedin-alert"]
    assert len(meta["urls"]) == 2


def test_upsert_folder_name_collision_gets_suffix(tmp_path):
    first, _ = store.upsert_job(
        tmp_path, posting(title="Director of Engineering, Agent Platform and Developer Experience"), TODAY
    )
    second, outcome = store.upsert_job(
        tmp_path,
        posting(title="Director of Engineering, Agent Platform and Developer Tools", source_id="lever:acme:9", url="u2"),
        TODAY,
    )
    assert outcome == "new"
    assert second.name == first.name + "-2"


@pytest.mark.parametrize(
    "location,explicit,expected",
    [
        ("Remote - US", None, "remote-us"),
        ("Remote (Canada)", None, "unknown"),
        ("Hybrid - Shelbyville, MI", None, "hybrid"),
        ("On-site, San Francisco", None, "onsite"),
        ("San Francisco, CA", None, "unknown"),
        ("Anywhere", "remote-us", "remote-us"),
    ],
)
def test_infer_remote(location, explicit, expected):
    assert store.infer_remote(location, explicit) == expected


def test_set_status_enforces_transitions(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    with pytest.raises(TrackerError, match="allowed: scored, skip"):
        store.set_status(tmp_path, path.name, "offer", TODAY)


def test_set_status_applied_sets_follow_up(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    for status in ["scored", "pursue", "tailored", "applied"]:
        store.set_status(tmp_path, path.name, status, TODAY, {"apply_method": "ats"} if status == "applied" else None)
    meta = meta_of(path)
    assert meta["applied_on"] == TODAY
    assert meta["next_action_due"] == date(2026, 10, 17)


def test_update_fields_rejects_invalid_values(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    with pytest.raises(TrackerError, match="next_action_due"):
        store.update_fields(tmp_path, path.name, {"next_action_due": "soon"}, TODAY)
    with pytest.raises(TrackerError, match="use set-status"):
        store.update_fields(tmp_path, path.name, {"status": "offer"}, TODAY)


def test_record_score_moves_found_to_scored(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    store.record_score(tmp_path, path.name, 82, "pursue", ["strong fit"], TODAY)
    meta = meta_of(path)
    assert (meta["status"], meta["score"], meta["score_band"]) == ("scored", 82, "pursue")
    assert meta["next_action"].startswith("decide")


def test_resolve_job_by_unique_fragment(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    assert store.resolve_job(tmp_path, "acme-ai") == path
    with pytest.raises(TrackerError, match="no job"):
        store.resolve_job(tmp_path, "nothing")


def test_add_message_is_idempotent_on_gmail_message_id(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    kwargs = dict(direction="in", channel="email", on=TODAY, counterpart="recruiter@acme.ai",
                  subject="Next steps", body="Can we talk?", gmail_message_id="abc123")
    first, created1 = store.add_message(tmp_path, path.name, **kwargs)
    second, created2 = store.add_message(tmp_path, path.name, **kwargs)
    assert (created1, created2) == (True, False)
    assert first == second
    assert len(list((path / "messages").glob("*.md"))) == 1


def test_add_contact_merges_by_slug(tmp_path):
    store.add_contact(tmp_path, name="Jane Doe", kind="recruiter", company="Heidrick", today=TODAY)
    p = store.add_contact(tmp_path, name="Jane Doe", kind="recruiter", email="jane@h.com", jobs=["j1"], today=TODAY)
    meta = frontmatter.read(p).meta
    assert (meta["company"], meta["email"], meta["jobs"]) == ("Heidrick", "jane@h.com", ["j1"])
    assert store.contacts_at(tmp_path, "heidrick") == [p]


def test_match_jobs_by_company_name(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    assert store.match_jobs(tmp_path, "Your application to Acme AI was received") == [path.name]
    assert store.match_jobs(tmp_path, "no-reply@acmeai.com") == [path.name]
    assert store.match_jobs(tmp_path, "Globex update") == []


def test_load_jobs_skips_non_utf8_job_file(tmp_path):
    store.upsert_job(tmp_path, posting(), TODAY)
    bad = store.jobs_dir(tmp_path) / "2026-10-10-bad-job"
    bad.mkdir(parents=True)
    (bad / "job.md").write_bytes(b"\xff\xfe---")
    loaded = store.load_jobs(tmp_path)
    assert [p.name for p, _ in loaded] == ["2026-10-10-acme-ai-vp-engineering"]


# ---- fix round 1 ----
def _co(tmp_path, company, title="Engineer", sid="x:1"):
    path, _ = store.upsert_job(tmp_path, posting(company=company, title=title, source_id=sid, url=f"https://x/{sid}"), TODAY)
    return path


@pytest.mark.parametrize(
    "company,text",
    [
        ("AI", "Fwd: interview request from Globex email"),
        ("Box", "check your inbox"),
        ("Meta", "metadata"),
    ],
)
def test_match_jobs_no_substring_false_positives(tmp_path, company, text):
    _co(tmp_path, company)
    assert store.match_jobs(tmp_path, text) == []


def test_match_jobs_word_boundary_positive(tmp_path):
    path = _co(tmp_path, "Box")
    assert store.match_jobs(tmp_path, "Update from Box today") == [path.name]


def test_add_message_skips_unparseable_existing_message(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    (path / "messages").mkdir()
    (path / "messages" / "bad.md").write_bytes(b"\xff\xfe---")
    _, created = store.add_message(tmp_path, path.name, direction="in", channel="email", on=TODAY,
                                   counterpart="a@b.c", subject="s", body="b", gmail_message_id="m1")
    assert created


def test_null_company_and_title_do_not_crash(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    doc = frontmatter.read(path / "job.md")
    frontmatter.write(path / "job.md", frontmatter.Doc({**doc.meta, "company": None, "title": None}, doc.body))
    assert store.match_jobs(tmp_path, "anything") == []
    assert store.find_job(tmp_path, posting(source_id="other:1")) is None


def test_merge_fills_empty_comp_and_description(tmp_path):
    store.upsert_job(tmp_path, posting(source="linkedin-alert", source_id="linkedin:1", url="https://l/1",
                                       comp_posted=None, description="", location=""), TODAY)
    path, outcome = store.upsert_job(tmp_path, posting(), TODAY)
    assert outcome == "merged"
    meta = meta_of(path)
    assert (meta["comp_flag"], meta["base_max"], meta["remote"]) == ("pass", 320000, "remote-us")
    assert "Lead engineering." in (path / "jd.md").read_text()


@pytest.mark.parametrize(
    "location,expected",
    [("Hybrid remote - NYC", "hybrid"), ("Remote - Brazil", "unknown"), ("On site - Austin", "onsite")],
)
def test_infer_remote_fixes(location, expected):
    assert store.infer_remote(location) == expected


def test_add_contact_note_not_duplicated(tmp_path):
    store.add_contact(tmp_path, name="Jane Doe", kind="recruiter", notes="intro", today=TODAY)
    p = store.add_contact(tmp_path, name="Jane Doe", kind="recruiter", notes="intro", today=TODAY)
    assert p.read_text().count("- 2026-10-10: intro") == 1


def test_add_message_without_gmail_id_is_idempotent(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    kw = dict(direction="out", channel="linkedin", on=TODAY, counterpart="Jane", subject="Hello", body="hi")
    a, c1 = store.add_message(tmp_path, path.name, **kw)
    b, c2 = store.add_message(tmp_path, path.name, **kw)
    assert (c1, c2, a) == (True, False, b)


def test_terminal_status_clears_follow_up(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    for status in ["scored", "pursue", "tailored", "applied"]:
        store.set_status(tmp_path, path.name, status, TODAY)
    assert meta_of(path)["next_action_due"] is not None
    store.set_status(tmp_path, path.name, "rejected", TODAY)
    meta = meta_of(path)
    assert (meta["next_action"], meta["next_action_due"]) == (None, None)


def test_update_fields_rejects_unknown_and_protected_keys(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    for key in ("id", "found", "source_ids", "junk"):
        with pytest.raises(TrackerError, match=key):
            store.update_fields(tmp_path, path.name, {key: "x"}, TODAY)
    store.update_fields(tmp_path, path.name, {"next_action": "call"}, TODAY)
    assert meta_of(path)["next_action"] == "call"


def test_url_tracking_params_ignored(tmp_path):
    store.upsert_job(tmp_path, posting(url="https://l/jobs/1?trackingId=a"), TODAY)
    path, outcome = store.upsert_job(tmp_path, posting(url="https://l/jobs/1?trackingId=b"), TODAY)
    assert outcome == "unchanged"
    assert meta_of(path)["urls"] == ["https://l/jobs/1"]


@pytest.mark.parametrize("ref", ["", "../x", "a/b", ".."])
def test_resolve_job_rejects_bad_refs(tmp_path, ref):
    store.upsert_job(tmp_path, posting(), TODAY)
    with pytest.raises(TrackerError):
        store.resolve_job(tmp_path, ref)


# ---- fix round 2 ----
def test_url_keeps_job_identifying_query(tmp_path):
    store.upsert_job(tmp_path, posting(url="https://acme.com/careers/job?gh_jid=1", source_id="a:1"), TODAY)
    path, outcome = store.upsert_job(
        tmp_path, posting(url="https://acme.com/careers/job?gh_jid=2", source_id="a:1"), TODAY
    )
    assert outcome == "merged"
    assert meta_of(path)["urls"] == ["https://acme.com/careers/job?gh_jid=1", "https://acme.com/careers/job?gh_jid=2"]


def test_clean_url_rules():
    assert store._clean_url("https://mail.google.com/mail/u/0/#inbox/abc") == "https://mail.google.com/mail/u/0/#inbox/abc"
    assert store._clean_url("https://l.com/jobs/view/123/?trackingId=a&refId=b") == "https://l.com/jobs/view/123/"
    assert store._clean_url("https://l.com/j?x=1&utm_source=z&gh_jid=5&ref=q") == "https://l.com/j?x=1&gh_jid=5"


def test_merge_keeps_hand_written_jd(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(source="linkedin-alert", source_id="l:1", url="https://l/1", description=""), TODAY)
    (path / "jd.md").write_text("# my notes\nPasted JD", encoding="utf-8")
    store.upsert_job(tmp_path, posting(), TODAY)
    assert (path / "jd.md").read_text() == "# my notes\nPasted JD"


def test_match_jobs_ignores_platform_urls(tmp_path):
    _co(tmp_path, "LinkedIn", sid="x:1")
    _co(tmp_path, "Google", title="Other Role", sid="x:2")
    assert store.match_jobs(tmp_path, "see https://www.linkedin.com/in/jane and calendar.google.com/event") == []
    assert store.match_jobs(tmp_path, "from jane@linkedin.com") == []


def test_match_jobs_sender_address_still_matches(tmp_path):
    path = _co(tmp_path, "Acme AI")
    assert store.match_jobs(tmp_path, "From: <no-reply@acmeai.com>,") == [path.name]


def test_add_message_same_day_different_body_is_distinct(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    kw = dict(direction="in", channel="email", on=TODAY, counterpart="r@x.com", subject="Hi")
    store.add_message(tmp_path, path.name, body="first", **kw)
    _, created = store.add_message(tmp_path, path.name, body="second", **kw)
    _, again = store.add_message(tmp_path, path.name, body="second", **kw)
    assert (created, again) == (True, False)
    assert len(list((path / "messages").glob("*.md"))) == 2


def test_match_jobs_name_ending_in_punctuation(tmp_path):
    path = _co(tmp_path, "Acme Inc.")
    assert store.match_jobs(tmp_path, "Thanks from Acme Inc. recruiting") == [path.name]


def test_contact_note_dedupe_is_whole_line(tmp_path):
    store.add_contact(tmp_path, name="Jane Doe", kind="recruiter", notes="intro call", today=TODAY)
    p = store.add_contact(tmp_path, name="Jane Doe", kind="recruiter", notes="intro", today=TODAY)
    assert "- 2026-10-10: intro\n" in p.read_text()


def test_skip_to_pursue_sets_next_action(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    store.set_status(tmp_path, path.name, "skip", TODAY)
    store.set_status(tmp_path, path.name, "pursue", TODAY)
    assert meta_of(path)["next_action"] == "tailor resume"


def test_upsert_new_job_has_apply_url_default_none(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    meta = meta_of(path)
    assert "apply_url" in meta and meta["apply_url"] is None


def test_update_sets_apply_url(tmp_path, capsys):
    from jobfinder import cli

    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    url = "https://boards.greenhouse.io/acme/jobs/123"
    code = cli.main(["--root", str(tmp_path), "update", path.name, "--field", f"apply_url={url}"])
    assert code == 0, capsys.readouterr().err
    assert meta_of(path)["apply_url"] == url


def test_update_apply_url_drops_tracking_params_but_keeps_identifying_ones(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    store.update_fields(tmp_path, path.name, {"apply_url": "https://careers.example.com/apply?utm_source=li&gh_jid=7&ref=abc&trk=x"}, TODAY)
    assert meta_of(path)["apply_url"] == "https://careers.example.com/apply?gh_jid=7"


def test_update_refuses_a_link_with_credentials_and_never_echoes_them(tmp_path, capsys):
    from jobfinder import cli

    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    for field in ("apply_url", "apply_url_suggested"):
        for bad in ("https://user:hunter2-secret@careers.example.com/apply", "https://token-only@careers.example.com/apply"):
            with pytest.raises(TrackerError, match=field) as raised:
                store.update_fields(tmp_path, path.name, {field: bad}, TODAY)
            assert "hunter2-secret" not in str(raised.value) and "token-only" not in str(raised.value)
    code = cli.main(["--root", str(tmp_path), "update", path.name, "--field", "apply_url=https://user:pw@careers.example.com/apply"])
    assert code == 2 and meta_of(path)["apply_url"] is None
    assert "pw@" not in capsys.readouterr().err


def test_update_apply_url_none_still_clears_it(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    store.update_fields(tmp_path, path.name, {"apply_url": "https://careers.example.com/apply"}, TODAY)
    store.update_fields(tmp_path, path.name, {"apply_url": None}, TODAY)
    assert meta_of(path)["apply_url"] is None


def test_new_job_has_no_apply_url_source_or_suggestion(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    meta = meta_of(path)
    assert meta["apply_url_source"] is None and meta["apply_url_suggested"] is None


def test_update_apply_url_records_owner_as_source_unless_told(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    store.update_fields(tmp_path, path.name, {"apply_url": "https://careers.example.com/apply/1"}, TODAY)
    assert meta_of(path)["apply_url_source"] == "owner"
    store.update_fields(
        tmp_path, path.name, {"apply_url": "https://careers.example.com/apply/2", "apply_url_source": "extension"}, TODAY,
    )
    assert meta_of(path)["apply_url_source"] == "extension"
    # the same link again changes nothing about where it came from
    store.update_fields(tmp_path, path.name, {"apply_url": "https://careers.example.com/apply/2"}, TODAY)
    assert meta_of(path)["apply_url_source"] == "extension"
    # an unrelated edit leaves the source alone; clearing the link clears the source
    store.update_fields(tmp_path, path.name, {"resume_version": "research-lab"}, TODAY)
    assert meta_of(path)["apply_url_source"] == "extension"
    store.update_fields(tmp_path, path.name, {"apply_url": None}, TODAY)
    assert meta_of(path)["apply_url_source"] is None


def test_a_write_that_sets_apply_url_settles_the_pending_suggestion(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    suggestion = "https://careers.example.com/apply/9"
    store.update_fields(tmp_path, path.name, {"apply_url_suggested": suggestion}, TODAY)
    assert meta_of(path)["apply_url_suggested"] == suggestion
    store.update_fields(tmp_path, path.name, {"resume_version": "research-lab"}, TODAY)
    assert meta_of(path)["apply_url_suggested"] == suggestion  # an unrelated edit leaves it
    store.update_fields(tmp_path, path.name, {"apply_url": "https://careers.example.com/apply/1"}, TODAY)
    assert meta_of(path)["apply_url_suggested"] is None
    # naming the suggestion in the same write keeps what was named
    store.update_fields(tmp_path, path.name, {"apply_url": "https://careers.example.com/apply/2", "apply_url_suggested": suggestion}, TODAY)
    assert meta_of(path)["apply_url_suggested"] == suggestion


def test_set_status_with_an_apply_url_settles_the_suggestion_and_cleans_it(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    store.update_fields(tmp_path, path.name, {"apply_url_suggested": "https://careers.example.com/apply/9"}, TODAY)
    store.set_status(tmp_path, path.name, "skip", TODAY, {"apply_url": "https://careers.example.com/apply/1?utm_source=li&gh_jid=7"})
    meta = meta_of(path)
    assert meta["apply_url"] == "https://careers.example.com/apply/1?gh_jid=7"
    assert meta["apply_url_source"] == "owner" and meta["apply_url_suggested"] is None


def test_update_drops_tracking_params_from_the_suggested_link(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    store.update_fields(tmp_path, path.name, {"apply_url_suggested": "https://careers.example.com/apply?utm_source=li&gh_jid=7&ref=abc&trk=x"}, TODAY)
    assert meta_of(path)["apply_url_suggested"] == "https://careers.example.com/apply?gh_jid=7"


def test_a_source_without_a_link_is_refused_on_update(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    with pytest.raises(store.TrackerError, match="apply_url_source"):
        store.update_fields(tmp_path, path.name, {"apply_url_source": "owner"}, TODAY)
    assert meta_of(path)["apply_url_source"] is None


def test_job_keys_match_new_job_meta(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    assert set(meta_of(path)) == store.JOB_KEYS


def test_infer_remote_us_signal_beats_non_us_token():
    assert store.infer_remote("Remote - US or Canada") == "remote-us"
    assert store.infer_remote("Remote - Canada") == "unknown"


@pytest.mark.parametrize("bad", [{"found": date(2026, 1, 1)}, {"bogus": 1}, {"id": "x"}])
def test_set_status_rejects_protected_and_unknown_updates(tmp_path, bad):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    before = (path / "job.md").read_text()
    with pytest.raises(TrackerError):
        store.set_status(tmp_path, path.name, "pursue", TODAY, bad)
    assert (path / "job.md").read_text() == before


def test_screen_after_applied_clears_follow_up(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    for status in ["scored", "pursue", "tailored", "applied", "screen"]:
        store.set_status(tmp_path, path.name, status, TODAY)
    meta = meta_of(path)
    assert (meta["next_action"], meta["next_action_due"]) == (None, None)


def test_screen_keeps_next_action_the_caller_supplies(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    for status in ["scored", "pursue", "tailored", "applied"]:
        store.set_status(tmp_path, path.name, status, TODAY)
    store.set_status(tmp_path, path.name, "screen", TODAY, {"next_action": "prep call", "next_action_due": date(2026, 10, 14)})
    meta = meta_of(path)
    assert (meta["next_action"], meta["next_action_due"]) == ("prep call", date(2026, 10, 14))


def test_pursue_default_next_action_survives_clearing(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    store.set_status(tmp_path, path.name, "scored", TODAY)
    store.set_status(tmp_path, path.name, "pursue", TODAY)
    assert meta_of(path)["next_action"] == "tailor resume"


def test_contacts_at_matches_whole_words_only(tmp_path):
    ai = store.add_contact(tmp_path, name="A One", kind="recruiter", company="AI", today=TODAY)
    ramp = store.add_contact(tmp_path, name="B Two", kind="recruiter", company="Ramp", today=TODAY)
    rampart = store.add_contact(tmp_path, name="C Three", kind="recruiter", company="Rampart Labs", today=TODAY)
    zetaai = store.add_contact(tmp_path, name="D Four", kind="recruiter", company="ZetaAI", today=TODAY)
    assert store.contacts_at(tmp_path, "ai") == [ai]
    assert store.contacts_at(tmp_path, "Ramp") == [ramp]
    assert store.contacts_at(tmp_path, "rampart") == [rampart]
    assert store.contacts_at(tmp_path, "ZetaAI") == [zetaai]
    assert store.contacts_at(tmp_path, "Acme AI") == []


def test_find_job_loads_the_tree_once(tmp_path, monkeypatch):
    store.upsert_job(tmp_path, posting(), TODAY)
    calls = []
    real = store.load_jobs
    monkeypatch.setattr(store, "load_jobs", lambda root: calls.append(root) or real(root))
    assert store.find_job(tmp_path, posting(source_id="other:1")) is not None
    assert len(calls) == 1


def _history(path):
    return meta_of(path)["history"]


def test_set_status_appends_a_status_entry_with_from_to_and_via(tmp_path, monkeypatch):
    monkeypatch.setenv("JF_VIA", "manager")
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    store.record_score(tmp_path, path.name, 80, "pursue", ["fit"], TODAY)
    store.set_status(tmp_path, path.name, "pursue", date(2026, 10, 11))
    assert _history(path)[-1] == {"date": date(2026, 10, 11), "kind": "status", "via": "manager", "from": "scored", "to": "pursue"}


def test_set_status_via_argument_beats_the_environment(tmp_path, monkeypatch):
    monkeypatch.setenv("JF_VIA", "manager")
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    store.set_status(tmp_path, path.name, "scored", TODAY, via="panel")
    assert _history(path)[-1]["via"] == "panel"


def test_set_status_defaults_via_to_cli(tmp_path, monkeypatch):
    monkeypatch.delenv("JF_VIA", raising=False)
    monkeypatch.delenv("JF_RUN_KIND", raising=False)
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    store.set_status(tmp_path, path.name, "scored", TODAY)
    assert _history(path)[-1]["via"] == "cli"


def test_set_status_note_is_kept_and_must_be_one_line(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    store.set_status(tmp_path, path.name, "scored", TODAY, note="called the recruiter")
    assert _history(path)[-1]["note"] == "called the recruiter"
    before = (path / "job.md").read_text()
    with pytest.raises(TrackerError, match="note"):
        store.set_status(tmp_path, path.name, "pursue", TODAY, note="a\nb")
    assert (path / "job.md").read_text() == before


def test_set_status_refused_transition_appends_nothing(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    before = (path / "job.md").read_text()
    with pytest.raises(TrackerError):
        store.set_status(tmp_path, path.name, "offer", TODAY, note="nope")
    assert (path / "job.md").read_text() == before
    assert len(_history(path)) == 1


def test_upsert_new_job_has_one_status_entry_and_merge_adds_none(tmp_path, monkeypatch):
    monkeypatch.setenv("JF_VIA", "find-jobs")
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    assert _history(path) == [{"date": TODAY, "kind": "status", "via": "find-jobs", "from": None, "to": "found"}]
    again, outcome = store.upsert_job(tmp_path, posting(source="linkedin-alert", source_id="linkedin:1", url="https://l/1"), date(2026, 10, 12))
    assert again == path and outcome == "merged"
    assert len(_history(path)) == 1


def test_every_entry_written_round_trips_through_validate_history(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    store.set_status(tmp_path, path.name, "scored", TODAY, note="x")
    store.set_status(tmp_path, path.name, "pursue", TODAY)
    assert len(_history(path)) == 3
    assert history.validate_history(_history(path)) == []


def test_set_status_blank_note_is_dropped(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    store.set_status(tmp_path, path.name, "scored", TODAY, note="  ")
    assert "note" not in _history(path)[-1]


def test_record_score_from_found_appends_a_status_entry(tmp_path, monkeypatch):
    monkeypatch.setenv("JF_VIA", "manager")
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    store.record_score(tmp_path, path.name, 80, "pursue", ["fit"], date(2026, 10, 11))
    assert len(_history(path)) == 2
    assert _history(path)[-1] == {"date": date(2026, 10, 11), "kind": "status", "via": "manager", "from": "found", "to": "scored"}
    assert history.validate_history(_history(path)) == []


def test_record_score_on_an_already_scored_job_appends_nothing(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    store.record_score(tmp_path, path.name, 80, "pursue", ["fit"], TODAY)
    store.record_score(tmp_path, path.name, 60, "review", ["less"], TODAY)
    assert len(_history(path)) == 2
    assert meta_of(path)["score"] == 60


def test_record_score_on_a_later_status_appends_nothing(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    store.set_status(tmp_path, path.name, "skip", TODAY)
    store.record_score(tmp_path, path.name, 10, "skip", ["no"], TODAY)
    assert len(_history(path)) == 2
    assert meta_of(path)["status"] == "skip"


# --- reminder commands: dismiss, snooze, followed-up, undo ---


def _applied_job(tmp_path, due=date(2026, 10, 20)):
    """An applied job whose reminder is 'follow up if no response' due `due`; returns its folder."""
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    for status in ["scored", "pursue", "tailored", "applied"]:
        store.set_status(tmp_path, path.name, status, TODAY)
    store.update_fields(tmp_path, path.name, {"next_action_due": due}, TODAY)
    return path


def _history(path):
    return meta_of(path)["history"]


def _assert_valid_history(path):
    assert history.validate_history(_history(path)) == []


NOW = date(2026, 10, 25)


def test_dismiss_clears_the_reminder_and_records_what_it_cleared(tmp_path):
    path = _applied_job(tmp_path)
    store.dismiss_action(tmp_path, path.name, "  not worth chasing  ", NOW)
    meta = meta_of(path)
    assert (meta["next_action"], meta["next_action_due"]) == (None, None)
    assert meta["updated"] == NOW
    assert _history(path)[-1] == {
        "date": NOW, "kind": "dismissed", "via": "cli", "note": "not worth chasing",
        "action": "follow up if no response", "due": date(2026, 10, 20),
    }
    _assert_valid_history(path)


def test_dismiss_with_a_blank_reason_records_no_note(tmp_path):
    path = _applied_job(tmp_path)
    store.dismiss_action(tmp_path, path.name, "   ", NOW)
    assert "note" not in _history(path)[-1]
    _assert_valid_history(path)


def test_snooze_moves_the_due_date_and_keeps_the_action(tmp_path):
    path = _applied_job(tmp_path)
    store.snooze_action(tmp_path, path.name, date(2026, 11, 8), NOW, "after the holiday")
    meta = meta_of(path)
    assert (meta["next_action"], meta["next_action_due"]) == ("follow up if no response", date(2026, 11, 8))
    assert _history(path)[-1] == {
        "date": NOW, "kind": "snoozed", "via": "cli", "note": "after the holiday",
        "action": "follow up if no response", "from_due": date(2026, 10, 20), "to_due": date(2026, 11, 8),
    }
    _assert_valid_history(path)


def test_snooze_refuses_a_date_in_the_past(tmp_path):
    path = _applied_job(tmp_path)
    before = (path / "job.md").read_text()
    with pytest.raises(TrackerError, match="in the past"):
        store.snooze_action(tmp_path, path.name, date(2026, 10, 24), NOW)
    assert (path / "job.md").read_text() == before
    store.snooze_action(tmp_path, path.name, NOW, NOW)  # today itself is allowed


def test_followed_up_defaults_to_seven_days_and_keeps_the_text(tmp_path):
    path = _applied_job(tmp_path)
    store.mark_followed_up(tmp_path, path.name, NOW)
    meta = meta_of(path)
    assert (meta["next_action"], meta["next_action_due"]) == ("follow up if no response", date(2026, 11, 1))
    assert _history(path)[-1] == {
        "date": NOW, "kind": "followed-up", "via": "cli",
        "action": "follow up if no response", "prev_due": date(2026, 10, 20), "next_due": date(2026, 11, 1),
    }
    _assert_valid_history(path)


def test_followed_up_with_no_action_falls_back_to_the_default_text(tmp_path):
    path = _applied_job(tmp_path)
    store.dismiss_action(tmp_path, path.name, "pause", NOW)
    store.mark_followed_up(tmp_path, path.name, NOW, "sent a nudge")
    assert meta_of(path)["next_action"] == "follow up if no response"
    last = _history(path)[-1]
    assert (last["note"], last["action"], last["prev_due"]) == ("sent a nudge", "follow up if no response", None)
    _assert_valid_history(path)


def test_followed_up_honours_next_due(tmp_path):
    path = _applied_job(tmp_path)
    store.mark_followed_up(tmp_path, path.name, NOW, next_due=date(2026, 11, 15))
    assert meta_of(path)["next_action_due"] == date(2026, 11, 15)
    assert _history(path)[-1]["next_due"] == date(2026, 11, 15)
    with pytest.raises(TrackerError, match="in the past"):
        store.mark_followed_up(tmp_path, path.name, NOW, next_due=date(2026, 10, 1))


def test_undo_restores_a_dismissed_reminder_and_records_the_ref(tmp_path):
    path = _applied_job(tmp_path)
    store.dismiss_action(tmp_path, path.name, "pause", NOW)
    ref = len(_history(path)) - 1
    store.undo_history(tmp_path, path.name, ref, NOW)
    meta = meta_of(path)
    assert (meta["next_action"], meta["next_action_due"]) == ("follow up if no response", date(2026, 10, 20))
    assert _history(path)[-1] == {"date": NOW, "kind": "undone", "via": "cli", "ref": ref}
    _assert_valid_history(path)


def test_undo_restores_a_snoozed_due_date(tmp_path):
    path = _applied_job(tmp_path)
    store.snooze_action(tmp_path, path.name, date(2026, 11, 8), NOW)
    store.undo_history(tmp_path, path.name, len(_history(path)) - 1, NOW)
    meta = meta_of(path)
    assert (meta["next_action"], meta["next_action_due"]) == ("follow up if no response", date(2026, 10, 20))
    _assert_valid_history(path)


def test_undo_refuses_a_status_entry_and_a_second_undo(tmp_path):
    path = _applied_job(tmp_path)
    store.dismiss_action(tmp_path, path.name, "pause", NOW)
    ref = len(_history(path)) - 1
    with pytest.raises(TrackerError, match="only a dismissed, snoozed or comment entry"):
        store.undo_history(tmp_path, path.name, 0, NOW)  # a status entry
    store.undo_history(tmp_path, path.name, ref, NOW)
    before = (path / "job.md").read_text()
    with pytest.raises(TrackerError, match="already undone"):
        store.undo_history(tmp_path, path.name, ref, NOW)
    with pytest.raises(TrackerError, match="only a dismissed, snoozed or comment entry"):
        store.undo_history(tmp_path, path.name, ref + 1, NOW)  # the undone entry itself
    for bad in (99, -1):
        with pytest.raises(TrackerError, match="no history entry"):
            store.undo_history(tmp_path, path.name, bad, NOW)
    assert (path / "job.md").read_text() == before


def test_a_new_dismissal_after_an_undo_can_itself_be_undone(tmp_path):
    path = _applied_job(tmp_path)
    store.dismiss_action(tmp_path, path.name, "one", NOW)
    store.undo_history(tmp_path, path.name, len(_history(path)) - 1, NOW)
    store.dismiss_action(tmp_path, path.name, "two", NOW)
    store.undo_history(tmp_path, path.name, len(_history(path)) - 1, NOW)
    _assert_valid_history(path)


def test_reminder_commands_refuse_a_closed_job(tmp_path):
    path = _applied_job(tmp_path)
    store.dismiss_action(tmp_path, path.name, "pause", NOW)
    ref = len(_history(path)) - 1
    store.set_status(tmp_path, path.name, "rejected", NOW)
    before = (path / "job.md").read_text()
    calls = [
        lambda: store.dismiss_action(tmp_path, path.name, "x", NOW),
        lambda: store.snooze_action(tmp_path, path.name, date(2026, 12, 1), NOW),
        lambda: store.mark_followed_up(tmp_path, path.name, NOW),
        lambda: store.undo_history(tmp_path, path.name, ref, NOW),
    ]
    for call in calls:
        with pytest.raises(TrackerError, match="closed"):
            call()
    assert (path / "job.md").read_text() == before


def test_reminder_entries_take_the_via_from_the_environment(tmp_path, monkeypatch):
    path = _applied_job(tmp_path)
    monkeypatch.setenv("JF_VIA", "manager")
    store.dismiss_action(tmp_path, path.name, "pause", NOW)
    assert _history(path)[-1]["via"] == "manager"


def test_undo_refuses_when_the_job_moved_on_after_a_dismissal(tmp_path):
    path, _ = store.upsert_job(tmp_path, posting(), TODAY)
    for status in ["scored", "pursue"]:
        store.set_status(tmp_path, path.name, status, TODAY)
    store.dismiss_action(tmp_path, path.name, "pause", NOW)
    ref = len(_history(path)) - 1
    for status in ["tailored", "applied"]:
        store.set_status(tmp_path, path.name, status, NOW)
    before = (path / "job.md").read_bytes()
    with pytest.raises(TrackerError, match=rf"the reminder has changed since entry #{ref}; edit it instead"):
        store.undo_history(tmp_path, path.name, ref, NOW)
    assert (path / "job.md").read_bytes() == before
    assert meta_of(path)["next_action"] == "follow up if no response"


def test_undo_refuses_a_snooze_after_a_later_follow_up(tmp_path):
    path = _applied_job(tmp_path)
    store.snooze_action(tmp_path, path.name, date(2026, 11, 8), NOW)
    ref = len(_history(path)) - 1
    store.mark_followed_up(tmp_path, path.name, NOW)
    before = (path / "job.md").read_bytes()
    with pytest.raises(TrackerError, match="reminder has changed since entry"):
        store.undo_history(tmp_path, path.name, ref, NOW)
    assert (path / "job.md").read_bytes() == before


def test_undo_refuses_after_a_plain_edit_of_the_reminder(tmp_path):
    path = _applied_job(tmp_path)
    store.snooze_action(tmp_path, path.name, date(2026, 11, 8), NOW)
    ref = len(_history(path)) - 1
    store.update_fields(tmp_path, path.name, {"next_action_due": date(2026, 11, 20)}, NOW)
    with pytest.raises(TrackerError, match="reminder has changed since entry"):
        store.undo_history(tmp_path, path.name, ref, NOW)
    store.dismiss_action(tmp_path, path.name, "pause", NOW)
    ref = len(_history(path)) - 1
    store.update_fields(tmp_path, path.name, {"next_action": "ping the recruiter"}, NOW)
    with pytest.raises(TrackerError, match="reminder has changed since entry"):
        store.undo_history(tmp_path, path.name, ref, NOW)


def test_dismiss_and_snooze_refuse_a_job_with_no_reminder(tmp_path):
    path = _applied_job(tmp_path)
    store.dismiss_action(tmp_path, path.name, "pause", NOW)
    before = (path / "job.md").read_bytes()
    with pytest.raises(TrackerError, match="no reminder to dismiss"):
        store.dismiss_action(tmp_path, path.name, "again", NOW)
    with pytest.raises(TrackerError, match="no reminder to snooze"):
        store.snooze_action(tmp_path, path.name, date(2026, 12, 1), NOW)
    assert (path / "job.md").read_bytes() == before


def _legacy_job(tmp_path, job_id, history_value=None, **overrides):
    meta = {
        "id": job_id, "company": "Acme", "title": job_id, "urls": ["https://x/1"], "source_ids": [f"manual:{job_id}"],
        "sources": ["manual"], "location": "Remote - US", "remote": "remote-us", "comp_posted": None, "base_min": None,
        "base_max": None, "found": date(2026, 10, 1), "status": "screen", "score": None, "score_band": None,
        "comp_flag": "unknown", "score_reasons": [], "applied_on": date(2026, 10, 10), "apply_method": "ats",
        "resume_version": None, "contacts": [], "next_action": None, "next_action_due": None, "updated": date(2026, 10, 20),
    }
    meta.update(overrides)
    if history_value is not None:
        meta["history"] = history_value
    job_dir = tmp_path / "tracker" / "jobs" / job_id
    frontmatter.write(job_dir / "job.md", frontmatter.Doc(meta, "## Notes\n"))
    return job_dir


def test_backfill_changes_every_job_once(tmp_path):
    first = _legacy_job(tmp_path, "2026-10-01-a")
    second = _legacy_job(tmp_path, "2026-10-01-b", status="found", applied_on=None)
    assert store.backfill_history(tmp_path, date(2026, 10, 30)) == 2
    assert [e["to"] for e in meta_of(first)["history"]] == ["found", "applied", "screen"]
    assert [e["to"] for e in meta_of(second)["history"]] == ["found"]
    assert meta_of(first)["updated"] == date(2026, 10, 20)  # a backfill is not an edit
    assert store.backfill_history(tmp_path, date(2026, 10, 30)) == 0


def test_backfill_puts_reconstructed_entries_first_and_shifts_every_undone_ref(tmp_path):
    live = [
        history.entry("dismissed", date(2026, 10, 21), "panel", "pause", action="follow up", due=date(2026, 10, 25)),
        history.entry("undone", date(2026, 10, 22), "panel", ref=0),
    ]
    job = _legacy_job(tmp_path, "2026-10-01-a", live, next_action="follow up", next_action_due=date(2026, 10, 25))
    assert store.backfill_history(tmp_path, date(2026, 10, 30)) == 1
    entries = meta_of(job)["history"]
    assert [e["kind"] for e in entries] == ["reconstructed"] * 3 + ["dismissed", "undone"]
    assert entries[3]["note"] == "pause" and entries[4]["ref"] == 3  # still points at the dismissed entry
    assert [e["via"] for e in entries] == ["reconstructed"] * 3 + ["panel", "panel"]  # live entries keep their via
    assert history.validate_history(entries) == []
    assert "already undone" in history.undo_problem(meta_of(job), 3)


def test_backfill_leaves_a_job_with_reconstructed_entries_alone(tmp_path):
    job = _legacy_job(tmp_path, "2026-10-01-a")
    store.backfill_history(tmp_path, date(2026, 10, 30))
    before = (job / "job.md").read_text(encoding="utf-8")
    assert store.backfill_history(tmp_path, date(2026, 10, 30)) == 0
    assert (job / "job.md").read_text(encoding="utf-8") == before


def test_backfill_writes_nothing_when_any_rebuilt_job_is_invalid_and_names_the_jobs_not_their_content(tmp_path):
    good = _legacy_job(tmp_path, "2026-10-01-aaa")
    bad = _legacy_job(tmp_path, "2026-10-01-bbb", status="not-a-status SECRET-VALUE")
    before = {p: (p / "job.md").read_bytes() for p in (good, bad)}
    with pytest.raises(TrackerError) as err:
        store.backfill_history(tmp_path, date(2026, 10, 30))
    assert "2026-10-01-bbb" in str(err.value) and "2026-10-01-aaa" not in str(err.value) and "SECRET-VALUE" not in str(err.value)
    assert {p: (p / "job.md").read_bytes() for p in (good, bad)} == before


def test_backfill_refuses_a_history_that_is_not_a_list_naming_the_job_and_writes_nothing(tmp_path):
    good = _legacy_job(tmp_path, "2026-10-01-aaa")
    bad = _legacy_job(tmp_path, "2026-10-01-bbb", "not a list")
    before = (good / "job.md").read_bytes()
    with pytest.raises(TrackerError, match="2026-10-01-bbb"):
        store.backfill_history(tmp_path, date(2026, 10, 30))
    assert (good / "job.md").read_bytes() == before and meta_of(bad)["history"] == "not a list"


@pytest.mark.parametrize("status", ["ghosted", "rejected", "withdrawn"])
def test_undo_refuses_after_a_dismissal_that_was_followed_by_a_stage_move(tmp_path, status):
    path = _applied_job(tmp_path)
    store.dismiss_action(tmp_path, path.name, "no news", NOW)
    ref = len(_history(path)) - 1
    store.set_status(tmp_path, path.name, status, NOW, note="no news")
    before = (path / "job.md").read_bytes()
    with pytest.raises(TrackerError, match="closed|the stage moved after entry"):
        store.undo_history(tmp_path, path.name, ref, NOW)
    assert (path / "job.md").read_bytes() == before
    assert meta_of(path)["next_action"] is None  # no stale reminder came back


# --- comments (docs/superpowers/plans/2026-11-17-job-comments.md, task 2) ---

def _comments(path):
    return [e for e in _history(path) if e["kind"] == "comment"]


def _reminder(path):
    meta = meta_of(path)
    return meta["status"], meta.get("next_action"), meta.get("next_action_due")


def test_jf_comment_appends_one_entry(tmp_path, capsys, monkeypatch):
    path = _applied_job(tmp_path)
    before = _reminder(path)
    assert cli.main(["--root", str(tmp_path), "comment", path.name, "--note", "First"]) == 0, capsys.readouterr().err
    monkeypatch.setattr("sys.stdin", io.StringIO("Line 1\nLine 2\n"))
    assert cli.main(["--root", str(tmp_path), "comment", path.name, "--note-file", "-"]) == 0, capsys.readouterr().err
    got = _comments(path)
    assert [c["note"] for c in got] == ["First", "Line 1\nLine 2"]
    assert all(c["via"] == "cli" for c in got)
    assert _reminder(path) == before
    _assert_valid_history(path)


def test_jf_comment_refuses_blank_and_long(tmp_path, capsys):
    path = _applied_job(tmp_path)
    before = (path / "job.md").read_text()
    for note in ("   ", "x" * 2001):
        assert cli.main(["--root", str(tmp_path), "comment", path.name, "--note", note]) == 2
    assert (path / "job.md").read_text() == before


def test_jf_comment_unknown_job_exits_2(tmp_path, capsys):
    _applied_job(tmp_path)
    assert cli.main(["--root", str(tmp_path), "comment", "no-such-job", "--note", "hi"]) == 2


def test_comment_and_its_undo_work_on_a_closed_job(tmp_path):
    path = _applied_job(tmp_path)
    store.set_status(tmp_path, path.name, "withdrawn", TODAY)
    store.add_comment(tmp_path, path.name, "they went quiet", NOW)
    ref = len(_history(path)) - 1
    before = _reminder(path)
    store.undo_history(tmp_path, path.name, ref, NOW)
    last = _history(path)[-1]
    assert (last["kind"], last["ref"]) == ("undone", ref)
    assert _reminder(path) == before
    with pytest.raises(TrackerError, match="already undone"):
        store.undo_history(tmp_path, path.name, ref, NOW)
    _assert_valid_history(path)


def test_jf_comment_refuses_what_the_owner_export_would_refuse_naming_only_the_rule(tmp_path, capsys):
    path = _applied_job(tmp_path)
    before = (path / "job.md").read_text()
    assert cli.main(["--root", str(tmp_path), "comment", path.name, "--note", "notes in the private-comp file, zebra-77"]) == 2
    err = capsys.readouterr().err
    assert "references private-comp" in err and "zebra-77" not in err
    assert (path / "job.md").read_text() == before


def test_jf_comment_accepts_money_the_export_redacts(tmp_path, capsys):
    path = _applied_job(tmp_path)
    assert cli.main(["--root", str(tmp_path), "comment", path.name, "--note", "range was $250,000 on the call"]) == 0, capsys.readouterr().err
    assert _comments(path)[-1]["note"] == "range was $250,000 on the call"
