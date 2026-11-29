from tests import owner_data
import json
import shutil
from datetime import date
from pathlib import Path

import pytest
import yaml

from jobfinder import bank, cli, export, leak, store

REPO_ROOT = Path(__file__).resolve().parent.parent
SITE_FIXTURE = Path(__file__).parent / "fixtures" / "site_tracker"
FAKE_NUMBER = "7391846"

BANK_YAML = """\
# neutral fixture bank
version: 1
entries:
  - key: full-name
    question: Full name
    labels: ['(?:full |legal )?name']
    value: Ada Example
    policy: fill
  - key: email
    question: Email
    labels: ['e-?mail(?: address)?']
    value: ada@example.com
    policy: fill
  - key: authorized
    question: Authorized to work?
    labels: ['(?:are you )?authori[sz]ed to work.*']
    value: Yes (fixture status)
    policy: fill
    ats_options:
      greenhouse:
        Yes (fixture status): ['Yes, I am authorized', 'Yes']
      '*':
        Yes (fixture status): ['Yes']
  - key: sponsorship
    question: Sponsorship
    labels: ['.*sponsorship.*']
    value: 'No'
    policy: fill
    fallback: ask
  - key: street-address
    question: Street address
    labels: ['street address']
    value: null
    policy: always-ask
  - key: truthfulness
    question: Truthfulness certification
    labels: ['.*(?:certify|truthful).*']
    value: null
    policy: never-fill
  - key: terms
    question: Terms
    labels: ['.*terms.*']
    value: null
    policy: never-fill
  - key: privacy-ack
    question: Privacy notice acknowledgment
    labels: ['(?!.*terms).*privacy notice.*']
    value: 'Yes'
    policy: fill-if-preauthorised
    preauthorised: true
  - key: sms-optin
    question: SMS opt-in
    labels: ['.*sms.*']
    value: 'Yes'
    policy: fill-if-preauthorised
    preauthorised: false
  - key: salary-number
    question: Salary expectations (number required)
    labels: ['salary expectations? \\(number\\)']
    value: '7391846'
    policy: fill
    comp: true
    effective_from: 2026-10-19
    note: user-authored
"""


@pytest.fixture
def root(tmp_path):
    (tmp_path / "profile").mkdir()
    (tmp_path / "profile" / "answer-bank.yaml").write_text(BANK_YAML, encoding="utf-8")
    return tmp_path


@pytest.fixture
def fixture_bank(root):
    return bank.load_bank(root)


def _one(fixture_bank, label, ats="greenhouse", options=None):
    options_arg = {label: options} if options is not None else None
    return bank.resolve([label], ats, options_arg, bank=fixture_bank)[0]


# --- schema ---


def _raw_with(**overrides):
    entry = {"key": "k", "question": "Q", "labels": ["q"], "value": "v", "policy": "fill"}
    return {"version": 1, "entries": [{**entry, **overrides}]}


@pytest.mark.parametrize("overrides, fragment", [
    ({"surprise": 1}, "unknown key"),
    ({"policy": "sometimes"}, "policy"),
    ({"labels": ["(unclosed"]}, "invalid regex"),
    ({"labels": "not-a-list"}, "labels"),
    ({"labels": []}, "labels"),
    ({"preauthorised": True}, "preauthorised"),
    ({"value": None}, "requires a value"),
    ({"fallback": "guess"}, "fallback"),
    ({"effective_from": "someday"}, "effective_from"),
    ({"comp": "yes"}, "comp"),
    ({"ats_options": {"greenhouse": {"v": "not-a-list"}}}, "ats_options"),
    ({"key": ""}, "key"),
    ({"question": ""}, "question"),
])
def test_schema_rejects_bad_entries(overrides, fragment):
    errors = bank.validate_raw(_raw_with(**overrides))
    assert any(fragment in error for error in errors), errors


def test_schema_rejects_unknown_top_level_key_and_duplicates():
    raw = _raw_with()
    raw["extra"] = 1
    raw["entries"].append(dict(raw["entries"][0]))
    errors = bank.validate_raw(raw)
    assert any("unknown top-level key" in e for e in errors)
    assert any("duplicate key" in e for e in errors)


def test_schema_rejects_non_mapping_and_missing_entries():
    assert bank.validate_raw(["x"])
    assert bank.validate_raw({"version": 1})


def test_schema_accepts_good_entry():
    assert bank.validate_raw(_raw_with()) == []


def test_preauthorised_policy_without_value_is_rejected():
    errors = bank.validate_raw(_raw_with(policy="fill-if-preauthorised", preauthorised=True, value=None))
    assert any("requires a value" in e for e in errors)


def test_load_bank_lists_every_error(tmp_path):
    (tmp_path / "profile").mkdir()
    raw = _raw_with(surprise=1, policy="nope")
    (tmp_path / "profile" / "answer-bank.yaml").write_text(yaml.safe_dump(raw), encoding="utf-8")
    with pytest.raises(bank.BankError) as caught:
        bank.load_bank(tmp_path)
    assert "unknown key" in str(caught.value) and "policy" in str(caught.value)


def test_load_bank_missing_file_is_error(tmp_path):
    with pytest.raises(bank.BankError, match="answer-bank.yaml"):
        bank.load_bank(tmp_path)


def test_load_bank_bad_yaml_is_bank_error(tmp_path):
    (tmp_path / "profile").mkdir()
    (tmp_path / "profile" / "answer-bank.yaml").write_text("entries: [unclosed", encoding="utf-8")
    with pytest.raises(bank.BankError):
        bank.load_bank(tmp_path)


# --- resolve ---


def test_exact_fill(fixture_bank):
    result = _one(fixture_bank, "Full name")
    assert result == {
        "label": "Full name", "key": "full-name", "value": "Ada Example", "source": "answer-bank:full-name",
        "status": "exact", "policy": "fill", "chosen_option": None, "reason": None, "suggestion": None,
    }


def test_label_normalisation_trailing_marks(fixture_bank):
    assert _one(fixture_bank, "  Email Address * ")["status"] == "exact"
    assert _one(fixture_bank, "E-mail:")["key"] == "email"


def test_regex_must_fully_match_not_search(fixture_bank):
    result = _one(fixture_bank, "Full name of your current manager")
    assert result["status"] != "exact"


def test_unmatched_label_needs_human(fixture_bank):
    result = _one(fixture_bank, "Favourite colour of your first car")
    assert (result["status"], result["key"], result["value"], result["source"]) == ("needs-human", None, None, None)


@pytest.mark.parametrize("label, key, policy", [
    ("Street address", "street-address", "always-ask"),
    ("I certify the above is truthful", "truthfulness", "never-fill"),
])
def test_ask_and_never_fill_withhold_value(fixture_bank, label, key, policy):
    result = _one(fixture_bank, label)
    assert (result["status"], result["key"], result["policy"]) == ("needs-human", key, policy)
    assert result["value"] is None and result["chosen_option"] is None


def test_never_fill_withheld_even_with_options(fixture_bank):
    result = _one(fixture_bank, "I certify the above is truthful", options=["Yes", "No"])
    assert result["status"] == "needs-human" and result["value"] is None and result["chosen_option"] is None


def test_preauthorised_privacy_ack_is_filled(fixture_bank):
    result = _one(fixture_bank, "I acknowledge the privacy notice")
    assert (result["status"], result["value"], result["policy"]) == ("exact", "Yes", "fill-if-preauthorised")


def test_unpreauthorised_entry_is_withheld(fixture_bank):
    result = _one(fixture_bank, "Opt in to SMS updates")
    assert (result["status"], result["value"], result["key"]) == ("needs-human", None, "sms-optin")


def test_terms_never_ticked_even_next_to_privacy_wording(fixture_bank):
    result = _one(fixture_bank, "I agree to the terms and the privacy notice")
    assert result["status"] == "needs-human" and result["value"] is None


def test_ambiguous_exact_matches_need_human(fixture_bank):
    result = _one(fixture_bank, "I certify I accept the terms")
    assert result["status"] == "needs-human" and result["value"] is None and result["key"] is None
    assert "truthfulness" in result["reason"] and "terms" in result["reason"]


def test_fuzzy_match_is_flagged_not_exact(fixture_bank):
    result = _one(fixture_bank, "Emial address")
    assert (result["status"], result["key"]) == ("fuzzy", "email")
    assert result["chosen_option"] is None


