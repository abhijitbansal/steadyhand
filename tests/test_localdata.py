"""`jf local-data`: unredacted owner data for the local manager, comp masked and fail-closed."""
import json
import re
from datetime import date
from pathlib import Path

import pytest
import yaml

from jobfinder import apply_record, bank, cli, export, frontmatter, init_workspace, localdata, model, stages, validate
from jobfinder.frontmatter import Doc

TAILORED = "2026-10-12-acme-ai-vp-engineering"
APPLIED = "2026-10-08-brightline-director-platform"
SCORED = "2026-10-14-northwind-head-of-engineering"
COMP_JOB = "2026-10-15-compco-vp-platform"
GENERATED_AT = "2026-10-21T12:00:00+00:00"
FORBIDDEN_JOB_KEYS = ("comp_flag", "base_min", "base_max")


@pytest.fixture
def ws(tmp_path):
    dest = tmp_path / "ws"
    init_workspace.scaffold(dest)
    return dest


@pytest.fixture
def comp_ws(ws):
    """The example workspace plus a job that carries every comp-bearing field the bundle must mask."""
    meta = frontmatter.read(ws / "tracker" / "jobs" / SCORED / "job.md").meta
    meta = {
        **meta,
        "id": COMP_JOB,
        "company": "CompCo",
        "comp_flag": "below-floor",
        "base_min": 987654,
        "score_reasons": ["match: platform org at scale", "base $987,654 is high"],
    }
    job = ws / "tracker" / "jobs" / COMP_JOB
    (job / "messages").mkdir(parents=True)
    frontmatter.write(job / "job.md", Doc(meta, "## Notes\n"))
    message = {
        "direction": "out", "channel": "ats-form", "date": date(2026, 10, 16), "counterpart": "CompCo careers",
        "subject": "Application submitted", "job": COMP_JOB, "gmail_message_id": None, "gmail_thread_id": None,
    }
    frontmatter.write(job / "messages" / "2026-10-16-out-ats-form-application-submitted.md", Doc(message, "Fields:\n- Full name: Jordan Example\n"))
    fields = {
        "ats": "greenhouse", "form_url": "https://jobs.example.com/compco/9/apply", "requisition_id": "9", "cover_letter": "file",
        "fields": [
            {"label": "Full name", "type": "text", "canonical_key": "full-name", "value": "Jordan Example", "source": "bank", "read_back": True},
            {"label": "Salary expectations", "type": "text", "canonical_key": None, "value": "150000", "source": "user", "read_back": True},
        ],
    }
    (job / "fields.yaml").write_text(yaml.safe_dump(fields), encoding="utf-8")
    return ws


def bundle_of(root):
    return localdata.build(root, GENERATED_AT)


def job_of(bundle, job_id):
    return next(job for job in bundle["jobs"] if job["id"] == job_id)


def test_bundle_has_all_top_level_keys(ws):
    bundle = bundle_of(ws)
    assert set(bundle) == {"generated_at", "enums", "site_url", "site_on", "jobs", "contacts", "bank", "candidates", "candidates_unreadable", "ignored", "ignored_unreadable", "search_scope", "owner"}
    assert bundle["generated_at"] == GENERATED_AT
    assert bundle["enums"] == {
        "statuses": list(model.STATUS_VALUES), "channels": list(model.CHANNELS), "apply_methods": list(model.APPLY_METHODS),
        **stages.as_enums(),
    }
    assert {job["id"] for job in bundle["jobs"]} == {TAILORED, APPLIED, SCORED}
    assert [c["slug"] for c in bundle["contacts"]] == ["sam-recruiter"]
    job_keys = {
        "id", "company", "title", "status", "score", "score_band", "found", "applied_on", "next_action", "next_action_due",
        "location", "remote", "apply_method", "apply_url", "apply_url_source", "apply_url_suggested", "ats", "comp_posted", "sources", "urls", "contacts",
        "score_reasons", "messages", "materials", "record_missing", "record_missing_no_cover", "fields", "link_token", "timeline", "history", "links_withheld", "jd_empty", "jd_fetchable",
    }
    assert all(set(job) == job_keys for job in bundle["jobs"])
    json.dumps(bundle)  # every value is JSON-serialisable


HEADER_ONLY_JD = "# VP — Acme\n\nSource: https://www.linkedin.com/jobs/view/1/\nCaptured: 2026-12-13\n\n"


def test_jd_empty_is_true_for_a_header_only_a_blank_and_a_missing_jd(ws):
    jobs = ws / "tracker" / "jobs"
    (jobs / TAILORED / "jd.md").write_text(HEADER_ONLY_JD, encoding="utf-8")
    (jobs / APPLIED / "jd.md").write_text("  \n", encoding="utf-8")
    (jobs / SCORED / "jd.md").unlink(missing_ok=True)
    bundle = bundle_of(ws)
    assert [job_of(bundle, j)["jd_empty"] for j in (TAILORED, APPLIED, SCORED)] == [True, True, True]


def test_jd_empty_is_false_once_the_posting_text_is_there_and_carries_no_text(ws):
    jobs = ws / "tracker" / "jobs"
    (jobs / TAILORED / "jd.md").write_text(HEADER_ONLY_JD + "Lead engineering at scale.\n", encoding="utf-8")
    (jobs / SCORED / "jd.md").write_text("# my notes\nPasted JD", encoding="utf-8")  # a hand-pasted file with no Captured line
    bundle = bundle_of(ws)
    assert job_of(bundle, TAILORED)["jd_empty"] is False
    assert job_of(bundle, SCORED)["jd_empty"] is False
    assert "Lead engineering" not in json.dumps(bundle)  # a boolean only: the posting text never travels


def test_enums_match_validate_channels():
    assert list(validate.CHANNELS) == list(model.CHANNELS)


def test_jobs_never_carry_comp_keys(comp_ws):
    bundle = bundle_of(comp_ws)
    assert job_of(bundle, COMP_JOB)["id"] == COMP_JOB
    for job in bundle["jobs"]:
        assert not any(key in job for key in FORBIDDEN_JOB_KEYS)


def test_comp_score_reasons_dropped(comp_ws):
    job = job_of(bundle_of(comp_ws), COMP_JOB)
    assert job["score_reasons"] == ["match: platform org at scale"]


def test_serialized_bundle_never_contains_987654(comp_ws):
    text = json.dumps(bundle_of(comp_ws))
    assert "987654" not in text and "987,654" not in text


def test_ats_form_message_body_present(comp_ws):
    bundle = bundle_of(comp_ws)
    messages = job_of(bundle, COMP_JOB)["messages"]
    assert [m["channel"] for m in messages] == ["ats-form"]
    assert messages[0]["file"] == "2026-10-16-out-ats-form-application-submitted.md"
    assert "Full name: Jordan Example" in messages[0]["body"]
    assert messages[0]["date"] == "2026-10-16" and messages[0]["direction"] == "out"
    applied = job_of(bundle, APPLIED)["messages"][0]
    assert applied["subject"] == "Application submitted" and "| Full name | text | Jordan Example |" in applied["body"]


def test_materials_never_list_fields_yaml(ws):
    # fields.yaml holds the raw submitted answers, salary included; the masked rows travel as `fields`, never as a file.
    for job in bundle_of(ws)["jobs"]:
        assert "fields.yaml" not in job["materials"]
    assert (ws / "tracker" / "jobs" / TAILORED / "fields.yaml").is_file()


def test_comp_value_in_fields_yaml_is_reachable_neither_as_material_nor_in_the_bundle(comp_ws):
    job = job_of(bundle_of(comp_ws), COMP_JOB)
    assert "fields.yaml" not in job["materials"]
    assert "150000" not in json.dumps(bundle_of(comp_ws))
    assert (comp_ws / "tracker" / "jobs" / COMP_JOB / "fields.yaml").is_file()


def test_comp_labelled_field_rows_are_withheld(comp_ws):
    fields = job_of(bundle_of(comp_ws), COMP_JOB)["fields"]
    by_label = {row["label"]: row for row in fields}
    assert by_label["Salary expectations"]["value"] == "[withheld]"
    assert by_label["Full name"]["value"] == "Jordan Example"
    assert set(by_label["Full name"]) == {"label", "type", "value", "source", "read_back", "canonical_key"}
    assert "150000" not in json.dumps(bundle_of(comp_ws))


def test_job_without_fields_yaml_has_none(ws):
    bundle = bundle_of(ws)
    assert job_of(bundle, SCORED)["fields"] is None
    assert job_of(bundle, APPLIED)["fields"] is not None


def test_bank_listing_never_includes_values(ws):
    bank = bundle_of(ws)["bank"]
    assert {row["key"] for row in bank} >= {"full-name", "salary-expectation"}
    assert all(set(row) == {"key", "question", "labels", "policy", "comp", "has_value"} for row in bank)
    salary = next(row for row in bank if row["key"] == "salary-expectation")
    assert salary["comp"] is True and salary["has_value"] is True and salary["policy"] == "always-ask"
    assert "100000" not in json.dumps(bundle_of(ws))


def test_unreadable_job_md_is_skipped(ws):
    bad = ws / "tracker" / "jobs" / "2026-10-17-broken-job"
    bad.mkdir()
    (bad / "job.md").write_bytes(b"\xff\xfe not front matter")
    contact = ws / "tracker" / "contacts" / "bad.md"
    contact.write_bytes(b"\xff\xfe")
    message = ws / "tracker" / "jobs" / TAILORED / "messages" / "2026-10-20-in-email-garbled.md"
    message.write_bytes(b"\xff\xfe")
    bundle = bundle_of(ws)
    assert {job["id"] for job in bundle["jobs"]} == {TAILORED, APPLIED, SCORED}
    assert [c["slug"] for c in bundle["contacts"]] == ["sam-recruiter"]
    assert len(job_of(bundle, TAILORED)["messages"]) == 2


def test_empty_tracker_gives_empty_lists(tmp_path):
    bundle = bundle_of(tmp_path)
    assert bundle["jobs"] == [] and bundle["contacts"] == [] and bundle["bank"] == []
    localdata.assert_clean(bundle, tmp_path)


def test_record_missing_lists_untailored_job(ws):
    bundle = bundle_of(ws)
    assert job_of(bundle, SCORED)["record_missing"]
    assert job_of(bundle, APPLIED)["record_missing"] == apply_record.record_readiness(ws / "tracker" / "jobs" / APPLIED)
    assert job_of(bundle, TAILORED)["record_missing"] == []


def test_record_missing_no_cover_ignores_only_the_cover_letter(ws):
    job_dir = ws / "tracker" / "jobs" / TAILORED
    for cover in job_dir.glob("*-Cover-Letter-*.txt"):
        cover.unlink()
    bundle = bundle_of(ws)
    job = job_of(bundle, TAILORED)
    assert any("Cover-Letter" in line for line in job["record_missing"])
    assert job["record_missing_no_cover"] == []
    assert job["record_missing_no_cover"] == apply_record.record_readiness(job_dir, "none")
    scored = job_of(bundle, SCORED)
    assert scored["record_missing_no_cover"] and len(scored["record_missing_no_cover"]) < len(scored["record_missing"])


def test_record_missing_no_cover_is_always_present_and_equals_missing_for_a_complete_job(ws):
    for job in bundle_of(ws)["jobs"]:
        assert isinstance(job["record_missing_no_cover"], list)
    assert job_of(bundle_of(ws), TAILORED)["record_missing_no_cover"] == []


