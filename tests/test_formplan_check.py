"""`jf form-plan check` and `status`: the checks a plan.json (and its drafts) must pass before anything reaches the page.

`check` is the run's own: `guard: clean`, or one `rule: <row id>` line per finding, never a word of the plan, no comp scan.
`status` is the manager's: the same findings as JSON plus the comp scan over every file (a hit deletes the plan and drafts and answers `held`).
"""
import io
import json

import pytest

from jobfinder import answers, cli, formplan_check
from tests.test_answers import GOOD_CLAIMS, GOOD_DRAFT
from tests.test_formplan_request import COMBO_VALUE, FIGURE, JOB, LITERAL, field, inventory, plans_dir
from tests.test_formplan_request import root  # noqa: F401  (fixture)

REASON = "because the form asks"
SLOTS = [
    {"id": "s1", "label": "Resume/CV", "accept": ".pdf", "hints": [], "has_file": False},
    {"id": "s2", "label": "Cover letter", "accept": ".pdf", "hints": [], "has_file": False},
]


def form_fields():
    return [
        field("f1", "Full name"),
        field("f2", "Why this role?", "textarea"),
        field("f3", "Authorized to work?", "select", options=["Yes", "No"]),
        field("f4", "City", "typeahead"),
        field("f5", "I agree to the terms", "checkbox"),
        field("f6", "Preferred office"),
        field("f7", "Call me on the office line"),  # `test_withheld_label_must_be_yours` rewrites this label to [withheld] on disk: `jf form-plan request` now refuses a form with a withheld label
        field("f8", "Private phone"),
        field("f9", "Start date", "date"),
        field("f10", "Do you consent to a background check?"),
    ]


def row(id_, action, **extra):
    return {"id": id_, "action": action, "reason": REASON, **extra}


def clean_rows():
    return [
        row("f1", "bank", key="full-name"),
        row("f2", "draft", draft=1),
        row("f3", "bank", key="work-auth", option="Yes"),
        row("f4", "bank", key="home-city", proposals=["Springfield"]),
        row("f5", "yours"),
        row("f6", "ask", question="Which office would you prefer?"),
        row("f7", "yours"),
        row("f8", "copy", key="private-phone"),
        row("f9", "yours"),
        row("f10", "yours"),
        row("s1", "attach", file="resume"),
        row("s2", "attach", file="cover"),
    ]


def change(rows, **replacements):
    """`rows` with the row of each id replaced (None drops it); ids not present are appended."""
    out, used = [], set()
    for item in rows:
        if item["id"] in replacements:
            used.add(item["id"])
            if replacements[item["id"]] is not None:
                out.append(replacements[item["id"]])
        else:
            out.append(item)
    return out + [value for key, value in replacements.items() if key not in used and value is not None]


def make_request(root, monkeypatch, fields=None, slots=None):  # noqa: F811
    body = inventory(fields=form_fields() if fields is None else fields, slots=SLOTS if slots is None else slots)
    monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps(body)))
    assert cli.main(["--root", str(root), "form-plan", "request", JOB]) == 0


def folder(root, n=1):  # noqa: F811
    return plans_dir(root) / str(n)


def write_plan(root, rows, n=1):  # noqa: F811
    folder(root, n).joinpath("plan.json").write_text(json.dumps({"rows": rows}), encoding="utf-8")


def write_draft(root, k=1, text=GOOD_DRAFT, claims=GOOD_CLAIMS, n=1):  # noqa: F811
    (folder(root, n) / f"draft-{k}.md").write_text(text, encoding="utf-8")
    if claims is not None:
        (folder(root, n) / f"draft-{k}.claims.yaml").write_text(claims, encoding="utf-8")


@pytest.fixture
def planned(root, monkeypatch, capsys):  # noqa: F811
    """A plan folder for the standard form, drafts 1 and 2 written clean, and plan.json clean."""
    make_request(root, monkeypatch)
    write_draft(root, 1)
    write_draft(root, 2)
    write_plan(root, clean_rows())
    capsys.readouterr()
    return root


def check(root, capsys, n="1"):  # noqa: F811
    capsys.readouterr()
    code = cli.main(["--root", str(root), "form-plan", "check", JOB, n])
    out = capsys.readouterr()
    return code, out


def lines(root, capsys):  # noqa: F811
    code, out = check(root, capsys)
    assert out.err == ""
    return code, out.out.splitlines()


def status(root, capsys, n="1"):  # noqa: F811
    capsys.readouterr()
    code = cli.main(["--root", str(root), "form-plan", "status", JOB, n])
    out = capsys.readouterr()
    return code, (json.loads(out.out) if code == 0 else None), out


def only(root, capsys, expected):  # noqa: F811
    code, got = lines(root, capsys)
    assert got == expected and code == 1


# ---- the contract ----------------------------------------------------------------------------------------------------------

