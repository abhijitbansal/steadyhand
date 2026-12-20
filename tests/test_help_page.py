"""`jf help open`: opens the manager's Help page when this launcher's manager answers, and never carries a token."""
import pytest

from jobfinder import cli, help_page, local

PORT = 4827


def run(*, answers=True, opened=True):
    urls = []

    def opener(url):
        urls.append(url)
        return opened

    return help_page.open_help(PORT, answers=lambda port: answers, opener=opener), urls


def test_opens_the_help_page_with_no_token_in_the_address(capsys):
    code, urls = run()
    assert code == 0 and urls == [f"http://127.0.0.1:{PORT}/help"]
    assert urls[0] in capsys.readouterr().out


def test_the_command_uses_the_recorded_manager_check_and_the_quiet_opener(monkeypatch, capsys):
    asked, opened = [], []
    monkeypatch.setattr(local, "answers_as_launched", lambda port: asked.append(port) or True)
    monkeypatch.setattr(local, "open_quietly", lambda url: opened.append(url) or True)
    assert cli.main(["help", "open"]) == 0
    assert asked == [PORT] and opened == [f"http://127.0.0.1:{PORT}/help"]


def test_no_manager_says_how_to_reach_one_on_another_port(capsys):
    run(answers=False)
    assert "--port" in capsys.readouterr().out


def test_no_manager_opens_nothing_and_says_to_type_jf_local(capsys):
    code, urls = run(answers=False)
    assert code == 1 and urls == []
    assert "/jf-local" in capsys.readouterr().out


def test_an_opener_that_fails_reports_the_address_and_exits_2(capsys):
    code, urls = run(opened=False)
    assert code == 2 and len(urls) == 1
    assert urls[0] in capsys.readouterr().err


def test_command_rejects_a_bad_port_with_exit_2(capsys):
    assert cli.main(["help", "open", "--port", "70000"]) == 2
    assert "port" in capsys.readouterr().err


def test_bare_help_prints_an_overview_and_exits_0(capsys):
    assert cli.main(["help"]) == 0
    out = capsys.readouterr().out
    assert "jf skills list" in out and "/jf-start" in out and "jf --help" in out and "jf help open" in out


def test_the_top_level_help_names_steadyhand(capsys):
    with pytest.raises(SystemExit):
        cli.main(["--help"])
    out = capsys.readouterr().out
    assert "Steadyhand" in out and "Job search tracker tooling" not in out


def test_command_rejects_an_unknown_argument(capsys):
    with pytest.raises(SystemExit):
        cli.main(["help", "open", "--nope"])
    assert "--nope" in capsys.readouterr().err
