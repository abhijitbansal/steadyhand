"""`jf form-plan values`: the one place a run may get bank values, per field, only for option fields.

A select or radio whose option `jf` can match itself gets the option text and no value; a select or radio it cannot match, and every
react-select or typeahead, gets `{field_id, key, value}` (non-comp `fill` entries only, never the comp figure, at most 30 values per plan
number, ever). `values.json` is append-only: a field keeps the key it was first released under.
"""
import io
import json

import pytest

from jobfinder import cli, formplan_values
from tests.test_formplan_request import BANK, FIGURE, JOB, COMBO_VALUE, LITERAL, field, inventory, plans_dir
from tests.test_formplan_request import root  # noqa: F401  (fixture)

EXTRA = f"""\
  - key: ask-me
    question: Ask me
    labels: ['ask me']
    value: asked-value-1
    policy: always-ask
  - key: pre-auth
    question: Pre-authorised only
    labels: ['pre auth']
    value: preauth-value-1
    policy: fill-if-preauthorised
  - key: exact-figure
    question: Exact figure holder
    labels: ['exact figure']
    value: '{FIGURE}'
    policy: fill
  - key: ask-fallback
    question: Strict option entry
    labels: ['strict']
    value: Remote
    policy: fill
    fallback: ask
"""


@pytest.fixture(autouse=True)
def extra_bank(root):  # noqa: F811
    (root / "profile" / "answer-bank.yaml").write_text(BANK + EXTRA, encoding="utf-8")


def make_request(root, monkeypatch, fields):
    monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps(inventory(fields=fields))))
    assert cli.main(["--root", str(root), "form-plan", "request", JOB]) == 0


def write_plan(root, rows, n=1):
    (plans_dir(root) / str(n) / "plan.json").write_text(json.dumps({"rows": rows}), encoding="utf-8")


def bank_row(id_, key):
    return {"id": id_, "action": "bank", "key": key}


def values(root, monkeypatch, n=1):
    return cli.main(["--root", str(root), "form-plan", "values", JOB, str(n)])


def stored(root, n=1):
    path = plans_dir(root) / str(n) / "values.json"
    return json.loads(path.read_text(encoding="utf-8"))["rows"] if path.exists() else []


def plan_and_run(root, monkeypatch, fields, rows):
    make_request(root, monkeypatch, fields)
    write_plan(root, rows)
    return values(root, monkeypatch)


def test_text_field_gets_no_value(root, monkeypatch):
    assert plan_and_run(root, monkeypatch, [field("f1", "Full name")], [bank_row("f1", "full-name")]) == 0
    assert stored(root) == []


def test_select_matched_by_jf_gets_option_not_value(root, monkeypatch):
    fields = [field("f1", "Authorized to work?", "select", options=["No", "Yes"])]
    assert plan_and_run(root, monkeypatch, fields, [bank_row("f1", "work-auth")]) == 0
    assert stored(root) == [{"field_id": "f1", "key": "work-auth", "option": "Yes"}]
    assert "value" not in stored(root)[0]


def test_radio_matched_by_jf_gets_option_not_value(root, monkeypatch):
    fields = [field("f1", "Authorized to work?", "radio", options=["yes", "no"])]
    assert plan_and_run(root, monkeypatch, fields, [bank_row("f1", "work-auth")]) == 0
    assert stored(root) == [{"field_id": "f1", "key": "work-auth", "option": "yes"}]


def test_select_unmatched_gets_value(root, monkeypatch):
    fields = [field("f1", "Where do you work?", "select", options=["Hybrid", "Onsite"])]
    assert plan_and_run(root, monkeypatch, fields, [bank_row("f1", "ask-fallback")]) == 0
    assert stored(root) == [{"field_id": "f1", "key": "ask-fallback", "value": "Remote"}]


def test_select_or_radio_without_scanned_options_gets_nothing(root, monkeypatch):
    """`check` answers a select or radio with no scanned option `option-not-offered` (the row must be `copy`), so a value for it would only spend one of the
    30 rows and show the run an answer for a field it cannot fill; the command file tells the run to use `copy`."""
    fields = [field("f1", "Authorized?", "select"), field("f2", "Also authorized?", "radio", options=[]), field("f3", "City", "typeahead")]
    assert plan_and_run(root, monkeypatch, fields, [bank_row("f1", "work-auth"), bank_row("f2", "work-auth"), bank_row("f3", "home-city")]) == 0
    assert stored(root) == [{"field_id": "f3", "key": "home-city", "value": COMBO_VALUE}]  # the type-ahead still gets its value: it lists its options only once opened


