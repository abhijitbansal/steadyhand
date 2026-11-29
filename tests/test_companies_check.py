"""`jf companies check`: probe each research/companies.yaml board and say valid, invalid or unknown (phase 2 Task 7, spec 6.3)."""
import io
import json
import urllib.error

import pytest

from jobfinder import cli, companies_cmd

ROWS = """- {name: Valid Co, slug: valid-co, tier: 1, ats: greenhouse, token: validco}
- {name: Gone Co, slug: gone-co, tier: 2, ats: lever, token: goneco}
- {name: Manual Co, slug: manual-co, tier: 3, ats: null, token: null}
- {name: Offline Co, slug: offline-co, tier: 2, ats: ashby, token: offlineco}
"""
GREENHOUSE = {"jobs": [{"id": i, "title": f"Role {i}", "absolute_url": f"https://x/{i}", "location": {"name": "Remote"}} for i in range(3)]}


def fake_fetch(url):
    if "validco" in url:
        return GREENHOUSE
    if "goneco" in url:
        raise urllib.error.HTTPError(url, 404, "Not Found", {}, io.BytesIO(b""))
    if "offlineco" in url:
        raise urllib.error.URLError("no network")
    raise AssertionError(f"unexpected fetch {url}")


@pytest.fixture
def ws(tmp_path):
    (tmp_path / "research").mkdir()
    (tmp_path / "research" / "companies.yaml").write_text(ROWS)
    return tmp_path


def test_check_classifies_each_row(ws):
    rows = {row["name"]: row for row in companies_cmd.check(ws, fetch=fake_fetch)}
    assert rows["Valid Co"]["status"] == "valid" and rows["Valid Co"]["postings"] == 3
    assert rows["Gone Co"]["status"] == "invalid" and rows["Gone Co"]["postings"] is None
    assert rows["Manual Co"]["status"] == "unknown"
    assert rows["Offline Co"]["status"] == "unknown"


def test_a_parse_error_is_invalid(ws):
    rows = {row["name"]: row for row in companies_cmd.check(ws, fetch=lambda url: ["not", "a", "board"] if "validco" in url else fake_fetch(url))}
    assert rows["Valid Co"]["status"] == "invalid"


def test_a_server_error_is_unknown_not_invalid(ws):
    def flaky(url):
        if "validco" in url:
            raise urllib.error.HTTPError(url, 503, "Unavailable", {}, io.BytesIO(b""))
        return fake_fetch(url)

    assert {row["name"]: row["status"] for row in companies_cmd.check(ws, fetch=flaky)}["Valid Co"] == "unknown"


def test_cli_exit_1_on_any_invalid_and_json_shape(ws, monkeypatch, capsys):
    monkeypatch.setattr(companies_cmd, "DEFAULT_FETCH", fake_fetch)
    assert cli.main(["--root", str(ws), "companies", "check", "--json"]) == 1
    rows = json.loads(capsys.readouterr().out)
    assert {row["status"] for row in rows} == {"valid", "invalid", "unknown"}
    assert set(rows[0]) == {"name", "ats", "status", "postings"}


def test_cli_exit_0_when_nothing_is_invalid(ws, monkeypatch, capsys):
    (ws / "research" / "companies.yaml").write_text("- {name: Valid Co, slug: valid-co, tier: 1, ats: greenhouse, token: validco}\n")
    monkeypatch.setattr(companies_cmd, "DEFAULT_FETCH", fake_fetch)
    assert cli.main(["--root", str(ws), "companies", "check"]) == 0
    assert "Valid Co" in capsys.readouterr().out


def test_cli_exit_2_when_the_file_is_unreadable(tmp_path, capsys):
    assert cli.main(["--root", str(tmp_path), "companies", "check"]) == 2
