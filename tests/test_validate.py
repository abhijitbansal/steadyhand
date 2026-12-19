import re
from datetime import date
from pathlib import Path

from jobfinder import frontmatter
from jobfinder.frontmatter import Doc
from jobfinder.validate import link_warning, validate_contact, validate_job, validate_message, validate_tree, validate_warnings


def good_job(**overrides):
    meta = {
        "id": "2026-10-10-acme-vp-engineering",
        "company": "Acme",
        "title": "VP Engineering",
        "urls": ["https://example.com/1"],
        "source_ids": ["greenhouse:acme:1"],
        "sources": ["ats"],
        "location": "Remote - US",
        "remote": "remote-us",
        "comp_posted": None,
        "base_min": None,
        "base_max": None,
        "found": date(2026, 10, 10),
        "status": "found",
        "score": None,
        "score_band": None,
        "comp_flag": "unknown",
        "score_reasons": [],
        "applied_on": None,
        "apply_method": None,
        "resume_version": None,
        "contacts": [],
        "next_action": "score",
        "next_action_due": None,
        "updated": date(2026, 10, 10),
    }
    meta.update(overrides)
    return meta


def test_good_job_has_no_errors():
    assert validate_job(good_job()) == []


def test_missing_required_field():
    meta = good_job()
    del meta["company"]
    assert "missing company" in validate_job(meta)


def test_bad_enums_and_types():
    errors = validate_job(
        good_job(status="maybe", remote="mars", comp_flag="x", sources=["fax"], score=140, next_action_due="next week")
    )
    joined = "\n".join(errors)
    for fragment in ["status", "remote", "comp_flag", "sources", "score", "next_action_due"]:
        assert fragment in joined


def test_validate_rejects_non_http_apply_url():
    assert validate_job(good_job(apply_url=None)) == []
    assert validate_job(good_job(apply_url="https://boards.greenhouse.io/acme/jobs/1")) == []
    for bad in ("javascript:alert(1)", "boards.greenhouse.io/acme", "ftp://example.com/x", 42):
        assert any("apply_url" in e for e in validate_job(good_job(apply_url=bad))), bad


def test_lists_must_be_non_empty_lists():
    assert any("urls" in e for e in validate_job(good_job(urls=[])))
    assert any("source_ids" in e for e in validate_job(good_job(source_ids="x")))


def test_contact_and_message_validation():
    assert validate_contact({"name": "Jane", "kind": "recruiter"}) == []
    assert validate_contact({"name": "Jane", "kind": "friend"}) != []
    good_msg = {"direction": "in", "channel": "email", "date": date(2026, 10, 10), "job": "x"}
    assert validate_message(good_msg) == []
    assert validate_message({**good_msg, "direction": "sideways"}) != []


def test_validate_tree_reports_bad_yaml_with_path(tmp_path):
    good_dir = tmp_path / "tracker" / "jobs" / "2026-10-10-acme-vp-engineering"
    frontmatter.write(good_dir / "job.md", Doc(good_job(), "notes\n"))
    bad_dir = tmp_path / "tracker" / "jobs" / "2026-10-10-bad"
    bad_dir.mkdir(parents=True)
    (bad_dir / "job.md").write_text("---\ncompany: [oops\n---\n")
    errors = validate_tree(tmp_path)
    assert len(errors) == 1
    assert errors[0].startswith("tracker/jobs/2026-10-10-bad/job.md:")


def test_validate_tree_flags_duplicate_source_ids(tmp_path):
    for name in ["2026-10-10-a", "2026-10-11-b"]:
        frontmatter.write(tmp_path / "tracker" / "jobs" / name / "job.md", Doc(good_job(id=name), ""))
    errors = validate_tree(tmp_path)
    assert any("duplicate source_id greenhouse:acme:1" in e for e in errors)


def test_validate_tree_checks_id_matches_folder(tmp_path):
    frontmatter.write(tmp_path / "tracker" / "jobs" / "folder-name" / "job.md", Doc(good_job(id="other"), ""))
    assert any("id 'other' does not match folder" in e for e in validate_tree(tmp_path))


def test_validate_tree_string_source_ids_no_duplicate_or_crash(tmp_path):
    for name in ["2026-10-10-a", "2026-10-11-b"]:
        frontmatter.write(
            tmp_path / "tracker" / "jobs" / name / "job.md",
            Doc(good_job(id=name, source_ids="greenhouse:acme:1"), ""),
        )
    errors = validate_tree(tmp_path)
    assert not any("duplicate" in e for e in errors)
    assert any("source_ids must be a non-empty list" in e for e in errors)


def test_validate_tree_int_source_ids_reported_not_raised(tmp_path):
    frontmatter.write(tmp_path / "tracker" / "jobs" / "2026-10-10-a" / "job.md", Doc(good_job(id="2026-10-10-a", source_ids=123), ""))
    errors = validate_tree(tmp_path)
    assert any("source_ids must be a non-empty list" in e for e in errors)


def test_validate_tree_unreadable_file_reported_and_others_validated(tmp_path):
    bad_dir = tmp_path / "tracker" / "jobs" / "2026-10-10-bad"
    bad_dir.mkdir(parents=True)
    (bad_dir / "job.md").write_bytes(b"\xff\xfe---")
    frontmatter.write(tmp_path / "tracker" / "jobs" / "folder-name" / "job.md", Doc(good_job(id="other"), ""))
    errors = validate_tree(tmp_path)
    unreadable = [e for e in errors if e.startswith("tracker/jobs/2026-10-10-bad/job.md: cannot read file")]
    assert len(unreadable) == 1
    assert any("id 'other' does not match folder" in e for e in errors)


def test_free_text_fields_must_be_strings():
    for key in ("next_action", "title", "company", "location", "comp_posted"):
        assert any(key in e for e in validate_job(good_job(**{key: True}))), key
    assert validate_job(good_job(next_action=None, comp_posted=None)) == []


def test_list_fields_must_contain_strings():
    for key in ("urls", "source_ids", "sources", "contacts", "score_reasons"):
        errors = validate_job(good_job(**{key: [1]}))
        assert any(key in e for e in errors), key
    assert validate_job(good_job(contacts=["jane"], score_reasons=["a"])) == []


