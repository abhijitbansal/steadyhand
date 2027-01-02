import json

import pytest

from jobfinder import bank, cli, fillplan, init_workspace

SALARY_VALUE = "100000"


@pytest.fixture
def ws_bank(tmp_path):
    ws = tmp_path / "ws"
    init_workspace.scaffold(ws)
    return bank.load_merged(ws)  # the comp figure comes from the private answers file (autouse in conftest)


def field(label, widget="text", options=None, fid=None):
    return {"id": fid or f"f-{label}", "label": label, "widget": widget, "options": options}


def one(ws_bank, item, ats=None):
    plan = fillplan.plan([item], ats, bank=ws_bank)
    assert len(plan) == 1
    return plan[0]


def test_exact_text_field_is_fill_with_value(ws_bank):
    item = one(ws_bank, field("Email", fid="e1"))
    assert item == {
        "id": "e1", "label": "Email", "widget": "text", "action": "fill", "key": "email",
        "value": "jordan@example.com", "chosen_option": None, "option_texts": None, "reason": item["reason"],
    }
    assert item["reason"]


def test_select_uses_chosen_option(ws_bank, tmp_path):
    entry = bank.Entry(
        key="authorized", question="Authorized?", labels=("authorized to work",), value="Yes", policy="fill",
        ats_options={"greenhouse": {"Yes": ["Yes, I am authorized"]}},
    )
    custom = bank.Bank(entries=(entry,))
    item = one(custom, field("Authorized to work", "select", ["No", "Yes, I am authorized"]), "greenhouse")
    assert item["action"] == "fill"
    assert item["value"] == "Yes"
    assert item["chosen_option"] == "Yes, I am authorized"


def test_select_without_offered_options_is_copy(ws_bank):
    item = one(ws_bank, field("Email", "select", None))
    assert item["action"] == "copy"
    assert item["key"] == "email"
    assert item["value"] is None


def test_checkbox_privacy_ack_is_copy_not_fill(ws_bank):
    resolved = bank.resolve(["I acknowledge the privacy notice"], bank=ws_bank)[0]
    assert resolved["status"] == "exact" and resolved["value"] == "Yes"
    item = one(ws_bank, field("I acknowledge the privacy notice", "checkbox"))
    assert item["action"] == "copy"
    assert item["key"] == "privacy-notice-ack"
    assert item["value"] is None


def test_fill_if_preauthorised_text_field_is_copy(ws_bank):
    item = one(ws_bank, field("Privacy notice", "text"))
    assert item["action"] == "copy"
    assert item["key"] == "privacy-notice-ack"
    assert item["value"] is None and item["chosen_option"] is None


def test_salary_is_copy_without_value(ws_bank):
    fields = [
        field("Salary expectations", "text", fid="s1"),
        field("Salary expectations", "select", ["80000", SALARY_VALUE], fid="s2"),
    ]
    plan = fillplan.plan(fields, None, bank=ws_bank)
    assert [item["action"] for item in plan] == ["copy", "copy"]
    assert all(item["key"] == "salary-expectation" and item["value"] is None for item in plan)
    assert all(item["chosen_option"] is None for item in plan)
    assert SALARY_VALUE not in json.dumps(plan)


def test_fuzzy_is_suggest_without_value(ws_bank):
    resolved = bank.resolve(["Fullname"], bank=ws_bank)[0]
    assert resolved["status"] == "fuzzy"
    item = one(ws_bank, field("Fullname"))
    assert item["action"] == "suggest"
    assert item["key"] == "full-name"
    assert item["value"] is None and item["chosen_option"] is None
    assert "Jordan" not in json.dumps(item)