def test_fuzzy_match_releases_no_value_only_a_suggestion(fixture_bank):
    result = _one(fixture_bank, "Emial address")
    assert result["value"] is None
    assert result["suggestion"] == "ada@example.com"


def test_fuzzy_never_leaks_withheld_value(fixture_bank):
    result = _one(fixture_bank, "Streat address")
    assert result["status"] == "fuzzy" and result["key"] == "street-address"
    assert result["value"] is None and result["suggestion"] is None


def test_fuzzy_never_suggests_or_releases_a_comp_value(fixture_bank):
    result = _one(fixture_bank, "Salary expectations numbr")
    assert (result["status"], result["key"]) == ("fuzzy", "salary-number")
    assert result["value"] is None and result["suggestion"] is None
    assert FAKE_NUMBER not in json.dumps(result)


def test_exact_comp_match_still_releases_the_value(fixture_bank):
    result = _one(fixture_bank, "Salary expectations (number)")
    assert (result["status"], result["value"]) == ("exact", FAKE_NUMBER)


def test_non_fuzzy_results_carry_no_suggestion(fixture_bank):
    assert _one(fixture_bank, "Zzzz qqqq")["suggestion"] is None
    assert _one(fixture_bank, "Street address")["suggestion"] is None


def test_fuzzy_below_threshold_is_unmatched(fixture_bank):
    assert _one(fixture_bank, "Zzzz qqqq")["key"] is None


# --- options ---


def test_options_follow_vendor_preference_order(fixture_bank):
    result = _one(fixture_bank, "Authorized to work in the US?", options=["No", "Yes", "Yes, I am authorized"])
    assert (result["status"], result["chosen_option"]) == ("exact", "Yes, I am authorized")


def test_options_wildcard_vendor_is_fallback(fixture_bank):
    result = _one(fixture_bank, "Authorized to work in the US?", ats="ashby", options=["No", "Yes"])
    assert result["chosen_option"] == "Yes"


def test_options_nearest_when_no_mapping_hits(fixture_bank):
    result = _one(fixture_bank, "Full name", options=["Ada Exampel", "Someone Else"])
    assert (result["status"], result["chosen_option"]) == ("exact", "Ada Exampel")


def test_options_without_match_need_human(fixture_bank):
    result = _one(fixture_bank, "Authorized to work in the US?", options=["Maybe", "Perhaps"])
    assert result["status"] == "needs-human" and result["chosen_option"] is None


def test_fallback_ask_skips_nearest(fixture_bank):
    result = _one(fixture_bank, "Will you require sponsorship?", options=["Nope", "Not now"])
    assert result["status"] == "needs-human" and result["chosen_option"] is None
    assert _one(fixture_bank, "Will you require sponsorship?", options=["No", "Yes"])["chosen_option"] == "No"


def test_resolve_loads_bank_from_root(root):
    result = bank.resolve(["Email"], "greenhouse", root=root)[0]
    assert result["value"] == "ada@example.com"


# --- render / sync ---


def test_render_is_deterministic_and_marked_generated(fixture_bank):
    text = bank.render_markdown(fixture_bank)
    assert text == bank.render_markdown(fixture_bank)
    assert "jf bank render" in text and "do not hand edit" in text.lower()


def test_render_rows(fixture_bank):
    text = bank.render_markdown(fixture_bank)
    assert "| Full name | Ada Example |" in text
    assert "| Salary expectations (number required) | (kept private: <config>/jf-local/private-answers.yaml) |" in text
    assert "7391846" not in text  # the render never carries the comp figure, whatever the bank holds
    assert "| Street address | (ask the applicant) |" in text
    assert "| Truthfulness certification | (never fill: applicant only) |" in text


def test_render_escapes_pipes():
    entry = bank.Entry(key="k", question="Q|x", labels=("q",), value="a|b", policy="fill")
    text = bank.render_markdown(bank.Bank(entries=(entry,)))
    assert "| Q\\|x | a\\|b |" in text


def test_check_sync_flow(root, fixture_bank):
    md = root / "profile" / "application-answers.md"
    assert any("missing" in f for f in bank.check_sync(root))
    md.write_text(bank.render_markdown(fixture_bank), encoding="utf-8")
    assert bank.check_sync(root) == []
    md.write_text(md.read_text() + "hand edit\n", encoding="utf-8")
    assert any("jf bank render" in f for f in bank.check_sync(root))


# --- CLI ---


@pytest.fixture
def run(root, capsys):
    def _run(*args):
        code = cli.main(["--root", str(root), "bank", *args])
        captured = capsys.readouterr()
        return code, captured.out, captured.err
    return _run


def _write(path, data):
    path.write_text(json.dumps(data), encoding="utf-8")
    return str(path)


def test_cli_show_all_and_one(run):
    code, out, _ = run("show")
    assert code == 0 and {e["key"] for e in json.loads(out)} >= {"full-name", "email"}
    code, out, _ = run("show", "--key", "email")
    assert code == 0 and json.loads(out)["value"] == "ada@example.com"


def test_cli_show_unknown_key_exits_1(run):
    code, _, err = run("show", "--key", "nope")
    assert code == 1 and "nope" in err


def test_cli_resolve_all_exact_exit_0(run, tmp_path):
    fields = _write(tmp_path / "f.json", ["Full name", "Email"])
    code, out, _ = run("resolve", "--fields", fields, "--ats", "greenhouse")
    assert code == 0 and [r["status"] for r in json.loads(out)] == ["exact", "exact"]


def test_cli_resolve_needs_human_exit_1(run, tmp_path):
    fields = _write(tmp_path / "f.json", ["Full name", "Street address"])
    code, out, _ = run("resolve", "--fields", fields)
    assert code == 1
    assert [r["status"] for r in json.loads(out)] == ["exact", "needs-human"]


def test_cli_resolve_fuzzy_exits_1(run, tmp_path):
    code, _, _ = run("resolve", "--fields", _write(tmp_path / "f.json", ["Emial address"]))
    assert code == 1


def test_cli_resolve_with_options(run, tmp_path):
    fields = _write(tmp_path / "f.json", ["Authorized to work in the US?"])
    options = _write(tmp_path / "o.json", {"Authorized to work in the US?": ["No", "Yes"]})
    code, out, _ = run("resolve", "--fields", fields, "--ats", "ashby", "--options", options)
    assert code == 0 and json.loads(out)[0]["chosen_option"] == "Yes"


@pytest.mark.parametrize("payload", ['{"a": 1}', "[1, 2]", "not json"])
def test_cli_resolve_bad_fields_exit_2(run, tmp_path, payload):
    path = tmp_path / "f.json"
    path.write_text(payload, encoding="utf-8")
    code, _, err = run("resolve", "--fields", str(path))
    assert code == 2 and err


def test_cli_resolve_missing_file_exit_2(run, tmp_path):
    code, _, err = run("resolve", "--fields", str(tmp_path / "nope.json"))
    assert code == 2 and err


def test_cli_resolve_bad_options_exit_2(run, tmp_path):
    fields = _write(tmp_path / "f.json", ["Full name"])
    code, _, err = run("resolve", "--fields", fields, "--options", _write(tmp_path / "o.json", ["x"]))
    assert code == 2 and "options" in err


def test_cli_unknown_argument_is_rejected(run):
    with pytest.raises(SystemExit) as caught:
        run("show", "--bogus")
    assert caught.value.code == 2


def test_cli_render_then_check(run, root):
    assert run("check")[0] == 1
    code, out, _ = run("render")
    assert code == 0 and (root / "profile" / "application-answers.md").exists()
    assert run("check")[0] == 0


def test_cli_add_appends_validates_and_rerenders(run, root):
    code, _, _ = run("add", "--key", "pronouns", "--label", "pronouns?", "--value", "they/them")
    assert code == 0
    text = (root / "profile" / "answer-bank.yaml").read_text(encoding="utf-8")
    assert text.startswith("# neutral fixture bank")  # existing comments survive
    assert bank.resolve(["Pronouns"], "x", root=root)[0]["value"] == "they/them"
    assert run("check")[0] == 0


def test_cli_add_with_policy_and_no_value(run, root):
    code, _, _ = run("add", "--key", "visa-type", "--label", "visa type", "--policy", "always-ask")
    assert code == 0
    assert bank.resolve(["Visa type"], "x", root=root)[0]["status"] == "needs-human"