def test_validate_tree_error_lines_are_single_line(tmp_path):
    bad = tmp_path / "tracker" / "jobs" / "bad"
    bad.mkdir(parents=True)
    (bad / "job.md").write_text("---\na: b\n c: [\n  d\n---\n")
    errors = validate_tree(tmp_path)
    assert len(errors) == 1 and "\n" not in errors[0]


# ---- applied jobs must hold what the employer received ----------------------------

import pytest  # noqa: E402
import yaml  # noqa: E402

from jobfinder.validate import APPLY_RECORD_REQUIRED_FROM  # noqa: E402


@pytest.fixture(autouse=True)
def _no_real_manager(tmp_path, monkeypatch):
    """`jf validate` inside a tailor run reads the local manager's active.pid under <config>/jf-local/runs: no test here may read the machine's own."""
    monkeypatch.setenv("JF_CONFIG_DIR", str(tmp_path / "config-of-nobody"))

APPLIED_ID = "2026-10-20-example-vp"
GOOD_FIELDS = {
    "ats": "greenhouse", "form_url": "https://example.com/apply", "cover_letter": "file",
    "fields": [{"label": "Name", "type": "text", "value": "Ada Example", "source": "user", "read_back": True, "guarded": False}],
}


def record_message(folder, channel="ats-form", direction="out"):
    meta = {"direction": direction, "channel": channel, "date": date(2026, 10, 20), "job": folder.name}
    frontmatter.write(folder / "messages" / f"2026-10-20-{direction}-{channel}.md", Doc(meta, "body\n"))


def applied_tree(tmp_path, applied_on, *, pdf=True, jd=True, fields=None, cover=True, status="applied",
                 support=("cover.md", "resume.md", "resume.html", "claims.md"), message=True):
    folder = tmp_path / "tracker" / "jobs" / APPLIED_ID
    meta = good_job(id=APPLIED_ID, status=status, applied_on=applied_on, apply_method="ats")
    frontmatter.write(folder / "job.md", Doc(meta, ""))
    if pdf:
        (folder / "Ada-Example-Resume-Example.pdf").write_bytes(b"%PDF")
    if jd:
        (folder / "jd.md").write_text("posting")
    if cover:
        (folder / "Ada-Example-Cover-Letter-Example.txt").write_text("hello")
    for name in support:
        (folder / name).write_text("text")
    if fields is not None:
        (folder / "fields.yaml").write_text(yaml.safe_dump(fields))
    if message:
        record_message(folder)
    return folder


def test_apply_record_required_from_constant():
    assert APPLY_RECORD_REQUIRED_FROM == date(2026, 10, 20)


def test_applied_job_without_pdf_is_flagged(tmp_path):
    applied_tree(tmp_path, date(2026, 10, 10), pdf=False)
    assert any("exactly one *-Resume-*.pdf" in e for e in validate_tree(tmp_path))


def test_applied_job_with_two_pdfs_is_flagged(tmp_path):
    folder = applied_tree(tmp_path, date(2026, 10, 10))
    (folder / "Ada-Example-Resume-Other.pdf").write_bytes(b"%PDF")
    assert any("exactly one *-Resume-*.pdf" in e for e in validate_tree(tmp_path))


def test_applied_job_without_jd_is_flagged(tmp_path):
    applied_tree(tmp_path, date(2026, 10, 10), jd=False)
    assert any("jd.md" in e for e in validate_tree(tmp_path))


def test_legacy_applied_job_needs_no_fields_or_cover(tmp_path):
    applied_tree(tmp_path, date(2026, 10, 19), cover=False)
    assert validate_tree(tmp_path) == []


def test_new_applied_job_without_fields_yaml_is_flagged(tmp_path):
    applied_tree(tmp_path, date(2026, 10, 20))
    assert any("fields.yaml" in e for e in validate_tree(tmp_path))


def test_new_applied_job_with_invalid_fields_yaml_is_flagged(tmp_path):
    applied_tree(tmp_path, date(2026, 10, 20), fields={**GOOD_FIELDS, "cover_letter": "maybe"})
    assert any("fields.yaml" in e and "cover_letter" in e for e in validate_tree(tmp_path))


def test_new_applied_job_with_unparseable_fields_yaml_is_flagged(tmp_path):
    folder = applied_tree(tmp_path, date(2026, 10, 20))
    (folder / "fields.yaml").write_text("fields: [oops")
    assert any("fields.yaml" in e for e in validate_tree(tmp_path))


def test_new_applied_job_without_cover_txt_is_flagged(tmp_path):
    applied_tree(tmp_path, date(2026, 10, 20), fields=GOOD_FIELDS, cover=False)
    assert any("Cover-Letter" in e for e in validate_tree(tmp_path))


def test_new_applied_job_cover_none_needs_no_cover_txt(tmp_path):
    applied_tree(tmp_path, date(2026, 10, 20), fields={**GOOD_FIELDS, "cover_letter": "none"}, cover=False)
    assert validate_tree(tmp_path) == []


def test_new_applied_job_complete_record_is_clean(tmp_path):
    applied_tree(tmp_path, date(2026, 10, 20), fields=GOOD_FIELDS)
    assert validate_tree(tmp_path) == []


def test_new_applied_job_requisition_mismatch_is_flagged(tmp_path):
    applied_tree(tmp_path, date(2026, 10, 20), fields={**GOOD_FIELDS, "requisition_id": "999"})
    assert any("requisition_id" in e and "999" in e for e in validate_tree(tmp_path))


@pytest.mark.parametrize("status", ["tailored", "pursue", "screen"])
def test_non_applied_jobs_need_no_apply_files(tmp_path, status):
    frontmatter.write(tmp_path / "tracker" / "jobs" / APPLIED_ID / "job.md", Doc(good_job(id=APPLIED_ID, status=status), ""))
    assert validate_tree(tmp_path) == []


# ---- the applied checks follow applied_on, not only status applied ------------------

LATER_STATUSES = ["screen", "interview", "offer", "rejected", "ghosted", "withdrawn"]


