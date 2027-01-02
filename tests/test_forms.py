import json
from pathlib import Path

import pytest

from jobfinder import cli, forms

FIXTURES = Path(__file__).parent / "fixtures" / "forms"
GOLDEN = Path(__file__).parents[1] / "extension" / "test" / "golden"


def _inventory(name):
    return forms.inventory((FIXTURES / name).read_text(encoding="utf-8"))


def _row(label, widget, required, name_or_id):
    return {"label": label, "widget": widget, "required": required, "name_or_id": name_or_id}


GREENHOUSE_EXPECTED = [
    _row("First Name", "text", True, "first_name"),
    _row("Last Name", "text", True, "last_name"),
    _row("Email", "text", True, "email"),
    _row("Phone country flyout", "button-dropdown", False, "phone-country"),
    _row("Phone", "text", False, "phone"),
    _row("Country", "combobox", True, "country"),
    _row("Are you legally authorized to work in this country?", "combobox", True, "work_auth"),
    _row("How did you hear about this role?", "select", False, "source"),
    _row("Resume/CV", "file", True, "resume"),
    _row("Cover letter", "textarea", False, "cover_letter_text"),
    _row("Will you now or in the future require sponsorship?", "radio", False, "sponsorship"),
    _row("Send me text updates about this application", "checkbox", False, "sms_opt_in"),
    _row("I acknowledge the Privacy Notice", "combobox", True, "privacy_ack"),
    _row("Submit application", "submit", False, "submit_app"),
]

WORKDAY_EXPECTED = [
    _row("Job Title", "text", True, "job-title"),
    _row("Company", "text", True, "company"),
    _row("Country", "button-dropdown", True, "country-btn"),
    _row("State", "button-dropdown", False, "state-btn"),
    _row("I currently work here", "checkbox", False, "current-job"),
    _row("From", "date", True, "start-month"),
    _row("To", "date", False, "end-month"),
    _row("Role Description", "textarea", False, "role-description"),
    _row("Resume/CV", "file", False, "resume-upload"),
    _row("Save and Continue", "submit", False, "pageFooter-next"),
]

ASHBY_EXPECTED = [
    _row("Autofill from resume", "file", False, "autofill-resume"),
    _row("Full name", "text", True, "field-name"),
    _row("Email address", "text", True, "field-email"),
    _row("Resume", "file", True, "field-resume"),
    _row("Why this role?", "textarea", False, "field-why"),
    _row("Are you legally authorized to work in the United States?", "radio", True, "auth-group"),
    _row("Are you open to working onsite two days a week?", "radio", False, "remote-q"),
    _row("Location", "combobox", True, "field-location"),
    _row("Submit Application", "submit", False, ""),
]


# The new Greenhouse job board: a styled "Attach" button and a visually hidden <label for> that says "Attach" sit beside the real
# file input; the field is named by its group's heading. The panel (extension/src/labels.js) must give the same labels.
GREENHOUSE_BOARD_EXPECTED = [
    _row("First Name", "text", True, "first_name"),
    _row("Resume/CV", "file", False, "resume"),
    _row("Cover Letter", "file", False, "cover_letter"),
    _row("Submit application", "submit", False, ""),
]


# Ashby and Lever markup: the question sits in the field's own block and nothing ties it to the control.
ASHBY_ENTRY_EXPECTED = [
    _row("Name", "text", True, "_systemfield_name"),
    _row("Location", "combobox", True, ""),
    _row("Are you authorized to work lawfully in the United States?", "radio", True, ""),
    _row("May we share your information with other organizations?", "radio", False, ""),
    _row("Where did you hear about our job posting?", "combobox", True, ""),
    _row("What is your current age?", "radio", False, "s_cf0f"),
    _row("Gender", "radio", False, "s_gender"),
    _row("Submit Application", "submit", False, ""),
]

LEVER_EXPECTED = [
    _row("Resume/CV", "file", False, "resume-upload-input"),
    _row("Full name", "text", True, "name"),
    _row("Current location", "text", False, "location-input"),
    _row("Do you currently reside in the USA?", "radio", True, "cards[00000000-0000-4000-8000-000000000001][field0]"),
    _row("What project of yours is most like this role?", "textarea", True, "cards[00000000-0000-4000-8000-000000000002][field0]"),
    _row("Anything else?", "textarea", False, "cards[00000000-0000-4000-8000-000000000002][field1]"),
    _row("How did you hear about this opportunity?", "select", True, "cards[00000000-0000-4000-8000-000000000003][field0]"),
    _row("Submit application", "submit", False, "btn-submit"),
]


