"""`jf form-plan edit`, `resolve` and `clear`: the applicant's answers, draft edits, approvals and conflict choices; the executable plan; cleanup.

`edit` comp-scans the text first, stores it in `user.json` (answers, approvals, choices) or `draft-<k>.user.md` (a draft edit, judged by the
answers own-text rule) and prints `plan_status`. `resolve` prints the plan the panel types on Fill (bank values from `jf`, never a comp value).
"""
import io
import json
import os
import shutil

import pytest

from jobfinder import answers, apply_record, cli, formplan_user, validate
from tests.test_apply_record import fields_doc, job_dir, record, run  # noqa: F401  (fixtures and helper)
from tests.test_answers import GOOD_DRAFT
from tests.test_formplan_check import REASON, change, clean_rows, folder, make_request, planned, row, write_draft, write_plan  # noqa: F401  (planned is a fixture)
from tests.test_formplan_request import BANK, COMBO_VALUE, FIGURE, JOB, LITERAL, add_entry, field, root  # noqa: F401  (fixture)

JOB_FOLDER = lambda root: root / "tracker" / "jobs" / JOB  # noqa: E731
RESUME = "Jordan-Example-Resume-AcmeAI.pdf"  # the fixture job already holds this file
NO_USER = {"answers": {}, "approvals": {}, "choices": {}}


def feed(monkeypatch, body):
    monkeypatch.setattr("sys.stdin", io.StringIO(body if isinstance(body, str) else json.dumps(body)))


def edit(root, monkeypatch, capsys, body, n="1"):  # noqa: F811
    feed(monkeypatch, body)
    capsys.readouterr()
    code = cli.main(["--root", str(root), "form-plan", "edit", JOB, n])
    out = capsys.readouterr()
    return code, (json.loads(out.out) if out.out.strip() else None), out


def resolve(root, capsys, n="1"):  # noqa: F811
    capsys.readouterr()
    code = cli.main(["--root", str(root), "form-plan", "resolve", JOB, n])
    out = capsys.readouterr()
    return code, (json.loads(out.out) if out.out.strip() else None), out


def rows_by_id(data):
    return {item["id"]: item for item in data["rows"]}


def user_json(root, n=1):  # noqa: F811
    return json.loads((folder(root, n) / "user.json").read_text(encoding="utf-8"))


def answer(root, monkeypatch, capsys, ident="f6", text="The Boston office"):  # noqa: F811
    assert edit(root, monkeypatch, capsys, {"kind": "answer", "id": ident, "text": text})[0] == 0


def approve(root, monkeypatch, capsys, ident="f2", value=True):  # noqa: F811
    assert edit(root, monkeypatch, capsys, {"kind": "approve", "id": ident, "value": value})[0] == 0


# ---- edit ------------------------------------------------------------------------------------------------------------------

def left_files(root):  # noqa: F811
    return sorted(path.name for path in folder(root).iterdir() if not path.name.startswith("."))


def test_edit_comp_text_holds_and_deletes_plan_drafts_and_user_files(planned, monkeypatch, capsys):
    answer(planned, monkeypatch, capsys)  # an earlier answer and a draft edit exist: they go too
    assert edit(planned, monkeypatch, capsys, {"kind": "draft", "id": "f2", "text": "I built a team to 12 people. Happy to talk."})[0] == 0
    assert {"user.json", "draft-1.user.md", "plan.json", "draft-1.md"} <= set(left_files(planned))
    code, data, out = edit(planned, monkeypatch, capsys, {"kind": "answer", "id": "f6", "text": f"I want {FIGURE} a year"})
    assert code == 0 and data == {"state": "held", "rows": [], "findings": [], "drafts": {}, "user": NO_USER} and out.err == ""
    assert FIGURE not in out.out + out.err
    assert left_files(planned) == ["bank-index.json", "hint.json", "options.json", "request.json"]  # plan, drafts and user files are gone, and the figure was never written


def test_a_draft_hit_looks_exactly_like_an_answer_hit(planned, monkeypatch, capsys):
    answer_hit = edit(planned, monkeypatch, capsys, {"kind": "answer", "id": "f6", "text": f"about {FIGURE}"})
    left_after_answer = left_files(planned)
    planned_again = planned  # rebuild the plan and hit it with a draft edit
    write_plan(planned_again, clean_rows())
    write_draft(planned_again, 1)
    draft_hit = edit(planned_again, monkeypatch, capsys, {"kind": "draft", "id": "f2", "text": f"I built a team to 12 and want {FIGURE}"})
    assert answer_hit[0] == draft_hit[0] == 0 and answer_hit[1] == draft_hit[1]
    assert answer_hit[2].out == draft_hit[2].out and answer_hit[2].err == draft_hit[2].err == ""
    assert left_files(planned_again) == left_after_answer


