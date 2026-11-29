"""The batch application-link lookup: the `links` run request, `suggest-links`, and the suggestion's way onto a job (Task 11)."""
import json
from datetime import date

import pytest
import yaml

from jobfinder import candidates, candidates_schema, cli, frontmatter, init_workspace, localdata, store
from jobfinder.store import Posting

TODAY = date(2026, 11, 27)
SCORES = dict(function=1.0, company=0.8, title=1.0, location=1.0, team=0.5)


def alert_item(n, **over):
    base = dict(
        company=f"Co{n}", title="VP Engineering", location="Remote - US", url=f"https://www.linkedin.com/jobs/view/{1000 + n}/",
        source="linkedin-alert", source_id=f"linkedin:{1000 + n}", pay_text=None, description="", subscores=None, reason=None,
    )
    return {**base, **over}


def alerts_run(root, count=3, **over):
    run = candidates.new_run(root, "alerts", "manager", TODAY)
    candidates.ingest(root, run, [alert_item(n, **over) for n in range(1, count + 1)], TODAY)
    return run


def links_run(root, target):
    return candidates.new_run(root, "links", "manager", TODAY, target_run=target)


def folder(root, run):
    return root / "tracker" / "candidates" / run


def request_of(root, run):
    return json.loads((folder(root, run) / "request.json").read_text(encoding="utf-8"))


def write_links(root, run, entries):
    (folder(root, run) / "links.json").write_text(entries if isinstance(entries, str) else json.dumps(entries), encoding="utf-8")


def doc_of(root, run):
    return json.loads((folder(root, run) / "candidates.json").read_text(encoding="utf-8"))


def suggested(root, run):
    return {i["id"]: i.get("apply_url_suggested") for i in doc_of(root, run)["items"]}


# ---- the request ----

def test_new_run_links_writes_only_id_company_title_location_and_linkedin_id(tmp_path):
    target = alerts_run(tmp_path, 2)
    run = links_run(tmp_path, target)
    request = request_of(tmp_path, run)
    assert request["mode"] == "links" and request["target_run"] == target and request["text"] is None and "job" not in request
    assert request["items"] == [
        {"id": "c1", "company": "Co1", "title": "VP Engineering", "location": "Remote - US", "linkedin_id": "1001"},
        {"id": "c2", "company": "Co2", "title": "VP Engineering", "location": "Remote - US", "linkedin_id": "1002"},
    ]
    assert all(set(row) == {"id", "company", "title", "location", "linkedin_id"} for row in request["items"])  # no url, no description, no scores, no status


def test_new_run_links_needs_an_alerts_target_with_something_to_look_up(tmp_path):
    with pytest.raises(ValueError, match="needs a target run"):
        candidates.new_run(tmp_path, "links", "manager", TODAY)
    boards = candidates.new_run(tmp_path, "boards", "manager", TODAY)
    candidates.ingest(tmp_path, boards, [alert_item(1, source="ats", source_id="greenhouse:co:1", url="https://boards.example/co/1")], TODAY)
    with pytest.raises(ValueError, match="must be an alerts run"):
        links_run(tmp_path, boards)
    empty = candidates.new_run(tmp_path, "alerts", "manager", TODAY)
    with pytest.raises(ValueError, match="nothing to look up"):
        links_run(tmp_path, empty)
    decided = alerts_run(tmp_path, 1, company="Solo Labs")
    candidates.ignore(tmp_path, decided, "c1", "posting", "", TODAY)
    with pytest.raises(ValueError, match="nothing to look up"):
        links_run(tmp_path, decided)
    with pytest.raises(ValueError, match="only score and links mode"):
        candidates.new_run(tmp_path, "free", "manager", TODAY, text="x", target_run=decided)


def test_new_run_links_takes_at_most_10_items_in_candidate_id_order_whatever_their_scores(tmp_path):
    """Not by score: a score carries the pay-floor gate, and a web-connected run must not learn what the floors made of a posted pay."""
    run = candidates.new_run(tmp_path, "alerts", "manager", TODAY)
    candidates.ingest(tmp_path, run, [alert_item(n) for n in range(1, 21)], TODAY)
    scoring = candidates.new_run(tmp_path, "score", "manager", TODAY, target_run=run)
    low = dict(SCORES, function=0.0, company=0.0, title=0.0, location=0.0, team=0.0)
    candidates.score_items(tmp_path, scoring, [{"id": "c7", "subscores": dict(SCORES)}, {"id": "c3", "subscores": low}, {"id": "c12", "subscores": dict(SCORES, team=0.9)}], TODAY)
    ids = [row["id"] for row in request_of(tmp_path, links_run(tmp_path, run))["items"]]
    assert len(ids) == candidates_schema.MAX_LINK_ITEMS == 10
    assert ids == [f"c{n}" for n in range(1, 11)]


