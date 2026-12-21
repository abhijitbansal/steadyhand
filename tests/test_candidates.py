"""Candidate runs: tracker/candidates/<run>/candidates.json, `jf candidates ...`, `jf fetch-ats --candidates`.

Candidate text is untrusted web or email text. Every test here uses a synthetic workspace under tmp_path.
"""
import inspect
import json
import os
import re
from datetime import date

import pytest
import yaml

from jobfinder import candidates, candidates_cli, candidates_schema, cli, comp, export, frontmatter, ignored, init_workspace, localdata, score, store, validate
from jobfinder.sources import ats
from jobfinder.store import Posting


def eng_us_criteria(root):
    """Criteria naming both presets: the pre-filters follow `profile/search-criteria.md` and are off without it."""
    (root / "profile").mkdir(parents=True, exist_ok=True)
    (root / "profile" / "search-criteria.md").write_text(
        "## Titles\nTitle filter: engineering-leadership\n\n## Location\nLocation filter: us\n", encoding="utf-8")

TODAY = date(2026, 10, 26)
SCORES = dict(function=1.0, company=0.8, title=1.0, location=1.0, team=0.5)
MONEY_TITLE = "VP Engineering ($300,000 base)"
PLANTED = "424242"  # a withheld bank value of digits
WORD = "Quillfeather"  # a withheld bank value of letters


def item(n=1, **overrides):
    base = dict(
        company="Zeta Labs", title="VP Engineering", location="Remote - US", url=f"https://boards.example/acme/{n}",
        source="web-search", source_id=f"web:acme:{n}", pay_text=None, description="Lead the platform team.",
        subscores=None, reason=None,
    )
    return {**base, **overrides}


def scored(n=1, **overrides):
    return item(n, **{"subscores": dict(SCORES), "reason": "Platform org at scale", **overrides})


@pytest.fixture
def run_id(tmp_path):
    return candidates.new_run(tmp_path, "free", "cli", TODAY, text="find director roles")


@pytest.fixture
def boards_run(tmp_path):
    return candidates.new_run(tmp_path, "boards", "cli", TODAY)


def read_doc(root, run):
    return json.loads((root / "tracker" / "candidates" / run / "candidates.json").read_text(encoding="utf-8"))


def finish(root, run):
    """What the manager does when a run ends."""
    candidates.finish(root, run)


def track(root, **overrides):
    args = dict(company="Acme AI", title="VP Engineering", url="https://x.example/9", source="ats", source_id="greenhouse:acme:9", location="Remote - US")
    path, outcome = store.upsert_job(root, Posting(**{**args, **overrides}), TODAY)
    assert outcome == "new"
    return path


# ---- new_run ----

def test_new_run_mints_the_id_and_writes_the_only_request_file(tmp_path):
    run = candidates.new_run(tmp_path, "alerts", "manager", TODAY)
    assert candidates.RUN_ID.fullmatch(run) and run.startswith("2026-10-26-find-")
    request = json.loads((tmp_path / "tracker" / "candidates" / run / "request.json").read_text(encoding="utf-8"))
    assert request["mode"] == "alerts" and request["via"] == "manager" and request["started"]
    assert request["text"] is None and "job" not in request
    assert candidates.new_run(tmp_path, "alerts", "manager", TODAY) != run


def test_new_run_link_mode_resolves_the_job_and_reads_company_and_title_from_it(tmp_path):
    job = track(tmp_path, company="Globex", title="CTO")
    run = candidates.new_run(tmp_path, "link", "panel", TODAY, job_ref=job.name)
    request = json.loads((tmp_path / "tracker" / "candidates" / run / "request.json").read_text(encoding="utf-8"))
    assert (request["job"], request["company"], request["title"]) == (job.name, "Globex", "CTO")
    with pytest.raises(ValueError, match="link mode needs a job"):
        candidates.new_run(tmp_path, "link", "panel", TODAY)
    with pytest.raises(store.TrackerError):
        candidates.new_run(tmp_path, "link", "panel", TODAY, job_ref="2026-01-01-nope")


@pytest.mark.parametrize("kwargs, message", [
    ({"mode": "bogus"}, "mode must be one of"),
    ({"mode": "free", "via": "reconstructed"}, "via must be one of"),
    ({"mode": "free", "text": "x" * 501}, "text is longer than 500"),
    ({"mode": "free", "text": "bad\x00text"}, "text holds a control character"),
    ({"mode": "free"}, "free mode needs a request text"),
    ({"mode": "free", "text": "   "}, "free mode needs a request text"),
    ({"mode": "boards", "text": "fintech"}, "a request text goes with free mode only"),
    ({"mode": "alerts", "text": "fintech"}, "a request text goes with free mode only"),
    ({"mode": "page", "text": "https://boards.example/job/1"}, "a request text goes with free mode only"),
])
def test_new_run_refuses_bad_input_and_creates_nothing(tmp_path, kwargs, message):
    args = dict(mode="free", via="cli", today=TODAY, text=None)
    args.update(kwargs)
    mode, via, today = args.pop("mode"), args.pop("via"), args.pop("today")
    with pytest.raises(ValueError, match=message):
        candidates.new_run(tmp_path, mode, via, today, **args)
    assert not (tmp_path / "tracker" / "candidates").exists()


def test_new_run_collapses_a_multi_line_request_to_one_line(tmp_path):
    run = candidates.new_run(tmp_path, "free", "cli", TODAY, text="find  roles\nin   Shelbyville\t")
    request = json.loads((tmp_path / "tracker" / "candidates" / run / "request.json").read_text(encoding="utf-8"))
    assert request["text"] == "find roles in Shelbyville"


# ---- add ----

def test_add_validates_each_item_and_keeps_the_rest(tmp_path, run_id):
    result = candidates.ingest(tmp_path, run_id, [item(1, url="ftp://nope.example/x"), item(2), "not an object"], TODAY)
    assert result["added"] == 1 and [index for index, _ in result["rejected"]] == [0, 2]
    assert all(isinstance(reason, str) and reason for _, reason in result["rejected"])
    doc = read_doc(tmp_path, run_id)
    assert [i["id"] for i in doc["items"]] == ["c1"] and doc["items"][0]["source_id"] == "web:acme:2"
    assert doc["run"] == run_id and doc["mode"] == "free" and doc["via"] == "cli" and doc["started"]


def test_add_accepts_one_object_as_well_as_a_list(tmp_path, run_id):
    assert candidates.ingest(tmp_path, run_id, item(1), TODAY)["added"] == 1


def test_add_stores_the_item_schema(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [scored(1, pay_text="$260,000 - $300,000")], TODAY)
    stored = read_doc(tmp_path, run_id)["items"][0]
    assert set(stored) == set(candidates.ITEM_KEYS)
    assert (stored["status"], stored["job"], stored["decided"]) == ("new", None, None)
    assert not {"comp_flag", "score", "band"} & set(stored)  # derived at list and accept time, never stored
    assert stored["filtered"] is None and stored["subscores"] == SCORES and stored["reason"] == "Platform org at scale"


@pytest.mark.parametrize("override", [
    {"url": "https://user:pw@boards.example/x"},
    {"url": "javascript:alert(1)"},
    {"url": "https://boards.example/a b"},
    {"url": "https://boards.example/" + "a" * 2050},
    {"url": "http://localhost:4827/api"},
    {"url": "http://127.0.0.1/x"},
    {"url": "http://192.168.1.5/x"},
    {"company": ""},
    {"company": "A" * 121},
    {"title": "T" * 201},
    {"source": "carrier-pigeon"},
    {"source_id": ""},
    {"source_id": "s" * 201},
    {"pay_text": "p" * 201},
    {"description": "bad\x00text"},
    {"reason": "r" * 201},
    {"title": 7},
    {"subscores": {"function": 1}},
    {"subscores": dict(SCORES, function=1.5)},
    {"subscores": dict(SCORES, team=True)},
    {"subscores": dict(SCORES, team=float("nan"))},
    {"subscores": dict(SCORES, extra=1)},
    {"status": "accepted"},
    {"score": 100},
    {"band": "pursue"},
    {"comp_flag": "pass"},
    {"id": "c9"},
])
def test_add_rejects_a_bad_item_and_writes_nothing(tmp_path, run_id, override):
    result = candidates.ingest(tmp_path, run_id, [item(1, **override)], TODAY)
    assert result["added"] == 0 and len(result["rejected"]) == 1
    assert read_doc(tmp_path, run_id)["items"] == []


def test_rejection_messages_name_the_key_and_never_the_value(tmp_path, run_id):
    secret = "https://user:hunter2@boards.example/x"
    reasons = [r for _, r in candidates.ingest(tmp_path, run_id, [item(1, url=secret), item(2, title=7, company="Zorblax")], TODAY)["rejected"]]
    assert "url" in reasons[0] and "title" in reasons[1]
    assert all("hunter2" not in r and "Zorblax" not in r for r in reasons)


def test_add_normalises_whitespace_and_drops_invisible_characters(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [item(1, title="VP \n Engineering​ ", company="Acme\tAI")], TODAY)
    stored = read_doc(tmp_path, run_id)["items"][0]
    assert (stored["title"], stored["company"]) == ("VP Engineering", "Acme AI")


def test_add_to_a_missing_or_malformed_run_raises(tmp_path):
    with pytest.raises(ValueError, match="no such run"):
        candidates.ingest(tmp_path, "2026-10-26-find-deadbeef", [item()], TODAY)
    with pytest.raises(ValueError, match="not a run id"):
        candidates.ingest(tmp_path, "../jobs", [item()], TODAY)


def test_add_with_a_non_list_non_object_payload_raises(tmp_path, run_id):
    with pytest.raises(ValueError, match="list of items"):
        candidates.ingest(tmp_path, run_id, "text", TODAY)


def test_add_dedupes_against_tracked_ignored_and_itself(tmp_path, run_id):
    track(tmp_path)  # source_id greenhouse:acme:9
    track(tmp_path, company="Globex", title="CTO", url="https://x.example/10", source_id="greenhouse:globex:1")
    ignored.add_entry(tmp_path, scope="posting", company="Hooli", title="Head of AI", source_id="web:hooli:1", reason="", found_via="web-search", today=TODAY)
    ignored.add_entry(tmp_path, scope="company", company="Initech Inc.", reason="", found_via="web-search", today=TODAY)
    batch = [
        item(1, source_id="greenhouse:acme:9"),  # tracked by source id
        item(2, company="Globex", title="CTO", source_id="web:globex:77"),  # tracked by company and title
        item(3, company="Hooli", title="Head of AI", source_id="web:hooli:1"),  # ignored posting
        item(4, company="Initech", title="CTO", source_id="web:initech:1"),  # ignored company
        item(5), item(5),  # repeated within the batch
    ]
    result = candidates.ingest(tmp_path, run_id, batch, TODAY)
    assert (result["added"], result["skipped_tracked"], result["skipped_ignored"], result["duplicate"]) == (1, 2, 2, 1)
    assert candidates.ingest(tmp_path, run_id, [item(5)], TODAY)["duplicate"] == 1  # and in a later call
    assert [i["source_id"] for i in read_doc(tmp_path, run_id)["items"]] == ["web:acme:5"]