def test_the_actions_and_rules_are_the_contract():
    assert formplan_check.PLAN_ACTIONS == ("bank", "copy", "draft", "ask", "attach", "yours")
    assert formplan_check.PLAN_RULES == (
        "unknown-row", "missing-row", "bad-row", "bad-reason", "unknown-key", "key-not-fill", "comp-key", "copy-of-fill-key",
        "option-not-offered", "bad-proposals", "widget-not-fillable", "bad-file", "file-twice", "not-a-file-slot", "must-be-yours",
        "bad-question", "ask-not-allowed", "too-many-drafts", "draft-not-allowed", "key-changed-after-release",
    )
    assert formplan_check.draft_rule(3, "too-long") == "draft-3:too-long" and "too-long" in answers.ANSWER_RULES


def test_clean_plan_prints_guard_clean(planned, capsys):
    code, out = check(planned, capsys)
    assert code == 0 and out.out == "guard: clean\n" and out.err == ""


# ---- one test per rule -----------------------------------------------------------------------------------------------------

def test_rule_unknown_row(planned, capsys):
    write_plan(planned, change(clean_rows(), ghost=row("ghost", "yours")))
    only(planned, capsys, ["unknown-row: #13"])


def test_rule_unknown_row_for_a_repeated_id_and_a_row_with_no_id(planned, capsys):
    write_plan(planned, clean_rows() + [row("f1", "bank", key="full-name"), "junk", {"action": "yours", "reason": REASON}, row(["f1"], "yours")])
    only(planned, capsys, ["unknown-row: #13", "unknown-row: #14", "unknown-row: #15", "unknown-row: #16"])


def test_rule_missing_row(planned, capsys):
    write_plan(planned, change(clean_rows(), s2=None, f6=None))
    only(planned, capsys, ["missing-row: f6", "missing-row: s2"])


def test_rule_bad_row(planned, capsys):
    write_plan(planned, change(clean_rows(), f1=row("f1", "bank", key="full-name", value="Ada"), f6=row("f6", "dance"),
                               f8=row("f8", "copy"), f2=row("f2", "draft", draft="one")))
    only(planned, capsys, ["bad-row: f1", "bad-row: f2", "bad-row: f6", "bad-row: f8"])


def test_status_does_not_carry_a_draft_number_below_one(planned, capsys):
    """`draft: -1` (or 0) is `bad-row`; status must not pass the number on, because the manager's parser takes only a draft number of 1 or more and would answer 502."""
    for number in (-1, 0):
        write_plan(planned, change(clean_rows(), f2=row("f2", "draft", draft=number)))
        code, doc, _ = status(planned, capsys)
        assert code == 0 and {"rule": "bad-row", "rows": ["f2"]} in doc["findings"]
        assert "draft" not in next(item for item in doc["rows"] if item["id"] == "f2")
    write_plan(planned, change(clean_rows(), f2=row("f2", "draft", draft=1)))
    assert next(item for item in status(planned, capsys)[1]["rows"] if item["id"] == "f2")["draft"] == 1  # the control


def test_rule_bad_reason(planned, capsys):
    rows = change(clean_rows(), f1=row("f1", "bank", key="full-name", reason="x" * 121), f5={"id": "f5", "action": "yours"},
                  f6=row("f6", "ask", question="Which office?", reason="two\nlines"), f9=row("f9", "yours", reason=7),
                  f10=row("f10", "yours", reason="  "))
    write_plan(planned, rows)
    only(planned, capsys, ["bad-reason: f1", "bad-reason: f5", "bad-reason: f6", "bad-reason: f9", "bad-reason: f10"])


def test_a_reason_of_120_characters_is_fine(planned, capsys):
    write_plan(planned, change(clean_rows(), f1=row("f1", "bank", key="full-name", reason="x" * 120)))
    assert check(planned, capsys)[0] == 0


def test_rule_unknown_key(planned, capsys):
    write_plan(planned, change(clean_rows(), f1=row("f1", "bank", key="no-such-key"), f8=row("f8", "copy", key="nope")))
    only(planned, capsys, ["unknown-key: f1", "unknown-key: f8"])


def test_rule_key_not_fill(planned, capsys):
    write_plan(planned, change(clean_rows(), f1=row("f1", "bank", key="private-phone")))
    only(planned, capsys, ["key-not-fill: f1"])


def test_rule_comp_key_for_the_comp_entry_and_an_entry_holding_the_figure(planned, capsys):
    write_plan(planned, change(clean_rows(), f1=row("f1", "bank", key="salary-number"), f8=row("f8", "copy", key="sneaky")))
    only(planned, capsys, ["comp-key: f1", "comp-key: f8"])


def test_rule_copy_of_fill_key_on_a_fillable_widget(planned, capsys):
    write_plan(planned, change(clean_rows(), f1=row("f1", "copy", key="full-name")))
    only(planned, capsys, ["copy-of-fill-key: f1"])


def test_copy_row_requires_non_fill_or_unfillable_widget(planned, capsys):
    write_plan(planned, change(clean_rows(), f9=row("f9", "copy", key="full-name")))  # a fill key on a date widget: fine
    assert check(planned, capsys)[0] == 0
    write_plan(planned, change(clean_rows(), f6=row("f6", "copy", key="private-phone")))  # a non-fill key on a text widget: fine
    assert check(planned, capsys)[0] == 0
    write_plan(planned, change(clean_rows(), f6=row("f6", "copy", key="full-name")))  # a fill key on a text widget: refused
    only(planned, capsys, ["copy-of-fill-key: f6"])