def test_typeahead_with_no_options_read_gets_value(root, monkeypatch):
    fields = [field("f1", "City", "typeahead"), field("f2", "City too", "react-select", options=[])]
    assert plan_and_run(root, monkeypatch, fields, [bank_row("f1", "home-city"), bank_row("f2", "home-city")]) == 0
    assert stored(root) == [
        {"field_id": "f1", "key": "home-city", "value": COMBO_VALUE},
        {"field_id": "f2", "key": "home-city", "value": COMBO_VALUE},
    ]


def test_dropdown_matched_by_jf_gets_option_not_value(root, monkeypatch):
    fields = [field("f1", "City", "react-select", options=["Springfield", "Other"]), field("f2", "Where do you work?", "typeahead", options=["Hybrid", "Onsite"])]
    assert plan_and_run(root, monkeypatch, fields, [bank_row("f1", "home-city"), bank_row("f2", "ask-fallback")]) == 0
    assert stored(root) == [{"field_id": "f1", "key": "home-city", "option": "Springfield"}, {"field_id": "f2", "key": "ask-fallback", "value": "Remote"}]


def test_comp_key_never_written(root, monkeypatch, capsys):
    fields = [field("f1", "Pay", "typeahead"), field("f2", "Pay select", "select", options=["a", "b"])]
    assert plan_and_run(root, monkeypatch, fields, [bank_row("f1", "salary-number"), bank_row("f2", "salary-number")]) == 0
    assert stored(root) == []
    assert FIGURE not in (plans_dir(root) / "1" / "values.json").read_text(encoding="utf-8")


def test_copy_only_or_always_ask_key_never_written(root, monkeypatch):
    fields = [field(f"f{i}", "City", "typeahead") for i in range(1, 4)]
    rows = [bank_row("f1", "private-phone"), bank_row("f2", "ask-me"), bank_row("f3", "pre-auth")]
    assert plan_and_run(root, monkeypatch, fields, rows) == 0
    assert stored(root) == []
    text = (plans_dir(root) / "1" / "values.json").read_text(encoding="utf-8")
    assert LITERAL not in text and "asked-value-1" not in text and "preauth-value-1" not in text


def test_value_equal_to_comp_figure_never_written(root, monkeypatch):
    fields = [field("f1", "A", "typeahead"), field("f2", "B", "typeahead")]
    assert plan_and_run(root, monkeypatch, fields, [bank_row("f1", "exact-figure"), bank_row("f2", "sneaky")]) == 0
    assert stored(root) == []


def test_unknown_key_unknown_id_and_non_bank_rows_release_nothing(root, monkeypatch):
    fields = [field("f1", "City", "typeahead"), field("f2", "City", "typeahead")]
    rows = [bank_row("f1", "no-such-key"), bank_row("ghost", "home-city"), {"id": "f2", "action": "yours", "key": "home-city"}, "junk", {"id": 3}]
    assert plan_and_run(root, monkeypatch, fields, rows) == 0
    assert stored(root) == []


def test_withheld_label_releases_nothing(root, monkeypatch):
    """Defence in depth: `request` now refuses a form with a withheld label, so the marker is put on disk by hand (a request.json an older plan left)."""
    fields = [field("f1", "Call me", "typeahead"), field("f2", "City", "typeahead")]
    make_request(root, monkeypatch, fields)
    path = plans_dir(root) / "1" / "request.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    data["fields"][0].update(label="[withheld]", options=None, context=None)
    path.write_text(json.dumps(data), encoding="utf-8")
    write_plan(root, [bank_row("f1", "home-city"), bank_row("f2", "home-city")])
    assert values(root, monkeypatch) == 0
    assert [row["field_id"] for row in stored(root)] == ["f2"]