@pytest.mark.parametrize("name, expected", [
    ("ashby_entry.html", ASHBY_ENTRY_EXPECTED),
    ("lever_cards.html", LEVER_EXPECTED),
    ("greenhouse_like.html", GREENHOUSE_EXPECTED),
    ("greenhouse_board_upload.html", GREENHOUSE_BOARD_EXPECTED),
    ("workday_like_step.html", WORKDAY_EXPECTED),
    ("ashby_like.html", ASHBY_EXPECTED),
])
def test_fixture_inventory_matches_expected_fields(name, expected):
    assert _inventory(name) == expected


@pytest.mark.parametrize("name", ["greenhouse_like.html", "greenhouse_board_upload.html", "workday_like_step.html", "ashby_like.html"])
def test_each_fixture_reports_its_submit_button_as_submit(name):
    submits = [f for f in _inventory(name) if f["widget"] == "submit"]
    assert len(submits) == 1
    assert _inventory(name)[-1]["widget"] == "submit"


def test_greenhouse_hidden_required_shim_is_not_a_field():
    labels = [f["label"] for f in _inventory("greenhouse_like.html")]
    assert labels.count("Country") == 1
    assert all(f["name_or_id"] != "" for f in _inventory("greenhouse_like.html"))


def test_greenhouse_attach_button_is_not_reported_beside_the_file_input():
    widgets = [f["widget"] for f in _inventory("greenhouse_like.html")]
    assert widgets.count("file") == 1
    assert "Attach" not in [f["label"] for f in _inventory("greenhouse_like.html")]


def test_workday_decoy_button_and_date_parts_are_not_separate_fields():
    fields = _inventory("workday_like_step.html")
    assert [f["widget"] for f in fields].count("file") == 1
    assert "Select files" not in [f["label"] for f in fields]
    assert "Cancel" not in [f["label"] for f in fields]
    assert [f["widget"] for f in fields].count("date") == 2
    assert {"Month", "Year"}.isdisjoint(f["label"] for f in fields)


def test_workday_progress_list_is_not_a_field():
    labels = [f["label"] for f in _inventory("workday_like_step.html")]
    assert "My Experience" not in labels


def test_ashby_option_group_is_one_radio_not_two_buttons():
    fields = _inventory("ashby_like.html")
    assert [f["widget"] for f in fields].count("radio") == 2
    assert "Yes" not in [f["label"] for f in fields]
    assert "Upload file" not in [f["label"] for f in fields]


@pytest.mark.parametrize("name", sorted(path.name.removesuffix(".labels.json") for path in GOLDEN.glob("*.labels.json")))
def test_the_golden_labels_the_panel_is_held_to_are_these(name):
    golden = json.loads((GOLDEN / f"{name}.labels.json").read_text(encoding="utf-8"))
    assert [f["label"] for f in _inventory(f"{name}.html")] == golden


def test_two_questions_in_one_block_never_borrow_each_others_text():
    html = '<div><div>First question</div><div><textarea name="cards[a][field0]"></textarea></div><div><textarea name="cards[a][field1]"></textarea></div></div>'
    assert [f["label"] for f in forms.inventory(html)] == ["First question", "cards[a][field1]"]


def test_an_option_is_never_the_question():
    html = '<div><label><input type="radio" name="g">Yes</label><label><input type="radio" name="g">No</label></div>'
    before = '<div><label>Yes <input type="radio" name="g"></label><label>No <input type="radio" name="g"></label></div>'
    asked = f"<section><p>Will you relocate?</p>{before}</section>"
    assert [f["label"] for f in forms.inventory(asked)] == ["Will you relocate?"]
    assert len(forms.inventory(html)) == 1


# label sources, one at a time, so each lookup rule is proven alone