def test_materials_are_job_folder_file_names_without_job_md(ws):
    materials = job_of(bundle_of(ws), TAILORED)["materials"]
    assert materials == sorted(materials)
    assert "job.md" not in materials and "messages" not in materials
    assert {"cover.md", "resume.md", "Jordan-Example-Resume-AcmeAI.pdf"} <= set(materials)
    assert job_of(bundle_of(ws), SCORED)["materials"] == []


DRAFT_NAMES = ("resume.html", "resume.md", "cover.md", "link-intro.txt", "case.yaml", "claims.md")


def test_a_folder_with_only_the_posting_has_no_draft_files(ws):
    """Regression (owner report 2026-10-25): jd.md alone is a listed material but never a draft file."""
    job = job_of(bundle_of(ws), SCORED)
    folder = ws / "tracker" / "jobs" / SCORED
    (folder / "jd.md").write_text("Posting text.\n", encoding="utf-8")
    job = job_of(bundle_of(ws), SCORED)
    assert job["materials"] == ["jd.md"]
    assert job["timeline"]["documents"]["draft_files"] == 0
    assert job["timeline"]["documents"]["files"] == 0


def test_the_six_draft_files_are_materials_and_counted_job_md_and_fields_yaml_never_are(ws):
    folder = ws / "tracker" / "jobs" / SCORED
    for name in DRAFT_NAMES:
        (folder / name).write_text(f"draft {name}\n", encoding="utf-8")
    (folder / "fields.yaml").write_text("fields: []\n", encoding="utf-8")
    job = job_of(bundle_of(ws), SCORED)
    assert set(DRAFT_NAMES) <= set(job["materials"])
    assert "job.md" not in job["materials"] and "fields.yaml" not in job["materials"]
    assert job["timeline"]["documents"]["draft_files"] == 6


def _folder(ws):
    return ws / "tracker" / "jobs" / SCORED


def test_a_symlink_named_like_a_draft_is_not_a_material_and_not_a_draft_file(ws, tmp_path):
    """A same-folder link `resume.md -> job.md` (or fields.yaml, or another file, or one outside the folder) must never be listed."""
    folder = _folder(ws)
    (folder / "fields.yaml").write_text("fields: []\n", encoding="utf-8")
    outside = tmp_path / "outside.txt"
    outside.write_text("secret\n", encoding="utf-8")
    (folder / "case.yaml").write_text("real\n", encoding="utf-8")
    (folder / "resume.md").symlink_to("job.md")
    (folder / "cover.md").symlink_to("fields.yaml")
    (folder / "claims.md").symlink_to("case.yaml")
    (folder / "link-intro.txt").symlink_to(outside)
    (folder / "resume.html").symlink_to(folder / "job.md")
    (folder / "notes.txt").symlink_to("job.md")
    job = job_of(bundle_of(ws), SCORED)
    assert job["materials"] == ["case.yaml"]
    assert job["timeline"]["documents"]["draft_files"] == 1


def test_a_dangling_symlink_is_not_a_material(ws):
    folder = _folder(ws)
    (folder / "resume.md").symlink_to("nowhere.md")
    assert job_of(bundle_of(ws), SCORED)["materials"] == []


def test_a_hard_linked_draft_name_is_not_a_material(ws):
    """resume.md that shares its inode with job.md would serve the record: the six draft names must have a single link."""
    folder = _folder(ws)
    (folder / "resume.md").hardlink_to(folder / "job.md")
    (folder / "cover.md").write_text("fine\n", encoding="utf-8")
    job = job_of(bundle_of(ws), SCORED)
    assert job["materials"] == ["cover.md"]
    assert job["timeline"]["documents"]["draft_files"] == 1


def test_an_empty_draft_file_counts_as_missing(ws):
    """Regression (review 2026-10-25, item 17): a 0-byte draft is not a draft; Approve and the Drafted state read the same list."""
    folder = _folder(ws)
    for name in DRAFT_NAMES:
        (folder / name).write_text(f"draft {name}\n", encoding="utf-8")
    (folder / "claims.md").write_text("", encoding="utf-8")
    job = job_of(bundle_of(ws), SCORED)
    assert "claims.md" not in job["materials"]
    assert job["timeline"]["documents"]["draft_files"] == 5


def test_next_action_amounts_are_redacted(ws):
    path = ws / "tracker" / "jobs" / SCORED / "job.md"
    doc = frontmatter.read(path)
    frontmatter.write(path, Doc({**doc.meta, "next_action": "ask about $250,000 band"}, doc.body))
    job = job_of(bundle_of(ws), SCORED)
    assert "250,000" not in job["next_action"] and "[amount]" in job["next_action"]
    localdata.assert_clean(bundle_of(ws), ws)


def test_example_bundle_passes_assert_clean(comp_ws):
    localdata.assert_clean(bundle_of(comp_ws), comp_ws)


def test_assert_clean_rejects_forbidden_key(ws):
    bundle = bundle_of(ws)
    bundle["jobs"][0]["base_min"] = 1
    with pytest.raises(localdata.LocalDataError, match="forbidden key"):
        localdata.assert_clean(bundle, ws)


def test_assert_clean_allows_comp_posted_and_bank_comp_flag(ws):
    bundle = bundle_of(ws)
    bundle["jobs"][0]["comp_posted"] = "$300,000 - $350,000"
    localdata.assert_clean(bundle, ws)


def test_assert_clean_rejects_money_in_plain_field(ws):
    bundle = bundle_of(ws)
    bundle["jobs"][0]["location"] = "Remote, pays $250,000"
    with pytest.raises(localdata.LocalDataError, match="money amount"):
        localdata.assert_clean(bundle, ws)


def test_assert_clean_allows_money_in_owner_text(ws):
    bundle = bundle_of(ws)
    job = bundle["jobs"][0]
    job["messages"] = [{"file": "m.md", "date": None, "direction": "in", "channel": "email", "counterpart": "x",
                        "subject": "Offer of $250,000", "body": "We can do $250,000."}]
    job["fields"] = [{"label": "Notes", "type": "text", "value": "$5,000 relocation", "source": "user",
                      "read_back": True, "canonical_key": None}]
    localdata.assert_clean(bundle, ws)


def test_assert_clean_rejects_bank_comp_value_in_plain_field(ws):
    bundle = bundle_of(ws)
    bundle["jobs"][0]["location"] = "Remote 100000"
    with pytest.raises(localdata.LocalDataError, match="answer-bank value of 'salary-expectation'") as caught:
        localdata.assert_clean(bundle, ws)
    assert "location" in str(caught.value) and "100000" not in str(caught.value)


def test_assert_clean_error_never_echoes_the_value(ws):
    bundle = bundle_of(ws)
    bundle["jobs"][0]["location"] = "Remote, pays $777,000"
    with pytest.raises(localdata.LocalDataError) as caught:
        localdata.assert_clean(bundle, ws)
    assert "777" not in str(caught.value)


def test_cli_local_data_prints_the_bundle(ws, capsys):
    assert cli.main(["--root", str(ws), "local-data"]) == 0
    out = capsys.readouterr().out
    bundle = json.loads(out)
    assert set(bundle) == {"generated_at", "enums", "site_url", "site_on", "jobs", "contacts", "bank", "candidates", "candidates_unreadable", "ignored", "ignored_unreadable", "search_scope", "owner"}
    assert "100000" not in out


def test_cli_local_data_exit_2_on_leak(ws, capsys, monkeypatch):
    real = localdata.build

    def leaky(root, generated_at):
        bundle = real(root, generated_at)
        bundle["jobs"][0]["base_min"] = 987654
        return bundle

    monkeypatch.setattr(localdata, "build", leaky)
    assert cli.main(["--root", str(ws), "local-data"]) == 2
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "forbidden key" in captured.err and "987654" not in captured.err


def test_cli_local_data_exit_2_on_crash_prints_nothing(ws, capsys, monkeypatch):
    def boom(root, generated_at):
        raise RuntimeError("boom")

    monkeypatch.setattr(localdata, "build", boom)
    assert cli.main(["--root", str(ws), "local-data"]) == 2
    captured = capsys.readouterr()
    assert captured.out == "" and "boom" in captured.err


@pytest.mark.parametrize("job", [APPLIED, TAILORED])
def test_example_record_bodies_match_render_record_body(ws, job):
    doc = yaml.safe_load((ws / "tracker" / "jobs" / job / "fields.yaml").read_text(encoding="utf-8"))
    record = next(m for m in job_of(bundle_of(ws), job)["messages"] if m["channel"] == "ats-form")
    assert record["body"] == apply_record.render_record_body(doc).strip()


def test_cli_local_data_rejects_arguments(ws):
    with pytest.raises(SystemExit) as caught:
        cli.main(["--root", str(ws), "local-data", "extra"])
    assert caught.value.code == 2


def message_row(channel, body="b", subject="s"):
    return {"file": "m.md", "date": None, "direction": "in", "channel": channel, "counterpart": "x", "subject": subject, "body": body}


def field_row(value, label="Notes", canonical_key=None):
    return {"label": label, "type": "text", "value": value, "source": "user", "read_back": True, "canonical_key": canonical_key}


def test_literal_scan_exempts_comp_posted(ws):
    bundle = bundle_of(ws)
    bundle["jobs"][0]["comp_posted"] = "base 100000 to 120000 (posted)"
    localdata.assert_clean(bundle, ws)


@pytest.mark.parametrize("part", ["body", "subject"])
@pytest.mark.parametrize("channel", ["email", "linkedin", "phone"])
def test_literal_scan_exempts_correspondence(ws, channel, part):
    bundle = bundle_of(ws)
    bundle["jobs"][0]["messages"] = [message_row(channel, **{part: "you said 100000 and 100,000"})]
    localdata.assert_clean(bundle, ws)


def test_literal_scan_rejects_ats_form_body_and_fields_value(ws):
    bundle = bundle_of(ws)
    bundle["jobs"][0]["messages"] = [message_row("ats-form", body="Salary | 100000")]
    with pytest.raises(localdata.LocalDataError, match=r"messages\[0\]\.body"):
        localdata.assert_clean(bundle, ws)
    bundle = bundle_of(ws)
    bundle["jobs"][0]["fields"] = [field_row("100000")]
    with pytest.raises(localdata.LocalDataError, match=r"fields\[0\]\.value"):
        localdata.assert_clean(bundle, ws)
    bundle["jobs"][0]["fields"] = [field_row(["x", "100,000"])]
    with pytest.raises(localdata.LocalDataError, match="answer-bank value"):
        localdata.assert_clean(bundle, ws)


def test_literal_scan_ignores_digits_inside_longer_numbers(ws):
    bundle = bundle_of(ws)
    bundle["jobs"][0]["urls"] = ["https://www.linkedin.com/jobs/view/41000003", "https://x.example/9100000123/apply"]
    localdata.assert_clean(bundle, ws)
    bundle["jobs"][0]["urls"] = ["https://x.example/job/100000"]
    with pytest.raises(localdata.LocalDataError):
        localdata.assert_clean(bundle, ws)


def test_literal_scan_catches_quotes_backslashes_and_newlines(ws):
    secret = 'pa"ss\\w\nord'
    path = ws / "profile" / "answer-bank.yaml"
    doc = yaml.safe_load(path.read_text(encoding="utf-8"))
    doc["entries"].append({"key": "sensitive", "question": "Q", "labels": ["zzz"], "value": secret, "policy": "never-fill"})
    path.write_text(yaml.safe_dump(doc), encoding="utf-8")
    bundle = bundle_of(ws)
    localdata.assert_clean(bundle, ws)
    bundle["jobs"][0]["location"] = f"x {secret} y"
    with pytest.raises(localdata.LocalDataError, match="'sensitive'") as caught:
        localdata.assert_clean(bundle, ws)
    assert "pa" not in str(caught.value).replace("path", "")