def test_a_second_guess_after_a_hit_cannot_reuse_the_plan(planned, monkeypatch, capsys):
    assert edit(planned, monkeypatch, capsys, {"kind": "answer", "id": "f6", "text": FIGURE})[1]["state"] == "held"
    code, data, out = edit(planned, monkeypatch, capsys, {"kind": "answer", "id": "f6", "text": "150000"})
    assert code == 2 and out.out == ""  # no plan.json left: a miss no longer looks different from a hit
    assert not (folder(planned) / "user.json").exists()


def test_edit_comp_scan_unavailable_writes_nothing(planned, monkeypatch, capsys, private_answers_file):
    private_answers_file(None).unlink()
    code, data, out = edit(planned, monkeypatch, capsys, {"kind": "answer", "id": "f6", "text": "Boston"})
    assert code == 2 and out.out == "" and not (folder(planned) / "user.json").exists()


def test_edit_answer_stored(planned, monkeypatch, capsys):
    code, data, out = edit(planned, monkeypatch, capsys, {"kind": "answer", "id": "f6", "text": "The Boston office"})
    assert code == 0 and data["state"] == "ready" and out.err == ""
    assert user_json(planned) == {"answers": {"f6": "The Boston office"}, "approvals": {}, "choices": {}}
    answer(planned, monkeypatch, capsys, "f6", "Remote, mostly")  # a later answer replaces the earlier one
    assert user_json(planned)["answers"] == {"f6": "Remote, mostly"}


def test_status_carries_the_applicants_stored_answers_approvals_and_choices(planned, monkeypatch, capsys):
    write_plan(planned, conflict_rows())
    assert edit(planned, monkeypatch, capsys, {"kind": "answer", "id": "f6", "text": "The Boston office"})[1]["user"] == {**NO_USER, "answers": {"f6": "The Boston office"}}
    approve(planned, monkeypatch, capsys, "f2", True)
    code, data, out = edit(planned, monkeypatch, capsys, {"kind": "choice", "id": "f3", "value": "claude"})
    assert data["user"] == {"answers": {"f6": "The Boston office"}, "approvals": {"f2": True}, "choices": {"f3": "claude"}}
    capsys.readouterr()
    assert cli.main(["--root", str(planned), "form-plan", "status", JOB, "1"]) == 0
    assert json.loads(capsys.readouterr().out)["user"] == data["user"]  # a poll restores what the panel stored


def test_status_user_is_empty_when_nothing_was_stored(planned, capsys):
    capsys.readouterr()
    assert cli.main(["--root", str(planned), "form-plan", "status", JOB, "1"]) == 0
    assert json.loads(capsys.readouterr().out)["user"] == NO_USER


def test_edit_approve_and_choice_stored(planned, monkeypatch, capsys):
    write_plan(planned, conflict_rows())
    approve(planned, monkeypatch, capsys, "f2", True)
    code, data, _ = edit(planned, monkeypatch, capsys, {"kind": "choice", "id": "f3", "value": "claude"})
    assert code == 0 and user_json(planned)["approvals"] == {"f2": True} and user_json(planned)["choices"] == {"f3": "claude"}
    approve(planned, monkeypatch, capsys, "f2", False)
    assert user_json(planned)["approvals"] == {"f2": False}


def test_edit_draft_own_text_rule(planned, monkeypatch, capsys):
    path = folder(planned) / "draft-1.user.md"
    code, data, _ = edit(planned, monkeypatch, capsys, {"kind": "draft", "id": "f2", "text": f"  {GOOD_DRAFT}\n\n"})
    assert code == 0 and not path.exists()  # a whitespace-only change is not the applicant's own
    assert data["drafts"]["1"]["own"] is False and data["drafts"]["1"]["text"] == GOOD_DRAFT
    edited = "I built a team to 99 people and want to do that again."  # a number that no claim traces: a rule for Claude's text only
    code, data, _ = edit(planned, monkeypatch, capsys, {"kind": "draft", "id": "f2", "text": edited})
    assert code == 0 and path.read_text(encoding="utf-8") == edited
    assert data["drafts"]["1"]["own"] is True and data["drafts"]["1"]["text"] == edited and data["state"] == "ready"
    assert (folder(planned) / "draft-1.md").read_text(encoding="utf-8") == GOOD_DRAFT  # Claude's draft is never touched
    code, data, _ = edit(planned, monkeypatch, capsys, {"kind": "draft", "id": "f2", "text": f"{GOOD_DRAFT}   "})
    assert code == 0 and not path.exists() and data["drafts"]["1"]["own"] is False  # a revert brings every rule back


