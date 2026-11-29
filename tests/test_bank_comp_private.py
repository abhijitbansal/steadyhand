"""The `comp: true` figure lives in the private answers file, not in the tracked bank: how every reader sees it.

Fictional figures only. Assertions never print or compare a figure in a message that could be shown.
"""
import json
import re

import pytest

from jobfinder import bank, cli, comp_scan, fillplan, init_workspace, localdata, private_answers, validate

FIGURE = "7391846"
KEY = "salary-number"

BANK_TEXT = """\
version: 1
entries:
  - key: full-name
    question: Full name
    labels: ['(?:full |legal )?name']
    value: Ada Example
    policy: fill
  - key: salary-text
    question: Salary in words
    labels: ['salary in words']
    value: placeholder
    policy: fill
  - key: salary-number
    question: Salary expectations (number required)
    labels: ['salary expectations? \\(number\\)']
    value: {value}
    policy: fill
    comp: true
    effective_from: 2026-10-19
    note: user-authored
"""


def make_root(tmp_path, value="null"):
    root = tmp_path / "ws"
    (root / "profile").mkdir(parents=True)
    (root / bank.BANK_PATH).write_text(BANK_TEXT.format(value=value), encoding="utf-8")
    (root / bank.ANSWERS_PATH).write_text(bank.render_markdown(bank.load_bank(root)), encoding="utf-8")
    return root


def run(root, *args):
    return cli.main(["--root", str(root), *args])


def test_comp_entry_with_no_value_parses_even_with_policy_fill(tmp_path):
    root = make_root(tmp_path)
    comp = bank.load_bank(root).get(KEY)
    assert comp.comp is True and comp.value is None and comp.policy == "fill"


def test_non_comp_fill_entry_still_requires_a_value():
    text = "version: 1\nentries:\n  - key: a\n    question: A\n    labels: ['a']\n    value: null\n    policy: fill\n"
    with pytest.raises(bank.BankError, match="requires a value"):
        bank.parse_bank(text)


def test_with_private_overlays_comp_entries_by_key_only(tmp_path, private_answers_file):
    private_answers_file({KEY: FIGURE, "full-name": "Not Ada"})
    merged = bank.load_merged(make_root(tmp_path))
    assert merged.get(KEY).value == FIGURE
    assert merged.get("full-name").value == "Ada Example"  # a non-comp entry is never overlaid


def test_load_bank_stays_the_tracked_view(tmp_path, private_answers_file):
    private_answers_file({KEY: FIGURE})
    assert bank.load_bank(make_root(tmp_path)).get(KEY).value is None


def test_load_merged_raises_naming_key_and_path_when_the_file_lacks_the_key(tmp_path, private_answers_file):
    where = private_answers_file({"other": "x"})
    with pytest.raises(private_answers.PrivateAnswersMissing) as caught:
        bank.load_merged(make_root(tmp_path))
    assert KEY in str(caught.value) and str(where) in str(caught.value)


def test_load_merged_raises_when_the_file_is_absent(tmp_path, private_answers_file):
    private_answers_file(None)
    with pytest.raises(private_answers.PrivateAnswersMissing):
        bank.load_merged(make_root(tmp_path))


def test_missing_ok_yields_a_comp_entry_without_a_value(tmp_path, private_answers_file):
    private_answers_file(None)
    assert bank.load_merged(make_root(tmp_path), missing_ok=True).get(KEY).value is None


def test_a_bank_without_a_comp_entry_never_needs_the_file(tmp_path, private_answers_file):
    private_answers_file(None)
    root = tmp_path / "ws"
    (root / "profile").mkdir(parents=True)
    (root / bank.BANK_PATH).write_text(
        "version: 1\nentries:\n  - key: a\n    question: A\n    labels: ['a']\n    value: x\n    policy: fill\n", encoding="utf-8")
    assert bank.load_merged(root).get("a").value == "x"


def test_a_tracked_value_is_still_read_until_privatized(tmp_path, private_answers_file):
    private_answers_file(None)
    assert bank.load_merged(make_root(tmp_path, value=f"'{FIGURE}'")).get(KEY).value == FIGURE


