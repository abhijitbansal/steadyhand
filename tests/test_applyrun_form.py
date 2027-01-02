"""`jf apply-run` new, request and form: one page's questions sorted into fill, ask, confirm and yours before Claude sees any of them."""
import io
import json
import shutil
import stat
from datetime import date
from pathlib import Path

import pytest

from jobfinder import applyrun, applyrun_form, cli, gitops, store, validate

FIXTURE = Path(__file__).parent / "fixtures" / "site_tracker"
JOB = "2026-10-01-acme-ai-vp-engineering"
RESUME = "Jordan-Example-Resume-AcmeAI.pdf"
COVER = "Jordan-Example-Cover-Letter-AcmeAI.pdf"
URL = "https://job-boards.greenhouse.io/acme/jobs/1"
FIGURE = "7391846"  # made up, written only into tmp_path
CERTIFY = "I certify that the information in this application is true and complete"
CRIMINAL = "Have you ever been convicted of a felony?"
I9 = "I will complete Form I-9 within three business days"
AT_WILL = "I understand that employment is at-will"
PRIVACY = "I have read the Privacy Notice"
BANK = """\
version: 1
entries:
  - {key: full-name, question: Full name, labels: ['(?:full )?name'], value: Ada Example, policy: fill}
  - {key: work-auth, question: Work authorization, labels: ['are you authorized to work in the us'], value: 'Yes', policy: fill}
  - key: country
    question: Country
    labels: ['country']
    value: United States
    policy: fill
    ats_options: {greenhouse: {United States: ['United States +1']}}
  - {key: how-heard, question: How did you hear about us, labels: ['how did you hear about (?:us|this job)'], value: LinkedIn, policy: always-ask}
  - {key: gender, question: Gender, labels: ['gender'], value: Decline, policy: fill}
  - {key: sneaky, question: Sneaky entry, labels: ['sneaky'], value: 'prefers 7391846', policy: fill}
  - {key: twin-a, question: Twin A, labels: ['twin question.*'], value: 'A', policy: fill}
  - {key: twin-b, question: Twin B, labels: ['.*twin question'], value: 'B', policy: fill}
  - {key: favourite, question: Favourite colour, labels: ['favou?rite colour'], value: null, policy: never-fill}
  - {key: conflict-of-interest, question: Conflict of interest, labels: ['.*conflicts? of interest.*'], value: 'No', policy: always-ask}
  - {key: criminal-history, question: Criminal history, labels: ['.*(?:criminal|convicted|felony).*'], value: 'No', policy: always-ask}
  - {key: truthfulness-terms, question: Truthfulness certification, labels: ['.*(?:certify|true and complete).*'], value: 'Yes', policy: always-ask}
  - {key: i9-statement, question: I-9 statement, labels: ['.*form i-?9.*'], value: 'Yes', policy: always-ask}
  - {key: at-will-statement, question: At-will statement, labels: ['.*employment is at-will.*'], value: 'Yes', policy: always-ask}
  - {key: privacy-notice-ack, question: Privacy notice acknowledgment, labels: ['.*privacy notice.*'], value: 'Yes', policy: fill-if-preauthorised, preauthorised: true}
  - {key: salary-number, question: Salary expectations (number), labels: ['salary expectations'], value: null, policy: fill, comp: true, effective_from: 2026-10-19}
"""


@pytest.fixture
def root(tmp_path, private_answers_file):
    ws = tmp_path / "t"
    shutil.copytree(FIXTURE, ws)
    (ws / "profile" / "answer-bank.yaml").write_text(BANK, encoding="utf-8")
    job_md = folder(ws) / "job.md"
    job_md.write_text(job_md.read_text(encoding="utf-8").replace("status: applied", "status: tailored"), encoding="utf-8")
    (folder(ws) / COVER).write_bytes(b"%PDF-1.4 cover")
    private_answers_file({"salary-number": FIGURE})
    return ws


@pytest.fixture
def runs(tmp_path):
    made = tmp_path / "runs"
    made.mkdir(mode=0o700)
    return made