def test_edit_draft_own_text_keeps_the_outbound_rules(planned, monkeypatch, capsys):
    code, data, _ = edit(planned, monkeypatch, capsys, {"kind": "draft", "id": "f2", "text": "He built a team"})
    assert code == 0 and data["state"] == "needs-edits"
    assert data["findings"] == [{"rule": "draft-1:pronoun", "rows": ["f2"]}] and data["drafts"]["1"]["own"] is True


@pytest.mark.parametrize("body", [
    {"kind": "answer", "id": "ghost", "text": "x"},  # no such row
    {"kind": "answer", "id": "f1", "text": "x"},  # a bank row, not an ask row
    {"kind": "answer", "id": "f2", "text": "x"},  # a draft row
    {"kind": "draft", "id": "f6", "text": "x"},  # an ask row
    {"kind": "approve", "id": "f6", "value": True},
    {"kind": "approve", "id": "f2", "value": "yes"},
    {"kind": "approve", "id": "f2"},
    {"kind": "choice", "id": "f1", "value": "bank"},  # no conflict on the row
    {"kind": "choice", "id": "f2", "value": "bank"},
    {"kind": "answer", "id": "f6", "text": ""},
    {"kind": "answer", "id": "f6", "text": "   "},
    {"kind": "answer", "id": "f6", "text": "x" * 2001},
    {"kind": "answer", "id": "f6"},
    {"kind": "answer", "id": "f6", "text": "x", "value": True},
    {"kind": "answer", "id": "f6", "text": 5},
    {"kind": "answer", "id": 6, "text": "x"},
    {"kind": "nope", "id": "f6", "text": "x"},
    {"kind": "answer", "id": "f6", "text": "x", "extra": 1},
    {"kind": "draft", "id": "f2", "text": "x" * 4001},
    ["answer"],
    "not json",
])
def test_edit_refuses_a_bad_body_and_writes_nothing(planned, monkeypatch, capsys, body):
    code, data, out = edit(planned, monkeypatch, capsys, body)
    assert code == 2 and out.out == "" and out.err.startswith("error: ")
    assert not (folder(planned) / "user.json").exists() and not (folder(planned) / "draft-1.user.md").exists()


def test_edit_choice_needs_a_bank_or_claude_value(planned, monkeypatch, capsys):
    write_plan(planned, conflict_rows())
    for value in ("nearest", True, None):
        assert edit(planned, monkeypatch, capsys, {"kind": "choice", "id": "f3", "value": value})[0] == 2
    assert edit(planned, monkeypatch, capsys, {"kind": "choice", "id": "f3", "value": "bank"})[0] == 0


def test_edit_without_a_plan_folder_is_refused(root, monkeypatch, capsys):  # noqa: F811
    code, _, out = edit(root, monkeypatch, capsys, {"kind": "answer", "id": "f6", "text": "x"})
    assert code == 2 and "error:" in out.err  # no plan folder at all


def test_edit_before_the_run_wrote_a_plan_is_refused(planned, monkeypatch, capsys):
    (folder(planned) / "plan.json").unlink()
    code, _, out = edit(planned, monkeypatch, capsys, {"kind": "answer", "id": "f6", "text": "x"})
    assert code == 2 and not (folder(planned) / "user.json").exists()


def test_edit_a_linked_user_file_is_replaced_never_written_through(planned, monkeypatch, capsys, tmp_path):
    target = tmp_path / "elsewhere.txt"
    target.write_text("keep", encoding="utf-8")
    (folder(planned) / "user.json").symlink_to(target)
    assert edit(planned, monkeypatch, capsys, {"kind": "answer", "id": "f6", "text": "x"})[0] == 2  # not read through a link
    assert target.read_text(encoding="utf-8") == "keep"


# ---- resolve ---------------------------------------------------------------------------------------------------------------

def ready(root, monkeypatch, capsys, cover=False):  # noqa: F811
    """The clean plan with f6 answered and the draft approved."""
    answer(root, monkeypatch, capsys)
    approve(root, monkeypatch, capsys)
    if cover:
        (JOB_FOLDER(root) / "Jordan-Example-Cover-Letter-AcmeAI.pdf").write_bytes(b"%PDF-1.4 fake")


def test_resolve_refuses_unless_ready(planned, monkeypatch, capsys):
    write_plan(planned, change(clean_rows(), f1=row("f1", "bank", key="nope")))
    code, data, out = resolve(planned, capsys)
    assert code == 1 and data["state"] == "needs-edits" and "Ada Example" not in out.out and out.err == ""
    (folder(planned) / "plan.json").unlink()
    code, data, _ = resolve(planned, capsys)
    assert code == 1 and data["state"] == "none"