@pytest.mark.parametrize("status", LATER_STATUSES)
def test_job_moved_past_applied_without_pdf_is_flagged(tmp_path, status):
    applied_tree(tmp_path, date(2026, 10, 10), pdf=False, status=status)
    assert any("exactly one *-Resume-*.pdf" in e for e in validate_tree(tmp_path))


@pytest.mark.parametrize("status", LATER_STATUSES)
def test_job_moved_past_applied_without_jd_is_flagged(tmp_path, status):
    applied_tree(tmp_path, date(2026, 10, 10), jd=False, status=status)
    assert any("jd.md" in e for e in validate_tree(tmp_path))


@pytest.mark.parametrize("status", LATER_STATUSES)
def test_new_job_moved_past_applied_needs_the_full_record(tmp_path, status):
    applied_tree(tmp_path, date(2026, 10, 20), status=status)
    assert any("fields.yaml" in e for e in validate_tree(tmp_path))
    applied_tree(tmp_path, date(2026, 10, 20), fields=GOOD_FIELDS, status=status)
    assert validate_tree(tmp_path) == []


def test_complete_legacy_record_without_the_new_files_stays_clean(tmp_path):
    applied_tree(tmp_path, date(2026, 10, 19), cover=False, support=(), message=False)
    assert validate_tree(tmp_path) == []


@pytest.mark.parametrize("missing", ["cover.md", "resume.md", "resume.html", "claims.md"])
def test_new_applied_job_missing_a_record_file_is_flagged(tmp_path, missing):
    support = tuple(n for n in ("cover.md", "resume.md", "resume.html", "claims.md") if n != missing)
    applied_tree(tmp_path, date(2026, 10, 20), fields=GOOD_FIELDS, support=support)
    assert any(missing in e and "missing" in e for e in validate_tree(tmp_path))


def test_new_applied_job_without_an_ats_form_message_is_flagged(tmp_path):
    applied_tree(tmp_path, date(2026, 10, 20), fields=GOOD_FIELDS, message=False)
    assert any("ats-form" in e and "message" in e for e in validate_tree(tmp_path))


@pytest.mark.parametrize("channel, direction", [("email", "out"), ("ats-form", "in")])
def test_only_an_out_ats_form_message_counts_as_the_record(tmp_path, channel, direction):
    folder = applied_tree(tmp_path, date(2026, 10, 20), fields=GOOD_FIELDS, message=False)
    record_message(folder, channel, direction)
    assert any("ats-form" in e for e in validate_tree(tmp_path))
    record_message(folder)
    assert validate_tree(tmp_path) == []


def test_fields_yaml_is_validated_whatever_the_applied_date(tmp_path):
    applied_tree(tmp_path, date(2026, 10, 10), fields={**GOOD_FIELDS, "cover_letter": "maybe"}, support=(), message=False)
    assert any("fields.yaml" in e and "cover_letter" in e for e in validate_tree(tmp_path))


def test_fields_yaml_is_validated_even_before_the_job_is_applied(tmp_path):
    folder = tmp_path / "tracker" / "jobs" / APPLIED_ID
    frontmatter.write(folder / "job.md", Doc(good_job(id=APPLIED_ID, status="tailored"), ""))
    (folder / "fields.yaml").write_text("fields: [oops")
    assert any("fields.yaml" in e for e in validate_tree(tmp_path))


def test_module_documents_the_backdated_date_limit():
    from jobfinder import validate

    assert "backdated" in validate.__doc__


def test_job_history_shape_is_checked():
    bad = [{"date": date(2026, 10, 25), "kind": "teleported", "via": "cli"}]
    assert any("history" in e for e in validate_job(good_job(history=bad)))
    assert any("history" in e for e in validate_job(good_job(history="nope")))


def test_job_without_history_is_still_valid():
    assert "history" not in good_job()
    assert validate_job(good_job()) == []
    assert validate_job(good_job(history=[])) == []


def test_validate_rejects_an_unknown_apply_url_source_and_a_non_http_suggestion():
    assert validate_job(good_job(apply_url_source=None, apply_url_suggested=None)) == []
    for word in ("posting", "submission", "owner", "extension", "search"):
        assert validate_job(good_job(apply_url="https://boards.example/acme/jobs/1", apply_url_source=word)) == [], word
    assert any("apply_url_source" in e for e in validate_job(good_job(apply_url="https://boards.example/acme/jobs/1", apply_url_source="guess")))
    assert validate_job(good_job(apply_url_suggested="https://boards.example/acme/jobs/1")) == []
    assert validate_job(good_job(apply_url="https://boards.example/acme/jobs/1", apply_url_source="owner")) == []
    assert any("apply_url_source" in e for e in validate_job(good_job(apply_url=None, apply_url_source="owner")))
    for bad in ("javascript:alert(1)", "ftp://x.example/a", "boards.example/acme", 5, ""):
        assert any("apply_url_suggested" in e for e in validate_job(good_job(apply_url_suggested=bad))), bad


LINKEDIN_ONLY = ["https://www.linkedin.com/jobs/view/123"]


RECONSTRUCTED = [{"date": date(2026, 10, 10), "kind": "reconstructed", "via": "reconstructed", "to": "found"}]


def _write_job(root, **overrides):
    meta = good_job(**{"history": RECONSTRUCTED, **overrides})  # a job with no history draws its own warning
    frontmatter.write(root / "tracker" / "jobs" / meta["id"] / "job.md", Doc(meta, ""))
    return meta["id"]


def test_link_warning_names_a_queue_job_with_only_linkedin_urls():
    warning = link_warning(good_job(status="pursue", urls=LINKEDIN_ONLY))
    assert warning is not None and "2026-10-10-acme-vp-engineering" in warning and "application link" in warning
    assert link_warning(good_job(status="tailored", urls=LINKEDIN_ONLY)) is not None