def test_render_writes_the_placeholder_even_when_the_tracked_value_is_set(tmp_path):
    root = make_root(tmp_path, value=f"'{FIGURE}'")
    markdown = bank.render_markdown(bank.load_bank(root))
    assert private_answers.SYMBOLIC_PATH in markdown
    assert FIGURE not in markdown and not re.search(r"\d{5,}", markdown)


def test_render_is_machine_independent(tmp_path, private_answers_file):
    root = make_root(tmp_path)
    private_answers_file(None)
    without = bank.render_markdown(bank.load_bank(root))
    private_answers_file({KEY: FIGURE})
    assert bank.render_markdown(bank.load_bank(root)) == without


def test_validate_errors_on_a_tracked_comp_value_naming_the_fix(tmp_path):
    errors = bank.validate_errors(make_root(tmp_path, value=f"'{FIGURE}'"))
    assert any("privatize-comp" in e and "entries[2].value" in e for e in errors)
    assert not any(FIGURE in e for e in errors)


def test_validate_is_silent_on_a_blank_comp_value_even_with_no_private_file(tmp_path, private_answers_file):
    private_answers_file(None)
    assert bank.validate_errors(make_root(tmp_path)) == []


def test_validate_still_reports_a_non_comp_entry_holding_the_private_figure(tmp_path, private_answers_file):
    private_answers_file({KEY: FIGURE})
    root = make_root(tmp_path)
    text = (root / bank.BANK_PATH).read_text(encoding="utf-8").replace("value: placeholder", f"value: '{FIGURE}'")
    (root / bank.BANK_PATH).write_text(text, encoding="utf-8")
    (root / bank.ANSWERS_PATH).write_text(bank.render_markdown(bank.load_bank(root)), encoding="utf-8")
    errors = bank.validate_errors(root)
    assert any("entries[1].value holds the compensation figure" in e for e in errors)


def test_set_and_add_refuse_when_the_figure_cannot_be_checked(tmp_path, private_answers_file, capsys):
    where = private_answers_file(None)
    root = make_root(tmp_path)
    before = (root / bank.BANK_PATH).read_text(encoding="utf-8")
    assert run(root, "bank", "set", "full-name", "--value", "Someone") == 2
    assert run(root, "bank", "add", "--key", "x", "--label-text", "x", "--value", "y") == 2
    err = capsys.readouterr().err
    assert "cannot check the text against the compensation figure" in err and str(where) in err
    assert (root / bank.BANK_PATH).read_text(encoding="utf-8") == before


def test_set_without_a_checked_field_still_works_with_no_private_file(tmp_path, private_answers_file):
    private_answers_file(None)
    root = make_root(tmp_path)
    assert run(root, "bank", "set", "salary-text", "--policy", "fill") == 0
    assert run(root, "bank", "remove", "salary-text") == 0


def test_resolve_of_the_comp_label_with_no_value_needs_a_human(tmp_path, private_answers_file, tmp_path_factory):
    private_answers_file(None)
    root = make_root(tmp_path)
    results = bank.resolve(["Salary expectations (number)"], bank=bank.load_guarded(root, missing_ok=True))
    assert results[0]["status"] == "needs-human" and results[0]["value"] is None and results[0]["suggestion"] is None


def test_resolve_cli_with_no_private_file_does_not_error(tmp_path, private_answers_file, capsys):
    private_answers_file(None)
    root = make_root(tmp_path)
    fields = tmp_path / "labels.json"
    fields.write_text(json.dumps(["Full name", "Salary expectations (number)"]), encoding="utf-8")
    assert run(root, "bank", "resolve", "--fields", str(fields)) == 1
    results = json.loads(capsys.readouterr().out)
    assert [r["status"] for r in results] == ["exact", "needs-human"]


def test_show_prints_the_private_value_only_for_the_owner_terminal(tmp_path, private_answers_file, capsys):
    private_answers_file({KEY: FIGURE})
    root = make_root(tmp_path)
    assert run(root, "bank", "show", "--key", KEY, "--value-only") == 0
    assert json.loads(capsys.readouterr().out) == {"key": KEY, "comp": True, "value": FIGURE}