def test_malformed_bank_never_reaches_stderr(ws, capsys):
    (ws / "profile" / "answer-bank.yaml").write_text("entries:\n  - value: 987654: x\n", encoding="utf-8")
    assert cli.main(["--root", str(ws), "local-data"]) == 2
    captured = capsys.readouterr()
    assert captured.out == "" and "987654" not in captured.err
    assert "answer bank invalid" in captured.err and "jf bank check" in captured.err


def test_schema_invalid_bank_never_reaches_stderr(ws, capsys):
    (ws / "profile" / "answer-bank.yaml").write_text("version: 1\nentries:\n  - key: 987654\n", encoding="utf-8")
    assert cli.main(["--root", str(ws), "local-data"]) == 2
    captured = capsys.readouterr()
    assert captured.out == "" and "987654" not in captured.err and "answer bank invalid" in captured.err


COMP_ROW_LABELS = [
    "Desired annual income", "Current CTC", "Hourly rate", "Wage expectation", "Compensation package",
    "Expected earnings", "Salary expectations", "Total comp",
]


@pytest.mark.parametrize("label", COMP_ROW_LABELS)
def test_wider_comp_labels_are_withheld(comp_ws, label):
    path = comp_ws / "tracker" / "jobs" / COMP_JOB / "fields.yaml"
    doc = yaml.safe_load(path.read_text(encoding="utf-8"))
    doc["fields"] = [{"label": label, "type": "text", "canonical_key": None, "value": "260000", "source": "user", "read_back": True}]
    path.write_text(yaml.safe_dump(doc), encoding="utf-8")
    fields = job_of(bundle_of(comp_ws), COMP_JOB)["fields"]
    assert fields[0]["value"] == "[withheld]"


def test_row_naming_a_comp_bank_entry_is_withheld_whatever_its_label(comp_ws):
    bank_path = comp_ws / "profile" / "answer-bank.yaml"
    doc = yaml.safe_load(bank_path.read_text(encoding="utf-8"))
    doc["entries"].append({"key": "zork", "question": "Zork", "labels": ["zork"], "value": "777888", "policy": "always-ask", "comp": True})
    bank_path.write_text(yaml.safe_dump(doc), encoding="utf-8")
    path = comp_ws / "tracker" / "jobs" / COMP_JOB / "fields.yaml"
    fields_doc = yaml.safe_load(path.read_text(encoding="utf-8"))
    fields_doc["fields"] = [
        {"label": "Zork thing", "type": "text", "canonical_key": "zork", "value": "anything", "source": "bank", "read_back": True},
        {"label": "Other thing", "type": "text", "canonical_key": "full-name", "value": "kept", "source": "bank", "read_back": True},
    ]
    path.write_text(yaml.safe_dump(fields_doc), encoding="utf-8")
    fields = job_of(bundle_of(comp_ws), COMP_JOB)["fields"]
    assert [row["value"] for row in fields] == ["[withheld]", "kept"]


def test_comp_row_with_list_value_stays_a_list(comp_ws):
    path = comp_ws / "tracker" / "jobs" / COMP_JOB / "fields.yaml"
    doc = yaml.safe_load(path.read_text(encoding="utf-8"))
    doc["fields"] = [{"label": "Salary range", "type": "multi", "canonical_key": None, "value": ["100", "200"], "source": "user", "read_back": True}]
    path.write_text(yaml.safe_dump(doc), encoding="utf-8")
    assert job_of(bundle_of(comp_ws), COMP_JOB)["fields"][0]["value"] == ["[withheld]"]


def test_yaml_date_in_score_reasons_does_not_break_the_bundle(ws):
    path = ws / "tracker" / "jobs" / SCORED / "job.md"
    doc = frontmatter.read(path)
    frontmatter.write(path, Doc({**doc.meta, "score_reasons": [date(2026, 10, 1), "match: x"]}, doc.body))
    job = job_of(bundle_of(ws), SCORED)
    assert job["score_reasons"] == ["2026-10-01", "match: x"]
    json.dumps(bundle_of(ws))


def test_public_names_for_shared_helpers():
    from jobfinder import export
    assert callable(export.nodes) and apply_record.COMP_LABEL.search("income")


@pytest.mark.parametrize("value", [100000, [100000], [1, 100000], 100000.0, [100000.0], 100000.5])
def test_literal_scan_catches_numeric_values(ws, value):
    bundle = bundle_of(ws)
    bundle["jobs"][0]["fields"] = [field_row(value)]
    with pytest.raises(localdata.LocalDataError, match=r"fields\[0\]\.value.*'salary-expectation'") as caught:
        localdata.assert_clean(bundle, ws)
    assert "100000" not in str(caught.value).replace("fields[0]", "")


@pytest.mark.parametrize("value", [True, False, 1000001, [True], 1000.0, 12.5, None])
def test_literal_scan_does_not_flag_bools_or_other_numbers(ws, value):
    bundle = bundle_of(ws)
    bundle["jobs"][0]["fields"] = [field_row(value)]
    localdata.assert_clean(bundle, ws)


def test_comma_grouped_literal_is_caught_in_a_number_free_string(ws):
    bundle = bundle_of(ws)
    bundle["jobs"][0]["location"] = "paid 100,000 a year"
    with pytest.raises(localdata.LocalDataError, match="'salary-expectation'"):
        localdata.assert_clean(bundle, ws)


@pytest.mark.parametrize("channel", [None, "emial", ""])
def test_literal_scan_covers_unknown_channels(ws, channel):
    bundle = bundle_of(ws)
    bundle["jobs"][0]["messages"] = [message_row(channel, body="you said 100000")]
    with pytest.raises(localdata.LocalDataError, match=r"messages\[0\]\.body"):
        localdata.assert_clean(bundle, ws)


def test_unhashable_canonical_key_does_not_crash_the_command(comp_ws):
    path = comp_ws / "tracker" / "jobs" / COMP_JOB / "fields.yaml"
    doc = yaml.safe_load(path.read_text(encoding="utf-8"))
    doc["fields"] = [{"label": "Odd", "type": "text", "canonical_key": ["a", "b"], "value": "x", "source": "user", "read_back": True}]
    path.write_text(yaml.safe_dump(doc), encoding="utf-8")
    assert job_of(bundle_of(comp_ws), COMP_JOB)["fields"][0]["value"] == "x"


@pytest.mark.parametrize("label", ["Rate your Python skill", "Package manager", "What is your frame rate", "Unrated",
                                   "Expected start date", "Preferred base location", "Do you meet the minimum requirements?",
                                   "Base location", "What do you expected to learn", "Visa requirements"])
def test_innocent_labels_are_not_withheld(comp_ws, label):
    path = comp_ws / "tracker" / "jobs" / COMP_JOB / "fields.yaml"
    doc = yaml.safe_load(path.read_text(encoding="utf-8"))
    doc["fields"] = [{"label": label, "type": "text", "canonical_key": None, "value": "kept", "source": "user", "read_back": True}]
    path.write_text(yaml.safe_dump(doc), encoding="utf-8")
    assert job_of(bundle_of(comp_ws), COMP_JOB)["fields"][0]["value"] == "kept"
    assert not apply_record.COMP_LABEL.search(label.lower())


@pytest.mark.parametrize("label", ["Daily rate", "Day rate", "Billing rate", "Bill rate", "Pay rate", "Salary package",
                                    "Total package", "Benefits package", "Relocation package", "Hourly rates"])
def test_narrowed_comp_label_still_matches_rate_and_package_forms(label):
    assert apply_record.COMP_LABEL.search(label.lower())


# ---- M1: a normal record must never brick the bundle ----------------------------------------

AFTER_RECORD_BODY = "Application submitted via greenhouse form: https://x.example/apply\n\n| Field | Type | Value | Source | Read back |\n|---|---|---|---|---|\n| Annual target | text | 100000 | user | yes |\n"
GUIDANCE = "I heard about the role from a former colleague who now works on the platform team"


def add_bank_entry(root, **entry):
    path = root / "profile" / "answer-bank.yaml"
    doc = yaml.safe_load(path.read_text(encoding="utf-8"))
    doc["entries"].append({"labels": ["zzz-never-matches"], "question": "Q", **entry})
    path.write_text(yaml.safe_dump(doc), encoding="utf-8")


def plant_record(root, body=AFTER_RECORD_BODY, value="100000", canonical_key=None, label="Annual target"):
    """An ats-form message and a fields.yaml row as `jf apply-record` would leave them for a label the comp regex misses."""
    job = root / "tracker" / "jobs" / SCORED
    (job / "messages").mkdir(parents=True, exist_ok=True)
    meta = {"direction": "out", "channel": "ats-form", "date": date(2026, 10, 16), "counterpart": "Northwind careers",
            "subject": "Application submitted", "job": SCORED, "gmail_message_id": None, "gmail_thread_id": None}
    frontmatter.write(job / "messages" / "2026-10-16-out-ats-form-application-submitted.md", Doc(meta, body))
    fields = {"ats": "greenhouse", "form_url": "https://x.example/apply", "requisition_id": "3", "cover_letter": "none",
              "fields": [{"label": label, "type": "text", "value": value, "source": "user", "read_back": True,
                          **({"canonical_key": canonical_key} if canonical_key else {})}]}
    (job / "fields.yaml").write_text(yaml.safe_dump(fields), encoding="utf-8")


def test_a_comp_literal_in_a_record_body_and_field_is_masked_and_the_command_still_works(ws, capsys):
    plant_record(ws)
    assert cli.main(["--root", str(ws), "validate"]) == 0
    capsys.readouterr()
    assert cli.main(["--root", str(ws), "local-data"]) == 0
    out = capsys.readouterr().out
    assert "100000" not in out and "100,000" not in out
    job = job_of(json.loads(out), SCORED)
    assert f"| Annual target | text | {apply_record.COMP_WITHHELD} | user | yes |" in job["messages"][0]["body"]
    assert job["fields"][0]["value"] == "[withheld]"
    assert cli.main(["--root", str(ws), "validate"]) == 0  # the tracker itself is untouched


def test_comma_grouped_and_list_values_are_masked_too(ws):
    plant_record(ws, body="x 100,000 y\n", value="100000")
    fields_path = ws / "tracker" / "jobs" / SCORED / "fields.yaml"
    doc = yaml.safe_load(fields_path.read_text(encoding="utf-8"))
    doc["fields"].append({"label": "Notes", "type": "text", "value": ["ok", "100,000"], "source": "user", "read_back": True})
    fields_path.write_text(yaml.safe_dump(doc), encoding="utf-8")
    job = job_of(bundle_of(ws), SCORED)
    assert "100,000" not in job["messages"][0]["body"] and apply_record.COMP_WITHHELD in job["messages"][0]["body"]
    assert job["fields"][1]["value"] == ["ok", "[withheld]"]  # a whole field value keeps the bundle's own marker


def test_always_ask_guidance_in_a_record_is_masked_not_fatal(ws, capsys):
    add_bank_entry(ws, key="how-heard", value=GUIDANCE, policy="always-ask")
    plant_record(ws, body=f"| How heard | text | {GUIDANCE} | user | yes |\n", value=GUIDANCE)
    assert cli.main(["--root", str(ws), "local-data"]) == 0
    out = capsys.readouterr().out
    assert GUIDANCE not in out
    assert apply_record.COMP_WITHHELD in job_of(json.loads(out), SCORED)["messages"][0]["body"]