def test_a_field_check_forces_to_yours_releases_nothing(root, monkeypatch):
    """`check` rejects a bank row on an EEO, consent or checkbox field (`must-be-yours`), by label or by context, so `values` must not release a value for it
    either: the release would spend one of the 30 rows, freeze the key and show the run an answer for a field it must leave to the applicant."""
    fields = [
        field("f1", "Gender", "select", options=["Female", "Male", "Prefer not to say"]),
        field("f2", "Select", "radio", options=["Yes", "No"], context="I certify that the above is true"),
        field("f3", "Your answer", "typeahead", context="Veteran status"),
        field("f4", "I agree to the terms", "checkbox"),
        field("f5", "Authorized to work?", "select", options=["Yes", "No"]),  # the control: an ordinary field is still released
    ]
    rows = [bank_row(f"f{i}", "work-auth") for i in range(1, 6)]
    assert plan_and_run(root, monkeypatch, fields, rows) == 0
    assert stored(root) == [{"field_id": "f5", "key": "work-auth", "option": "Yes"}]


def many_fields(count):
    return [field(f"f{i}", "City", "typeahead") for i in range(count)]


def test_cap_30_rows(root, monkeypatch, capsys):
    rows = [bank_row(f"f{i}", "home-city") for i in range(40)]
    assert plan_and_run(root, monkeypatch, many_fields(40), rows) == 0
    assert len(stored(root)) == 30
    assert capsys.readouterr().out.endswith("values: 30 rows\n")


def test_cap_counts_across_calls(root, monkeypatch):
    make_request(root, monkeypatch, many_fields(40))
    write_plan(root, [bank_row(f"f{i}", "home-city") for i in range(20)])
    assert values(root, monkeypatch) == 0
    write_plan(root, [bank_row(f"f{i}", "home-city") for i in range(40)])
    assert values(root, monkeypatch) == 0
    assert [row["field_id"] for row in stored(root)] == [f"f{i}" for i in range(30)]
    write_plan(root, [bank_row(f"f{i}", "full-name") for i in range(30, 40)])
    assert values(root, monkeypatch) == 0
    assert len(stored(root)) == 30


def test_second_call_with_remapped_keys_releases_nothing_new_for_those_fields(root, monkeypatch):
    fields = [field("f1", "City", "typeahead"), field("f2", "Auth", "typeahead")]
    make_request(root, monkeypatch, fields)
    write_plan(root, [bank_row("f1", "home-city"), bank_row("f2", "work-auth")])
    assert values(root, monkeypatch) == 0
    first = stored(root)
    write_plan(root, [bank_row("f1", "full-name"), bank_row("f2", "home-city")])
    assert values(root, monkeypatch) == 0
    assert stored(root) == first
    assert formplan_values.released(root, JOB, 1) == {"f1": "home-city", "f2": "work-auth"}
    assert "Ada Example" not in (plans_dir(root) / "1" / "values.json").read_text(encoding="utf-8")


def test_a_matched_option_freezes_the_field_too(root, monkeypatch):
    fields = [field("f1", "Authorized to work?", "select", options=["Yes", "No"])]
    make_request(root, monkeypatch, fields)
    write_plan(root, [bank_row("f1", "work-auth")])
    assert values(root, monkeypatch) == 0
    write_plan(root, [bank_row("f1", "ask-fallback")])
    assert values(root, monkeypatch) == 0
    assert stored(root) == [{"field_id": "f1", "key": "work-auth", "option": "Yes"}]


def test_repeated_call_is_idempotent(root, monkeypatch):
    make_request(root, monkeypatch, [field("f1", "City", "typeahead")])
    write_plan(root, [bank_row("f1", "home-city")])
    assert values(root, monkeypatch) == 0
    assert values(root, monkeypatch) == 0
    assert len(stored(root)) == 1


def test_released_is_empty_without_values_file(root, monkeypatch):
    make_request(root, monkeypatch, [field("f1", "City", "typeahead")])
    assert formplan_values.released(root, JOB, 1) == {}


def test_stdout_holds_no_value(root, monkeypatch, capsys):
    fields = [field("f1", "City", "typeahead")]
    make_request(root, monkeypatch, fields)
    capsys.readouterr()
    write_plan(root, [bank_row("f1", "home-city")])
    assert values(root, monkeypatch) == 0
    captured = capsys.readouterr()
    assert captured.out == "values: 1 rows\n"
    assert captured.err == "" and COMBO_VALUE not in captured.out