def test_rule_option_not_offered(planned, capsys):
    write_plan(planned, change(clean_rows(), f3=row("f3", "bank", key="work-auth", option="Maybe"),
                               f1=row("f1", "bank", key="full-name", option="Ada"),
                               f4=row("f4", "bank", key="home-city", option="Springfield", proposals=["Springfield"])))
    only(planned, capsys, ["option-not-offered: f1", "option-not-offered: f3", "option-not-offered: f4"])


def test_a_select_row_with_scanned_options_must_name_one(planned, capsys):
    write_plan(planned, change(clean_rows(), f3=row("f3", "bank", key="work-auth")))
    only(planned, capsys, ["option-not-offered: f3"])


@pytest.mark.parametrize("widget", ["select", "radio"])
def test_a_select_or_radio_with_no_scanned_options_takes_copy_not_bank(root, monkeypatch, capsys, widget):  # noqa: F811
    make_request(root, monkeypatch, fields=[field("a", "Authorized to work?", widget), field("b", "Pick one", widget, options=[])], slots=[])
    for bank_row in (row("a", "bank", key="work-auth"), row("a", "bank", key="work-auth", option="Yes")):  # fill-plan makes this a copy row (fillplan.py)
        write_plan(root, [bank_row, row("b", "yours")])
        only(root, capsys, ["option-not-offered: a"])
    write_plan(root, [row("a", "copy", key="work-auth"), row("b", "copy", key="work-auth")])
    assert check(root, capsys)[0] == 0
    write_plan(root, [row("a", "copy", key="private-phone"), row("b", "yours")])
    assert check(root, capsys)[0] == 0


def test_a_select_with_scanned_options_refuses_copy_of_a_fill_key(planned, capsys):
    write_plan(planned, change(clean_rows(), f3=row("f3", "copy", key="work-auth")))
    only(planned, capsys, ["copy-of-fill-key: f3"])


@pytest.mark.parametrize("bad", [["bank"], {"a": 1}, 7, None, True, 1.5])
def test_a_row_field_of_the_wrong_type_is_a_finding_not_a_crash(planned, capsys, bad):
    cases = {
        "action": row("f1", bad),
        "key": row("f1", "bank", key=bad),
        "copy key": row("f1", "copy", key=bad),
        "option": row("f3", "bank", key="work-auth", option=bad),
        "proposals": row("f4", "bank", key="home-city", proposals=bad),
        "file": row("s1", "attach", file=bad),
        "draft": row("f2", "draft", draft=bad),
        "question": row("f6", "ask", question=bad),
        "reason": row("f9", "yours", reason=bad),
    }
    for name, item in cases.items():
        if name == "proposals" and bad == ["bank"]:
            continue  # a list of one string is a valid proposals value
        write_plan(planned, change(clean_rows(), **{item["id"]: item}))
        code, out = check(planned, capsys)
        assert code == 1 and out.err == "", (name, out.err)
        assert all(line.split(": ")[1] == item["id"] for line in out.out.splitlines()), (name, out.out)
        status_code, data, _ = status(planned, capsys)
        assert status_code == 0 and data["state"] == "needs-edits", name


def test_rule_bad_proposals(planned, capsys):
    bad = ([], ["a"] * 6, ["x" * 201], [" "], "Springfield", [3], None)
    for proposals in bad:
        extra = {} if proposals is None else {"proposals": proposals}
        write_plan(planned, change(clean_rows(), f4=row("f4", "bank", key="home-city", **extra)))
        only(planned, capsys, ["bad-proposals: f4"])
    write_plan(planned, change(clean_rows(), f4=row("f4", "bank", key="home-city", proposals=["a"] * 5), f1=row("f1", "bank", key="full-name", proposals=["a"])))
    only(planned, capsys, ["bad-proposals: f1"])  # a text field carries no proposals; five of 200 characters is fine
    write_plan(planned, change(clean_rows(), f4=row("f4", "bank", key="home-city", proposals=["x" * 200])))
    assert check(planned, capsys)[0] == 0


def test_rule_widget_not_fillable(planned, capsys):
    write_plan(planned, change(clean_rows(), f9=row("f9", "bank", key="full-name")))
    only(planned, capsys, ["widget-not-fillable: f9"])


def test_a_bank_row_on_a_file_slot_is_not_fillable(planned, capsys):
    write_plan(planned, change(clean_rows(), s1=row("s1", "bank", key="full-name")))
    only(planned, capsys, ["widget-not-fillable: s1"])


def test_rule_bad_file(planned, capsys):
    write_plan(planned, change(clean_rows(), s1=row("s1", "attach", file="portfolio"), s2=row("s2", "attach", file=3)))
    only(planned, capsys, ["bad-file: s1", "bad-file: s2"])


def test_rule_file_twice(planned, capsys):
    write_plan(planned, change(clean_rows(), s2=row("s2", "attach", file="resume")))
    only(planned, capsys, ["file-twice: s1", "file-twice: s2"])