def test_new_run_links_masks_item_text_the_way_local_data_masks_candidate_text(tmp_path):
    run = alerts_run(tmp_path, 1)
    doc = doc_of(tmp_path, run)  # a hand-edited file: the request masks what it copies whatever was stored
    doc["items"][0].update(company="Pay Co $250,000", title="VP Engineering, up to $300k")
    (folder(tmp_path, run) / "candidates.json").write_text(candidates_schema.dump(doc), encoding="utf-8")
    (item,) = request_of(tmp_path, links_run(tmp_path, run))["items"]
    assert item["company"] == "Pay Co [amount]" and "[amount]" in item["title"] and "300" not in item["title"] and "250" not in item["company"]
    assert item["location"] == "Remote - US"


def test_linkable_items_skips_decided_filtered_non_linkedin_and_already_suggested_rows(tmp_path):
    run = alerts_run(tmp_path, 4)
    candidates.ingest(tmp_path, run, [alert_item(5, source="ats", source_id="greenhouse:co:5", url="https://boards.example/co/5", company="Elsewhere")], TODAY)
    candidates.ignore(tmp_path, run, "c1", "posting", "", TODAY)
    doc = doc_of(tmp_path, run)
    doc["items"][1]["filtered"] = candidates_schema.TITLE_FILTER
    doc["items"][2]["apply_url_suggested"] = "https://jobs.example/co3"
    assert [i["id"] for i in candidates.linkable_items(doc)] == ["c4"]


# ---- suggest-links ----

def test_suggest_links_stores_each_link_on_its_row_and_prints_counts_only(tmp_path, capsys):
    target = alerts_run(tmp_path, 3)
    run = links_run(tmp_path, target)
    write_links(tmp_path, run, [{"id": "c1", "url": "https://jobs.ashbyhq.com/co1/abc?utm_source=li&gh_jid=7"}, {"id": "c3", "url": "https://co3.example/careers/9"}])
    assert cli.main(["--root", str(tmp_path), "candidates", "suggest-links", "--run", run]) == 0
    assert json.loads(capsys.readouterr().out) == {"received": 2, "refused": 0}
    assert suggested(tmp_path, target) == {"c1": "https://jobs.ashbyhq.com/co1/abc?gh_jid=7", "c2": None, "c3": "https://co3.example/careers/9"}


@pytest.mark.parametrize("entry", [
    {"id": "c1", "url": "https://www.linkedin.com/jobs/view/5"},
    {"id": "c1", "url": "https://uk.linkedin.com/jobs/view/5"},
    {"id": "c1", "url": "https://jobs.example:8443/x"},
    {"id": "c1", "url": "https://jobs.example/pay/$250,000"},
    {"id": "c9", "url": "https://jobs.example/x"},
    {"id": "c1", "url": "https://jobs.example/x", "note": "hi"},
    {"id": "c1"},
    {"url": "https://jobs.example/x"},
    {"id": "c1", "url": 7},
    "https://jobs.example/x",
    None,
])
def test_suggest_links_refuses_an_entry_for_its_shape_alone(tmp_path, entry):
    target = alerts_run(tmp_path, 2)
    run = links_run(tmp_path, target)
    write_links(tmp_path, run, [entry, {"id": "c2", "url": "https://co2.example/careers/2"}])
    assert candidates.suggest_links(tmp_path, run, TODAY) == {"received": 2, "refused": 1}
    assert suggested(tmp_path, target) == {"c1": None, "c2": "https://co2.example/careers/2"}


def test_suggest_links_refuses_a_repeated_id_and_keeps_the_first(tmp_path):
    target = alerts_run(tmp_path, 1)
    run = links_run(tmp_path, target)
    write_links(tmp_path, run, [{"id": "c1", "url": "https://a.example/1"}, {"id": "c1", "url": "https://b.example/1"}])
    assert candidates.suggest_links(tmp_path, run, TODAY) == {"received": 2, "refused": 1}
    assert suggested(tmp_path, target) == {"c1": "https://a.example/1"}