def test_missing_plan_exit_2(root, monkeypatch, capsys):
    make_request(root, monkeypatch, [field("f1", "City", "typeahead")])
    capsys.readouterr()
    assert values(root, monkeypatch) == 2
    assert capsys.readouterr().err.startswith("error: ")


def test_malformed_plan_exit_2(root, monkeypatch, capsys):
    make_request(root, monkeypatch, [field("f1", "City", "typeahead")])
    (plans_dir(root) / "1" / "plan.json").write_text("not json", encoding="utf-8")
    assert values(root, monkeypatch) == 2
    (plans_dir(root) / "1" / "plan.json").write_text('{"rows": "x"}', encoding="utf-8")
    assert values(root, monkeypatch) == 2
    assert stored(root) == []


def test_corrupt_values_file_exit_2_and_untouched(root, monkeypatch):
    make_request(root, monkeypatch, [field("f1", "City", "typeahead")])
    write_plan(root, [bank_row("f1", "home-city")])
    path = plans_dir(root) / "1" / "values.json"
    path.write_text("garbage", encoding="utf-8")
    assert values(root, monkeypatch) == 2
    assert path.read_text(encoding="utf-8") == "garbage"


def test_missing_request_exit_2(root, monkeypatch):
    (plans_dir(root) / "1").mkdir(parents=True)
    write_plan(root, [bank_row("f1", "home-city")])
    assert values(root, monkeypatch) == 2


def test_job_not_tailored_exit_2(root, monkeypatch, capsys):
    make_request(root, monkeypatch, [field("f1", "City", "typeahead")])
    write_plan(root, [bank_row("f1", "home-city")])
    job_md = root / "tracker" / "jobs" / JOB / "job.md"
    job_md.write_text(job_md.read_text(encoding="utf-8").replace("status: tailored", "status: pursue"), encoding="utf-8")
    capsys.readouterr()
    assert values(root, monkeypatch) == 2
    assert "tailored" in capsys.readouterr().err
    assert stored(root) == []


def test_missing_private_file_exit_2(root, monkeypatch, capsys, private_answers_file):
    make_request(root, monkeypatch, [field("f1", "City", "typeahead")])
    write_plan(root, [bank_row("f1", "home-city")])
    private_answers_file(None).unlink()
    capsys.readouterr()
    assert values(root, monkeypatch) == 2
    err = capsys.readouterr().err
    assert err.startswith("error: ") and FIGURE not in err
    assert stored(root) == []


def test_bad_number_exit_2(root, monkeypatch):
    for bad in ("0", "100", "01", "x"):
        assert cli.main(["--root", str(root), "form-plan", "values", JOB, bad]) == 2


def test_values_file_is_replaced_whole_and_has_no_temp_left(root, monkeypatch):
    make_request(root, monkeypatch, [field("f1", "City", "typeahead")])
    write_plan(root, [bank_row("f1", "home-city")])
    assert values(root, monkeypatch) == 0
    names = sorted(p.name for p in (plans_dir(root) / "1").iterdir())
    assert "values.json" in names and not [n for n in names if n.endswith(".tmp")]


def option_fields(count):
    return [field(f"f{i}", "Authorized to work?", "select", options=["Yes", "No"]) for i in range(count)]


def test_cap_30_rows_counts_option_rows(root, monkeypatch, capsys):
    rows = [bank_row(f"f{i}", "work-auth") for i in range(35)]
    assert plan_and_run(root, monkeypatch, option_fields(35), rows) == 0
    assert len(stored(root)) == 30
    assert all("option" in row and "value" not in row for row in stored(root))
    assert capsys.readouterr().out.endswith("values: 30 rows\n")


def test_option_and_value_rows_share_one_cap_across_calls(root, monkeypatch):
    fields = option_fields(20) + [field(f"t{i}", "City", "typeahead") for i in range(20)]
    make_request(root, monkeypatch, fields)
    write_plan(root, [bank_row(f"f{i}", "work-auth") for i in range(20)])
    assert values(root, monkeypatch) == 0
    write_plan(root, [bank_row(f"t{i}", "home-city") for i in range(20)])
    assert values(root, monkeypatch) == 0
    rows = stored(root)
    assert len(rows) == 30 and sum("value" in row for row in rows) == 10