def test_a_literal_in_a_non_record_place_still_fails_closed(ws, capsys):
    meta_path = ws / "tracker" / "jobs" / SCORED / "job.md"
    doc = frontmatter.read(meta_path)
    frontmatter.write(meta_path, Doc({**doc.meta, "location": "Remote, 100000 openings"}, doc.body))
    assert cli.main(["--root", str(ws), "local-data"]) == 2
    captured = capsys.readouterr()
    assert captured.out == "" and "answer-bank value" in captured.err and "100000" not in captured.err


def test_masking_does_not_hide_a_forbidden_key(ws, capsys, monkeypatch):
    plant_record(ws)
    real = localdata.build

    def leaky(root, generated_at):
        bundle = real(root, generated_at)
        bundle["jobs"][0]["base_min"] = 987654
        return bundle

    monkeypatch.setattr(localdata, "build", leaky)
    assert cli.main(["--root", str(ws), "local-data"]) == 2
    assert capsys.readouterr().out == ""


def test_human_correspondence_is_left_alone_by_masking(ws):
    plant_record(ws)
    job = ws / "tracker" / "jobs" / SCORED
    meta = {"direction": "in", "channel": "email", "date": date(2026, 10, 17), "counterpart": "Rec", "subject": "Range", "job": SCORED,
            "gmail_message_id": None, "gmail_thread_id": None}
    frontmatter.write(job / "messages" / "2026-10-17-in-email-range.md", Doc(meta, "they said 100000\n"))
    email = next(m for m in job_of(bundle_of(ws), SCORED)["messages"] if m["channel"] == "email")
    assert email["body"] == "they said 100000"


# ---- F1: labels, number formats, one marker, overlapping text ---------------------------------

RANGE_LABEL = "The range is $180,000\u2013$220,000. OK?"


def test_a_field_label_that_states_a_pay_range_does_not_brick_the_bundle(ws, capsys):
    plant_record(ws, label=RANGE_LABEL, value="Yes")
    assert cli.main(["--root", str(ws), "validate"]) == 0
    capsys.readouterr()
    assert cli.main(["--root", str(ws), "local-data"]) == 0
    assert job_of(json.loads(capsys.readouterr().out), SCORED)["fields"][0]["label"] == RANGE_LABEL  # the range is the employer's, kept


def test_a_field_label_carrying_the_comp_literal_is_masked(ws, capsys):
    plant_record(ws, label="Is 100000 OK?", value="Yes")
    assert cli.main(["--root", str(ws), "local-data"]) == 0
    out = capsys.readouterr().out
    assert "100000" not in out
    assert job_of(json.loads(out), SCORED)["fields"][0]["label"] == f"Is {apply_record.COMP_WITHHELD} OK?"


def test_a_money_amount_in_a_non_owner_place_still_fails_closed_after_the_label_exemption(ws):
    bundle = bundle_of(ws)
    bundle["jobs"][0]["location"] = "Remote, up to $250,000"
    with pytest.raises(localdata.LocalDataError, match="money amount"):
        localdata.assert_clean(bundle, ws)


@pytest.mark.parametrize("text", [
    "$100K", "100k", "100K", "100 000", "100\u00a0000", "100\u2009000", "100\u202f000", "1,00,000", "100,000",
    "\uff11\uff10\uff10\uff10\uff10\uff10", "\uff11\uff10\uff10\uff0c\uff10\uff10\uff10", "target: 100000.",
])
def test_every_way_of_writing_the_comp_number_is_masked_and_audited(ws, text):
    plant_record(ws, body=f"| Target | text | {text} | user | yes |\n", value=text)
    job = job_of(bundle_of(ws), SCORED)
    assert apply_record.COMP_WITHHELD in job["messages"][0]["body"], text
    assert "[withheld]" in job["fields"][0]["value"] and "100" not in job["fields"][0]["value"].replace("100000.", ""), text
    for forbidden in ("100000", "100,000", "100k", "100K", "1,00,000", "100 000"):
        assert forbidden not in job["messages"][0]["body"]
    leaky = bundle_of(ws)
    leaky["jobs"][0]["location"] = f"x {text} y"
    with pytest.raises(localdata.LocalDataError, match="answer-bank value"):
        localdata.assert_clean(leaky, ws)


@pytest.mark.parametrize("text", ["9100000123", "ab100k", "100kg", "1000000", "21,00,000", "100000123", "x1000000"])
def test_text_that_only_contains_the_digits_inside_something_longer_is_left_alone(ws, text):
    plant_record(ws, body=f"| Ref | text | {text} | user | yes |\n", value=text)
    job = job_of(bundle_of(ws), SCORED)
    assert text in job["messages"][0]["body"]
    assert job["fields"][0]["value"] == text


# ---- word and number boundaries: a literal never matches inside a longer word or number --------------------

def _set_company(ws, name):
    path = ws / "tracker" / "jobs" / SCORED / "job.md"
    doc = frontmatter.read(path)
    frontmatter.write(path, Doc({**doc.meta, "company": name}, doc.body))


@pytest.mark.parametrize("literal,company", [
    ("Male", "Female Founders Fund"),
    ("None", "Nonexistent Labs"),
    ("Prefer not to say", "Aprefer not to sayz Inc"),
])
def test_a_short_withheld_text_inside_a_longer_word_does_not_brick_the_bundle(ws, capsys, literal, company):
    add_bank_entry(ws, key="withheld-text", value=literal, policy="never-fill")
    _set_company(ws, company)
    assert cli.main(["--root", str(ws), "local-data"]) == 0
    assert job_of(json.loads(capsys.readouterr().out), SCORED)["company"] == company


@pytest.mark.parametrize("text", ["Female", "nonexistent", "Males", "Male1"])
def test_a_withheld_word_is_not_masked_inside_a_longer_token_in_a_record(ws, text):
    add_bank_entry(ws, key="gender", value="Male", policy="never-fill")
    plant_record(ws, body=f"| Notes | text | {text} | user | yes |\n", value=text)
    job = job_of(bundle_of(ws), SCORED)
    assert text in job["messages"][0]["body"]
    assert job["fields"][0]["value"] == text


@pytest.mark.parametrize("text", ["Male", "male", "MALE.", "(Male)", "Male, other", "gender: male", "gender_male", "male_", "a_male_b"])
def test_a_withheld_word_standing_alone_is_still_masked(ws, text):
    add_bank_entry(ws, key="gender", value="Male", policy="never-fill")
    plant_record(ws, body=f"| Notes | text | {text} | user | yes |\n", value=text)
    job = job_of(bundle_of(ws), SCORED)
    assert apply_record.COMP_WITHHELD in job["messages"][0]["body"]
    assert "ale" not in job["fields"][0]["value"].replace("[withheld]", "").lower().replace("other", "")
    leaky = bundle_of(ws)
    leaky["jobs"][0]["location"] = f"x {text} y"
    with pytest.raises(localdata.LocalDataError, match="answer-bank value of 'gender'"):
        localdata.assert_clean(leaky, ws)


@pytest.mark.parametrize("text", [
    "100,000,000", "1,100,000", "12,100,000", "123,100,000", "9,100,000", "100,000,123",
])
def test_a_comp_number_inside_a_longer_grouped_number_is_left_alone(ws, text):
    plant_record(ws, body=f"| Ref | text | {text} | user | yes |\n", value=text)
    job = job_of(bundle_of(ws), SCORED)
    assert text in job["messages"][0]["body"]
    assert job["fields"][0]["value"] == text


@pytest.mark.parametrize("text,masked", [("club since 2020USD", True), ("club since 2020_", True), ("club since 20201", False), ("club since 12020", False)])
def test_a_withheld_text_ending_in_digits_keeps_a_digit_only_boundary(ws, text, masked):
    add_bank_entry(ws, key="club-years", value="club since 2020", policy="always-ask")
    plant_record(ws, body=f"| Bio | text | {text} | user | yes |\n", value=text)
    job = job_of(bundle_of(ws), SCORED)
    assert (apply_record.COMP_WITHHELD in job["messages"][0]["body"]) is masked
    assert (job["fields"][0]["value"] != text) is masked


def test_a_second_comp_literal_does_not_match_inside_a_grouped_number(ws):
    add_bank_entry(ws, key="stretch-target", value="250000", policy="always-ask", comp=True)
    plant_record(ws, body="| Ref | text | 1,250,000 | user | yes |\n", value="1,250,000")
    job = job_of(bundle_of(ws), SCORED)
    assert "1,250,000" in job["messages"][0]["body"] and job["fields"][0]["value"] == "1,250,000"
    for masked in ("200,000,250,000", "250,000.000", "target 250,000"):
        plant_record(ws, body=f"| Ref | text | {masked} | user | yes |\n", value=masked)
        assert apply_record.COMP_WITHHELD in job_of(bundle_of(ws), SCORED)["messages"][0]["body"], masked
    exact = bundle_of(ws)
    exact["jobs"][0]["location"] = "target 250,000"
    with pytest.raises(localdata.LocalDataError, match="stretch-target"):
        localdata.assert_clean(exact, ws)


def test_a_comma_separated_list_of_plain_numbers_still_masks_the_comp_one(ws):
    plant_record(ws, body="| Range | text | 90000,100000,110000 | user | yes |\n", value="90000,100000")
    job = job_of(bundle_of(ws), SCORED)
    assert "100000" not in job["messages"][0]["body"] and "100000" not in job["fields"][0]["value"]


@pytest.mark.parametrize("text", ["200,000,100,000", "100,000.000", "90,000-100,000", "$100,000.000USD", "1.100,000"])
def test_a_range_without_spaces_or_a_number_with_decimals_is_still_masked(ws, text):
    """Fail closed where the text can be read as the guarded number: a range typed without a space, or decimals."""
    plant_record(ws, body=f"| Range | text | {text} | user | yes |\n", value=text)
    job = job_of(bundle_of(ws), SCORED)
    assert apply_record.COMP_WITHHELD in job["messages"][0]["body"], text
    assert "100,000" not in job["messages"][0]["body"], text
    assert "[withheld]" in job["fields"][0]["value"], text


@pytest.mark.parametrize("text", ["$100,000.00", "100,000.", "100,000, plus bonus", "(100,000)", "100000.5", "USD100,000", "$100,000USD", "USD_100000_"])
def test_a_comp_number_with_cents_punctuation_or_a_currency_is_still_masked(ws, text):
    plant_record(ws, body=f"| Target | text | {text} | user | yes |\n", value=text)
    job = job_of(bundle_of(ws), SCORED)
    assert apply_record.COMP_WITHHELD in job["messages"][0]["body"], text
    assert "100,000" not in job["messages"][0]["body"] and "100000" not in job["messages"][0]["body"], text
    assert "[withheld]" in job["fields"][0]["value"], text


def test_masked_text_in_a_body_uses_the_record_marker_and_a_whole_value_keeps_the_bundle_marker(ws):
    plant_record(ws, body="| Target | text | 100000 | user | yes |\n", value="100000")
    job = job_of(bundle_of(ws), SCORED)
    assert apply_record.COMP_WITHHELD in job["messages"][0]["body"] and "[withheld]" not in job["messages"][0]["body"]
    assert job["fields"][0]["value"] == localdata.WITHHELD