def test_none_may_be_chosen_twice(planned, capsys):
    write_plan(planned, change(clean_rows(), s1=row("s1", "attach", file="none"), s2=row("s2", "attach", file="none")))
    assert check(planned, capsys)[0] == 0


def test_rule_not_a_file_slot(planned, capsys):
    write_plan(planned, change(clean_rows(), f6=row("f6", "attach", file="resume"), s1=row("s1", "attach", file="none")))
    only(planned, capsys, ["not-a-file-slot: f6"])


def test_rule_must_be_yours(planned, capsys):
    write_plan(planned, change(clean_rows(), f10=row("f10", "bank", key="full-name")))
    only(planned, capsys, ["must-be-yours: f10"])


def test_rule_ask_not_allowed_on_a_dropdown_a_radio_or_a_type_ahead(root, capsys, monkeypatch):
    """`resolve` carries an answered `ask` only for a text or textarea: on any other widget the answer could never be filled, so `check` refuses the row."""
    widgets = [("a1", "select"), ("a2", "radio"), ("a3", "react-select"), ("a4", "typeahead"), ("a5", "date"), ("a6", "text"), ("a7", "textarea")]
    fields = [field(ident, f"Question {ident}", widget, **({"options": ["LinkedIn", "Other"]} if widget in ("select", "radio") else {})) for ident, widget in widgets]
    make_request(root, monkeypatch, fields=fields, slots=[])
    write_plan(root, [row(ident, "ask", question="How did you hear about us?") for ident, _ in widgets])
    only(root, capsys, ["ask-not-allowed: a1", "ask-not-allowed: a2", "ask-not-allowed: a3", "ask-not-allowed: a4", "ask-not-allowed: a5"])
    write_plan(root, [row("a1", "yours"), row("a2", "yours"), row("a3", "yours"), row("a4", "yours"), row("a5", "yours"),
                      row("a6", "ask", question="How did you hear about us?"), row("a7", "ask", question="How did you hear about us?")])
    assert check(root, capsys)[0] == 0


@pytest.mark.parametrize("widget", ["react-select", "typeahead"])
def test_a_dropdown_whose_options_the_panel_read_is_judged_like_a_select(root, capsys, monkeypatch, widget):
    make_request(root, monkeypatch, fields=[field("d1", "City", widget, options=["Springfield", "Boston"])], slots=[])
    write_plan(root, [row("d1", "bank", key="home-city", option="Springfield")])
    assert check(root, capsys)[0] == 0
    write_plan(root, [row("d1", "bank", key="home-city", option="Shelbyville")])  # made up: the list does not offer it
    only(root, capsys, ["option-not-offered: d1"])
    write_plan(root, [row("d1", "bank", key="home-city", option="Springfield", proposals=["Springfield"])])
    only(root, capsys, ["bad-proposals: d1"])


@pytest.mark.parametrize("label", ["Please accept our SMS messages", "Gender", "I certify that my answers are true", "May we share your information with other organizations?"])
@pytest.mark.parametrize("widget", ["radio", "react-select"])
def test_a_consent_or_self_identification_question_with_options_is_yours(root, capsys, monkeypatch, label, widget):
    """These questions reached a plan as "Yes" or a machine name while the panel could not read them; named, they stay the applicant's."""
    make_request(root, monkeypatch, fields=[field("d1", label, widget, options=["Yes", "No"])], slots=[])
    write_plan(root, [row("d1", "bank", key="work-auth", option="Yes")])
    only(root, capsys, ["must-be-yours: d1"])


def test_the_command_file_names_every_plan_rule_and_limits_ask_to_text(  # drift pin: the run reads these words, not the code
):
    from pathlib import Path
    text = (Path(__file__).resolve().parent.parent / ".claude" / "commands" / "jf-form-plan-headless.md").read_text(encoding="utf-8")
    meet = text.split("Rules you may meet:", 1)[1].split(".", 1)[0]
    for rule in formplan_check.PLAN_RULES:
        assert f"`{rule}`" in meet, rule
    ask = next(line for line in text.splitlines() if line.startswith('- `{"id", "action": "ask"'))
    assert "text or textarea field only" in ask and "not free text" not in ask


def test_status_names_ask_not_allowed_as_a_plan_finding(root, capsys, monkeypatch):
    make_request(root, monkeypatch, fields=[field("a1", "How did you hear about us?", "select", options=["LinkedIn", "Other"])], slots=[])
    write_plan(root, [row("a1", "ask", question="How did you hear about us?")])
    code, doc, _ = status(root, capsys)
    assert code == 0 and doc["state"] == "needs-edits"
    assert doc["findings"] == [{"rule": "ask-not-allowed", "rows": ["a1"]}]


def test_withheld_label_must_be_yours(planned, capsys):
    """Defence in depth: `request` no longer writes a withheld label, but a request.json that has one (an older plan) still holds the row to `yours`."""
    path = folder(planned) / "request.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    data["fields"][6].update(label="[withheld]", options=None, context=None)
    path.write_text(json.dumps(data), encoding="utf-8")
    write_plan(planned, change(clean_rows(), f7=row("f7", "ask", question="What is it?")))
    only(planned, capsys, ["must-be-yours: f7"])