def folder(root, job=JOB):
    return root / "tracker" / "jobs" / job


def field(label, id_="f1", widget="text", **extra):
    return {"id": id_, "label": label, "widget": widget, "required": False, "options": None, **extra}


def page(*fields, slots=()):
    return {"url": URL, "ats": "greenhouse", "fields": list(fields), "slots": list(slots)}


def sort_one(root, label, widget="text", **extra):
    return applyrun_form.sort_fields(root, page(field(label, widget=widget, **extra)))[0]


def jf(root, monkeypatch, *words, body=None):
    monkeypatch.setattr("sys.stdin", io.StringIO(body if isinstance(body, str) else json.dumps(body)))
    return cli.main(["--root", str(root), "apply-run", *words])


def new_run(root, runs, monkeypatch, capsys, **change):
    body = {"urls": [URL], "files": [str(folder(root) / RESUME), str(folder(root) / COVER)], **change}
    capsys.readouterr()
    code = jf(root, monkeypatch, "new", JOB, "--state-dir", str(runs), body=body)
    return code, capsys.readouterr()


def request(root, runs, monkeypatch, number, body, n="1"):
    return jf(root, monkeypatch, "request", JOB, n, "--state-dir", str(runs), "--page", str(number), body=body)


def state(runs, n=1):
    return applyrun.read_state(applyrun.state_path(runs, JOB, n))


def form(root, number=1, n=1):
    return json.loads((folder(root) / "apply-runs" / str(n) / f"form-{number}.json").read_text(encoding="utf-8"))


@pytest.fixture
def started(root, runs, monkeypatch, capsys):
    """Run 1 of the job, no page scanned yet."""
    code, out = new_run(root, runs, monkeypatch, capsys)
    assert (code, out.out) == (0, "1\n"), out.err
    return root


# ---- sorting ----

@pytest.mark.parametrize("label", ["Salary expectations", "What is your desired compensation?", "Expected bonus", "Target OTE"])
def test_pay_is_yours_even_when_its_policy_is_fill(root, label):
    row = sort_one(root, label)
    assert row["kind"] == "yours" and "value" not in row and "pay" in row["why"]


def test_a_saved_answer_only_the_applicant_types_says_so_in_the_words_the_panel_knows(root):
    row = sort_one(root, "Favourite colour")
    assert (row["kind"], row["why"]) == ("yours", applyrun_form.NEVER_FILL)
    panel = (Path(__file__).resolve().parents[1] / "extension" / "src" / "apply-run-record.js").read_text(encoding="utf-8")
    assert f'new Set(["pay", "{applyrun_form.NEVER_FILL}"])' in panel  # the panel withholds these two from the record


def test_a_question_under_a_pay_heading_is_yours(root):
    row = sort_one(root, CRIMINAL, "radio", options=["Yes", "No"], context="Desired salary")
    assert (row["kind"], row["why"]) == ("yours", "pay")


def test_an_option_that_holds_the_figure_is_never_the_answer(root):
    row = sort_one(root, "Country", "select", options=[f"United States {FIGURE}"])
    assert row["kind"] == "ask" and FIGURE not in json.dumps(row)


def test_exact_fill_entry_gives_its_value(root):
    row = sort_one(root, "Full name *", required=True)
    assert row == {"id": "f1", "label": "Full name *", "widget": "text", "required": True, "options": None,
                   "kind": "fill", "value": "Ada Example", "key": "full-name", "why": row["why"]}


def test_a_fill_answer_among_options_is_the_options_own_text(root):
    row = sort_one(root, "Country", "react-select", options=["Canada +1", "United States +1"])
    assert (row["kind"], row["value"]) == ("fill", "United States +1")


def test_a_fill_answer_no_option_offers_is_ask(root):
    row = sort_one(root, "Country", "react-select", options=["Canada", "Mexico"])
    assert row["kind"] == "ask" and "value" not in row


def test_a_dropdown_that_was_not_read_names_every_text_the_answer_may_have(root):
    row = sort_one(root, "Country", "typeahead")
    assert (row["kind"], row["value"], row["texts"]) == ("fill", "United States", ["United States +1", "United States"])