def test_overlapping_withheld_texts_leave_no_fragment_and_match_case_and_spacing_loosely(ws):
    add_bank_entry(ws, key="club-a", value="chess club member", policy="always-ask")
    add_bank_entry(ws, key="club-b", value="club member since 2020", policy="never-fill")
    text = "I am a Chess  CLUB member since 2020, truly"
    plant_record(ws, body=f"| Bio | text | {text} | user | yes |\n", value=text)
    job = job_of(bundle_of(ws), SCORED)
    body = job["messages"][0]["body"]
    assert f"| Bio | text | I am a {apply_record.COMP_WITHHELD}, truly | user | yes |" in body, body
    for fragment in ("chess", "Chess", "since", "member"):
        assert fragment not in body
    assert job["fields"][0]["value"] == "I am a [withheld], truly"
    leaky = bundle_of(ws)
    leaky["jobs"][0]["location"] = "CHESS club MEMBER"
    with pytest.raises(localdata.LocalDataError, match="club-a"):
        localdata.assert_clean(leaky, ws)


# ---- case-study link token: owner data only, never scanned as a bank literal --------------------------
LINK_TOKEN = "Tk3-_abcdefghijklmnopqr"


def _link_job(ws, job_id, token=LINK_TOKEN, **over):
    entry = {"token": token, "kind": "company", "job": job_id, "alias": "Acme AI", "intro": "x", "created": date(2026, 10, 3), "revoked": None, **over}
    path = ws / "tracker" / "links.yaml"
    existing = yaml.safe_load(path.read_text(encoding="utf-8")) if path.exists() else {"links": []}
    existing["links"].append(entry)
    path.write_text(yaml.safe_dump(existing, sort_keys=False), encoding="utf-8")


def test_example_workspace_has_no_links_so_tokens_and_site_url_are_null(ws):
    bundle = bundle_of(ws)
    assert bundle["site_url"] is None
    assert all(job["link_token"] is None for job in bundle["jobs"])


def test_job_carries_its_active_company_link_token_and_the_bundle_a_site_url(ws):
    owner_file = ws / "profile" / "owner.yaml"
    owner_file.write_text(owner_file.read_text().replace("site_url: null", "site_url: https://cases.example.com"))
    _link_job(ws, TAILORED)
    bundle = bundle_of(ws)
    assert job_of(bundle, TAILORED)["link_token"] == LINK_TOKEN
    assert job_of(bundle, APPLIED)["link_token"] is None
    assert bundle["site_url"] == "https://cases.example.com"


def test_with_the_site_off_no_job_carries_a_link_token_even_when_an_active_link_is_left(ws):
    _link_job(ws, TAILORED)  # the owner file says `site_url: null`: a left-over link is not a link anyone can open
    bundle = bundle_of(ws)
    assert bundle["site_on"] is False and bundle["site_url"] is None
    assert all(job["link_token"] is None for job in bundle["jobs"])


def test_site_on_is_false_for_the_example_workspace_whose_owner_file_has_no_site_url(ws):
    assert bundle_of(ws)["site_on"] is False


def test_site_on_stays_true_when_the_site_is_set_but_no_company_link_is_active(ws):
    owner_file = ws / "profile" / "owner.yaml"
    owner_file.write_text(owner_file.read_text().replace("site_url: null", "site_url: https://cases.example.com"))
    bundle = bundle_of(ws)
    assert bundle["site_url"] is None  # no link to open
    assert bundle["site_on"] is True  # the upload gate must still check the job's own link


def test_site_on_stays_true_after_the_only_company_link_is_revoked(ws):
    owner_file = ws / "profile" / "owner.yaml"
    owner_file.write_text(owner_file.read_text().replace("site_url: null", "site_url: https://cases.example.com"))
    _link_job(ws, TAILORED, revoked=date(2026, 10, 4))
    bundle = bundle_of(ws)
    assert bundle["site_on"] is True and bundle["site_url"] is None and job_of(bundle, TAILORED)["link_token"] is None


def test_site_on_with_a_live_link_carries_the_url_too(ws):
    owner_file = ws / "profile" / "owner.yaml"
    owner_file.write_text(owner_file.read_text().replace("site_url: null", "site_url: https://cases.example.com"))
    _link_job(ws, TAILORED)
    bundle = bundle_of(ws)
    assert bundle["site_on"] is True and bundle["site_url"] == "https://cases.example.com"


def test_a_revoked_link_gives_no_token_and_no_site_url(ws):
    _link_job(ws, TAILORED, revoked=date(2026, 10, 4))
    bundle = bundle_of(ws)
    assert job_of(bundle, TAILORED)["link_token"] is None and bundle["site_url"] is None


def test_a_malformed_token_never_enters_the_bundle(ws):
    _link_job(ws, TAILORED, token="short")
    bundle = bundle_of(ws)
    assert job_of(bundle, TAILORED)["link_token"] is None and bundle["site_url"] is None


def test_assert_clean_passes_with_a_link_token(ws):
    _link_job(ws, TAILORED)
    localdata.assert_clean(bundle_of(ws), ws)


def test_assert_clean_does_not_scan_the_link_token_as_a_bank_literal(ws):
    """A token is random base64url; a bank number that happens to sit inside it must not abort every local page."""
    bank_path = ws / "profile" / "answer-bank.yaml"
    doc = yaml.safe_load(bank_path.read_text(encoding="utf-8"))
    comp = next(e for e in doc["entries"] if e.get("comp"))
    comp["value"] = "98765"
    bank_path.write_text(yaml.safe_dump(doc, sort_keys=False), encoding="utf-8")
    token = "aaaa98765bbbbccccddddeeee"
    owner_file = ws / "profile" / "owner.yaml"
    owner_file.write_text(owner_file.read_text().replace("site_url: null", "site_url: https://cases.example.com"))  # the site is on: tokens are carried
    _link_job(ws, TAILORED, token=token)
    bundle = bundle_of(ws)
    assert job_of(bundle, TAILORED)["link_token"] == token
    localdata.assert_clean(bundle, ws)


def test_the_token_is_not_exempt_from_the_other_audit_scans(ws):
    _link_job(ws, TAILORED)
    bundle = bundle_of(ws)
    bundle["jobs"][0]["comp_flag"] = "x"
    with pytest.raises(localdata.LocalDataError, match="forbidden key"):
        localdata.assert_clean(bundle, ws)


# ---- timeline summary: counts and dates only ----------------------------------------------------------------

TIMELINE_KEYS = {"documents", "form", "responses"}
DOCUMENT_KEYS = {"files", "draft_files", "resume_pdf", "cover_text", "newest_on", "resume_version"}
FORM_KEYS = {"rows", "by_source", "read_back", "recorded_on"}
RESPONSE_KEYS = {"received", "sent", "last_received_on", "last_sent_on"}


def timeline_of(bundle, job_id):
    return job_of(bundle, job_id)["timeline"]


def test_every_job_has_a_timeline_with_the_fixed_keys(ws):
    for job in bundle_of(ws)["jobs"]:
        timeline = job["timeline"]
        assert set(timeline) == TIMELINE_KEYS
        assert set(timeline["documents"]) == DOCUMENT_KEYS
        assert set(timeline["form"]) == FORM_KEYS
        assert set(timeline["form"]["by_source"]) == set(validate.FIELD_SOURCES)
        assert set(timeline["responses"]) == RESPONSE_KEYS


def test_a_job_with_nothing_has_an_empty_timeline(ws):
    timeline = timeline_of(bundle_of(ws), SCORED)
    assert timeline["documents"] == {"files": 0, "draft_files": 0, "resume_pdf": False, "cover_text": False, "newest_on": None, "resume_version": None}
    assert timeline["form"] == {"rows": 0, "by_source": {"bank": 0, "user": 0, "generated": 0, "assumed": 0}, "read_back": 0, "recorded_on": None}
    assert timeline["responses"] == {"received": 0, "sent": 0, "last_received_on": None, "last_sent_on": None}


def test_documents_count_the_files_and_the_newest_modified_day(ws):
    import os
    from datetime import datetime

    job_dir = ws / "tracker" / "jobs" / TAILORED
    stamp = datetime(2026, 10, 18, 12, 0).timestamp()
    for path in job_dir.iterdir():
        if path.is_file():
            os.utime(path, (stamp, stamp))
    later = datetime(2026, 10, 19, 12, 0).timestamp()
    os.utime(job_dir / "resume.md", (later, later))
    documents = timeline_of(bundle_of(ws), TAILORED)["documents"]
    assert documents["resume_pdf"] is True and documents["cover_text"] is True
    assert documents["newest_on"] == "2026-10-19"
    assert documents["draft_files"] == len([n for n in ("resume.html", "resume.md", "cover.md", "case.yaml", "claims.md", "link-intro.txt") if (job_dir / n).is_file()])
    assert documents["files"] == documents["draft_files"] + 2


def _timeline_version(ws, version):
    path = ws / "tracker" / "jobs" / TAILORED / "job.md"
    doc = frontmatter.read(path)
    frontmatter.write(path, Doc({**doc.meta, "resume_version": version}, doc.body))
    return timeline_of(bundle_of(ws), TAILORED)["documents"]["resume_version"]


@pytest.mark.parametrize("version", ["research-lab@abc1234", "growth-startup@0123456789abcdef0123456789abcdef01234567", "research-lab", "devices-software@9876543"])
def test_the_resume_version_the_pipeline_writes_is_kept(ws, version):
    assert _timeline_version(ws, version) == version


@pytest.mark.parametrize("version", [
    "base pay 987654 and more words here", "987654@abc1234", "research-lab@ABC1234", "research-lab@abc12", "research-lab@zzzzzzz", "RESEARCH-LAB@abc1234",
    "research-lab@abc1234 plus words", "lab-987654@abc1234", "research-lab@abc1234\nnext", "a" * 60, "@abc1234", "research_lab@abc1234", "$250,000",
])
def test_anything_else_is_not_a_resume_version(ws, version):
    assert _timeline_version(ws, version) is None


def test_form_summary_counts_rows_by_source_and_dates_the_record(comp_ws):
    form = timeline_of(bundle_of(comp_ws), COMP_JOB)["form"]
    assert form == {"rows": 2, "by_source": {"bank": 1, "user": 1, "generated": 0, "assumed": 0}, "read_back": 2, "recorded_on": "2026-10-16"}


def test_an_unknown_source_is_counted_as_a_row_but_never_used_as_a_key(ws):
    path = ws / "tracker" / "jobs" / APPLIED / "fields.yaml"
    doc = yaml.safe_load(path.read_text(encoding="utf-8"))
    doc["fields"].append({"label": "x", "type": "text", "value": "v", "source": "salary 987654", "read_back": False})
    path.write_text(yaml.safe_dump(doc), encoding="utf-8")
    form = timeline_of(bundle_of(ws), APPLIED)["form"]
    assert set(form["by_source"]) == set(validate.FIELD_SOURCES)
    assert "987654" not in json.dumps(form)
    assert form["rows"] == len(doc["fields"]) and sum(form["by_source"].values()) == form["rows"] - 1


def test_responses_count_human_messages_and_skip_the_application_record(ws):
    responses = timeline_of(bundle_of(ws), TAILORED)["responses"]
    assert responses == {"received": 1, "sent": 0, "last_received_on": "2026-10-13", "last_sent_on": None}
    assert timeline_of(bundle_of(ws), APPLIED)["responses"]["received"] == 0 and timeline_of(bundle_of(ws), APPLIED)["responses"]["sent"] == 0


def test_timeline_carries_no_value_from_the_record(comp_ws):
    text = json.dumps(timeline_of(bundle_of(comp_ws), COMP_JOB))
    for secret in ("150000", "Jordan", "Full name", "Salary", "987654", "careers", "Application submitted"):
        assert secret not in text


