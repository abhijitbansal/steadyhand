"""Apply-record tooling: vendor detection, fields.yaml, apply-record, cover-pdf. Neutral fixtures only."""
import io
from datetime import date

import pytest
import yaml

from jobfinder import apply_record, bank, cli, frontmatter, private_answers, render, validate
from jobfinder.frontmatter import Doc

JOB = "2026-10-20-example-vp-engineering"
RESUME = "Ada-Example-Resume-Example.pdf"
COVER = "Ada-Example-Cover-Letter-Example.txt"
TODAY = "2026-10-20"
FAKE_AMOUNT = "123456"


def job_meta(**overrides):
    meta = {
        "id": JOB, "company": "Example Co", "title": "VP Engineering",
        "urls": ["https://www.linkedin.com/jobs/view/1", "https://job-boards.greenhouse.io/example/jobs/777"],
        "source_ids": ["greenhouse:example:777"], "sources": ["ats"], "location": "Remote - US",
        "remote": "remote-us", "comp_posted": None, "base_min": None, "base_max": None,
        "found": date(2026, 10, 10), "status": "tailored", "score": None, "score_band": None,
        "comp_flag": "unknown", "score_reasons": [], "applied_on": None, "apply_method": None,
        "resume_version": None, "contacts": [], "next_action": "apply", "next_action_due": None,
        "updated": date(2026, 10, 10),
    }
    meta.update(overrides)
    return meta


def row(**overrides):
    base = {"label": "First name", "type": "text", "canonical_key": "first_name", "value": "Ada",
            "source": "bank", "read_back": True, "guarded": False}
    base.update(overrides)
    return base


def fields_doc(**overrides):
    doc = {"ats": "greenhouse", "form_url": "https://job-boards.greenhouse.io/example/jobs/777",
           "requisition_id": "777", "cover_letter": "file", "fields": [row()]}
    doc.update(overrides)
    return doc