@pytest.mark.parametrize("args", [
    ["--key", "email", "--label", "x", "--value", "v"],
    ["--key", "newkey", "--label", "(unclosed", "--value", "v"],
    ["--key", "newkey", "--label", "x", "--value", "v", "--policy", "nope"],
    ["--key", "newkey", "--label", "x"],
])
def test_cli_add_bad_input_exits_2_and_leaves_file_untouched(run, root, args):
    path = root / "profile" / "answer-bank.yaml"
    before = path.read_text(encoding="utf-8")
    if "nope" in args:
        with pytest.raises(SystemExit) as caught:
            run("add", *args)
        assert caught.value.code == 2
    else:
        code, _, err = run("add", *args)
        assert code == 2 and err
    assert path.read_text(encoding="utf-8") == before


# --- set, remove, label text ---

SET_VALUE = "Grace Synthetic"


def _bank_text(root):
    return (root / "profile" / "answer-bank.yaml").read_text(encoding="utf-8")


def test_bank_set_replaces_value_question_policy_and_labels_and_rerenders(run, root):
    run("render")
    code, out, err = run(
        "set", "full-name", "--value", SET_VALUE, "--question", "Your name", "--policy", "always-ask",
        "--label", "your name", "--label-text", "Name (required)",
    )
    assert code == 0, err
    assert SET_VALUE not in out + err
    entry = bank.load_bank(root).get("full-name")
    assert (entry.value, entry.question, entry.policy) == (SET_VALUE, "Your name", "always-ask")
    assert entry.labels == ("your name", "Name")  # replaced as a whole, order kept, text escaped
    assert [e.key for e in bank.load_bank(root).entries][:3] == ["full-name", "email", "authorized"]
    assert "Your name" in (root / "profile" / "application-answers.md").read_text(encoding="utf-8")
    assert run("check")[0] == 0


def test_bank_set_changes_only_the_named_fields(run, root):
    before = bank.load_bank(root).get("email")
    assert run("set", "email", "--value", "grace@example.com")[0] == 0
    after = bank.load_bank(root).get("email")
    assert after.value == "grace@example.com"
    assert (after.question, after.labels, after.policy) == (before.question, before.labels, before.policy)
    assert run("check")[0] == 0


def test_bank_set_and_remove_refuse_the_comp_entry(run, root):
    run("render")
    path = root / "profile" / "answer-bank.yaml"
    before, rendered = path.read_bytes(), (root / "profile" / "application-answers.md").read_bytes()
    for args in (("set", "salary-number", "--value", "1"), ("remove", "salary-number")):
        code, out, err = run(*args)
        assert code == 2
        assert bank.COMP_EDIT_MESSAGE in err
        assert FAKE_NUMBER not in out + err
    assert path.read_bytes() == before
    assert (root / "profile" / "application-answers.md").read_bytes() == rendered


def test_bank_remove_deletes_one_entry_and_keeps_order(run, root):
    keys = [e.key for e in bank.load_bank(root).entries]
    code, _, err = run("remove", "email")
    assert code == 0, err
    assert [e.key for e in bank.load_bank(root).entries] == [k for k in keys if k != "email"]
    assert "ada@example.com" not in (root / "profile" / "application-answers.md").read_text(encoding="utf-8")
    assert run("check")[0] == 0


@pytest.mark.parametrize("args", [("set", "no-such-key", "--value", "x"), ("remove", "no-such-key")])
def test_bank_set_unknown_key_exits_1(run, root, args):
    before = _bank_text(root)
    code, _, err = run(*args)
    assert code == 1 and "no-such-key" in err
    assert _bank_text(root) == before


def test_label_text_becomes_an_escaped_fullmatch_regex():
    import re
    pattern = bank.label_regex_from_text("Phone (required)")
    assert re.fullmatch(pattern, "Phone", re.IGNORECASE)
    assert not re.fullmatch(pattern, "Phone number", re.IGNORECASE)
    literal = bank.label_regex_from_text("(a|b)")
    assert re.fullmatch(literal, "(a|b)") and not re.fullmatch(literal, "a")
    assert bank.label_regex_from_text("Phone (required)") == bank.label_regex_from_text("Phone")


def test_label_text_matches_through_resolve_with_trailing_marks(run, root):
    assert run("add", "--key", "phone", "--label-text", "Phone (required)", "--value", "555-0100")[0] == 0
    for label in ("Phone", "phone:", "PHONE *"):
        assert bank.resolve([label], "x", root=root)[0]["value"] == "555-0100"
    assert bank.resolve(["Phone number"], "x", root=root)[0]["status"] != "exact"


def test_bank_add_accepts_label_text(run, root):
    code, _, err = run("add", "--key", "pronouns", "--label-text", "Pronouns (optional)?", "--label", "pronouns?",
                       "--value", "they/them")
    assert code == 0, err
    assert bank.load_bank(root).get("pronouns").labels == ("pronouns?", bank.label_regex_from_text("Pronouns (optional)?"))
    assert run("check")[0] == 0


def test_bank_add_needs_some_label(run, root):
    before = _bank_text(root)
    code, _, err = run("add", "--key", "pronouns", "--value", "they/them")
    assert code == 2 and "label" in err
    assert _bank_text(root) == before


@pytest.mark.parametrize("value", ["two\nlines", "tab\there", "x" * 2001, "bell\x07"])
def test_bank_set_value_must_be_one_line(run, root, value):
    before = _bank_text(root)
    code, out, err = run("set", "email", "--value", value)
    assert code == 2 and err
    assert value not in out + err
    assert _bank_text(root) == before


def test_bank_set_with_nothing_to_change_exits_2(run, root):
    before = _bank_text(root)
    code, _, err = run("set", "email")
    assert code == 2 and err
    assert _bank_text(root) == before


def test_bank_set_invalid_result_exits_2_and_leaves_files_untouched(run, root):
    before = _bank_text(root)
    code, out, err = run("set", "full-name", "--value", "")  # policy fill needs a value
    assert code == 2 and "requires a value" in err and "Ada" not in out + err
    code, _, err = run("set", "email", "--label", "(unclosed")
    assert code == 2 and "invalid regex" in err
    assert _bank_text(root) == before


def test_bank_set_rewrite_keeps_other_fields_and_dates(run, root):
    assert run("set", "email", "--value", "grace@example.com")[0] == 0
    comp = bank.load_bank(root).get("salary-number")
    assert comp.comp and comp.effective_from == date(2026, 10, 19) and comp.note == "user-authored"
    assert bank.load_bank(root).get("authorized").ats_options["greenhouse"]


# --- splice edits: only the target entry's source span changes ---

SPLICE_YAML = """\
# top comment
version: 1
entries:
  # contact block
  - key: full-name
    question: Full name
    labels: ['full name']
    value: Ada Example   # trailing comment
    policy: fill

  # pay: owner edits this by hand
  - key: salary-number
    question:   Salary expectations
    labels:   [ 'salary' ]
    value:   "7391846"   # keep this exactly
    policy: fill
    comp: true
    effective_from: 2026-10-19
  # between entries
  - key: email
    question: Email
    labels: ['e-?mail']
    value: ada@example.com
    policy: fill
  # last comment
"""
COMP_BLOCK = "\n".join(SPLICE_YAML.splitlines()[11:18])


@pytest.fixture
def splice_root(tmp_path):
    (tmp_path / "profile").mkdir()
    (tmp_path / "profile" / "answer-bank.yaml").write_text(SPLICE_YAML, encoding="utf-8")
    return tmp_path


@pytest.fixture
def run_splice(splice_root, capsys):
    def _run(*args):
        code = cli.main(["--root", str(splice_root), "bank", *args])
        captured = capsys.readouterr()
        return code, captured.out, captured.err
    return _run


def test_comp_block_constant_points_at_the_comp_entry():
    assert COMP_BLOCK.startswith("  - key: salary-number") and COMP_BLOCK.endswith("effective_from: 2026-10-19")


def test_set_of_another_entry_leaves_comp_lines_and_comments_byte_identical(splice_root, run_splice):
    code, out, err = run_splice("set", "email", "--value", "grace@example.com")
    assert code == 0, err
    after = _bank_text(splice_root)
    head, _, tail = SPLICE_YAML.partition("  - key: email\n")
    assert after.startswith(head + "  - key: email\n") and after.endswith("  # last comment\n")
    assert "value: grace@example.com" in after and "ada@example.com" not in after
    assert COMP_BLOCK in after
    assert FAKE_NUMBER not in out + err