def test_fuzzy_match_is_ask_and_carries_no_value(root):
    row = sort_one(root, "Full names")
    assert row["kind"] == "ask" and "value" not in row and "key" not in row
    assert "Ada" not in json.dumps(row)


def test_an_always_ask_answer_that_is_no_legal_one_is_ask_with_its_key(root):
    row = sort_one(root, "How did you hear about us?")
    assert (row["kind"], row["key"]) == ("ask", "how-heard")
    assert "LinkedIn" not in json.dumps(row)


def test_an_unknown_question_is_ask(root):
    assert sort_one(root, "Which project are you most proud of?", "textarea")["kind"] == "ask"


@pytest.mark.parametrize("label, key", [(CRIMINAL, "criminal-history"), (CERTIFY, "truthfulness-terms"), (I9, "i9-statement"), (AT_WILL, "at-will-statement")])
@pytest.mark.parametrize("widget", ["radio", "select", "react-select", "checkbox"])
def test_each_of_the_four_legal_keys_is_confirm_and_carries_no_value(root, label, key, widget):
    row = sort_one(root, label, widget, options=None if widget == "checkbox" else ["Yes", "No"])
    assert (row["kind"], row["key"]) == ("confirm", key) and "value" not in row


def test_a_legal_question_with_a_text_box_is_yours(root):
    assert sort_one(root, CRIMINAL, "text")["kind"] == "yours"  # the panel selects an offered answer; it types none


def test_a_legal_answer_that_is_not_saved_as_always_ask_is_yours(root):
    bank = root / "profile" / "answer-bank.yaml"
    for old, new in [("value: 'No', policy: always-ask}\n  - {key: truth", "value: 'No', policy: fill}\n  - {key: truth"), ("value: 'No', policy: fill}\n  - {key: truth", "value: null, policy: always-ask}\n  - {key: truth")]:
        text = bank.read_text(encoding="utf-8")
        assert old in text
        bank.write_text(text.replace(old, new), encoding="utf-8")
        assert sort_one(root, CRIMINAL, "radio", options=["Yes", "No"])["kind"] == "yours"


@pytest.mark.parametrize("label", [
    "Do you have a conflict of interest?", "I agree to the use of AI on my application", "I accept the Terms of Use", "Text me SMS updates",
    "Gender", "Password", "Social Security number", "Favourite colour", "May we contact your current employer?",
    "Do you authorize us to contact your references?"])
def test_conflict_of_interest_ai_use_terms_and_sms_are_yours(root, label):
    row = sort_one(root, label)
    assert row["kind"] == "yours" and "value" not in row


@pytest.mark.parametrize("label", [
    f"{CERTIFY}, and that any claim must be brought within six months of hire", f"{AT_WILL} and give up my right to a jury trial",
    f"{AT_WILL} and that I am bound by the dispute resolution program", f"{AT_WILL} and agree not to work for a competitor for one year",
    f"{AT_WILL} and assign all inventions to the company", f"{AT_WILL} and I will submit to a medical examination", f"{CERTIFY} and I accept the employee handbook",
    f"{CERTIFY} and that I did not use AI to write my answers", f"{CERTIFY} and that I am not bound by any restrictive covenant",
    "Have you ever been convicted of a felony? By answering you allow us to run a criminal records check",
    "Have you not been convicted of a felony?", "Have you remained free of felony convictions?", "Have you disclosed all felony convictions?", "Were you truthful about your felony convictions?",
    f"{AT_WILL} and I will submit to a polygraph", f"{AT_WILL} and agree to mediation of any lawsuit", f"{AT_WILL} and that I must repay training costs", f"{AT_WILL} and give up the right to join a class action",
    f"{CERTIFY} and agree that the company may record my interviews", f"{CERTIFY} and that I was not dismissed from any job", f"{CERTIFY} and that I am a US citizen",
    "Have you never been convicted of a felony?", "I have not been convicted of a felony", "Are you willing to explain any felony convictions at interview?"])