LABEL_CASES = [
    ('<label for="a">By for</label><input id="a">', "By for"),
    ('<input id="a" aria-label="By aria">', "By aria"),
    ('<label>Wrapped <input id="a"></label>', "Wrapped"),
    ('<input id="a" placeholder="By placeholder">', "By placeholder"),
    ('<p>Preceding words</p><input id="a">', "Preceding words"),
    ('<span id="l">By labelledby</span><input id="a" aria-labelledby="l">', "By labelledby"),
    ('<input id="only_id">', "only_id"),
]


@pytest.mark.parametrize("html, label", LABEL_CASES)
def test_label_resolution_sources(html, label):
    fields = forms.inventory(f"<form>{html}</form>")
    assert [f["label"] for f in fields] == [label]


def test_the_visible_label_beats_aria_label_and_that_beats_the_placeholder():
    """The order of labels.js: the panel and `jf form-inventory` must name a field the same."""
    html = '<label for="a">Visible</label><input id="a" aria-label="Aria" placeholder="Hint"><input id="b" aria-label="Aria wins" placeholder="Hint">'
    assert [field["label"] for field in forms.inventory(html)] == ["Visible", "Aria wins"]


def test_generic_placeholder_defers_to_preceding_text():
    html = '<div>Tell us more</div><textarea id="t" placeholder="Type here..."></textarea>'
    assert forms.inventory(html)[0]["label"] == "Tell us more"


def test_preceding_text_is_consumed_by_the_first_field_only():
    html = "<div>Only once</div><input id=a><input id=b>"
    assert [f["label"] for f in forms.inventory(html)] == ["Only once", "b"]


def test_required_mark_variants_are_stripped_and_flag_required():
    html = ('<label for="a">One *</label><input id="a">'
            '<label for="b">Two (required)</label><input id="b">'
            '<label for="c">Three</label><input id="c" required>'
            '<label for="d">Four</label><input id="d" aria-required="true">'
            '<label for="e">Five</label><input id="e">')
    assert [(f["label"], f["required"]) for f in forms.inventory(html)] == [
        ("One", True), ("Two", True), ("Three", True), ("Four", True), ("Five", False)]


def test_widget_classification_for_native_controls():
    html = ('<input id="t"><input id="p" type="password"><input id="e" type="email"><input id="u" type="url">'
            '<textarea id="x"></textarea><select id="s"><option>a</option></select>'
            '<input id="c" type="checkbox"><input id="f" type="file"><input id="d" type="date">'
            '<input id="h" type="hidden"><input id="go" type="submit" value="Send it">')
    assert [(f["name_or_id"], f["widget"]) for f in forms.inventory(html)] == [
        ("t", "text"), ("p", "text"), ("e", "text"), ("u", "text"), ("x", "textarea"), ("s", "select"),
        ("c", "checkbox"), ("f", "file"), ("d", "date"), ("go", "submit")]


def test_radios_with_one_name_collapse_to_one_field_labelled_by_legend():
    html = ('<fieldset><legend>Pick one</legend><label><input type="radio" name="g" value="1"> A</label>'
            '<label><input type="radio" name="g" value="2"> B</label></fieldset>')
    assert forms.inventory(html) == [_row("Pick one", "radio", False, "g")]


def test_haspopup_button_is_a_button_dropdown_and_plain_button_is_ignored():
    html = '<button type="button" id="b1" aria-haspopup="listbox" aria-label="Pick">x</button><button type="button">Help</button>'
    assert forms.inventory(html) == [_row("Pick", "button-dropdown", False, "b1")]


@pytest.mark.parametrize("text", ["Submit", "Apply now", "Save and Continue", "Review and submit"])
def test_submit_like_button_text_is_reported_as_submit(text):
    fields = forms.inventory(f'<button type="button" id="go">{text}</button>')
    assert [f["widget"] for f in fields] == ["submit"]


def test_page_without_fields_gives_empty_inventory():
    assert forms.inventory("<html><body><p>Nothing to fill</p></body></html>") == []


def test_unclosed_and_malformed_markup_does_not_raise():
    assert forms.inventory("<form><div><label for=a>Broken<input id=a><p>text")[0]["name_or_id"] == "a"


# command

@pytest.fixture
def run(capsys):
    def _run(*args):
        code = cli.main(["form-inventory", *args])
        captured = capsys.readouterr()
        return code, captured.out, captured.err
    return _run


