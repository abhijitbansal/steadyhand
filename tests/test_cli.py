import json

import pytest

from jobfinder import cli


@pytest.fixture
def run(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("JF_TODAY", "2026-10-10")

    def _run(*args, stdin=None):
        if stdin is not None:
            monkeypatch.setattr("sys.stdin", __import__("io").StringIO(stdin))
        code = cli.main(["--root", str(tmp_path), *args])
        captured = capsys.readouterr()
        return code, captured.out, captured.err

    return _run


POSTING = {
    "company": "Acme AI", "title": "VP Engineering", "url": "https://x/1", "source": "manual",
    "source_id": "manual:1", "location": "Remote - US", "comp_posted": "$260K - $300K", "description": "JD",
}


def test_upsert_status_flow_and_index(run, tmp_path):
    code, out, _ = run("upsert", "--json", "-", stdin=json.dumps(POSTING))
    assert code == 0
    job_id = json.loads(out)[0]["id"]
    assert run("score", job_id, "--function", "1", "--company", "0.8", "--title", "1", "--location", "1", "--team", "0.5")[0] == 0
    assert run("set-status", job_id, "pursue", "--next-action", "tailor", "--due", "2026-10-12")[0] == 0
    code, _, err = run("set-status", job_id, "offer")
    assert code == 2 and "allowed" in err
    assert run("validate")[0] == 0
    assert run("index")[0] == 0
    assert "Acme AI" in (tmp_path / "tracker" / "INDEX.md").read_text()


def test_add_message_and_match(run, tmp_path):
    job_id = json.loads(run("upsert", "--json", "-", stdin=json.dumps(POSTING))[1])[0]["id"]
    body = tmp_path / "b.txt"
    body.write_text("Thanks for applying")
    args = ["add-message", job_id, "--direction", "in", "--channel", "email", "--date", "2026-10-10",
            "--counterpart", "no-reply@acme.ai", "--subject", "Received", "--body-file", str(body), "--gmail-id", "m1"]
    assert "created" in run(*args)[1]
    assert "exists" in run(*args)[1]
    code, out, _ = run("match", "Your application to Acme AI")
    assert code == 0 and job_id in out
    assert run("match", "Globex")[0] == 1


def test_guard_exit_codes(run, tmp_path):
    (tmp_path / "profile").mkdir()
    (tmp_path / "profile" / "fact-sheet.md").write_text("$2M+ savings\n")
    clean = tmp_path / "clean.md"
    clean.write_text("Saved $2M+.")
    dirty = tmp_path / "dirty.md"
    dirty.write_text("My salary is low.")
    assert run("guard", str(clean))[0] == 0
    code, out, _ = run("guard", str(dirty))
    assert code == 1 and "comp term" in out


def test_comp_and_state_and_query(run):
    out = run("comp", "$165K - $170K")[1]  # the test floors (conftest TEST_FLOORS): review band
    assert json.loads(out)["comp_flag"] == "review"
    assert run("state", "set", "last_check_email", "2026-10-01")[0] == 0
    assert run("state", "get", "last_check_email")[1].strip() == "2026-10-01"
    assert "after:2026/10/01" in run("gmail-query", "replies")[1]


# ---- fix round 1 ----

def _job(run):
    return json.loads(run("upsert", "--json", "-", stdin=json.dumps(POSTING))[1])[0]["id"]


def _meta(tmp_path, job_id):
    from jobfinder import frontmatter
    return frontmatter.read(tmp_path / "tracker" / "jobs" / job_id / "job.md").meta


def test_error_paths_exit_2_with_stderr(run, tmp_path):
    job_id = json.loads(run("upsert", "--json", "-", stdin=json.dumps(POSTING))[1])[0]["id"]
    (tmp_path / "profile").mkdir()
    (tmp_path / "profile" / "fact-sheet.md").write_text("$2M+ savings\n")
    (tmp_path / "research").mkdir()
    companies = tmp_path / "research" / "companies.yaml"
    companies.write_text("- {name: Acme AI, slug: acme, tier: 1, ats: greenhouse, token: acme}\n")
    unknown_slug = run("fetch-ats", "--company", "nope")
    assert unknown_slug[0] == 2 and "no ATS company with slug nope" in unknown_slug[2]
    companies.write_text("- [unclosed\n")
    cases = [
        ("fetch-ats",),
        ("upsert", "--json", "-"),  # unknown key below
        ("guard", str(tmp_path)),
        ("update", job_id, "--field", "score=abc"),
        ("update", job_id, "--field", "contacts=[unclosed"),
        ("state", "set", "k"),
        ("add-contact", "--name", "X", "--kind", "recruiter", "--job", "no-such-job"),
    ]
    for case in cases:
        stdin = json.dumps({**POSTING, "bogus": 1}) if case[0] == "upsert" else None
        code, out, err = run(*case, stdin=stdin)
        assert code == 2, case
        assert err.startswith("error:"), (case, err)
        assert "error:" not in out


def test_score_restores_a_missing_comp_flag_from_the_stored_range(run, tmp_path):
    """Phase 2 Task 1: jf score recomputes the pay check from base_min/base_max, so a job missing the stored flag is scored
    and the recomputed flag written back (it used to exit 2)."""
    from jobfinder import frontmatter
    job_id = json.loads(run("upsert", "--json", "-", stdin=json.dumps(POSTING))[1])[0]["id"]
    path = tmp_path / "tracker" / "jobs" / job_id / "job.md"
    doc = frontmatter.read(path)
    meta = {k: v for k, v in doc.meta.items() if k != "comp_flag"}
    frontmatter.write(path, frontmatter.Doc(meta, doc.body))
    code, _, _ = run("score", job_id, "--function", "1", "--company", "1", "--title", "1", "--location", "1", "--team", "1")
    assert code == 0 and frontmatter.read(path).meta["comp_flag"] in ("pass", "review", "below-floor", "unknown")


def test_unexpected_exception_exits_2(run, monkeypatch):
    monkeypatch.setattr(cli, "cmd_index", lambda root, args: 1 / 0)
    code, _, err = run("index")
    assert code == 2 and "error: unexpected ZeroDivisionError" in err


def test_list_upsert_is_all_or_nothing(run, tmp_path):
    code, _, err = run("upsert", "--json", "-", stdin=json.dumps([POSTING, {"company": "Globex"}]))
    assert code == 2 and "error:" in err
    assert not (tmp_path / "tracker" / "jobs").exists() or not list((tmp_path / "tracker" / "jobs").iterdir())


def test_list_upsert_valid(run, tmp_path):
    second = {**POSTING, "company": "Globex", "source_id": "manual:2", "url": "https://x/2"}
    code, out, _ = run("upsert", "--json", "-", stdin=json.dumps([POSTING, second]))
    assert code == 0 and len(json.loads(out)) == 2


def test_field_typing(run, tmp_path):
    job_id = _job(run)
    assert run("update", job_id, "--field", "next_action=no")[0] == 0
    assert _meta(tmp_path, job_id)["next_action"] == "no"
    assert run("update", job_id, "--field", "next_action=call: 3pm")[0] == 0
    assert _meta(tmp_path, job_id)["next_action"] == "call: 3pm"
    assert run("update", job_id, "--field", "base_max=300000", "--field", "applied_on=2026-10-01")[0] == 0
    meta = _meta(tmp_path, job_id)
    assert meta["base_max"] == 300000 and isinstance(meta["base_max"], int)
    assert str(meta["applied_on"]) == "2026-10-01"


def test_set_status_protected_field_exit_2(run, tmp_path):
    job_id = json.loads(run("upsert", "--json", "-", stdin=json.dumps(POSTING))[1])[0]["id"]
    path = tmp_path / "tracker" / "jobs" / job_id / "job.md"
    before = path.read_text()
    for field in ("found=2026-01-01", "bogus=1", "id=x"):
        code, _, err = run("set-status", job_id, "pursue", "--field", field)
        assert code == 2 and err.startswith("error:")
    assert path.read_text() == before


def test_add_message_without_body_file_ignores_stdin(run, monkeypatch, tmp_path):
    job_id = _job(run)

    class Boom:
        def read(self):
            raise AssertionError("stdin read")

    monkeypatch.setattr("sys.stdin", Boom())
    code = cli.main(["--root", str(tmp_path), "add-message", job_id, "--direction", "out", "--channel", "email",
                     "--date", "2026-10-10", "--counterpart", "a@b.c", "--subject", "Hi"])
    assert code == 0


def test_add_message_body_file_dash_reads_stdin(run, tmp_path):
    job_id = _job(run)
    code, out, _ = run("add-message", job_id, "--direction", "out", "--channel", "email", "--date", "2026-10-10",
                    "--counterpart", "a@b.c", "--subject", "Hi", "--body-file", "-", stdin="from stdin")
    assert code == 0 and "created" in out
    msg = next((tmp_path / "tracker" / "jobs" / job_id).rglob("*.md"))
    assert msg.exists()


def _fetch_setup(tmp_path, monkeypatch, postings):
    from jobfinder.sources import ats
    (tmp_path / "research").mkdir()
    (tmp_path / "research" / "companies.yaml").write_text(
        "- {name: Acme AI, slug: acme, tier: 1, ats: greenhouse, token: acme}\n")
    monkeypatch.setattr(ats, "fetch_company", lambda company: postings)


def _acme(n, **overrides):
    from jobfinder.store import Posting
    args = dict(company="Acme AI", title="VP Engineering", url=f"https://x/{n}", source="ats",
                source_id=f"greenhouse:acme:{n}", location="Remote - US")
    return Posting(**{**args, **overrides})


def test_fetch_ats_isolates_store_errors(run, tmp_path, monkeypatch):
    _fetch_setup(tmp_path, monkeypatch, [_acme(2, source="bogus-source"), _acme(1)])
    code, out, _ = run("fetch-ats")
    summary = json.loads(out)
    assert code == 0 and len(summary["new"]) == 1 and len(summary["failed"]) == 1
    assert summary["failed"][0].startswith("Acme AI: VP Engineering: ")


def test_fetch_ats_isolates_unexpected_errors(run, tmp_path, monkeypatch):
    _fetch_setup(tmp_path, monkeypatch, [_acme(2, location=None), _acme(1)])
    code, out, _ = run("fetch-ats")
    summary = json.loads(out)
    assert code == 0 and len(summary["new"]) == 1 and len(summary["failed"]) == 1


def test_state_set_requires_value(run):
    assert run("state", "set", "k")[0] == 2


def test_score_reasons_file_dash_and_bullets(run, tmp_path):
    from jobfinder import frontmatter
    job_id = _job(run)
    code, _, _ = run("score", job_id, "--function", "1", "--company", "1", "--title", "1", "--location", "1",
                  "--team", "1", "--reasons-file", "-", stdin="- first\nsecond\n")
    assert code == 0
    assert _meta(tmp_path, job_id)["score_reasons"][-2:] == ["first", "second"]


def test_update_contacts_linkedin_and_render(run, tmp_path):
    job_id = _job(run)
    code, out, _ = run("update", job_id, "--next-action", "ping", "--due", "2026-10-20")
    assert code == 0 and out.strip() == job_id
    meta = _meta(tmp_path, job_id)
    assert meta["next_action"] == "ping" and str(meta["next_action_due"]) == "2026-10-20"
    code, out, _ = run("add-contact", "--name", "Jane Doe", "--kind", "recruiter", "--company", "Acme AI", "--job", job_id[:12])
    assert code == 0 and out.strip().endswith(".md")
    code, out, _ = run("contacts", "Acme AI")
    assert code == 0 and "jane-doe" in out
    code, out, _ = run("linkedin-ids", "-", stdin="https://www.linkedin.com/jobs/view/1234567890/?trk=x")
    assert code == 0 and out.strip() == "1234567890"


def test_render_max_pages(run, tmp_path):
    from jobfinder import render
    try:
        render.find_chrome()
    except render.RenderError:
        pytest.skip("no Chrome")
    html = tmp_path / "a.html"
    html.write_text("<p>hi</p>")
    assert run("render", str(html), "--max-pages", "1")[0] == 0
    assert run("render", str(html), "--max-pages", "0")[0] == 1


def test_render_is_locked_down_by_default_it_refuses_a_page_with_a_frame_and_renders_a_plain_one(run, tmp_path):
    from jobfinder import render
    try:
        render.find_chrome()
    except render.RenderError:
        pytest.skip("no Chrome")
    bad = tmp_path / "bad.html"
    bad.write_text("<!--><iframe src=file:///etc/hosts></iframe>-->")
    code, _, err = run("render", str(bad))
    assert code == 2 and "refusing to render" in err and not bad.with_suffix(".pdf").exists()
    good = tmp_path / "good.html"
    good.write_text("<!doctype html><html><body><p>hi</p></body></html>")
    assert run("render", str(good), "--max-pages", "1")[0] == 0


def test_render_passes_locked_down_unless_trusted_is_named(run, tmp_path, monkeypatch):
    from jobfinder import render
    seen = []
    monkeypatch.setattr(render, "html_to_pdf", lambda html, pdf, chrome=None, **options: (seen.append(options), pdf.write_bytes(b"%PDF /Type /Page")))
    page = tmp_path / "a.html"
    page.write_text("<p>hi</p>")
    assert run("render", str(page))[0] == 0 and run("render", str(page), "--trusted")[0] == 0
    assert seen == [{"locked_down": True}, {"locked_down": False}]


def test_the_old_locked_down_flag_is_rejected_not_silently_ignored(run, tmp_path):
    page = tmp_path / "a.html"
    page.write_text("<p>hi</p>")
    with pytest.raises(SystemExit) as stopped:
        run("render", str(page), "--locked-down")
    assert stopped.value.code == 2


def _no_jobs(tmp_path):
    jobs = tmp_path / "tracker" / "jobs"
    return not jobs.exists() or not list(jobs.iterdir())


@pytest.mark.parametrize("bad", [
    {"source": "bogus"}, {"location": 5}, {"comp_posted": 250000}, {"remote": "mars"}, {"description": 5},
])
def test_list_upsert_validates_every_field_before_writing(run, tmp_path, bad):
    second = {**POSTING, "source_id": "manual:2", "url": "https://x/2", **bad}
    code, _, err = run("upsert", "--json", "-", stdin=json.dumps([POSTING, second]))
    assert code == 2 and err.startswith("error:")
    assert _no_jobs(tmp_path)


def test_upsert_mid_loop_library_error_reports_partial(run, tmp_path, monkeypatch):
    real = cli.store.upsert_job
    calls = []

    def flaky(root, posting, today):
        calls.append(posting)
        if len(calls) == 2:
            raise cli.store.TrackerError("boom")
        return real(root, posting, today)

    monkeypatch.setattr(cli.store, "upsert_job", flaky)
    second = {**POSTING, "source_id": "manual:2", "url": "https://x/2"}
    code, out, err = run("upsert", "--json", "-", stdin=json.dumps([POSTING, second]))
    payload = json.loads(out)
    assert code == 2 and payload[-1] == {"error": "boom", "at": 1} and len(payload) == 2
    assert "error:" in err


def test_empty_field_value_clears(run, tmp_path):
    job_id = _job(run)
    for key in ("next_action", "apply_method", "base_max", "next_action_due"):
        assert run("update", job_id, "--field", f"{key}=")[0] == 0
        assert _meta(tmp_path, job_id)[key] is None
    assert run("update", job_id, "--field", "contacts=")[0] == 0
    assert _meta(tmp_path, job_id)["contacts"] == []


def test_keyerror_message_and_debug_reraise(run, monkeypatch):
    def boom(root, args):
        raise KeyError("comp_flag")

    monkeypatch.setattr(cli, "cmd_index", boom)
    code, _, err = run("index")
    assert code == 2 and err.strip() == "error: missing field comp_flag"
    monkeypatch.setattr(cli, "cmd_index", lambda root, args: 1 / 0)
    monkeypatch.setenv("JF_DEBUG", "1")
    with pytest.raises(ZeroDivisionError):
        run("index")


def _corrupt_job(run, tmp_path):
    job_id = _job(run)
    (tmp_path / "tracker" / "jobs" / job_id / "job.md").write_text("---\na: b\n c: [\n---\n")
    return job_id


def test_upsert_accepts_null_location_and_description(run, tmp_path):
    item = {**POSTING, "location": None, "description": None, "source_id": "manual:9"}
    code, out, err = run("upsert", "--json", "-", stdin=json.dumps(item))
    assert code == 0, err
    meta = _meta(tmp_path, json.loads(out)[0]["id"])
    assert meta["location"] == "" and meta["comp_posted"] == "$260K - $300K"


def test_upsert_null_comp_posted_stays_none(run, tmp_path):
    item = {**POSTING, "comp_posted": None, "source_id": "manual:8"}
    code, out, _ = run("upsert", "--json", "-", stdin=json.dumps(item))
    assert code == 0 and _meta(tmp_path, json.loads(out)[0]["id"])["comp_posted"] is None


def test_clearing_location_stores_empty_string(run, tmp_path):
    job_id = _job(run)
    assert run("update", job_id, "--field", "location=")[0] == 0
    assert _meta(tmp_path, job_id)["location"] == ""


@pytest.mark.parametrize("args", [("set-status", "{job}", "pursue"), ("update", "{job}", "--next-action", "x")])
def test_write_commands_name_a_corrupt_job_file(run, tmp_path, args):
    job_id = _corrupt_job(run, tmp_path)
    code, _, err = run(*[a.format(job=job_id) for a in args])
    assert code == 2 and f"{job_id}/job.md:" in err


def test_score_names_a_corrupt_job_file(run, tmp_path):
    job_id = _corrupt_job(run, tmp_path)
    code, _, err = run("score", job_id, "--function", "1", "--company", "1", "--title", "1", "--location", "1", "--team", "1")
    assert code == 2 and f"{job_id}/job.md:" in err


def test_add_message_refuses_a_corrupt_job(run, tmp_path):
    job_id = _corrupt_job(run, tmp_path)
    code, _, err = run("add-message", job_id, "--direction", "in", "--channel", "email", "--date", "2026-10-10",
                       "--counterpart", "a@b.c", "--subject", "Hi")
    assert code == 2 and f"{job_id}/job.md:" in err
    assert not (tmp_path / "tracker" / "jobs" / job_id / "messages").exists()


def test_add_contact_job_refuses_a_corrupt_job(run, tmp_path):
    job_id = _corrupt_job(run, tmp_path)
    code, _, err = run("add-contact", "--name", "Jane Doe", "--kind", "recruiter", "--job", job_id)
    assert code == 2 and f"{job_id}/job.md:" in err
    assert not (tmp_path / "tracker" / "contacts" / "jane-doe.md").exists()


def test_fetch_ats_summary_lists_skipped_postings(run, tmp_path, monkeypatch):
    from jobfinder.sources import ats
    titles = {1: "VP Engineering", 2: "Head of Platform", 3: "Director of Infrastructure"}
    data = {"jobs": [*({"id": i, "title": t, "absolute_url": f"https://x/{i}",
                        "location": {"name": "Remote - US"}} for i, t in titles.items()), {"id": 4, "title": "VP Eng"}]}
    _fetch_setup(tmp_path, monkeypatch, [])
    monkeypatch.setattr(ats, "fetch_company", lambda company: ats.parse_greenhouse(company, data))
    code, out, _ = run("fetch-ats")
    summary = json.loads(out)
    assert code == 0 and len(summary["new"]) == 3
    assert len(summary["failed"]) == 1 and summary["failed"][0].startswith("acme: ")


def test_fetch_ats_exits_1_when_every_board_failed(run, tmp_path, monkeypatch):
    from jobfinder.sources import ats

    def boom(company):
        raise ats.FetchError("acme: down")

    _fetch_setup(tmp_path, monkeypatch, [])
    monkeypatch.setattr(ats, "fetch_company", boom)
    code, out, _ = run("fetch-ats")
    assert code == 1 and json.loads(out)["failed"] == ["acme: down"]


def test_fetch_ats_empty_board_is_not_a_failure(run, tmp_path, monkeypatch):
    _fetch_setup(tmp_path, monkeypatch, [])
    assert run("fetch-ats")[0] == 0


def test_add_message_can_take_the_subject_from_the_first_line_of_the_body_file(run, tmp_path):
    from jobfinder import frontmatter
    job_id = json.loads(run("upsert", "--json", "-", stdin=json.dumps(POSTING))[1])[0]["id"]
    body = tmp_path / "b.txt"
    body.write_text("We're pleased: next steps\n\nHello Jordan,\nCan you talk Tuesday?\n")
    args = ["add-message", job_id, "--direction", "in", "--channel", "email", "--date", "2026-10-10", "--counterpart", "rec@acme.ai",
            "--subject-first-line", "--body-file", str(body), "--gmail-id", "m9", "--thread-id", "t9"]
    assert "created" in run(*args)[1]
    saved = next((tmp_path / "tracker" / "jobs" / job_id / "messages").glob("*.md"))
    doc = frontmatter.read(saved)
    assert doc.meta["subject"] == "We're pleased: next steps"
    assert doc.body.startswith("Hello Jordan,") and "pleased" not in doc.body
    assert "exists" in run(*args)[1]


def test_subject_first_line_conflicts_with_subject_and_needs_a_body_file(run, tmp_path):
    job_id = json.loads(run("upsert", "--json", "-", stdin=json.dumps(POSTING))[1])[0]["id"]
    body = tmp_path / "b.txt"
    body.write_text("Subject\n\nBody\n")
    base = ["add-message", job_id, "--direction", "in", "--channel", "email", "--date", "2026-10-10", "--counterpart", "r@acme.ai"]
    assert run(*base, "--subject-first-line", "--subject", "x", "--body-file", str(body))[0] == 2
    assert run(*base, "--subject-first-line")[0] == 2
    empty = tmp_path / "e.txt"
    empty.write_text("\n\n")
    assert run(*base, "--subject-first-line", "--body-file", str(empty))[0] == 2


def test_add_contact_takes_a_name_and_company_of_several_words_with_or_without_quotes(run, tmp_path):
    from jobfinder import frontmatter
    job_id = json.loads(run("upsert", "--json", "-", stdin=json.dumps(POSTING))[1])[0]["id"]
    assert run("add-contact", "--name", "Jane", "Q.", "Doe", "--kind", "recruiter", "--company", "Acme", "AI", "--email", "jane@acme.ai", "--job", job_id)[0] == 0
    assert run("add-contact", "--name", "John Smith", "--kind", "recruiter", "--company", "Acme AI", "--job", job_id)[0] == 0
    metas = [frontmatter.read(p).meta for p in sorted((tmp_path / "tracker" / "contacts").glob("*.md"))]
    assert sorted(m["name"] for m in metas) == ["Jane Q. Doe", "John Smith"]
    assert {m["company"] for m in metas} == {"Acme AI"}


def test_cli_set_status_note_and_via_flags(run, tmp_path):
    job_id = _job(run)
    assert run("set-status", job_id, "scored", "--note", "x", "--via", "panel")[0] == 0
    last = _meta(tmp_path, job_id)["history"][-1]
    assert (last["kind"], last["via"], last["note"], last["from"], last["to"]) == ("status", "panel", "x", "found", "scored")
    assert run("validate")[0] == 0


def test_cli_set_status_rejects_unknown_via(run, tmp_path):
    job_id = _job(run)
    path = tmp_path / "tracker" / "jobs" / job_id / "job.md"
    before = path.read_text()
    for bad in ("carrier-pigeon", "reconstructed"):
        with pytest.raises(SystemExit) as stopped:
            run("set-status", job_id, "scored", "--via", bad)
        assert stopped.value.code == 2
    assert path.read_text() == before


def test_cli_set_status_blank_note_is_not_stored(run, tmp_path):
    job_id = _job(run)
    assert run("set-status", job_id, "scored", "--note", "   ")[0] == 0
    assert "note" not in _meta(tmp_path, job_id)["history"][-1]


def _pursued(run, tmp_path):
    """A pursued job with a reminder due 2026-10-12 (a state `jf validate` accepts without files)."""
    job_id = _job(run)
    assert run("set-status", job_id, "scored")[0] == 0
    assert run("set-status", job_id, "pursue", "--next-action", "tailor", "--due", "2026-10-12")[0] == 0
    return job_id


def test_cli_dismiss_snooze_followed_up_undo_round_trip(run, tmp_path):
    job_id = _pursued(run, tmp_path)
    n = len(_meta(tmp_path, job_id)["history"])

    code, out, _ = run("dismiss", job_id, "--reason", "not now")
    assert (code, out.strip()) == (0, f"{job_id} #{n}")
    assert _meta(tmp_path, job_id)["next_action_due"] is None

    code, out, _ = run("undo", job_id, str(n))
    assert (code, out.strip()) == (0, f"{job_id} #{n + 1}")
    assert str(_meta(tmp_path, job_id)["next_action_due"]) == "2026-10-12"

    code, out, _ = run("snooze", job_id, "--to", "2026-10-20", "--reason", "later")
    assert (code, out.strip()) == (0, f"{job_id} #{n + 2}")
    assert str(_meta(tmp_path, job_id)["next_action_due"]) == "2026-10-20"

    code, out, _ = run("followed-up", job_id, "--note", "nudged")
    assert (code, out.strip()) == (0, f"{job_id} #{n + 3}")
    assert str(_meta(tmp_path, job_id)["next_action_due"]) == "2026-10-17"  # JF_TODAY 2026-10-10 + 7

    code, out, _ = run("followed-up", job_id, "--next-due", "2026-10-30")
    assert code == 0 and str(_meta(tmp_path, job_id)["next_action_due"]) == "2026-10-30"
    code, out, err = run("validate")
    assert code == 0, out + err


def test_cli_reminder_commands_exit_2_on_bad_input(run, tmp_path):
    job_id = _pursued(run, tmp_path)
    path = tmp_path / "tracker" / "jobs" / job_id / "job.md"
    before = path.read_text()
    bad = [
        ("undo", job_id, "9"),  # no such entry
        ("undo", job_id, "0"),  # a status entry
        ("snooze", job_id, "--to", "2026-10-09"),  # in the past
        ("snooze", job_id, "--to", "next week"),  # not a date
        ("followed-up", job_id, "--next-due", "soon"),
        ("undo", job_id, "first"),  # not an integer
    ]
    for args in bad:
        code, _, err = run(*args)
        assert code == 2 and err.startswith("error:"), args
    assert path.read_text() == before


def test_cli_undo_with_a_negative_index_exits_2_not_as_an_option(run, tmp_path):
    job_id = _pursued(run, tmp_path)
    path = tmp_path / "tracker" / "jobs" / job_id / "job.md"
    before = path.read_text()
    code, out, err = run("undo", job_id, "-1")
    assert (code, out) == (2, "") and err.startswith("error:") and "no history entry" in err
    assert path.read_text() == before


def test_cli_undo_refuses_a_stale_reminder_with_exit_2(run, tmp_path):
    job_id = _pursued(run, tmp_path)
    assert run("dismiss", job_id, "--reason", "pause")[0] == 0
    ref = len(_meta(tmp_path, job_id)["history"]) - 1
    assert run("update", job_id, "--next-action", "something else")[0] == 0
    code, _, err = run("undo", job_id, str(ref))
    assert code == 2 and "reminder has changed" in err


def test_cli_undo_refuses_after_a_dismissal_followed_by_a_stage_move_with_exit_2(run, tmp_path):
    job_id = _pursued(run, tmp_path)
    assert run("dismiss", job_id, "--reason", "no news")[0] == 0
    ref = len(_meta(tmp_path, job_id)["history"]) - 1
    assert run("set-status", job_id, "withdrawn", "--note", "no news")[0] == 0
    code, _, err = run("undo", job_id, str(ref))
    assert code == 2 and "closed" in err


def _write_queue_job(tmp_path, job_id, **overrides):
    from datetime import date

    from jobfinder import frontmatter
    from jobfinder.frontmatter import Doc

    meta = {
        "id": job_id, "company": "Acme", "title": "VP Engineering", "urls": ["https://www.linkedin.com/jobs/view/123"],
        "source_ids": [f"linkedin:{job_id}"], "sources": ["linkedin-alert"], "location": "Remote - US", "remote": "remote-us",
        "comp_posted": None, "base_min": None, "base_max": None, "found": date(2026, 10, 10), "status": "pursue", "score": None,
        "score_band": None, "comp_flag": "unknown", "score_reasons": [], "applied_on": None, "apply_method": None,
        "resume_version": None, "contacts": [], "next_action": "tailor", "next_action_due": None, "updated": date(2026, 10, 10),
    }
    meta.update(overrides)
    meta.setdefault("history", [{"date": date(2026, 10, 10), "kind": "reconstructed", "via": "reconstructed", "to": "pursue"}])  # pass history=None for a legacy file
    frontmatter.write(tmp_path / "tracker" / "jobs" / job_id / "job.md", Doc(meta, ""))


def test_validate_warns_for_a_pursue_job_with_only_linkedin_urls_and_exits_0(run, tmp_path):
    _write_queue_job(tmp_path, "2026-10-10-acme-vp-engineering")
    code, out, _ = run("validate")
    lines = out.strip().splitlines()
    assert code == 0
    assert lines[0].startswith("warning: ") and "2026-10-10-acme-vp-engineering" in lines[0]
    assert lines[-1] == "0 problem(s), 1 warning(s)"


def test_validate_is_quiet_for_a_pursue_job_with_an_apply_url(run, tmp_path):
    _write_queue_job(tmp_path, "2026-10-10-acme-vp-engineering", apply_url="https://jobs.example.test/acme/1")
    code, out, _ = run("validate")
    assert code == 0 and out.strip() == "0 problem(s), 0 warning(s)"


def test_validate_errors_still_exit_1_and_the_summary_stays_last(run, tmp_path):
    _write_queue_job(tmp_path, "2026-10-10-acme-vp-engineering")
    _write_queue_job(tmp_path, "2026-10-10-bad", score_band="nonsense", apply_url="https://jobs.example.test/bad/1")
    code, out, _ = run("validate")
    lines = out.strip().splitlines()
    assert code == 1
    assert any(line.startswith("warning: ") for line in lines)
    assert lines[-1] == "1 problem(s), 1 warning(s)"
    assert not lines[0].startswith("warning: ")  # errors print before warnings


def test_fetch_ats_candidates_needs_an_existing_run_and_writes_no_job(run, tmp_path, monkeypatch):
    _fetch_setup(tmp_path, monkeypatch, [_acme(1)])
    code, out, err = run("fetch-ats", "--candidates", "2026-10-10-find-deadbeef")
    assert code == 2 and err.startswith("error:") and "no such run" in err and out == ""
    code, out, _ = run("candidates", "new-run", "--mode", "boards")
    run_id = out.strip()
    code, out, _ = run("fetch-ats", "--candidates", run_id)
    summary = json.loads(out)
    assert code == 0 and summary["candidates"] == {"received": 1, "rejected": []} and "new" not in summary
    assert not (tmp_path / "tracker" / "jobs").exists()


def test_cli_history_backfill_reports_the_count_and_a_second_run_changes_nothing(run, tmp_path):
    _write_queue_job(tmp_path, "2026-10-10-acme-vp-engineering", history=None)
    _write_queue_job(tmp_path, "2026-10-10-acme-cto", source_ids=["linkedin:9"], history=None)
    assert run("history", "backfill")[:2] == (0, "backfilled 2 job(s)\n")
    assert run("history", "backfill")[:2] == (0, "backfilled 0 job(s)\n")
    assert _meta(tmp_path, "2026-10-10-acme-cto")["history"][0]["via"] == "reconstructed"
    assert run("validate")[0] == 0


def test_cli_history_requires_a_subcommand(run):
    with pytest.raises(SystemExit) as exit_info:
        run("history")
    assert exit_info.value.code == 2