def test_a_legal_question_that_asks_for_more_or_turns_the_answer_round_is_yours(root, label):
    assert sort_one(root, label, "radio", options=["Yes", "No"])["kind"] == "yours"


@pytest.mark.parametrize("label", [
    f"{CERTIFY}. I understand that a false statement may lead to dismissal or to the withdrawal of an offer", "Have you been convicted of a felony in the last seven years?",
    "Do you have any criminal convictions?", "Have you ever been convicted of a crime? A conviction does not automatically disqualify you", f"{AT_WILL} and may end at any time, with or without cause"])
def test_the_plain_forms_of_the_legal_questions_stay_confirm(root, label):
    assert sort_one(root, label, "radio", options=["Yes", "No"])["kind"] == "confirm"


@pytest.mark.parametrize("extra", ["and agree to the Terms of Use", "and authorize you to contact my employer", "and release them from liability",
                                   "and agree to arbitration", "and consent to text messages"])
def test_certification_with_another_agreement_is_yours(root, extra):
    assert sort_one(root, f"{CERTIFY} {extra}", "checkbox")["kind"] == "yours"
    assert sort_one(root, CERTIFY, "checkbox", context=f"Before you apply | {extra}")["kind"] == "yours"  # printed beside the box


def test_background_check_consent_is_yours_though_it_says_criminal(root):
    assert sort_one(root, "I consent to a background check, criminal records included", "checkbox")["kind"] == "yours"
    assert sort_one(root, "Background check: criminal records", "radio", options=["Yes", "No"])["kind"] == "yours"


def test_a_label_two_entries_match_is_yours(root):
    assert sort_one(root, "twin question")["kind"] == "yours"
    assert sort_one(root, f"{CERTIFY}, and I was never convicted", "checkbox")["kind"] == "yours"


@pytest.mark.parametrize("label", [CERTIFY, "Full name", "Which project?"])
def test_label_cut_by_the_scan_is_yours(root, label):
    assert sort_one(root, label, "checkbox" if label == CERTIFY else "text", cut=True)["kind"] == "yours"
    assert sort_one(root, label.ljust(500, "x"), "checkbox")["kind"] == "yours"


def test_privacy_notice_follows_the_bank_policy(root):
    row = sort_one(root, PRIVACY, "checkbox")
    assert (row["kind"], row["value"]) == ("fill", "Yes")
    assert sort_one(root, PRIVACY, "checkbox", context="and I accept the terms")["kind"] == "yours"
    bank = root / "profile" / "answer-bank.yaml"
    bank.write_text(bank.read_text(encoding="utf-8").replace("preauthorised: true", "preauthorised: false"), encoding="utf-8")
    assert sort_one(root, PRIVACY, "checkbox")["kind"] == "yours"


def test_any_other_checkbox_and_a_protected_heading_are_yours(root):
    assert sort_one(root, "Remote", "checkbox")["kind"] == "yours"
    assert sort_one(root, "Select", "select", options=["Yes", "No"], context="I agree to the terms")["kind"] == "yours"


def test_an_answer_that_holds_the_figure_is_never_given(root):
    row = sort_one(root, "Sneaky")
    assert row["kind"] != "fill" and FIGURE not in json.dumps(row)


# ---- new ----

def test_new_writes_a_private_state_outside_the_repository(started, runs):
    path = applyrun.state_path(runs, JOB, 1)
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    now = state(runs)
    assert (now["v"], now["job"], now["n"], now["state"], now["page"], now["tab"], now["pending"]) == (1, JOB, 1, "working", 0, None, None)
    assert now["urls"] == [URL] and [Path(f).name for f in now["files"]] == [RESUME, COVER]


def test_new_takes_the_next_free_number(started, runs, monkeypatch, capsys):
    code, out = new_run(started, runs, monkeypatch, capsys)
    assert (code, out.out) == (0, "2\n")


@pytest.mark.parametrize("change", [
    {"urls": []}, {"urls": ["http://job-boards.greenhouse.io/acme"]}, {"urls": ["https://www.linkedin.com/jobs/view/1"]}, {"urls": ["javascript:alert(1)"]},
    {"urls": ["https://user:pw@example.com/"]}, {"files": []}, {"files": ["/etc/hosts"]}, {"files": [RESUME]}, {"extra": 1}])