def test_add_dedupes_against_new_items_of_another_run_but_not_decided_ones(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [item(1), item(2)], TODAY)
    candidates.ignore(tmp_path, run_id, "c2", "posting", "no", TODAY)
    other = candidates.new_run(tmp_path, "free", "cli", TODAY, text="find roles")
    ignored.undo(tmp_path, "i1")  # the owner changes their mind
    result = candidates.ingest(tmp_path, other, [item(1), item(2)], TODAY)
    assert (result["added"], result["duplicate"]) == (1, 1)


def test_add_keeps_the_filtered_marker_for_a_non_target_title(tmp_path, run_id):
    eng_us_criteria(tmp_path)
    candidates.ingest(tmp_path, run_id, [item(1, title="Sales Engineer"), item(2)], TODAY)
    marks = [i["filtered"] for i in read_doc(tmp_path, run_id)["items"]]
    assert marks == ["title filter", None]


def test_list_scores_with_the_same_weights_as_jf_score(tmp_path, run_id):
    cases = [("$260,000 - $300,000", "pass"), ("$165,000 - $170,000", "review"), ("$120,000 - $150,000", "below-floor"), (None, "unknown")]
    candidates.ingest(tmp_path, run_id, [scored(n, pay_text=text) for n, (text, _) in enumerate(cases, 1)], TODAY)
    rows = candidates.list_items(tmp_path, run=run_id)
    for row, (text, flag) in zip(rows, cases):
        expected = score.combine(**SCORES, comp_flag=comp.comp_flag(*comp.parse_base_range(text)))
        assert row["comp_flag"] == flag
        assert (row["score"], row["band"]) == (expected.score, expected.band)
    assert rows[2]["band"] == "skip"  # a below-floor pay gates the band


def test_an_item_without_subscores_lists_the_pay_check_but_no_score_and_no_band(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [item(1, pay_text="$260,000")], TODAY)
    row = candidates.list_items(tmp_path, run=run_id)[0]
    assert (row["score"], row["band"], row["comp_flag"]) == (None, None, "pass")


def test_add_keeps_a_url_with_query_and_fragment(tmp_path, run_id):
    url = "https://boards.example/job?gh_jid=123&x=2&utm_source=feed&ref=a#apply"
    candidates.ingest(tmp_path, run_id, [item(1, url=url)], TODAY)
    assert read_doc(tmp_path, run_id)["items"][0]["url"] == "https://boards.example/job?gh_jid=123&x=2#apply"


# ---- list ----

def test_list_new_spans_runs_and_leaves_out_decided_items(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [item(1), item(2)], TODAY)
    other = candidates.new_run(tmp_path, "boards", "cli", TODAY)
    candidates.ingest(tmp_path, other, [item(3)], TODAY)
    candidates.ignore(tmp_path, run_id, "c1", "posting", "", TODAY)
    rows = candidates.list_new(tmp_path)
    assert sorted((r["run"], r["id"]) for r in rows) == sorted([(run_id, "c2"), (other, "c1")])
    assert all(r["status"] == "new" for r in rows)
    assert len(candidates.list_items(tmp_path, run=run_id)) == 2  # one run, every status


def test_list_new_skips_a_damaged_run_instead_of_failing(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [item(1)], TODAY)
    damaged = candidates.new_run(tmp_path, "free", "cli", TODAY, text="find roles")
    (tmp_path / "tracker" / "candidates" / damaged / "candidates.json").write_text("{not json", encoding="utf-8")
    assert [r["id"] for r in candidates.list_new(tmp_path)] == ["c1"]
    with pytest.raises(ValueError, match="candidates.json"):
        candidates.ingest(tmp_path, damaged, [item(2)], TODAY)


# ---- accept ----

def test_accept_upserts_scored_and_marks_the_item(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [scored(1, pay_text="$260,000 - $300,000", description="JD text")], TODAY)
    path = candidates.accept(tmp_path, run_id, "c1", TODAY, note="looks right")
    meta = frontmatter.read(path / "job.md").meta
    expected = score.combine(**SCORES, comp_flag="pass")
    assert (meta["status"], meta["score"], meta["score_band"]) == ("scored", expected.score, expected.band)
    assert meta["comp_posted"] == "$260,000 - $300,000" and meta["base_min"] == 260000 and meta["sources"] == ["web-search"]
    assert meta["urls"] == ["https://boards.example/acme/1"] and meta["source_ids"] == ["web:acme:1"]
    assert "Platform org at scale" in meta["score_reasons"]
    kinds = [(h["kind"], h.get("from"), h.get("to"), h.get("note")) for h in meta["history"]]
    assert kinds == [("status", None, "found", None), ("status", "found", "scored", "looks right")]
    assert "JD text" in (path / "jd.md").read_text(encoding="utf-8")
    stored = read_doc(tmp_path, run_id)["items"][0]
    assert (stored["status"], stored["job"], stored["decided"]) == ("accepted", path.name, TODAY.isoformat())
    assert not any(p.name == "candidates" for p in (tmp_path / "tracker" / "jobs").iterdir())
    finish(tmp_path, run_id)
    assert cli.main(["--root", str(tmp_path), "validate"]) == 0


def test_accept_of_a_gated_candidate_records_the_gate_and_its_skip_band(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [scored(1, pay_text="$120,000 - $150,000")], TODAY)
    meta = frontmatter.read(candidates.accept(tmp_path, run_id, "c1", TODAY) / "job.md").meta
    assert meta["score_band"] == "skip" and score.GATE_COMP in meta["score_reasons"]


def test_accept_without_subscores_lands_found_and_refuses_a_note(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [item(1)], TODAY)
    with pytest.raises(ValueError, match="note needs a scored"):
        candidates.accept(tmp_path, run_id, "c1", TODAY, note="x")
    assert read_doc(tmp_path, run_id)["items"][0]["status"] == "new"
    assert not (tmp_path / "tracker" / "jobs").exists()
    meta = frontmatter.read(candidates.accept(tmp_path, run_id, "c1", TODAY) / "job.md").meta
    assert (meta["status"], meta["score"]) == ("found", None)


def test_accept_refuses_a_decided_or_unknown_item(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [scored(1)], TODAY)
    candidates.accept(tmp_path, run_id, "c1", TODAY)
    with pytest.raises(ValueError, match="already accepted"):
        candidates.accept(tmp_path, run_id, "c1", TODAY)
    with pytest.raises(ValueError, match="no candidate c9"):
        candidates.accept(tmp_path, run_id, "c9", TODAY)
    assert len(list((tmp_path / "tracker" / "jobs").glob("*/job.md"))) == 1


def test_accept_of_a_company_ignored_item_is_allowed_because_it_is_explicit(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [scored(1)], TODAY)
    ignored.add_entry(tmp_path, scope="company", company="Zeta Labs", reason="", found_via="web-search", today=TODAY)  # after it was added
    path = candidates.accept(tmp_path, run_id, "c1", TODAY)
    assert frontmatter.read(path / "job.md").meta["status"] == "scored"


def test_accept_of_a_job_tracked_in_the_meantime_never_overwrites_its_score(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [scored(1, source_id="greenhouse:acme:9")], TODAY)
    existing = track(tmp_path)
    store.record_score(tmp_path, existing.name, 55, "review", [], TODAY)
    store.set_status(tmp_path, existing.name, "pursue", TODAY)
    path = candidates.accept(tmp_path, run_id, "c1", TODAY)
    meta = frontmatter.read(path / "job.md").meta
    assert path == existing and (meta["status"], meta["score"]) == ("pursue", 55)
    assert read_doc(tmp_path, run_id)["items"][0]["job"] == existing.name


def test_accept_finishes_the_score_of_a_job_a_crash_left_at_found(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [scored(1)], TODAY)
    posting = Posting(company="Acme AI", title="VP Engineering", url="https://boards.example/acme/1", source="web-search", source_id="web:acme:1")
    left = store.upsert_job(tmp_path, posting, TODAY, force=True)[0]
    assert frontmatter.read(left / "job.md").meta["status"] == "found"
    path = candidates.accept(tmp_path, run_id, "c1", TODAY)
    meta = frontmatter.read(path / "job.md").meta
    assert path == left and meta["status"] == "scored" and meta["score"] is not None


# ---- ignore ----

def test_ignore_writes_the_ignore_list_and_marks_the_item(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [item(1), item(2, company="Globex")], TODAY)
    posting = candidates.ignore(tmp_path, run_id, "c1", "posting", "not senior enough", TODAY)
    company = candidates.ignore(tmp_path, run_id, "c2", "company", "", TODAY)
    entries = {e["id"]: e for e in ignored.load(tmp_path)}
    assert entries[posting["id"]]["scope"] == "posting" and entries[posting["id"]]["source_id"] == "web:acme:1"
    assert entries[posting["id"]]["found_via"] == "web-search" and entries[posting["id"]]["reason"] == "not senior enough"
    assert entries[company["id"]]["scope"] == "company" and "source_id" not in entries[company["id"]]
    assert [i["status"] for i in read_doc(tmp_path, run_id)["items"]] == ["ignored", "ignored"]
    assert read_doc(tmp_path, run_id)["items"][0]["decided"] == TODAY.isoformat()


def test_ignore_of_a_decided_item_is_refused_and_a_repeat_entry_still_marks_the_item(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [item(1), item(2, company="Globex")], TODAY)
    candidates.accept(tmp_path, run_id, "c1", TODAY)
    with pytest.raises(ValueError, match="already accepted"):
        candidates.ignore(tmp_path, run_id, "c1", "posting", "", TODAY)
    ignored.add_entry(tmp_path, scope="company", company="Globex", reason="", found_via="web-search", today=TODAY)
    entry = candidates.ignore(tmp_path, run_id, "c2", "company", "", TODAY)
    assert entry["id"] == "i1" and read_doc(tmp_path, run_id)["items"][1]["status"] == "ignored"
    with pytest.raises(ValueError, match="scope must be one of"):
        candidates.ignore(tmp_path, run_id, "c2", "everything", "", TODAY)


# ---- score_items ----

def score_run(root, target):
    return candidates.new_run(root, "score", "cli", TODAY, target_run=target)


def test_score_items_fills_only_known_ids_in_the_target_run(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [item(1), item(2)], TODAY)
    scoring = score_run(tmp_path, run_id)
    filled = candidates.score_items(tmp_path, scoring, [
        {"id": "c1", "subscores": dict(SCORES), "pay_text": "$260,000 - $300,000", "reason": "Fits"},
        {"id": "c9", "subscores": dict(SCORES)},
    ], TODAY)
    assert filled == 1
    first, second = read_doc(tmp_path, run_id)["items"]
    assert first["subscores"] == SCORES and first["pay_text"] == "$260,000 - $300,000" and first["reason"] == "Fits"
    assert second["subscores"] is None
    rows = candidates.list_items(tmp_path, run=run_id)
    assert rows[0]["band"] == score.combine(**SCORES, comp_flag="pass").band and rows[1]["score"] is None
    candidates.score_items(tmp_path, scoring, [{"id": "c1", "pay_text": "$100,000 - $120,000"}], TODAY)  # pay text alone
    assert candidates.list_items(tmp_path, run=run_id)[0]["band"] == "skip"
    assert not (tmp_path / "tracker" / "candidates" / scoring / "candidates.json").exists()  # nothing lands in the score run