def _protected_bank():
    return bank.Bank(entries=(
        bank.Entry(key="salary-expectation", question="Salary expectation", labels=("salary expectation",),
                   value="123456", policy="fill", comp=True),
        bank.Entry(key="gender-identity", question="Gender identity", labels=("gender identity",),
                   value="Withheld-Answer", policy="never-fill"),
        bank.Entry(key="veteran-status", question="Veteran status", labels=("veteran status",),
                   value=None, policy="always-ask"),
        bank.Entry(key="privacy-ack", question="Privacy notice acknowledgement", labels=("privacy notice",),
                   value="I acknowledge", policy="fill-if-preauthorised", preauthorised=True),
        bank.Entry(key="city", question="Current city", labels=("current city",), value="Springfield", policy="fill"),
    ))


@pytest.mark.parametrize("label,key", [
    ("Salary expectaton", "salary-expectation"),
    ("Gender idenity", "gender-identity"),
    ("Veteran statuss", "veteran-status"),
    ("Privacy notise", "privacy-ack"),
])
def test_fuzzy_match_to_any_non_fill_policy_entry_carries_no_key(label, key):
    protected = _protected_bank()
    assert bank.resolve([label], bank=protected)[0]["key"] == key  # the fuzzy match does find the entry
    item = one(protected, field(label))
    assert item["action"] == "suggest"
    assert item["key"] is None
    assert item["value"] is None and item["chosen_option"] is None
    assert key not in json.dumps(item) and "123456" not in json.dumps(item)
    assert item["reason"]


def test_fuzzy_match_to_ordinary_entry_still_names_its_key():
    item = one(_protected_bank(), field("Currnt city"))
    assert item["action"] == "suggest" and item["key"] == "city"


def test_exact_comp_row_still_names_its_key_for_copy():
    item = one(_protected_bank(), field("Salary expectation"))
    assert item["action"] == "copy" and item["key"] == "salary-expectation" and item["value"] is None


def test_unknown_label_is_manual(ws_bank):
    item = one(ws_bank, field("Favourite colour of your first pet"))
    assert item["action"] == "manual"
    assert item["key"] is None and item["value"] is None


def test_ambiguous_label_is_manual(ws_bank):
    twice = bank.Bank(entries=(
        bank.Entry(key="a", question="A", labels=("dup",), value="1", policy="fill"),
        bank.Entry(key="b", question="B", labels=("dup",), value="2", policy="fill"),
    ))
    item = one(twice, field("dup"))
    assert item["action"] == "manual" and item["key"] is None and item["value"] is None


@pytest.mark.parametrize("widget", ["date", "file", "checkbox", "combobox", ""])
def test_unfillable_widget_is_copy_when_matched(ws_bank, widget):
    item = one(ws_bank, field("Email", widget))
    assert item["action"] == "copy"
    assert item["key"] == "email"
    assert item["value"] is None


@pytest.mark.parametrize("widget", sorted(fillplan.FILLABLE_WIDGETS - {"select", "radio", "react-select", "typeahead"}))
def test_text_like_widgets_fill(ws_bank, widget):
    assert one(ws_bank, field("Email", widget))["action"] == "fill"


def test_radio_fill_uses_chosen_option(ws_bank):
    custom = bank.Bank(entries=(bank.Entry(key="k", question="Q", labels=("q",), value="Yes", policy="fill"),))
    item = one(custom, field("Q", "radio", ["Yes", "No"]))
    assert item["action"] == "fill" and item["chosen_option"] == "Yes"


def test_select_with_no_matching_option_is_copy(ws_bank):
    custom = bank.Bank(entries=(bank.Entry(key="k", question="Q", labels=("q",), value="Yes", policy="fill"),))
    item = one(custom, field("Q", "select", ["Maybe", "Perhaps"]))
    assert item["action"] == "copy" and item["key"] == "k" and item["value"] is None


@pytest.mark.parametrize("policy", ["always-ask", "never-fill"])
def test_withheld_policies_are_copy(policy):
    custom = bank.Bank(entries=(
        bank.Entry(key="k", question="Q", labels=("q",), value="secret-answer", policy=policy),
    ))
    item = one(custom, field("Q"))
    assert item["action"] == "copy" and item["value"] is None
    assert "secret-answer" not in json.dumps(item)