def test_new_refuses_an_address_or_a_file_that_is_not_the_jobs(root, runs, monkeypatch, capsys, change):
    code, _ = new_run(root, runs, monkeypatch, capsys, **change)
    assert code == 2 and list(runs.iterdir()) == []


def test_new_refuses_a_linked_file_another_kind_of_file_and_another_status(root, runs, monkeypatch, capsys):
    link = folder(root) / "Jordan-Example-Resume-Other.pdf"
    link.symlink_to(folder(root) / RESUME)
    assert new_run(root, runs, monkeypatch, capsys, files=[str(link)])[0] == 2
    assert new_run(root, runs, monkeypatch, capsys, files=[str(folder(root) / "resume.md")])[0] == 2
    job_md = folder(root) / "job.md"
    job_md.write_text(job_md.read_text(encoding="utf-8").replace("status: tailored", "status: pursue"), encoding="utf-8")
    assert new_run(root, runs, monkeypatch, capsys)[0] == 2


def test_the_state_folder_must_be_a_plain_folder_outside_the_repository(root, runs, tmp_path, monkeypatch, capsys):
    linked = tmp_path / "linked"
    linked.symlink_to(runs)
    for bad in (root / "tracker", linked, tmp_path / "absent", Path("runs")):
        assert new_run(root, bad, monkeypatch, capsys)[0] == 2


# ---- request and form ----

def test_request_writes_the_page_and_its_digest(started, runs, monkeypatch):
    hold = applyrun.hold_path(applyrun.state_path(runs, JOB, 1))
    hold.touch()
    assert request(started, runs, monkeypatch, 1, page(field("Full name"), field(CRIMINAL, "f2", "radio", options=["Yes", "No"]))) == 0
    now = state(runs)
    assert now["page"] == 1 and len(now["scan"]) == 16 and form(started)["scan"] == now["scan"]
    assert [row["kind"] for row in form(started)["rows"]] == ["fill", "confirm"]
    assert not hold.exists()  # a report for the page as it was says nothing about this one


def test_the_same_page_scanned_again_keeps_the_hold_report_and_raises_rev(started, runs, monkeypatch):
    body = page(field("Full name"))
    request(started, runs, monkeypatch, 1, body)
    before, hold = state(runs), applyrun.hold_path(applyrun.state_path(runs, JOB, 1))
    hold.touch()
    request(started, runs, monkeypatch, 1, body)
    after = state(runs)
    assert after["scan"] == before["scan"] and after["rev"] == before["rev"] + 1 and hold.exists()
    request(started, runs, monkeypatch, 1, page(field("Full name"), field("City", "f2")))
    assert state(runs)["scan"] != before["scan"] and not hold.exists()


def test_a_file_slot_names_the_released_file_it_takes(started, runs, monkeypatch):
    slots = [{"id": "s1", "label": "Resume/CV"}, {"id": "s2", "label": "Cover Letter"}, {"id": "s3", "label": "Transcript"}]
    request(started, runs, monkeypatch, 1, page(field("Full name"), slots=slots))
    assert [(one["id"], one["file"] and Path(one["file"]).name) for one in form(started)["slots"]] == [("s1", RESUME), ("s2", COVER), ("s3", None)]


def test_no_comp_figure_in_any_written_file(started, runs, monkeypatch, capsys):
    body = page(field("Is $7,391,846 fine?"), field("Sneaky", "f2"), field("Salary expectations", "f3"),
                field("Range", "f4", "select", options=["$7,391,846", "$7,391,847"]))
    request(started, runs, monkeypatch, 1, body)
    written = [p for p in (*runs.rglob("*"), *(folder(started) / "apply-runs").rglob("*")) if p.is_file()]
    assert written
    for path in written:
        assert FIGURE not in path.read_text(encoding="utf-8") and "7,391,846" not in path.read_text(encoding="utf-8"), path.name
    rows = {row["id"]: row for row in form(started)["rows"]}
    assert rows["f4"]["options"] == ["[amount] (option 1)", "[amount] (option 2)"]  # every amount reads the same: none stands out