def test_resolve_bank_row_value_from_bank(planned, monkeypatch, capsys):
    ready(planned, monkeypatch, capsys)
    code, data, out = resolve(planned, capsys)
    assert code == 0 and out.err == ""
    by_id = rows_by_id(data)
    assert by_id["f1"] == {"id": "f1", "widget": "text", "action": "bank", "key": "full-name", "value": "Ada Example", "source": "bank"}
    assert by_id["f3"]["widget"] == "select" and by_id["f3"]["chosen_option"] == "Yes" and by_id["f3"]["value"] == "Yes"
    assert by_id["f3"]["source"] == "bank"  # the option `jf` itself would pick


def test_resolve_emits_the_live_option_text_when_the_run_saw_a_masked_one(root, monkeypatch, capsys):  # noqa: F811
    """The run sees `[amount]-[amount] employees (option N)`; the page has `1,001-5,000 employees`. `resolve` must carry the live text, or Fill finds no option."""
    add_entry(root, "company-size", "Company size", "['company size']", value="'1,001-5,000 employees'")
    live = ["1,001-5,000 employees", "5,001-10,000 employees"]
    make_request(root, monkeypatch, fields=[field("f1", "Company size", "select", options=live)], slots=[])
    shown = json.loads((folder(root) / "request.json").read_text(encoding="utf-8"))["fields"][0]["options"]
    assert len(set(shown)) == 2 and "1,001" not in "".join(shown)
    for index, text in enumerate(live):
        write_plan(root, [row("f1", "bank", key="company-size", option=shown[index])])
        capsys.readouterr()
        cli.main(["--root", str(root), "form-plan", "status", JOB, "1"])
        conflict = "conflict" in json.loads(capsys.readouterr().out)["rows"][0]
        if conflict:  # the exact hint named the other option: take the run's row, so this is the run's choice that is mapped back
            assert edit(root, monkeypatch, capsys, {"kind": "choice", "id": "f1", "value": "claude"})[0] == 0
        code, data, _ = resolve(root, capsys)
        assert code == 0 and rows_by_id(data)["f1"]["chosen_option"] == text, (index, conflict)


def test_resolve_carries_only_what_fill_types_or_attaches(planned, monkeypatch, capsys):
    ready(planned, monkeypatch, capsys)
    code, data, _ = resolve(planned, capsys)
    assert set(rows_by_id(data)) == {"f1", "f2", "f3", "f4", "f6", "s1"}  # yours, copy and the cover slot (no cover file) are left out
    by_id = rows_by_id(data)
    assert by_id["f6"] == {"id": "f6", "widget": "text", "action": "ask", "text": "The Boston office", "source": "user"}
    assert by_id["f2"] == {"id": "f2", "widget": "textarea", "action": "draft", "text": GOOD_DRAFT, "source": "generated"}
    assert by_id["s1"] == {"id": "s1", "widget": "file", "action": "attach", "file": RESUME, "source": "file"}


def test_resolve_attaches_the_cover_file_by_its_real_name(planned, monkeypatch, capsys):
    ready(planned, monkeypatch, capsys, cover=True)
    by_id = rows_by_id(resolve(planned, capsys)[1])
    assert by_id["s2"]["file"] == "Jordan-Example-Cover-Letter-AcmeAI.pdf" and by_id["s2"]["source"] == "file"
    (JOB_FOLDER(planned) / "Jordan-Example-Cover-Letter-AcmeAI.txt").write_text("cover", encoding="utf-8")
    assert rows_by_id(resolve(planned, capsys)[1])["s2"]["file"] == "Jordan-Example-Cover-Letter-AcmeAI.pdf"  # the pdf is preferred
    (JOB_FOLDER(planned) / "Jordan-Example-Cover-Letter-Other.pdf").write_bytes(b"%PDF-1.4 fake")
    assert "s2" not in rows_by_id(resolve(planned, capsys)[1])  # two covers of one kind: left out


def test_resolve_leaves_out_a_file_that_is_not_exactly_one_plain_resume(planned, monkeypatch, capsys, tmp_path):
    ready(planned, monkeypatch, capsys)
    (JOB_FOLDER(planned) / "Jordan-Example-Resume-Other.pdf").write_bytes(b"%PDF-1.4 fake")
    assert "s1" not in rows_by_id(resolve(planned, capsys)[1])
    (JOB_FOLDER(planned) / "Jordan-Example-Resume-Other.pdf").unlink()
    (JOB_FOLDER(planned) / RESUME).unlink()
    (JOB_FOLDER(planned) / RESUME).symlink_to(tmp_path)  # a link is never a file of the job
    assert "s1" not in rows_by_id(resolve(planned, capsys)[1])