def test_comp_entry_with_fill_policy_is_still_copy():
    custom = bank.Bank(entries=(
        bank.Entry(key="k", question="Q", labels=("q",), value="424242", policy="fill", comp=True),
    ))
    item = one(custom, field("Q"))
    assert item["action"] == "copy" and item["value"] is None
    assert "424242" not in json.dumps(item)


def test_empty_duplicate_and_500_labels_return_one_item_each(ws_bank):
    labels = ["", "(a", "[", "*", "\\", "名前", "Émail ☃", "   ", "Email", "Email", "\n"]
    fields = [
        field(label, w, fid=f"x{i}-{w}") for i, label in enumerate(labels) for w in ("text", "select", "checkbox")
    ]
    fields += [field(f"Custom question {i}", fid=f"y{i}") for i in range(500)]
    plan = fillplan.plan(fields, "greenhouse", bank=ws_bank)
    assert len(plan) == len(fields) == 33 + 500
    for source, item in zip(fields, plan):
        assert set(item) == {"id", "label", "widget", "action", "key", "value", "chosen_option", "option_texts", "reason"}
        assert (item["id"], item["label"], item["widget"]) == (source["id"], source["label"], source["widget"])
        assert item["action"] in {"fill", "copy", "suggest", "manual"}
        assert isinstance(item["reason"], str)
        if item["action"] != "fill":
            assert item["value"] is None and item["chosen_option"] is None and item["option_texts"] is None
    assert SALARY_VALUE not in json.dumps(plan)


def test_empty_field_list_is_empty_plan(ws_bank):
    assert fillplan.plan([], None, bank=ws_bank) == []


@pytest.mark.parametrize("bad", [
    {"id": "a", "label": "x"},
    {"id": 1, "label": "x", "widget": "text"},
    {"id": "a", "label": None, "widget": "text"},
    {"id": "a", "label": "x", "widget": "text", "options": "yes"},
    {"id": "a", "label": "x", "widget": "text", "options": [1]},
    {"id": "a", "label": "x", "widget": "text", "extra": 1},
    "label",
])
def test_malformed_field_raises_bank_error(ws_bank, bad):
    with pytest.raises(bank.BankError):
        fillplan.plan([bad], None, bank=ws_bank)


@pytest.fixture
def run(tmp_path, capsys):
    ws = tmp_path / "ws"
    init_workspace.scaffold(ws)

    def invoke(*args):
        code = cli.main(["--root", str(ws), "fill-plan", *args])
        captured = capsys.readouterr()
        return code, captured.out, captured.err

    return invoke


def test_cli_fill_plan_prints_json_list_exit_0(run, tmp_path):
    path = tmp_path / "fields.json"
    path.write_text(json.dumps([field("Email"), field("Salary expectations"), field("Unknown thing")]))
    code, out, _ = run("--fields", str(path))
    assert code == 0
    assert [item["action"] for item in json.loads(out)] == ["fill", "copy", "manual"]
    assert SALARY_VALUE not in out


def test_cli_fill_plan_bad_json_exit_2(run, tmp_path):
    path = tmp_path / "fields.json"
    path.write_text("{not json")
    code, out, err = run("--fields", str(path))
    assert code == 2
    assert out == ""
    assert "not valid JSON" in err


def test_cli_fill_plan_wrong_shape_exit_2(run, tmp_path):
    path = tmp_path / "fields.json"
    path.write_text(json.dumps({"id": "a"}))
    code, _, err = run("--fields", str(path))
    assert code == 2 and "list" in err


def test_cli_fill_plan_missing_file_exit_2(run, tmp_path):
    code, _, err = run("--fields", str(tmp_path / "nope.json"))
    assert code == 2 and "cannot read" in err