@pytest.mark.parametrize("text", ["7.391.846", "7 391 846", "7.391846e6"])
def test_a_figure_the_mask_does_not_know_refuses_the_page_with_one_sentence(started, runs, monkeypatch, capsys, text):
    assert request(started, runs, monkeypatch, 1, page(field("City"), field(f"Is {text} fine?", "f2"))) == 2
    err = capsys.readouterr().err
    assert text not in err and applyrun_form.WITHHELD_PAGE in err and state(runs)["page"] == 0


def test_a_page_that_keeps_changing_its_questions_ends_the_run(started, runs, monkeypatch):
    """A page may try a figure in a label at each scan; only a hit would end the run."""
    for turn in range(applyrun.MAX_SCANS):
        assert request(started, runs, monkeypatch, 1, page(field(f"Question {turn}"))) == 0
        assert request(started, runs, monkeypatch, 1, page(field(f"Question {turn}"))) == 0  # the same again counts for nothing
    assert state(runs)["state"] == "working"
    assert request(started, runs, monkeypatch, 1, page(field("One more"))) == 0
    assert (state(runs)["state"], state(runs)["reason"]) == ("ended", "page changes")


def test_a_page_that_only_changes_an_upload_label_is_counted_too(started, runs, monkeypatch):
    for turn in range(applyrun.MAX_SCANS + 1):
        assert request(started, runs, monkeypatch, 1, page(field("Question"), slots=[{"id": "r1", "label": f"Resume {turn}", "accept": None, "hints": [], "has_file": False}])) == 0
    assert (state(runs)["state"], state(runs)["reason"]) == ("ended", "page changes")


def test_a_run_reads_only_so_many_figures(started, runs, monkeypatch):
    """One scan could carry thousands of guesses. The same figures again, as in a form that is drawn anew, count once."""
    def figures(first, count):
        return page(field("Question " + " ".join(f"x{value}000x" for value in range(first, first + count))))

    for _ in range(3):
        assert request(started, runs, monkeypatch, 1, figures(300, 60)) == 0
        assert request(started, runs, monkeypatch, 1, figures(360, 60)) == 0
    assert state(runs)["state"] == "working"
    assert request(started, runs, monkeypatch, 1, figures(420, 60)) == 0
    assert request(started, runs, monkeypatch, 1, figures(480, 60)) == 0
    assert (state(runs)["state"], state(runs)["reason"]) == ("ended", "page changes")


def test_a_new_page_starts_its_own_count_of_changes(started, runs, monkeypatch):
    for number in (1, 2):
        for turn in range(applyrun.MAX_SCANS):
            assert request(started, runs, monkeypatch, number, page(field(f"Question {number} {turn}"))) == 0
    assert state(runs)["state"] == "working"


def test_151_questions_and_an_11th_page_are_refused(started, runs, monkeypatch):
    assert request(started, runs, monkeypatch, 1, page(*[field("Q", f"f{i}") for i in range(151)])) == 2
    for number in range(1, 11):
        assert request(started, runs, monkeypatch, number, page(field(f"Question {number}"))) == 0
    assert request(started, runs, monkeypatch, 11, page(field("Question 11"))) == 2
    assert state(runs)["page"] == 10


def test_a_page_is_the_current_one_or_the_next(started, runs, monkeypatch):
    body = page(field("Full name"))
    assert request(started, runs, monkeypatch, 2, body) == 2
    assert request(started, runs, monkeypatch, 1, body) == 0
    assert request(started, runs, monkeypatch, 2, body) == 0
    assert request(started, runs, monkeypatch, 1, body) == 2


def test_form_prints_the_current_page_for_the_run(started, runs, monkeypatch, capsys):
    request(started, runs, monkeypatch, 1, page(field("Full name")))
    capsys.readouterr()
    monkeypatch.setenv("JF_RUN_APPLY_STATE", str(applyrun.state_path(runs, JOB, 1)))
    assert jf(started, monkeypatch, "form", JOB, "1") == 0
    assert json.loads(capsys.readouterr().out) == form(started)