@pytest.fixture
def run(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("JF_TODAY", TODAY)

    def _run(*args, stdin=None):
        if stdin is not None:
            monkeypatch.setattr("sys.stdin", io.StringIO(stdin))
        code = cli.main(["--root", str(tmp_path), *args])
        captured = capsys.readouterr()
        return code, captured.out, captured.err

    return _run


@pytest.fixture
def job_dir(tmp_path):
    folder = tmp_path / "tracker" / "jobs" / JOB
    frontmatter.write(folder / "job.md", Doc(job_meta(), "notes\n"))
    for name in ("jd.md", "resume.md", "resume.html", "claims.md", "cover.md"):
        (folder / name).write_text("Dear team,\n\nFirst <b> paragraph.\nSecond line.\n\nThanks.\n")
    (folder / RESUME).write_bytes(b"%PDF-1.4 fake")
    (folder / COVER).write_text("cover text")
    return folder


def write_fields(tmp_path, doc, name="form.yaml"):
    path = tmp_path / name
    path.write_text(yaml.safe_dump(doc, sort_keys=False))
    return str(path)


def messages(folder):
    return sorted((folder / "messages").glob("*.md")) if (folder / "messages").exists() else []


# ---- detect_vendor / ats-detect -------------------------------------------------

@pytest.mark.parametrize("url,vendor", [
    ("https://job-boards.greenhouse.io/x/jobs/1", "greenhouse"),
    ("https://boards.greenhouse.io/x/jobs/1", "greenhouse"),
    ("https://jobs.ashbyhq.com/x/abc", "ashby"),
    ("https://jobs.lever.co/x/abc", "lever"),
    ("https://example.wd5.myworkdayjobs.com/en-US/site/job/1", "workday"),
    ("https://jobs.smartrecruiters.com/Example/1", "smartrecruiters"),
    ("https://careers-example.icims.com/jobs/1/job", "icims"),
    ("https://example.taleo.net/careersection/2/jobdetail.ftl", "taleo"),
    ("https://abc.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/x/job/1", "oracle"),
    ("https://example.wd3.successfactors.com/career?x=1", "successfactors"),
    ("https://example.avature.net/careers/JobDetail/1", "avature"),
    ("https://jobs.example.com/careersmarketplace/JobDetail/1", "avature"),
    ("https://www.linkedin.com/jobs/view/1", "linkedin"),
    ("https://careers.example.com/open/1", "custom"),
    ("https://notgreenhouse.io/x", "custom"),
])
def test_detect_vendor_table(url, vendor):
    assert apply_record.detect_vendor(url) == vendor


def test_detect_vendor_embedded_greenhouse_param():
    assert apply_record.detect_vendor("https://careers.example.com/job?gh_jid=123") == "greenhouse"


def test_detect_vendor_garbage_is_custom():
    assert apply_record.detect_vendor("not a url") == "custom"


def test_ats_detect_prefers_non_linkedin_and_stores(run, job_dir):
    code, out, _ = run("ats-detect", JOB)
    assert code == 0 and out.strip() == "greenhouse"
    assert frontmatter.read(job_dir / "job.md").meta["ats"] == "greenhouse"
    assert validate.validate_tree(job_dir.parents[2]) == []


def test_ats_detect_sets_apply_url_for_non_linkedin_url(run, job_dir):
    code, _, _ = run("ats-detect", JOB)
    assert code == 0
    meta = frontmatter.read(job_dir / "job.md").meta
    assert meta["apply_url"] == "https://job-boards.greenhouse.io/example/jobs/777"


@pytest.mark.parametrize(("posting", "form"), [
    ("https://jobs.ashbyhq.com/acme/0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b",
     "https://jobs.ashbyhq.com/acme/0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b/application"),
    ("https://jobs.lever.co/acme/0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b",
     "https://jobs.lever.co/acme/0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b/apply"),
])
def test_ats_detect_stores_the_form_url_for_ashby_and_lever(run, job_dir, posting, form):
    frontmatter.write(job_dir / "job.md", Doc(job_meta(urls=[posting]), ""))
    code, _, _ = run("ats-detect", JOB)
    assert code == 0
    assert frontmatter.read(job_dir / "job.md").meta["apply_url"] == form


def test_ats_detect_marks_the_link_as_from_the_posting(run, job_dir, tmp_path):
    code, _, _ = run("ats-detect", JOB)
    assert code == 0
    meta = frontmatter.read(job_dir / "job.md").meta
    assert meta["apply_url"] and meta["apply_url_source"] == "posting"
    assert validate.validate_tree(tmp_path) == []


def test_ats_detect_storing_the_posting_link_settles_a_pending_suggestion(run, job_dir):
    frontmatter.write(job_dir / "job.md", Doc(job_meta(apply_url_suggested="https://careers.example.com/apply/9"), ""))
    run("ats-detect", JOB)
    meta = frontmatter.read(job_dir / "job.md").meta
    assert meta["apply_url_source"] == "posting" and meta["apply_url_suggested"] is None


def test_ats_detect_sets_the_source_only_when_it_stores_the_link(run, job_dir):
    frontmatter.write(job_dir / "job.md", Doc(job_meta(apply_url="https://careers.example.com/apply/9", apply_url_source="owner"), ""))
    run("ats-detect", JOB)
    meta = frontmatter.read(job_dir / "job.md").meta
    assert meta["apply_url"] == "https://careers.example.com/apply/9" and meta["apply_url_source"] == "owner"
    frontmatter.write(job_dir / "job.md", Doc(job_meta(urls=["https://www.linkedin.com/jobs/view/1"]), ""))
    run("ats-detect", JOB)
    meta = frontmatter.read(job_dir / "job.md").meta
    assert not meta.get("apply_url") and not meta.get("apply_url_source")
    frontmatter.write(job_dir / "job.md", Doc(job_meta(urls=["https://careers.example.com/open/1"]), ""))
    run("ats-detect", JOB)
    assert not frontmatter.read(job_dir / "job.md").meta.get("apply_url_source")


def test_ats_detect_keeps_an_existing_apply_url(run, job_dir):
    frontmatter.write(job_dir / "job.md", Doc(job_meta(apply_url="https://careers.example.com/apply/9"), ""))
    code, _, _ = run("ats-detect", JOB)
    assert code == 0
    assert frontmatter.read(job_dir / "job.md").meta["apply_url"] == "https://careers.example.com/apply/9"


def test_ats_detect_leaves_apply_url_for_linkedin_only(run, job_dir):
    frontmatter.write(job_dir / "job.md", Doc(job_meta(urls=["https://www.linkedin.com/jobs/view/1"]), ""))
    code, out, _ = run("ats-detect", JOB)
    assert code == 0 and out.strip() == "linkedin"
    assert not frontmatter.read(job_dir / "job.md").meta.get("apply_url")


@pytest.mark.parametrize("url", [
    "https://tracker.mail.example.test/click?u=abc",
    "https://jobs-aggregator.example.test/listing/42",
])
def test_ats_detect_custom_vendor_stores_ats_but_no_apply_url(run, job_dir, url):
    """A URL no ATS rule recognises may be an aggregator or tracking link: it is never promoted to apply_url."""
    frontmatter.write(job_dir / "job.md", Doc(job_meta(urls=[url]), ""))
    code, out, err = run("ats-detect", JOB)
    assert code == 0, err
    assert out.strip() == "custom"
    meta = frontmatter.read(job_dir / "job.md").meta
    assert meta["ats"] == "custom" and "apply_url" not in meta


@pytest.mark.parametrize("url", ["not a url", "www.example.com/careers/1"])
def test_ats_detect_scheme_less_url_stores_ats_but_no_apply_url(run, job_dir, url):
    frontmatter.write(job_dir / "job.md", Doc(job_meta(urls=[url]), ""))
    code, out, err = run("ats-detect", JOB)
    assert code == 0, err
    assert out.strip() == "custom"
    meta = frontmatter.read(job_dir / "job.md").meta
    assert meta["ats"] == "custom" and "apply_url" not in meta


def test_ats_detect_falls_back_to_linkedin(run, job_dir):
    meta = job_meta(urls=["https://www.linkedin.com/jobs/view/1"])
    frontmatter.write(job_dir / "job.md", Doc(meta, ""))
    code, out, _ = run("ats-detect", JOB)
    assert code == 0 and out.strip() == "linkedin"


def test_ats_detect_no_url_exits_1(run, job_dir):
    frontmatter.write(job_dir / "job.md", Doc(job_meta(urls=[]), ""))
    code, out, _ = run("ats-detect", JOB)
    assert code == 1 and out.strip() == ""
    assert "ats" not in frontmatter.read(job_dir / "job.md").meta


def test_ats_detect_unknown_job_exits_2(run, job_dir):
    code, _, err = run("ats-detect", "no-such-job")
    assert code == 2 and "no job matches" in err


def test_validate_rejects_unknown_ats_value():
    errors = validate.validate_job(job_meta(ats="mainframe"))
    assert any("ats must be one of" in e for e in errors)
    assert validate.validate_job(job_meta(ats="workday")) == []


# ---- fields.yaml schema ---------------------------------------------------------

def test_fields_doc_good_has_no_errors():
    assert validate.validate_fields_doc(fields_doc()) == []


@pytest.mark.parametrize("mutate,needle", [
    (lambda d: d.pop("ats"), "ats"),
    (lambda d: d.update(ats="mainframe"), "ats must be one of"),
    (lambda d: d.pop("form_url"), "form_url"),
    (lambda d: d.update(cover_letter="maybe"), "cover_letter must be one of"),
    (lambda d: d.update(fields="nope"), "fields must be a list"),
    (lambda d: d.update(requisition_id=777), "requisition_id"),
    (lambda d: d["fields"][0].update(type="slider"), "type must be one of"),
    (lambda d: d["fields"][0].update(source="guess"), "source must be one of"),
    (lambda d: d["fields"][0].update(label=""), "label"),
    (lambda d: d["fields"][0].update(read_back="yes"), "read_back must be true or false"),
    (lambda d: d["fields"][0].update(source="user", value=None, read_back=False), "needs a value"),
    (lambda d: d["fields"][0].update(source="user", value="  ", read_back=False), "needs a value"),
    (lambda d: d["fields"][0].update(source="assumed", read_back=True), "assumed row must have read_back false"),
    (lambda d: d["fields"][0].update(source="bank", value=None, read_back=True), "read_back true needs a value"),
    (lambda d: d["fields"][0].update(source="generated", type="textarea", guarded=False), "guarded must be true"),
])
def test_fields_doc_bad_inputs_are_caught(mutate, needle):
    doc = fields_doc()
    mutate(doc)
    errors = validate.validate_fields_doc(doc)
    assert any(needle in e for e in errors), errors


def test_fields_doc_generated_textarea_guarded_ok():
    doc = fields_doc(fields=[row(source="generated", type="textarea", guarded=True)])
    assert validate.validate_fields_doc(doc) == []


def test_fields_doc_not_a_mapping():
    assert validate.validate_fields_doc(["x"]) != []


def test_fields_doc_checkbox_false_counts_as_a_value():
    doc = fields_doc(fields=[row(type="checkbox", value=False, source="user")])
    assert validate.validate_fields_doc(doc) == []


# ---- record_readiness -----------------------------------------------------------

def test_record_readiness_lists_each_missing_file(tmp_path):
    empty = tmp_path / "empty-job"
    empty.mkdir()
    assert apply_record.record_readiness(empty) == [
        "exactly one *-Resume-*.pdf required (found 0)",
        "jd.md is missing", "cover.md is missing", "resume.md is missing",
        "resume.html is missing", "claims.md is missing",
        "exactly one *-Cover-Letter-*.txt required (found 0)",
    ]


def test_record_readiness_empty_when_complete(tmp_path):
    from jobfinder import init_workspace

    init_workspace.scaffold(tmp_path / "ws")
    job = tmp_path / "ws" / "tracker" / "jobs" / "2026-10-12-acme-ai-vp-engineering"
    assert apply_record.record_readiness(job) == []


def test_record_readiness_skips_cover_when_none(job_dir):
    (job_dir / COVER).unlink()
    assert apply_record.record_readiness(job_dir) != []
    assert apply_record.record_readiness(job_dir, cover_letter="none") == []


# ---- apply-record ---------------------------------------------------------------

def record(run, tmp_path, doc=None, *extra, job=JOB, method="ats"):
    path = write_fields(tmp_path, doc if doc is not None else fields_doc())
    return run("apply-record", job, "--fields-file", path, "--method", method, *extra)


def test_apply_record_happy_path(run, tmp_path, job_dir):
    doc = fields_doc(fields=[row(), row(label="Phone", canonical_key="phone", value="555-0100", source="user"),
                             row(label="Pronouns", value=None, source="assumed", read_back=False)])
    code, out, err = record(run, tmp_path, doc)
    assert code == 0, err
    meta = frontmatter.read(job_dir / "job.md").meta
    assert meta["status"] == "applied" and meta["apply_method"] == "ats"
    assert meta["applied_on"] == date(2026, 10, 20)
    assert yaml.safe_load((job_dir / "fields.yaml").read_text()) == doc
    (msg,) = messages(job_dir)
    parsed = frontmatter.read(msg)
    assert parsed.meta["channel"] == "ats-form" and parsed.meta["direction"] == "out"
    assert parsed.meta["counterpart"] == "Example Co careers" and parsed.meta["subject"] == "Application submitted"
    assert "555-0100" in parsed.body and "First name" in parsed.body and "Assumed" in parsed.body
    assert "Pronouns" in parsed.body
    assert f"git add tracker/jobs/{JOB} tracker/INDEX.md" in out
    assert (tmp_path / "tracker" / "INDEX.md").exists()


def test_apply_record_fills_an_empty_apply_url_from_the_form_url_as_submission(run, tmp_path, job_dir):
    code, _, err = record(run, tmp_path)
    assert code == 0, err
    meta = frontmatter.read(job_dir / "job.md").meta
    assert meta["apply_url"] == "https://job-boards.greenhouse.io/example/jobs/777"
    assert meta["apply_url_source"] == "submission"


def test_apply_record_with_save_link_false_records_the_form_url_but_does_not_save_it_as_the_link(run, tmp_path, job_dir):
    code, _, err = record(run, tmp_path, fields_doc(save_link=False))
    assert code == 0, err
    meta = frontmatter.read(job_dir / "job.md").meta
    assert meta["status"] == "applied"
    assert not meta.get("apply_url") and not meta.get("apply_url_source")
    (msg,) = messages(job_dir)
    assert "https://job-boards.greenhouse.io/example/jobs/777" in frontmatter.read(msg).body  # the record still names the form


def test_apply_record_refuses_a_save_link_that_is_not_a_boolean(run, tmp_path, job_dir):
    for bad in ("false", 0, None):
        code, _, err = record(run, tmp_path, fields_doc(save_link=bad))
        assert code == 2 and "save_link" in err, bad
    assert frontmatter.read(job_dir / "job.md").meta["status"] != "applied"


@pytest.mark.parametrize(("method", "form_url"), [
    ("ats", "see email"),
    ("ats", "mailto:jobs@example.com"),
    ("email", "https://job-boards.greenhouse.io/example/jobs/777"),
    ("referral", "https://job-boards.greenhouse.io/example/jobs/777"),
])
def test_apply_record_leaves_apply_url_unset_unless_an_ats_form_with_an_http_link(run, tmp_path, job_dir, method, form_url):
    doc = fields_doc(form_url=form_url)
    code, _, err = record(run, tmp_path, doc, job=JOB, method=method)
    assert code == 0, err
    meta = frontmatter.read(job_dir / "job.md").meta
    assert meta["status"] == "applied" and meta["apply_method"] == method
    assert not meta.get("apply_url") and not meta.get("apply_url_source")
    assert len(messages(job_dir)) == 1  # the record is complete: nothing half-logged
    code, _, err = record(run, tmp_path, doc, job=JOB, method=method)
    assert code == 0, err
    assert len(messages(job_dir)) == 1


def test_apply_record_writes_the_status_and_the_link_in_one_save(run, tmp_path, job_dir, monkeypatch):
    saves = []
    real = apply_record.store._save_job
    monkeypatch.setattr(apply_record.store, "_save_job", lambda d, m, b: (saves.append(dict(m)), real(d, m, b))[1])
    code, _, err = record(run, tmp_path)
    assert code == 0, err
    applied = [m for m in saves if m.get("status") == "applied"]  # the dry run on a scratch copy saves too
    assert applied and all(m["apply_url_source"] == "submission" and m["apply_url"] for m in applied)
    assert not [m for m in saves if m.get("apply_url") and m.get("status") != "applied"]


def test_apply_record_keeps_an_apply_url_that_is_already_set(run, tmp_path, job_dir):
    frontmatter.write(job_dir / "job.md", Doc(job_meta(apply_url="https://careers.example.com/apply/9", apply_url_source="owner"), "notes\n"))
    code, _, err = record(run, tmp_path)
    assert code == 0, err
    meta = frontmatter.read(job_dir / "job.md").meta
    assert meta["apply_url"] == "https://careers.example.com/apply/9" and meta["apply_url_source"] == "owner"


def test_apply_record_is_idempotent(run, tmp_path, job_dir):
    assert record(run, tmp_path)[0] == 0
    first = messages(job_dir)
    code, _, err = record(run, tmp_path, None, "--date", "2026-10-21")
    assert code == 0, err
    assert messages(job_dir) == first
    assert frontmatter.read(job_dir / "job.md").meta["applied_on"] == date(2026, 10, 20)


BASIS_LINE = "Answers were read back from the page before Submit, at the last Fill and attach."


def test_record_body_without_a_basis_is_unchanged():
    """A record made before the one-tap record existed, or from Mark applied, renders exactly as it always did."""
    lines = apply_record.render_record_body(fields_doc()).splitlines()
    assert lines[0] == "Application submitted via greenhouse form: https://job-boards.greenhouse.io/example/jobs/777"
    assert lines[1] == "Requisition: 777" and lines[2] == "Cover letter: file"
    assert BASIS_LINE not in "\n".join(lines)


def test_record_body_with_the_pre_submit_basis_says_where_the_answers_came_from():
    lines = apply_record.render_record_body(fields_doc(basis="pre-submit")).splitlines()
    assert lines[0].startswith("Application submitted via greenhouse form:")
    assert lines[1] == BASIS_LINE
    assert lines[2:4] == ["Requisition: 777", "Cover letter: file"]


@pytest.mark.parametrize("basis", [None, "", "post-submit", "Pre-Submit", 5, ["pre-submit"]])
def test_an_unknown_basis_adds_no_line(basis):
    assert BASIS_LINE not in apply_record.render_record_body(fields_doc(basis=basis))


def test_apply_record_with_a_basis_is_recorded_and_idempotent(run, tmp_path, job_dir):
    doc = fields_doc(basis="pre-submit")
    code, _, err = record(run, tmp_path, doc)
    assert code == 0, err
    (msg,) = messages(job_dir)
    assert BASIS_LINE in frontmatter.read(msg).body
    assert yaml.safe_load((job_dir / "fields.yaml").read_text())["basis"] == "pre-submit"
    code, _, err = record(run, tmp_path, doc, "--date", "2026-10-21")
    assert code == 0, err
    assert messages(job_dir) == [msg]
    assert frontmatter.read(job_dir / "job.md").meta["applied_on"] == date(2026, 10, 20)


def test_apply_record_cover_none_needs_no_cover_file(run, tmp_path, job_dir):
    (job_dir / COVER).unlink()
    assert record(run, tmp_path, fields_doc(cover_letter="none"))[0] == 0


def test_apply_record_missing_pdf_fails_and_writes_nothing(run, tmp_path, job_dir):
    (job_dir / RESUME).unlink()
    code, _, err = record(run, tmp_path)
    assert code == 2 and "Resume" in err
    assert not (job_dir / "fields.yaml").exists() and messages(job_dir) == []
    assert frontmatter.read(job_dir / "job.md").meta["status"] == "tailored"


def test_apply_record_duplicate_pdf_fails(run, tmp_path, job_dir):
    (job_dir / "Ada-Example-Resume-Other.pdf").write_bytes(b"%PDF")
    code, _, err = record(run, tmp_path)
    assert code == 2 and "exactly one" in err


def test_apply_record_missing_cover_txt_fails(run, tmp_path, job_dir):
    (job_dir / COVER).unlink()
    code, _, err = record(run, tmp_path)
    assert code == 2 and "Cover-Letter" in err


@pytest.mark.parametrize("name", ["jd.md", "resume.md", "resume.html", "claims.md", "cover.md"])
def test_apply_record_missing_support_file_fails(run, tmp_path, job_dir, name):
    (job_dir / name).unlink()
    code, _, err = record(run, tmp_path)
    assert code == 2 and name in err


def test_apply_record_requisition_mismatch_names_both(run, tmp_path, job_dir):
    code, _, err = record(run, tmp_path, fields_doc(requisition_id="999"))
    assert code == 2 and "999" in err and "greenhouse:example:777" in err
    assert messages(job_dir) == [] and not (job_dir / "fields.yaml").exists()


def test_apply_record_requisition_optional(run, tmp_path, job_dir):
    doc = fields_doc()
    doc.pop("requisition_id")
    assert record(run, tmp_path, doc)[0] == 0


def test_apply_record_assumed_row_with_read_back_true_rejected(run, tmp_path, job_dir):
    doc = fields_doc(fields=[row(source="assumed", read_back=True)])
    code, _, err = record(run, tmp_path, doc)
    assert code == 2 and "assumed" in err
    assert messages(job_dir) == []


def test_apply_record_unknown_job(run, tmp_path, job_dir):
    code, _, err = record(run, tmp_path, None, job="no-such-job")
    assert code == 2 and "no job matches" in err


def test_apply_record_invalid_method_rejected_with_accepted_list(run, tmp_path, job_dir, capsys):
    path = write_fields(tmp_path, fields_doc())
    with pytest.raises(SystemExit) as exc:
        cli.main(["--root", str(tmp_path), "apply-record", JOB, "--fields-file", path, "--method", "carrier-pigeon"])
    assert exc.value.code == 2
    assert "easy-apply" in capsys.readouterr().err


def test_apply_record_wrong_status_fails_before_writing(run, tmp_path, job_dir):
    frontmatter.write(job_dir / "job.md", Doc(job_meta(status="found"), ""))
    code, _, err = record(run, tmp_path)
    assert code == 2 and "cannot move" in err
    assert not (job_dir / "fields.yaml").exists() and messages(job_dir) == []


def test_apply_record_refuses_a_pursue_job_and_writes_nothing(run, tmp_path, job_dir):
    # The manager's Record application form builds this files-only document. A pursue job has no applied transition: only a
    # tailored job (documents approved) can be recorded, so the manager answers 409 for pursue before it ever gets here.
    frontmatter.write(job_dir / "job.md", Doc(job_meta(status="pursue"), ""))
    doc = fields_doc(save_link=False, cover_letter="file", fields=[
        {"label": "Resume", "type": "file", "value": RESUME, "source": "user", "read_back": False},
        {"label": "Cover letter", "type": "file", "value": COVER, "source": "user", "read_back": False},
        {"label": "Why this role?", "type": "text", "value": "Building teams.", "source": "user", "read_back": False},
    ])
    code, _, err = record(run, tmp_path, doc)
    assert code == 2 and "cannot move" in err and "pursue" in err
    assert frontmatter.read(job_dir / "job.md").meta["status"] == "pursue"
    assert not (job_dir / "fields.yaml").exists() and messages(job_dir) == []


def test_apply_record_missing_fields_file(run, tmp_path, job_dir):
    code, _, err = run("apply-record", JOB, "--fields-file", str(tmp_path / "nope.yaml"), "--method", "ats")
    assert code == 2 and "nope.yaml" in err


def test_apply_record_bad_date(run, tmp_path, job_dir):
    code, _, _ = record(run, tmp_path, None, "--date", "yesterday")
    assert code == 2


COMP_LABELS = [
    ("Desired salary", "salary_expectation"), ("Desired pay", None), ("Pay", None), ("OTE", None),
    ("Base", None), ("Target cash", None), ("Requirements", None), ("Expected", None),
    ("Total compensation (USD)", None), ("What is your anything", "salary_number"),
    ("Desired annual income", None), ("Current CTC", None), ("Hourly rate", None), ("Wage expectation", None),
    ("Compensation package", None), ("Expected earnings", None),
]


@pytest.mark.parametrize("label, key", COMP_LABELS)
def test_apply_record_pay_like_value_withheld_from_message_body_and_kept_in_fields_yaml_when_it_is_not_the_figure(run, tmp_path, job_dir, label, key):
    doc = fields_doc(fields=[row(label=label, canonical_key=key, value=FAKE_AMOUNT, source="user", read_back=True)])
    assert record(run, tmp_path, doc)[0] == 0
    (msg,) = messages(job_dir)
    assert FAKE_AMOUNT not in msg.read_text()
    assert label in msg.read_text()
    assert yaml.safe_load((job_dir / "fields.yaml").read_text())["fields"][0]["value"] == FAKE_AMOUNT


@pytest.mark.parametrize("label", ["Expected start date", "Preferred base location", "Do you meet the minimum requirements?"])
def test_apply_record_shows_a_non_pay_answer_whose_label_shares_a_word_with_pay(run, tmp_path, job_dir, label):
    doc = fields_doc(fields=[row(label=label, canonical_key=None, value="2027-01-04", source="user", read_back=True)])
    assert record(run, tmp_path, doc)[0] == 0
    assert "| 2027-01-04 |" in messages(job_dir)[0].read_text()
    assert yaml.safe_load((job_dir / "fields.yaml").read_text())["fields"][0]["value"] == "2027-01-04"


@pytest.mark.parametrize("label", ["Base", "Requirements", "Expected", "Expected base", "Base (USD)", "Your requirements", "Minimum requirements",
                                   "Expected base (in USD)", "Expected base, in thousands", "Expected base + bonus", "Expected base in INR",
                                   "Minimum base (CAD)", "Base (k)", "Base range", "Base rate", "Expected range", "Expected rate",
                                   "Expected hourly", "Expected yearly base", "Expected base per year", "Expected TC", "Expected total cash",
                                   "Expected amount", "Expected package", "What base are you looking for?", "Base requirement for this role",
                                   "Expected base for this location", "Expected starting base", "Expected start base", "Expected base at start",
                                   "What is your expected base given your experience?", "Expected base, based on experience and skills",
                                   "Expected base (remote)", "Expected base (US, remote OK)", "Expected rate for this remote role",
                                   "Expected base if hybrid", "Expected base on-site", "Expected base in your current country",
                                   "Base expectation in local currency (country)", "Minimum base to relocate",
                                   "Expected base for travel-heavy role", "Expected base by date of start",
                                   "Expected base and work arrangement (remote/hybrid)", "What are your expectations?", "Rate expectations",
                                   "Does this range meet your salary requirements?", "Will the posted range meet your compensation requirements",
                                   "Does the range above meet your pay requirements? If not, please share your number",
                                   "Base in country (local currency)", "Would this meet your base requirements?",
                                   "Can we meet your base requirements", "Does the offer meet your expected base requirements",
                                   "Will this range meet your base and bonus requirements", "Does this meet your expected requirements",
                                   "Meet your expectations and requirements"])
def test_a_label_with_an_ambiguous_pay_word_and_no_non_pay_noun_reads_as_pay(label):
    assert apply_record.COMP_LABEL.search(label.lower())


def test_comp_label_stays_fast_on_a_very_long_label():
    import time
    started = time.perf_counter()
    for text in ("expected  " * 3000 + "!x", "base " * 3000 + "x", "a" * 30000 + " base"):
        apply_record.COMP_LABEL.search(text)
    assert time.perf_counter() - started < 0.1


def test_apply_record_non_comp_numbers_are_shown(run, tmp_path, job_dir):
    doc = fields_doc(fields=[row(label="Years of experience", canonical_key="years", value="14", source="bank")])
    assert record(run, tmp_path, doc)[0] == 0
    assert "| 14 |" in messages(job_dir)[0].read_text()


def test_apply_record_unusable_job_meta_fails_before_any_write(run, tmp_path, job_dir):
    # set_status would reject this job.md after fields.yaml and the message were written; the dry run stops it first.
    frontmatter.write(job_dir / "job.md", Doc(job_meta(comp_flag="bogus"), ""))
    code, _, err = record(run, tmp_path)
    assert code == 2 and "comp_flag" in err
    assert not (job_dir / "fields.yaml").exists() and messages(job_dir) == []
    assert frontmatter.read(job_dir / "job.md").meta["status"] == "tailored"


def test_apply_record_dry_run_leaves_the_job_untouched_when_it_succeeds_later(run, tmp_path, job_dir):
    before = (job_dir / "job.md").read_text()
    assert record(run, tmp_path)[0] == 0
    assert (job_dir / "job.md").read_text() != before  # the real transition ran exactly once
    assert frontmatter.read(job_dir / "job.md").meta["status"] == "applied"


def test_apply_record_unparseable_fields_file_is_an_error_naming_the_file(run, tmp_path, job_dir):
    bad = tmp_path / "bad.yaml"
    bad.write_text("fields: [oops")
    code, _, err = run("apply-record", JOB, "--fields-file", str(bad), "--method", "ats")
    assert code == 2 and "bad.yaml" in err
    assert not (job_dir / "fields.yaml").exists() and messages(job_dir) == []


def test_apply_record_runs_validate_and_reports_findings(run, tmp_path, job_dir):
    (job_dir.parent / "2026-10-20-broken").mkdir()
    (job_dir.parent / "2026-10-20-broken" / "job.md").write_text("---\ncompany: [oops\n---\n")
    code, out, _ = record(run, tmp_path)
    assert code == 1 and "problem(s)" in out
    assert frontmatter.read(job_dir / "job.md").meta["status"] == "applied"


# ---- cover-pdf ------------------------------------------------------------------

@pytest.fixture
def fake_render(monkeypatch):
    calls = []

    def fake(html, pdf, chrome=None):
        calls.append((html.read_text(encoding="utf-8"), pdf))
        pdf.write_bytes(b"%PDF fake")

    monkeypatch.setattr(render, "html_to_pdf", fake)
    return calls


def test_cover_pdf_renders_named_file_with_escaped_paragraphs(run, job_dir, fake_render):
    code, out, err = run("cover-pdf", JOB)
    assert code == 0, err
    html, pdf = fake_render[0]
    assert pdf == job_dir / "Ada-Example-Cover-Letter-Example.pdf" and pdf.exists()
    assert "&lt;b&gt;" in html and "<b>" not in html
    assert html.count("<p>") == 3 and "<br>" in html
    assert str(pdf.name) in out


def test_cover_pdf_without_resume_pdf_fails(run, job_dir, fake_render):
    (job_dir / RESUME).unlink()
    code, _, err = run("cover-pdf", JOB)
    assert code == 2 and "Resume" in err and fake_render == []


def test_cover_pdf_without_cover_md_fails(run, job_dir, fake_render):
    (job_dir / "cover.md").unlink()
    code, _, err = run("cover-pdf", JOB)
    assert code == 2 and "cover.md" in err


def test_cover_pdf_unparseable_resume_name_fails(run, job_dir, fake_render):
    (job_dir / RESUME).rename(job_dir / "x-Resume-.pdf")
    code, _, err = run("cover-pdf", JOB)
    assert code == 2


def test_cover_pdf_chrome_missing_exits_2(run, job_dir, monkeypatch):
    def boom(html, pdf, chrome=None):
        raise render.RenderError("Google Chrome not found")

    monkeypatch.setattr(render, "html_to_pdf", boom)
    code, _, err = run("cover-pdf", JOB)
    assert code == 2 and "Chrome not found" in err


def test_cover_pdf_unknown_job(run, job_dir, fake_render):
    assert run("cover-pdf", "no-such-job")[0] == 2


# ---- the comp figure never reaches fields.yaml or a message ------------------------------------------------------------

FIGURE = "7391846"
COMP_KEY = "salary-number"
BANK_YAML = """\
version: 1
entries:
  - key: full-name
    question: Full name
    labels: ['name']
    value: Ada Example
    policy: fill
  - key: salary-number
    question: Salary expectations (number)
    labels: ['salary expectations']
    value: null
    policy: fill
    comp: true
    effective_from: 2026-10-19
    note: user-authored
"""
MARKER = "[withheld: comp]"


def with_bank(tmp_path, private_answers_file, figure=FIGURE):
    (tmp_path / "profile").mkdir(exist_ok=True)
    (tmp_path / "profile" / "answer-bank.yaml").write_text(BANK_YAML, encoding="utf-8")
    (tmp_path / bank.ANSWERS_PATH).write_text(bank.render_markdown(bank.load_bank(tmp_path)), encoding="utf-8")
    private_answers_file({COMP_KEY: figure} if figure else None)


def recorded_fields(job_dir):
    return yaml.safe_load((job_dir / "fields.yaml").read_text())["fields"]


def test_a_row_for_the_comp_bank_key_is_withheld_in_fields_yaml_and_the_message(run, tmp_path, job_dir, private_answers_file):
    with_bank(tmp_path, private_answers_file)
    doc = fields_doc(fields=[row(), row(label="Anything", canonical_key="salary_number", value="whatever 55", source="bank")])
    assert record(run, tmp_path, doc)[0] == 0
    assert recorded_fields(job_dir)[1]["value"] == MARKER
    assert recorded_fields(job_dir)[0]["value"] == "Ada"
    assert MARKER in messages(job_dir)[0].read_text()


@pytest.mark.parametrize("spelled", [FIGURE, "$7,391,846", "7 391 846", "7,391,846 USD"])
def test_a_value_holding_the_figure_is_withheld_whatever_its_label_or_key(run, tmp_path, job_dir, private_answers_file, spelled):
    with_bank(tmp_path, private_answers_file)
    doc = fields_doc(fields=[row(label="Notes for the team", canonical_key=None, value=f"about {spelled}", source="user")])
    assert record(run, tmp_path, doc)[0] == 0
    assert recorded_fields(job_dir)[0]["value"] == MARKER
    assert "7391846" not in (job_dir / "fields.yaml").read_text() and "7,391,846" not in (job_dir / "fields.yaml").read_text()
    assert "7,391,846" not in messages(job_dir)[0].read_text() and FIGURE not in messages(job_dir)[0].read_text()


def test_a_list_value_with_the_figure_is_withheld_whole(run, tmp_path, job_dir, private_answers_file):
    with_bank(tmp_path, private_answers_file)
    doc = fields_doc(fields=[row(label="Pick", type="checkbox", canonical_key=None, value=["a", FIGURE], source="user")])
    assert record(run, tmp_path, doc)[0] == 0
    assert recorded_fields(job_dir)[0]["value"] == MARKER


def test_rows_without_the_figure_are_kept_as_submitted(run, tmp_path, job_dir, private_answers_file):
    with_bank(tmp_path, private_answers_file)
    doc = fields_doc(fields=[row(), row(label="Years of experience", canonical_key="years", value="14")])
    assert record(run, tmp_path, doc)[0] == 0
    assert [r["value"] for r in recorded_fields(job_dir)] == ["Ada", "14"]


def test_when_the_figure_cannot_be_checked_every_pay_like_row_is_withheld(run, tmp_path, job_dir, private_answers_file):
    with_bank(tmp_path, private_answers_file, figure=None)  # the private file is absent
    doc = fields_doc(fields=[row(), row(label="Desired pay", canonical_key=None, value="1234", source="user")])
    assert record(run, tmp_path, doc)[0] == 0
    assert [r["value"] for r in recorded_fields(job_dir)] == ["Ada", MARKER]


def test_after_no_figure_was_recorded_every_pay_like_row_is_still_withheld(run, tmp_path, job_dir, private_answers_file):
    """`jf bank set-comp --none` lets the scans run with nothing to match, but nothing can then tell a pay answer from the person's figure,
    so the fail-closed rule for pay-like rows stays: a pay number typed into a form never lands in fields.yaml."""
    with_bank(tmp_path, private_answers_file, figure=None)
    private_answers_file({private_answers.DECLINED_PREFIX + COMP_KEY: private_answers.DECLINED_VALUE})
    doc = fields_doc(fields=[row(), row(label="Desired pay", canonical_key=None, value="1234", source="user"),
                             row(label="Years of experience", canonical_key="years", value="14")])
    assert record(run, tmp_path, doc)[0] == 0
    assert [r["value"] for r in recorded_fields(job_dir)] == ["Ada", MARKER, "14"]
    assert "1234" not in messages(job_dir)[0].read_text()


def test_a_fields_file_already_in_the_job_folder_is_cleaned_in_place(run, tmp_path, job_dir, private_answers_file):
    with_bank(tmp_path, private_answers_file)
    target = job_dir / "fields.yaml"
    target.write_text(yaml.safe_dump(fields_doc(fields=[row(label="Salary", canonical_key="salary_number", value=FIGURE)])))
    assert run("apply-record", JOB, "--fields-file", str(target), "--method", "ats")[0] == 0
    assert FIGURE not in target.read_text()