def test_resolve_comp_never_present(planned, monkeypatch, capsys):
    ready(planned, monkeypatch, capsys)
    code, data, out = resolve(planned, capsys)
    assert code == 0 and FIGURE not in out.out + out.err and LITERAL not in out.out and "salary" not in out.out.lower()
    assert "Springfield Metropolitan Area" in out.out  # the typeahead's bank text is released, as the exact plan's is


def test_resolve_leaves_out_a_bank_value_that_is_not_releasable(planned, monkeypatch, capsys):
    ready(planned, monkeypatch, capsys)
    bank_file = planned / "profile" / "answer-bank.yaml"
    bank_file.write_text(bank_file.read_text(encoding="utf-8").replace("value: Ada Example", f"value: 'call {FIGURE} now'"), encoding="utf-8")
    code, data, out = resolve(planned, capsys)
    assert code == 0 and "f1" not in rows_by_id(data) and FIGURE not in out.out  # a value that holds the figure is never carried


def test_resolve_typeahead_option_texts_bank_first_then_proposals_max_8(planned, monkeypatch, capsys):
    ready(planned, monkeypatch, capsys)
    proposals = ["Springfield", "Springfield, IL", "Springfield (Illinois)", "Springfield area", "Springfield IL area"]
    write_plan(planned, change(clean_rows(), f4=row("f4", "bank", key="home-city", proposals=proposals)))
    by_id = rows_by_id(resolve(planned, capsys)[1])
    assert by_id["f4"]["option_texts"] == [COMBO_VALUE, "Springfield", "Springfield, IL", "Springfield (Illinois)", "Springfield area", "Springfield IL area"]
    assert by_id["f4"]["source"] == "claude-option" and by_id["f4"]["value"] == COMBO_VALUE and "chosen_option" not in by_id["f4"]
    many = ["Spring A", "Spring B", "Spring C", "Spring D", "Spring E", "Spring F"]
    bank_file = planned / "profile" / "answer-bank.yaml"  # six vendor texts of the bank's own, then five proposals: eleven, cut to eight
    bank_file.write_text(BANK.replace(f"{COMBO_VALUE}: ['{COMBO_VALUE}', 'Springfield']", f"{COMBO_VALUE}: {many}"), encoding="utf-8")
    write_plan(planned, change(clean_rows(), f4=row("f4", "bank", key="home-city", proposals=proposals)))
    texts = rows_by_id(resolve(planned, capsys)[1])["f4"]["option_texts"]
    assert texts == [*many, COMBO_VALUE, "Springfield"]  # the bank's seven, then the first proposal that is new


def test_resolve_typeahead_with_only_the_banked_texts_is_a_bank_row(planned, monkeypatch, capsys):
    ready(planned, monkeypatch, capsys)
    write_plan(planned, change(clean_rows(), f4=row("f4", "bank", key="home-city", proposals=[COMBO_VALUE])))
    by_id = rows_by_id(resolve(planned, capsys)[1])
    assert by_id["f4"]["option_texts"] == [COMBO_VALUE, "Springfield"] and by_id["f4"]["source"] == "bank"


def test_resolve_a_dropdown_whose_options_were_read_carries_that_one_option(root, monkeypatch, capsys):
    make_request(root, monkeypatch, fields=[field("d1", "Where?", "react-select", options=["Springfield", "$90,000 office", "$95,000 office"])], slots=[])
    shown = json.loads((folder(root) / "request.json").read_text(encoding="utf-8"))["fields"][0]["options"]
    assert shown[1:] == ["[amount] office (option 1)", "[amount] office (option 2)"] or "90,000" not in json.dumps(shown)
    capsys.readouterr()
    write_plan(root, [row("d1", "bank", key="home-city", option=shown[2])])
    item = rows_by_id(resolve(root, capsys)[1])["d1"]
    assert item["chosen_option"] == "$95,000 office" and item["option_texts"] == ["$95,000 office"]  # the page's own text, and no other wording
    assert item["source"] == "claude-option"
    write_plan(root, [row("d1", "bank", key="home-city", option="Springfield")])
    item = rows_by_id(resolve(root, capsys)[1])["d1"]
    assert item["option_texts"] == ["Springfield"] and item["source"] == "bank"


def conflict_rows():
    return change(clean_rows(), f3=row("f3", "bank", key="work-auth", option="No"))  # the exact hint was Yes


def test_resolve_conflict_defaults_to_hint(planned, monkeypatch, capsys):
    ready(planned, monkeypatch, capsys)
    write_plan(planned, conflict_rows())
    item = rows_by_id(resolve(planned, capsys)[1])["f3"]
    assert item["chosen_option"] == "Yes" and item["key"] == "work-auth" and item["source"] == "bank"