def test_set_of_the_first_entry_keeps_comments_around_it(splice_root, run_splice):
    assert run_splice("set", "full-name", "--question", "Your name")[0] == 0
    after = _bank_text(splice_root)
    assert after.startswith("# top comment\nversion: 1\nentries:\n  # contact block\n  - key: full-name\n")
    assert "question: Your name" in after
    assert "\n  # pay: owner edits this by hand\n" in after and COMP_BLOCK in after
    assert after.endswith("  # last comment\n")


def test_remove_of_another_entry_deletes_only_that_span(splice_root, run_splice):
    code, out, err = run_splice("remove", "email")
    assert code == 0, err
    lines = SPLICE_YAML.splitlines()
    start = lines.index("  - key: email")
    assert _bank_text(splice_root).splitlines() == lines[:start] + lines[start + 5:]
    assert FAKE_NUMBER not in out + err
    assert run_splice("check")[0] == 0


def test_remove_of_the_first_entry_keeps_the_rest(splice_root, run_splice):
    assert run_splice("remove", "full-name")[0] == 0
    after = _bank_text(splice_root)
    assert "full-name" not in after and COMP_BLOCK in after
    assert "  # between entries\n  - key: email" in after


def test_syntax_error_report_never_echoes_the_source_line(splice_root, run_splice):
    path = splice_root / "profile" / "answer-bank.yaml"
    path.write_text(SPLICE_YAML.replace('value:   "7391846"', 'value:   "7391846'), encoding="utf-8")
    before = path.read_bytes()
    for args in (("set", "email", "--value", "x"), ("remove", "email"), ("show",),
                 ("add", "--key", "z", "--label-text", "z", "--value", "v")):
        code, out, err = run_splice(*args)
        assert code == 2 and "line" in err
        assert FAKE_NUMBER not in out + err
    assert path.read_bytes() == before


def test_files_keep_their_mode_and_no_temp_files_are_left(splice_root, run_splice):
    run_splice("render")
    profile = splice_root / "profile"
    (profile / "answer-bank.yaml").chmod(0o600)
    (profile / "application-answers.md").chmod(0o640)
    assert run_splice("set", "email", "--value", "grace@example.com")[0] == 0
    assert (profile / "answer-bank.yaml").stat().st_mode & 0o777 == 0o600
    assert (profile / "application-answers.md").stat().st_mode & 0o777 == 0o640
    assert {p.name for p in profile.iterdir()} <= {"answer-bank.yaml", "application-answers.md", ".answer-bank.lock"}


def test_both_temp_files_are_staged_before_either_target_is_replaced(splice_root, run_splice, monkeypatch):
    import tempfile
    run_splice("render")
    profile = splice_root / "profile"
    before = (profile / "answer-bank.yaml").read_bytes()
    rendered = (profile / "application-answers.md").read_bytes()
    real, calls = tempfile.mkstemp, []

    def flaky(*args, **kwargs):
        calls.append(1)
        if len(calls) == 2:
            raise OSError("disk full")
        return real(*args, **kwargs)

    monkeypatch.setattr(bank.tempfile, "mkstemp", flaky)
    code = cli.main(["--root", str(splice_root), "bank", "set", "email", "--value", "grace@example.com"])
    assert code != 0
    assert (profile / "answer-bank.yaml").read_bytes() == before
    assert (profile / "application-answers.md").read_bytes() == rendered
    assert {p.name for p in profile.iterdir()} <= {"answer-bank.yaml", "application-answers.md", ".answer-bank.lock"}


def test_edits_take_an_exclusive_lock(splice_root, run_splice, monkeypatch):
    import fcntl
    taken = []
    real = fcntl.flock
    monkeypatch.setattr(bank.fcntl, "flock", lambda fd, op: (taken.append(op), real(fd, op))[1])
    assert run_splice("set", "email", "--value", "grace@example.com")[0] == 0
    assert fcntl.LOCK_EX in taken


@pytest.mark.parametrize("pattern", ["", ".*", "(?:)", "a*", "x" * 201, "(a+)+", "(.*)*", "([a-z]+\\s?)+"],
                         ids=["empty", "dotstar", "empty-group", "star", "too-long", "nested-plus", "nested-star", "nested-class"])
def test_set_and_add_refuse_over_broad_or_pathological_label_regexes(run_splice, splice_root, pattern):
    before = _bank_text(splice_root)
    for args in (("set", "email", "--label", pattern), ("add", "--key", "z", "--label", pattern, "--value", "v")):
        code, out, err = run_splice(*args)
        assert code == 2 and err and "Ada" not in out + err
    assert _bank_text(splice_root) == before


def test_a_sensible_label_regex_is_still_accepted(run_splice):
    assert run_splice("set", "email", "--label", "(?:work )?e-?mail(?: address)?")[0] == 0


@pytest.mark.parametrize("question", ["two\nlines", "x" * 2001, "bell\x07"], ids=["newline", "too-long", "control"])
def test_question_must_be_one_printable_line(run_splice, splice_root, question):
    before = _bank_text(splice_root)
    code, out, err = run_splice("set", "email", "--question", question)
    assert code == 2 and err
    assert _bank_text(splice_root) == before


# --- round 2: shadowed keys, block scalars, line endings, label heuristics ---

R2_HEAD = "version: 1\nentries:\n"
R2_COMP = f"""\
  - key: salary
    question: Salary
    labels: ["salary"]
    value: "{FAKE_NUMBER}"
    policy: fill
    comp: true
"""


def _r2_entry(key, tail="    value: v\n", policy="fill"):
    return f'  - key: {key}\n    question: Q {key}\n    labels: ["{key}"]\n{tail}    policy: {policy}\n'


def _r2_block(key, tail):
    """An always-ask entry whose LAST field is `tail` (so a block scalar can end the entry)."""
    return f'  - key: {key}\n    question: Q {key}\n    labels: ["{key}"]\n    policy: always-ask\n{tail}'


@pytest.fixture
def r2(tmp_path, capsys):
    """(path, run) for a bank written as exact bytes."""
    (tmp_path / "profile").mkdir()
    path = tmp_path / "profile" / "answer-bank.yaml"

    def start(text):
        path.write_bytes(text.encode("utf-8"))
        return path

    def run(*args):
        code = cli.main(["--root", str(tmp_path), "bank", *args])
        captured = capsys.readouterr()
        return code, captured.out, captured.err

    return start, run


@pytest.mark.parametrize("op", [("remove", "a"), ("set", "a", "--value", "x")])
def test_a_duplicate_top_level_entries_key_is_refused_untouched(r2, op):
    start, run = r2
    path = start(R2_HEAD + R2_COMP + _r2_entry("a") + "entries:\n" + _r2_entry("a") + _r2_entry("b"))
    before = path.read_bytes()
    code, out, err = run(*op)
    assert code == 2 and "duplicate" in err and FAKE_NUMBER not in out + err
    assert path.read_bytes() == before


def test_a_duplicate_key_inside_an_entry_is_refused(r2):
    start, run = r2
    path = start(R2_HEAD + _r2_entry("a", "    value: v1\n    value: v2\n") + R2_COMP)
    before = path.read_bytes()
    code, _, err = run("set", "a", "--value", "x")
    assert code == 2 and "duplicate" in err
    assert path.read_bytes() == before


def test_anchors_and_aliases_are_refused(r2):
    start, run = r2
    path = start(R2_HEAD + _r2_entry("a", "    value: &x shared\n") + _r2_entry("b", "    value: *x\n") + R2_COMP)
    before = path.read_bytes()
    code, _, err = run("remove", "a")
    assert code == 2 and "alias" in err
    assert path.read_bytes() == before


def test_a_lying_span_is_caught_by_the_post_check(r2, monkeypatch):
    start, run = r2
    path = start(R2_HEAD + _r2_entry("a") + "  # about pay\n" + R2_COMP + _r2_entry("b"))
    before = path.read_bytes()
    real = bank._entry_spans

    def lying(text, lines):
        spans = real(text, lines)
        first, last, indent = spans[0]
        return [(first, last + 7, indent), *spans[1:]]  # swallows the comment and the comp entry after the target

    monkeypatch.setattr(bank, "_entry_spans", lying)
    code, out, err = run("remove", "a")
    assert code == 2 and FAKE_NUMBER not in out + err
    assert path.read_bytes() == before