def test_form_names_the_address_to_open_until_the_run_has_its_tab(root, runs, monkeypatch, capsys):
    """Nothing else tells the run where the form is: not its prompt, not a file it may read."""
    entry = URL + "/apply/applyManually"
    assert new_run(root, runs, monkeypatch, capsys, urls=[URL, entry])[0] == 0
    path = applyrun.state_path(runs, JOB, 1)
    monkeypatch.setenv("JF_RUN_APPLY_STATE", str(path))
    monkeypatch.setattr(applyrun, "FORM_WAIT_S", 0)
    jf(root, monkeypatch, "form", JOB, "1")
    assert capsys.readouterr().out == f"OPEN {URL}\nOPEN {entry}\n"
    path.with_suffix(".tab").touch()  # the hook's note: the run opened its tab
    jf(root, monkeypatch, "form", JOB, "1")
    assert capsys.readouterr().out == "WAITING\n"


@pytest.mark.parametrize("to, word", [("paused", "WAITING\n"), ("ended", "STOPPED\n")])
def test_form_names_no_address_while_claude_may_not_open_it(started, runs, monkeypatch, capsys, to, word):
    path = applyrun.state_path(runs, JOB, 1)
    monkeypatch.setenv("JF_RUN_APPLY_STATE", str(path))
    monkeypatch.setattr(applyrun, "FORM_WAIT_S", 0)
    applyrun.update_state(path, lambda now: {**now, "state": to})
    jf(started, monkeypatch, "form", JOB, "1")
    assert capsys.readouterr().out == word


def test_form_says_waiting_until_a_page_was_scanned_and_stopped_at_the_end(started, runs, monkeypatch, capsys):
    path = applyrun.state_path(runs, JOB, 1)
    monkeypatch.setenv("JF_RUN_APPLY_STATE", str(path))
    path.with_suffix(".tab").touch()
    monkeypatch.setattr(applyrun, "FORM_WAIT_S", 0)
    jf(started, monkeypatch, "form", JOB, "1")
    assert capsys.readouterr().out == "WAITING\n"
    applyrun.update_state(path, lambda now: {**now, "state": "ended"})
    jf(started, monkeypatch, "form", JOB, "1")
    assert capsys.readouterr().out == "STOPPED\n"


@pytest.mark.parametrize("value", [None, "", "relative/apply-x-1.json", "other"])
def test_the_runs_own_commands_need_the_state_of_this_job_and_number(started, runs, monkeypatch, value):
    path = applyrun.state_path(runs, JOB, 1)
    if value == "other":
        value = str(path.with_name(f"apply-{JOB}-2.json"))
        Path(value).write_text(path.read_text(encoding="utf-8"), encoding="utf-8")
    monkeypatch.delenv("JF_RUN_APPLY_STATE", raising=False)
    if value is not None:
        monkeypatch.setenv("JF_RUN_APPLY_STATE", value)
    assert jf(started, monkeypatch, "form", JOB, "1") == 2


def test_update_state_keeps_the_file_whole_when_a_change_fails(started, runs):
    path = applyrun.state_path(runs, JOB, 1)
    before = path.read_text(encoding="utf-8")
    with pytest.raises(RuntimeError):
        applyrun.update_state(path, lambda now: (_ for _ in ()).throw(RuntimeError("x")))
    assert path.read_text(encoding="utf-8") == before


# ---- clean-up, validate, commit ----

def test_the_run_folder_goes_when_the_job_leaves_tailored(started):
    assert (folder(started) / "apply-runs" / "1").is_dir()
    store.set_status(started, JOB, "withdrawn", date(2027, 1, 1))
    assert not (folder(started) / "apply-runs").exists()


def test_validate_names_a_broken_run_file_by_path_only(started, runs, monkeypatch):
    request(started, runs, monkeypatch, 1, page(field("Full name")))
    (folder(started) / "apply-runs" / "1" / "form-1.json").write_text('{"secret text', encoding="utf-8")
    found = [line for line in validate.validate_warnings(started) if "apply-runs" in line]
    assert len(found) == 1 and "form-1.json" in found[0] and "secret" not in found[0]