def test_a_timeline_key_that_looks_like_comp_fails_the_audit(ws):
    bundle = bundle_of(ws)
    bundle["jobs"][0]["timeline"]["form"]["base_min"] = 1
    with pytest.raises(localdata.LocalDataError, match="forbidden key"):
        localdata.assert_clean(bundle, ws)


def test_a_money_amount_in_the_timeline_fails_the_audit(ws):
    bundle = bundle_of(ws)
    bundle["jobs"][0]["timeline"]["documents"]["resume_version"] = "$250,000"
    with pytest.raises(localdata.LocalDataError, match="money amount"):
        localdata.assert_clean(bundle, ws)


def test_the_stage_map_is_in_enums(ws):
    enums = bundle_of(ws)["enums"]
    assert [s["id"] for s in enums["stages"]] == ["found", "pursuing", "applied", "interviewing", "closed"]
    assert enums["transitions"]["scored"] == ["pursue", "scored", "skip"]


# ---- the stage map in enums is code, not owner data ---------------------------------------------------------

REALISTIC_WITHHELD = ["Not available", "Closed", "Applied", "Offer", "Decline", "Prefer not to say", "Email", "None", "Yes", "No", "First", "Pursuing"]


@pytest.mark.parametrize("answer", REALISTIC_WITHHELD)
@pytest.mark.parametrize("policy", ["never-fill", "always-ask"])
def test_a_realistic_withheld_answer_never_bricks_the_bundle(ws, capsys, answer, policy):
    add_bank_entry(ws, key="withheld-text", value=answer, policy=policy)
    assert cli.main(["--root", str(ws), "local-data"]) == 0
    assert json.loads(capsys.readouterr().out)["enums"]["stages"]


def test_a_withheld_literal_in_a_real_data_field_still_aborts(ws, capsys):
    add_bank_entry(ws, key="withheld-text", value="Not available", policy="never-fill")
    _set_company(ws, "Not available")
    assert cli.main(["--root", str(ws), "local-data"]) == 2
    captured = capsys.readouterr()
    assert captured.out == "" and "answer-bank value" in captured.err and "bundle.jobs[" in captured.err
    assert "bundle.enums" not in captured.err


def test_enums_keep_the_forbidden_key_and_money_checks(ws):
    bundle = bundle_of(ws)
    bundle["enums"]["base_min"] = 1
    with pytest.raises(localdata.LocalDataError, match="enums.base_min: forbidden key"):
        localdata.assert_clean(bundle, ws)
    bundle = bundle_of(ws)
    bundle["enums"]["stages"][0]["label"] = "Found at $250,000"
    with pytest.raises(localdata.LocalDataError, match="enums.stages\\[0\\].label: money amount"):
        localdata.assert_clean(bundle, ws)


def test_a_comp_literal_is_still_audited_in_enums_and_in_vocabulary_fields(ws):
    comp = next(e for e in bank.load_merged(ws).entries if e.comp)  # the figure comes from the private answers file
    bundle = bundle_of(ws)
    bundle["enums"]["stages"][0]["label"] = f"Found {comp.value}"
    with pytest.raises(localdata.LocalDataError, match="enums.stages\\[0\\].label: answer-bank value"):
        localdata.assert_clean(bundle, ws)


def test_a_status_outside_the_vocabulary_is_scanned_like_any_other_text(ws):
    add_bank_entry(ws, key="withheld-text", value="Not available", policy="never-fill")
    bundle = bundle_of(ws)
    bundle["jobs"][0]["status"] = "Not available"
    with pytest.raises(localdata.LocalDataError, match=r"jobs\[0\].status: answer-bank value"):
        localdata.assert_clean(bundle, ws)
    bundle["jobs"][0]["status"] = "applied"
    localdata.assert_clean(bundle, ws)


def _set_history(ws, job_id, history, **extra):
    path = ws / "tracker" / "jobs" / job_id / "job.md"
    doc = frontmatter.read(path)
    frontmatter.write(path, Doc({**doc.meta, "history": history, **extra}, doc.body))


def test_local_data_history_note_with_money_does_not_abort(comp_ws):
    _set_history(comp_ws, SCORED, [
        {"date": date(2026, 10, 14), "kind": "dismissed", "via": "panel", "note": "offered 180k, asked for 1,000,000",
         "action": "ask about the 180k base", "due": date(2026, 10, 20)},
    ], next_action="ask about the 180k base", next_action_due=date(2026, 10, 20))
    bundle = bundle_of(comp_ws)
    row = job_of(bundle, SCORED)["history"][0]
    assert row["note"] == "offered [amount], asked for [amount]" and row["action"] == "ask about the [amount] base"
    assert row["date"] == "2026-10-14" and row["due"] == "2026-10-20"
    assert "180k" not in json.dumps(bundle) and "1,000,000" not in json.dumps(bundle)
    localdata.assert_clean(bundle, comp_ws)
    assert cli.main(["--root", str(comp_ws), "local-data"]) == 0


def test_local_data_history_rows_say_which_can_be_undone(ws):
    _set_history(ws, SCORED, [
        {"date": date(2026, 10, 14), "kind": "status", "via": "cli", "from": "scored", "to": "pursue"},
        {"date": date(2026, 10, 15), "kind": "snoozed", "via": "panel", "action": "call", "from_due": None, "to_due": date(2026, 10, 25)},
        {"date": date(2026, 10, 16), "kind": "dismissed", "via": "panel", "action": "call", "due": date(2026, 10, 25)},
    ], next_action=None, next_action_due=None)
    rows = job_of(bundle_of(ws), SCORED)["history"]
    assert [r["can_undo"] for r in rows] == [False, False, True]  # a status is never undone; the snooze left a reminder the dismissal cleared
    assert [r["index"] for r in rows] == [0, 1, 2]


def test_local_data_history_offers_no_undo_after_a_dismissal_that_moved_the_stage(ws):
    _set_history(ws, SCORED, [
        {"date": date(2026, 10, 16), "kind": "dismissed", "via": "manager", "action": "call", "due": date(2026, 10, 25)},
        {"date": date(2026, 10, 16), "kind": "status", "via": "manager", "from": "scored", "to": "skip"},
    ], next_action=None, next_action_due=None)
    rows = job_of(bundle_of(ws), SCORED)["history"]
    assert [r["can_undo"] for r in rows] == [False, False]


def test_local_data_history_index_is_the_stored_position_when_an_entry_is_skipped(ws):
    _set_history(ws, SCORED, [
        "junk",
        {"date": date(2026, 10, 16), "kind": "dismissed", "via": "panel", "action": "call", "due": date(2026, 10, 25)},
    ], next_action=None, next_action_due=None)
    rows = job_of(bundle_of(ws), SCORED)["history"]
    assert len(rows) == 1 and rows[0]["index"] == 1 and rows[0]["can_undo"] is True


def test_local_data_history_note_and_action_mask_a_withheld_bank_literal(ws):
    secret = "zyxwv-synthetic-9"
    path = ws / "profile" / "answer-bank.yaml"
    doc = yaml.safe_load(path.read_text(encoding="utf-8"))
    doc["entries"].append({"key": "role-word", "question": "Q", "labels": ["zzz"], "value": secret, "policy": "never-fill"})
    path.write_text(yaml.safe_dump(doc), encoding="utf-8")
    _set_history(ws, SCORED, [
        {"date": date(2026, 10, 14), "kind": "dismissed", "via": "panel", "note": f"they said {secret} twice",
         "action": f"ask about {secret}", "due": date(2026, 10, 20)},
    ])
    bundle = bundle_of(ws)
    row = job_of(bundle, SCORED)["history"][0]
    assert row["note"] == "they said [withheld] twice" and row["action"] == "ask about [withheld]"
    assert secret not in json.dumps(bundle)
    localdata.assert_clean(bundle, ws)
    assert cli.main(["--root", str(ws), "local-data"]) == 0


def test_local_data_job_without_history_has_an_empty_list(ws):
    assert all(job["history"] == [] for job in bundle_of(ws)["jobs"])


def test_local_data_history_kind_and_via_are_vocabulary_not_answers(ws):
    path = ws / "profile" / "answer-bank.yaml"
    doc = yaml.safe_load(path.read_text(encoding="utf-8"))
    doc["entries"].append({"key": "role-word", "question": "Q", "labels": ["zzz"], "value": "manager", "policy": "never-fill"})
    path.write_text(yaml.safe_dump(doc), encoding="utf-8")
    _set_history(ws, SCORED, [{"date": date(2026, 10, 14), "kind": "status", "via": "manager", "from": "scored", "to": "pursue"}])
    bundle = bundle_of(ws)
    assert job_of(bundle, SCORED)["history"][0]["via"] == "manager"
    localdata.assert_clean(bundle, ws)
    # the exemption is scoped to the vocabulary paths: the same word in an unmasked note still fails the audit backstop
    # (build() masks it first, see the masking test above)
    bundle["jobs"][0]["history"] = [{"date": "2026-10-14", "kind": "status", "via": "cli", "note": "manager", "to": "pursue"}]
    with pytest.raises(localdata.LocalDataError, match=r"history\[0\]\.note: answer-bank value of 'role-word'"):
        localdata.assert_clean(bundle, ws)
    bundle["jobs"][0]["history"] = [{"date": "2026-10-14", "kind": "manager", "via": "cli", "to": "pursue"}]
    with pytest.raises(localdata.LocalDataError, match=r"history\[0\]\.kind"):
        localdata.assert_clean(bundle, ws)


def test_the_link_origin_and_the_suggested_link_reach_the_bundle(ws):
    path = ws / "tracker" / "jobs" / SCORED / "job.md"
    doc = frontmatter.read(path)
    meta = {**doc.meta, "apply_url_source": "search", "apply_url_suggested": "https://careers.example.com/apply/3"}
    frontmatter.write(path, Doc(meta, doc.body))
    job = job_of(bundle_of(ws), SCORED)
    assert job["apply_url_source"] == "search" and job["apply_url_suggested"] == "https://careers.example.com/apply/3"


@pytest.mark.parametrize("key", ["apply_url_source", "apply_url_suggested"])
def test_assert_clean_rejects_a_money_amount_planted_in_the_link_fields(ws, key):
    bundle = bundle_of(ws)
    bundle["jobs"][0][key] = "https://careers.example.com/pay-$777,000"
    with pytest.raises(localdata.LocalDataError, match="money amount") as caught:
        localdata.assert_clean(bundle, ws)
    assert key in str(caught.value) and "777" not in str(caught.value)


def test_assert_clean_rejects_a_bank_literal_planted_in_the_suggested_link(ws):
    bundle = bundle_of(ws)
    bundle["jobs"][0]["apply_url_suggested"] = "https://careers.example.com/x?q=100000"
    with pytest.raises(localdata.LocalDataError, match="answer-bank value of 'salary-expectation'"):
        localdata.assert_clean(bundle, ws)


def test_the_manager_types_list_the_same_link_origins_as_the_model():
    import re

    types_ts = (Path(__file__).resolve().parent.parent / "local" / "lib" / "types.ts").read_text(encoding="utf-8")
    listed = re.search(r"APPLY_URL_SOURCES = \[([^\]]*)\] as const", types_ts)
    assert listed, "local/lib/types.ts lost APPLY_URL_SOURCES"
    assert tuple(re.findall(r'"([^"]+)"', listed.group(1))) == model.APPLY_URL_SOURCES