def test_link_warning_is_quiet_when_a_usable_link_exists_or_the_job_is_not_in_the_queue():
    assert link_warning(good_job(status="pursue", urls=LINKEDIN_ONLY, apply_url="https://jobs.example.test/acme/1")) is None
    assert link_warning(good_job(status="pursue", urls=["https://jobs.example.test/acme/1"])) is None
    assert link_warning(good_job(status="found", urls=LINKEDIN_ONLY)) is None
    assert link_warning(good_job(status="applied", urls=LINKEDIN_ONLY)) is None


def test_link_warning_treats_a_trailing_dot_linkedin_host_as_linkedin():
    """`www.linkedin.com.` is the same host: a queue job with only that URL has no company posting to open."""
    warning = link_warning(good_job(status="pursue", urls=["https://www.linkedin.com./jobs/view/1"]))
    assert warning is not None and "application link" in warning


def test_link_warning_does_not_count_a_pending_suggestion_but_mentions_it():
    warning = link_warning(good_job(status="pursue", urls=LINKEDIN_ONLY, apply_url_suggested="https://jobs.example.test/acme/1"))
    assert warning is not None and "suggested" in warning


def test_validate_warnings_walks_the_tracker(tmp_path):
    flagged = _write_job(tmp_path, id="2026-10-10-a", status="pursue", urls=LINKEDIN_ONLY, source_ids=["linkedin:1"])
    _write_job(tmp_path, id="2026-10-10-b", status="pursue", source_ids=["greenhouse:acme:2"])
    warnings = validate_warnings(tmp_path)
    assert len(warnings) == 1 and flagged in warnings[0]
    assert validate_tree(tmp_path) == []  # a warning is not an error


def test_validate_is_quiet_when_the_private_comp_file_is_there(tmp_path, monkeypatch):
    monkeypatch.delenv("CI", raising=False)
    (tmp_path / "profile").mkdir()
    (tmp_path / "profile" / "private-comp.md").write_text("synthetic\n", encoding="utf-8")
    assert not any("private-comp" in w for w in validate_warnings(tmp_path))


def test_validate_skips_the_private_comp_check_without_a_profile_folder_or_in_ci(tmp_path, monkeypatch):
    monkeypatch.delenv("CI", raising=False)
    assert not any("private-comp" in w for w in validate_warnings(tmp_path))  # not a workspace with a profile
    (tmp_path / "profile").mkdir()
    monkeypatch.setenv("CI", "true")
    assert not any("private-comp" in w for w in validate_warnings(tmp_path))  # a CI checkout never has the file


def test_queue_statuses_match_the_queue_page():
    """The warning and the Queue page must agree on which statuses are the queue: read the TS set and compare."""
    from jobfinder.model import QUEUE_STATUSES

    page = (Path(__file__).parent.parent / "local" / "app" / "queue" / "page.tsx").read_text(encoding="utf-8")
    match = re.search(r"QUEUE_STATUSES\s*=\s*new Set\(\[([^\]]*)\]\)", page)
    assert match, "local/app/queue/page.tsx no longer declares QUEUE_STATUSES as new Set([...])"
    assert set(re.findall(r'"([^"]+)"', match.group(1))) == set(QUEUE_STATUSES)


def test_validate_tree_reports_candidate_problems_and_leftover_scratch(tmp_path, monkeypatch):
    from jobfinder import candidates

    for name in ("JF_RUN_KIND", "JF_RUN_JOB"):
        monkeypatch.delenv(name, raising=False)
    run = candidates.new_run(tmp_path, "free", "cli", date(2026, 10, 26), text="find roles")
    (tmp_path / "tracker" / "candidates" / run / "posting-1.json").write_text("untrusted web text", encoding="utf-8")
    (tmp_path / "tracker" / "candidates" / run / "candidates.json").write_text('{"run": "x"}', encoding="utf-8")
    errors = validate_tree(tmp_path)
    assert any("posting-1.json" in e and "scratch" in e for e in errors) and any("candidates.json" in e for e in errors)
    assert not any("untrusted" in e for e in errors)


def test_validate_warns_about_an_empty_history_but_exits_0(tmp_path, capsys):
    from jobfinder import cli

    _write_job(tmp_path, id="2026-10-10-a", history=[])
    _write_job(tmp_path, id="2026-10-10-b", source_ids=["greenhouse:acme:2"], history=None)  # an empty value, as a legacy file has
    _write_job(tmp_path, id="2026-10-10-c", source_ids=["greenhouse:acme:3"])  # has entries
    warnings = validate_warnings(tmp_path)
    assert sorted(warnings) == [
        "2026-10-10-a: no history yet; run jf history backfill",
        "2026-10-10-b: no history yet; run jf history backfill",
    ]
    assert cli.main(["--root", str(tmp_path), "validate"]) == 0
    lines = capsys.readouterr().out.strip().splitlines()
    assert lines[0].startswith("warning: 2026-10-10-")
    assert lines[-1] == "0 problem(s), 2 warning(s)"


# ---- parallel tailor runs: a run judges its own drafts, not another run's half-written ones --------------------------------------------

JOB_A, JOB_B = "2026-10-10-a-vp", "2026-10-10-b-cto"
HALF_WRITTEN = "why: half written\nfit: [\n"  # not valid YAML, as a case.yaml is while its run is still writing it


def _two_pursue_jobs(root):
    _write_job(root, id=JOB_A, status="pursue", source_ids=["greenhouse:a:1"])
    _write_job(root, id=JOB_B, status="pursue", source_ids=["greenhouse:b:1"])
    for job in (JOB_A, JOB_B):
        (root / "tracker" / "jobs" / job / "case.yaml").write_text(HALF_WRITTEN, encoding="utf-8")


def _tailor_run_of(monkeypatch, job):
    monkeypatch.setenv("JF_RUN_KIND", "tailor")
    monkeypatch.setenv("JF_RUN_JOB", job)


def _manager_runs(tmp_path, monkeypatch, runs, *, server_pid=None):
    """What the local manager's `active.pid` says is running right now: `runs` is a list of (kind, job). Written where `jf` looks (<config>/jf-local/runs)."""
    import json
    import os

    config = tmp_path / "manager-config"
    monkeypatch.setenv("JF_CONFIG_DIR", str(config))
    folder = config / "jf-local" / "runs"
    folder.mkdir(parents=True)
    from jobfinder import validate

    body = {"server_pid": server_pid or os.getpid(), "server_start": validate.process_start(server_pid or os.getpid()), "runs": [{"run_id": "0" * 16, "kind": kind, "job": job} for kind, job in runs]}
    (folder / "active.pid").write_text(json.dumps(body), encoding="utf-8")