@pytest.mark.parametrize("scalar", [
    "    value: |\n      line1\n      # secret tail\n",
    "    value: >\n      # first\n      second\n      # third\n",
    "    value: |+\n      line1\n      # secret tail\n\n",
], ids=["literal", "folded", "keep"])
@pytest.mark.parametrize("position", ["before-comp", "last"])
def test_a_block_scalar_that_ends_with_hash_lines_is_removed_whole(r2, scalar, position):
    start, run = r2
    target = _r2_block("a", scalar)
    text = R2_HEAD + (target + R2_COMP if position == "before-comp" else R2_COMP + target)
    path = start(text)
    code, out, err = run("remove", "a")
    assert code == 0, err
    after = path.read_text(encoding="utf-8")
    assert "secret tail" not in after and "# first" not in after and "# third" not in after
    assert R2_COMP in after and "key: a\n" not in after
    assert run("check")[0] in (0, 1)  # valid bank (check only compares the markdown)
    assert [e.key for e in bank.parse_bank(after).entries] == ["salary"]


@pytest.mark.parametrize("position", ["before-comp", "last"])
def test_set_replaces_a_block_scalar_entry_without_leaving_its_tail(r2, position):
    start, run = r2
    target = _r2_block("a", "    value: |\n      line1\n      # secret tail\n")
    path = start(R2_HEAD + (target + R2_COMP if position == "before-comp" else R2_COMP + target))
    code, _, err = run("set", "a", "--value", "plain")
    assert code == 0, err
    after = path.read_text(encoding="utf-8")
    assert "secret tail" not in after and R2_COMP in after
    assert bank.parse_bank(after).get("a").value == "plain"


@pytest.mark.parametrize("eol", ["\r\n", "\r"], ids=["crlf", "cr"])
@pytest.mark.parametrize("op", [("set", "a", "--value", "NEW"), ("remove", "b")])
def test_line_endings_are_kept_byte_for_byte(r2, eol, op):
    start, run = r2
    text = (R2_HEAD + _r2_entry("a") + R2_COMP + _r2_entry("b")).replace("\n", eol)
    path = start(text)
    code, _, err = run(*op)
    assert code == 0, err
    raw = path.read_bytes()
    other = b"\n" if eol == "\r" else b"\r"
    assert eol.encode() in raw
    if eol == "\r\n":
        assert raw.count(b"\n") == raw.count(b"\r\n") and raw.count(b"\r") == raw.count(b"\r\n")
    else:
        assert b"\n" not in raw
    assert R2_COMP.replace("\n", eol).encode() in raw
    assert other is not None


def test_add_keeps_crlf_endings(r2):
    start, run = r2
    path = start((R2_HEAD + _r2_entry("a") + R2_COMP).replace("\n", "\r\n"))
    assert run("add", "--key", "z", "--label-text", "Zed", "--value", "v")[0] == 0
    raw = path.read_bytes()
    assert raw.count(b"\n") == raw.count(b"\r\n")
    assert b"key: z" in raw


@pytest.mark.parametrize("pattern", [
    "(a|a)+", "(a|aa)+$", "(\\w|\\d)+$", "(?:yes|no){2,}", "(a?){25}a{25}", "(a*){3}",
    ".+", "(?!zzz-unrelated-label$).+", "^(?!zzz).+", "[^\\n]+", "(?s).*",
], ids=["alt-plus", "alt-overlap", "alt-class", "alt-braces", "optional-repeat", "star-repeat",
        "dotplus", "lookahead-a", "lookahead-b", "negated-class", "dotall"])
def test_more_pathological_or_match_all_label_regexes_are_refused(run_splice, splice_root, pattern):
    before = _bank_text(splice_root)
    for args in (("set", "email", "--label", pattern), ("add", "--key", "z", "--label", pattern, "--value", "v")):
        code, _, err = run_splice(*args)
        assert code == 2 and "label" in err
    assert _bank_text(splice_root) == before


@pytest.mark.parametrize("pattern", ["(?:full |legal )?name", "e-?mail(?: address)?", "(?:are you )?authori[sz]ed to work.*"])
def test_ordinary_label_regexes_still_pass_the_heuristics(run_splice, pattern):
    assert run_splice("set", "email", "--label", pattern)[0] == 0


# --- committed instance bank ---


@owner_data.owner_instance("profile/answer-bank.yaml")
def test_committed_bank_is_valid_and_in_sync():
    committed = bank.load_bank(REPO_ROOT)
    assert len(committed.entries) >= 30
    assert bank.check_sync(REPO_ROOT) == []


@owner_data.owner_instance("profile/answer-bank.yaml")
def test_committed_bank_policies():
    committed = {e.key: e for e in bank.load_bank(REPO_ROOT).entries}
    for key in ("street-address", "zip-code", "state", "phone-device-type", "languages", "onsite-days",
                "disability-status"):
        assert committed[key].policy == "always-ask" and committed[key].value is None, key
    for key in ("criminal-history", "conflict-of-interest", "ai-use-acknowledgment", "sms-opt-in",
                "employment-agreement", "truthfulness-terms"):
        assert committed[key].policy == "never-fill" and committed[key].value is None, key
    privacy = committed["privacy-notice-ack"]
    assert (privacy.policy, privacy.preauthorised) == ("fill-if-preauthorised", True)
    assert committed["salary-number"].comp is True
    assert [e.key for e in committed.values() if e.policy == "fill-if-preauthorised"] == ["privacy-notice-ack"]
    assert str(committed["eeo"].effective_from) == "2026-10-19" and "Decline" in committed["eeo"].note


@owner_data.owner_instance("profile/answer-bank.yaml")
def test_committed_bank_withholds_legal_and_comp_free_text_questions():
    results = bank.resolve(
        ["I certify that the information is true", "Do you have a criminal conviction?",
         "I consent to receive SMS messages", "I acknowledge the CCPA privacy notice"],
        "greenhouse", root=REPO_ROOT,
    )
    assert [r["status"] for r in results] == ["needs-human", "needs-human", "needs-human", "exact"]
    assert [r["value"] is None for r in results] == [True, True, True, False]


def _committed(label, ats="greenhouse"):
    return bank.resolve([label], ats, root=REPO_ROOT)[0]


def _released(result) -> bool:
    return result["status"] == "exact" and result["value"] is not None


@pytest.mark.parametrize("label", [
    "I acknowledge the Privacy Policy and authorize Acme to retain my data for future roles",
    "I accept the privacy notice",
    "By submitting you allow us to store your data per GDPR",
    "I consent to the processing of my data under the Privacy Notice",
    "I acknowledge the Privacy Notice and agree to the Terms of Use",
    "I acknowledge the Privacy Notice and certify my answers are true",
    "I acknowledge the Privacy Notice and agree to receive SMS or marketing messages",
    "I acknowledge the Privacy Notice and understand how you share my information",
    "I acknowledge the Privacy Notice for employment screening",
    "I authorise you to process my data under CCPA",
])
@owner_data.owner_instance("profile/answer-bank.yaml")
def test_committed_privacy_entry_never_ticks_more_than_a_plain_acknowledgment(label):
    result = _committed(label)
    assert not _released(result), result
    assert result["value"] is None


@pytest.mark.parametrize("label", [
    "I acknowledge the Privacy Policy and authorize Acme to retain my data for future roles",
    "I accept the privacy notice",
    "By submitting you allow us to store your data per GDPR",
])
@owner_data.owner_instance("profile/answer-bank.yaml")
def test_committed_review_examples_are_needs_human(label):
    result = _committed(label)
    assert (result["status"], result["value"]) == ("needs-human", None), result


@pytest.mark.parametrize("label", [
    "I acknowledge the Privacy Notice",
    "I acknowledge the Privacy Notice *",
    "I have read the Privacy Policy",
    "I acknowledge receipt of the Candidate Privacy Statement",
    "I acknowledge the CCPA privacy notice",
    "I acknowledge that I have read the GDPR Privacy Notice",
])
@owner_data.owner_instance("profile/answer-bank.yaml")
def test_committed_privacy_acknowledgment_is_exact(label):
    result = _committed(label)
    assert (result["status"], result["key"], result["value"]) == ("exact", "privacy-notice-ack", "Yes"), result