def test_show_with_no_private_file_notes_the_path_and_still_exits_0(tmp_path, private_answers_file, capsys):
    where = private_answers_file(None)
    root = make_root(tmp_path)
    assert run(root, "bank", "show", "--key", KEY) == 0
    captured = capsys.readouterr()
    assert json.loads(captured.out)["value"] is None and str(where) in captured.err


def test_fill_plan_copies_the_comp_field_and_names_the_missing_file(tmp_path, private_answers_file, capsys):
    where = private_answers_file(None)
    root = make_root(tmp_path)
    fields = tmp_path / "fields.json"
    fields.write_text(json.dumps([
        {"id": "a", "label": "Full name", "widget": "text"},
        {"id": "b", "label": "Salary expectations (number)", "widget": "text"},
    ]), encoding="utf-8")
    assert run(root, "fill-plan", "--fields", str(fields)) == 0
    items = json.loads(capsys.readouterr().out)
    assert items[0]["action"] == "fill" and items[0]["value"] == "Ada Example"
    assert items[1]["action"] == "copy" and items[1]["value"] is None
    assert private_answers.SYMBOLIC_PATH in items[1]["reason"] and str(where) not in items[1]["reason"]


def test_fill_plan_never_carries_the_private_figure(tmp_path, private_answers_file, capsys):
    private_answers_file({KEY: FIGURE})
    root = make_root(tmp_path)
    fields = tmp_path / "fields.json"
    fields.write_text(json.dumps([{"id": "b", "label": "Salary expectations (number)", "widget": "text"}]), encoding="utf-8")
    assert run(root, "fill-plan", "--fields", str(fields)) == 0
    out = capsys.readouterr().out
    assert FIGURE not in out and json.loads(out)[0]["action"] == "copy"


def test_comp_scan_refuses_when_the_private_file_is_missing(tmp_path, private_answers_file):
    private_answers_file(None)
    findings = comp_scan.comp_findings(make_root(tmp_path), {"cover.md": "hello"})
    assert findings == [comp_scan.PRIVATE_MISSING]
    assert private_answers.SYMBOLIC_PATH in comp_scan.PRIVATE_MISSING


def test_comp_scan_still_catches_the_private_figure(tmp_path, private_answers_file):
    private_answers_file({KEY: FIGURE})
    root = make_root(tmp_path)
    assert comp_scan.comp_findings(root, {"cover.md": f"I want {FIGURE}", "resume.md": "fine"}) == [
        "compensation value found in cover.md"]


def test_the_comp_literal_matcher_sees_the_private_figure(tmp_path, private_answers_file):
    private_answers_file({KEY: FIGURE})
    has_comp = localdata.comp_literal_matcher(make_root(tmp_path))
    assert has_comp(f"target {FIGURE[:1]},{FIGURE[1:4]},{FIGURE[4:]}") and not has_comp("nothing here")


def test_pending_edit_audit_uses_the_private_figure(tmp_path, private_answers_file):
    private_answers_file({KEY: FIGURE})
    root = make_root(tmp_path)
    assert localdata.text_would_fail_audit(root, f"label {FIGURE}")


def test_bundle_audit_catches_the_private_figure_in_a_message_body(tmp_path, private_answers_file):
    private_answers_file({KEY: FIGURE})
    root = make_root(tmp_path)
    bundle = {"jobs": [{"messages": [{"channel": "ats-form", "body": f"expecting {FIGURE}", "subject": "s"}]}]}
    findings = localdata.audit_findings(bundle, root)
    assert any("answer-bank value of 'salary-number'" in f for f in findings) and not any(FIGURE in f for f in findings)


def test_bank_rows_show_the_comp_row_as_having_a_value_when_the_private_file_holds_it(tmp_path, private_answers_file):
    private_answers_file({KEY: FIGURE})
    rows = {r["key"]: r for r in localdata._bank_rows(localdata._guarded_bank(make_root(tmp_path)))}
    assert rows[KEY]["comp"] is True and rows[KEY]["has_value"] is True