def test_cli_prints_fields_and_labels_for_a_fixture(run):
    code, out, _ = run(str(FIXTURES / "greenhouse_like.html"))
    payload = json.loads(out)
    assert code == 0
    assert payload["fields"] == GREENHOUSE_EXPECTED
    assert payload["labels"] == [row["label"] for row in GREENHOUSE_EXPECTED]


def test_cli_labels_only_prints_a_json_array_of_strings(run):
    code, out, _ = run(str(FIXTURES / "ashby_like.html"), "--labels-only")
    labels = json.loads(out)
    assert code == 0
    assert labels == [row["label"] for row in ASHBY_EXPECTED]
    assert all(isinstance(label, str) for label in labels)


def test_cli_labels_only_drops_blank_labels_and_duplicates(run, tmp_path):
    page = tmp_path / "p.html"
    page.write_text('<label for="a">Same</label><input id="a"><label for="b">Same</label><input id="b"><input type="text">')
    code, out, _ = run(str(page), "--labels-only")
    assert code == 0
    assert json.loads(out) == ["Same"]


def test_cli_missing_file_exits_2_with_message(run, tmp_path):
    code, out, err = run(str(tmp_path / "absent.html"))
    assert code == 2 and out == "" and "absent.html" in err


def test_cli_directory_instead_of_file_exits_2(run, tmp_path):
    code, _, err = run(str(tmp_path))
    assert code == 2 and err


def test_cli_undecodable_file_exits_2(run, tmp_path):
    page = tmp_path / "bad.html"
    page.write_bytes(b"\xff\xfe\x00bad")
    code, _, err = run(str(page))
    assert code == 2 and "bad.html" in err


def test_cli_page_with_no_fields_exits_1(run, tmp_path):
    page = tmp_path / "empty.html"
    page.write_text("<p>no form here</p>")
    code, out, err = run(str(page))
    assert code == 1 and out == "" and "no form fields" in err


def test_cli_rejects_unknown_argument(run, tmp_path):
    with pytest.raises(SystemExit) as exc:
        run(str(tmp_path / "x.html"), "--bogus")
    assert exc.value.code == 2


def test_aria_hidden_shim_input_outside_a_wrapper_is_skipped():
    html = '<label for="a">Real</label><input id="a"><input tabindex="-1" aria-hidden="true" required id="shim">'
    assert [f["name_or_id"] for f in forms.inventory(html)] == ["a"]


def test_aria_hidden_file_input_is_still_reported():
    assert [f["widget"] for f in forms.inventory('<input type="file" id="f" aria-hidden="true">')] == ["file"]


def test_upload_source_buttons_around_a_file_input_are_not_an_option_group():
    html = ('<div role="group" aria-labelledby="r"><span id="r">Resume</span>'
            '<button type="button">Attach</button><button type="button">Dropbox</button>'
            '<input type="file" id="resume"></div>')
    assert forms.inventory(html) == [_row("Resume", "file", False, "resume")]


@pytest.mark.parametrize("label", ["Attach", "Upload", "Choose file", "Browse...", "Attach a file (optional)", "Drag and drop or click to upload"])
def test_upload_action_label_does_not_name_a_file_input(label):
    html = (f'<div role="group" aria-labelledby="h"><div id="h">Resume/CV</div><label for="r">{label}</label>'
            '<input type="file" id="r"></div>')
    assert forms.inventory(html) == [_row("Resume/CV", "file", False, "r")]


def test_upload_action_label_without_a_better_name_falls_back_to_the_input_name_never_the_action_word():
    html = '<label for="r">Attach</label><input type="file" id="r" name="photo">'
    assert [f["label"] for f in forms.inventory(html)] == ["r"]


def test_upload_label_that_names_the_document_is_kept():
    html = '<label for="r">Upload your resume</label><input type="file" id="r">'
    assert [f["label"] for f in forms.inventory(html)] == ["Upload your resume"]


def test_group_heading_names_a_file_input_only_when_the_group_holds_that_one_upload():
    html = ('<fieldset><legend>Documents</legend><label for="a">Upload</label><input type="file" id="a" name="resume">'
            '<label for="b">Upload</label><input type="file" id="b" name="cover_letter"></fieldset>')
    assert [f["label"] for f in forms.inventory(html)] == ["a", "b"]