@pytest.mark.parametrize("label", [
    "Are you legally authorized to work in the United States?",
    "Are you authorized to work in the U.S.?",
    "Are you legally eligible to work in the US?",
    "Do you have the legal right to work in the United States? Are you eligible to work in the US",
])
@owner_data.owner_instance("profile/answer-bank.yaml")
def test_committed_work_authorization_is_exact_when_the_label_names_the_us(label):
    result = _committed(label)
    assert (result["status"], result["key"]) == ("exact", "work-authorization"), result


@pytest.mark.parametrize("label", [
    "Are you authorized to work in Canada?",
    "Are you legally eligible to work in the United Kingdom?",
    "Are you authorized to work in the US or Canada?",
    "Are you legally authorized to work in the country in which this job is located?",
    "Are you authorized to work in India?",
    "Are you eligible to work? Tell us if you are.",
])
@owner_data.owner_instance("profile/answer-bank.yaml")
def test_committed_work_authorization_is_not_exact_for_other_or_no_country(label):
    result = _committed(label)
    assert result["status"] != "exact" and result["value"] is None, result


@owner_data.owner_instance("profile/answer-bank.yaml")
@pytest.mark.parametrize("label", ["EEO: Disability", "Voluntary Self-Identification of Disability", "Disability Status"])
def test_committed_disability_labels_resolve_to_the_always_ask_entry(label):
    result = _committed(label)
    assert (result["status"], result["key"], result["policy"]) == ("needs-human", "disability-status", "always-ask")
    assert result["value"] is None


@owner_data.owner_instance("profile/answer-bank.yaml")
def test_committed_eeo_combined_entry_still_answers_non_disability_labels():
    result = _committed("Demographic questions")
    assert (result["status"], result["key"]) == ("exact", "eeo")


@owner_data.owner_instance("profile/answer-bank.yaml")
@pytest.mark.parametrize("label", ["Will you require relocation assistance?", "Are you eligible for a relocation package?"])
def test_committed_relocation_assistance_is_not_the_willing_to_relocate_answer(label):
    result = _committed(label)
    assert result["key"] != "relocate" or result["status"] != "exact", result
    assert not _released(result), result


@owner_data.owner_instance("profile/answer-bank.yaml")
def test_committed_willing_to_relocate_is_still_exact():
    assert _committed("Are you willing to relocate?")["status"] == "exact"


# --- leak safety: the bank never reaches export or leak-check ---


def _tracker_root(tmp_path):
    target = tmp_path / "tracker_root"
    shutil.copytree(SITE_FIXTURE, target)
    (target / "profile").mkdir(exist_ok=True)
    (target / "profile" / "answer-bank.yaml").write_text(BANK_YAML, encoding="utf-8")
    (target / "profile" / "application-answers.md").write_text(
        bank.render_markdown(bank.load_bank(target)), encoding="utf-8"
    )
    return target


def _contains(needle: str, value) -> bool:
    return needle in json.dumps(value)


ACME_JOB = "2026-10-01-acme-ai-vp-engineering"
GENERATED = "2026-10-13T12:00:00+00:00"


def _plant_sentinel_in_private_files(target):
    """The sentinel goes only where the export must never read: fields.yaml, an ats-form message, profile/ answers."""
    job_dir = target / "tracker" / "jobs" / ACME_JOB
    (job_dir / "fields.yaml").write_text(
        yaml.safe_dump({"ats": "greenhouse", "form_url": "https://example.com/apply", "cover_letter": "none",
                        "fields": [{"label": "Desired salary", "type": "text", "value": FAKE_NUMBER,
                                    "source": "user", "read_back": True}]}),
        encoding="utf-8",
    )
    message, _ = store.add_message(
        target, ACME_JOB, direction="out", channel="ats-form", on=date(2026, 10, 3), counterpart="Acme careers",
        subject="Application submitted", body=f"| Desired salary | text | {FAKE_NUMBER} | user | yes |\n",
    )
    answers = target / "profile" / "application-answers.md"  # the render holds no figure now: plant one by hand
    answers.write_text(answers.read_text(encoding="utf-8") + f"| Desired salary | {FAKE_NUMBER} |\n", encoding="utf-8")
    private = [job_dir / "fields.yaml", message, target / "profile" / "answer-bank.yaml", answers]
    assert len(private) == 4
    for path in private:
        assert FAKE_NUMBER in path.read_text(encoding="utf-8"), path


def _exposure(target, out) -> dict[str, bool]:
    """Every place the sentinel could surface from this root: bundles, written files, leak-check needles."""
    bundles = export.build_bundles(target, GENERATED)
    needles = leak.private_needles(bundles["owner"], bundles["shared"], bundles["public"])
    needles.update(leak.dossier_needles(target))
    written = export.write_bundles(target, out, GENERATED)
    return {
        "bundles": any(_contains(FAKE_NUMBER, bundle) for bundle in bundles.values()),
        "written files": any(FAKE_NUMBER in path.read_text(encoding="utf-8") for path in written),
        "leak needles": any(FAKE_NUMBER in needle for needle in needles),
    }


def test_export_and_leak_check_never_read_fields_yaml_ats_form_messages_or_profile_answers(tmp_path):
    target = _tracker_root(tmp_path)
    _plant_sentinel_in_private_files(target)
    assert _exposure(target, tmp_path / "out") == {"bundles": False, "written files": False, "leak needles": False}


def test_sentinel_detector_fires_when_the_number_is_in_an_exported_field(tmp_path):
    # Positive control: same detector, same pipeline, but the number sits in a field the export does read.
    target = _tracker_root(tmp_path)
    job = target / "tracker" / "jobs" / ACME_JOB / "job.md"
    job.write_text(job.read_text(encoding="utf-8").replace("title: VP Engineering", f"title: VP Engineering {FAKE_NUMBER}"))
    assert f"VP Engineering {FAKE_NUMBER}" in job.read_text(encoding="utf-8")
    assert _exposure(target, tmp_path / "out") == {"bundles": True, "written files": True, "leak needles": True}


def test_comp_entries_are_flagged_so_export_exclusion_is_checkable(fixture_bank):
    assert [e.key for e in fixture_bank.entries if e.comp] == ["salary-number"]


# --- jf validate reports bank drift and schema errors ---


def test_validate_has_no_bank_findings_without_a_bank_file(tmp_path):
    assert bank.validate_errors(tmp_path) == []


def test_validate_reports_hand_edited_answers_markdown(root, fixture_bank, run, private_answers_file):
    private_answers_file(None)
    assert run("privatize-comp")[0] == 0  # a bank that still holds the figure is its own validate error
    md = root / "profile" / "application-answers.md"
    md.write_text(bank.render_markdown(fixture_bank), encoding="utf-8")
    assert bank.validate_errors(root) == []
    md.write_text(md.read_text(encoding="utf-8") + "hand edit\n", encoding="utf-8")
    assert any("jf bank render" in e for e in bank.validate_errors(root))


def test_validate_reports_missing_answers_markdown(root):
    assert any("missing" in e for e in bank.validate_errors(root))


def test_validate_reports_bank_schema_errors_on_single_lines(root):
    (root / "profile" / "answer-bank.yaml").write_text(yaml.safe_dump(_raw_with(surprise=1, policy="nope")), encoding="utf-8")
    errors = bank.validate_errors(root)
    assert errors and all("\n" not in e for e in errors)
    assert any("unknown key" in e for e in errors) and any("policy" in e for e in errors)


def test_jf_validate_fails_on_bank_drift_and_passes_when_in_sync(root, fixture_bank, capsys, private_answers_file):
    private_answers_file(None)
    assert cli.main(["--root", str(root), "bank", "privatize-comp"]) == 0
    capsys.readouterr()
    md = root / "profile" / "application-answers.md"
    md.write_text(bank.render_markdown(fixture_bank) + "drift\n", encoding="utf-8")
    assert cli.main(["--root", str(root), "validate"]) == 1
    assert "jf bank render" in capsys.readouterr().out
    md.write_text(bank.render_markdown(fixture_bank), encoding="utf-8")
    assert cli.main(["--root", str(root), "validate"]) == 0
    assert "0 problem(s)" in capsys.readouterr().out


# --- W4.3: a label or question that would take every local page down is refused at write time ---