def test_consent_checkbox_must_be_yours(planned, capsys):
    for action in (row("f5", "ask", question="Do you agree?"), row("f5", "bank", key="full-name"), row("f5", "copy", key="private-phone")):
        write_plan(planned, change(clean_rows(), f5=action))
        only(planned, capsys, ["must-be-yours: f5"])


def test_a_generic_label_with_a_consent_question_in_its_context_must_be_yours(planned, capsys, monkeypatch):
    """A radio labelled `Select` under the heading `I certify that the above is true` is a certification: the real question sits in the context."""
    context = "I certify that the above is true"
    make_request(planned, monkeypatch, fields=[
        field("c1", "Select", "radio", options=["Yes", "No"], context=context),
        field("c2", "Select", "radio", options=["Yes", "No"], context="Work eligibility"),  # the control: an ordinary context is not held back
        field("c3", "Select", "text", context="Your gender"),
    ], slots=[])
    write_plan(planned, [row("c1", "bank", key="work-auth", option="Yes"), row("c2", "bank", key="work-auth", option="Yes"), row("c3", "bank", key="full-name")], n=2)
    code, out = check(planned, capsys, "2")
    assert code == 1 and out.out.splitlines() == ["must-be-yours: c1", "must-be-yours: c3"]


def test_a_pay_label_must_be_yours(planned, capsys, monkeypatch):
    make_request(planned, monkeypatch, fields=[field("p1", "Desired salary"), field("p2", "Which pronouns do you use?")], slots=[])
    write_plan(planned, [row("p1", "ask", question="How much?"), row("p2", "yours")], n=2)
    code, out = check(planned, capsys, "2")
    assert code == 1 and out.out.splitlines() == ["must-be-yours: p1"]


def test_rule_bad_question(planned, capsys):
    for question in ("x" * 301, "Pay me $5,000 a month?", "two\nlines", "", 7):
        write_plan(planned, change(clean_rows(), f6=row("f6", "ask", question=question)))
        only(planned, capsys, ["bad-question: f6"])
    write_plan(planned, change(clean_rows(), f6=row("f6", "ask", question="x" * 300)))
    assert check(planned, capsys)[0] == 0


def test_check_judges_a_question_without_a_bank_literal(planned, capsys):
    write_plan(planned, change(clean_rows(), f6=row("f6", "ask", question=f"Is {LITERAL} right?")))
    assert check(planned, capsys)[0] == 0  # the request mask would withhold this one: that answer would be an oracle for the bank's values


def test_status_holds_a_question_with_the_figure_and_flags_one_with_a_bank_literal(planned, capsys):
    write_plan(planned, change(clean_rows(), f6=row("f6", "ask", question=f"Is {LITERAL} right?")))
    code, data, _ = status(planned, capsys)
    assert data["state"] == "needs-edits" and data["findings"] == [{"rule": "bad-question", "rows": ["f6"]}]
    write_plan(planned, change(clean_rows(), f6=row("f6", "ask", question=f"Would {FIGURE} do?")))
    assert status(planned, capsys)[1]["state"] == "held"


def test_status_never_returns_a_bank_literal_or_a_flagged_question_in_a_row(planned, capsys):
    rows = change(clean_rows(), f6=row("f6", "ask", question=f"Is {LITERAL} right?", reason=f"it says {LITERAL}"),
                  f1=row("f1", "bank", key="full-name", reason="pays $5,000 a month"),
                  f3=row("f3", "bank", key="work-auth", option=f"{LITERAL}", reason=REASON),
                  f8=row("f8", "copy", key=f"{LITERAL}"))
    write_plan(planned, rows)
    code, data, out = status(planned, capsys)
    by_id = {item["id"]: item for item in data["rows"]}
    assert LITERAL not in out.out and "5,000" not in out.out
    assert by_id["f6"]["question"] == "[withheld]" and by_id["f6"]["reason"] == "[withheld]"
    assert by_id["f1"]["reason"] == "pays [amount] a month"
    assert by_id["f3"]["option"] == "[withheld]" and by_id["f8"]["key"] == "[withheld]"
    assert by_id["f2"]["reason"] == REASON  # an ordinary row is unchanged
    assert {"rule": "bad-question", "rows": ["f6"]} in data["findings"]


def test_status_returns_a_question_that_passed_unchanged(planned, capsys):
    code, data, _ = status(planned, capsys)
    assert {item["id"]: item for item in data["rows"]}["f6"]["question"] == "Which office would you prefer?"


def test_an_attach_row_on_a_slot_labelled_with_a_listed_word_is_fine(root, monkeypatch, capsys):  # noqa: F811
    slots = [{"id": "s1", "label": "Resume (accepted formats: pdf)", "accept": ".pdf", "hints": [], "has_file": False}]
    make_request(root, monkeypatch, fields=[field("a", "Full name")], slots=slots)
    write_plan(root, [row("a", "bank", key="full-name"), row("s1", "attach", file="resume")])
    assert check(root, capsys)[0] == 0


