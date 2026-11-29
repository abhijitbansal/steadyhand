"""`jf revalidate`: free checks that a tracked job still exists and still fits the filters. It reads and reports; it writes nothing."""
import io
import json
import subprocess
import sys
import time
import urllib.error
from datetime import date

import pytest

from jobfinder import cli, init_workspace, revalidate, store
from jobfinder.store import Posting

TODAY = date(2026, 11, 6)


@pytest.fixture
def ws(tmp_path):
    init_workspace.scaffold(tmp_path / "ws")
    return tmp_path / "ws"


@pytest.fixture(autouse=True)
def public_names(monkeypatch):
    """Test hosts are fictional: every name resolves to a public address unless a test says otherwise."""
    monkeypatch.setattr(revalidate, "_resolve", lambda host: ["93.184.216.34"])


def _job(ws, company="Revalco", title="VP Engineering", location="Remote - US", url="https://boards.example/job/1", source="ats", source_id="r:1"):
    job_dir, _ = store.upsert_job(ws, Posting(company, title, url, source, source_id, location), TODAY)
    return job_dir.name


class _Response:
    def __init__(self, url, status=200):
        self._url, self.status = url, status

    def geturl(self):
        return self._url

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False


def _opener(result):
    def opener(request, timeout=0):
        if isinstance(result, Exception):
            raise result
        return result(request.full_url) if callable(result) else result
    return opener


def _gone(code):
    return urllib.error.HTTPError("https://boards.example/job/1", code, "x", None, io.BytesIO())


def _redirect(location, code=302):
    return urllib.error.HTTPError("https://boards.example/job/1", code, "x", {"Location": location}, io.BytesIO())


def _row(ws, job, opener):
    rows = revalidate.check(ws, opener=opener)
    return next(row for row in rows if row["id"] == job)


def test_a_reachable_posting_that_fits_is_ok(ws):
    job = _job(ws)
    row = _row(ws, job, _opener(lambda url: _Response(url)))
    assert row["posting"] == "reachable" and row["filters"] == "fits"


@pytest.mark.parametrize("code", [404, 410])
def test_a_missing_page_is_gone(ws, code):
    job = _job(ws)
    assert _row(ws, job, _opener(_gone(code)))["posting"] == "gone"


def test_a_redirect_to_the_boards_error_page_is_gone(ws):
    job = _job(ws)
    assert _row(ws, job, _opener(lambda url: _Response("https://boards.example/acme?error=true")))["posting"] == "gone"


def test_a_network_failure_is_unknown_never_gone(ws):
    job = _job(ws)
    assert _row(ws, job, _opener(urllib.error.URLError("down")))["posting"] == "unknown"


def test_a_server_error_or_a_refusal_is_unknown(ws):
    job = _job(ws)
    assert _row(ws, job, _opener(_gone(403)))["posting"] == "unknown"


def test_linkedin_is_never_fetched(ws):
    job = _job(ws, url="https://www.linkedin.com/jobs/view/1/", source="linkedin-alert", source_id="linkedin:1")
    def opener(request, timeout=0):
        raise AssertionError("LinkedIn must not be fetched")
    assert _row(ws, job, opener)["posting"] == "not-checked"


@pytest.mark.parametrize("url", [
    "http://127.0.0.1/x", "http://localhost/x", "http://10.0.0.1/x", "http://169.254.169.254/latest", "file:///etc/passwd",
    "http://2130706433/", "http://0177.0.0.1/", "http://0x7f.1/", "http://127.1/", "http://localhost./", "http://foo.localhost./",
    "http://metadata.google.internal./", "http://[64:ff9b::7f00:1]/", "http://[::1/",
])
def test_a_local_or_private_address_is_never_fetched(ws, url):
    job = _job(ws, url="https://boards.example/job/1")
    assert revalidate.check_url(url, _opener(AssertionError("must not fetch"))) == "not-checked"
    assert job


@pytest.mark.parametrize(("title", "location", "word"), [("Staff Barista", "Remote - US", "outside-filters"), ("VP Engineering", "Berlin, Germany", "outside-filters")])
def test_a_job_outside_the_filters_says_so(ws, title, location, word):
    job = _job(ws, title=title, location=location)
    assert _row(ws, job, _opener(lambda url: _Response(url)))["filters"] == word


def test_closed_jobs_are_left_out(ws):
    job = _job(ws)
    store.set_status(ws, job, "skip", TODAY)
    assert all(row["id"] != job for row in revalidate.check(ws, opener=_opener(lambda url: _Response(url))))


def test_it_writes_nothing(ws):
    job = _job(ws)
    path = store.resolve_job(ws, job) / "job.md"
    before = path.read_bytes()
    revalidate.check(ws, opener=_opener(_gone(404)))
    assert path.read_bytes() == before


def test_the_command_prints_json_and_exits_1_on_a_finding(ws, capsys, monkeypatch):
    job = _job(ws)
    monkeypatch.setattr(revalidate, "_default_opener", _opener(_gone(404)))
    assert cli.main(["--root", str(ws), "revalidate", "--json"]) == 1
    rows = json.loads(capsys.readouterr().out)
    assert next(row for row in rows if row["id"] == job)["posting"] == "gone"