def test_resolve_conflict_choice_claude(planned, monkeypatch, capsys):
    ready(planned, monkeypatch, capsys)
    write_plan(planned, conflict_rows())
    assert edit(planned, monkeypatch, capsys, {"kind": "choice", "id": "f3", "value": "claude"})[0] == 0
    item = rows_by_id(resolve(planned, capsys)[1])["f3"]
    assert item["chosen_option"] == "No" and item["source"] == "claude-option"
    assert edit(planned, monkeypatch, capsys, {"kind": "choice", "id": "f3", "value": "bank"})[0] == 0
    assert rows_by_id(resolve(planned, capsys)[1])["f3"]["chosen_option"] == "Yes"


def test_resolve_conflict_in_the_key_follows_the_choice(planned, monkeypatch, capsys):
    ready(planned, monkeypatch, capsys)
    write_plan(planned, change(clean_rows(), f4=row("f4", "bank", key="full-name", proposals=["Ada"])))
    item = rows_by_id(resolve(planned, capsys)[1])["f4"]
    assert item["key"] == "home-city" and item["option_texts"] == [COMBO_VALUE, "Springfield"] and item["source"] == "bank"  # the hint's key; Claude's proposals are not used
    assert edit(planned, monkeypatch, capsys, {"kind": "choice", "id": "f4", "value": "claude"})[0] == 0
    item = rows_by_id(resolve(planned, capsys)[1])["f4"]
    assert item["key"] == "full-name" and item["option_texts"] == ["Ada Example", "Ada"] and item["source"] == "claude-option"


def test_resolve_unapproved_draft_left_out(planned, monkeypatch, capsys):
    answer(planned, monkeypatch, capsys)
    assert "f2" not in rows_by_id(resolve(planned, capsys)[1])  # no approval yet
    approve(planned, monkeypatch, capsys, "f2", False)
    assert "f2" not in rows_by_id(resolve(planned, capsys)[1])
    approve(planned, monkeypatch, capsys, "f2", True)
    assert rows_by_id(resolve(planned, capsys)[1])["f2"]["text"] == GOOD_DRAFT


def test_resolve_edited_draft_is_the_applicants_text(planned, monkeypatch, capsys):
    ready(planned, monkeypatch, capsys)
    edited = "I built a team to 12 people. Happy to talk."
    assert edit(planned, monkeypatch, capsys, {"kind": "draft", "id": "f2", "text": edited})[0] == 0
    approve(planned, monkeypatch, capsys, "f2", True)  # an edit withdraws the approval: the applicant approves the text they now see
    item = rows_by_id(resolve(planned, capsys)[1])["f2"]
    assert item["text"] == edited and item["source"] == "user"


def test_editing_an_approved_draft_clears_its_approval(planned, monkeypatch, capsys):
    """The panel's note after Save edit is `Press Use this answer`: with the old approval left in place that press toggles the row OFF and Fill skips the draft."""
    ready(planned, monkeypatch, capsys)
    approve(planned, monkeypatch, capsys, "f2", True)
    code, data, _ = edit(planned, monkeypatch, capsys, {"kind": "draft", "id": "f2", "text": "I built a team to 12 people. Happy to talk."})
    assert code == 0 and data["user"]["approvals"].get("f2") is not True
    assert "f2" not in rows_by_id(resolve(planned, capsys)[1])  # not filled until the applicant approves the edited text
    approve(planned, monkeypatch, capsys, "f2", True)
    assert rows_by_id(resolve(planned, capsys)[1])["f2"]["source"] == "user"


def test_reverting_an_approved_draft_to_claudes_text_clears_its_approval_too(planned, monkeypatch, capsys):
    ready(planned, monkeypatch, capsys)
    assert edit(planned, monkeypatch, capsys, {"kind": "draft", "id": "f2", "text": "I built a team to 12 people. Happy to talk."})[0] == 0
    approve(planned, monkeypatch, capsys, "f2", True)
    code, data, _ = edit(planned, monkeypatch, capsys, {"kind": "draft", "id": "f2", "text": GOOD_DRAFT})
    assert code == 0 and data["user"]["approvals"].get("f2") is not True and data["drafts"]["1"]["own"] is False


def test_saving_a_draft_unchanged_keeps_its_approval(planned, monkeypatch, capsys):
    ready(planned, monkeypatch, capsys)
    edited = "I built a team to 12 people. Happy to talk."
    assert edit(planned, monkeypatch, capsys, {"kind": "draft", "id": "f2", "text": edited})[0] == 0
    approve(planned, monkeypatch, capsys, "f2", True)
    assert edit(planned, monkeypatch, capsys, {"kind": "draft", "id": "f2", "text": edited})[1]["user"]["approvals"] == {"f2": True}  # the same text again: nothing changed
    assert edit(planned, monkeypatch, capsys, {"kind": "draft", "id": "f2", "text": f"{edited}  "})[1]["user"]["approvals"] == {"f2": True}  # whitespace only: not a change either