def _case_paths(errors):
    return [e.split(":")[0] for e in errors if "case.yaml" in e]


def test_a_tailor_run_does_not_see_the_draft_problems_of_a_job_whose_own_tailor_run_is_active(tmp_path, monkeypatch):
    from jobfinder import case

    _two_pursue_jobs(tmp_path)
    _manager_runs(tmp_path, monkeypatch, [("tailor", JOB_A), ("tailor", JOB_B)])
    _tailor_run_of(monkeypatch, JOB_A)
    paths = _case_paths(case.validate_cases(tmp_path))
    assert not any(JOB_B in p for p in paths)
    assert any(JOB_A in p for p in paths)  # the run's own drafts are still judged


def test_a_tailor_run_still_judges_another_job_when_no_run_of_that_job_is_active(tmp_path, monkeypatch):
    from jobfinder import case

    _two_pursue_jobs(tmp_path)
    _tailor_run_of(monkeypatch, JOB_A)
    monkeypatch.setenv("JF_CONFIG_DIR", str(tmp_path / "no-manager"))  # no active.pid at all
    assert any(JOB_B in p for p in _case_paths(case.validate_cases(tmp_path)))
    _manager_runs(tmp_path, monkeypatch, [("tailor", JOB_A)])  # only its own run is listed
    assert any(JOB_B in p for p in _case_paths(case.validate_cases(tmp_path)))
    (tmp_path / "manager-config" / "jf-local" / "runs" / "active.pid").unlink()
    assert any(JOB_B in p for p in _case_paths(case.validate_cases(tmp_path)))


def test_only_a_tailor_run_of_that_job_hides_it_not_another_kind_nor_a_dead_server(tmp_path, monkeypatch):
    from jobfinder import case

    _two_pursue_jobs(tmp_path)
    _tailor_run_of(monkeypatch, JOB_A)
    _manager_runs(tmp_path, monkeypatch, [("check-email", JOB_B)])
    assert any(JOB_B in p for p in _case_paths(case.validate_cases(tmp_path)))
    (tmp_path / "manager-config" / "jf-local" / "runs" / "active.pid").unlink()
    (tmp_path / "manager-config" / "jf-local" / "runs").rmdir()
    (tmp_path / "manager-config" / "jf-local").rmdir()
    (tmp_path / "manager-config").rmdir()
    _manager_runs(tmp_path, monkeypatch, [("tailor", JOB_B)], server_pid=2**31 - 2)  # a server that is gone
    assert any(JOB_B in p for p in _case_paths(case.validate_cases(tmp_path)))


def test_a_job_with_an_active_link_is_skipped_too_while_its_own_run_is_listed(tmp_path, monkeypatch):
    """A tailored job (it has a link) can be redrafted: while its own run is listed, a neighbour's validate leaves its half-written case.yaml alone."""
    from jobfinder import case

    _two_pursue_jobs(tmp_path)
    token = "a" * 32
    (tmp_path / "tracker" / "links.yaml").write_text(
        f"links:\n- token: {token}\n  job: {JOB_B}\n  kind: company\n  created: '2026-10-10'\n  revoked: null\n", encoding="utf-8")
    _manager_runs(tmp_path, monkeypatch, [("tailor", JOB_A), ("tailor", JOB_B)])
    _tailor_run_of(monkeypatch, JOB_A)
    paths = _case_paths(case.validate_cases(tmp_path))
    assert not any(JOB_B in p for p in paths)
    assert any(JOB_A in p for p in paths)


# ---- redrafting a tailored job: its drafts are skipped for a neighbour, what protects the live link is not ---------------------------------

FIXTURE_TRACKER = Path(__file__).parent / "fixtures" / "site_tracker"
LINKED_JOB = "2026-10-01-acme-ai-vp-engineering"  # the fixture's job: a case.yaml, resume.md, cover.md, claims.md and a resume PDF
NEIGHBOUR = "2026-10-02-globex-director-platform"
INTRO = "Acme AI builds agents for enterprises. This is how I run one with guardrails: a team grown from zero to 31."


def _redrafting_root(tmp_path):
    """The fixture tracker with an active company link on LINKED_JOB, now `tailored` and half-redrafted: a broken case.yaml, a resume.md that
    would fail the dossier's guard and a resume.html still holding {{TARGET_ROLE}}."""
    import shutil

    from jobfinder import links

    root = tmp_path / "t"
    shutil.copytree(FIXTURE_TRACKER, root)
    links.create_link(root, LINKED_JOB, "Acme AI", INTRO, date(2026, 10, 13))
    folder = root / "tracker" / "jobs" / LINKED_JOB
    job_md = folder / "job.md"
    job_md.write_text(job_md.read_text(encoding="utf-8").replace("status: applied", "status: tailored").replace("applied_on: 2026-10-03", "applied_on: null"), encoding="utf-8")
    (folder / "case.yaml").write_text(HALF_WRITTEN, encoding="utf-8")
    resume = folder / "resume.md"
    resume.write_text(resume.read_text(encoding="utf-8") + "\n- Saved $9,876,543 last year\n", encoding="utf-8")
    (folder / "resume.html").write_text("<h2>Highlights for {{TARGET_ROLE}}</h2>\n", encoding="utf-8")
    (root / "profile" / "private-comp.md").write_text("synthetic\n", encoding="utf-8")
    return root


def _validate_output(root, capsys):
    from jobfinder import cli

    code = cli.main(["--root", str(root), "validate"])
    return code, capsys.readouterr().out