def test_cli_fill_plan_broken_bank_masks_comp_value_exit_2(run, tmp_path):
    ws = tmp_path / "ws"
    bank_path = ws / "profile" / "answer-bank.yaml"
    text = bank_path.read_text(encoding="utf-8")
    comp_value = "    value: null\n    policy: always-ask\n    comp: true"
    assert comp_value in text
    bank_path.write_text(text.replace(comp_value, comp_value.replace("value: null", "value: '' ]")), encoding="utf-8")
    with pytest.raises(bank.BankError) as raw:
        bank.load_bank(ws)
    assert SALARY_VALUE not in str(raw.value)  # the parser error names line and column, never the source line
    fields = tmp_path / "fields.json"
    fields.write_text(json.dumps([field("Email")]))
    code, out, err = run("--fields", str(fields))
    assert code == 2
    assert out == ""
    assert SALARY_VALUE not in err
    assert "jf bank check" in err


def test_cli_fill_plan_missing_bank_exit_2_fixed_message(run, tmp_path):
    (tmp_path / "ws" / "profile" / "answer-bank.yaml").unlink()
    fields = tmp_path / "fields.json"
    fields.write_text(json.dumps([field("Email")]))
    code, _, err = run("--fields", str(fields))
    assert code == 2 and "answer bank invalid; run jf bank check" in err


def test_duplicate_field_ids_raise_bank_error(ws_bank):
    with pytest.raises(bank.BankError, match="duplicate"):
        fillplan.plan([field("Email", fid="same"), field("Phone", fid="same")], None, bank=ws_bank)


def test_comp_entry_has_distinct_reason(ws_bank):
    withheld = one(ws_bank, field("Salary expectations"))
    fill_policy = one(bank.Bank(entries=(
        bank.Entry(key="k", question="Q", labels=("q",), value="424242", policy="fill", comp=True),
    )), field("Q"))
    for item in (withheld, fill_policy):
        assert item["action"] == "copy"
        assert item["reason"] == "compensation entry: copy only, never autofilled"


@pytest.mark.parametrize("widget", ["Checkbox", "CHECKBOX", " checkbox", "Text", "TEXT", " text", "text ", "Select"])
def test_widget_case_and_whitespace_variants_are_never_fill(ws_bank, widget):
    item = one(ws_bank, field("Email", widget))
    assert item["action"] == "copy"
    assert item["value"] is None


def test_overlong_label_is_manual_without_resolve(ws_bank, monkeypatch):
    def boom(*args, **kwargs):
        raise AssertionError("resolve must not run for an overlong label")

    monkeypatch.setattr(bank, "resolve", boom)
    item = one(ws_bank, field("Email" + " " * fillplan.MAX_LABEL_CHARS, fid="long"))
    assert item["action"] == "manual" and item["key"] is None and item["value"] is None
    assert "too long" in item["reason"]


def test_label_length_boundary(ws_bank):
    at_limit = one(ws_bank, field("a" * fillplan.MAX_LABEL_CHARS))
    assert "too long" not in at_limit["reason"]
    over = one(ws_bank, field("a" * (fillplan.MAX_LABEL_CHARS + 1)))
    assert over["action"] == "manual" and "too long" in over["reason"]


def test_label_at_limit_still_reaches_resolve(ws_bank, monkeypatch):
    calls = []
    real = bank.resolve
    monkeypatch.setattr(bank, "resolve", lambda *a, **k: calls.append(1) or real(*a, **k))
    one(ws_bank, field("a" * fillplan.MAX_LABEL_CHARS))
    one(ws_bank, field("a" * (fillplan.MAX_LABEL_CHARS + 1)))
    assert calls == [1]


def test_cli_fill_plan_duplicate_ids_exit_2_no_stdout(run, tmp_path):
    path = tmp_path / "fields.json"
    path.write_text(json.dumps([field("Email", fid="same"), field("Phone", fid="same")]))
    code, out, err = run("--fields", str(path))
    assert code == 2 and out == "" and "duplicate field id" in err