def test_rule_too_many_drafts(root, monkeypatch, capsys):  # noqa: F811
    make_request(root, monkeypatch, fields=[field(f"q{i}", f"Tell us about topic {i}", "textarea") for i in range(1, 12)], slots=[])
    for k in range(1, 11):
        write_draft(root, k)
    write_plan(root, [row(f"q{i}", "draft", draft=i) for i in range(1, 12)])
    only(root, capsys, ["too-many-drafts: q11"])


def test_ten_drafts_are_fine(root, monkeypatch, capsys):  # noqa: F811
    make_request(root, monkeypatch, fields=[field(f"q{i}", f"Tell us about topic {i}", "textarea") for i in range(1, 11)], slots=[])
    for k in range(1, 11):
        write_draft(root, k)
    write_plan(root, [row(f"q{i}", "draft", draft=i) for i in range(1, 11)])
    assert check(root, capsys)[0] == 0


def test_a_draft_number_used_twice_is_a_bad_row(root, monkeypatch, capsys):  # noqa: F811
    make_request(root, monkeypatch, fields=[field("q1", "Tell us a", "textarea"), field("q2", "Tell us b", "textarea")], slots=[])
    write_draft(root, 1)
    write_plan(root, [row("q1", "draft", draft=1), row("q2", "draft", draft=1)])
    only(root, capsys, ["bad-row: q2"])


def test_rule_draft_not_allowed(planned, capsys):
    write_plan(planned, change(clean_rows(), f6=row("f6", "draft", draft=2)))  # a text field with no maxlength
    only(planned, capsys, ["draft-not-allowed: f6"])


def test_draft_only_for_textarea_or_maxlength_100(root, monkeypatch, capsys):  # noqa: F811
    fields = [field("t1", "Tell us a", maxLength=100), field("t2", "Tell us b", maxLength=99), field("t3", "Tell us c", "textarea", maxLength=99),
              field("t4", "Tell us d", "textarea"), field("t5", "Tell us e"), field("t6", "Tell us f", "select", options=["a"])]
    make_request(root, monkeypatch, fields=fields, slots=[])
    for k in range(1, 7):
        write_draft(root, k)
    write_plan(root, [row(f"t{i}", "draft", draft=i) for i in range(1, 7)])
    only(root, capsys, ["draft-not-allowed: t2", "draft-not-allowed: t3", "draft-not-allowed: t5", "draft-not-allowed: t6"])


def test_draft_length_uses_maxLength_else_600(root, monkeypatch, capsys):  # noqa: F811
    fields = [field("a", "Tell us a", "textarea", maxLength=120), field("b", "Tell us b", "textarea"), field("c", "Tell us c", "textarea")]
    make_request(root, monkeypatch, fields=fields, slots=[])
    write_draft(root, 1, text="a" * 130)
    write_draft(root, 2, text="a" * 601)
    write_draft(root, 3, text="a" * 600)
    write_plan(root, [row("a", "draft", draft=1), row("b", "draft", draft=2), row("c", "draft", draft=3)])
    only(root, capsys, ["draft-1:too-long: a", "draft-2:too-long: b"])
    write_draft(root, 1, text="a" * 120)
    only(root, capsys, ["draft-2:too-long: b"])


def test_draft_rules_are_the_answer_rules_prefixed_with_the_draft_number(planned, capsys):
    (folder(planned) / "draft-1.claims.yaml").unlink()
    only(planned, capsys, ["draft-1:claims-missing: f2", "draft-1:number-not-in-source: f2"])  # no claims file: the 12 has no source either
    write_draft(planned, 1, text="He built team to 12")
    only(planned, capsys, ["draft-1:pronoun: f2"])


def test_a_missing_draft_is_flagged_like_an_empty_one(planned, capsys):
    (folder(planned) / "draft-1.md").unlink()
    (folder(planned) / "draft-1.claims.yaml").unlink()
    only(planned, capsys, ["draft-1:claims-missing: f2", "draft-1:empty: f2"])


def test_rule_key_changed_after_release(planned, capsys):
    assert cli.main(["--root", str(planned), "form-plan", "values", JOB, "1"]) == 0
    write_plan(planned, change(clean_rows(), f4=row("f4", "bank", key="full-name", proposals=["Springfield"]),
                               f3=row("f3", "bank", key="home-city", option="Yes")))
    capsys.readouterr()
    only(planned, capsys, ["key-changed-after-release: f3", "key-changed-after-release: f4"])


def test_the_same_key_after_release_is_fine(planned, capsys):
    assert cli.main(["--root", str(planned), "form-plan", "values", JOB, "1"]) == 0
    capsys.readouterr()
    assert check(planned, capsys)[0] == 0


# ---- what check prints and reads -------------------------------------------------------------------------------------------

def test_check_output_has_no_plan_text(planned, capsys):
    secret = "SECRETWORD"
    rows = change(clean_rows(), f1=row("f1", "bank", key="no-such-key", reason=secret), f3=row("f3", "bank", key="work-auth", option=secret),
                  f6=row("f6", "ask", question=secret * 40, reason=secret), f4=row("f4", "bank", key="home-city", proposals=[secret] * 6))
    rows.append(row(secret, "yours", reason=secret))
    rows.append(row("f8", "copy", key=secret, reason=secret))
    write_plan(planned, rows)
    code, out = check(planned, capsys)
    assert code == 1 and secret not in out.out + out.err and "SECRET" not in out.out.upper()


