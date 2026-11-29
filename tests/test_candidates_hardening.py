"""W5.10 fix wave: the free run's request text (F1), the size of candidates.json (F2, F7), alerts mail text (F3), the ignore list (F6) and
URL checks (F9). Each test starts from a repro of the adversarial review. Every workspace is synthetic, under tmp_path."""
import json
from pathlib import Path

import pytest

from jobfinder import candidates, candidates_schema, cli, export, frontmatter, history, ignored, localdata, store
from tests.test_candidates import (  # noqa: F401  (planted_ws and grievance_ws are fixtures)
    PLANTED, SCORES, TODAY, WORD, grievance_ws, item, link_job, link_run, planted_ws, read_doc, scored, track, write_link,
)

RUN_ID = candidates.RUN_ID


def request_of(root, run):
    return json.loads((Path(root) / "tracker" / "candidates" / run / "request.json").read_text(encoding="utf-8"))


# ---- F1: the request text is cleaned like every other owner or web text, and never refused ----

AMOUNT_TEXTS = [
    ("VP roles paying over $250,000 or at least 225k", ["250,000", "225k"]),
    ("Heads of platform, at least 300000 base", ["300000"]),
    ("Directors 250 thousand to 300 thousand", ["250 thousand", "300 thousand"]),
]


@pytest.mark.parametrize(("text", "gone"), AMOUNT_TEXTS)
def test_new_run_redacts_money_in_the_request_text(tmp_path, text, gone):
    run = candidates.new_run(tmp_path, "free", "cli", TODAY, text=text)
    stored = request_of(tmp_path, run)["text"]
    assert "[amount]" in stored
    assert not any(piece in stored for piece in gone)


def test_the_reviewers_repro_text_keeps_no_figure_and_no_grievance_wording(tmp_path):
    run = candidates.new_run(tmp_path, "free", "cli", TODAY, text="VP roles paying over $250,000, I was laid off and feel underpaid at 225k")
    assert request_of(tmp_path, run)["text"] == "[withheld]"  # "laid off" and "underpaid" are guard grievance terms: the whole text goes


def test_new_run_cli_redacts_money_in_the_request_text(tmp_path, capsys):
    assert cli.main(["--root", str(tmp_path), "candidates", "new-run", "--mode", "free", "--text", "roles over $250,000 please"]) == 0
    run = capsys.readouterr().out.strip()
    assert RUN_ID.fullmatch(run)
    assert request_of(tmp_path, run)["text"] == "roles over [amount] please"


PLANTED_TEXTS = {
    "clean": "platform engineering leadership roles",
    "bank digits": f"roles near {PLANTED}",
    "bank word": f"roles at {WORD} labs",
    "comp figure in a spelling the amount rule misses": "roles paying 100.000 a year",
    "grievance term": "roles after zzgrievance at my last employer",
}


def test_the_request_text_is_masked_silently_never_refused_and_never_echoed(grievance_ws, capsys):
    """A refusal would be a yes/no oracle on the bank, the comp figure and the guard terms (a start that fails gives its daily slot back)."""
    answers = {}
    for label, text in PLANTED_TEXTS.items():
        code = cli.main(["--root", str(grievance_ws), "candidates", "new-run", "--mode", "free", "--text", text])
        out = capsys.readouterr()
        run = out.out.strip()
        answers[label] = (code, bool(RUN_ID.fullmatch(run)), out.err)
        assert text not in out.out + out.err
        stored = request_of(grievance_ws, run)["text"]
        assert isinstance(stored, str) and stored != ""
        if label != "clean":
            assert PLANTED not in stored and WORD not in stored and "100.000" not in stored and "zzgrievance" not in stored, label
    assert set(answers.values()) == {(0, True, "")}  # same exit, a run id and nothing on stderr, whatever the text held


def test_a_request_text_with_any_bank_literal_is_withheld_whole(grievance_ws):
    """Masking in place would let a run read back which of several guesses hit; money alone is not secret and keeps its in-place `[amount]`."""
    word_run = candidates.new_run(grievance_ws, "free", "cli", TODAY, text=PLANTED_TEXTS["bank word"])
    assert request_of(grievance_ws, word_run)["text"] == "[withheld]"
    guesses = candidates.new_run(grievance_ws, "free", "cli", TODAY, text=f"guess A: nothing like it guess B: {WORD} guess C: roles near {PLANTED[:3]}x")
    assert request_of(grievance_ws, guesses)["text"] == "[withheld]"
    digits_run = candidates.new_run(grievance_ws, "free", "cli", TODAY, text=PLANTED_TEXTS["bank digits"])
    assert request_of(grievance_ws, digits_run)["text"] == "roles near [amount]"  # money redaction runs first and is not secret
    clean_run = candidates.new_run(grievance_ws, "free", "cli", TODAY, text="roles over $250,000 please")
    assert request_of(grievance_ws, clean_run)["text"] == "roles over [amount] please"
    comp_run = candidates.new_run(grievance_ws, "free", "cli", TODAY, text=PLANTED_TEXTS["comp figure in a spelling the amount rule misses"])
    assert request_of(grievance_ws, comp_run)["text"] == "[withheld]"
    grievance_run = candidates.new_run(grievance_ws, "free", "cli", TODAY, text=PLANTED_TEXTS["grievance term"])
    assert request_of(grievance_ws, grievance_run)["text"] == "[withheld]"