def test_candidates_json_holds_no_pay_check_score_or_band_after_scoring(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [scored(1, pay_text="$100,000 - $120,000")], TODAY)
    candidates.score_items(tmp_path, score_run(tmp_path, run_id), [{"id": "c1", "subscores": dict(SCORES), "pay_text": "$100,000 - $120,000"}], TODAY)
    text = (tmp_path / "tracker" / "candidates" / run_id / "candidates.json").read_text(encoding="utf-8")
    assert not any(f'"{key}"' in text for key in ("comp_flag", "score", "band"))  # a score run learns no pay-floor result from the file


def test_a_score_run_names_its_target_and_only_a_score_run_scores(tmp_path, run_id):
    scoring = score_run(tmp_path, run_id)
    request = json.loads((tmp_path / "tracker" / "candidates" / scoring / "request.json").read_text(encoding="utf-8"))
    assert request["mode"] == "score" and request["target_run"] == run_id
    with pytest.raises(ValueError, match="score mode needs a target run"):
        candidates.new_run(tmp_path, "score", "cli", TODAY)
    with pytest.raises(ValueError, match="only score and links mode take a target run"):
        candidates.new_run(tmp_path, "free", "cli", TODAY, text="find roles", target_run=run_id)
    with pytest.raises(ValueError, match="no such run"):
        candidates.new_run(tmp_path, "score", "cli", TODAY, target_run="2026-10-26-find-deadbeef")
    with pytest.raises(ValueError, match="target run must be"):
        candidates.new_run(tmp_path, "score", "cli", TODAY, target_run=scoring)  # a score run has no items to score
    candidates.ingest(tmp_path, run_id, [item(1)], TODAY)
    with pytest.raises(ValueError, match="does not score"):
        candidates.score_items(tmp_path, run_id, [{"id": "c1", "subscores": dict(SCORES)}], TODAY)  # a free run cannot score


def test_a_page_run_is_a_score_target(tmp_path):
    page = candidates.new_run(tmp_path, "page", "panel", TODAY)
    candidates.ingest(tmp_path, page, [item(1)], TODAY)
    assert candidates.score_items(tmp_path, score_run(tmp_path, page), [{"id": "c1", "subscores": dict(SCORES)}], TODAY) == 1
    assert read_doc(tmp_path, page)["items"][0]["subscores"] == SCORES


def test_score_items_validates_everything_before_writing_anything(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [item(1), item(2)], TODAY)
    scoring = score_run(tmp_path, run_id)
    before = (tmp_path / "tracker" / "candidates" / run_id / "candidates.json").read_text(encoding="utf-8")
    bad_batches = [
        [{"id": "c1", "subscores": dict(SCORES)}, {"id": "c2", "subscores": dict(SCORES, team=2)}],
        [{"id": "c1", "subscores": dict(SCORES), "status": "accepted"}],
        [{"id": "c1", "score": 100}],
        [{"subscores": dict(SCORES)}],
        ["c1"],
    ]
    for batch in bad_batches:
        with pytest.raises(ValueError):
            candidates.score_items(tmp_path, scoring, batch, TODAY)
    assert (tmp_path / "tracker" / "candidates" / run_id / "candidates.json").read_text(encoding="utf-8") == before


def test_score_items_leaves_a_decided_item_alone(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [item(1)], TODAY)
    candidates.ignore(tmp_path, run_id, "c1", "posting", "", TODAY)
    assert candidates.score_items(tmp_path, score_run(tmp_path, run_id), [{"id": "c1", "subscores": dict(SCORES)}], TODAY) == 0


# ---- suggest_link ----

def link_job(root):
    return track(root, company="Globex", title="CTO", url="https://www.linkedin.com/jobs/view/1", source="linkedin-alert", source_id="linkedin:1")


def link_run(root, job):
    return candidates.new_run(root, "link", "panel", TODAY, job_ref=job.name)


def write_link(root, run, text):
    (root / "tracker" / "candidates" / run / "link.txt").write_text(text, encoding="utf-8")


def test_suggest_link_stores_only_the_suggestion_and_keeps_the_query(tmp_path):
    job = link_job(tmp_path)
    run = link_run(tmp_path, job)
    write_link(tmp_path, run, "https://jobs.ashbyhq.com/globex/abc?gh_jid=7&utm_source=li&x=1#app\n")
    before = frontmatter.read(job / "job.md").meta
    out = candidates.suggest_link(tmp_path, run, TODAY)
    meta = frontmatter.read(out / "job.md").meta
    assert meta["apply_url_suggested"] == "https://jobs.ashbyhq.com/globex/abc?gh_jid=7&x=1#app"
    assert (meta["apply_url"], meta["status"], meta["history"]) == (None, before["status"], before["history"])


@pytest.mark.parametrize("text", [
    "https://www.linkedin.com/jobs/view/5",
    "https://uk.linkedin.com/jobs/view/5",
    "ftp://jobs.example/x",
    "jobs.example/x",
    "https://user:pw@jobs.example/x",
    "https://jobs.example/a b",
    "http://localhost:4827/mc",
    "http://[::1]/x",
    "http://10.0.0.7/x",
    "https://jobs.example/x\nhttps://other.example/y",
    "",
    "https://jobs.example/" + "a" * 2050,
])
def test_suggest_link_refuses_linkedin_non_http_and_unsafe_urls(tmp_path, text):
    job = link_job(tmp_path)
    run = link_run(tmp_path, job)
    write_link(tmp_path, run, text)
    with pytest.raises(ValueError):
        candidates.suggest_link(tmp_path, run, TODAY)
    assert frontmatter.read(job / "job.md").meta.get("apply_url_suggested") is None


def test_suggest_link_refusals_never_echo_the_file_text(tmp_path):
    job = link_job(tmp_path)
    run = link_run(tmp_path, job)
    write_link(tmp_path, run, "https://user:hunter2@jobs.example/x")
    with pytest.raises(ValueError) as caught:
        candidates.suggest_link(tmp_path, run, TODAY)
    assert "hunter2" not in str(caught.value)


def test_suggest_link_refuses_a_symlink_a_missing_file_and_a_big_file(tmp_path):
    job = link_job(tmp_path)
    run = link_run(tmp_path, job)
    folder = tmp_path / "tracker" / "candidates" / run
    with pytest.raises(ValueError, match="link.txt"):
        candidates.suggest_link(tmp_path, run, TODAY)
    target = tmp_path / "elsewhere.txt"
    target.write_text("https://jobs.example/x", encoding="utf-8")
    (folder / "link.txt").symlink_to(target)
    with pytest.raises(ValueError, match="link.txt"):
        candidates.suggest_link(tmp_path, run, TODAY)
    (folder / "link.txt").unlink()
    write_link(tmp_path, run, "https://jobs.example/" + "a" * 100_000)
    with pytest.raises(ValueError, match="link.txt"):
        candidates.suggest_link(tmp_path, run, TODAY)


GENERIC_LINK_ERROR = "this run cannot suggest a link"


def test_suggest_link_takes_no_job_argument_so_a_run_cannot_name_or_probe_one(tmp_path, capsys):
    import inspect as _inspect

    assert list(_inspect.signature(candidates.suggest_link).parameters) == ["root", "run", "today"]
    job = link_job(tmp_path)
    run = link_run(tmp_path, job)
    write_link(tmp_path, run, "https://jobs.example/x")
    for argument in (job.name, "2026-10-2", "2026-10-99-zzz"):  # an exact id, a substring, an unknown id: none is expressible
        with pytest.raises(SystemExit):
            cli.main(["--root", str(tmp_path), "candidates", "suggest-link", "--run", run, "--job", argument])
        capsys.readouterr()
    assert cli.main(["--root", str(tmp_path), "candidates", "suggest-link", "--run", run]) == 0
    assert capsys.readouterr().out.strip() == job.name  # only the job in request.json is served


def test_every_tracker_dependent_suggest_link_failure_gives_the_same_message(tmp_path):
    job = link_job(tmp_path)
    sibling = track(tmp_path, company="Globex", title="CTO 2", url="https://x.example/77", source_id="greenhouse:globex:77")
    plain = candidates.new_run(tmp_path, "free", "cli", TODAY, text="find roles")  # not a link run
    gone = link_run(tmp_path, job)  # its job is deleted below; a sibling's id contains the deleted id's start
    closed_job = track(tmp_path, company="Initech", title="CTO", url="https://x.example/3", source_id="greenhouse:initech:3")
    store.record_score(tmp_path, closed_job.name, 60, "review", [], TODAY)
    for status in ("pursue", "tailored", "applied"):
        store.set_status(tmp_path, closed_job.name, status, TODAY)
    closed = link_run(tmp_path, closed_job)
    for run in (plain, gone, closed):
        write_link(tmp_path, run, "https://jobs.example/x")
    import shutil

    shutil.rmtree(job)
    assert sibling.exists()
    messages = set()
    for run in (plain, gone, closed):
        with pytest.raises(ValueError) as caught:
            candidates.suggest_link(tmp_path, run, TODAY)
        messages.add(str(caught.value))
    assert messages == {GENERIC_LINK_ERROR}
    assert not any(frontmatter.read(p / "job.md").meta.get("apply_url_suggested") for p in (sibling, closed_job))


@pytest.fixture
def planted_ws(tmp_path):
    ws = tmp_path / "ws"
    init_workspace.scaffold(ws)
    bank_path = ws / "profile" / "answer-bank.yaml"
    doc = yaml.safe_load(bank_path.read_text(encoding="utf-8"))
    for key, value in (("sensitive", PLANTED), ("secret-word", WORD)):
        doc["entries"].append({"key": key, "question": "Q", "labels": [key], "value": value, "policy": "never-fill"})
    bank_path.write_text(yaml.safe_dump(doc), encoding="utf-8")
    return ws


@pytest.mark.parametrize(("url", "comp_value"), [
    ("https://jobs.example/x?id=424242", None),  # a withheld bank literal
    ("https://jobs.example/x?id=187500", "187500"),  # the comp figure (set here to one that is not a round figure, which the check refuses whatever the bank holds)
])
def test_suggest_link_gives_no_signal_about_the_bank_or_the_comp_figure(planted_ws, url, comp_value, capsys):
    if comp_value:
        bank_path = planted_ws / "profile" / "answer-bank.yaml"
        doc = yaml.safe_load(bank_path.read_text(encoding="utf-8"))
        next(e for e in doc["entries"] if e.get("comp"))["value"] = comp_value
        bank_path.write_text(yaml.safe_dump(doc), encoding="utf-8")
    job = link_job(planted_ws)
    outputs = []
    for text in ("https://jobs.example/x?gh_jid=3", url):
        run = link_run(planted_ws, job)
        write_link(planted_ws, run, text)
        outputs.append((cli.main(["--root", str(planted_ws), "candidates", "suggest-link", "--run", run]), capsys.readouterr().out))
    assert outputs[0] == outputs[1] == (0, job.name + "\n")  # same exit and stdout for a clean and a planted URL
    assert frontmatter.read(job / "job.md").meta["apply_url_suggested"] == url  # stored; W5.7 masks it at bundle read


