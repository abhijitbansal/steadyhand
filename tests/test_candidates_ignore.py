"""W5.10 F6: Ignore from a candidate copies nothing into the committed ignore list that the owner's page would have withheld.

Every workspace is synthetic, under tmp_path.
"""
import pytest

from jobfinder import candidates, ignored, localdata, store
from tests.test_candidates import PLANTED, TODAY, item, planted_ws, read_doc, run_id  # noqa: F401  (planted_ws and run_id are fixtures)

FIGURES = ("100000", "250,000", PLANTED)


def entries_by_id(root):
    return {e["id"]: e for e in ignored.load(root)}


def ignore_file(root):
    return (root / "tracker" / "ignored.yaml").read_text(encoding="utf-8")


def seen_by_the_owner(root):
    """The candidate links `jf local-data` would show: a withheld one is None."""
    return localdata.build(root, "2026-10-26T12:00:00+00:00")["candidates"][0]["items"][0]["url"]


def test_a_company_ignore_stores_no_title_no_link_and_no_posting_key(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [item(1, title="Head of Engineering")], TODAY)
    entry = candidates.ignore(tmp_path, run_id, "c1", "company", "too small", TODAY)
    stored = entries_by_id(tmp_path)[entry["id"]]
    assert stored["scope"] == "company" and stored["company"] == "Zeta Labs" and stored["reason"] == "too small"
    assert "title" not in stored and "url" not in stored and "source_id" not in stored


def test_a_posting_ignore_keeps_a_clean_link_and_the_title(tmp_path, run_id):
    candidates.ingest(tmp_path, run_id, [item(1, url="https://jobs.acme.example/x?gh_jid=4411")], TODAY)
    entry = candidates.ignore(tmp_path, run_id, "c1", "posting", "", TODAY)
    stored = entries_by_id(tmp_path)[entry["id"]]
    assert (stored["title"], stored["url"], stored["source_id"]) == ("VP Engineering", "https://jobs.acme.example/x?gh_jid=4411", "web:acme:1")


@pytest.mark.parametrize("url", [
    "https://jobs.acme.example/x?salary=$250,000",
    "https://jobs.example/x?id=100000",  # the example workspace's comp figure
    f"https://jobs.example/x?id={PLANTED}",  # a withheld bank literal
])
def test_a_posting_ignore_drops_a_link_the_page_withheld(planted_ws, url):
    run = candidates.new_run(planted_ws, "free", "cli", TODAY, text="find roles")
    candidates.ingest(planted_ws, run, [item(1, url=url)], TODAY)
    assert seen_by_the_owner(planted_ws) is None  # the owner never saw this link
    entry = candidates.ignore(planted_ws, run, "c1", "posting", "", TODAY)
    stored = entries_by_id(planted_ws)[entry["id"]]
    assert "url" not in stored and stored["source_id"] == "web:acme:1" and stored["title"] == "VP Engineering"
    assert not any(figure in ignore_file(planted_ws) for figure in FIGURES)


def test_a_posting_ignore_keeps_a_title_that_ingest_already_redacted(planted_ws):
    run = candidates.new_run(planted_ws, "free", "cli", TODAY, text="find roles")
    candidates.ingest(planted_ws, run, [item(1, title=f"Director {PLANTED}")], TODAY)  # money redaction at ingest leaves nothing for the masker to change
    entry = candidates.ignore(planted_ws, run, "c1", "posting", "", TODAY)
    assert entries_by_id(planted_ws)[entry["id"]]["title"] == "Director [amount]"
    assert PLANTED not in ignore_file(planted_ws)


@pytest.mark.parametrize("title", ["Director 100.000", "Quillfeather Director"])
def test_a_posting_ignore_stores_no_title_the_page_would_have_masked(planted_ws, title):
    run = candidates.new_run(planted_ws, "free", "cli", TODAY, text="find roles")
    candidates.ingest(planted_ws, run, [item(1, title=title)], TODAY)
    entry = candidates.ignore(planted_ws, run, "c1", "posting", "", TODAY)
    stored = entries_by_id(planted_ws)[entry["id"]]
    assert "title" not in stored and stored["company"] == "Zeta Labs" and stored["source_id"] == "web:acme:1"
    text = ignore_file(planted_ws)
    assert not any(piece in text for piece in (*FIGURES, "100.000", "Quillfeather"))
    assert read_doc(planted_ws, run)["items"][0]["status"] == "ignored"


@pytest.mark.parametrize("source_id", ["web:$250,000", "web:salary-100000", f"web:{PLANTED}"])
def test_a_posting_ignore_does_not_copy_a_source_id_that_holds_a_figure(planted_ws, source_id):
    run = candidates.new_run(planted_ws, "free", "cli", TODAY, text="find roles")
    candidates.ingest(planted_ws, run, [item(1, source_id=source_id)], TODAY)
    entry = candidates.ignore(planted_ws, run, "c1", "posting", "", TODAY)
    stored = entries_by_id(planted_ws)[entry["id"]]
    assert stored["source_id"].startswith("masked:") and len(stored["source_id"]) == len("masked:") + 12
    assert stored["title"] == "VP Engineering"  # the company and title still ignore the posting
    assert not any(figure in ignore_file(planted_ws) for figure in FIGURES)
    assert read_doc(planted_ws, run)["items"][0]["status"] == "ignored"
    other = store.Posting(company="Zeta Labs", title="VP Engineering", url="https://x.example/1", source="web-search", source_id="web:other", location="")
    assert ignored.is_ignored(planted_ws, other)


def test_the_ignored_list_shows_a_company_entry_without_a_title(tmp_path):
    """An older jf stored the candidate's title on a company entry; the page must still read "All postings"."""
    ignored.add_entry(tmp_path, scope="company", company="Orbit Works", title="Head of Engineering", reason="", found_via="web-search", today=TODAY)
    ignored.add_entry(tmp_path, scope="posting", company="Orbit Works", title="Head of Engineering", source_id="web:1", reason="", found_via="web-search", today=TODAY)
    rows = localdata.build(tmp_path, "2026-10-26T12:00:00+00:00")["ignored"]
    assert [(r["scope"], r["title"]) for r in rows] == [("company", None), ("posting", "Head of Engineering")]


def test_a_posting_ignore_that_could_never_match_is_refused_and_the_item_stays_undecided(planted_ws):
    run = candidates.new_run(planted_ws, "free", "cli", TODAY, text="find roles")
    candidates.ingest(planted_ws, run, [item(1, source_id=f"web:{PLANTED}", title="Quillfeather Director")], TODAY)
    with pytest.raises(ValueError, match="ignore the company"):
        candidates.ignore(planted_ws, run, "c1", "posting", "", TODAY)
    assert ignored.load(planted_ws) == []
    assert read_doc(planted_ws, run)["items"][0]["status"] == "new"