MONEY_TEXT = "pay $250,000 range"
MONEY_FIELDS = [
    ("--label", MONEY_TEXT, "--label 1"),
    ("--label-text", MONEY_TEXT, "--label-text 1"),
    ("--label", f"target {FAKE_NUMBER}", "--label 1"),
    ("--label-text", f"target {FAKE_NUMBER}", "--label-text 1"),
    ("--question", MONEY_TEXT, "--question"),
    ("--question", f"about {FAKE_NUMBER}", "--question"),
]


@pytest.mark.parametrize(("flag", "text", "named"), MONEY_FIELDS)
def test_bank_add_refuses_a_label_or_question_with_money_or_the_comp_figure(run, root, flag, text, named):
    before = _bank_text(root)
    args = ["add", "--key", "pronouns", "--value", "they/them"]
    if flag != "--question":
        args += [flag, text]
    else:
        args += ["--label", "pronouns?", flag, text]
    code, out, err = run(*args)
    assert code == 2 and named in err
    assert "250" not in out + err and FAKE_NUMBER not in out + err and text not in out + err
    assert _bank_text(root) == before


@pytest.mark.parametrize(("flag", "text", "named"), MONEY_FIELDS)
def test_bank_set_refuses_a_label_or_question_with_money_or_the_comp_figure(run, root, flag, text, named):
    run("render")
    before, rendered = _bank_text(root), (root / "profile" / "application-answers.md").read_bytes()
    code, out, err = run("set", "email", flag, text)
    assert code == 2 and named in err
    assert "250" not in out + err and FAKE_NUMBER not in out + err and text not in out + err
    assert _bank_text(root) == before
    assert (root / "profile" / "application-answers.md").read_bytes() == rendered


def test_bank_set_names_the_second_label_when_only_it_is_bad(run, root):
    code, _, err = run("set", "email", "--label-text", "Email", "--label-text", MONEY_TEXT)
    assert code == 2 and "--label-text 2" in err and "Email" not in err


def test_bank_set_still_accepts_a_label_that_only_looks_numeric(run, root):
    code, _, err = run("set", "email", "--label-text", "Phone 123", "--question", "Room 42")
    assert code == 0, err


# --- W4.3 fix round: the comp figure never lives in a non-comp entry ---

FULLWIDTH_FIGURE = FAKE_NUMBER.translate({ord(d): ord(d) + 0xFEE0 for d in "0123456789"})
FIGURE_FORMS = [FAKE_NUMBER, "7,391,846", FULLWIDTH_FIGURE, f"about {FAKE_NUMBER} a year"]


def _plant_figure_in_email(root, text=FAKE_NUMBER):
    path = root / "profile" / "answer-bank.yaml"
    path.write_text(_bank_text(root).replace("value: ada@example.com", f"value: '{text}'"), encoding="utf-8")


@pytest.mark.parametrize("text", FIGURE_FORMS)
def test_bank_set_refuses_a_value_that_holds_the_comp_figure(run, root, text):
    run("render")
    before, rendered = _bank_text(root), (root / "profile" / "application-answers.md").read_bytes()
    code, out, err = run("set", "email", f"--value={text}")
    assert code == 2 and "--value holds the compensation figure; nothing written" in err
    assert FAKE_NUMBER not in out + err and "7,391,846" not in out + err and text not in out + err
    assert _bank_text(root) == before
    assert (root / "profile" / "application-answers.md").read_bytes() == rendered


@pytest.mark.parametrize("text", FIGURE_FORMS)
def test_bank_add_refuses_a_value_that_holds_the_comp_figure(run, root, text):
    before = _bank_text(root)
    code, out, err = run("add", "--key", "phone", "--label-text", "Phone", f"--value={text}")
    assert code == 2 and "--value holds the compensation figure; nothing written" in err
    assert FAKE_NUMBER not in out + err and text not in out + err
    assert _bank_text(root) == before


def test_bank_set_and_add_still_accept_other_numbers_as_values(run, root):
    assert run("set", "email", "--value=5551234567")[0] == 0
    assert run("add", "--key", "phone", "--label-text", "Phone", "--value=5551234567")[0] == 0
    assert run("set", "street-address", "--value=")[0] == 0  # clearing is not a match


def test_bank_show_prints_a_non_comp_entry_holding_the_figure_as_comp_with_no_value(run, root):
    _plant_figure_in_email(root)
    for args in (("show", "--key", "email"), ("show", "--key", "email", "--value-only")):
        code, out, _ = run(*args)
        shown = json.loads(out)
        assert code == 0 and shown["comp"] is True and shown["value"] is None
        assert FAKE_NUMBER not in out
    code, out, _ = run("show")
    everyone = {entry["key"]: entry for entry in json.loads(out)}
    assert code == 0
    assert everyone["email"]["comp"] is True and everyone["email"]["value"] is None
    assert everyone["full-name"]["value"] == "Ada Example" and everyone["full-name"]["comp"] is False


def test_resolve_and_fill_plan_treat_a_non_comp_entry_holding_the_figure_as_comp(run, root, tmp_path, capsys):
    _plant_figure_in_email(root)
    labels = _write(tmp_path / "labels.json", ["Email", "Full name"])
    code, out, _ = run("resolve", "--fields", labels)
    results = {r["label"]: r for r in json.loads(out)}
    assert code == 1 and FAKE_NUMBER not in out
    assert results["Email"]["status"] == "needs-human" and results["Email"]["value"] is None
    assert results["Full name"]["status"] == "exact" and results["Full name"]["value"] == "Ada Example"
    fuzzy = _write(tmp_path / "fuzzy.json", ["Emial address"])
    assert FAKE_NUMBER not in run("resolve", "--fields", fuzzy)[1]
    fields = _write(tmp_path / "fields.json", [
        {"id": "e", "label": "Email", "widget": "text", "options": None},
        {"id": "n", "label": "Full name", "widget": "text", "options": None},
        {"id": "f", "label": "Emial address", "widget": "text", "options": None},
    ])
    assert cli.main(["--root", str(root), "fill-plan", "--fields", fields]) == 0
    captured = capsys.readouterr()
    plan = {item["id"]: item for item in json.loads(captured.out)}
    assert FAKE_NUMBER not in captured.out + captured.err
    assert plan["e"]["action"] == "copy" and plan["e"].get("value") is None
    assert plan["n"]["action"] == "fill" and plan["n"]["value"] == "Ada Example"
    assert plan["f"]["action"] == "suggest"
    assert plan["f"].get("key") is None


def test_bank_show_value_only_prints_key_comp_and_value_and_nothing_else(run):
    code, out, _ = run("show", "--key", "email", "--value-only")
    assert code == 0 and json.loads(out) == {"key": "email", "comp": False, "value": "ada@example.com"}
    code, out, err = run("show", "--key", "nope", "--value-only")
    assert code == 1 and out == "" and "nope" in err
    code, out, err = run("show", "--value-only")
    assert code == 2 and out == "" and "--key" in err


def test_validate_reports_a_non_comp_entry_holding_the_figure_by_path_only(root):
    assert not [e for e in bank.validate_errors(root) if "compensation figure" in e]
    _plant_figure_in_email(root)
    errors = [e for e in bank.validate_errors(root) if "compensation figure" in e]
    assert len(errors) == 1 and "entries[1].value" in errors[0]
    assert FAKE_NUMBER not in " ".join(bank.validate_errors(root))


def test_an_invalid_label_regex_error_names_the_index_never_the_pattern(root):
    path = root / "profile" / "answer-bank.yaml"
    path.write_text(_bank_text(root).replace("labels: ['e-?mail(?: address)?']", "labels: ['(?:ok)', '(secret-SYNTH-7391846\\q']"), encoding="utf-8")
    with pytest.raises(bank.BankError) as caught:
        bank.load_bank(root)
    message = str(caught.value)
    assert "labels[1]" in message and "invalid regex" in message
    assert "SYNTH" not in message and FAKE_NUMBER not in message and "secret" not in message


# --- W4.3 fix round 2: every spelling of the comp figure, not only the masking forms ---

SPELLINGS = [
    "100000", "100,000", "$100,000", "100000.00", "1,00,000", "100k", "100K", "100.000", "100.000,00", "100 k", "100 thousand",
    "100 grand", "100kUSD", "100.0k", "0.1M", "0.1 million", ".1m", "1e5", "1.0e5", "10e4", "1OO,OOO",
    "١٠٠٠٠٠", "१०००००", "10​0000", "100​000", "1­00000",
    "１００，０００", "about 100k a year",
]
NOT_THE_FIGURE = ["5551234567", "100001", "10000", "12345", "2100000", "100", "1000000"]
REFUSAL = "--value holds the compensation figure; nothing written"