def test_suggest_link_refuses_a_money_amount_in_the_url_from_the_input_alone(tmp_path):
    job = link_job(tmp_path)
    run = link_run(tmp_path, job)
    write_link(tmp_path, run, "https://jobs.example/pay/$250,000")
    with pytest.raises(ValueError, match="money amount"):
        candidates.suggest_link(tmp_path, run, TODAY)
    assert frontmatter.read(job / "job.md").meta.get("apply_url_suggested") is None


def test_a_suggested_link_that_passes_never_aborts_local_data(planted_ws):
    job = link_job(planted_ws)
    run = link_run(planted_ws, job)
    write_link(planted_ws, run, "https://jobs.example/x?gh_jid=12&utm_medium=a#apply")
    candidates.suggest_link(planted_ws, run, TODAY)
    assert cli.main(["--root", str(planted_ws), "local-data"]) == 0


# ---- planted values in candidate text ----

def test_the_audit_probe_agrees_with_assert_clean(planted_ws):
    probe = localdata.audit_probe(planted_ws)
    for text, trips in [("Director", False), ("pays $90,000", True), (f"Role {PLANTED}", True), ("100000", True), ("USD 200,000", True), ("about 12", False)]:
        bundle = {"jobs": [{"title": text}]}
        findings = localdata.audit_findings(bundle, planted_ws)
        assert probe(text) is trips and bool(findings) is trips, text


def test_money_in_a_candidate_title_or_reason_is_redacted_and_no_bundle_aborts(planted_ws):
    run = candidates.new_run(planted_ws, "free", "cli", TODAY, text="find roles")
    result = candidates.ingest(planted_ws, run, [
        scored(1, title=MONEY_TITLE, reason="Offered $180,000 and asked for 1,000,000", pay_text="$300,000 - $350,000 base"),
    ], TODAY)
    assert result["added"] == 1
    stored = read_doc(planted_ws, run)["items"][0]
    assert stored["title"] == "VP Engineering ([amount] base)" and "[amount]" in stored["reason"] and "180" not in stored["reason"]
    assert stored["pay_text"] == "$300,000 - $350,000 base"  # owner text, kept like comp_posted
    path = candidates.accept(planted_ws, run, "c1", TODAY, note="they said $200,000")
    assert frontmatter.read(path / "job.md").meta["comp_posted"] == "$300,000 - $350,000 base"
    bundle = localdata.build(planted_ws, "2026-10-26T12:00:00+00:00")
    localdata.assert_clean(bundle, planted_ws)
    assert cli.main(["--root", str(planted_ws), "local-data"]) == 0
    assert export.audit(export.build_bundles(planted_ws, "2026-10-26T12:00:00+00:00"), set()) == []
    assert cli.main(["--root", str(planted_ws), "export", "--out", str(planted_ws / "out")]) == 0
    text = json.dumps(bundle)
    assert all(amount not in text for amount in ("180,000", "1,000,000", "200,000"))  # the reason and the note
    job = next(j for j in bundle["jobs"] if j["title"].startswith("VP Engineering ("))
    assert job["title"] == "VP Engineering ([amount] base)" and job["comp_posted"] == "$300,000 - $350,000 base"  # pay text is owner text


@pytest.mark.parametrize("field", ["title", "company", "location", "reason"])
def test_a_digit_literal_is_redacted_at_add_and_a_word_literal_is_refused_at_accept(planted_ws, field):
    run = candidates.new_run(planted_ws, "free", "cli", TODAY, text="find roles")
    result = candidates.ingest(planted_ws, run, [scored(1, **{field: f"Region {PLANTED} desk"}), scored(2, **{field: f"Region {WORD} desk"}), scored(3)], TODAY)
    assert (result["added"], result["rejected"]) == (3, [])  # add holds no bank check
    stored = read_doc(planted_ws, run)["items"]
    assert stored[0][field] == "Region [amount] desk" and PLANTED not in json.dumps(stored)
    candidates.accept(planted_ws, run, "c1", TODAY)
    with pytest.raises(ValueError) as caught:
        candidates.accept(planted_ws, run, "c2", TODAY)
    assert str(caught.value) == f"{field} holds text the exports refuse; ignore this candidate instead"
    assert WORD not in str(caught.value) and read_doc(planted_ws, run)["items"][1]["status"] == "new"
    candidates.accept(planted_ws, run, "c3", TODAY)
    assert [i["status"] for i in read_doc(planted_ws, run)["items"]] == ["accepted", "new", "accepted"]
    assert cli.main(["--root", str(planted_ws), "local-data"]) == 0
    assert cli.main(["--root", str(planted_ws), "export", "--out", str(planted_ws / "out")]) == 0
    candidates.ignore(planted_ws, run, "c2", "company", "", TODAY)  # the owner's way out


@pytest.fixture
def grievance_ws(planted_ws):
    (planted_ws / "profile" / "guard-config.yaml").write_text("grievance_terms_extra: ['zzgrievance']\n", encoding="utf-8")
    return planted_ws


PLANTS = {
    "clean": {},
    "comp figure in the url": {"url": "https://jobs.example/x?id=100000"},
    "bank word in the title": {"title": f"Head of {WORD}"},
    "bank digits in the url": {"url": f"https://jobs.example/x?id={PLANTED}"},
    "grievance term in the title": {"title": "Head of zzgrievance"},
    "tracked posting": {"company": "Acme AI", "title": "VP Engineering", "source_id": "seed:tracked"},
    "ignored posting": {"source_id": "web:ignored:1"},
}


def test_add_gives_the_same_stdout_and_exit_whatever_the_bank_the_tracker_or_the_ignore_list_hold(grievance_ws, capsys):
    ignored.add_entry(grievance_ws, scope="posting", company="Zeta Labs", title="VP Engineering", source_id="web:ignored:1", reason="", found_via="web-search", today=TODAY)
    seen = {}
    for label, override in PLANTS.items():
        run = candidates.new_run(grievance_ws, "free", "cli", TODAY, text="find roles")
        payload = grievance_ws / f"posting-{len(seen)}.json"
        payload.write_text(json.dumps([item(1, **override)]), encoding="utf-8")
        code = cli.main(["--root", str(grievance_ws), "candidates", "add", "--run", run, "--json", str(payload)])
        out = capsys.readouterr()
        seen[label] = (code, out.out, out.err)
    assert len(set(seen.values())) == 1, seen
    assert json.loads(seen["clean"][1]) == {"received": 1, "rejected": []}


@pytest.mark.parametrize("label", ["comp figure in the url", "bank word in the title", "bank digits in the url", "grievance term in the title"])
def test_accept_refuses_a_candidate_the_exports_would_abort_on_and_names_only_the_field(grievance_ws, label):
    run = candidates.new_run(grievance_ws, "free", "cli", TODAY, text="find roles")
    candidates.ingest(grievance_ws, run, [item(1, **PLANTS[label])], TODAY)
    with pytest.raises(ValueError) as caught:
        candidates.accept(grievance_ws, run, "c1", TODAY)
    field = "url" if "url" in label else "title"
    assert str(caught.value) == f"{field} holds text the exports refuse; ignore this candidate instead"
    assert read_doc(grievance_ws, run)["items"][0]["status"] == "new"
    assert len(list((grievance_ws / "tracker" / "jobs").glob("*/job.md"))) == 3  # nothing written


def test_score_gives_the_same_stdout_for_a_planted_reason_and_a_clean_one(grievance_ws, capsys):
    target = candidates.new_run(grievance_ws, "free", "cli", TODAY, text="find roles")
    candidates.ingest(grievance_ws, target, [item(1)], TODAY)
    run = score_run(grievance_ws, target)
    outputs = []
    for reason in ("Fits well", f"Head of {WORD}", "zzgrievance here"):
        payload = grievance_ws / "scores.json"
        payload.write_text(json.dumps([{"id": "c1", "subscores": SCORES, "reason": reason}]), encoding="utf-8")
        outputs.append((cli.main(["--root", str(grievance_ws), "candidates", "score", "--run", run, "--json", str(payload)]), capsys.readouterr().out))
    assert len(set(outputs)) == 1 and json.loads(outputs[0][1]) == {"received": 1}


def test_a_literal_in_the_description_or_source_id_never_reaches_a_bundle(planted_ws):
    run = candidates.new_run(planted_ws, "free", "cli", TODAY, text="find roles")
    candidates.ingest(planted_ws, run, [item(1, description=f"Budget {PLANTED} {WORD} and $250,000 salary", source_id=f"web:acme:{PLANTED}")], TODAY)
    candidates.accept(planted_ws, run, "c1", TODAY)
    text = json.dumps(localdata.build(planted_ws, "2026-10-26T12:00:00+00:00"))
    assert PLANTED not in text and WORD not in text and "250,000" not in text
    assert cli.main(["--root", str(planted_ws), "local-data"]) == 0


# ---- fetch-ats --candidates ----

def _fetch_setup(root, monkeypatch, postings):
    (root / "research").mkdir(exist_ok=True)
    (root / "research" / "companies.yaml").write_text("- {name: Acme AI, slug: acme, tier: 1, ats: greenhouse, token: acme}\n", encoding="utf-8")
    monkeypatch.setattr(ats, "fetch_company", lambda company: postings)
    monkeypatch.setenv("JF_TODAY", TODAY.isoformat())


def board(n, **overrides):
    base = dict(company="Acme AI", title="VP Engineering", url=f"https://boards.example/acme/{n}", source="ats", source_id=f"greenhouse:acme:{n}",
                location="Remote - US", comp_posted="$260,000 - $300,000", description="JD")
    return Posting(**{**base, **overrides})


def test_fetch_ats_candidates_mode_writes_no_job(tmp_path, monkeypatch, capsys, boards_run):
    eng_us_criteria(tmp_path)
    run_id = boards_run
    _fetch_setup(tmp_path, monkeypatch, [board(1), board(2, title="Sales Engineer"), board(3, source_id="greenhouse:acme:3")])
    assert cli.main(["--root", str(tmp_path), "fetch-ats", "--candidates", run_id]) == 0
    summary = json.loads(capsys.readouterr().out)
    assert summary["filtered_out"] == 1 and summary["candidates"] == {"received": 2, "rejected": []}
    assert not (tmp_path / "tracker" / "jobs").exists()
    items = read_doc(tmp_path, run_id)["items"]
    assert [(i["source"], i["pay_text"], i["subscores"], i["filtered"]) for i in items] == [("ats", "$260,000 - $300,000", None, None)] * 2