def test_a_broken_guard_config_stops_the_mint_without_quoting_it(planted_ws):
    (planted_ws / "profile" / "guard-config.yaml").write_text("grievance_terms_extra: ['(unclosed secret-term']\n", encoding="utf-8")
    with pytest.raises(ValueError, match="guard config invalid; run jf validate") as caught:
        candidates.new_run(planted_ws, "free", "cli", TODAY, text="find roles")
    assert "secret-term" not in str(caught.value)
    assert not (planted_ws / "tracker" / "candidates").exists()


def test_a_broken_bank_stops_the_mint_with_a_fixed_message(planted_ws):
    (planted_ws / "profile" / "answer-bank.yaml").write_text("entries: [", encoding="utf-8")
    with pytest.raises(ValueError, match="answer bank invalid; run jf bank check") as caught:
        candidates.new_run(planted_ws, "free", "cli", TODAY, text="find roles")
    assert "find roles" not in str(caught.value)
    assert not (planted_ws / "tracker" / "candidates").exists()


# ---- F2: candidates.json stays readable by jf itself ----

def big_item(n, size, char="x"):
    return item(n, source_id=f"web:big:{n}", url=f"https://boards.example/big/{n}", description=char * size)


def fill(root, run, per_call, calls, size, char="x"):
    number = 0
    for _ in range(calls):
        batch = []
        for _ in range(per_call):
            number += 1
            batch.append(big_item(number, size, char))
        candidates.ingest(root, run, batch, TODAY)


def doc_path(root, run):
    return Path(root) / "tracker" / "candidates" / run / "candidates.json"


def test_the_write_cap_is_safely_below_the_read_cap():
    assert candidates_schema.MAX_DOC_READ_BYTES == candidates_schema.MAX_PAYLOAD_BYTES * 4
    assert candidates_schema.MAX_DOC_WRITE_BYTES <= candidates_schema.MAX_DOC_READ_BYTES * 3 // 4  # room for the scores a score run adds


def test_a_full_run_of_the_longest_descriptions_stays_readable(tmp_path):
    """500 items of 20,000 characters is 10 MB of text; the reviewer's repro turned `jf validate` red and hid the run on /find."""
    run = candidates.new_run(tmp_path, "free", "cli", TODAY, text="find roles")
    fill(tmp_path, run, 100, 5, 20_000)
    size = doc_path(tmp_path, run).stat().st_size
    assert size <= candidates_schema.MAX_DOC_WRITE_BYTES < candidates_schema.MAX_DOC_READ_BYTES
    doc = read_doc(tmp_path, run)
    assert doc["received"] == 500 and len(doc["items"]) == 500  # every item is kept; only descriptions give way
    candidates.finish(tmp_path, run)
    assert candidates.validate_errors(tmp_path) == []
    runs, unreadable = candidates.read_runs(tmp_path)
    assert unreadable == 0 and [r["run"] for r in runs] == [run]
    assert cli.main(["--root", str(tmp_path), "local-data"]) == 0


def test_the_reviewers_repro_of_twenty_big_files_no_longer_breaks_validate(tmp_path):
    run = candidates.new_run(tmp_path, "free", "cli", TODAY, text="find roles")
    fill(tmp_path, run, 20, 21, 19_999)  # the probe: 20 files of 20 items, then one more
    assert doc_path(tmp_path, run).stat().st_size <= candidates_schema.MAX_DOC_WRITE_BYTES
    candidates.finish(tmp_path, run)
    assert candidates.validate_errors(tmp_path) == []
    assert read_doc(tmp_path, run)["items"][0]["description"] == "x" * 19_999  # the early items keep what they sent


@pytest.mark.parametrize("char", ["é", "日", "\U0001f600", '"', "\n"])
def test_the_cap_counts_bytes_not_characters(tmp_path, char):
    run = candidates.new_run(tmp_path, "free", "cli", TODAY, text="find roles")
    fill(tmp_path, run, 100, 5, 20_000, char=char)
    assert doc_path(tmp_path, run).stat().st_size <= candidates_schema.MAX_DOC_WRITE_BYTES
    candidates.finish(tmp_path, run)
    assert candidates.validate_errors(tmp_path) == []
    assert len(read_doc(tmp_path, run)["items"]) == 500