@pytest.fixture
def root100(root):
    path = root / "profile" / "answer-bank.yaml"
    path.write_text(_bank_text(root).replace("value: '7391846'", "value: '100000'"), encoding="utf-8")
    return root


@pytest.fixture
def run100(root100, capsys):
    def _run(*args):
        code = cli.main(["--root", str(root100), "bank", *args])
        captured = capsys.readouterr()
        return code, captured.out, captured.err
    return _run


def _plant_scalar(root, text):
    path = root / "profile" / "answer-bank.yaml"
    path.write_text(_bank_text(root).replace("value: ada@example.com", f"value: {json.dumps(text)}"), encoding="utf-8")


@pytest.mark.parametrize("text", SPELLINGS)
def test_set_and_add_refuse_every_spelling_of_the_comp_figure(run100, root100, text):
    before = _bank_text(root100)
    for args in (("set", "email", f"--value={text}"), ("add", "--key", "phone", "--label-text", "Phone", f"--value={text}")):
        code, out, err = run100(*args)
        # invisible characters are refused earlier still, as not printable; either way exit 2 and nothing written
        assert code == 2 and (REFUSAL in err or (text.isprintable() is False and "printable" in err)), (args, err)
        assert "100000" not in out + err and text not in out + err
    assert _bank_text(root100) == before


@pytest.mark.parametrize("text", NOT_THE_FIGURE)
def test_set_still_accepts_numbers_that_are_not_the_figure(run100, text):
    assert run100("set", "email", f"--value={text}")[0] == 0


@pytest.mark.parametrize("text", SPELLINGS)
def test_show_resolve_and_fill_plan_treat_every_spelling_as_comp(run100, root100, tmp_path, capsys, text):
    _plant_scalar(root100, text)
    code, out, _ = run100("show", "--key", "email", "--value-only")
    assert code == 0 and json.loads(out) == {"key": "email", "comp": True, "value": None}
    labels = _write(tmp_path / "labels.json", ["Email"])
    code, out, _ = run100("resolve", "--fields", labels)
    result = json.loads(out)[0]
    assert code == 1 and result["status"] == "needs-human" and result["value"] is None
    fields = _write(tmp_path / "fields.json", [{"id": "e", "label": "Email", "widget": "text", "options": None}])
    assert cli.main(["--root", str(root100), "fill-plan", "--fields", fields]) == 0
    item = json.loads(capsys.readouterr().out)[0]
    assert item["action"] == "copy" and item.get("value") is None
    assert any("entries[1].value holds the compensation figure" in e for e in bank.validate_errors(root100))


@pytest.mark.parametrize("text", NOT_THE_FIGURE)
def test_other_numbers_in_a_hand_edited_value_stay_fillable(run100, root100, text):
    _plant_scalar(root100, text)
    code, out, _ = run100("show", "--key", "email", "--value-only")
    assert json.loads(out) == {"key": "email", "comp": False, "value": text}
    assert not [e for e in bank.validate_errors(root100) if "compensation" in e]


@pytest.mark.parametrize("scalar", ["'100,000'", "'$100,000'", "'100k'", "'about 100000'", "'one hundred thousand'"])
def test_validate_errors_when_the_comp_value_is_not_plain_digits_and_add_set_fail_closed(root100, run100, scalar):
    path = root100 / "profile" / "answer-bank.yaml"
    path.write_text(_bank_text(root100).replace("value: '100000'", f"value: {scalar}"), encoding="utf-8")
    errors = [e for e in bank.validate_errors(root100) if "plain digits" in e]
    assert len(errors) == 1 and "entries[9].value of the comp entry must be plain digits" in errors[0]
    assert "hundred" not in errors[0] and "100" not in errors[0].replace("entries[9]", "")
    before = _bank_text(root100)
    code, _, err = run100("set", "email", "--value=Ada")
    assert code == 2 and "comp entry" in err and "plain digits" in err and "Ada" not in err
    assert run100("add", "--key", "phone", "--label-text", "Phone", "--value=1")[0] == 2
    assert _bank_text(root100) == before
    assert run100("set", "email", "--question=Email address")[0] == 0  # edits without a value still work


def test_a_comp_value_of_plain_digits_passes_the_new_validate_rule(root100):
    assert not [e for e in bank.validate_errors(root100) if "plain digits" in e]


def test_raw_bank_loads_are_pinned_to_the_allowed_callers():
    """A new reader of the bank must go through bank.load_guarded (or load_merged: the tracked file plus the private comp value);
    only these functions may call the raw loader."""
    import ast
    package = Path(bank.__file__).parent
    callers = set()
    for source in sorted(package.glob("*.py")):
        tree = ast.parse(source.read_text(encoding="utf-8"))
        for function in ast.walk(tree):
            if not isinstance(function, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            for node in ast.walk(function):
                if isinstance(node, ast.Call):
                    name = node.func.attr if isinstance(node.func, ast.Attribute) else getattr(node.func, "id", "")
                    if name == "load_bank":
                        callers.add(f"{source.name}:{function.name}")
    assert callers == {
        "bank.py:check_sync", "bank.py:validate_errors", "bank.py:load_merged", "bank.py:cmd_render",
        "validate.py:private_answers_warning",
        # tracked-file-only questions that must work with no private file: which keys are comp, does a comp entry hold a value
        "apply_record.py:_comp_screen", "gitops.py:_tracked_comp_value",
        # onboarding: which core keys hold an answer and which key is comp (keys only reach the output, never a value)
        "onboard.py:_bank_core", "onboard.py:_salary",
        # numbers only for the Doctor, and it must not need the private file
        "bank.py:cmd_count",
    }


def test_validate_keeps_its_other_findings_when_the_private_comp_value_is_unusable(root100, private_answers_file):
    private_answers_file({"salary-number": "250_000"})
    path = root100 / "profile" / "answer-bank.yaml"
    path.write_text(_bank_text(root100).replace("value: '100000'", "value: null"), encoding="utf-8")
    (root100 / "profile" / "application-answers.md").write_text("drifted\n", encoding="utf-8")
    errors = bank.validate_errors(root100)
    assert any("must be plain digits with no leading zero" in e for e in errors)
    assert len(errors) >= 2  # the drift finding is still reported
    assert not any("250_000" in e or "250000" in e for e in errors)


def test_count_gives_numbers_and_never_a_value(root, capsys):
    assert cli.main(["--root", str(root), "bank", "count", "--json"]) == 0
    out = capsys.readouterr().out
    counts = json.loads(out)
    assert set(counts) == {"entries", "no_value"} and counts["entries"] == len(bank.load_bank(root).entries)
    assert counts["no_value"] == sum(1 for e in bank.load_bank(root).entries if e.value is None and not e.comp)
    assert "Ada Example" not in out and "ada@example.com" not in out


def test_count_treats_a_blank_value_as_no_value(root, capsys):
    path = root / "profile" / "answer-bank.yaml"
    path.write_text(path.read_text(encoding="utf-8") + "  - key: blank\n    question: Blank?\n    labels: ['blank']\n    value: ''\n    policy: always-ask\n", encoding="utf-8")
    entries = bank.load_bank(root).entries
    assert cli.main(["--root", str(root), "bank", "count", "--json"]) == 0
    assert json.loads(capsys.readouterr().out)["no_value"] == sum(1 for e in entries if e.value is None and not e.comp) + 1


def test_count_does_not_call_the_comp_entrys_private_value_missing(root, capsys):
    path = root / "profile" / "answer-bank.yaml"
    path.write_text(path.read_text(encoding="utf-8") + "  - key: pay\n    question: Pay?\n    labels: ['pay']\n    value: null\n    policy: always-ask\n    comp: true\n", encoding="utf-8")
    before = sum(1 for e in bank.load_bank(root).entries if e.value is None and not e.comp)
    assert cli.main(["--root", str(root), "bank", "count", "--json"]) == 0
    assert json.loads(capsys.readouterr().out)["no_value"] == before


def test_count_of_a_missing_bank_is_an_error_not_a_zero(tmp_path, capsys):
    (tmp_path / "profile").mkdir()
    assert cli.main(["--root", str(tmp_path), "bank", "count", "--json"]) == 2
    assert capsys.readouterr().out == ""
