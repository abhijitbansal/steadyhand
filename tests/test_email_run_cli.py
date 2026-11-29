"""The `jf` surface the headless check-email run leans on: a contact it cannot overwrite, a message date it cannot invent, a guard that does
not name the confidential term it matched, and the leftover scratch files `jf validate` reports."""
import json

import pytest

from jobfinder import cli, frontmatter

POSTING = {
    "company": "Acme AI", "title": "VP Engineering", "url": "https://careers.acme.ai/1", "source": "manual",
    "source_id": "manual:1", "location": "Remote - US", "comp_posted": "$260K - $300K", "description": "JD",
}


@pytest.fixture
def run(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("JF_TODAY", "2026-10-25")

    def _run(*args):
        code = cli.main(["--root", str(tmp_path), *args])
        captured = capsys.readouterr()
        return code, captured.out, captured.err

    return _run


@pytest.fixture
def job(run, tmp_path, monkeypatch):
    monkeypatch.setattr("sys.stdin", __import__("io").StringIO(json.dumps(POSTING)))
    return json.loads(run("upsert", "--json", "-")[1])[0]["id"]


def contact(tmp_path, slug="jane-doe"):
    return tmp_path / "tracker" / "contacts" / f"{slug}.md"


# ---- add-contact --new-only ---------------------------------------------------------------------------------------------

def test_new_only_refuses_an_existing_contact_with_exit_one_and_leaves_the_file_byte_for_byte(run, tmp_path, job):
    first = ["add-contact", "--name", "Jane", "Doe", "--kind", "recruiter", "--company", "Acme AI", "--email", "jane@acme.ai", "--job", job]
    assert run(*first)[0] == 0
    before = contact(tmp_path).read_bytes()
    code, out, err = run("add-contact", "--new-only", "--name", "Jane", "Doe", "--kind", "hiring-manager", "--company", "Vandelay Latex", "--email", "jane@vandelay.com", "--job", job)
    assert code == 1
    assert "already exists" in err and "jane-doe" in err
    assert contact(tmp_path).read_bytes() == before


def test_new_only_creates_a_contact_that_does_not_exist(run, tmp_path, job):
    code, out, _ = run("add-contact", "--new-only", "--name", "Jane", "Doe", "--kind", "recruiter", "--company", "Acme AI", "--email", "jane@acme.ai", "--job", job)
    assert code == 0 and out.strip().endswith("jane-doe.md")
    assert frontmatter.read(contact(tmp_path)).meta["email"] == "jane@acme.ai"


def test_without_new_only_an_existing_contact_is_still_merged_as_before(run, tmp_path, job):
    run("add-contact", "--name", "Jane Doe", "--kind", "recruiter", "--company", "Acme AI", "--job", job)
    assert run("add-contact", "--name", "Jane Doe", "--kind", "recruiter", "--email", "jane@acme.ai", "--job", job)[0] == 0
    assert frontmatter.read(contact(tmp_path)).meta["email"] == "jane@acme.ai"


def test_new_only_checks_the_slug_not_the_spelling(run, tmp_path, job):
    run("add-contact", "--name", "Jane Doe", "--kind", "recruiter", "--job", job)
    assert run("add-contact", "--new-only", "--name", "JANE  DOE", "--kind", "recruiter", "--job", job)[0] == 1


# ---- add-message --date ---------------------------------------------------------------------------------------------------

def message(run, job, date, tmp_path):
    body = tmp_path / "b.txt"
    body.write_text("Subject\n\nBody\n")
    return run("add-message", job, "--direction", "in", "--channel", "email", "--date", date, "--counterpart", "r@acme.ai", "--subject-first-line",
               "--body-file", str(body), "--gmail-id", f"m{date}", "--thread-id", "t1")


@pytest.mark.parametrize("date", ["2000-01-01", "2026-10-10", "2026-10-25", "2026-10-26"])
def test_a_message_date_from_2000_through_tomorrow_is_filed(run, tmp_path, job, date):
    assert message(run, job, date, tmp_path)[0] == 0


@pytest.mark.parametrize("date", ["1999-12-31", "0001-01-01", "1970-01-01", "2026-10-27", "2030-01-01", "9999-12-31"])
def test_a_message_date_outside_that_range_is_refused_and_nothing_is_filed(run, tmp_path, job, date):
    code, _, err = message(run, job, date, tmp_path)
    assert code == 2 and "date" in err
    assert list((tmp_path / "tracker" / "jobs").glob("*/messages/*.md")) == []


# ---- guard --quiet-terms ----------------------------------------------------------------------------------------------------

@pytest.fixture
def guarded(tmp_path):
    (tmp_path / "profile").mkdir()
    (tmp_path / "profile" / "fact-sheet.md").write_text("$2M+ savings\n")
    (tmp_path / "profile" / "confidential-terms.txt").write_text("# terms\nProject Nightjar\n")
    draft = tmp_path / "draft.txt"
    draft.write_text("Thanks. I worked on Project Nightjar, and my salary was fine.\n")
    return draft


def test_the_default_guard_names_the_confidential_term_for_the_owner(run, guarded):
    code, out, _ = run("guard", str(guarded))
    assert code == 1 and "confidential term: project nightjar" in out


def test_the_quiet_guard_names_the_rule_and_never_the_term_or_the_matched_text(run, guarded):
    code, out, _ = run("guard", "--quiet-terms", str(guarded))
    assert code == 1
    assert "nightjar" not in out.lower() and "salary" not in out.lower() and "project" not in out.lower()
    assert "confidential term" in out and "comp term" in out
    assert out.strip().splitlines()[-1] == "guard: 2 finding(s)"


def test_the_quiet_guard_is_clean_when_it_is_clean(run, tmp_path):
    (tmp_path / "profile").mkdir()
    (tmp_path / "profile" / "fact-sheet.md").write_text("$2M+ savings\n")
    (tmp_path / "ok.txt").write_text("Thank you, Tuesday works.\n")
    code, out, _ = run("guard", "--quiet-terms", str(tmp_path / "ok.txt"))
    assert code == 0 and out.strip() == "guard: clean"


# ---- jf validate and leftover scratch files -------------------------------------------------------------------------------

@pytest.mark.parametrize("name", ["inbox-1.txt", "inbox-10.txt", "draft-1.txt", "draft-3.txt", "inbox-99.txt", "draft-x.txt"])
def test_validate_reports_a_leftover_check_email_scratch_file(run, tmp_path, job, name):
    messages = tmp_path / "tracker" / "jobs" / job / "messages"
    messages.mkdir(parents=True, exist_ok=True)
    (messages / name).write_text("an email body\n")
    code, out, err = run("validate")
    assert code == 1
    assert "leftover Check email scratch file; delete it" in out + err
    assert name in out + err


def scratch(tmp_path, job, name="inbox-1.txt"):
    messages = tmp_path / "tracker" / "jobs" / job / "messages"
    messages.mkdir(parents=True, exist_ok=True)
    (messages / name).write_text("an email body\n")


def test_validate_run_by_the_check_email_run_itself_ignores_its_own_jobs_scratch_files(run, tmp_path, job, monkeypatch):
    """Command step 9 runs `jf validate` while the run's scratch files still exist; the manager deletes them afterwards."""
    scratch(tmp_path, job)
    scratch(tmp_path, job, "draft-1.txt")
    monkeypatch.setenv("JF_RUN_KIND", "check-email")
    monkeypatch.setenv("JF_RUN_JOB", job)
    code, out, err = run("validate")
    assert code == 0, out + err
    assert "scratch" not in out + err


@pytest.mark.parametrize("kind,run_job", [("check-email", "2026-10-01-other-job"), ("tailor", "SAME"), ("", "SAME"), ("check-email", ""), ("Check-Email", "SAME")])
def test_validate_keeps_the_scratch_finding_for_every_other_case(run, tmp_path, job, monkeypatch, kind, run_job):
    scratch(tmp_path, job)
    monkeypatch.setenv("JF_RUN_KIND", kind)
    monkeypatch.setenv("JF_RUN_JOB", job if run_job == "SAME" else run_job)
    code, out, err = run("validate")
    assert code == 1 and "leftover Check email scratch file" in out + err


def test_a_check_email_run_still_sees_another_jobs_leftover_scratch_file(run, tmp_path, job, monkeypatch):
    other = "2026-10-01-other-job"
    scratch(tmp_path, other, "draft-2.txt")
    (tmp_path / "tracker" / "jobs" / other / "job.md").write_text((tmp_path / "tracker" / "jobs" / job / "job.md").read_text().replace(job, other))
    monkeypatch.setenv("JF_RUN_KIND", "check-email")
    monkeypatch.setenv("JF_RUN_JOB", job)
    out = "".join(run("validate")[1:])
    assert other in out and "leftover Check email scratch file" in out


def test_validate_does_not_flag_the_messages_jf_files_or_other_text_files(run, tmp_path, job):
    messages = tmp_path / "tracker" / "jobs" / job / "messages"
    messages.mkdir(parents=True, exist_ok=True)
    (messages / "notes.txt").write_text("my notes\n")
    (messages / "2026-10-10-in-email-hello.md").write_text("---\ndirection: in\nchannel: email\ndate: 2026-10-10\ncounterpart: a@acme.ai\nsubject: Hello\njob: x\n---\nbody\n")
    assert "scratch" not in run("validate")[1] + run("validate")[2]


def test_validate_flags_a_scratch_symlink_too(run, tmp_path, job):
    messages = tmp_path / "tracker" / "jobs" / job / "messages"
    messages.mkdir(parents=True, exist_ok=True)
    (messages / "draft-2.txt").symlink_to(tmp_path / "nowhere.txt")
    assert "leftover Check email scratch file" in "".join(run("validate")[1:])


def test_the_gitignore_keeps_scratch_files_out_of_git_add():
    from pathlib import Path
    text = (Path(__file__).resolve().parents[1] / ".gitignore").read_text()
    assert "tracker/jobs/*/messages/inbox-*.txt" in text
    assert "tracker/jobs/*/messages/draft-*.txt" in text