def test_cli_fill_plan_masks_a_bank_error_that_carries_a_salary_value(run, tmp_path, monkeypatch):
    fields = tmp_path / "fields.json"
    fields.write_text(json.dumps([field("Email")]))

    def boom(root):
        raise bank.BankError(f"{root}: invalid YAML: value: '{SALARY_VALUE}' ]")

    monkeypatch.setattr(bank, "load_bank", boom)
    code, out, err = run("--fields", str(fields))
    assert code == 2 and out == ""
    assert SALARY_VALUE not in err
    assert err.strip() == "error: answer bank invalid; run jf bank check"


# --- dropdowns whose options only render when opened (react-select, typeahead; owner ruling 2026-11-28) ---

def _country_bank(policy="fill", comp=False):
    entry = bank.Entry(
        key="work-country", question="Work country", labels=("what country would you be working from",), value="United States",
        policy=policy, comp=comp,
        ats_options={"greenhouse": {"United States": ["1 - United States"]}, "*": {"United States": ["United States of America", "1 - United States"]}},
    )
    return bank.Bank(entries=(entry,))


@pytest.mark.parametrize("widget", ["react-select", "typeahead"])
def test_combo_without_options_fills_with_the_preferred_option_texts(widget):
    item = one(_country_bank(), field("What country would you be working from", widget), "greenhouse")
    assert item["action"] == "fill"
    assert item["value"] == "United States"
    assert item["chosen_option"] is None
    # vendor texts first, then any vendor, then the banked value itself; each text once
    assert item["option_texts"] == ["1 - United States", "United States of America", "United States"]


@pytest.mark.parametrize("widget", ["react-select", "typeahead"])
def test_combo_with_scanned_options_uses_the_chosen_option(widget):
    options = ["2 - Canada", "1 - United States"]
    item = one(_country_bank(), field("What country would you be working from", widget, options), "greenhouse")
    assert item["action"] == "fill" and item["chosen_option"] == "1 - United States"
    assert item["option_texts"] == ["1 - United States"]


def test_combo_with_scanned_options_and_no_match_is_copy():
    item = one(_country_bank(), field("What country would you be working from", "react-select", ["Mars"]), "greenhouse")
    assert item["action"] == "copy" and item["value"] is None and item["option_texts"] is None


def test_a_dropdown_never_takes_the_nearest_option_and_a_select_still_does():
    options = ["United Statess", "Canada"]
    label = "What country would you be working from"
    assert one(_country_bank(), field(label, "select", options), "ashby")["chosen_option"] == "United Statess"
    item = one(_country_bank(), field(label, "react-select", options), "ashby")
    assert item["action"] == "copy" and item["chosen_option"] is None and item["option_texts"] is None


@pytest.mark.parametrize("policy", ["always-ask", "never-fill", "fill-if-preauthorised"])
def test_combo_with_a_withheld_policy_is_copy_without_texts(policy):
    item = one(_country_bank(policy=policy), field("What country would you be working from", "react-select"))
    assert item["action"] == "copy" and item["value"] is None and item["option_texts"] is None


def test_combo_comp_entry_is_copy_without_texts():
    item = one(_country_bank(comp=True), field("What country would you be working from", "typeahead"))
    assert item["action"] == "copy" and item["value"] is None and item["option_texts"] is None


def test_fuzzy_combo_is_suggest_without_texts(ws_bank):
    item = one(ws_bank, field("Emial adress please", "react-select"))
    assert item["action"] in ("suggest", "manual") and item["option_texts"] is None


@pytest.mark.parametrize("widget", ["text", "textarea", "select", "radio", "checkbox"])
def test_option_texts_is_null_for_every_other_widget(ws_bank, widget):
    item = one(ws_bank, field("Email", widget, ["jordan@example.com"]))
    assert item["option_texts"] is None