def test_suggest_links_is_idempotent(tmp_path, capsys):
    """The runner runs it again after the run ends; the run may already have run it. A second call changes nothing and answers the same."""
    target = alerts_run(tmp_path, 2)
    run = links_run(tmp_path, target)
    write_links(tmp_path, run, [{"id": "c1", "url": "https://a.example/1"}, {"id": "c2", "url": "http://b.example/2"}])
    args = ["--root", str(tmp_path), "candidates", "suggest-links", "--run", run]
    assert cli.main(args) == 0
    first_out, first_doc = capsys.readouterr().out, (folder(tmp_path, target) / "candidates.json").read_bytes()
    assert cli.main(args) == 0
    assert capsys.readouterr().out == first_out
    assert (folder(tmp_path, target) / "candidates.json").read_bytes() == first_doc


def test_suggest_links_takes_https_only(tmp_path):
    target = alerts_run(tmp_path, 2)
    run = links_run(tmp_path, target)
    write_links(tmp_path, run, [{"id": "c1", "url": "http://careers.acme.example/apply/123"}, {"id": "c2", "url": "https://careers.acme.example/apply/2"}])
    assert candidates.suggest_links(tmp_path, run, TODAY) == {"received": 2, "refused": 1}
    assert suggested(tmp_path, target) == {"c1": None, "c2": "https://careers.acme.example/apply/2"}


@pytest.mark.parametrize("bad", ["http://careers.acme.example/apply/1", "https://www.linkedin.com/jobs/view/1", "https://careers.acme.example:80/apply/1"])
def test_accept_drops_an_old_or_bad_suggested_link_and_the_add_still_succeeds(tmp_path, bad):
    """Same outcome as the job page's Confirm, which takes https only: the suggestion is dropped from the candidate (not carried to the job), the Add is not refused."""
    target = alerts_run(tmp_path, 1)
    doc = doc_of(tmp_path, target)
    doc["items"][0]["apply_url_suggested"] = bad
    (folder(tmp_path, target) / "candidates.json").write_text(candidates_schema.dump(doc), encoding="utf-8")
    job = candidates.accept(tmp_path, target, "c1", TODAY)
    meta = frontmatter.read(job / "job.md").meta
    assert not meta.get("apply_url_suggested") and not meta.get("apply_url")
    item = doc_of(tmp_path, target)["items"][0]
    assert item["status"] == "accepted" and item.get("apply_url_suggested") is None


@pytest.mark.parametrize("url, ok", [
    ("https://careers.acme.example/apply/1", True), ("https://careers.acme.example:443/apply/1", True),
    ("https://careers.acme.example:80/apply/1", False), ("https://careers.acme.example:8443/apply/1", False), ("http://careers.acme.example/apply/1", False),
])
def test_a_suggested_link_is_https_on_no_port_or_443(url, ok):
    if ok:
        assert candidates.clean_suggested_link(url, "link")
    else:
        with pytest.raises(ValueError):
            candidates.clean_suggested_link(url, "link")


def test_suggest_links_refuses_the_whole_file_past_10_entries(tmp_path):
    target = alerts_run(tmp_path, 2)
    run = links_run(tmp_path, target)
    write_links(tmp_path, run, [{"id": "c1", "url": f"https://a.example/{n}"} for n in range(11)])
    with pytest.raises(ValueError, match="at most 10"):
        candidates.suggest_links(tmp_path, run, TODAY)
    assert suggested(tmp_path, target) == {"c1": None, "c2": None}


def test_suggest_links_skips_a_decided_row_and_says_nothing_about_it(tmp_path, capsys):
    target = alerts_run(tmp_path, 2)
    run = links_run(tmp_path, target)
    candidates.ignore(tmp_path, target, "c1", "posting", "", TODAY)  # decided after the request was written
    write_links(tmp_path, run, [{"id": "c1", "url": "https://a.example/1"}, {"id": "c2", "url": "https://a.example/2"}])
    assert cli.main(["--root", str(tmp_path), "candidates", "suggest-links", "--run", run]) == 0
    assert json.loads(capsys.readouterr().out) == {"received": 2, "refused": 0}
    assert suggested(tmp_path, target) == {"c1": None, "c2": "https://a.example/2"}