def test_a_redrafting_tailored_job_with_a_link_is_skipped_for_a_neighbour_while_its_run_is_live(tmp_path, monkeypatch, capsys):
    root = _redrafting_root(tmp_path)
    _manager_runs(tmp_path, monkeypatch, [("tailor", LINKED_JOB), ("tailor", NEIGHBOUR)])
    _tailor_run_of(monkeypatch, NEIGHBOUR)
    _, out = _validate_output(root, capsys)
    assert f"tracker/jobs/{LINKED_JOB}/case.yaml" not in out
    assert "TARGET_ROLE" not in out
    assert "dossier for 'Acme AI'" not in out


def test_the_same_job_is_judged_when_no_live_run_is_listed_for_it(tmp_path, monkeypatch, capsys):
    root = _redrafting_root(tmp_path)
    _tailor_run_of(monkeypatch, NEIGHBOUR)
    monkeypatch.setenv("JF_CONFIG_DIR", str(tmp_path / "no-manager"))
    code, out = _validate_output(root, capsys)
    assert code == 1
    assert f"tracker/jobs/{LINKED_JOB}/case.yaml" in out
    assert "{{TARGET_ROLE}}" in out
    assert "dossier for 'Acme AI'" in out
    _manager_runs(tmp_path, monkeypatch, [("tailor", NEIGHBOUR)])  # a manager is live, but no run of that job is listed
    assert f"tracker/jobs/{LINKED_JOB}/case.yaml" in _validate_output(root, capsys)[1]


def test_a_stale_active_pid_hides_no_linked_job_draft(tmp_path, monkeypatch, capsys):
    root = _redrafting_root(tmp_path)
    _manager_runs(tmp_path, monkeypatch, [("tailor", LINKED_JOB), ("tailor", NEIGHBOUR)], server_pid=2**31 - 2)  # a server that is gone
    _tailor_run_of(monkeypatch, NEIGHBOUR)
    code, out = _validate_output(root, capsys)
    assert code == 1
    assert f"tracker/jobs/{LINKED_JOB}/case.yaml" in out and "dossier for 'Acme AI'" in out


def test_the_redrafting_run_still_judges_its_own_drafts(tmp_path, monkeypatch, capsys):
    root = _redrafting_root(tmp_path)
    _manager_runs(tmp_path, monkeypatch, [("tailor", LINKED_JOB), ("tailor", NEIGHBOUR)])
    _tailor_run_of(monkeypatch, LINKED_JOB)
    code, out = _validate_output(root, capsys)
    assert code == 1
    assert f"tracker/jobs/{LINKED_JOB}/case.yaml" in out and "{{TARGET_ROLE}}" in out and "dossier for 'Acme AI'" in out


def test_the_link_checks_still_run_for_a_job_whose_drafts_are_skipped(tmp_path, monkeypatch, capsys):
    """Only the draft-file checks are scoped: a missing PDF (a deploy requirement) and a bad link intro are still findings."""
    root = _redrafting_root(tmp_path)
    (root / "tracker" / "jobs" / LINKED_JOB / "Jordan-Example-Resume-AcmeAI.pdf").unlink()
    _manager_runs(tmp_path, monkeypatch, [("tailor", LINKED_JOB), ("tailor", NEIGHBOUR)])
    _tailor_run_of(monkeypatch, NEIGHBOUR)
    code, out = _validate_output(root, capsys)
    assert code == 1
    assert "tracker/links.yaml[0]" in out and "Resume" in out
    assert f"tracker/jobs/{LINKED_JOB}/case.yaml" not in out


def test_a_tailor_run_still_sees_its_own_draft_problems(tmp_path, monkeypatch, capsys):
    from jobfinder import cli

    _two_pursue_jobs(tmp_path)
    _manager_runs(tmp_path, monkeypatch, [("tailor", JOB_A), ("tailor", JOB_B)])
    _tailor_run_of(monkeypatch, JOB_B)
    assert cli.main(["--root", str(tmp_path), "validate"]) == 1
    out = capsys.readouterr().out
    assert f"tracker/jobs/{JOB_B}/case.yaml" in out
    assert f"tracker/jobs/{JOB_A}/case.yaml" not in out  # the other run's draft is that run's business


def test_without_the_run_environment_every_jobs_draft_problems_are_reported(tmp_path, monkeypatch):
    from jobfinder import case

    for name in ("JF_RUN_KIND", "JF_RUN_JOB"):
        monkeypatch.delenv(name, raising=False)
    _two_pursue_jobs(tmp_path)
    paths = _case_paths(case.validate_cases(tmp_path))
    assert any(JOB_A in p for p in paths) and any(JOB_B in p for p in paths)
    # another kind of run (check-email) does not hide them either
    monkeypatch.setenv("JF_RUN_KIND", "check-email")
    monkeypatch.setenv("JF_RUN_JOB", JOB_A)
    paths = _case_paths(case.validate_cases(tmp_path))
    assert any(JOB_B in p for p in paths)


def test_a_tailor_run_still_sees_another_jobs_job_md_problems(tmp_path, monkeypatch):
    _two_pursue_jobs(tmp_path)
    _write_job(tmp_path, id=JOB_B, status="pursue", source_ids=["greenhouse:b:1"], remote="mars")  # a broken job.md: only draft-file checks are scoped
    _tailor_run_of(monkeypatch, JOB_A)
    errors = validate_tree(tmp_path)
    assert any(e.startswith(f"tracker/jobs/{JOB_B}/job.md") and "remote" in e for e in errors)


# ---- a leftover {{TARGET_ROLE}} in a draft of a queue job --------------------------------------------------------------------------------


def _draft_with_role_placeholder(root, status, name="resume.html", job=JOB_A):
    _write_job(root, id=job, status=status, source_ids=["greenhouse:a:1"])
    (root / "tracker" / "jobs" / job / name).write_text("<h2>Highlights for {{TARGET_ROLE}}</h2>\n", encoding="utf-8")


def test_validate_reports_a_leftover_target_role_placeholder_in_a_tailored_job_as_an_error(tmp_path, monkeypatch):
    for name in ("JF_RUN_KIND", "JF_RUN_JOB"):
        monkeypatch.delenv(name, raising=False)
    _draft_with_role_placeholder(tmp_path, "tailored")  # it shipped
    errors = validate_tree(tmp_path)
    assert any(e.startswith(f"tracker/jobs/{JOB_A}/resume.html") and "{{TARGET_ROLE}}" in e for e in errors)
    assert not any("Highlights for" in e for e in errors), errors  # the file is named, its text is not quoted


