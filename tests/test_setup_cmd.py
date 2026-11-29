"""`jf setup check|install`: a read-only prerequisite probe and the one-time dependency install (no network, no real tools)."""
import json
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

from jobfinder import cli, setup_cmd


def probe(tmp_path, tools=None, node="v24.15.0", chrome="/Applications/Chrome", port="free", modules=True, ext_modules=False):
    tools = {"uv", "node", "npm", "git", "python3", "claude"} if tools is None else tools
    (tmp_path / "local").mkdir(exist_ok=True)
    (tmp_path / "extension").mkdir(exist_ok=True)
    if modules:
        (tmp_path / "local" / "node_modules").mkdir(exist_ok=True)
    if ext_modules:
        (tmp_path / "extension" / "node_modules").mkdir(exist_ok=True)

    def find_chrome():
        if chrome is None:
            raise setup_cmd.ChromeNotFound("no chrome")
        return chrome

    return setup_cmd.run_checks(
        which=lambda name: f"/usr/bin/{name}" if name in tools else None,
        node_version=lambda: node, find_chrome=find_chrome, port_state=lambda _port: port,
        repo=tmp_path, port=4827,
    )


def by_name(checks):
    return {c.name: c for c in checks}


def test_everything_present_has_no_failure(tmp_path):
    checks = by_name(probe(tmp_path))
    assert {c.status for c in checks.values()} <= {"ok", "warn"}
    assert checks["uv"].status == checks["node"].status == checks["local dependencies"].status == "ok"
    assert checks["extension dependencies"].status == "warn"  # tests only


@pytest.mark.parametrize("missing", ["uv", "node", "npm", "git"])
def test_a_missing_required_tool_fails_and_names_the_fix(tmp_path, missing):
    check = by_name(probe(tmp_path, tools={"uv", "node", "npm", "git", "python3", "claude"} - {missing}))[missing]
    assert check.status == "fail" and check.fix


@pytest.mark.parametrize("missing", ["claude", "python3"])
def test_a_missing_optional_tool_only_warns(tmp_path, missing):
    check = by_name(probe(tmp_path, tools={"uv", "node", "npm", "git", "python3", "claude"} - {missing}))[missing]
    assert check.status == "warn"


def test_missing_local_dependencies_fail_with_the_install_command(tmp_path):
    check = by_name(probe(tmp_path, modules=False))["local dependencies"]
    assert check.status == "fail" and "jf setup install" in check.fix


@pytest.mark.parametrize("version,status", [("v24.15.0", "ok"), ("v24.16.1", "ok"), ("v22.22.2", "ok"), ("v22.22.1", "warn"),
                                            ("v20.11.0", "warn"), ("v24.14.9", "warn"), ("garbage", "warn")])
def test_node_version_policy(tmp_path, version, status):
    assert by_name(probe(tmp_path, node=version))["node"].status == status


def test_missing_chrome_warns_because_only_pdf_and_the_extension_need_it(tmp_path):
    check = by_name(probe(tmp_path, chrome=None))["chrome"]
    assert check.status == "warn" and "JF_CHROME" in check.fix


@pytest.mark.parametrize("state,status", [("free", "ok"), ("manager", "ok"), ("busy", "warn")])
def test_port_states(tmp_path, state, status):
    check = by_name(probe(tmp_path, port=state))["port 4827"]
    assert check.status == status


def test_running_manager_is_reported_so_nobody_starts_a_second(tmp_path):
    assert "already running" in by_name(probe(tmp_path, port="manager"))["port 4827"].detail


def run_main(argv, capsys, **patches):
    code = cli.main(argv)
    return code, capsys.readouterr()


def test_check_exits_1_when_something_required_is_missing(tmp_path, capsys, monkeypatch):
    monkeypatch.setattr(setup_cmd, "run_checks", lambda **kw: [setup_cmd.Check("uv", "fail", "not found", "install uv")])
    code, out = run_main(["setup", "check"], capsys)
    assert code == 1
    assert "fail" in out.out and "install uv" in out.out