def test_suggest_links_keeps_a_link_a_row_already_has(tmp_path):
    target = alerts_run(tmp_path, 1)
    run = links_run(tmp_path, target)
    doc = doc_of(tmp_path, target)
    doc["items"][0]["apply_url_suggested"] = "https://first.example/1"
    (folder(tmp_path, target) / "candidates.json").write_text(candidates_schema.dump(doc), encoding="utf-8")
    write_links(tmp_path, run, [{"id": "c1", "url": "https://second.example/1"}])
    assert candidates.suggest_links(tmp_path, run, TODAY) == {"received": 1, "refused": 0}
    assert suggested(tmp_path, target) == {"c1": "https://first.example/1"}


def test_suggest_links_refuses_a_symlink_a_missing_file_a_big_file_and_bad_json(tmp_path):
    target = alerts_run(tmp_path, 1)
    run = links_run(tmp_path, target)
    with pytest.raises(ValueError, match="cannot be read"):
        candidates.suggest_links(tmp_path, run, TODAY)
    secret = tmp_path / "elsewhere.json"
    secret.write_text("[]", encoding="utf-8")
    (folder(tmp_path, run) / "links.json").symlink_to(secret)
    with pytest.raises(ValueError, match="cannot be read"):
        candidates.suggest_links(tmp_path, run, TODAY)
    (folder(tmp_path, run) / "links.json").unlink()
    write_links(tmp_path, run, " " * (candidates_schema.MAX_LINKS_BYTES + 1))
    with pytest.raises(ValueError, match="larger than"):
        candidates.suggest_links(tmp_path, run, TODAY)
    for text in ("not json", '{"id": "c1"}', '"x"'):
        write_links(tmp_path, run, text)
        with pytest.raises(ValueError):
            candidates.suggest_links(tmp_path, run, TODAY)


def test_suggest_links_needs_a_links_run(tmp_path):
    target = alerts_run(tmp_path, 1)
    free = candidates.new_run(tmp_path, "free", "manager", TODAY, text="roles")
    write_links(tmp_path, free, [{"id": "c1", "url": "https://a.example/1"}])
    for run in (target, free):
        with pytest.raises(ValueError, match="this run cannot suggest links"):
            candidates.suggest_links(tmp_path, run, TODAY)


def test_suggest_links_takes_no_target_argument(tmp_path):
    import inspect

    assert list(inspect.signature(candidates.suggest_links).parameters) == ["root", "run", "today"]


@pytest.fixture
def planted_ws(tmp_path):
    ws = tmp_path / "ws"
    init_workspace.scaffold(ws)
    path = ws / "profile" / "answer-bank.yaml"
    doc = yaml.safe_load(path.read_text(encoding="utf-8"))
    doc["entries"].append({"key": "sensitive", "question": "Q", "labels": ["sensitive"], "value": "424242", "policy": "never-fill"})
    path.write_text(yaml.safe_dump(doc), encoding="utf-8")
    return ws


def test_suggest_links_output_is_the_same_whatever_the_tracker_holds(planted_ws, tmp_path, capsys):
    outputs = []
    for root, url in ((tmp_path / "bare", "https://co1.example/x"), (planted_ws, "https://co1.example/x?id=424242")):
        root.mkdir(exist_ok=True)
        target = alerts_run(root, 1)
        if root is planted_ws:
            store.upsert_job(root, Posting("Zed", "CTO", "https://z.example/1", "ats", "greenhouse:z:1", "Remote"), TODAY)  # tracker content a run must not learn about
        run = links_run(root, target)
        write_links(root, run, [{"id": "c1", "url": url}, {"id": "c9", "url": "https://x.example/1"}])
        outputs.append((cli.main(["--root", str(root), "candidates", "suggest-links", "--run", run]), capsys.readouterr().out))
    assert outputs[0] == outputs[1] == (0, '{"received": 2, "refused": 1}\n')


# ---- accept and the bundle ----

def test_accept_copies_the_suggested_link_onto_the_job_as_a_suggestion(tmp_path):
    target = alerts_run(tmp_path, 1)
    run = links_run(tmp_path, target)
    write_links(tmp_path, run, [{"id": "c1", "url": "https://co1.example/careers/1"}])
    candidates.suggest_links(tmp_path, run, TODAY)
    job = candidates.accept(tmp_path, target, "c1", TODAY)
    meta = frontmatter.read(job / "job.md").meta
    assert meta["apply_url_suggested"] == "https://co1.example/careers/1" and meta["apply_url"] is None


