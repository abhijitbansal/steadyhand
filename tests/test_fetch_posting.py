"""`jf fetch-posting`: fill a job's empty jd.md from its own link, through three fixed public APIs. No agent, no browser, never an overwrite."""
import io
import re
from datetime import date

import pytest
import yaml

from jobfinder import cli, fetch_posting, init_workspace, localdata, store
from jobfinder.sources import ats

TODAY = date(2026, 12, 1)
UUID = "0f3c1a52-7a44-4a0e-9d57-2b8f3c1d9e10"
BODY = "&lt;p&gt;Lead the platform group.&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Run hiring&lt;/li&gt;&lt;/ul&gt;"


@pytest.fixture
def ws(tmp_path):
    init_workspace.scaffold(tmp_path)
    return tmp_path


def add(ws, *, url="https://www.linkedin.com/jobs/view/9", apply_url=None, company="Example Co", title="Head of Platform", source_id="linkedin:9", text=""):
    job_dir, _ = store.upsert_job(ws, store.Posting(company=company, title=title, url=url, source="linkedin-alert", source_id=source_id, description=text), TODAY)
    if apply_url:
        store.update_fields(ws, job_dir.name, {"apply_url": apply_url}, TODAY)
    return job_dir


def greenhouse(job_id="123", **over):
    return {"id": int(job_id), "title": "Head of Platform", "absolute_url": f"https://careers.example.com/jobs?gh_jid={job_id}", "company_name": "Example Co", "content": BODY, **over}


def web(answers):
    """A fake fetch: url -> JSON, or an error for every other address. Records what was asked."""
    def fetch(url):
        fetch.asked.append(url)
        if url not in answers:
            raise ats.FetchError(f"{url}: HTTP Error 404: Not Found")
        return answers[url]
    fetch.asked = []
    return fetch


GH = "https://boards-api.greenhouse.io/v1/boards/{}/jobs/{}"


@pytest.mark.parametrize("url", [
    "https://boards.greenhouse.io/exampleco/jobs/123",
    "https://job-boards.greenhouse.io/exampleco/jobs/123?gh_src=abc",
    "https://boards.greenhouse.io/embed/job_app?for=exampleco&token=123",
])
def test_a_greenhouse_link_fills_the_empty_posting(ws, url):
    job_dir = add(ws, apply_url=url)
    fetch = web({GH.format("exampleco", 123): greenhouse()})
    result = fetch_posting.fetch_posting(ws, job_dir.name, TODAY, fetch=fetch)
    assert (result.written, result.vendor) == (True, "greenhouse")
    text = (job_dir / "jd.md").read_text()
    assert "Lead the platform group." in text and "Run hiring" in text and "<" not in text
    assert text.startswith("# Head of Platform — Example Co\n") and f"Source: {url.partition('?gh_src')[0]}" in text
    assert not store.jd_is_empty(job_dir / "jd.md")


def test_a_lever_posting_carries_its_requirement_lists_and_closing_text(ws):
    # Lever keeps "What you will do" and "Requirements" in `lists`, not in descriptionPlain: without them the text is only the introduction.
    job_dir = add(ws, apply_url=f"https://jobs.lever.co/exampleco/{UUID}/apply")
    fetch = web({f"https://api.lever.co/v0/postings/exampleco/{UUID}?mode=json": {
        "id": UUID, "text": "Head of Platform", "hostedUrl": f"https://jobs.lever.co/exampleco/{UUID}", "descriptionPlain": "About the team.",
        "lists": [{"text": "Requirements", "content": "<li>Ten years of calm</li>"}], "additionalPlain": "We are remote."}})
    assert fetch_posting.fetch_posting(ws, job_dir.name, TODAY, fetch=fetch).written
    text = (job_dir / "jd.md").read_text()
    assert [text.index(part) for part in ("About the team.", "Requirements", "Ten years of calm", "We are remote.")] == sorted(
        text.index(part) for part in ("About the team.", "Requirements", "Ten years of calm", "We are remote."))