def test_validate_reports_a_leftover_target_role_placeholder_in_a_pursue_job_as_a_warning_naming_the_job(tmp_path, monkeypatch):
    """A draft still being written (or left by a cut-short run) must not fail validate for the other jobs: not an error, so Approve of another job and a headless run's 0 problem(s) stay clear."""
    for name in ("JF_RUN_KIND", "JF_RUN_JOB"):
        monkeypatch.delenv(name, raising=False)
    _draft_with_role_placeholder(tmp_path, "pursue")
    assert not any("TARGET_ROLE" in e for e in validate_tree(tmp_path))
    warnings = validate_warnings(tmp_path)
    assert any(w.startswith(f"tracker/jobs/{JOB_A}/resume.html") and "{{TARGET_ROLE}}" in w for w in warnings), warnings
    assert not any("Highlights for" in w for w in warnings), warnings


@pytest.mark.parametrize("status", ["found", "applied", "skip"])
def test_validate_leaves_the_placeholder_alone_outside_the_queue(tmp_path, monkeypatch, status):
    for name in ("JF_RUN_KIND", "JF_RUN_JOB"):
        monkeypatch.delenv(name, raising=False)
    _draft_with_role_placeholder(tmp_path, status)
    assert not any("TARGET_ROLE" in e for e in validate_tree(tmp_path))


# ---- a leftover {{CASE_LINK}} in the materials: nothing replaced or removed it ------------------------------------------------------------

CASE_LINK = "{{CASE_LINK}}"
OWNER_SITE_ON = "display_name: Jordan Example\nfile_stem: Jordan-Example\nsite_url: https://cases.example.com\n"


def _material_with_case_link(root, status, name="cover.md", job=JOB_A):
    _write_job(root, id=job, status=status, source_ids=["greenhouse:a:1"])
    (root / "tracker" / "jobs" / job / name).write_text(f"Hello\n{CASE_LINK}\n", encoding="utf-8")


def _no_run(monkeypatch):
    for name in ("JF_RUN_KIND", "JF_RUN_JOB"):
        monkeypatch.delenv(name, raising=False)


def _site_on(root):
    (root / "profile").mkdir(parents=True, exist_ok=True)
    (root / "profile" / "owner.yaml").write_text(OWNER_SITE_ON, encoding="utf-8")


def test_a_tailored_job_with_the_site_on_may_hold_the_placeholder_while_it_is_redrafted(tmp_path, monkeypatch):
    _no_run(monkeypatch)
    _site_on(tmp_path)
    _material_with_case_link(tmp_path, "tailored")
    assert not any(CASE_LINK in e for e in validate_tree(tmp_path))


def test_an_applied_job_holding_the_placeholder_is_an_error_whatever_the_site(tmp_path, monkeypatch):
    _no_run(monkeypatch)
    _site_on(tmp_path)
    _material_with_case_link(tmp_path, "applied")
    assert any(CASE_LINK in e for e in validate_tree(tmp_path))


@pytest.mark.parametrize("name", ["resume.html", "resume.md", "cover.md", "Jordan-Example-Cover-Letter-Acme.txt"])
def test_validate_reports_a_leftover_case_link_placeholder_in_an_applied_job_as_an_error(tmp_path, monkeypatch, name):
    _no_run(monkeypatch)
    _material_with_case_link(tmp_path, "applied", name)
    errors = validate_tree(tmp_path)
    assert any(e.startswith(f"tracker/jobs/{JOB_A}/{name}") and CASE_LINK in e for e in errors), errors
    assert not any("Hello" in e for e in errors)  # the file is named, its text is not quoted


@pytest.mark.parametrize("name", ["resume.html", "resume.md", "cover.md", "Jordan-Example-Cover-Letter-Acme.txt"])
def test_a_tailored_redraft_with_the_site_off_holding_the_placeholder_is_a_warning_naming_the_job(tmp_path, monkeypatch, name):
    # An error would fail the validate step of every other headless tailor run until this job is approved again.
    _no_run(monkeypatch)
    _material_with_case_link(tmp_path, "tailored", name)
    assert not any(CASE_LINK in e for e in validate_tree(tmp_path))
    assert any(w.startswith(f"tracker/jobs/{JOB_A}/{name}") and CASE_LINK in w for w in validate_warnings(tmp_path))


def test_a_tailored_job_with_an_applied_date_holding_the_placeholder_is_still_an_error_with_the_site_off(tmp_path, monkeypatch):
    _no_run(monkeypatch)
    _material_with_case_link(tmp_path, "tailored")
    job_md = tmp_path / "tracker" / "jobs" / JOB_A / "job.md"
    job_md.write_text(job_md.read_text(encoding="utf-8").replace("applied_on: null", "applied_on: 2026-10-03"), encoding="utf-8")
    assert any(CASE_LINK in e for e in validate_tree(tmp_path))
    assert not any(CASE_LINK in w for w in validate_warnings(tmp_path))


def test_validate_reports_a_leftover_case_link_placeholder_in_a_pursue_job_as_a_warning_when_the_site_is_off(tmp_path, monkeypatch):
    _no_run(monkeypatch)
    _material_with_case_link(tmp_path, "pursue")
    assert not any(CASE_LINK in e for e in validate_tree(tmp_path))
    assert any(w.startswith(f"tracker/jobs/{JOB_A}/cover.md") and CASE_LINK in w for w in validate_warnings(tmp_path))


def test_a_pursue_draft_with_the_site_on_is_expected_to_hold_the_placeholder_until_approve(tmp_path, monkeypatch):
    _no_run(monkeypatch)
    (tmp_path / "profile").mkdir(parents=True, exist_ok=True)
    (tmp_path / "profile" / "owner.yaml").write_text(OWNER_SITE_ON, encoding="utf-8")
    _material_with_case_link(tmp_path, "pursue")
    assert not any(CASE_LINK in w for w in validate_warnings(tmp_path))