def test_check_has_no_comp_scan(planned, capsys):
    write_draft(planned, 1, text=f"I built a team to 12 and want {FIGURE} a year")
    code, out = check(planned, capsys)
    write_draft(planned, 1, text="I built a team to 12 and want 8402957 a year")
    control_code, control = check(planned, capsys)
    assert (code, out.out) == (control_code, control.out)  # a different 7-digit number gets the very same answer
    assert FIGURE not in out.out + out.err
    assert (folder(planned) / "draft-1.md").exists() and (folder(planned) / "plan.json").exists()


@pytest.mark.parametrize("where", ["question", "reason", "proposal"])
def test_check_answers_the_same_for_the_figure_and_for_another_number_in_the_plan(planned, capsys, where):
    def rows_with(text):
        return change(clean_rows(), f6=row("f6", "ask", question=text if where == "question" else "Which office?", reason=text if where == "reason" else REASON),
                      f4=row("f4", "bank", key="home-city", proposals=[text if where == "proposal" else "Springfield"]))

    write_plan(planned, rows_with(f"about {FIGURE} a year"))
    code, out = check(planned, capsys)
    write_plan(planned, rows_with("about 8402957 a year"))
    control_code, control = check(planned, capsys)
    assert (code, out.out, out.err) == (control_code, control.out, control.err)


def test_check_needs_a_readable_request_and_plan(root, monkeypatch, capsys):  # noqa: F811
    assert cli.main(["--root", str(root), "form-plan", "check", JOB, "1"]) == 2  # no folder
    make_request(root, monkeypatch)
    capsys.readouterr()
    assert cli.main(["--root", str(root), "form-plan", "check", JOB, "1"]) == 2  # no plan.json yet
    assert capsys.readouterr().err.startswith("error: ")
    for text in ("not json", '{"rows": "x"}', "[]"):
        (folder(root) / "plan.json").write_text(text, encoding="utf-8")
        assert cli.main(["--root", str(root), "form-plan", "check", JOB, "1"]) == 2


def test_check_refuses_a_bad_number_and_a_job_that_is_not_tailored(planned, capsys):
    for bad in ("0", "100", "01", "x"):
        assert cli.main(["--root", str(planned), "form-plan", "check", JOB, bad]) == 2
    job_md = planned / "tracker" / "jobs" / JOB / "job.md"
    job_md.write_text(job_md.read_text(encoding="utf-8").replace("status: tailored", "status: pursue"), encoding="utf-8")
    assert cli.main(["--root", str(planned), "form-plan", "check", JOB, "1"]) == 2


def test_check_needs_no_private_answers_file_unless_a_question_is_masked(planned, capsys, private_answers_file):
    write_plan(planned, change(clean_rows(), f6=row("f6", "yours")))
    private_answers_file(None).unlink()
    assert check(planned, capsys)[0] == 0


# ---- status ----------------------------------------------------------------------------------------------------------------

def test_status_before_the_run_wrote_a_plan_is_none(root, monkeypatch, capsys):  # noqa: F811
    make_request(root, monkeypatch)
    code, data, _ = status(root, capsys)
    assert code == 0 and data == {"state": "none", "rows": [], "findings": [], "drafts": {}, "user": {"answers": {}, "approvals": {}, "choices": {}}}


def test_status_of_a_clean_plan_is_ready_with_rows_and_drafts(planned, capsys):
    code, data, out = status(planned, capsys)
    assert code == 0 and data["state"] == "ready" and data["findings"] == []
    assert [item["id"] for item in data["rows"]] == [r["id"] for r in clean_rows()]
    assert data["rows"][2] == {"id": "f3", "action": "bank", "key": "work-auth", "option": "Yes", "reason": REASON}
    assert data["drafts"] == {"1": {"state": "ready", "findings": [], "text": GOOD_DRAFT, "own": False}}
    assert "Ada Example" not in out.out and COMBO_VALUE not in out.out and "conflict" not in out.out


def test_status_rows_leave_out_proposals_even_when_the_run_proposes_the_banked_value(planned, capsys):
    write_plan(planned, change(clean_rows(), f4=row("f4", "bank", key="home-city", proposals=[COMBO_VALUE, "Springfield"])))
    code, data, out = status(planned, capsys)
    assert data["state"] == "ready" and COMBO_VALUE not in out.out
    assert all("proposals" not in item for item in data["rows"])


def test_status_lists_findings_by_rule_with_their_rows(planned, capsys):
    write_plan(planned, change(clean_rows(), f1=row("f1", "bank", key="nope"), f8=row("f8", "copy", key="nope"), f6=None))
    code, data, _ = status(planned, capsys)
    assert data["state"] == "needs-edits"
    assert data["findings"] == [{"rule": "unknown-key", "rows": ["f1", "f8"]}, {"rule": "missing-row", "rows": ["f6"]}]