def test_accept_keeps_a_jobs_own_application_link(tmp_path):
    target = alerts_run(tmp_path, 1)
    doc = doc_of(tmp_path, target)
    doc["items"][0]["apply_url_suggested"] = "https://co1.example/careers/1"
    (folder(tmp_path, target) / "candidates.json").write_text(candidates_schema.dump(doc), encoding="utf-8")
    # the job exists already (the alert's id is one of its sources) and carries its own application link
    job_dir, _ = store.upsert_job(tmp_path, Posting("Co1", "VP Engineering", "https://boards.example/co1/1", "ats", "linkedin:1001", "Remote - US"), TODAY)
    store.update_fields(tmp_path, job_dir.name, {"apply_url": "https://boards.example/co1/apply"}, TODAY)
    job = candidates.accept(tmp_path, target, "c1", TODAY)
    meta = frontmatter.read(job / "job.md").meta
    assert meta["apply_url"] == "https://boards.example/co1/apply" and not meta.get("apply_url_suggested")




def test_accept_keeps_the_linkedin_address_and_source_id_on_the_job(tmp_path):
    target = alerts_run(tmp_path, 1)
    meta = frontmatter.read(candidates.accept(tmp_path, target, "c1", TODAY) / "job.md").meta
    assert "linkedin:1001" in meta["source_ids"] and "https://www.linkedin.com/jobs/view/1001/" in meta["urls"]
    assert not meta.get("apply_url_suggested")


def test_a_row_folded_into_another_carries_the_suggestion_when_the_kept_row_has_none(tmp_path):
    kept = {"id": "c1", "source": "linkedin-alert", "source_id": "linkedin:1", "url": "https://l.example/1", "company": "A", "title": "T", "location": "", "description": ""}
    other = {**kept, "id": "c2", "source": "web-search", "source_id": "web:1", "apply_url_suggested": "https://a.example/1"}
    candidates._absorb(kept, other, "2026-11-27", lambda: 10_000)
    assert "apply_url_suggested" not in kept  # an untrusted fold never sets it
    candidates._absorb(kept, other, "2026-11-27", lambda: 10_000, trusted=True)
    assert kept["apply_url_suggested"] == "https://a.example/1"
    candidates._absorb(kept, {**other, "apply_url_suggested": "https://b.example/1"}, "2026-11-27", lambda: 10_000, trusted=True)
    assert kept["apply_url_suggested"] == "https://a.example/1"


def test_finish_removes_links_json_and_a_file_written_before_this_change_still_validates(tmp_path):
    target = alerts_run(tmp_path, 1)
    assert "apply_url_suggested" not in doc_of(tmp_path, target)["items"][0]
    candidates.finish(tmp_path, target)  # what the manager does when the search ends
    assert candidates.validate_errors(tmp_path) == []
    run = links_run(tmp_path, target)
    write_links(tmp_path, run, [])
    assert any("links.json" in e for e in candidates.validate_errors(tmp_path))  # a crash's leftover is reported
    candidates.finish(tmp_path, run)
    assert not folder(tmp_path, run).exists()
    assert candidates.validate_errors(tmp_path) == []


def test_item_errors_check_a_suggested_link(tmp_path):
    target = alerts_run(tmp_path, 1)
    doc = doc_of(tmp_path, target)
    for value, ok in ((None, True), ("https://a.example/1", True), ("ftp://a.example", False), (5, False), ("https://a.example/" + "x" * 2050, False)):
        doc["items"][0]["apply_url_suggested"] = value
        assert (candidates_schema.item_errors("x", doc["items"][0]) == []) is ok, value


def test_a_candidates_suggested_link_and_posting_key_reach_the_bundle_masked_like_its_url(planted_ws):
    target = alerts_run(planted_ws, 2)
    doc = doc_of(planted_ws, target)
    doc["items"][0]["apply_url_suggested"] = "https://co1.example/careers/1"
    doc["items"][1]["apply_url_suggested"] = "https://co2.example/x?id=424242"
    (folder(planted_ws, target) / "candidates.json").write_text(candidates_schema.dump(doc), encoding="utf-8")
    bundle = localdata.build(planted_ws, "2026-11-27T00:00:00+00:00")
    items = {i["id"]: i for run in bundle["candidates"] for i in run["items"]}
    assert items["c1"]["apply_url_suggested"] == "https://co1.example/careers/1" and items["c1"]["source_id"] == "linkedin:1001"
    assert items["c2"]["apply_url_suggested"] is None  # the bank literal is withheld, as it is in the item's own url
    assert "424242" not in json.dumps(bundle)