def test_check_exits_0_with_only_warnings(tmp_path, capsys, monkeypatch):
    monkeypatch.setattr(setup_cmd, "run_checks", lambda **kw: [setup_cmd.Check("chrome", "warn", "not found", "set JF_CHROME")])
    assert run_main(["setup", "check"], capsys)[0] == 0


def test_check_json_is_one_object(tmp_path, capsys, monkeypatch):
    monkeypatch.setattr(setup_cmd, "run_checks", lambda **kw: [setup_cmd.Check("uv", "ok", "/usr/bin/uv", "")])
    code, out = run_main(["setup", "check", "--json"], capsys)
    data = json.loads(out.out)
    assert code == 0 and data == {"ok": True, "checks": [{"name": "uv", "status": "ok", "detail": "/usr/bin/uv", "fix": ""}]}


def test_check_rejects_an_unknown_argument(capsys):
    with pytest.raises(SystemExit) as exc:
        cli.main(["setup", "check", "--bogus"])
    assert exc.value.code == 2
    err = capsys.readouterr().err
    assert "unrecognized arguments: --bogus" in err


class Recorder:
    def __init__(self, fail_at=None):
        self.calls, self.fail_at = [], fail_at

    def __call__(self, argv, cwd):
        self.calls.append((list(argv), Path(cwd)))
        return 1 if self.fail_at == len(self.calls) else 0


def test_install_runs_uv_sync_then_a_clean_npm_install_of_local(capsys):
    rec = Recorder()
    assert setup_cmd.install(rec, with_tests=False) == 0
    assert [argv for argv, _ in rec.calls] == [["uv", "sync"], ["npm", "--prefix", "local", "ci"]]
    assert all(cwd == setup_cmd.PACKAGE_ROOT for _, cwd in rec.calls)
    out = capsys.readouterr().out
    assert "+ uv sync" in out and "+ npm --prefix local ci" in out


def test_install_never_uses_npm_install(capsys):
    rec = Recorder()
    setup_cmd.install(rec, with_tests=True)
    flat = [a for argv, _ in rec.calls for a in argv]
    assert "install" not in flat
    assert [argv for argv, _ in rec.calls][2:] == [["npm", "--prefix", "extension", "ci"], ["npm", "--prefix", "site", "ci"]]


def test_install_stops_at_the_first_failure_and_exits_2(capsys):
    rec = Recorder(fail_at=1)
    assert setup_cmd.install(rec, with_tests=False) == 2
    assert len(rec.calls) == 1
    assert "uv sync" in capsys.readouterr().err


@pytest.mark.parametrize("port", ["0", "70000", "-1"])
def test_check_refuses_an_invalid_port_with_exit_2_and_a_plain_message(capsys, port):
    assert cli.main(["setup", "check", "--port", port]) == 2
    assert "invalid port" in capsys.readouterr().err


@pytest.mark.parametrize("version,status", [("v25.1.0", "warn"), ("v26.0.0", "ok"), ("v27.2.1", "ok"), ("v20.9.0", "warn"),
                                            ("v20.8.9", "fail"), ("v18.19.0", "fail")])
def test_node_engines_policy_from_next_and_jsdom(tmp_path, version, status):
    assert by_name(probe(tmp_path, node=version))["node"].status == status


def test_a_lockfile_newer_than_the_install_warns_that_the_modules_are_stale(tmp_path):
    import os
    probe(tmp_path)  # creates local/node_modules
    lock, installed = tmp_path / "local" / "package-lock.json", tmp_path / "local" / "node_modules" / ".package-lock.json"
    installed.write_text("{}")
    lock.write_text("{}")
    os.utime(installed, (1_000, 1_000))
    os.utime(lock, (2_000, 2_000))
    check = by_name(probe(tmp_path))["local dependencies"]
    assert check.status == "warn" and "stale" in check.detail and "jf setup install" in check.fix
    os.utime(lock, (500, 500))
    assert by_name(probe(tmp_path))["local dependencies"].status == "ok"


def test_install_refuses_while_the_manager_is_running(capsys):
    rec = Recorder()
    assert setup_cmd.install(rec, with_tests=False, port_state=lambda port: "manager") == 2
    assert rec.calls == [] and "stop it first" in capsys.readouterr().err