def test_a_description_is_cut_not_the_add_refused_and_the_run_hears_nothing_about_it(tmp_path, capsys):
    run = candidates.new_run(tmp_path, "free", "cli", TODAY, text="find roles")
    fill(tmp_path, run, 100, 4, 20_000)  # 8 MB of ascii would be stored uncut
    batch = tmp_path / "posting-1.json"
    batch.write_text(json.dumps([big_item(900 + n, 20_000) for n in range(20)]), encoding="utf-8")
    assert cli.main(["--root", str(tmp_path), "candidates", "add", "--run", run, "--json", str(batch)]) == 0
    out = capsys.readouterr()
    assert json.loads(out.out) == {"received": 20, "rejected": []} and out.err == ""
    items = read_doc(tmp_path, run)["items"]
    assert len(items) == 420 and len(items[-1]["description"]) < 20_000
    assert items[-1]["url"] == "https://boards.example/big/919"  # everything but the description survives


def test_a_document_already_over_the_cap_drops_new_items_silently_and_keeps_the_old_ones(tmp_path, capsys):
    run = candidates.new_run(tmp_path, "free", "cli", TODAY, text="find roles")
    fill(tmp_path, run, 100, 2, 20_000)
    doc = read_doc(tmp_path, run)
    doc["items"][0]["description"] = "y" * 20_000
    padding = {**doc["items"][1], "description": "z" * 20_000}
    for n in range(100, 200):  # a file an older jf wrote: past the write cap, still under the read cap
        doc["items"].append({**padding, "id": f"c{n + 101}", "source_id": f"pad:{n}"})
    doc["received"] = len(doc["items"])
    doc_path(tmp_path, run).write_text(json.dumps(doc, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    assert candidates_schema.MAX_DOC_WRITE_BYTES < doc_path(tmp_path, run).stat().st_size < candidates_schema.MAX_DOC_READ_BYTES
    before = doc_path(tmp_path, run).read_text(encoding="utf-8")
    batch = tmp_path / "posting-1.json"
    batch.write_text(json.dumps([big_item(9000, 20_000)]), encoding="utf-8")
    assert cli.main(["--root", str(tmp_path), "candidates", "add", "--run", run, "--json", str(batch)]) == 0
    assert json.loads(capsys.readouterr().out) == {"received": 1, "rejected": []}  # the run hears the same as for a stored item
    stored = read_doc(tmp_path, run)
    assert [i["description"] for i in stored["items"]] == [i["description"] for i in doc["items"]]  # nothing old was rewritten, nothing new stored
    assert stored["received"] == doc["received"] + 1 and doc_path(tmp_path, run).read_text(encoding="utf-8") != before


def test_an_item_whose_other_fields_are_all_at_their_longest_still_cannot_push_past_the_cap(tmp_path):
    run = candidates.new_run(tmp_path, "free", "cli", TODAY, text="find roles")
    heavy = [
        item(n, company="\u65e5" * 120, title="\u65e5" * 200, location="\u65e5" * 120, source_id="\u65e5" * 200, pay_text="\u65e5" * 200, reason="\u65e5" * 200,
             url="https://boards.example/" + "\u65e5" * 2000 + str(n), description="\u65e5" * 20_000)
        for n in range(500)
    ]
    for start in range(0, 500, 100):
        candidates.ingest(tmp_path, run, heavy[start:start + 100], TODAY)
    assert doc_path(tmp_path, run).stat().st_size <= candidates_schema.MAX_DOC_WRITE_BYTES
    candidates.finish(tmp_path, run)
    assert candidates.validate_errors(tmp_path) == []


# ---- F3: alert mail text never reaches candidates.json ----

MAIL_BODY = "Hi Jordan, your job alert: VP Engineering at Acme (Shelbyville). Unsubscribe: https://www.linkedin.com/e/v2?t=abc " + "mail text " * 50


def alert_item(n, **over):
    return item(n, source="linkedin-alert", source_id=f"linkedin:{1000 + n}", url=f"https://www.linkedin.com/jobs/view/{1000 + n}/", description=MAIL_BODY, **over)


def test_an_alerts_run_stores_no_description_whatever_it_sends(tmp_path):
    run = candidates.new_run(tmp_path, "alerts", "manager", TODAY)
    assert candidates.ingest(tmp_path, run, [alert_item(1), item(2, title="Head of Platform", description=MAIL_BODY)], TODAY)["added"] == 2
    assert [i["description"] for i in read_doc(tmp_path, run)["items"]] == ["", ""]
    assert "Unsubscribe" not in doc_path(tmp_path, run).read_text(encoding="utf-8")


def test_a_linkedin_alert_item_stores_no_description_in_any_run(tmp_path):
    run = candidates.new_run(tmp_path, "free", "cli", TODAY, text="find roles")
    candidates.ingest(tmp_path, run, [alert_item(1), item(2, title="Head of Platform")], TODAY)
    assert [i["description"] for i in read_doc(tmp_path, run)["items"]] == ["", "Lead the platform team."]


def test_the_empty_description_is_not_an_error_and_add_prints_the_same_thing(tmp_path, capsys):
    run = candidates.new_run(tmp_path, "alerts", "manager", TODAY)
    batch = tmp_path / "posting-1.json"
    batch.write_text(json.dumps([alert_item(1)]), encoding="utf-8")
    assert cli.main(["--root", str(tmp_path), "candidates", "add", "--run", run, "--json", str(batch)]) == 0
    assert json.loads(capsys.readouterr().out) == {"received": 1, "rejected": []}


# ---- F9: a link that carries a bare figure is not a link ----

FIGURE_LINKS = [
    "https://acme.example/apply?min=250000",
    "https://acme.example/apply/250k",
    "https://acme.example/apply?pay=250,000",
    "https://acme.example/apply?range=200-250K",
    "https://acme.example/apply?pay=%24250%2C000",
    "https://acme.example/apply?base=1.2M",
    "https://acme.example/jobs/vp-250%20thousand",
    "https://acme.example/apply?x=1250000",
    "https://acme.example/jobs/120000",  # a bare round figure in a path
    "https://acme.example/apply?id=250000",  # and as the value of a query key
]
ID_LINKS = [  # a job id of five or more digits is an id, not pay
    "https://boards.greenhouse.io/acme/jobs/4012345678",
    "https://jobs.acme.example/vp-eng?gh_jid=123456",
    "https://acme.wd1.myworkdayjobs.com/en-US/External/job/Remote/VP-Eng_R-100234",
    "https://acme.example/careers/12345",
    "https://jobs.lever.co/acme/0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b",
    "https://www.indeed.com/viewjob?jk=abc123def456",
    "https://acme.example/careers/JR-150000",  # a requisition id with a prefix is an id even when its digits are round
    "https://acme.example/jobs/R2026000",
]


@pytest.mark.parametrize("url", FIGURE_LINKS)
def test_suggest_link_refuses_a_link_with_a_bare_figure_from_the_input_alone(tmp_path, url):
    job = link_job(tmp_path)
    run = link_run(tmp_path, job)
    write_link(tmp_path, run, url)
    with pytest.raises(ValueError, match="holds a money amount"):
        candidates.suggest_link(tmp_path, run, TODAY)


@pytest.mark.parametrize("url", ID_LINKS)
def test_suggest_link_still_takes_a_link_that_carries_only_a_job_id(tmp_path, url):
    job = link_job(tmp_path)
    run = link_run(tmp_path, job)
    write_link(tmp_path, run, url)
    candidates.suggest_link(tmp_path, run, TODAY)
    assert frontmatter.read(job / "job.md").meta["apply_url_suggested"] == url  # taken means stored, exactly as written (no query to clean in these)


@pytest.mark.parametrize("url", FIGURE_LINKS)
def test_the_page_withholds_a_candidate_link_with_a_bare_figure(tmp_path, url):
    run = candidates.new_run(tmp_path, "free", "cli", TODAY, text="find roles")
    candidates.ingest(tmp_path, run, [item(1, url=url)], TODAY)  # add holds no figure check: a run learns nothing from it
    assert localdata.build(tmp_path, "2026-10-26T12:00:00+00:00")["candidates"][0]["items"][0]["url"] is None


@pytest.mark.parametrize("url", ID_LINKS)
def test_the_page_shows_a_candidate_link_that_carries_only_a_job_id(tmp_path, url):
    run = candidates.new_run(tmp_path, "free", "cli", TODAY, text="find roles")
    candidates.ingest(tmp_path, run, [item(1, url=url)], TODAY)
    shown = localdata.build(tmp_path, "2026-10-26T12:00:00+00:00")["candidates"][0]["items"][0]["url"]
    assert shown is not None and shown.startswith("https://")


def test_a_suggested_link_with_a_figure_is_stored_from_an_older_file_but_withheld_by_the_page(tmp_path):
    job = link_job(tmp_path)
    store.update_fields(tmp_path, job.name, {"apply_url_suggested": "https://acme.example/apply?min=250000"}, TODAY)
    row = localdata.build(tmp_path, "2026-10-26T12:00:00+00:00")["jobs"][0]
    assert row["apply_url_suggested"] is None and row["links_withheld"] is True