def test_resolve_unanswered_question_left_out(planned, monkeypatch, capsys):
    approve(planned, monkeypatch, capsys)
    assert "f6" not in rows_by_id(resolve(planned, capsys)[1])


def test_resolve_ignores_user_entries_of_rows_that_are_gone(planned, monkeypatch, capsys):
    ready(planned, monkeypatch, capsys)
    data = user_json(planned)
    data["answers"]["ghost"] = "x"
    (folder(planned) / "user.json").write_text(json.dumps(data), encoding="utf-8")
    code, out_data, out = resolve(planned, capsys)
    assert code == 0 and "ghost" not in out.out


def test_status_with_an_unreadable_user_file_is_an_error_and_prints_nothing(planned, capsys):
    (folder(planned) / "user.json").write_text("[1]", encoding="utf-8")
    capsys.readouterr()
    code = cli.main(["--root", str(planned), "form-plan", "status", JOB, "1"])
    out = capsys.readouterr()
    assert code == 2 and out.out == "" and "user.json" in out.err


def test_resolve_with_an_unreadable_user_file_is_an_error(planned, monkeypatch, capsys):
    (folder(planned) / "user.json").write_text("[1]", encoding="utf-8")
    code, data, out = resolve(planned, capsys)
    assert code == 2 and out.out == "" and "user.json" in out.err


# ---- clear -----------------------------------------------------------------------------------------------------------------

def test_clear_removes_folder(planned, capsys):
    code = cli.main(["--root", str(planned), "form-plan", "clear", JOB])
    assert code == 0 and not (JOB_FOLDER(planned) / "form-plans").exists()
    assert cli.main(["--root", str(planned), "form-plan", "clear", JOB]) == 0  # nothing left: still fine


def test_clear_never_follows_a_link(planned, tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "keep.txt").write_text("keep", encoding="utf-8")
    plans = JOB_FOLDER(planned) / "form-plans"
    (plans / "1" / "link").symlink_to(outside)
    formplan_user.clear(planned, JOB)
    assert not plans.exists() and (outside / "keep.txt").read_text(encoding="utf-8") == "keep"
    plans.symlink_to(outside)  # the folder itself a link: the link goes, not what it leads to
    formplan_user.clear(planned, JOB)
    assert not plans.exists() and (outside / "keep.txt").exists()


def test_clear_with_a_number_removes_only_that_plan(planned, monkeypatch, capsys):
    """The manager cancels one queued plan: its folder goes, an earlier ready plan of the same job stays."""
    make_request(planned, monkeypatch)  # plan 2
    plans = JOB_FOLDER(planned) / "form-plans"
    assert (plans / "1" / "plan.json").exists() and (plans / "2" / "request.json").exists()
    capsys.readouterr()
    assert cli.main(["--root", str(planned), "form-plan", "clear", JOB, "2"]) == 0
    assert capsys.readouterr().out == f"cleared: {JOB} 2\n"
    assert not (plans / "2").exists() and (plans / "1" / "plan.json").exists() and (plans / "1" / "request.json").exists()
    assert cli.main(["--root", str(planned), "form-plan", "clear", JOB, "2"]) == 0  # already gone: still fine
    assert cli.main(["--root", str(planned), "form-plan", "clear", JOB]) == 0  # no number: the whole folder, as before
    assert not plans.exists()


@pytest.mark.parametrize("bad", ["0", "100", "01", "-1", "x", "1.5", ""])
def test_clear_with_a_bad_number_is_refused_and_removes_nothing(planned, bad):
    assert cli.main(["--root", str(planned), "form-plan", "clear", JOB, bad]) == 2
    assert (JOB_FOLDER(planned) / "form-plans" / "1" / "request.json").exists()


def test_clear_with_a_number_never_follows_a_link(planned, tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "keep.txt").write_text("keep", encoding="utf-8")
    plans = JOB_FOLDER(planned) / "form-plans"
    (plans / "1" / "link").symlink_to(outside)
    formplan_user.clear(planned, JOB, 1)
    assert not (plans / "1").exists() and (outside / "keep.txt").read_text(encoding="utf-8") == "keep"
    (plans / "2").symlink_to(outside, target_is_directory=True)  # the number folder itself a link: the link goes, not what it leads to
    formplan_user.clear(planned, JOB, 2)
    assert not os.path.lexists(plans / "2") and (outside / "keep.txt").exists()


def test_clear_with_a_number_refuses_a_linked_plans_folder(planned, tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "1").mkdir()
    plans = JOB_FOLDER(planned) / "form-plans"
    shutil.rmtree(plans)
    plans.symlink_to(outside, target_is_directory=True)
    assert cli.main(["--root", str(planned), "form-plan", "clear", JOB, "1"]) == 2
    assert (outside / "1").exists()