def test_owner_bundle_and_local_data_carry_sources(ws):
    path = ws / "tracker" / "jobs" / SCORED / "job.md"
    doc = frontmatter.read(path)
    frontmatter.write(path, Doc({**doc.meta, "sources": ["ats", "linkedin-alert"]}, doc.body))
    bundle = bundle_of(ws)
    assert job_of(bundle, SCORED)["sources"] == ["ats", "linkedin-alert"]
    assert all(isinstance(job["sources"], list) for job in bundle["jobs"]), "no sources is an empty list, never null"
    localdata.assert_clean(bundle, ws)


def test_assert_clean_rejects_a_money_amount_planted_in_sources(ws):
    bundle = bundle_of(ws)
    bundle["jobs"][0]["sources"] = ["offered $777,000"]
    with pytest.raises(localdata.LocalDataError, match="money amount") as caught:
        localdata.assert_clean(bundle, ws)
    assert "sources" in str(caught.value) and "777" not in str(caught.value)


def test_local_data_masks_a_bank_error_that_carries_a_salary_value(ws, capsys, monkeypatch):
    def boom(root):
        raise bank.BankError(f"{root}: invalid YAML: value: '4455667'")

    monkeypatch.setattr(bank, "load_bank", boom)
    assert cli.main(["--root", str(ws), "local-data"]) == 2
    captured = capsys.readouterr()
    assert captured.out == "" and "4455667" not in captured.err
    assert captured.err.strip() == "error: answer bank invalid; run jf bank check"


# ---- W4.2: bank rows carry label regexes, never values -----------------------------------------

def set_bank_labels(root, key, labels):
    path = root / "profile" / "answer-bank.yaml"
    doc = yaml.safe_load(path.read_text(encoding="utf-8"))
    next(e for e in doc["entries"] if e["key"] == key)["labels"] = labels
    path.write_text(yaml.safe_dump(doc), encoding="utf-8")


def test_bank_rows_carry_label_regexes_but_never_values(ws):
    add_bank_entry(ws, key="gender", value="Male", policy="never-fill", labels=["(?i)gender (identity )?male"])
    rows = {row["key"]: row for row in bundle_of(ws)["bank"]}
    assert rows["gender"]["labels"] == ["(?i)gender (identity )?male"]
    assert all(isinstance(row["labels"], list) and row["labels"] for row in rows.values())
    # the withheld value equals a word in a label: the label is vocabulary, so the bundle still builds
    assert all("value" not in row for row in rows.values())
    bundle = bundle_of(ws)
    localdata.assert_clean(bundle, ws)
    assert "100000" not in json.dumps(bundle)


def string_paths_holding(bundle, needle):
    return sorted(where for where, _key, value in export.nodes(bundle, localdata.ROOT) if isinstance(value, str) and needle.lower() in value.lower())


def test_a_withheld_value_in_labels_appears_only_under_bank_label_paths(ws):
    """A synthetic withheld value is a word in its own entry's label and in another entry's label; nowhere else."""
    add_bank_entry(ws, key="gender", value="Zorblax-Synthetic", policy="never-fill", labels=["(?i)zorblax-synthetic identity"])
    set_bank_labels(ws, "full-name", ["Full name", "Zorblax-Synthetic or other"])
    bundle = bundle_of(ws)
    localdata.assert_clean(bundle, ws)
    paths = string_paths_holding(bundle, "zorblax-synthetic")
    assert len(paths) == 2
    assert all(re.fullmatch(r"\S*bank\[\d+\]\.labels\[\d+\]", where) for where in paths), paths
    assert any(f"bank[{[r['key'] for r in bundle['bank']].index('gender')}]" in where for where in paths)
    assert any(f"bank[{[r['key'] for r in bundle['bank']].index('full-name')}]" in where for where in paths)


def test_a_comp_figure_planted_in_a_label_aborts_and_names_the_path_not_the_text(ws):
    set_bank_labels(ws, "full-name", ["Full name", "target 100000"])
    with pytest.raises(localdata.LocalDataError, match=r"bank\[\d+\]\.labels\[1\]") as caught:
        localdata.assert_clean(bundle_of(ws), ws)
    assert "100000" not in str(caught.value).replace("labels[1]", "")


def test_a_money_amount_planted_in_a_label_aborts(ws):
    set_bank_labels(ws, "full-name", ["Full name", "pay $250,000"])
    with pytest.raises(localdata.LocalDataError, match="money amount"):
        localdata.assert_clean(bundle_of(ws), ws)


def test_local_data_runs_assert_clean_on_the_bundle_it_prints(ws, capsys, monkeypatch):
    seen = []

    def spy(bundle, root):
        seen.append(bundle)
        raise localdata.LocalDataError("local-data audit failed, nothing printed:\nx: money amount")

    monkeypatch.setattr(localdata, "assert_clean", spy)
    assert cli.main(["--root", str(ws), "local-data"]) == 2
    captured = capsys.readouterr()
    assert captured.out == "" and len(seen) == 1 and "bank" in seen[0]


def test_a_money_label_written_by_hand_takes_local_data_down_which_is_why_bank_writes_refuse_it(ws, capsys):
    set_bank_labels(ws, "full-name", ["Full name", "pay $250,000"])
    assert cli.main(["--root", str(ws), "local-data"]) == 2
    captured = capsys.readouterr()
    assert captured.out == "" and "250" not in captured.err


def test_a_hand_edited_non_comp_entry_holding_the_comp_figure_is_listed_as_comp(ws):
    add_bank_entry(ws, key="laundered", value="100 thousand", policy="fill")
    add_bank_entry(ws, key="pager", value="5551234567", policy="fill")
    rows = {row["key"]: row for row in bundle_of(ws)["bank"]}
    assert rows["laundered"]["comp"] is True and rows["laundered"]["has_value"] is False
    assert rows["pager"]["comp"] is False and rows["pager"]["has_value"] is True
    localdata.assert_clean(bundle_of(ws), ws)


# ---- W5.7: candidates and the ignore list ----------------------------------------------------------------------

from jobfinder import candidates, ignored  # noqa: E402

CAND_TODAY = date(2026, 10, 26)
CAND_SCORES = dict(function=1.0, company=0.8, title=1.0, location=1.0, team=0.5)


def _candidate(n=1, **over):
    base = dict(
        company="Zeta Labs", title="VP Engineering", location="Remote - US", url=f"https://boards.example/zeta/{n}",
        source="web-search", source_id=f"web:zeta:{n}", pay_text=None, description="DESCRIPTION-MARKER lead the platform team.",
        subscores=None, reason=None,
    )
    return {**base, **over}


def _run_doc_path(root, run):
    return root / "tracker" / "candidates" / run / "candidates.json"


def _plant(root, run, index=0, **fields):
    """Write fields straight into a stored item, as a hand edit or a stale file could (add would have cleaned them)."""
    path = _run_doc_path(root, run)
    doc = json.loads(path.read_text(encoding="utf-8"))
    doc["items"][index].update(fields)
    path.write_text(json.dumps(doc), encoding="utf-8")


@pytest.fixture
def cand_ws(ws):
    run = candidates.new_run(ws, "free", "cli", CAND_TODAY, text="find roles")
    candidates.add(ws, run, [_candidate(1, subscores=dict(CAND_SCORES), reason="Platform org at scale", pay_text="$180,000 - $220,000")], CAND_TODAY)
    return ws, run


def _cand_items(bundle):
    return [item for run in bundle["candidates"] for item in run["items"]]


def test_local_data_carries_candidates_without_descriptions_and_with_redacted_reasons(cand_ws):
    ws, run = cand_ws
    _plant(ws, run, reason="Strong fit, offered 180k")
    bundle = bundle_of(ws)
    assert set(bundle) == {"generated_at", "enums", "site_url", "site_on", "jobs", "contacts", "bank", "candidates", "candidates_unreadable", "ignored", "ignored_unreadable", "search_scope", "owner"}
    [row] = bundle["candidates"]
    assert row["run"] == run and row["mode"] == "free" and row["via"] == "cli" and row["received"] == 1
    [item] = row["items"]
    assert set(item) == {"id", "company", "title", "location", "url", "source", "source_id", "apply_url_suggested", "sources", "pay_text", "reason", "score", "band", "filtered"}
    assert item["id"] == "c1" and item["company"] == "Zeta Labs" and item["source"] == "web-search"
    assert item["reason"] == "Strong fit, offered [amount]"
    assert isinstance(item["score"], (int, float)) and isinstance(item["band"], str)
    assert "DESCRIPTION-MARKER" not in json.dumps(bundle) and "description" not in item
    assert "comp_flag" not in json.dumps(bundle)
    localdata.assert_clean(bundle, ws)
    assert cli.main(["--root", str(ws), "local-data"]) == 0


def test_local_data_candidates_leave_decided_items_and_empty_runs_out(cand_ws):
    ws, run = cand_ws
    candidates.add(ws, run, [_candidate(2)], CAND_TODAY)
    candidates.ignore(ws, run, "c2", "posting", "", CAND_TODAY)
    assert [i["id"] for i in _cand_items(bundle_of(ws))] == ["c1"]
    candidates.ignore(ws, run, "c1", "company", "", CAND_TODAY)
    assert bundle_of(ws)["candidates"] == []


def test_local_data_candidate_pay_text_keeps_an_ordinary_posted_range_and_its_money(cand_ws, capsys):
    ws, run = cand_ws
    _plant(ws, run, pay_text="$250,000 to $300,000 plus bonus")
    bundle = bundle_of(ws)
    assert _cand_items(bundle)[0]["pay_text"] == "$250,000 to $300,000 plus bonus"  # money is expected in a posted range: owner text
    localdata.assert_clean(bundle, ws)
    assert cli.main(["--root", str(ws), "local-data"]) == 0
    assert "250,000" in capsys.readouterr().out


PAY_SPELLINGS = ["100 thousand", "100k", "1e5", "0.1M", "1OO,OOO", "\uff11\uff10\uff10\uff10\uff10\uff10", "100\u200b000", "100,000", "100.000", "100 000", "100'000", "zyxwv-synthetic-9"]


@pytest.mark.parametrize("spelling", PAY_SPELLINGS)
def test_local_data_masks_the_comp_figure_and_a_withheld_literal_in_pay_text(cand_ws, capsys, spelling):
    ws, run = cand_ws
    add_bank_entry(ws, key="role-word", value="zyxwv-synthetic-9", policy="never-fill")
    _plant(ws, run, pay_text=f"pays {spelling} a year")
    bundle = bundle_of(ws)
    assert spelling not in json.dumps(bundle, ensure_ascii=False)
    assert _cand_items(bundle)[0]["pay_text"] in ("pays [withheld] a year", "[withheld]")
    assert cli.main(["--root", str(ws), "local-data"]) == 0
    assert spelling not in capsys.readouterr().out


PLANTS = {
    "money": "$250,000",
    "comp-figure": "100000",
    "comp-dotted": "100.000",
    "withheld": "zyxwv-synthetic-9",
}


def _with_withheld(ws):
    add_bank_entry(ws, key="role-word", value=PLANTS["withheld"], policy="never-fill")