def test_an_ashby_posting_is_picked_by_its_id_from_the_board(ws):
    job_dir = add(ws, apply_url=f"https://jobs.ashbyhq.com/Example%20Co/{UUID}/application")
    board = {"jobs": [{"id": "other", "title": "Cook", "descriptionPlain": "Wrong one."}, {"id": UUID, "title": "Head of Platform", "descriptionPlain": "Right one."}]}
    fetch = web({"https://api.ashbyhq.com/posting-api/job-board/Example%20Co": board})
    assert fetch_posting.fetch_posting(ws, job_dir.name, TODAY, fetch=fetch).written
    text = (job_dir / "jd.md").read_text()
    assert "Right one." in text and "Wrong one." not in text


def test_a_careers_page_with_gh_jid_uses_the_watch_list_board_first(ws):
    (ws / "research").mkdir(exist_ok=True)
    (ws / "research" / "companies.yaml").write_text(yaml.safe_dump([{"name": "Example Co", "slug": "example-co", "tier": 1, "ats": "greenhouse", "token": "examplehq", "why": ""}]))
    job_dir = add(ws, apply_url="https://careers.example.com/jobs?gh_jid=123")
    fetch = web({GH.format("examplehq", 123): greenhouse()})
    assert fetch_posting.fetch_posting(ws, job_dir.name, TODAY, fetch=fetch).written
    assert fetch.asked == [GH.format("examplehq", 123)]


def test_a_guessed_board_is_used_only_when_the_posting_names_the_company_or_the_same_site(ws):
    job_dir = add(ws, apply_url="https://careers.example.com/jobs?gh_jid=123")
    other = greenhouse(company_name="Someone Else", absolute_url="https://boards.greenhouse.io/exampleco/jobs/123")
    result = fetch_posting.fetch_posting(ws, job_dir.name, TODAY, fetch=web({GH.format("exampleco", 123): other}))
    assert not result.written and store.jd_is_empty(job_dir / "jd.md")
    same_site = greenhouse(company_name="Example Holdings Ltd")
    assert fetch_posting.fetch_posting(ws, job_dir.name, TODAY, fetch=web({GH.format("exampleco", 123): same_site})).written


def test_an_answer_with_another_id_is_never_written(ws):
    job_dir = add(ws, apply_url="https://boards.greenhouse.io/exampleco/jobs/123")
    result = fetch_posting.fetch_posting(ws, job_dir.name, TODAY, fetch=web({GH.format("exampleco", 123): greenhouse("999")}))
    assert not result.written and store.jd_is_empty(job_dir / "jd.md")


def test_posting_text_that_is_there_is_never_overwritten_and_nothing_is_fetched(ws):
    job_dir = add(ws, apply_url="https://boards.greenhouse.io/exampleco/jobs/123", text="The owner pasted this.")
    before = (job_dir / "jd.md").read_text()
    fetch = web({GH.format("exampleco", 123): greenhouse()})
    result = fetch_posting.fetch_posting(ws, job_dir.name, TODAY, fetch=fetch)
    assert not result.written and "already" in result.reason
    assert fetch.asked == [] and (job_dir / "jd.md").read_text() == before


def test_text_that_arrives_while_the_board_answers_is_kept(ws):
    job_dir = add(ws, apply_url="https://boards.greenhouse.io/exampleco/jobs/123")

    def slow(url):
        (job_dir / "jd.md").write_text("Pasted meanwhile.")
        return greenhouse()

    assert not fetch_posting.fetch_posting(ws, job_dir.name, TODAY, fetch=slow).written
    assert (job_dir / "jd.md").read_text() == "Pasted meanwhile."


@pytest.mark.parametrize("url", [
    "https://www.linkedin.com/jobs/view/9", "https://careers.example.com/jobs/head", "http://127.0.0.1/x?gh_jid=12a",
    "https://boards.greenhouse.io/exampleco/jobs/12%2F..%2F3", "https://jobs.lever.co/exampleco/not-a-uuid", f"https://jobs.lever.co.evil.example/exampleco/{UUID}",
    "https://user:pw@boards.greenhouse.io/exampleco/jobs/123", "https://careers.example.com/jobs?gh_jid=1&gh_jid=2", "not a url", "",
])
def test_a_link_that_is_no_plain_board_link_asks_nobody(ws, url):
    job_dir = add(ws)
    fetch = web({})
    result = fetch_posting.fetch_posting(ws, job_dir.name, TODAY, url=url, fetch=fetch)
    assert not result.written and fetch.asked == []


