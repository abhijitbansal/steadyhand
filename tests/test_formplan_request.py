"""`jf form-plan request`: the masked form inventory, the value-free hint and the bank index a form-plan run reads.

The run never sees a bank value: `hint.json` is `jf fill-plan` with every value and `option_texts` removed, and `bank-index.json`
lists key, question, labels, policy and whether a value is stored, with the comp entry (and any entry holding the figure) left out.
"""
import io
import json
import shutil
from pathlib import Path

import pytest

from jobfinder import cli, formplan, formplan_request

FIXTURE = Path(__file__).parent / "fixtures" / "site_tracker"
JOB = "2026-10-01-acme-ai-vp-engineering"
FIGURE = "7391846"  # made up, written only into tmp_path
COMBO_VALUE = "Springfield Metropolitan Area"  # a fill-policy value that a combo's option_texts would carry
LITERAL = "555 867 5309 ext 42"  # a never-fill value long enough to be a guarded literal
BANK = f"""\
version: 1
entries:
  - key: full-name
    question: Full name
    labels: ['name']
    value: Ada Example
    policy: fill
  - key: home-city
    question: Home city
    labels: ['city']
    value: {COMBO_VALUE}
    policy: fill
    ats_options:
      greenhouse:
        {COMBO_VALUE}: ['{COMBO_VALUE}', 'Springfield']
  - key: work-auth
    question: Work authorization
    labels: ['authorized to work']
    value: 'Yes'
    policy: fill
  - key: private-phone
    question: Private phone
    labels: ['private phone']
    value: {LITERAL}
    policy: never-fill
  - key: sneaky
    question: Sneaky entry
    labels: ['sneaky']
    value: 'prefers {FIGURE} as pay'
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


@pytest.fixture
def root(tmp_path, private_answers_file):
    ws = tmp_path / "t"
    shutil.copytree(FIXTURE, ws)
    (ws / "profile" / "answer-bank.yaml").write_text(BANK, encoding="utf-8")
    job_md = ws / "tracker" / "jobs" / JOB / "job.md"
    job_md.write_text(job_md.read_text(encoding="utf-8").replace("status: applied", "status: tailored"), encoding="utf-8")
    private_answers_file({"salary-number": FIGURE})
    return ws


def plans_dir(root):
    return root / "tracker" / "jobs" / JOB / "form-plans"


def field(id_, label, widget="text", **extra):
    return {"id": id_, "label": label, "widget": widget, "required": False, "options": None, **extra}


def inventory(fields=None, slots=None, url="https://boards.greenhouse.io/acme/jobs/1", ats="greenhouse"):
    return {"url": url, "ats": ats, "fields": [field("f1", "Full name")] if fields is None else fields, "slots": slots or []}


def run(root, monkeypatch, body, job=JOB):
    text = body if isinstance(body, str) else json.dumps(body)
    monkeypatch.setattr("sys.stdin", io.StringIO(text))
    return cli.main(["--root", str(root), "form-plan", "request", job])


def files(root, n=1):
    folder = plans_dir(root) / str(n)
    return {path.name: path.read_text(encoding="utf-8") for path in folder.iterdir()}


def read(root, name, n=1):
    return json.loads((plans_dir(root) / str(n) / name).read_text(encoding="utf-8"))


def test_request_mints_lowest_free_number(root, monkeypatch, capsys):
    assert run(root, monkeypatch, inventory()) == 0
    assert capsys.readouterr().out == "1\n"
    assert run(root, monkeypatch, inventory()) == 0
    assert capsys.readouterr().out == "2\n"
    assert sorted(files(root, 1)) == ["bank-index.json", "hint.json", "options.json", "request.json"]
    (plans_dir(root) / "1" / "request.json").unlink()
    assert run(root, monkeypatch, inventory()) == 0
    assert capsys.readouterr().out == "1\n"
    assert formplan.MAX_NUMBER == 99 and formplan.FORM_PLAN_STATUSES == ("tailored",)


def test_request_refuses_non_tailored_job(root, monkeypatch, capsys):
    job_md = root / "tracker" / "jobs" / JOB / "job.md"
    job_md.write_text(job_md.read_text(encoding="utf-8").replace("status: tailored", "status: pursue"), encoding="utf-8")
    assert run(root, monkeypatch, inventory()) == 2
    assert "tailored" in capsys.readouterr().err
    assert not plans_dir(root).exists()


def test_request_strips_url_query_and_fragment(root, monkeypatch):
    assert run(root, monkeypatch, inventory(url="https://user:pw@Boards.Greenhouse.io:8443/acme/jobs/1/?gh_src=abc&token=SECRET#apply")) == 0
    stored = read(root, "request.json")
    assert stored["url"] == "https://boards.greenhouse.io/acme/jobs/1/"
    text = (plans_dir(root) / "1" / "request.json").read_text(encoding="utf-8")
    assert "SECRET" not in text and "gh_src" not in text and "apply" not in text and "pw" not in text and "8443" not in text


def test_request_refuses_a_url_that_is_not_http(root, monkeypatch, capsys):
    assert run(root, monkeypatch, inventory(url="javascript:alert(1)")) == 2
    assert "address" in capsys.readouterr().err


def test_request_caps(root, monkeypatch, capsys):
    too_many = inventory(fields=[field(f"f{i}", "Full name") for i in range(151)])
    long_label = inventory(fields=[field("f1", "x" * 1001)])
    many_options = inventory(fields=[field("f1", "Pick", "select", options=[f"o{i}" for i in range(201)])])
    long_option = inventory(fields=[field("f1", "Pick", "select", options=["o" * 201])])
    long_context = inventory(fields=[field("f1", "Full name", context="c" * 301)])
    too_many_slots = inventory(slots=[{"id": f"s{i}", "label": "Resume", "accept": ".pdf", "hints": [], "has_file": False} for i in range(21)])
    huge = json.dumps(inventory()) + " " * (513 * 1024)
    sentences = set()
    for body in (too_many, long_label, many_options, long_option, long_context, too_many_slots, huge):
        capsys.readouterr()
        assert run(root, monkeypatch, body) == 2
        err = capsys.readouterr().err
        assert err.startswith("error: ") and len(err) < 200
        sentences.add(err)
    assert len(sentences) == 7  # each cap has its own fixed sentence
    assert not plans_dir(root).exists()


def test_request_refuses_a_malformed_body(root, monkeypatch, capsys):
    for body in ("not json", "[]", json.dumps({"url": "https://a.example/x"}), json.dumps(inventory(fields=[field("f1", "A"), field("f1", "B")]))):
        assert run(root, monkeypatch, body) == 2
        assert "error:" in capsys.readouterr().err


def test_hint_has_no_values(root, monkeypatch):
    fields = [field("f1", "Name"), field("f2", "City", "typeahead"), field("f3", "Authorized to work?", "select", options=["Yes", "No"])]
    assert run(root, monkeypatch, inventory(fields=fields)) == 0
    text = (plans_dir(root) / "1" / "hint.json").read_text(encoding="utf-8")
    assert COMBO_VALUE not in text and "Ada Example" not in text and "option_texts" not in text and '"value"' not in text
    rows = {row["id"]: row for row in json.loads(text)}
    assert set(rows["f1"]) == {"id", "action", "key", "chosen_option", "reason"}
    assert rows["f1"]["action"] == "fill" and rows["f1"]["key"] == "full-name" and rows["f1"]["chosen_option"] is None
    assert rows["f2"]["action"] == "fill" and rows["f2"]["key"] == "home-city"
    assert rows["f3"]["chosen_option"] == "Yes"  # a scanned option of a select is kept


def test_hint_names_the_option_of_a_dropdown_only_when_its_options_were_read(root, monkeypatch):
    fields = [field("f1", "City", "react-select", options=["Springfield Metropolitan Area", "Other"]), field("f2", "City", "typeahead")]
    assert run(root, monkeypatch, inventory(fields=fields)) == 0
    read_one, unread = read(root, "hint.json")
    assert read_one["action"] == unread["action"] == "fill"
    assert read_one["chosen_option"] == "Springfield Metropolitan Area" and unread["chosen_option"] is None


def test_bank_index_has_no_values_and_no_comp_entry(root, monkeypatch):
    assert run(root, monkeypatch, inventory()) == 0
    text = (plans_dir(root) / "1" / "bank-index.json").read_text(encoding="utf-8")
    index = {row["key"]: row for row in json.loads(text)}
    assert "salary-number" not in index and "Salary expectations" not in text
    assert set(index["full-name"]) == {"key", "question", "labels", "policy", "has_value"}
    assert index["full-name"] == {"key": "full-name", "question": "Full name", "labels": ["name"], "policy": "fill", "has_value": True}
    for value in ("Ada Example", COMBO_VALUE, LITERAL, FIGURE):
        assert value not in text


def test_bank_index_drops_entry_holding_comp_figure(root, monkeypatch):
    assert run(root, monkeypatch, inventory()) == 0
    keys = {row["key"] for row in read(root, "bank-index.json")}
    assert "sneaky" not in keys and {"full-name", "home-city", "work-auth", "private-phone"} <= keys


def add_entry(root, key, question, labels, value="x"):
    path = root / "profile" / "answer-bank.yaml"
    path.write_text(path.read_text(encoding="utf-8") + f"  - key: {key}\n    question: {question}\n    labels: {labels}\n    value: {value}\n    policy: fill\n", encoding="utf-8")


def test_bank_index_refuses_comp_figure_in_a_question_or_label(root, monkeypatch, capsys):
    # `jf local-data` exits 2 on such a bank (its audit scans key, question and labels for the figure); so does this request, naming no text
    for question, labels in ((f"Pay near {FIGURE}?", "['pay']"), ("Pay?", f"['pay {FIGURE}']"), ("Pay?", "['pay 7,391,846']"), ("Pay?", "['pay 7.391.846']")):
        add_entry(root, "pay-note", question, labels)
        capsys.readouterr()
        assert run(root, monkeypatch, inventory()) == 2
        err = capsys.readouterr().err
        assert err.startswith("error: ") and "7391" not in err and "7,391" not in err
        assert not plans_dir(root).exists()
        path = root / "profile" / "answer-bank.yaml"
        path.write_text(BANK, encoding="utf-8")


def test_bank_index_masks_money_in_question_and_labels(root, monkeypatch):
    add_entry(root, "bonus-note", "Is a $5,000 bonus fine?", "['bonus $5,000 sign-on']")
    assert run(root, monkeypatch, inventory()) == 0
    text = (plans_dir(root) / "1" / "bank-index.json").read_text(encoding="utf-8")
    row = {r["key"]: r for r in json.loads(text)}["bonus-note"]
    assert row["question"] == "Is a [amount] bonus fine?" and row["labels"] == ["bonus [amount] sign-on"]
    assert "5,000" not in text


def test_any_withheld_label_refuses_the_whole_request(root, monkeypatch, capsys):
    """One withheld label among ordinary ones refuses the whole form: a partial request would let one start test many guesses at the figure
    (each withheld label is a row that must be `yours`, which the status shows)."""
    fields = [field("f1", f"Call me on {LITERAL}", "select", options=["a", "b"], context="section"), field("f2", "Full name")]
    assert run(root, monkeypatch, inventory(fields=fields)) == 2
    err = capsys.readouterr().err
    assert err == f"error: {formplan_request.SENTENCES['withheld']}\n"
    assert LITERAL not in err and not plans_dir(root).exists()


def test_a_job_with_every_plan_number_used_refuses_before_any_masking(root, monkeypatch, capsys):
    """No free plan number is told before the mask runs, so that refusal says nothing about the form: a withheld label and an ordinary one get the
    same sentence (a start that tried guesses at the figure after burning the numbers would otherwise learn from the difference)."""
    for n in range(1, formplan.MAX_NUMBER + 1):
        folder = plans_dir(root) / str(n)
        folder.mkdir(parents=True)
        (folder / "request.json").write_text("{}", encoding="utf-8")
    full = f"error: all {formplan.MAX_NUMBER} plan numbers of this job are used\n"
    for fields in ([field("f1", f"Call me on {LITERAL}")], [field("f1", "Full name")], [field(f"pay{FIGURE}", "Full name")]):
        capsys.readouterr()
        assert run(root, monkeypatch, inventory(fields=fields)) == 2
        assert capsys.readouterr().err == full


def test_an_id_the_mask_would_change_refuses_with_the_withheld_sentence(root, monkeypatch, capsys):
    """A refusal that depends on the mask must be the one sentence every mask refusal gives (the panel route keeps its slot for exactly it): an id with
    the figure in it, a field's or a slot's, must not be told apart from a withheld label, or a client could test guesses through ids for free."""
    for text in (f"pay{FIGURE}", "bonus$5,000"):  # the comp figure; money, which the mask turns into [amount]
        for body in (inventory(fields=[field(text, "Full name")]),
                     inventory(slots=[{"id": text, "label": "Resume", "accept": ".pdf", "hints": [], "has_file": False}])):
            capsys.readouterr()
            assert run(root, monkeypatch, body) == 2
            assert capsys.readouterr().err == f"error: {formplan_request.SENTENCES['withheld']}\n", text
            assert not plans_dir(root).exists()


def test_the_shape_refusals_for_an_id_keep_their_own_sentence(root, monkeypatch, capsys):
    for fields in ([field("a b", "Full name")], [field("x" * 101, "Full name")], [field("f1", "A"), field("f1", "B")]):
        capsys.readouterr()
        assert run(root, monkeypatch, inventory(fields=fields)) == 2
        assert capsys.readouterr().err == f"error: {formplan_request.SENTENCES['id']}\n"


def test_a_withheld_slot_label_refuses_the_whole_request_too(root, monkeypatch, capsys):
    slots = [{"id": "s1", "label": f"Upload {LITERAL}", "accept": ".pdf", "hints": [], "has_file": False}]
    assert run(root, monkeypatch, inventory(slots=slots)) == 2
    assert capsys.readouterr().err == f"error: {formplan_request.SENTENCES['withheld']}\n" and not plans_dir(root).exists()


def test_withheld_option_and_context_are_dropped(root, monkeypatch):
    fields = [field("f1", "Pick one", "select", options=["Fine", f"Phone {LITERAL}", "Other"], context=f"Reach {LITERAL}")]
    assert run(root, monkeypatch, inventory(fields=fields)) == 0
    stored = read(root, "request.json")["fields"][0]
    assert stored["options"] == ["Fine", "Other"] and stored["context"] is None


def test_options_that_collide_after_the_mask_become_distinct_and_the_live_texts_go_to_options_json(root, monkeypatch):
    """Money in an option text is masked in request.json, so two options can read the same to the run. request.json tells them apart by index; the raw
    texts go to `options.json` (jf's own file, the run never reads it), same order, so `resolve` can emit the text the page really has."""
    live = ["1,001-5,000 employees", "5,001-10,000 employees", f"Phone {LITERAL}", "Just me"]
    assert run(root, monkeypatch, inventory(fields=[field("f1", "Company size", "select", options=live), field("f2", "Full name")])) == 0
    shown = read(root, "request.json")["fields"][0]["options"]
    assert len(shown) == 3 and len(set(shown)) == 3  # the withheld one is dropped, the other three are told apart
    assert shown[0].endswith(" (option 1)") and shown[1].endswith(" (option 2)") and shown[2] == "Just me"
    assert "1,001" not in "".join(shown) and "5,001" not in "".join(shown)
    assert read(root, "options.json") == {"f1": ["1,001-5,000 employees", "5,001-10,000 employees", "Just me"]}  # parallel to `shown`; no key for a field with no options


def test_options_json_never_holds_an_option_the_request_dropped(root, monkeypatch):
    fields = [field("f1", "Pick one", "select", options=["Fine", f"Phone {LITERAL}", f"pay {FIGURE}", "Other"])]
    assert run(root, monkeypatch, inventory(fields=fields)) == 0
    assert read(root, "request.json")["fields"][0]["options"] == ["Fine", "Other"]
    text = (plans_dir(root) / "1" / "options.json").read_text(encoding="utf-8")
    assert json.loads(text) == {"f1": ["Fine", "Other"]} and LITERAL not in text and FIGURE not in text


def test_all_withheld_refused(root, monkeypatch, capsys):
    fields = [field("f1", f"Number {LITERAL}"), field("f2", f"Other {LITERAL}")]
    assert run(root, monkeypatch, inventory(fields=fields)) == 2
    assert "error:" in capsys.readouterr().err
    assert not plans_dir(root).exists()


def test_money_in_context_masked(root, monkeypatch):
    fields = [field("f1", "Full name", context="Range is $150,000 to $180,000")]
    assert run(root, monkeypatch, inventory(fields=fields)) == 0
    text = (plans_dir(root) / "1" / "request.json").read_text(encoding="utf-8")
    assert "[amount]" in text and "150,000" not in text and "180,000" not in text


def test_slots_are_masked_and_kept(root, monkeypatch):
    slots = [{"id": "s1", "label": "Resume", "accept": ".pdf,.docx", "hints": ["Attach $5 form"], "has_file": True}]
    assert run(root, monkeypatch, inventory(slots=slots)) == 0
    stored = read(root, "request.json")["slots"][0]
    assert stored["label"] == "Resume" and stored["has_file"] is True and stored["accept"] == ".pdf,.docx" and stored["hints"] == ["Attach [amount] form"]


def test_reused_number_clears_old_files(root, monkeypatch, capsys):
    assert run(root, monkeypatch, inventory()) == 0
    folder = plans_dir(root) / "1"
    (folder / "request.json").unlink()
    (folder / "values.json").write_text('{"stale": true}', encoding="utf-8")
    (folder / "draft-1.md").write_text("stale", encoding="utf-8")
    capsys.readouterr()
    assert run(root, monkeypatch, inventory()) == 0
    assert capsys.readouterr().out == "1\n"
    assert sorted(files(root, 1)) == ["bank-index.json", "hint.json", "options.json", "request.json"]


def test_request_refuses_a_symbolic_link_folder(root, monkeypatch, tmp_path, capsys):
    outside = tmp_path / "elsewhere"
    outside.mkdir()
    plans_dir(root).symlink_to(outside)
    assert run(root, monkeypatch, inventory()) == 2
    assert "not a plain folder" in capsys.readouterr().err
    assert list(outside.iterdir()) == []


def test_plan_dir_refuses_a_linked_number_folder(root, tmp_path):
    outside = tmp_path / "elsewhere"
    outside.mkdir()
    plans_dir(root).mkdir()
    (plans_dir(root) / "3").symlink_to(outside)
    with pytest.raises(ValueError):
        formplan.plan_dir(root, JOB, 3)
    assert formplan.plan_dir(root, JOB, 4) == plans_dir(root) / "4"


def test_number_and_job_arguments_are_checked(root):
    for bad in (0, 100, -1):
        with pytest.raises(ValueError):
            formplan.plan_dir(root, JOB, bad)
    with pytest.raises(ValueError):
        formplan.plan_dir(root, "../etc", 1)
    with pytest.raises(ValueError):
        formplan.plan_dir(root, "2026-01-01-no-such-job", 1)


def test_missing_private_file_refuses_with_a_fixed_sentence(root, monkeypatch, capsys, private_answers_file):
    private_answers_file(None).unlink()  # the fixture already wrote one at this path
    assert run(root, monkeypatch, inventory()) == 2
    err = capsys.readouterr().err
    assert err.startswith("error: ") and FIGURE not in err
    assert not plans_dir(root).exists()


def test_the_run_files_carry_no_comp_figure_or_private_text(root, monkeypatch):
    fields = [field("f1", "Salary expectations"), field("f2", "Full name")]
    assert run(root, monkeypatch, inventory(fields=fields)) == 0
    for text in files(root).values():
        assert FIGURE not in text
    assert read(root, "hint.json")[0]["action"] == "copy" and read(root, "hint.json")[0]["key"] == "salary-number"


def test_gitignore_covers_form_plans():
    ignore = (Path(__file__).parent.parent / ".gitignore").read_text(encoding="utf-8")
    assert "tracker/jobs/*/form-plans/" in ignore.splitlines()