@pytest.mark.parametrize("field", ["title", "company", "location", "reason"])
@pytest.mark.parametrize("plant", sorted(PLANTS))
def test_local_data_masks_a_planted_value_in_a_candidate_text_field(cand_ws, capsys, field, plant):
    ws, run = cand_ws
    _with_withheld(ws)
    _plant(ws, run, **{field: f"Alpha {PLANTS[plant]} Omega"})
    bundle = bundle_of(ws)
    assert _cand_items(bundle)[0][field] in ("Alpha [amount] Omega", "Alpha [withheld] Omega", "[withheld]")
    assert PLANTS[plant] not in json.dumps(bundle)
    localdata.assert_clean(bundle, ws)
    assert cli.main(["--root", str(ws), "local-data"]) == 0
    assert PLANTS[plant] not in capsys.readouterr().out


@pytest.mark.parametrize("plant", sorted(PLANTS))
def test_local_data_masks_a_planted_value_in_a_candidate_url(cand_ws, capsys, plant):
    ws, run = cand_ws
    _with_withheld(ws)
    _plant(ws, run, url=f"https://boards.example/zeta/{PLANTS[plant]}?ref=1")
    bundle = bundle_of(ws)
    assert _cand_items(bundle)[0]["url"] is None  # a link that holds a guarded value is dropped, never shown
    assert PLANTS[plant] not in json.dumps(bundle)
    assert cli.main(["--root", str(ws), "local-data"]) == 0
    assert PLANTS[plant] not in capsys.readouterr().out


def test_local_data_keeps_a_clean_candidate_url_with_its_query(cand_ws):
    ws, run = cand_ws
    _plant(ws, run, url="https://boards.example/zeta/7?gh_jid=9944&src=a#apply")
    assert _cand_items(bundle_of(ws))[0]["url"] == "https://boards.example/zeta/7?gh_jid=9944&src=a#apply"


@pytest.mark.parametrize("plant", sorted(PLANTS))
def test_local_data_masks_a_planted_value_in_the_job_link_fields(ws, capsys, plant):
    _with_withheld(ws)
    path = ws / "tracker" / "jobs" / SCORED / "job.md"
    doc = frontmatter.read(path)
    bad = f"https://careers.example.com/x?q={PLANTS[plant]}"
    good = "https://careers.example.com/apply/3"
    frontmatter.write(path, Doc({**doc.meta, "apply_url_suggested": bad, "urls": [good, bad]}, doc.body))
    bundle = bundle_of(ws)
    job = job_of(bundle, SCORED)
    assert job["apply_url_suggested"] is None
    assert job["urls"] == [good]
    assert PLANTS[plant] not in json.dumps(bundle)
    localdata.assert_clean(bundle, ws)
    assert cli.main(["--root", str(ws), "local-data"]) == 0
    assert PLANTS[plant] not in capsys.readouterr().out


def test_local_data_ignored_entries(ws):
    ignored.add_entry(ws, scope="posting", company="Acme AI", title="VP Engineering", url="https://x.example/1", source_id="greenhouse:acme:1",
                      reason="not senior enough", found_via="ats", today=CAND_TODAY)
    ignored.add_entry(ws, scope="company", company="Globex", reason="", found_via="manual", today=CAND_TODAY)
    bundle = bundle_of(ws)
    assert bundle["ignored"] == [
        {"id": "i1", "scope": "posting", "company": "Acme AI", "title": "VP Engineering", "reason": "not senior enough", "date": "2026-10-26",
         "found_via": "ats", "via": "cli"},
        {"id": "i2", "scope": "company", "company": "Globex", "title": None, "reason": "", "date": "2026-10-26", "found_via": "manual", "via": "cli"},
    ]
    localdata.assert_clean(bundle, ws)


def test_local_data_ignored_is_empty_without_a_file_and_flags_a_malformed_one(ws):
    bundle = bundle_of(ws)
    assert bundle["ignored"] == [] and bundle["ignored_unreadable"] is False  # no file is an empty list, not a problem
    (ws / "tracker" / "ignored.yaml").write_text("version: 1\nentries: nope\n", encoding="utf-8")
    bundle = bundle_of(ws)
    assert bundle["ignored"] == [] and bundle["ignored_unreadable"] is True  # `jf validate` reports it; no page goes down; /find says so


@pytest.mark.parametrize("field", ["reason", "company", "title"])
@pytest.mark.parametrize("plant", sorted(PLANTS))
def test_local_data_masks_a_planted_value_in_an_ignore_entry(ws, capsys, field, plant):
    _with_withheld(ws)
    ignored.add_entry(ws, scope="posting", company="Acme AI", title="VP Engineering", url="https://x.example/1", source_id="greenhouse:acme:1",
                      reason="because", found_via="ats", today=CAND_TODAY)
    path = ws / "tracker" / "ignored.yaml"
    doc = yaml.safe_load(path.read_text(encoding="utf-8"))
    doc["entries"][0][field] = f"Alpha {PLANTS[plant]} Omega"
    path.write_text(yaml.safe_dump(doc), encoding="utf-8")
    bundle = bundle_of(ws)
    assert bundle["ignored"][0][field] in ("Alpha [amount] Omega", "Alpha [withheld] Omega", "[withheld]")
    assert PLANTS[plant] not in json.dumps(bundle)
    localdata.assert_clean(bundle, ws)
    assert cli.main(["--root", str(ws), "local-data"]) == 0
    assert PLANTS[plant] not in capsys.readouterr().out


def test_a_comp_reason_on_a_candidate_is_dropped(cand_ws):
    ws, run = cand_ws
    _plant(ws, run, reason="base salary below the comp floor")
    assert _cand_items(bundle_of(ws))[0]["reason"] is None


def test_the_hosted_export_carries_no_candidates_and_no_ignore_list(cand_ws):
    ws, _run = cand_ws
    ignored.add_entry(ws, scope="company", company="Globex", reason="secret-reason-text", found_via="manual", today=CAND_TODAY)
    text = json.dumps(export.build_bundles(ws, GENERATED_AT), default=str)
    assert "Zeta Labs" not in text and "secret-reason-text" not in text and "candidates" not in text


def test_local_data_cleans_stored_candidate_text_again_at_read_time(cand_ws):
    ws, run = cand_ws
    _plant(ws, run, title="\u202eevil<b>x</b>", company="Ze\u0000ta\nLabs", location="Remote\t\t- US\u200b", reason="a\r\nb")
    item = _cand_items(bundle_of(ws))[0]
    assert (item["title"], item["company"], item["location"], item["reason"]) == ("evil<b>x</b>", "Zeta Labs", "Remote - US", "a b")


def test_local_data_cuts_stored_candidate_text_at_its_cap(cand_ws):
    ws, run = cand_ws
    _plant(ws, run, location="L" * 120)  # at the cap: kept whole
    assert _cand_items(bundle_of(ws))[0]["location"] == "L" * 120


def test_local_data_counts_a_run_it_cannot_read_and_still_shows_the_others(cand_ws):
    ws, run = cand_ws
    assert bundle_of(ws)["candidates_unreadable"] == 0
    _plant(ws, run, title="A" * 300)  # past the schema's cap: the run fails validation and is skipped
    bundle = bundle_of(ws)
    assert bundle["candidates"] == [] and bundle["candidates_unreadable"] == 1
    other = candidates.new_run(ws, "free", "cli", CAND_TODAY, text="more roles")
    candidates.add(ws, other, [_candidate(2)], CAND_TODAY)
    broken = candidates.new_run(ws, "boards", "cli", CAND_TODAY)
    (ws / "tracker" / "candidates" / broken / "candidates.json").write_text("{not json", encoding="utf-8")
    bundle = bundle_of(ws)
    assert [r["run"] for r in bundle["candidates"]] == [other] and bundle["candidates_unreadable"] == 2


def test_local_data_flags_a_job_whose_link_was_withheld(ws):
    path = ws / "tracker" / "jobs" / SCORED / "job.md"
    doc = frontmatter.read(path)
    good = "https://careers.example.com/apply/3"
    assert all(job["links_withheld"] is False for job in bundle_of(ws)["jobs"])
    for meta in ({"apply_url_suggested": "https://careers.example.com/x/$777,000"}, {"urls": [good, "https://careers.example.com/x/100000"]}):
        frontmatter.write(path, Doc({**doc.meta, **meta}, doc.body))
        bundle = bundle_of(ws)
        assert job_of(bundle, SCORED)["links_withheld"] is True
        assert job_of(bundle, TAILORED)["links_withheld"] is False
    frontmatter.write(path, Doc({**doc.meta, "urls": [good], "apply_url_suggested": good}, doc.body))
    assert job_of(bundle_of(ws), SCORED)["links_withheld"] is False


# ---- what a search looks for (the /find page) ---------------------------------------------------------------------
def _write_scope(ws, criteria: str, companies: str) -> None:
    (ws / "profile" / "search-criteria.public.md").write_text(criteria, encoding="utf-8")
    (ws / "research").mkdir(exist_ok=True)
    (ws / "research" / "companies.yaml").write_text(companies, encoding="utf-8")


def test_search_scope_carries_the_public_criteria_and_the_company_list(ws):
    _write_scope(
        ws,
        "<!-- Generated -->\n# Search criteria\n\n## Titles\nDirector, VP.\n\n## Functions\n- AI platform\n- Developer platform\n",
        "- name: Acme\n  slug: acme\n  tier: 1\n  ats: greenhouse\n  token: acme\n  why: Frontier lab\n- name: Bolt\n  slug: bolt\n  tier: 3\n  why: Hand checked\n",
    )
    scope = bundle_of(ws)["search_scope"]
    assert scope["criteria"] == [
        {"heading": "Titles", "lines": ["Director, VP."]},
        {"heading": "Functions", "lines": ["AI platform", "Developer platform"]},
    ]
    assert scope["companies"] == [
        {"name": "Acme", "tier": 1, "board": True, "why": "Frontier lab"},
        {"name": "Bolt", "tier": 3, "board": False, "why": "Hand checked"},
    ]
    assert scope["unreadable"] is False


def test_search_scope_never_reads_the_source_criteria_file(ws):
    (ws / "profile" / "search-criteria.md").write_text("## Comp\nFloor SECRETFLOOR\n", encoding="utf-8")
    _write_scope(ws, "## Titles\nDirector.\n", "[]\n")
    assert "SECRETFLOOR" not in json.dumps(bundle_of(ws)["search_scope"])


def test_search_scope_masks_money_in_the_text_it_carries(ws):
    _write_scope(ws, "## Location\nPays $250,000 here.\n", "- name: Acme\n  slug: acme\n  tier: 2\n  why: Budget $900,000 a year\n")
    text = json.dumps(bundle_of(ws)["search_scope"])
    assert "250,000" not in text and "900,000" not in text and "[amount]" in text


def test_search_scope_with_a_damaged_company_file_flags_it_and_keeps_the_criteria(ws):
    _write_scope(ws, "## Titles\nDirector.\n", "name: [unclosed\n")
    scope = bundle_of(ws)["search_scope"]
    assert scope["unreadable"] is True and scope["companies"] == [] and scope["criteria"][0]["heading"] == "Titles"


def test_search_scope_is_empty_and_not_flagged_when_the_files_are_absent(ws):
    (ws / "profile" / "search-criteria.public.md").unlink(missing_ok=True)
    (ws / "research" / "companies.yaml").unlink(missing_ok=True)
    assert bundle_of(ws)["search_scope"] == {"criteria": [], "companies": [], "unreadable": False}


def test_search_scope_says_no_board_for_an_ats_the_search_does_not_poll(ws):
    _write_scope(ws, "## Titles\nDirector.\n", "- name: Acme\n  slug: acme\n  tier: '1'\n  ats: workday\n  token: acme\n")
    assert bundle_of(ws)["search_scope"]["companies"] == [{"name": "Acme", "tier": 1, "board": False, "why": None}]