def test_no_row_carries_pay(ws):
    job = _job(ws)
    row = _row(ws, job, _opener(lambda url: _Response(url)))
    assert set(row) == {"id", "posting", "filters"}


@pytest.mark.parametrize("target", ["http://127.0.0.1:4827/", "http://169.254.169.254/latest", "https://www.linkedin.com/jobs/view/1/", "ftp://boards.example/x"])
def test_a_redirect_to_a_private_address_or_linkedin_is_not_followed(target):
    calls = []
    def opener(request, timeout=0):
        calls.append(request.full_url)
        raise _redirect(target)
    assert revalidate.check_url("https://boards.example/job/1", opener) == "unknown"
    assert calls == ["https://boards.example/job/1"]


def test_a_redirect_to_a_public_page_is_followed():
    def opener(request, timeout=0):
        if request.full_url.endswith("/1"):
            raise _redirect("/job/2")
        return _Response(request.full_url)
    assert revalidate.check_url("https://boards.example/job/1", opener) == "reachable"


def test_a_redirect_loop_ends_as_unknown():
    assert revalidate.check_url("https://boards.example/job/1", _opener(_redirect("/job/1"))) == "unknown"


def test_a_name_that_resolves_to_a_private_address_is_not_fetched(monkeypatch):
    monkeypatch.setattr(revalidate, "_resolve", lambda host: ["93.184.216.34", "127.0.0.1"])
    assert revalidate.check_url("https://localtest.example/x", _opener(AssertionError("must not fetch"))) == "not-checked"


def test_a_name_that_does_not_resolve_is_not_fetched(monkeypatch):
    def fail(host):
        raise OSError("no such host")
    monkeypatch.setattr(revalidate, "_resolve", fail)
    assert revalidate.check_url("https://nowhere.example/x", _opener(AssertionError("must not fetch"))) == "not-checked"


def test_the_error_word_must_be_the_query_parameter():
    assert revalidate.check_url("https://boards.example/job/1", _opener(lambda url: _Response("https://boards.example/a?terror=true"))) == "reachable"


def test_a_working_address_outweighs_a_dead_apply_link(ws):
    job = _job(ws)
    store.update_fields(ws, job, {"apply_url": "https://boards.example/dead"}, TODAY)
    def opener(request, timeout=0):
        if request.full_url.endswith("/dead"):
            raise _gone(404)
        return _Response(request.full_url)
    assert _row(ws, job, opener)["posting"] == "reachable"


def test_a_slow_sweep_answers_with_unknown_rather_than_hanging(ws):
    job = _job(ws)
    def slow(request, timeout=0):
        time.sleep(0.5)
        return _Response(request.full_url)
    rows = revalidate.check(ws, opener=slow, deadline_seconds=0.05)
    assert next(row for row in rows if row["id"] == job)["posting"] == "unknown"


def test_one_job_can_be_checked_alone(ws):
    job = _job(ws)
    assert [row["id"] for row in revalidate.check(ws, job=job, fetch=False)] == [job]


def test_the_process_exits_at_the_deadline_with_a_worker_still_stuck(ws):
    """The deadline must bound the process, not only `check`: the manager reads the output when the process ends."""
    job = _job(ws)
    script = (
        "import sys, time\n"
        "from pathlib import Path\n"
        "from jobfinder import revalidate\n"
        "revalidate._resolve = lambda host: ['93.184.216.34']\n"
        "def stuck(request, timeout=0):\n"
        "    time.sleep(30)\n"
        "rows = revalidate.check(Path(sys.argv[1]), opener=stuck, deadline_seconds=0.2)\n"
        "print(len(rows))\n"
    )
    started = time.monotonic()
    done = subprocess.run([sys.executable, "-c", script, str(ws)], capture_output=True, text=True, timeout=25)
    assert done.returncode == 0, done.stderr
    assert time.monotonic() - started < 15
    assert job


def test_a_redirect_chain_stops_at_the_deadline():
    def opener(request, timeout=0):
        raise _redirect("/next")
    assert revalidate.check_url("https://boards.example/a", opener, deadline=time.monotonic() - 1) == "unknown"


def test_a_name_is_looked_up_once_per_address(monkeypatch, ws):
    job = _job(ws)
    calls = []
    monkeypatch.setattr(revalidate, "_resolve", lambda host: calls.append(host) or ["93.184.216.34"])
    _row(ws, job, _opener(lambda url: _Response(url)))
    assert len(calls) <= len(revalidate.check(ws, fetch=False))


def test_a_job_id_that_does_not_exist_is_refused(ws, capsys):
    _job(ws)
    assert cli.main(["--root", str(ws), "revalidate", "--job", "2026-01-01-nope"]) == 2
    assert "no job with the id" in capsys.readouterr().err


def test_a_named_job_is_checked_whatever_its_status(ws):
    job = _job(ws)
    store.set_status(ws, job, "skip", TODAY)
    assert [row["id"] for row in revalidate.check(ws, job=job, fetch=False)] == [job]