def test_fetch_ats_candidates_mode_skips_tracked_and_ignored_and_exits_2_for_a_missing_run(tmp_path, monkeypatch, capsys, boards_run):
    run_id = boards_run
    track(tmp_path, source_id="greenhouse:acme:1", title="Elsewhere Title")
    ignored.add_entry(tmp_path, scope="posting", company="Acme AI", title="Head of Platform", source_id="greenhouse:acme:2", reason="", found_via="ats", today=TODAY)
    titles = ["VP Engineering", "Head of Platform", "Director of Infrastructure"]
    _fetch_setup(tmp_path, monkeypatch, [board(n, title=title) for n, title in enumerate(titles, 1)])
    assert cli.main(["--root", str(tmp_path), "fetch-ats", "--candidates", run_id]) == 0
    summary = json.loads(capsys.readouterr().out)["candidates"]
    assert summary == {"received": 3, "rejected": []}  # the run cannot tell what was dropped
    assert [i["source_id"] for i in read_doc(tmp_path, run_id)["items"]] == ["greenhouse:acme:3"]
    assert cli.main(["--root", str(tmp_path), "fetch-ats", "--candidates", "2026-10-26-find-deadbeef"]) == 2
    assert "no such run" in capsys.readouterr().err


# ---- validate ----

def test_validate_flags_a_leftover_scratch_file_except_during_its_own_run(tmp_path, monkeypatch, run_id):
    folder = tmp_path / "tracker" / "candidates" / run_id
    for name in ("posting-1.json", "mail-2.txt", "link.txt"):
        (folder / name).write_text("untrusted", encoding="utf-8")
    for name in ("RUN_KIND", "RUN_JOB"):
        monkeypatch.delenv(getattr(validate, f"{name}_ENV"), raising=False)
    errors = validate.validate_tree(tmp_path)
    assert sorted(e.split(":")[0] for e in errors if "scratch" in e) == [f"tracker/candidates/{run_id}/{n}" for n in ("link.txt", "mail-2.txt", "posting-1.json", "request.json")]
    assert all("untrusted" not in e for e in errors)
    monkeypatch.setenv(validate.RUN_KIND_ENV, "find-jobs")
    monkeypatch.setenv(validate.RUN_JOB_ENV, run_id)
    assert validate.validate_tree(tmp_path) == []
    monkeypatch.setenv(validate.RUN_JOB_ENV, "2026-10-26-find-00000000")  # another run's scratch still counts
    assert len(validate.validate_tree(tmp_path)) == 4
    monkeypatch.setenv(validate.RUN_KIND_ENV, "check-email")
    monkeypatch.setenv(validate.RUN_JOB_ENV, run_id)
    assert len(validate.validate_tree(tmp_path)) == 4


def test_inside_a_tailor_run_a_live_link_runs_files_are_no_leftovers_but_a_dead_ones_are(tmp_path, monkeypatch, run_id):
    runs = tmp_path / "manager-config" / "jf-local" / "runs"
    runs.mkdir(parents=True)
    monkeypatch.setenv("JF_CONFIG_DIR", str(tmp_path / "manager-config"))
    monkeypatch.setenv(validate.RUN_KIND_ENV, "tailor")
    monkeypatch.setenv(validate.RUN_JOB_ENV, "2026-10-26-some-job")

    def leftovers(*, start=validate.process_start(os.getpid()), kind="find-jobs", job=run_id):
        body = {"server_pid": os.getpid(), "server_start": start, "runs": [{"run_id": "0" * 16, "kind": kind, "job": job}]}
        (runs / "active.pid").write_text(json.dumps(body), encoding="utf-8")
        return [e for e in validate.validate_tree(tmp_path) if "scratch" in e]

    assert leftovers() == []
    assert leftovers(start="Thu Jan  1 00:00:00 1970")  # the pid is another process's now: the manager that wrote this is gone
    assert leftovers(kind="tailor")
    assert leftovers(job="2026-10-26-find-00000000")
    monkeypatch.delenv(validate.RUN_KIND_ENV)
    assert leftovers()  # the person's own `jf validate` still names them: they must not be committed


def damage(root, run, change):
    path = root / "tracker" / "candidates" / run / "candidates.json"
    doc = json.loads(path.read_text(encoding="utf-8"))
    change(doc)
    path.write_text(json.dumps(doc), encoding="utf-8")


def test_validate_checks_the_shape_of_candidates_json_without_echoing_values(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [scored(1)], TODAY)
    finish(tmp_path, run_id)
    assert candidates.validate_errors(tmp_path) == []
    damage(tmp_path, run_id, lambda d: d["items"][0].update(status="sneaky-value", extra="leak-me", url="ftp://secret.example/"))
    errors = candidates.validate_errors(tmp_path)
    joined = "\n".join(errors)
    assert "status" in joined and "unknown key" in joined and "url" in joined
    assert "sneaky-value" not in joined and "leak-me" not in joined and "secret.example" not in joined


@pytest.mark.parametrize("change", [
    lambda d: d.update(run="2026-10-26-find-deadbeef"),
    lambda d: d.update(mode="bogus"),
    lambda d: d.update(items="x"),
    lambda d: d["items"].append(dict(d["items"][0])),  # duplicate id
    lambda d: d["items"][0].update(id="x1"),
    lambda d: d["items"][0].update(subscores={"function": 2}),
    lambda d: d["items"][0].update(status="accepted"),  # accepted without a job
    lambda d: d["items"][0].update(score=70),  # a stored score is an unknown key
    lambda d: d["items"][0].update(comp_flag="pass"),
    lambda d: d["items"][0].update(band="skip"),
])
def test_validate_catches_each_kind_of_damage(tmp_path, run_id, change):
    candidates.ingest(tmp_path, run_id, [scored(1)], TODAY)
    damage(tmp_path, run_id, change)
    assert candidates.validate_errors(tmp_path)


def test_validate_flags_a_folder_that_is_not_a_run_id_and_a_damaged_file(tmp_path, run_id):
    (tmp_path / "tracker" / "candidates" / "stray").mkdir()
    (tmp_path / "tracker" / "candidates" / run_id / "candidates.json").write_text("{nope", encoding="utf-8")
    errors = candidates.validate_errors(tmp_path)
    assert any("stray" in e for e in errors) and any("not valid JSON" in e for e in errors)
    assert "nope" not in "\n".join(errors)


def test_a_workspace_with_no_candidates_validates_clean(tmp_path):
    assert candidates.validate_errors(tmp_path) == []


# ---- cli ----