@pytest.mark.parametrize("name", ["form-1.json", "pending.json", "ask-1.json"])
def test_the_commit_step_scans_a_run_folder_for_the_figure(name):
    assert gitops._comp_scanned(f"tracker/jobs/{JOB}/apply-runs/1/{name}")


@pytest.mark.parametrize("spell", [
    lambda value: f"{value}\u200b000", lambda value: f" {value}OOO ", lambda value: f"{value}".translate({ord(str(n)): 0xFF10 + n for n in range(10)}) + "０００",
])
def test_a_figure_in_disguise_counts_as_the_guard_would_read_it(started, runs, monkeypatch, spell):
    options = [f"x{spell(value)}x" for value in range(300, 300 + applyrun.MAX_FIGURES + 1)]
    half = len(options) // 2
    body = page(*({**field(f"Question {part}", f"f{part}", "select"), "options": some} for part, some in enumerate((options[:half], options[half:]))))
    assert request(started, runs, monkeypatch, 1, body) == 0
    assert (state(runs)["state"], state(runs)["reason"]) == ("ended", "page changes")


def test_digits_of_another_script_are_no_error(started, runs, monkeypatch):
    assert request(started, runs, monkeypatch, 1, page(field("Year of your degree ２０２４ or ٢٠٢٥"))) == 0
    assert state(runs)["state"] == "working"


def test_years_are_no_figures(started, runs, monkeypatch):
    years = {**field("Year", "f1", "select"), "options": [str(year) for year in range(1900, 2031)]}
    sites = {**field("Site", "f2", "select"), "options": [f"Site {number}" for number in range(3001, 3191)]}
    assert request(started, runs, monkeypatch, 1, page(years, sites)) == 0
    assert state(runs)["state"] == "working"


@pytest.mark.parametrize("spell", [lambda value: f"x.{value}391y", lambda value: f"x,{value}391y", lambda value: f"x{value}_391y", lambda value: f"x0000{value}391y"])
def test_a_figure_after_a_mark_or_with_zeros_is_counted(started, spell):
    options = [spell(value) for value in range(300, 340)]
    assert len(applyrun_form.figures(page({**field("Q", "f1", "select"), "options": options}))) == 40


def test_two_short_options_are_not_one_figure(started):
    assert applyrun_form.figures(page({**field("Area", "f1", "select"), "options": [str(code) for code in range(201, 301)]})) == set()


@pytest.mark.parametrize("label", ["What would you like to be paid?", "How much money do you want?", "Gross annual package", "Hourly", "Rate", "Rate *",
                                   "What figure are you looking for?", "Minimum acceptable offer"])
def test_a_plain_question_for_pay_is_yours(root, label):
    assert sort_one(root, label)["why"] == "pay"


@pytest.mark.parametrize("label", ["Error rate of the last service you ran", "Which package manager do you use?", "Describe an offer you made to a customer"])
def test_a_question_that_only_shares_a_word_with_pay_is_asked(root, label):
    assert sort_one(root, label)["kind"] == "ask"


@pytest.mark.parametrize("more", [
    "and that I have no conflict of interest", "and that I have no conflicting interests", "and that I am not subject to post-employment restrictions", "and that no restriction from a former employer applies to me",
    "and that I have no family members who work here", "and that I have never been sued", "and that my data is kept for two years",
    "and that I will keep everything I learn private", "and that the company owns my ideas"])
def test_a_certification_that_also_says_something_reserved_is_yours(root, more):
    """Also when the bank holds no entry for the other question, so nothing makes the label ambiguous."""
    path = root / "profile" / "answer-bank.yaml"
    path.write_text("".join(line for line in BANK.splitlines(True) if "key: conflict-of-interest" not in line), encoding="utf-8")
    assert sort_one(root, f"I certify that the information in this application is true and complete {more}", "radio", options=["Yes", "No"])["kind"] == "yours"