def test_clear_refuses_an_unknown_job_and_a_path(planned, capsys):
    assert cli.main(["--root", str(planned), "form-plan", "clear", "no-such-job"]) == 2
    assert cli.main(["--root", str(planned), "form-plan", "clear", "../x"]) == 2


def test_apply_record_clears_form_plans(run, tmp_path, job_dir):  # noqa: F811
    plan = job_dir / "form-plans" / "1"
    plan.mkdir(parents=True)
    (plan / "request.json").write_text("{}", encoding="utf-8")
    code, _, err = record(run, tmp_path)
    assert code == 0, err
    assert not (job_dir / "form-plans").exists()


def test_apply_record_that_fails_leaves_form_plans(run, tmp_path, job_dir):  # noqa: F811
    plan = job_dir / "form-plans" / "1"
    plan.mkdir(parents=True)
    (plan / "request.json").write_text("{}", encoding="utf-8")
    (job_dir / "resume.md").unlink()
    code, _, _ = record(run, tmp_path)
    assert code != 0 and (plan / "request.json").exists()


def set_status(root, status, *extra):  # noqa: F811
    return cli.main(["--root", str(root), "set-status", JOB, status, *extra])


def test_dismiss_keeps_form_plans(planned, capsys):
    assert (JOB_FOLDER(planned) / "form-plans").is_dir()
    assert cli.main(["--root", str(planned), "dismiss", JOB, "--reason", "not now"]) == 0
    assert (folder(planned) / "plan.json").exists()  # a dismissed reminder is not a closed job


def test_snooze_and_comment_keep_form_plans(planned, capsys):
    assert cli.main(["--root", str(planned), "snooze", JOB, "--to", "2099-01-01"]) == 0
    assert cli.main(["--root", str(planned), "comment", JOB, "--note", "thinking"]) == 0
    assert (folder(planned) / "plan.json").exists()


@pytest.mark.parametrize("status", ["withdrawn", "screen"])  # the moves allowed from tailored besides applied
def test_set_status_away_from_tailored_clears_form_plans(planned, capsys, status):
    assert set_status(planned, status) == 0
    assert not (JOB_FOLDER(planned) / "form-plans").exists()


def test_a_refused_status_move_keeps_form_plans(planned, capsys):
    assert set_status(planned, "scored") == 2  # not an allowed move from tailored
    assert (folder(planned) / "plan.json").exists()


def test_set_status_of_a_job_that_is_not_tailored_does_nothing_to_a_plan_folder(root, capsys):  # noqa: F811
    job_md = JOB_FOLDER(root) / "job.md"
    job_md.write_text(job_md.read_text(encoding="utf-8").replace("status: tailored", "status: pursue"), encoding="utf-8")
    stray = JOB_FOLDER(root) / "form-plans" / "1"
    stray.mkdir(parents=True)
    (stray / "plan.json").write_text("{}", encoding="utf-8")
    assert set_status(root, "withdrawn") == 0  # a pursue job is not a tailored one: its stray folder is not this hook's business
    assert (stray / "plan.json").exists()


def test_set_status_into_tailored_does_not_clear(root, capsys):  # noqa: F811
    job_md = JOB_FOLDER(root) / "job.md"
    job_md.write_text(job_md.read_text(encoding="utf-8").replace("status: tailored", "status: pursue"), encoding="utf-8")
    stray = JOB_FOLDER(root) / "form-plans" / "1"
    stray.mkdir(parents=True)
    (stray / "plan.json").write_text("{}", encoding="utf-8")
    set_status(root, "tailored")
    assert (stray / "plan.json").exists()


# ---- validate --------------------------------------------------------------------------------------------------------------

def test_validate_warns_for_an_unreadable_plan_and_keeps_the_exit_code(planned, capsys):
    (folder(planned) / "plan.json").write_text("{not json", encoding="utf-8")
    warnings = validate.validate_warnings(planned)
    assert [w for w in warnings if "form-plans/1/plan.json" in w and JOB in w]
    assert not [e for e in validate.validate_tree(planned) if "form-plans" in e]  # a warning, never an error


def test_validate_is_quiet_about_a_readable_plan_and_a_plan_less_folder(planned, capsys):
    assert not [w for w in validate.validate_warnings(planned) if "form-plans" in w]
    (folder(planned) / "plan.json").unlink()
    assert not [w for w in validate.validate_warnings(planned) if "form-plans" in w]


def test_the_own_text_rule_is_the_one_answers_uses():
    assert answers.shown("a  b", "a b") == ("a  b", False) and answers.shown("a", "b") == ("b", True)
    assert answers.normalise(" a​\n b ") == "a b"