@pytest.fixture
def run(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("JF_TODAY", TODAY.isoformat())
    for name in ("JF_VIA", "JF_RUN_KIND", "JF_RUN_JOB"):
        monkeypatch.delenv(name, raising=False)

    def _run(*args):
        code = cli.main(["--root", str(tmp_path), *args])
        out = capsys.readouterr()
        return code, out.out, out.err

    return _run


def test_cli_candidates_round_trip(tmp_path, run):
    code, out, _ = run("candidates", "new-run", "--mode", "free", "--text", "directors in Shelbyville")
    run_id = out.strip()
    assert code == 0 and candidates.RUN_ID.fullmatch(run_id)
    payload = tmp_path / "posting-1.json"
    payload.write_text(json.dumps([item(1, url="https://boards.example/job?gh_jid=5&x=1#a"), scored(2, pay_text="$260,000"), item(3, url="ftp://bad")]), encoding="utf-8")
    code, out, _ = run("candidates", "add", "--run", run_id, "--json", str(payload))
    result = json.loads(out)
    assert code == 0 and result["received"] == 3 and [i for i, _ in result["rejected"]] == [2]
    code, out, _ = run("candidates", "list", "--json")
    rows = json.loads(out)
    assert code == 0 and [r["id"] for r in rows] == ["c1", "c2"] and all("description" not in r for r in rows)
    assert rows[0]["url"] == "https://boards.example/job?gh_jid=5&x=1#a"
    text = run("candidates", "list")[1]
    assert "Zeta Labs" in text and "Lead the platform team." not in text
    scores = tmp_path / "scores.json"
    scores.write_text(json.dumps([{"id": "c1", "subscores": SCORES, "pay_text": "$250,000", "reason": "Fits"}]), encoding="utf-8")
    scoring = run("candidates", "new-run", "--mode", "score", "--target-run", run_id)[1].strip()
    assert json.loads(run("candidates", "score", "--run", scoring, "--json", str(scores))[1]) == {"received": 1}
    finish(tmp_path, scoring)
    code, out, _ = run("candidates", "accept", run_id, "c1", "--note", "good one")
    job_id = out.strip()
    assert code == 0 and (tmp_path / "tracker" / "jobs" / job_id / "job.md").exists()
    code, out, _ = run("candidates", "ignore", run_id, "c2", "--scope", "company", "--reason", "not a fit")
    assert code == 0 and out.strip() == "i1"
    assert run("candidates", "list")[1].strip() == ""
    finish(tmp_path, run_id)
    assert run("validate")[0] == 0


def test_cli_suggest_link_and_via_stamp(tmp_path, run, monkeypatch):
    job = link_job(tmp_path)
    monkeypatch.setenv("JF_VIA", "panel")
    run_id = run("candidates", "new-run", "--mode", "link", "--job", job.name)[1].strip()
    request = json.loads((tmp_path / "tracker" / "candidates" / run_id / "request.json").read_text(encoding="utf-8"))
    assert request["via"] == "panel" and request["job"] == job.name
    write_link(tmp_path, run_id, "https://jobs.example/apply?gh_jid=3")
    code, out, _ = run("candidates", "suggest-link", "--run", run_id)
    assert code == 0 and out.strip() == job.name
    assert frontmatter.read(job / "job.md").meta["apply_url_suggested"] == "https://jobs.example/apply?gh_jid=3"


def test_cli_refuses_bad_input_with_exit_2_and_stderr(tmp_path, run):
    cases = [
        ("candidates", "add", "--run", "2026-10-26-find-deadbeef", "--json", str(tmp_path / "missing.json")),
        ("candidates", "accept", "2026-10-26-find-deadbeef", "c1"),
        ("candidates", "ignore", "2026-10-26-find-deadbeef", "c1", "--scope", "posting"),
        ("candidates", "new-run", "--mode", "link"),
        ("candidates", "suggest-link", "--run", "2026-10-26-find-deadbeef"),
    ]
    for case in cases:
        code, out, err = run(*case)
        assert code == 2 and err.startswith("error:"), case
        assert "error:" not in out
    bad = tmp_path / "bad.json"
    bad.write_text("{nope", encoding="utf-8")
    run_id = run("candidates", "new-run", "--mode", "free", "--text", "find roles")[1].strip()
    code, _, err = run("candidates", "add", "--run", run_id, "--json", str(bad))
    assert code == 2 and err.startswith("error:") and "nope" not in err
    with pytest.raises(SystemExit):  # argparse refuses an unknown mode or scope
        run("candidates", "new-run", "--mode", "bogus")


def test_cli_add_refuses_a_symlinked_or_oversized_payload_file(tmp_path, run):
    run_id = run("candidates", "new-run", "--mode", "free", "--text", "find roles")[1].strip()
    real = tmp_path / "real.json"
    real.write_text(json.dumps([item(1)]), encoding="utf-8")
    link = tmp_path / "link.json"
    link.symlink_to(real)
    assert run("candidates", "add", "--run", run_id, "--json", str(link))[0] == 2
    big = tmp_path / "big.json"
    big.write_text(" " * (candidates.MAX_PAYLOAD_BYTES + 1), encoding="utf-8")
    assert run("candidates", "add", "--run", run_id, "--json", str(big))[0] == 2


# ---- structure ----

def test_candidates_module_never_reads_the_floors_from_a_file():
    source = "".join(inspect.getsource(module) for module in (candidates, candidates_schema, candidates_cli))
    assert "comp.comp_flag" in source and "parse_base_range" in source  # the floors are the constants inside jf
    for forbidden in ("comp.py", "search-criteria", "answer-bank", "FLOOR_", "read_text", "profile/"):
        assert forbidden not in source, forbidden
    assert "O_NOFOLLOW" in source and "read_bytes" not in source and "Path.open" not in source and "io.open" not in source  # the one file reader refuses links


def test_the_run_id_is_a_valid_job_reference_for_the_runner_and_the_hook(run_id):
    assert re.fullmatch(r"^\d{4}-\d{2}-\d{2}-[a-z0-9-]{1,120}$", run_id)  # local/lib/actions.ts JOB_REF
    assert candidates.MODES == ("alerts", "boards", "free", "score", "link", "links", "page")
    assert (candidates.MAX_POSTING_FILES, candidates.MAX_MAIL_FILES) == (25, 10)
    assert os.sep not in run_id


# ---- fix round 1 ----

def hand_edit(root, run, change):
    path = root / "tracker" / "candidates" / run / "candidates.json"
    doc = json.loads(path.read_text(encoding="utf-8"))
    change(doc)
    path.write_text(json.dumps(doc), encoding="utf-8")


def test_accept_recomputes_the_score_from_the_subscores_and_the_jobs_own_pay_check(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [scored(1, pay_text="$260,000 - $300,000")], TODAY)
    hand_edit(tmp_path, run_id, lambda d: d["items"][0].update(pay_text="$100,000 - $120,000"))  # a hand-edited file
    meta = frontmatter.read(candidates.accept(tmp_path, run_id, "c1", TODAY) / "job.md").meta
    honest = score.combine(**SCORES, comp_flag="below-floor")
    assert (meta["score"], meta["score_band"]) == (honest.score, "skip") and meta["comp_flag"] == "below-floor"
    assert score.GATE_COMP in meta["score_reasons"]


def test_accept_refuses_hand_edited_subscores_and_urls_that_the_structural_checks_refuse(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [scored(1), scored(2), scored(3)], TODAY)
    hand_edit(tmp_path, run_id, lambda d: d["items"][0].update(subscores={"function": 9, "company": 1, "title": 1, "location": 1, "team": 1}))
    hand_edit(tmp_path, run_id, lambda d: d["items"][1].update(url="http://localhost:4827/api"))
    hand_edit(tmp_path, run_id, lambda d: d["items"][2].update(url="https://user:pw@boards.example/x"))
    for item_id in ("c1", "c2", "c3"):
        with pytest.raises(ValueError):
            candidates.accept(tmp_path, run_id, item_id, TODAY)
    assert not (tmp_path / "tracker" / "jobs").exists()


@pytest.mark.parametrize("change", [
    lambda d: d["items"][0].update(pay_text="pay\x00text"),
    lambda d: d["items"][0].update(description="body\x07text"),
    lambda d: d["items"][0].update(source_id="  "),
    lambda d: d["items"][0].update(source_id="id\x00"),
])
def test_accept_also_checks_the_stored_pay_text_description_and_source_id(tmp_path, run_id, change):
    candidates.ingest(tmp_path, run_id, [item(1)], TODAY)
    hand_edit(tmp_path, run_id, change)
    with pytest.raises(ValueError):
        candidates.accept(tmp_path, run_id, "c1", TODAY)
    assert not (tmp_path / "tracker" / "jobs").exists()


def test_accept_cleans_a_hand_edited_pay_text_and_source_id(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [item(1)], TODAY)
    hand_edit(tmp_path, run_id, lambda d: d["items"][0].update(pay_text="  $260,000 \n- $300,000 ", source_id="  web:acme:1  "))
    meta = frontmatter.read(candidates.accept(tmp_path, run_id, "c1", TODAY) / "job.md").meta
    assert meta["comp_posted"] == "$260,000 - $300,000" and meta["source_ids"] == ["web:acme:1"]


def test_fetch_ats_candidates_mode_adds_in_chunks_of_the_per_call_cap(tmp_path, monkeypatch, capsys, boards_run):
    postings = [board(n, source_id=f"greenhouse:acme:{n}") for n in range(1, 251)]
    _fetch_setup(tmp_path, monkeypatch, postings)
    assert cli.main(["--root", str(tmp_path), "fetch-ats", "--candidates", boards_run]) == 0
    assert json.loads(capsys.readouterr().out)["candidates"] == {"received": 250, "rejected": []}
    assert len(read_doc(tmp_path, boards_run)["items"]) == 250


def test_fetch_ats_candidates_mode_stores_up_to_the_cap_and_says_so(tmp_path, monkeypatch, capsys, boards_run):
    _fetch_setup(tmp_path, monkeypatch, [board(n) for n in range(1, 651)])
    assert cli.main(["--root", str(tmp_path), "fetch-ats", "--candidates", boards_run]) == 0
    assert json.loads(capsys.readouterr().out)["candidates"] == {"received": 500, "rejected": [], "capped": True}
    assert len(read_doc(tmp_path, boards_run)["items"]) == 500 and read_doc(tmp_path, boards_run)["received"] == 500
    assert cli.main(["--root", str(tmp_path), "fetch-ats", "--candidates", boards_run]) == 0  # the run is full: nothing more, no failure
    assert json.loads(capsys.readouterr().out)["candidates"] == {"received": 0, "rejected": [], "capped": True}


def test_add_many_reports_a_rejection_at_its_index_in_the_whole_list(tmp_path, boards_run):
    batch = [item(n) for n in range(1, 151)]
    batch[120] = item(121, url="ftp://bad")
    result = candidates.add_many(tmp_path, boards_run, batch, TODAY)
    assert result == {"received": 150, "rejected": [[120, result["rejected"][0][1]]]}


def test_a_long_description_or_location_is_cut_not_rejected(tmp_path, run_id):
    result = candidates.ingest(tmp_path, run_id, [item(1, description="d" * 25000, location="L" * 300)], TODAY)
    stored = read_doc(tmp_path, run_id)["items"][0]
    assert result["added"] == 1 and len(stored["description"]) == candidates_schema.MAX_DESCRIPTION and len(stored["location"]) == 120
    assert candidates.ingest(tmp_path, run_id, [item(2, title="T" * 201)], TODAY)["rejected"]  # a title still is refused


def test_a_run_holds_a_fixed_number_of_received_items_whatever_was_dropped(tmp_path, run_id, monkeypatch):
    monkeypatch.setattr(candidates, "MAX_ITEMS_PER_RUN", 3)
    track(tmp_path, source_id="web:acme:1")
    candidates.ingest(tmp_path, run_id, [item(1), item(2)], TODAY)  # one is dropped as tracked, yet both count
    assert read_doc(tmp_path, run_id)["received"] == 2
    before = (tmp_path / "tracker" / "candidates" / run_id / "candidates.json").read_text(encoding="utf-8")
    with pytest.raises(ValueError, match="at most 3 items per run"):
        candidates.ingest(tmp_path, run_id, [item(3), item(4)], TODAY)
    assert (tmp_path / "tracker" / "candidates" / run_id / "candidates.json").read_text(encoding="utf-8") == before


def test_finish_removes_the_request_and_the_scratch_and_keeps_the_document(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [item(1)], TODAY)
    folder = tmp_path / "tracker" / "candidates" / run_id
    for name in ("posting-1.json", "mail-1.txt", "link.txt", ".candidates-x.tmp"):
        (folder / name).write_text("web text", encoding="utf-8")
    assert candidates.validate_errors(tmp_path)  # the leftovers are findings, the temp file included
    candidates.finish(tmp_path, run_id)
    assert sorted(p.name for p in folder.iterdir()) == ["candidates.json"] and candidates.validate_errors(tmp_path) == []
    candidates.finish(tmp_path, run_id)  # again: nothing to do, no error
    with pytest.raises(ValueError, match="no such run"):
        candidates.finish(tmp_path, "2026-10-26-find-deadbeef")


def test_finish_refuses_a_folder_named_like_a_scratch_file_and_removes_nothing(tmp_path, run_id):
    folder = tmp_path / "tracker" / "candidates" / run_id
    (folder / "link.txt").mkdir()
    with pytest.raises(ValueError, match="link.txt is a folder"):
        candidates.finish(tmp_path, run_id)
    assert (folder / "request.json").exists()


def test_cli_finish_ends_a_run(tmp_path, run):
    run_id = run("candidates", "new-run", "--mode", "free", "--text", "find roles")[1].strip()
    assert run("validate")[0] == 1
    assert run("candidates", "finish", run_id)[0] == 0
    assert run("validate")[0] == 0


@pytest.mark.parametrize("url", [
    "https://jobs.example:8443/apply",
    "http://jobs.example:8080/apply",
    "https://10.0.0.5.nip.io/apply",
    "https://app.sslip.io/apply",
    "https://x.localtest.me/apply",
    "https://x.lvh.me/apply",
    "https://x.localho.st/apply",
    "https://x.traefik.me/apply",
])
def test_suggest_link_refuses_odd_ports_and_wildcard_loopback_domains(tmp_path, url):
    job = link_job(tmp_path)
    run = link_run(tmp_path, job)
    write_link(tmp_path, run, url)
    with pytest.raises(ValueError):
        candidates.suggest_link(tmp_path, run, TODAY)
    ok = link_run(tmp_path, job)
    write_link(tmp_path, ok, "https://jobs.example:443/apply")
    candidates.suggest_link(tmp_path, ok, TODAY)


def test_suggest_link_refuses_a_job_past_tailored(tmp_path):
    job = link_job(tmp_path)
    for status in ("scored", "pursue", "tailored", "applied"):
        store.set_status(tmp_path, job.name, status, TODAY) if status != "scored" else store.record_score(tmp_path, job.name, 60, "review", [], TODAY)
        run = link_run(tmp_path, job)
        write_link(tmp_path, run, "https://jobs.example/apply")
        if status == "applied":
            with pytest.raises(ValueError, match=GENERIC_LINK_ERROR):
                candidates.suggest_link(tmp_path, run, TODAY)
        else:
            candidates.suggest_link(tmp_path, run, TODAY)


@pytest.mark.parametrize("mode", ["link", "score"])
def test_add_refuses_a_run_whose_mode_takes_no_items(tmp_path, mode):
    job = link_job(tmp_path)
    target = candidates.new_run(tmp_path, "free", "cli", TODAY, text="find roles")
    run = candidates.new_run(tmp_path, mode, "cli", TODAY, job_ref=job.name if mode == "link" else None, target_run=target if mode == "score" else None)
    with pytest.raises(ValueError, match="takes no new items"):
        candidates.ingest(tmp_path, run, [item(1)], TODAY)


def test_fetch_ats_candidates_needs_a_boards_run(tmp_path, monkeypatch, capsys, run_id):
    _fetch_setup(tmp_path, monkeypatch, [board(1)])
    assert cli.main(["--root", str(tmp_path), "fetch-ats", "--candidates", run_id]) == 2
    assert "boards run" in capsys.readouterr().err
    assert read_doc_or_none(tmp_path, run_id) is None


def read_doc_or_none(root, run):
    path = root / "tracker" / "candidates" / run / "candidates.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None


def test_runs_are_listed_newest_first_by_start_time(tmp_path):
    first = candidates.new_run(tmp_path, "free", "cli", TODAY, text="find roles")
    second = candidates.new_run(tmp_path, "free", "cli", TODAY, text="find roles")
    candidates.ingest(tmp_path, first, [item(1)], TODAY)
    candidates.ingest(tmp_path, second, [item(2)], TODAY)
    hand_edit(tmp_path, first, lambda d: d.update(started="2026-10-26T09:00:00+00:00"))
    hand_edit(tmp_path, second, lambda d: d.update(started="2026-10-26T18:00:00+00:00"))
    assert [r["run"] for r in candidates.list_new(tmp_path)] == [second, first]
    hand_edit(tmp_path, first, lambda d: d.update(started="2026-10-26T23:00:00+00:00"))
    assert [r["run"] for r in candidates.list_new(tmp_path)] == [first, second]


def test_the_candidate_modules_have_no_runs_of_stray_blank_lines():
    for module in (candidates, candidates_schema, candidates_cli):
        source = inspect.getsource(module)
        assert "\n\n\n\n" not in source, module.__name__
        assert re.search(r"# ---- [a-z ]+ ----\n\n\n", source) is None, module.__name__


def test_the_commands_a_run_calls_never_reach_the_bank_the_comp_figure_or_the_guard():
    for func in (candidates.ingest, candidates.add, candidates.add_many, candidates.score_items, candidates.suggest_link, candidates_schema.check_item):
        source = inspect.getsource(func)
        for forbidden in ("refusal", "refuses", "localdata", "guard.", "bank", "_refuse_if_unsafe"):
            assert forbidden not in source, (func.__name__, forbidden)
    assert "_refuse_if_unsafe" in inspect.getsource(candidates.accept)


@pytest.mark.parametrize("glob", candidates_schema.SCRATCH_GLOBS)
def test_the_gitignore_keeps_a_find_runs_scratch_files_out_of_git_add(glob):
    import subprocess
    from pathlib import Path

    root = Path(__file__).resolve().parents[1]
    path = f"tracker/candidates/2026-10-26-find-0a1b2c3d/{glob.replace('*', '1')}"
    assert subprocess.run(["git", "check-ignore", "-q", path], cwd=root).returncode == 0, path
    assert subprocess.run(["git", "check-ignore", "-q", "tracker/candidates/2026-10-26-find-0a1b2c3d/candidates.json"], cwd=root).returncode == 1


@pytest.mark.parametrize("mode, extra, code", [
    ("free", [], 2), ("free", ["--text", "  "], 2), ("boards", ["--text", "x"], 2), ("alerts", ["--text", "x"], 2), ("page", ["--text", "x"], 2),
    ("free", ["--text", "fintech leaders"], 0), ("boards", [], 0),
])
def test_the_new_run_command_needs_text_for_free_and_refuses_it_for_every_other_mode(tmp_path, capsys, mode, extra, code):
    assert cli.main(["--root", str(tmp_path), "candidates", "new-run", "--mode", mode, *extra]) == code
    folders = list((tmp_path / "tracker" / "candidates").glob("*")) if (tmp_path / "tracker" / "candidates").exists() else []
    assert len(folders) == (1 if code == 0 else 0)


# ---- a run that ends holding nothing leaves no folder (polish wave W5.8 fix round) ----

def _folder(root, run):
    return root / "tracker" / "candidates" / run


def test_finish_removes_a_run_folder_that_holds_no_document(tmp_path, run_id):
    candidates.finish(tmp_path, run_id)  # a search that found nothing: only its request was there
    assert not _folder(tmp_path, run_id).exists()
    assert candidates.read_runs(tmp_path) == ([], 0)
    assert candidates.validate_errors(tmp_path) == []


def test_finishing_a_score_or_a_link_run_leaves_nothing_behind(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [item(1)], TODAY)
    scoring = candidates.new_run(tmp_path, "score", "manager", TODAY, target_run=run_id)
    linking = candidates.new_run(tmp_path, "link", "manager", TODAY, job_ref=track(tmp_path).name)
    for run in (scoring, linking):
        candidates.finish(tmp_path, run)
        assert not _folder(tmp_path, run).exists()
    runs, unreadable = candidates.read_runs(tmp_path)
    assert [r["run"] for r in runs] == [run_id] and unreadable == 0
    assert _folder(tmp_path, run_id).joinpath("candidates.json").exists()  # the target keeps its document


def test_finish_keeps_a_folder_that_holds_a_document(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [], TODAY)
    candidates.finish(tmp_path, run_id)
    assert sorted(p.name for p in _folder(tmp_path, run_id).iterdir()) == ["candidates.json"]


def test_read_runs_skips_a_folder_with_neither_request_nor_document(tmp_path, run_id):
    leftover = _folder(tmp_path, "2026-10-26-find-deadbeef")
    leftover.mkdir(parents=True)  # what an older finish left behind
    runs, unreadable = candidates.read_runs(tmp_path)
    assert [r["run"] for r in runs] == [run_id] and unreadable == 0
    (leftover / "candidates.json").write_text("{not json", encoding="utf-8")
    assert candidates.read_runs(tmp_path)[1] == 1  # a damaged document is still counted


def test_cli_a_page_add_that_fails_leaves_no_unreadable_run(tmp_path, run):
    page = run("candidates", "new-run", "--mode", "page")[1].strip()
    bad = tmp_path / "bad.json"
    bad.write_text("{not json", encoding="utf-8")
    assert run("candidates", "add", "--run", page, "--json", str(bad))[0] == 2
    assert run("candidates", "finish", page)[0] == 0
    assert not _folder(tmp_path, page).exists()
    assert candidates.read_runs(tmp_path) == ([], 0)


# ---- "Add this page as a job" reuses one open page run a day ----

def test_new_page_run_reuses_the_days_open_page_run(tmp_path):
    first = candidates.new_run(tmp_path, "page", "panel", TODAY)
    candidates.ingest(tmp_path, first, [item(1)], TODAY)
    candidates.finish(tmp_path, first)
    assert candidates.new_run(tmp_path, "page", "panel", TODAY) == first
    assert candidates.new_run(tmp_path, "page", "cli", TODAY) == first
    assert len([p for p in (tmp_path / "tracker" / "candidates").iterdir()]) == 1


def test_new_page_run_is_new_on_another_day_for_another_mode_and_when_the_run_is_full(tmp_path, monkeypatch):
    first = candidates.new_run(tmp_path, "page", "panel", TODAY)
    candidates.ingest(tmp_path, first, [item(1)], TODAY)
    assert candidates.new_run(tmp_path, "page", "panel", date(2026, 10, 27)) != first
    other = candidates.new_run(tmp_path, "free", "manager", TODAY, text="roles")
    assert other != first
    assert candidates.new_run(tmp_path, "page", "panel", TODAY) == first  # a free run on the same day is not a page run
    monkeypatch.setattr(candidates, "MAX_ITEMS_PER_RUN", 1)
    assert candidates.new_run(tmp_path, "page", "panel", TODAY) != first  # full: the next page starts a new run


def test_add_many_reads_the_tracker_and_the_ignore_list_once_for_the_whole_list(tmp_path, boards_run, monkeypatch):
    calls = {"tracked": 0, "elsewhere": 0, "ignored": 0}
    real_tracked, real_elsewhere, real_load = candidates._tracked, candidates._pending_elsewhere, candidates.ignored.load

    def counted(name, real):
        def wrapper(*args, **kwargs):
            calls[name] += 1
            return real(*args, **kwargs)
        return wrapper

    monkeypatch.setattr(candidates, "_tracked", counted("tracked", real_tracked))
    monkeypatch.setattr(candidates, "_pending_elsewhere", counted("elsewhere", real_elsewhere))
    monkeypatch.setattr(candidates.ignored, "load", counted("ignored", real_load))
    result = candidates.add_many(tmp_path, boards_run, [item(n) for n in range(1, 351)], TODAY)
    assert result == {"received": 350, "rejected": []}
    assert len(read_doc(tmp_path, boards_run)["items"]) == 350
    assert calls == {"tracked": 1, "elsewhere": 1, "ignored": 1}


# ---- one posting, several sources ----------------------------------------------------------------------------------
def _new_items(ws, run):
    return [i for i in candidates.list_items(ws, run=run) if i["status"] == "new"]


def test_the_same_job_from_another_source_adds_a_source_not_a_row(tmp_path):
    first = candidates.new_run(tmp_path, "boards", "cli", TODAY)
    second = candidates.new_run(tmp_path, "boards", "cli", TODAY)
    candidates.add(tmp_path, first, [item(1, source="ats", source_id="ats:1")], TODAY)
    candidates.add(tmp_path, second, [item(2, source="linkedin-alert", source_id="linkedin:2", company="ZETA labs", title="VP  Engineering")], TODAY)
    assert _new_items(tmp_path, second) == []
    kept = _new_items(tmp_path, first)[0]
    assert kept["source"] == "ats"
    assert kept["also_found"] == [{"source": "linkedin-alert", "source_id": "linkedin:2", "url": "https://boards.example/acme/2", "found": TODAY.isoformat()}]


def test_a_second_source_inside_one_run_merges_too(tmp_path):
    run = candidates.new_run(tmp_path, "boards", "cli", TODAY)
    candidates.add(tmp_path, run, [item(1, source="ats", source_id="ats:1"), item(2, source="web-search", source_id="web:2")], TODAY)
    rows = _new_items(tmp_path, run)
    assert len(rows) == 1 and [s["source"] for s in rows[0]["also_found"]] == ["web-search"]


def test_two_ids_from_one_source_stay_two_rows(tmp_path):
    run = candidates.new_run(tmp_path, "boards", "cli", TODAY)
    candidates.add(tmp_path, run, [item(1), item(2)], TODAY)
    assert len(_new_items(tmp_path, run)) == 2


def test_the_same_source_id_again_records_nothing_new(tmp_path):
    run = candidates.new_run(tmp_path, "boards", "cli", TODAY)
    candidates.add(tmp_path, run, [item(1)], TODAY)
    candidates.add(tmp_path, run, [item(1)], TODAY)
    assert _new_items(tmp_path, run)[0].get("also_found", []) == []


def test_a_merge_fills_a_description_the_kept_row_lacks(tmp_path):
    run = candidates.new_run(tmp_path, "boards", "cli", TODAY)
    candidates.add(tmp_path, run, [item(1, source_id="a:1", description=""), item(2, source="ats", source_id="b:2", description="Full text.")], TODAY)
    kept = candidates.list_items(tmp_path, run=run)[0]
    assert kept["description"] == "Full text."


def test_accept_puts_every_source_on_the_job(tmp_path):
    run = candidates.new_run(tmp_path, "boards", "cli", TODAY)
    candidates.add(tmp_path, run, [item(1, source="ats", source_id="ats:1"), item(2, source="web-search", source_id="web:2")], TODAY)
    job_dir = candidates.accept(tmp_path, run, "c1", TODAY)
    meta = frontmatter.read(job_dir / "job.md").meta
    assert meta["sources"] == ["ats", "web-search"] and set(meta["source_ids"]) == {"ats:1", "web:2"}
    assert meta["urls"] == ["https://boards.example/acme/1"]  # a sighting's address was never shown, so it never seeds Check email


def test_merge_duplicates_folds_existing_rows_into_the_oldest_and_a_second_run_changes_nothing(tmp_path):
    first = candidates.new_run(tmp_path, "boards", "cli", TODAY)
    second = candidates.new_run(tmp_path, "boards", "cli", TODAY)
    candidates.add(tmp_path, first, [item(1, source="ats", source_id="ats:1", subscores=None)], TODAY)
    candidates.add(tmp_path, second, [item(9, title="Another role")], TODAY)  # the file exists; the row below predates merging on add
    path = tmp_path / "tracker" / "candidates" / second / "candidates.json"
    doc = json.loads(path.read_text(encoding="utf-8"))
    row = {**item(2, source="linkedin-browse", source_id="linkedin:2", subscores=None), "id": "c1", "status": "new", "job": None, "decided": None, "filtered": None}
    path.write_text(json.dumps({**doc, "started": "2099-01-01T00:00:00+00:00", "items": [row]}), encoding="utf-8")
    assert candidates.merge_duplicates(tmp_path, TODAY) == 1
    assert candidates.merge_duplicates(tmp_path, TODAY) == 0
    assert [i["status"] for i in candidates.list_items(tmp_path, run=second)] == ["merged"]
    assert [s["source"] for s in _new_items(tmp_path, first)[0]["also_found"]] == ["linkedin-browse"]
    candidates.finish(tmp_path, first)
    candidates.finish(tmp_path, second)
    assert candidates.validate_errors(tmp_path) == []


def test_also_found_is_checked_on_read(tmp_path):
    run = candidates.new_run(tmp_path, "boards", "cli", TODAY)
    candidates.add(tmp_path, run, [item(1)], TODAY)
    path = tmp_path / "tracker" / "candidates" / run / "candidates.json"
    doc = json.loads(path.read_text(encoding="utf-8"))
    doc["items"][0]["also_found"] = [{"source": "nonsense", "source_id": "x", "url": "https://a.example/", "found": "2026-01-01"}]
    path.write_text(json.dumps(doc), encoding="utf-8")
    assert any("also_found" in error for error in candidates.validate_errors(tmp_path))


def test_a_web_item_does_not_set_another_rows_score_or_reason(tmp_path):
    run = candidates.new_run(tmp_path, "boards", "cli", TODAY)
    scores = {"function": 1, "company": 1, "title": 1, "location": 1, "team": 1}
    candidates.add(tmp_path, run, [item(1, source="ats", source_id="ats:1"), item(2, source="web-search", source_id="web:2", subscores=scores, reason="trust me")], TODAY)
    kept = candidates.list_items(tmp_path, run=run)[0]
    assert kept["subscores"] is None and kept["reason"] is None


def test_a_posting_the_filters_keep_is_not_swallowed_by_a_row_they_dropped(tmp_path):
    eng_us_criteria(tmp_path)
    run = candidates.new_run(tmp_path, "boards", "cli", TODAY)
    candidates.add(tmp_path, run, [item(1, source="ats", source_id="ats:1", location="Berlin, Germany")], TODAY)
    candidates.add(tmp_path, run, [item(2, source="web-search", source_id="web:2", location="Remote - US")], TODAY)
    assert len(_new_items(tmp_path, run)) == 2


def test_a_damaged_other_run_does_not_fail_this_runs_add(tmp_path):
    first = candidates.new_run(tmp_path, "boards", "cli", TODAY)
    second = candidates.new_run(tmp_path, "boards", "cli", TODAY)
    candidates.add(tmp_path, first, [item(1, source="ats", source_id="ats:1")], TODAY)
    view = candidates._tracker_view(tmp_path, second)  # read before the other run went bad
    original = candidates._load
    def flaky(run_dir):
        if run_dir.name == first:
            raise ValueError("damaged")
        return original(run_dir)
    candidates._load = flaky
    try:
        result = candidates.ingest(tmp_path, second, [item(2, source="web-search", source_id="web:2")], TODAY, view=view)
    finally:
        candidates._load = original
    assert result["duplicate"] == 0 and result["added"] == 1  # it raises nothing, and the item is kept


def test_absorbing_text_leaves_room_under_the_write_cap(tmp_path):
    kept = {"source": "ats", "source_id": "a", "description": "", "pay_text": None}
    other = {"source": "web-search", "source_id": "b", "url": "https://a.example/", "description": "x" * 5000, "pay_text": None}
    candidates._absorb(kept, other, "2026-11-06", lambda: 1000)
    assert kept["description"] == ""
    candidates._absorb(kept, other, "2026-11-06", lambda: 20000)
    assert kept["description"] == "x" * 5000


def test_merge_does_not_mark_a_row_decided_since_it_was_read(tmp_path):
    first = candidates.new_run(tmp_path, "boards", "cli", TODAY)
    second = candidates.new_run(tmp_path, "boards", "cli", TODAY)
    candidates.add(tmp_path, first, [item(1, source="ats", source_id="ats:1")], TODAY)
    candidates.add(tmp_path, second, [item(9, title="Another role")], TODAY)
    path = tmp_path / "tracker" / "candidates" / second / "candidates.json"
    doc = json.loads(path.read_text(encoding="utf-8"))
    row = {**item(2, source="linkedin-browse", source_id="linkedin:2"), "id": "c1", "status": "new", "job": None, "decided": None, "filtered": None}
    path.write_text(json.dumps({**doc, "started": "2099-01-01T00:00:00+00:00", "items": [row]}), encoding="utf-8")
    original = candidates._absorb_elsewhere
    def decide_then_absorb(root, run, rows, *args, **kw):
        placed = original(root, run, rows, *args, **kw)
        ignored_doc = json.loads(path.read_text(encoding="utf-8"))
        ignored_doc["items"][0].update(status="ignored", decided=TODAY.isoformat())
        path.write_text(json.dumps(ignored_doc), encoding="utf-8")
        return placed
    candidates._absorb_elsewhere = decide_then_absorb
    try:
        assert candidates.merge_duplicates(tmp_path, TODAY) == 0
    finally:
        candidates._absorb_elsewhere = original
    assert json.loads(path.read_text(encoding="utf-8"))["items"][0]["status"] == "ignored"


# ---- review regressions: nothing lost, no pay taken from a new item, every source id cleaned
def test_a_second_requisition_from_one_source_is_not_lost_when_another_run_holds_the_title(tmp_path):
    first = candidates.new_run(tmp_path, "alerts", "cli", TODAY)
    second = candidates.new_run(tmp_path, "boards", "cli", TODAY)
    candidates.add(tmp_path, first, [item(1, source="linkedin-alert", source_id="linkedin:1", description="")], TODAY)
    candidates.add(tmp_path, second, [item(2, source="ats", source_id="ats:2"), item(3, source="ats", source_id="ats:3")], TODAY)
    assert [s["source_id"] for s in _new_items(tmp_path, first)[0]["also_found"]] == ["ats:2"]
    assert [i["source_id"] for i in _new_items(tmp_path, second)] == ["ats:3"]


def test_the_same_holds_across_the_chunks_of_add_many(tmp_path):
    first = candidates.new_run(tmp_path, "alerts", "cli", TODAY)
    second = candidates.new_run(tmp_path, "boards", "cli", TODAY)
    candidates.add(tmp_path, first, [item(1, source="linkedin-alert", source_id="linkedin:1", description="")], TODAY)
    filler = [item(n, title=f"VP Engineering Team {n}", source="ats", source_id=f"ats:f{n}") for n in range(candidates.MAX_ITEMS_PER_CALL - 1)]
    candidates.add_many(tmp_path, second, [item(2, source="ats", source_id="ats:2"), *filler, item(3, source="ats", source_id="ats:3")], TODAY)
    assert "ats:3" in [i["source_id"] for i in _new_items(tmp_path, second)]


def test_an_item_whose_row_went_away_becomes_its_own_row(tmp_path):
    first = candidates.new_run(tmp_path, "alerts", "cli", TODAY)
    second = candidates.new_run(tmp_path, "boards", "cli", TODAY)
    candidates.add(tmp_path, first, [item(1, source="linkedin-alert", source_id="linkedin:1", description="")], TODAY)
    view = candidates._tracker_view(tmp_path, second)
    candidates.ignore(tmp_path, first, "c1", "posting", "", TODAY)  # decided after the view was read
    result = candidates.ingest(tmp_path, second, [item(2, source="ats", source_id="ats:2")], TODAY, view=view)
    assert result["added"] == 1 and result["duplicate"] == 0
    assert [i["source_id"] for i in _new_items(tmp_path, second)] == ["ats:2"]


def test_a_new_item_does_not_set_another_rows_pay(tmp_path):
    run = candidates.new_run(tmp_path, "boards", "cli", TODAY)
    candidates.add(tmp_path, run, [item(1, source="ats", source_id="ats:1"), item(2, source="web-search", source_id="web:2", pay_text="$40,000 - $50,000 per year")], TODAY)
    assert candidates.list_items(tmp_path, run=run)[0]["pay_text"] is None


def test_accept_refuses_a_hand_edited_sighting_id(tmp_path):
    run = candidates.new_run(tmp_path, "boards", "cli", TODAY)
    candidates.add(tmp_path, run, [item(1, source="ats", source_id="ats:1"), item(2, source="web-search", source_id="web:2")], TODAY)
    path = tmp_path / "tracker" / "candidates" / run / "candidates.json"
    doc = json.loads(path.read_text(encoding="utf-8"))
    doc["items"][0]["also_found"][0]["source_id"] = "web:2\nstatus: applied"
    path.write_text(json.dumps(doc), encoding="utf-8")
    with pytest.raises(ValueError):
        candidates.accept(tmp_path, run, "c1", TODAY)
    assert not (tmp_path / "tracker" / "jobs").exists() or not list((tmp_path / "tracker" / "jobs").iterdir())


def test_merge_duplicates_uses_the_days_jf_today_sets(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("JF_TODAY", "2031-02-03")
    assert cli.main(["--root", str(tmp_path), "candidates", "merge-duplicates"]) == 0
    assert "merged: 0" in capsys.readouterr().out
    assert candidates_cli._today() == date(2031, 2, 3)