@pytest.mark.parametrize("status", ["found", "skip", "rejected"])
def test_validate_leaves_a_case_link_placeholder_alone_outside_the_queue_and_sent_jobs(tmp_path, monkeypatch, status):
    _no_run(monkeypatch)
    _material_with_case_link(tmp_path, status)
    assert not any(CASE_LINK in e for e in validate_tree(tmp_path))


def test_a_manager_marker_is_trusted_only_for_the_process_that_wrote_it(tmp_path, monkeypatch):
    """A pid reused after a crash must not make a stale active.pid believed: the recorded start time has to be the live process's. Unsure means not alive."""
    import os

    from jobfinder import validate

    mine = validate.process_start(os.getpid())
    assert mine, "ps must be able to say when this process started"
    assert validate.marker_alive(os.getpid(), mine) is True
    assert validate.marker_alive(os.getpid(), "Mon Jan  1 00:00:00 2001") is False  # the id now belongs to another process
    assert validate.marker_alive(os.getpid(), None) is False  # an old file, or a server whose start could not be read: do not trust it
    assert validate.marker_alive(2**31 - 2, mine) is False  # no such process
    monkeypatch.setattr(validate, "process_start", lambda pid: None)  # ps cannot say
    assert validate.marker_alive(os.getpid(), mine) is False


def test_a_marker_with_a_wrong_start_time_hides_no_other_draft(tmp_path, monkeypatch):
    import json
    import os

    from jobfinder import case

    _two_pursue_jobs(tmp_path)
    _manager_runs(tmp_path, monkeypatch, [("tailor", JOB_A), ("tailor", JOB_B)])
    marker = tmp_path / "manager-config" / "jf-local" / "runs" / "active.pid"
    body = json.loads(marker.read_text(encoding="utf-8"))
    assert body["server_pid"] == os.getpid()
    body["server_start"] = "Mon Jan  1 00:00:00 2001"
    marker.write_text(json.dumps(body), encoding="utf-8")
    _tailor_run_of(monkeypatch, JOB_A)
    assert any(JOB_B in p for p in _case_paths(case.validate_cases(tmp_path)))  # judged, not skipped


def test_validate_reports_a_temp_file_a_killed_write_left_in_a_job_folder(tmp_path, monkeypatch):
    import os

    for name in ("JF_RUN_KIND", "JF_RUN_JOB"):
        monkeypatch.delenv(name, raising=False)
    _write_job(tmp_path, id=JOB_A, status="pursue", source_ids=["greenhouse:a:1"])
    folder = tmp_path / "tracker" / "jobs" / JOB_A
    (folder / "messages").mkdir()
    (folder / f".job.md.{2**31 - 2}.deadbeef.tmp").write_text("---\nnotes: owner-only\n---\n", encoding="utf-8")
    (folder / "messages" / f".2026-10-10-in-x.md.{2**31 - 2}.deadbeef.tmp").write_text("x", encoding="utf-8")
    (folder / f".job.md.{os.getpid()}.cafef00d.tmp").write_text("x", encoding="utf-8")  # a writer that is still running is not a leftover
    assert not any("leftover temp file" in e for e in validate_tree(tmp_path))  # a warning: a headless run cannot clear it, so it must not fail the run
    warnings = validate_warnings(tmp_path)
    assert f"tracker/jobs/{JOB_A}/.job.md.{2**31 - 2}.deadbeef.tmp: leftover temp file of an interrupted write; delete it" in warnings
    assert any(w.startswith(f"tracker/jobs/{JOB_A}/messages/.2026-10-10-in-x.md.") and "leftover temp file" in w for w in warnings)
    assert not any(str(os.getpid()) in w for w in warnings)
    assert not any("owner-only" in w for w in warnings)


def test_the_validate_draft_names_match_the_tailor_guards():
    from jobfinder import tailor_guard
    from jobfinder.validate import TAILOR_DRAFT_NAMES

    assert set(TAILOR_DRAFT_NAMES) == set(tailor_guard.DRAFT_FILES)


def test_one_validate_run_asks_ps_about_the_manager_once(tmp_path, monkeypatch, capsys):
    """Inside a headless tailor run every job's draft check asks whether the manager's marker is believed; `ps` is forked once per run, not once per job."""
    from jobfinder import cli, validate

    for n in range(5):
        _draft_with_role_placeholder(tmp_path, "pursue" if n % 2 else "tailored", job=f"2026-10-1{n}-acme-vp-engineering")
        (tmp_path / "tracker" / "jobs" / f"2026-10-1{n}-acme-vp-engineering" / "case.yaml").write_text(HALF_WRITTEN, encoding="utf-8")
    _manager_runs(tmp_path, monkeypatch, [("tailor", "2026-10-10-acme-vp-engineering")])
    _tailor_run_of(monkeypatch, "2026-10-10-acme-vp-engineering")
    calls = []
    real = validate.subprocess.run

    def counting(cmd, *args, **kwargs):
        calls.append(cmd[0])
        return real(cmd, *args, **kwargs)

    monkeypatch.setattr(validate.subprocess, "run", counting)
    cli.main(["--root", str(tmp_path), "validate"])
    capsys.readouterr()
    assert calls.count("ps") == 1, calls


def test_the_ps_cache_does_not_outlive_one_validate_run(tmp_path, monkeypatch):
    from jobfinder import validate

    mine = validate.process_start(__import__("os").getpid())
    answers = iter([mine, None])
    monkeypatch.setattr(validate, "_ps_lookup", lambda pid: next(answers))
    with validate.ps_cache():
        assert validate.process_start(1234) == mine
        assert validate.process_start(1234) == mine  # cached inside the run
    assert validate.process_start(1234) is None  # a later call asks again


def test_a_tailor_run_does_not_judge_the_half_written_draft_of_another_active_run(tmp_path, monkeypatch):
    _draft_with_role_placeholder(tmp_path, "pursue", job=JOB_B)
    _manager_runs(tmp_path, monkeypatch, [("tailor", JOB_A), ("tailor", JOB_B)])
    _tailor_run_of(monkeypatch, JOB_A)
    assert not any("TARGET_ROLE" in e for e in validate_tree(tmp_path))