def test_every_address_asked_is_on_one_of_the_three_api_hosts(ws):
    job_dir = add(ws, company="../../Evil @ host", apply_url="https://careers.example.com/x?gh_jid=123")
    fetch = web({})
    fetch_posting.fetch_posting(ws, job_dir.name, TODAY, fetch=fetch)
    assert 1 <= len(fetch.asked) <= fetch_posting.MAX_GUESSES
    assert all(re.fullmatch(r"https://boards-api\.greenhouse\.io/v1/boards/[a-z0-9-]+/jobs/123", url) for url in fetch.asked)


def test_a_slow_board_does_not_keep_the_command_asking(ws, monkeypatch):
    # The manager waits for the whole command, so it stops asking once its time is up instead of trying every guess for ten seconds each.
    clock = iter([0, 0, 1000, 1000, 1000])
    monkeypatch.setattr(fetch_posting, "_now", lambda: next(clock))
    job_dir = add(ws, company="Example Labs", apply_url="https://careers.sample.com/x?gh_jid=123")
    fetch = web({})
    assert not fetch_posting.fetch_posting(ws, job_dir.name, TODAY, fetch=fetch).written
    assert len(fetch.asked) == 1


def test_a_posting_with_no_text_is_not_written(ws):
    job_dir = add(ws, apply_url="https://boards.greenhouse.io/exampleco/jobs/123")
    result = fetch_posting.fetch_posting(ws, job_dir.name, TODAY, fetch=web({GH.format("exampleco", 123): greenhouse(content="&lt;p&gt; &lt;/p&gt;")}))
    assert not result.written and store.jd_is_empty(job_dir / "jd.md")


@pytest.mark.parametrize("answer", [None, [], "text", {"jobs": None}, {"id": 123, "title": 5, "content": None}])
def test_an_answer_of_another_shape_is_a_reason_not_a_crash(ws, answer):
    job_dir = add(ws, apply_url="https://boards.greenhouse.io/exampleco/jobs/123")
    assert not fetch_posting.fetch_posting(ws, job_dir.name, TODAY, fetch=web({GH.format("exampleco", 123): answer})).written


def test_an_answer_that_is_too_large_is_refused(monkeypatch):
    monkeypatch.setattr(fetch_posting, "MAX_BYTES", 10)
    monkeypatch.setattr(fetch_posting, "_open", lambda request, timeout: io.BytesIO(b'{"a": "' + b"x" * 50 + b'"}'))
    with pytest.raises(ats.FetchError):
        fetch_posting.get_json("https://boards-api.greenhouse.io/v1/boards/x/jobs/1")


def test_a_redirect_is_not_followed():
    handler = next(h for h in fetch_posting._open.__self__.handlers if type(h).__name__ == "_NoRedirect")
    assert handler.redirect_request(None, None, 302, "", {}, "http://127.0.0.1/") is None


def test_the_command_says_what_it_did_and_its_exit_code(ws, monkeypatch, capsys):
    job_dir = add(ws, apply_url="https://boards.greenhouse.io/exampleco/jobs/123")
    monkeypatch.setattr(fetch_posting, "get_json", web({GH.format("exampleco", 123): greenhouse()}))
    assert cli.main(["--root", str(ws), "fetch-posting", job_dir.name]) == 0
    assert "greenhouse" in capsys.readouterr().out
    assert cli.main(["--root", str(ws), "fetch-posting", job_dir.name]) == 1
    assert "already" in capsys.readouterr().err
    assert cli.main(["--root", str(ws), "fetch-posting", "2026-01-01-no-such-job"]) == 2


def test_local_data_says_whether_the_posting_can_be_fetched(ws):
    can = add(ws, apply_url="https://boards.greenhouse.io/exampleco/jobs/123")
    cannot = add(ws, company="Other Co", source_id="linkedin:10")
    full = add(ws, company="Third Co", source_id="linkedin:11", url="https://boards.greenhouse.io/third/jobs/5", text="Has text.")
    rows = {row["id"]: (row["jd_empty"], row["jd_fetchable"]) for row in localdata.build(ws, "2026-12-01T00:00:00Z")["jobs"] if row["id"].startswith("2026-12-01")}
    assert rows == {can.name: (True, True), cannot.name: (True, False), full.name: (False, False)}