@pytest.fixture
def example_root(tmp_path):
    root = tmp_path / "example"
    init_workspace.scaffold(root)
    return root


def test_local_data_exits_2_naming_the_path_when_the_private_file_is_missing(example_root, private_answers_file, capsys):
    where = private_answers_file(None)
    assert run(example_root, "local-data") == 2
    err = capsys.readouterr().err
    assert str(where) in err and "100000" not in err


def test_local_data_runs_with_the_private_file(example_root, capsys):
    assert run(example_root, "local-data") == 0
    assert "100000" not in capsys.readouterr().out


def test_validate_warns_about_a_missing_private_file_locally(example_root, private_answers_file, monkeypatch):
    where = private_answers_file(None)
    monkeypatch.delenv("CI", raising=False)
    warning = validate.private_answers_warning(example_root)
    assert warning and str(where) in warning and "is missing" in warning and "salary-expectation" in warning
    assert "100000" not in warning


def test_validate_does_not_warn_when_the_file_holds_the_key(example_root, monkeypatch):
    monkeypatch.delenv("CI", raising=False)
    assert validate.private_answers_warning(example_root) is None


def test_validate_warns_when_the_file_lacks_the_key(example_root, private_answers_file, monkeypatch):
    private_answers_file({"other": "x"})
    monkeypatch.delenv("CI", raising=False)
    warning = validate.private_answers_warning(example_root)
    assert warning and "does not hold" in warning and "salary-expectation" in warning


def test_validate_does_not_warn_in_ci(example_root, private_answers_file, monkeypatch):
    private_answers_file(None)
    monkeypatch.setenv("CI", "true")
    assert validate.private_answers_warning(example_root) is None


def test_validate_does_not_warn_without_a_comp_entry(tmp_path, private_answers_file, monkeypatch):
    private_answers_file(None)
    monkeypatch.delenv("CI", raising=False)
    root = tmp_path / "ws"
    (root / "profile").mkdir(parents=True)
    (root / bank.BANK_PATH).write_text(
        "version: 1\nentries:\n  - key: a\n    question: A\n    labels: ['a']\n    value: x\n    policy: fill\n", encoding="utf-8")
    assert validate.private_answers_warning(root) is None


def test_validate_error_for_a_tracked_value_runs_in_ci_too(tmp_path, private_answers_file, monkeypatch, capsys):
    private_answers_file(None)
    monkeypatch.setenv("CI", "true")
    root = make_root(tmp_path, value=f"'{FIGURE}'")
    assert run(root, "validate") == 1
    assert "privatize-comp" in capsys.readouterr().out


def test_fill_plan_reason_constant_names_the_file():
    assert private_answers.SYMBOLIC_PATH in fillplan.COMP_MISSING_REASON


@pytest.mark.parametrize("blank", ["", "   ", "\t"])
def test_a_blank_private_value_counts_as_missing(tmp_path, private_answers_file, blank):
    where = private_answers_file({KEY: blank})
    root = make_root(tmp_path)
    with pytest.raises(private_answers.PrivateAnswersMissing) as caught:
        bank.load_merged(root)
    assert KEY in str(caught.value) and str(where) in str(caught.value)
    assert bank.load_merged(root, missing_ok=True).get(KEY).value is None


@pytest.mark.parametrize("blank", ["", "  "])
def test_the_comp_scan_fails_closed_on_a_blank_private_value(tmp_path, private_answers_file, blank):
    private_answers_file({KEY: blank})
    findings = comp_scan.comp_findings(make_root(tmp_path), {"cover.md": f"I want {FIGURE}"})
    assert findings == [comp_scan.PRIVATE_MISSING]


def test_a_blank_private_value_does_not_hide_a_tracked_one(tmp_path, private_answers_file):
    private_answers_file({KEY: ""})
    assert bank.load_merged(make_root(tmp_path, value=f"'{FIGURE}'")).get(KEY).value == FIGURE
