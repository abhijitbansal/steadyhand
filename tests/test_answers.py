"""`jf answer-request`, `answer-guard`, `answer-status` and `answer-edit`: a drafted answer to one application question.

The run's own check (`answer-guard`) answers by rule name and claim index only and never scans for compensation; the manager's
check (`answer-status`, `answer-edit`) adds the comp scan, holds a draft that touches the figure, and exits 2 when the scan cannot run.
"""
import hashlib
import io
import json
import shutil
from pathlib import Path

import pytest

from jobfinder import answers, cli

FIXTURE = Path(__file__).parent / "fixtures" / "site_tracker"
JOB = "2026-10-01-acme-ai-vp-engineering"
FIGURE = "7391846"  # made up, written only into tmp_path
BANK = """\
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
GOOD_SOURCE = "built team to 12"
GOOD_DRAFT = "I built a team to 12 people and want to do that again."
GOOD_CLAIMS = f"- claim: Built a team of 12\n  source: {GOOD_SOURCE}\n"


@pytest.fixture
def root(tmp_path, private_answers_file):
    ws = tmp_path / "t"
    shutil.copytree(FIXTURE, ws)
    (ws / "profile" / "answer-bank.yaml").write_text(BANK, encoding="utf-8")
    private_answers_file({"salary-number": FIGURE})
    return ws


def job_dir(root, job=JOB):
    return root / "tracker" / "jobs" / job


def answers_dir(root):
    return job_dir(root) / "answers"


def run(root, monkeypatch, *argv, stdin=""):
    monkeypatch.setattr("sys.stdin", io.StringIO(stdin))
    return cli.main(["--root", str(root), *argv])


def request(root, monkeypatch, question="Why this role?", *extra):
    return run(root, monkeypatch, "answer-request", JOB, *extra, stdin=question)


def write_draft(root, text=GOOD_DRAFT, claims=GOOD_CLAIMS, n=1):
    folder = answers_dir(root)
    folder.mkdir(exist_ok=True)
    (folder / f"draft-{n}.md").write_text(text, encoding="utf-8")
    if claims is not None:
        (folder / f"draft-{n}.claims.yaml").write_text(claims, encoding="utf-8")


def guard(root, monkeypatch, capsys, n="1"):
    capsys.readouterr()
    code = run(root, monkeypatch, "answer-guard", JOB, n)
    return code, capsys.readouterr()


def status(root, monkeypatch, capsys, n="1"):
    capsys.readouterr()
    code = run(root, monkeypatch, "answer-status", JOB, n)
    out = capsys.readouterr()
    return code, (json.loads(out.out) if code == 0 else None), out


@pytest.fixture
def asked(root, monkeypatch, capsys):
    assert request(root, monkeypatch) == 0
    capsys.readouterr()
    return root


# ---- answer-request ---------------------------------------------------------------------------------------------------

def test_request_prints_the_number_and_the_next_one(root, monkeypatch, capsys):
    assert request(root, monkeypatch) == 0
    assert capsys.readouterr().out == "1\n"
    assert request(root, monkeypatch, "Another question") == 0
    assert capsys.readouterr().out == "2\n"
    stored = json.loads((answers_dir(root) / "request-1.json").read_text(encoding="utf-8"))
    assert set(stored) == {"question", "max_chars", "created"}
    assert stored["question"] == "Why this role?" and stored["max_chars"] == 600


def test_request_takes_the_lowest_free_number(root, monkeypatch, capsys):
    assert request(root, monkeypatch) == 0 and request(root, monkeypatch) == 0
    (answers_dir(root) / "request-1.json").unlink()
    capsys.readouterr()
    assert request(root, monkeypatch) == 0
    assert capsys.readouterr().out == "1\n"


def test_request_stores_one_line_cut_to_a_thousand_characters(root, monkeypatch):
    assert request(root, monkeypatch, "word " * 300 + "\n\nsecond   line") == 0
    question = json.loads((answers_dir(root) / "request-1.json").read_text(encoding="utf-8"))["question"]
    assert len(question) == 1000 and "\n" not in question and "  " not in question


def test_request_masks_money(root, monkeypatch):
    assert request(root, monkeypatch, "Is $250,000 fine?") == 0
    text = (answers_dir(root) / "request-1.json").read_text(encoding="utf-8")
    assert "[amount]" in text and "250" not in text


def test_request_takes_max_chars_within_bounds(root, monkeypatch, capsys):
    assert request(root, monkeypatch, "Why?", "--max-chars", "300") == 0
    assert json.loads((answers_dir(root) / "request-1.json").read_text(encoding="utf-8"))["max_chars"] == 300
    for bad in ("99", "2001", "x"):
        assert request(root, monkeypatch, "Why?", "--max-chars", bad) == 2


def test_request_refuses_a_job_that_is_not_open_for_answers_and_writes_nothing(root, monkeypatch, capsys):
    other = "2026-10-02-globex-director-platform"  # status skip, no jd.md
    assert run(root, monkeypatch, "answer-request", other, stdin="Why?") == 2
    assert not (job_dir(root, other) / "answers").exists()


def test_request_refuses_status_found_even_with_a_posting(root, monkeypatch):
    path = job_dir(root) / "job.md"
    path.write_text(path.read_text(encoding="utf-8").replace("status: applied", "status: found"), encoding="utf-8")
    assert request(root, monkeypatch) == 2
    assert not answers_dir(root).exists()


def test_request_refuses_a_job_with_no_posting_text(root, monkeypatch):
    (job_dir(root) / "jd.md").unlink()
    assert request(root, monkeypatch) == 2
    assert not answers_dir(root).exists()


def test_request_refuses_an_empty_question(root, monkeypatch):
    assert request(root, monkeypatch, "   \n") == 2
    assert not answers_dir(root).exists()


def test_request_refuses_a_question_withheld_as_a_whole_and_writes_nothing(root, monkeypatch, capsys):
    assert request(root, monkeypatch, f"Is {FIGURE} per year fine with you?") == 2
    shown = capsys.readouterr()
    assert FIGURE not in shown.out + shown.err and shown.out == ""
    assert not answers_dir(root).exists()  # no request file, so no number is burned and no run is billed
    assert request(root, monkeypatch, "Is $250,000 fine?") == 0  # money alone is only masked


def test_request_refuses_when_all_ninety_nine_numbers_are_used(root, monkeypatch):
    answers_dir(root).mkdir()
    for n in range(1, 100):
        (answers_dir(root) / f"request-{n}.json").write_text("{}", encoding="utf-8")
    assert request(root, monkeypatch) == 2


@pytest.mark.parametrize("job", ["../x", "2026-10-01-acme-ai-vp-engineering\n", "nope", "2026-10-09-no-such-job"])
def test_request_takes_only_a_job_id_of_a_job_that_exists(root, monkeypatch, job):
    assert run(root, monkeypatch, "answer-request", job, stdin="Why?") == 2


# ---- answer-guard -----------------------------------------------------------------------------------------------------

def test_a_draft_whose_claims_quote_the_fact_sheet_is_clean(asked, monkeypatch, capsys):
    write_draft(asked)
    code, out = guard(asked, monkeypatch, capsys)
    assert code == 0 and out.out == "guard: clean\n"


def test_a_source_that_is_not_a_fact_sheet_quote_is_flagged_with_its_claim_index(asked, monkeypatch, capsys):
    write_draft(asked, claims=f"- claim: Built a team of 12\n  source: {GOOD_SOURCE}\n- claim: Sold a company\n  source: sold the company for a lot\n")
    code, out = guard(asked, monkeypatch, capsys)
    assert code == 1 and out.out.splitlines() == ["source-not-verbatim: claim 2"]  # counted from 1, as the command file says


def test_a_short_source_is_flagged(asked, monkeypatch, capsys):
    write_draft(asked, claims="- claim: Built a team\n  source: team to\n")
    code, out = guard(asked, monkeypatch, capsys)
    assert code == 1 and "source-too-short: claim 1" in out.out.splitlines()


def test_a_number_that_no_source_holds_is_flagged(asked, monkeypatch, capsys):
    write_draft(asked, text="Grew the team to 400")
    code, out = guard(asked, monkeypatch, capsys)
    assert code == 1 and any(line.startswith("number-not-in-source") for line in out.out.splitlines())


def test_a_draft_over_the_length_is_flagged(asked, monkeypatch, capsys):
    write_draft(asked, text="I built a team to 12 people. " * 24)  # 696 characters, max_chars is 600
    code, out = guard(asked, monkeypatch, capsys)
    assert code == 1 and out.out.splitlines() == ["too-long"]


@pytest.mark.parametrize("text", ["He led the team to 12", "Her work on built team to 12", "Led by Him to 12", "SHE built team to 12"])
def test_a_gendered_pronoun_is_flagged(asked, monkeypatch, capsys, text):
    write_draft(asked, text=text)
    code, out = guard(asked, monkeypatch, capsys)
    assert code == 1 and "pronoun" in out.out.splitlines()


def test_a_word_that_only_contains_a_pronoun_is_not_flagged(asked, monkeypatch, capsys):
    write_draft(asked, text="I built team to 12 with the help of the other headcount, sheer effort and a hero mindset.")
    code, out = guard(asked, monkeypatch, capsys)
    assert "pronoun" not in out.out


def test_money_not_in_the_fact_sheet_is_flagged_by_kind(asked, monkeypatch, capsys):
    write_draft(asked, text="I saved $9,876 and built team to 12")
    code, out = guard(asked, monkeypatch, capsys)
    assert code == 1 and "money" in out.out.splitlines() and "9,876" not in out.out


def test_an_empty_draft_and_a_missing_one_are_flagged(asked, monkeypatch, capsys):
    write_draft(asked, text="   \n")
    code, out = guard(asked, monkeypatch, capsys)
    assert code == 1 and "empty" in out.out.splitlines()
    (answers_dir(asked) / "draft-1.md").unlink()
    code, out = guard(asked, monkeypatch, capsys)
    assert code == 1 and "empty" in out.out.splitlines()


def test_missing_and_malformed_claims_are_flagged(asked, monkeypatch, capsys):
    write_draft(asked, claims=None)
    code, out = guard(asked, monkeypatch, capsys)
    assert "claims-missing" in out.out.splitlines()
    for claims in ("[]", "- just text\n", "- claim: x\n", "not: a list\n", "- {claim: 1, source: 2}\n", "[unclosed"):
        write_draft(asked, claims=claims)
        code, out = guard(asked, monkeypatch, capsys)
        assert code == 1 and set(out.out.splitlines()) & {"claims-invalid", "claims-missing"}, claims


def test_the_guard_prints_rule_names_and_never_a_word_of_the_draft(asked, monkeypatch, capsys):
    text = "Zanzibar mentor he said about built team to 12 and 9999 and $77,000 plus Quokka"
    write_draft(asked, text=text, claims="- claim: Zanzibar\n  source: Zanzibar quokka phrase here\n")
    code, out = guard(asked, monkeypatch, capsys)
    assert code == 1
    shown = (out.out + out.err).lower()
    for word in text.lower().split() + ["quokka", "phrase"]:
        if word.isalpha() and len(word) > 3 and word not in {"built", "team", "plus"}:
            assert word not in shown, word
    assert "9999" not in shown and "77,000" not in shown


def test_the_guard_says_nothing_about_the_comp_figure(asked, monkeypatch, capsys):
    clean_code, clean = guard(asked, monkeypatch, capsys)
    write_draft(asked, text=f"I built a team to 12 and want {FIGURE} a year")
    code, out = guard(asked, monkeypatch, capsys)
    assert FIGURE not in out.out + out.err
    assert "comp" not in out.out.replace("comp-term", "")  # no rule names the comp scan
    assert (answers_dir(asked) / "draft-1.md").exists()  # and the guard deletes nothing


@pytest.mark.parametrize("n", ["0", "100", "1; rm", "01", "x", ""])
def test_a_bad_answer_number_is_exit_2(root, monkeypatch, capsys, n):
    for command in ("answer-guard", "answer-status", "answer-edit"):
        assert run(root, monkeypatch, command, JOB, n, stdin="text") == 2


def test_a_job_that_does_not_exist_or_an_unmade_request_is_exit_2(asked, monkeypatch):
    assert run(asked, monkeypatch, "answer-guard", JOB, "2") == 2
    assert run(asked, monkeypatch, "answer-guard", "2026-10-09-no-such-job", "1") == 2


# ---- answer-status ----------------------------------------------------------------------------------------------------

def test_a_clean_draft_is_ready_with_its_text(asked, monkeypatch, capsys):
    write_draft(asked)
    code, data, _ = status(asked, monkeypatch, capsys)
    assert code == 0
    assert data == {"state": "ready", "findings": [], "text": GOOD_DRAFT, "max_chars": 600, "own": False}


def test_findings_make_it_needs_edits_and_keep_the_text(asked, monkeypatch, capsys):
    write_draft(asked, claims="- claim: x\n  source: built team to 12 and then some\n")
    code, data, _ = status(asked, monkeypatch, capsys)
    assert data["state"] == "needs-edits" and data["text"] == GOOD_DRAFT
    assert data["findings"] == [{"rule": "source-not-verbatim", "claims": [0]}]


def test_a_request_with_no_draft_is_none(asked, monkeypatch, capsys):
    code, data, _ = status(asked, monkeypatch, capsys)
    assert code == 0 and data == {"state": "none", "findings": [], "text": None, "max_chars": 600, "own": False}
    assert "none" not in answers.ANSWER_STATES


def test_the_states_and_rules_are_the_contract(root):
    assert answers.ANSWER_STATES == ("queued", "running", "ready", "needs-edits", "held", "failed", "cancelled")
    assert answers.ANSWER_RULES == ("claims-missing", "claims-invalid", "source-not-verbatim", "source-too-short", "number-not-in-source",
                                    "too-long", "empty", "money", "comp-term", "grievance-term", "confidential-term", "pronoun")
    assert answers.ANSWER_JOB_STATUSES == ("pursue", "tailored", "applied", "screen", "interview")


def test_a_comp_hit_holds_the_draft_and_deletes_both_files(asked, monkeypatch, capsys):
    write_draft(asked, text=f"I built a team to 12 and want {FIGURE} a year")
    code, data, out = status(asked, monkeypatch, capsys)
    assert code == 0
    assert data == {"state": "held", "findings": [], "text": None, "max_chars": 600, "own": False}
    assert FIGURE not in out.out + out.err
    assert not (answers_dir(asked) / "draft-1.md").exists() and not (answers_dir(asked) / "draft-1.claims.yaml").exists()
    assert (answers_dir(asked) / "request-1.json").exists()


def test_a_comp_figure_in_the_claims_file_holds_too(asked, monkeypatch, capsys):
    write_draft(asked, claims=GOOD_CLAIMS + f"- claim: pay\n  source: {FIGURE}\n")
    code, data, _ = status(asked, monkeypatch, capsys)
    assert data["state"] == "held" and not (answers_dir(asked) / "draft-1.md").exists()


def test_a_comp_figure_split_across_markup_is_held(asked, monkeypatch, capsys):
    write_draft(asked, text="I built a team to 12 and want 739<b></b>1846 a year")
    code, data, _ = status(asked, monkeypatch, capsys)
    assert data["state"] == "held"


def test_a_comp_scan_that_cannot_run_is_exit_2_and_deletes_nothing(asked, monkeypatch, capsys, private_answers_file):
    write_draft(asked)
    private_answers_file(None).unlink()  # no private answers file: the scan cannot say where the figure is
    code, data, out = status(asked, monkeypatch, capsys)
    assert code == 2 and data is None
    assert out.out == "" and out.err.strip() == "error: " + answers.COMP_SCAN_UNAVAILABLE
    assert (answers_dir(asked) / "draft-1.md").exists() and (answers_dir(asked) / "draft-1.claims.yaml").exists()
    assert GOOD_DRAFT not in out.out + out.err


@pytest.mark.parametrize("break_bank", ["missing", "unreadable"])
def test_a_missing_or_unreadable_bank_is_exit_2_for_status_and_edit(asked, monkeypatch, capsys, break_bank):
    write_draft(asked)
    bank = asked / "profile" / "answer-bank.yaml"
    if break_bank == "missing":
        bank.unlink()
    else:
        bank.write_text("entries: [unclosed\n", encoding="utf-8")
    code, data, out = status(asked, monkeypatch, capsys)
    assert code == 2 and out.out == "" and out.err.strip() == "error: " + answers.COMP_SCAN_UNAVAILABLE
    capsys.readouterr()
    assert run(asked, monkeypatch, "answer-edit", JOB, "1", stdin="Fresh text built team to 12") == 2
    err = capsys.readouterr()
    assert err.out == "" and err.err.strip() == "error: " + answers.COMP_SCAN_UNAVAILABLE
    assert (answers_dir(asked) / "draft-1.claims.yaml").exists()
    assert (answers_dir(asked) / "draft-1.md").read_text(encoding="utf-8") == GOOD_DRAFT  # the edit was not written


def test_an_edit_whose_comp_scan_cannot_run_writes_nothing(asked, monkeypatch, capsys, private_answers_file):
    write_draft(asked)
    private_answers_file(None).unlink()
    capsys.readouterr()
    assert run(asked, monkeypatch, "answer-edit", JOB, "1", stdin="Fresh text built team to 12") == 2
    err = capsys.readouterr()
    assert err.out == "" and err.err.strip() == "error: " + answers.COMP_SCAN_UNAVAILABLE
    assert (answers_dir(asked) / "draft-1.md").read_text(encoding="utf-8") == GOOD_DRAFT
    assert not list(answers_dir(asked).glob("*.origin")) and not list(answers_dir(asked).glob(".*.tmp"))


def test_the_guard_still_works_when_the_comp_scan_cannot_run(asked, monkeypatch, capsys, private_answers_file):
    write_draft(asked)
    private_answers_file(None).unlink()
    code, out = guard(asked, monkeypatch, capsys)
    assert code == 0 and out.out == "guard: clean\n"


# ---- answer-edit ------------------------------------------------------------------------------------------------------

def test_an_edit_turns_needs_edits_into_ready(asked, monkeypatch, capsys):
    write_draft(asked, text="Grew the team to 400")
    assert status(asked, monkeypatch, capsys)[1]["state"] == "needs-edits"
    capsys.readouterr()
    assert run(asked, monkeypatch, "answer-edit", JOB, "1", stdin=GOOD_DRAFT + "\n") == 0
    data = json.loads(capsys.readouterr().out)
    assert data["state"] == "ready" and data["text"].strip() == GOOD_DRAFT and data["own"] is True
    assert user_text(asked).strip() == GOOD_DRAFT  # the applicant's text is its own file; the run's draft is untouched
    assert (answers_dir(asked) / "draft-1.md").read_text(encoding="utf-8") == "Grew the team to 400"


def test_an_edit_with_the_comp_figure_is_held(asked, monkeypatch, capsys):
    write_draft(asked)
    assert run(asked, monkeypatch, "answer-edit", JOB, "1", stdin=f"I want {FIGURE}") == 0
    data = json.loads(capsys.readouterr().out)
    assert data["state"] == "held" and data["text"] is None
    assert not (answers_dir(asked) / "draft-1.md").exists()


@pytest.mark.parametrize("text", ["", "   \n", "x" * 4001])
def test_an_edit_must_be_one_to_four_thousand_characters(asked, monkeypatch, text):
    write_draft(asked)
    assert run(asked, monkeypatch, "answer-edit", JOB, "1", stdin=text) == 2
    assert (answers_dir(asked) / "draft-1.md").read_text(encoding="utf-8") == GOOD_DRAFT


def test_an_edit_without_a_request_is_exit_2(root, monkeypatch):
    assert run(root, monkeypatch, "answer-edit", JOB, "1", stdin="text") == 2
    assert not answers_dir(root).exists()


def edit(root, monkeypatch, capsys, text):
    capsys.readouterr()
    assert run(root, monkeypatch, "answer-edit", JOB, "1", stdin=text) == 0
    return json.loads(capsys.readouterr().out)


def test_an_edit_that_adds_a_new_number_is_ready_because_the_claims_rules_do_not_apply_to_it(asked, monkeypatch, capsys):
    write_draft(asked, text="Grew the team to 400")  # a run's draft: the number is in no source
    assert status(asked, monkeypatch, capsys)[1]["state"] == "needs-edits"
    data = edit(asked, monkeypatch, capsys, "After 15 years I built a team to 12 people.")
    assert data["state"] == "ready" and data["findings"] == []
    code, again, _ = status(asked, monkeypatch, capsys)  # and a later poll agrees: the edit is remembered
    assert again["state"] == "ready"


def test_an_edit_needs_no_claims_file_and_a_bad_one_is_ignored(asked, monkeypatch, capsys):
    write_draft(asked, claims="- claim: x\n  source: not in the fact sheet at all\n")
    assert status(asked, monkeypatch, capsys)[1]["state"] == "needs-edits"
    assert edit(asked, monkeypatch, capsys, "My own words, 15 years in.")["state"] == "ready"
    (answers_dir(asked) / "draft-1.claims.yaml").unlink()
    assert status(asked, monkeypatch, capsys)[1]["state"] == "ready"


@pytest.mark.parametrize("text,rule", [("He built a team of fifty.", "pronoun"), ("I saved $9,876 for them.", "money"), ("word " * 130, "too-long")])
def test_an_edit_is_still_held_to_the_guard_pronoun_and_length_rules(asked, monkeypatch, capsys, text, rule):
    write_draft(asked)
    data = edit(asked, monkeypatch, capsys, text)
    assert data["state"] == "needs-edits" and rule in {finding["rule"] for finding in data["findings"]}


RUN_TEXT = "Grew the team to 400"  # a run's draft: the number is in no source
USER_FILE = "draft-1.user.md"


def names(root):
    return sorted(path.name for path in answers_dir(root).iterdir())


def user_text(root):
    return (answers_dir(root) / USER_FILE).read_text(encoding="utf-8")


def rules(data):
    return {finding["rule"] for finding in data["findings"]}


def test_an_edit_that_changes_nothing_leaves_a_needs_edits_draft_needs_edits_and_writes_nothing(asked, monkeypatch, capsys):
    write_draft(asked, text=RUN_TEXT)
    data = edit(asked, monkeypatch, capsys, RUN_TEXT)
    assert data["state"] == "needs-edits" and "number-not-in-source" in rules(data) and data["own"] is False
    assert USER_FILE not in names(asked)
    assert status(asked, monkeypatch, capsys)[1]["state"] == "needs-edits"


@pytest.mark.parametrize("text", ["  Grew the team to 400 \n", "Grew the  team to 400", "Grew\tthe\nteam to 400"])
def test_an_edit_that_only_changes_whitespace_changes_nothing(asked, monkeypatch, capsys, text):
    write_draft(asked, text=RUN_TEXT)
    data = edit(asked, monkeypatch, capsys, text)
    assert data["state"] == "needs-edits" and data["own"] is False
    assert USER_FILE not in names(asked)
    assert (answers_dir(asked) / "draft-1.md").read_text(encoding="utf-8") == RUN_TEXT


ZERO_WIDTH = [chr(code) for code in (0x200B, 0x200C, 0x200D, 0x2060, 0xFEFF)]  # the characters the comparison drops, written as code points so they are visible in review


@pytest.mark.parametrize("zero_width", ZERO_WIDTH)
@pytest.mark.parametrize("pattern", ["Grew the {z} team to 400", "Grew the{z} team to 400", "Grew the {z}team to 400", "{z}Grew the team to 400{z}", "Grew the  {z}\t{z} team to 400"])
def test_a_zero_width_character_next_to_whitespace_is_no_change(asked, monkeypatch, capsys, zero_width, pattern):
    write_draft(asked, text=RUN_TEXT)
    data = edit(asked, monkeypatch, capsys, pattern.format(z=zero_width))
    assert data["state"] == "needs-edits" and data["own"] is False and "number-not-in-source" in rules(data)
    assert USER_FILE not in names(asked) and data["text"] == RUN_TEXT


@pytest.mark.parametrize("zero_width", ZERO_WIDTH)
def test_a_zero_width_character_inside_a_word_is_the_applicants_change(asked, monkeypatch, capsys, zero_width):
    write_draft(asked, text=RUN_TEXT)
    data = edit(asked, monkeypatch, capsys, f"Grew the{zero_width}team to 400")  # "theteam" once the invisible character is gone: not Claude's text
    assert data["state"] == "ready" and data["own"] is True
    assert USER_FILE in names(asked)


OTHER_INVISIBLE = [chr(code) for code in (0x00AD, 0x180E, 0x2061, 0x206F, 0xFE00, 0xFE0F, 0x115F, 0x1160, 0x3164, 0xFFA0, 0xE0001, 0xE0100)]  # soft hyphen, format (Cf) characters, variation selectors, Hangul fillers, tags


@pytest.mark.parametrize("invisible", OTHER_INVISIBLE)
@pytest.mark.parametrize("pattern", ["Grew the {z} team to 400", "Grew the te{z}am to 400", "{z}Grew the team to 400{z}"])
def test_any_invisible_character_is_no_change(asked, monkeypatch, capsys, invisible, pattern):
    write_draft(asked, text=RUN_TEXT)
    data = edit(asked, monkeypatch, capsys, pattern.format(z=invisible))
    assert data["state"] == "needs-edits" and data["own"] is False and USER_FILE not in names(asked)


def test_a_compatibility_form_of_the_same_letters_is_no_change(asked, monkeypatch, capsys):
    write_draft(asked, text=RUN_TEXT)
    data = edit(asked, monkeypatch, capsys, "Grew the ｔｅａｍ to 400")  # fullwidth "team"
    assert data["state"] == "needs-edits" and data["own"] is False and USER_FILE not in names(asked)


def test_the_run_text_is_judged_after_the_same_normalisation(asked, monkeypatch, capsys):
    write_draft(asked, text=f"Grew the{ZERO_WIDTH[0]} team{ZERO_WIDTH[4]} to 400")  # the run's own text holds invisible characters
    data = edit(asked, monkeypatch, capsys, RUN_TEXT)
    assert data["state"] == "needs-edits" and data["own"] is False and USER_FILE not in names(asked)


def test_an_edit_that_really_changes_the_text_is_ready_and_own_and_lives_in_its_own_file(asked, monkeypatch, capsys):
    write_draft(asked, text=RUN_TEXT)
    data = edit(asked, monkeypatch, capsys, "Grew the team to 400, over 15 years.")
    assert data["state"] == "ready" and data["own"] is True and data["text"] == "Grew the team to 400, over 15 years."
    assert user_text(asked) == "Grew the team to 400, over 15 years."
    assert (answers_dir(asked) / "draft-1.md").read_text(encoding="utf-8") == RUN_TEXT  # Claude's text is untouched
    assert not list(answers_dir(asked).glob("*.origin")) and not list(answers_dir(asked).glob("*.edited"))


def test_answer_status_answers_own_false_for_claudes_text_and_for_every_other_state(asked, monkeypatch, capsys):
    assert status(asked, monkeypatch, capsys)[1]["own"] is False  # none
    write_draft(asked)
    assert status(asked, monkeypatch, capsys)[1]["own"] is False  # ready
    write_draft(asked, text=RUN_TEXT)
    assert status(asked, monkeypatch, capsys)[1]["own"] is False  # needs-edits
    write_draft(asked, text=f"I want {FIGURE}")
    data = status(asked, monkeypatch, capsys)[1]
    assert data["state"] == "held" and data["own"] is False


def test_reverting_an_edit_to_the_run_text_deletes_the_applicants_file_and_brings_every_rule_back(asked, monkeypatch, capsys):
    write_draft(asked, text=RUN_TEXT)
    assert edit(asked, monkeypatch, capsys, RUN_TEXT + ".")["own"] is True
    data = edit(asked, monkeypatch, capsys, RUN_TEXT)
    assert data["state"] == "needs-edits" and "number-not-in-source" in rules(data) and data["own"] is False
    assert USER_FILE not in names(asked)
    assert status(asked, monkeypatch, capsys)[1]["state"] == "needs-edits"


def test_reverting_with_only_whitespace_different_from_the_run_text_brings_every_rule_back(asked, monkeypatch, capsys):
    write_draft(asked, text=RUN_TEXT)
    assert edit(asked, monkeypatch, capsys, RUN_TEXT + ".")["state"] == "ready"
    data = edit(asked, monkeypatch, capsys, "Grew  the team\nto 400 ")
    assert data["state"] == "needs-edits" and data["own"] is False and USER_FILE not in names(asked)
    assert status(asked, monkeypatch, capsys)[1]["state"] == "needs-edits"


def test_a_second_real_edit_replaces_the_applicants_file_and_stays_ready(asked, monkeypatch, capsys):
    write_draft(asked, text=RUN_TEXT)
    edit(asked, monkeypatch, capsys, RUN_TEXT + ".")
    data = edit(asked, monkeypatch, capsys, "My own words, 15 years in.")
    assert data["state"] == "ready" and data["own"] is True and user_text(asked) == "My own words, 15 years in."
    assert (answers_dir(asked) / "draft-1.md").read_text(encoding="utf-8") == RUN_TEXT


def test_the_applicant_can_write_an_answer_when_the_run_left_no_draft(asked, monkeypatch, capsys):
    data = edit(asked, monkeypatch, capsys, "My own words, 15 years in.")
    assert data["state"] == "ready" and data["own"] is True
    assert "draft-1.md" not in names(asked) and user_text(asked) == "My own words, 15 years in."


def test_a_run_that_writes_its_draft_after_the_applicants_text_never_shows_its_own_text_as_the_applicants(asked, monkeypatch, capsys):
    edit(asked, monkeypatch, capsys, "My own words, 15 years in.")
    write_draft(asked, text=RUN_TEXT)  # the run (an orphan, or the window before the manager knew of it) writes Claude's text afterwards
    data = status(asked, monkeypatch, capsys)[1]
    assert data["text"] == "My own words, 15 years in." and data["own"] is True and data["state"] == "ready"
    assert RUN_TEXT not in json.dumps(data)


def test_a_run_that_rewrites_its_draft_after_an_edit_cannot_make_its_text_the_applicants(asked, monkeypatch, capsys):
    write_draft(asked, text="First run text 12")
    edit(asked, monkeypatch, capsys, "My own words, 15 years in.")
    write_draft(asked, text=RUN_TEXT)
    assert status(asked, monkeypatch, capsys)[1]["text"] == "My own words, 15 years in."
    (answers_dir(asked) / USER_FILE).unlink()  # and with the applicant's file gone, Claude's text meets every rule
    data = status(asked, monkeypatch, capsys)[1]
    assert data["text"] == RUN_TEXT and data["own"] is False and data["state"] == "needs-edits"


def test_a_run_that_writes_the_applicants_own_words_gets_every_rule(asked, monkeypatch, capsys):
    write_draft(asked, text="First run text 12")
    edit(asked, monkeypatch, capsys, "My own words, 15 years in.")
    write_draft(asked, text="My own  words, 15 years in.")  # the run happens to write the same words: it is Claude's text, not the applicant's
    data = status(asked, monkeypatch, capsys)[1]
    assert data["own"] is False and data["state"] == "needs-edits" and "number-not-in-source" in rules(data)


def test_the_runs_check_judges_claudes_draft_only_and_ignores_the_applicants_file(asked, monkeypatch, capsys):
    write_draft(asked, text=RUN_TEXT)
    edit(asked, monkeypatch, capsys, "My own words, 15 years in.")
    code, out = guard(asked, monkeypatch, capsys)
    assert code == 1 and "number-not-in-source" in out.out


def test_a_leftover_edited_or_origin_marker_from_before_is_ignored(asked, monkeypatch, capsys):
    write_draft(asked, text=RUN_TEXT)
    (answers_dir(asked) / "draft-1.edited").write_text(hashlib.sha256(RUN_TEXT.encode("utf-8")).hexdigest() + "\n", encoding="utf-8")
    (answers_dir(asked) / "draft-1.origin").write_text("0" * 64 + "\n", encoding="utf-8")
    data = status(asked, monkeypatch, capsys)[1]
    assert data["state"] == "needs-edits" and data["own"] is False
    edit(asked, monkeypatch, capsys, "My own words, 15 years in.")
    assert (answers_dir(asked) / "draft-1.origin").read_text(encoding="utf-8") == "0" * 64 + "\n"  # not read, not written


def test_saving_the_same_text_again_after_a_real_edit_keeps_it_ready(asked, monkeypatch, capsys):
    write_draft(asked, text="Grew the team to 400")
    assert edit(asked, monkeypatch, capsys, "My own words, 15 years in.")["state"] == "ready"
    data = edit(asked, monkeypatch, capsys, "My own  words, 15 years in.\n")
    assert data["state"] == "ready" and data["own"] is True


def test_an_empty_applicants_file_is_ignored(asked, monkeypatch, capsys):
    write_draft(asked, text=RUN_TEXT)
    (answers_dir(asked) / USER_FILE).write_text(f" \n{ZERO_WIDTH[0]}{ZERO_WIDTH[4]} ", encoding="utf-8")
    data = status(asked, monkeypatch, capsys)[1]
    assert data["own"] is False and data["text"] == RUN_TEXT
    (answers_dir(asked) / "draft-1.md").unlink()
    assert status(asked, monkeypatch, capsys)[1]["state"] == "none"


def test_an_applicants_file_with_the_comp_figure_is_held_and_everything_is_deleted(asked, monkeypatch, capsys):
    write_draft(asked, text=RUN_TEXT)
    (answers_dir(asked) / USER_FILE).write_text(f"I want {FIGURE}", encoding="utf-8")
    data = status(asked, monkeypatch, capsys)[1]
    assert data == {"state": "held", "findings": [], "text": None, "max_chars": 600, "own": False}
    assert names(asked) == ["request-1.json"]


def test_an_applicants_file_that_is_a_symbolic_link_is_not_read_and_not_written_through(asked, monkeypatch, capsys, tmp_path):
    outside = tmp_path / "outside.txt"
    outside.write_text("Text from elsewhere, 15 years.", encoding="utf-8")
    write_draft(asked, text=RUN_TEXT)
    (answers_dir(asked) / USER_FILE).symlink_to(outside)
    data = status(asked, monkeypatch, capsys)[1]
    assert data["own"] is False and data["text"] == RUN_TEXT
    data = edit(asked, monkeypatch, capsys, "My own words, 15 years in.")
    assert data["own"] is True and outside.read_text(encoding="utf-8") == "Text from elsewhere, 15 years."
    assert not (answers_dir(asked) / USER_FILE).is_symlink()


def test_a_stale_applicants_file_does_not_apply_to_a_new_request_that_reuses_the_number(asked, monkeypatch, capsys):
    write_draft(asked, text="Grew the team to 400")
    assert edit(asked, monkeypatch, capsys, "My own words, 15 years in.")["state"] == "ready"
    (answers_dir(asked) / "request-1.json").unlink()  # a clean-up or a restore that took the request and left the rest
    (answers_dir(asked) / "draft-1.edited").write_text("0" * 64 + "\n", encoding="utf-8")  # and markers of the old kinds
    (answers_dir(asked) / "draft-1.origin").write_text("0" * 64 + "\n", encoding="utf-8")
    capsys.readouterr()
    assert request(asked, monkeypatch) == 0 and capsys.readouterr().out == "1\n"
    assert names(asked) == ["request-1.json"]
    write_draft(asked, text="My own words, 15 years in.", claims=None)  # the run leaves exactly the old text
    data = status(asked, monkeypatch, capsys)[1]
    assert data["state"] == "needs-edits" and data["own"] is False


def test_a_stale_applicants_file_is_cleared_before_the_new_request_is_linked(asked, monkeypatch, capsys):
    write_draft(asked, text="Grew the team to 400")
    edit(asked, monkeypatch, capsys, "My own words, 15 years in.")
    (answers_dir(asked) / "request-1.json").unlink()
    seen = []
    real_link = answers.os.link

    def link(src, dst, *args, **kwargs):
        seen.append(sorted(path.name for path in answers_dir(asked).iterdir() if not path.name.startswith(".")))
        return real_link(src, dst, *args, **kwargs)

    monkeypatch.setattr(answers.os, "link", link)
    assert request(asked, monkeypatch) == 0
    assert seen == [[]]  # nothing of the old request stood beside the new request file at the moment it appeared


def test_a_comp_hit_in_an_edit_deletes_the_applicants_file_too(asked, monkeypatch, capsys):
    write_draft(asked)
    edit(asked, monkeypatch, capsys, "I built 15 years of things.")
    assert USER_FILE in names(asked)
    assert edit(asked, monkeypatch, capsys, f"I want {FIGURE}")["state"] == "held"
    assert names(asked) == ["request-1.json"]


def test_status_edit_and_guard_refuse_an_answers_folder_that_is_a_symbolic_link(asked, monkeypatch, capsys, tmp_path):
    write_draft(asked)
    outside = tmp_path / "elsewhere"
    shutil.move(str(answers_dir(asked)), str(outside))
    answers_dir(asked).symlink_to(outside, target_is_directory=True)
    before = {path.name: path.read_text(encoding="utf-8") for path in outside.iterdir()}
    capsys.readouterr()
    for command in ("answer-guard", "answer-status", "answer-edit"):
        assert run(asked, monkeypatch, command, JOB, "1", stdin="text built team to 12") == 2, command
    assert {path.name: path.read_text(encoding="utf-8") for path in outside.iterdir()} == before
    assert FIGURE not in capsys.readouterr().out


def test_an_edit_does_not_follow_a_symbolic_link(asked, monkeypatch, tmp_path):
    outside = tmp_path / "outside.txt"
    outside.write_text("keep", encoding="utf-8")
    (answers_dir(asked) / "draft-1.md").symlink_to(outside)
    run(asked, monkeypatch, "answer-edit", JOB, "1", stdin="text built team to 12")
    assert outside.read_text(encoding="utf-8") == "keep"