def test_status_reports_a_draft_with_findings(planned, capsys):
    write_draft(planned, 1, text="He built team to 12")
    code, data, _ = status(planned, capsys)
    assert data["state"] == "needs-edits" and data["findings"] == [{"rule": "draft-1:pronoun", "rows": ["f2"]}]
    assert data["drafts"]["1"]["state"] == "needs-edits" and data["drafts"]["1"]["findings"] == [{"rule": "pronoun", "claims": []}]
    assert data["drafts"]["1"]["text"] == "He built team to 12"


def test_status_comp_hit_holds_and_deletes(planned, capsys):
    write_draft(planned, 1, text=f"I built a team to 12 and want {FIGURE} a year")
    write_draft(planned, 2)
    code, data, out = status(planned, capsys)
    assert code == 0 and data == {"state": "held", "rows": [], "findings": [], "drafts": {}, "user": {"answers": {}, "approvals": {}, "choices": {}}}
    assert FIGURE not in out.out + out.err
    left = sorted(path.name for path in folder(planned).iterdir())
    assert left == ["bank-index.json", "hint.json", "options.json", "request.json"]


def test_status_comp_hit_in_the_plan_itself_holds(planned, capsys):
    write_plan(planned, change(clean_rows(), f6=row("f6", "ask", question="Is it fine?", reason=f"about {FIGURE} dollars")))
    code, data, _ = status(planned, capsys)
    assert data["state"] == "held" and not (folder(planned) / "plan.json").exists()


def test_status_scans_only_what_the_run_wrote_not_the_numbers_jf_copied_from_the_request(root, monkeypatch, capsys, private_answers_file):  # noqa: F811
    """A field's `maxlength` is copied into request.json as it stands: when it equals the comp figure it must not hold every plan of that form."""
    figure = "250000"  # a 6-digit fixture figure, written only under tmp_path
    private_answers_file({"salary-number": figure})
    make_request(root, monkeypatch, fields=[field("f1", "Tell us about yourself", "textarea", maxLength=int(figure))], slots=[])
    assert figure in (folder(root) / "request.json").read_text(encoding="utf-8")  # the number is there, copied by jf
    write_plan(root, [row("f1", "yours")])
    code, data, _ = status(root, capsys)
    assert code == 0 and data["state"] == "ready"
    assert (folder(root) / "plan.json").exists() and (folder(root) / "request.json").exists()
    write_plan(root, [row("f1", "yours", reason=f"about {figure} dollars")])  # the same number in the run's own text still holds
    code, data, _ = status(root, capsys)
    assert data["state"] == "held" and not (folder(root) / "plan.json").exists()


def test_status_comp_scan_unavailable_exit_2(planned, capsys, private_answers_file):
    private_answers_file(None).unlink()
    code, data, out = status(planned, capsys)
    assert code == 2 and data is None
    assert out.out == "" and out.err.strip() == "error: " + answers.COMP_SCAN_UNAVAILABLE
    assert (folder(planned) / "plan.json").exists() and (folder(planned) / "draft-1.md").exists()


def test_status_marks_conflict_with_hint_key_and_no_value(planned, capsys):
    hint = {item["id"]: item for item in json.loads((folder(planned) / "hint.json").read_text(encoding="utf-8"))}
    assert hint["f3"]["action"] == "fill" and hint["f3"]["key"] == "work-auth" and hint["f3"]["chosen_option"] == "Yes"
    assert hint["f4"]["action"] == "fill" and hint["f4"]["key"] == "home-city"
    rows = change(clean_rows(), f3=row("f3", "bank", key="full-name"), f4=row("f4", "bank", key="full-name", proposals=["Springfield"]))
    write_plan(planned, rows)
    code, data, out = status(planned, capsys)
    by_id = {item["id"]: item for item in data["rows"]}
    assert by_id["f3"]["conflict"] == {"hint_key": "work-auth", "hint_option": "Yes"}
    assert by_id["f4"]["conflict"] == {"hint_key": "home-city"}  # a type-ahead hint carries no option
    assert "conflict" not in by_id["f1"]
    assert COMBO_VALUE not in out.out and "Ada Example" not in out.out


def test_status_marks_a_conflict_in_the_option_alone(planned, capsys):
    write_plan(planned, change(clean_rows(), f3=row("f3", "bank", key="work-auth", option="No")))
    code, data, _ = status(planned, capsys)
    assert {item["id"]: item for item in data["rows"]}["f3"]["conflict"] == {"hint_key": "work-auth", "hint_option": "Yes"}


def test_status_has_no_conflict_when_the_plan_agrees_with_the_exact_hint(planned, capsys):
    code, data, _ = status(planned, capsys)
    assert all("conflict" not in item for item in data["rows"])


def test_status_leaves_out_a_row_with_an_unknown_id_and_keeps_only_known_fields(planned, capsys):
    write_plan(planned, clean_rows() + [row("ghost", "yours"), "junk"])
    code, data, _ = status(planned, capsys)
    assert data["state"] == "needs-edits" and "ghost" not in json.dumps(data)
