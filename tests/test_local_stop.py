"""`jf local --stop`: stops only something that answers as the manager, and never cancels a headless run by surprise."""
import http.server
import json
import signal
import stat
import threading
from types import SimpleNamespace

import pytest

from jobfinder import cli, local

PORT = 4827
LISTENER = 4242


class Fake:
    """A manager on the port: `signal` records what was sent, and a SIGTERM frees the port unless `stubborn`."""

    def __init__(self, *, answers=True, free=False, pids=(LISTENER,), stubborn=False):
        self.answers, self.free, self.pids, self.stubborn = answers, free, list(pids), stubborn
        self.sent = []

    def signal(self, pid, sig):
        self.sent.append((pid, sig))
        if not self.stubborn:
            self.answers, self.free = False, True

    def stop(self, port=PORT):
        return local.stop(port, answers=lambda p: self.answers, port_check=lambda p: self.free, listeners=lambda p: self.pids,
                          send_signal=self.signal, timeout=0.05)


@pytest.fixture(autouse=True)
def config(tmp_path, monkeypatch):
    monkeypatch.setenv("JF_CONFIG_DIR", str(tmp_path))
    return tmp_path


def active_run(config, server_pid):
    runs = config / "jf-local" / "runs"
    runs.mkdir(parents=True)
    (runs / "active.pid").write_text(json.dumps({"kind": "tailor", "server_pid": server_pid}))


def test_a_running_manager_gets_one_sigterm_and_the_command_reports_it(capsys):
    fake = Fake()
    assert fake.stop() == 0
    assert fake.sent == [(LISTENER, signal.SIGTERM)]
    assert "stopped" in capsys.readouterr().out


def test_nothing_running_exits_1_and_signals_nothing(capsys):
    fake = Fake(answers=False, free=True)
    assert fake.stop() == 1
    assert fake.sent == [] and "no local manager" in capsys.readouterr().out


def test_a_foreign_process_on_the_port_is_never_signalled(capsys):
    fake = Fake(answers=False, free=False)
    assert fake.stop() == 2
    assert fake.sent == [] and "not stopping it" in capsys.readouterr().err


def test_no_listener_found_is_an_error(capsys):
    fake = Fake(pids=())
    assert fake.stop() == 2
    assert fake.sent == []


def test_an_active_run_of_this_server_refuses_the_stop(config, capsys):
    active_run(config, LISTENER)
    fake = Fake()
    assert fake.stop() == 2
    assert fake.sent == [] and "run" in capsys.readouterr().err


def test_a_stale_run_file_from_another_server_does_not_block_the_stop(config):
    active_run(config, LISTENER + 1)
    fake = Fake()
    assert fake.stop() == 0
    assert fake.sent == [(LISTENER, signal.SIGTERM)]


def test_an_unreadable_run_file_refuses_the_stop(config, capsys):
    runs = config / "jf-local" / "runs"
    runs.mkdir(parents=True)
    (runs / "active.pid").write_text("{not json")
    fake = Fake()
    assert fake.stop() == 2
    assert fake.sent == []


def test_a_manager_that_will_not_stop_is_reported(capsys):
    fake = Fake(stubborn=True)
    assert fake.stop() == 2
    assert fake.sent == [(LISTENER, signal.SIGTERM)] and "did not stop" in capsys.readouterr().err


def test_a_signal_the_system_refuses_is_reported(capsys):
    fake = Fake()

    def refused(pid, sig):
        raise PermissionError("no")

    result = local.stop(PORT, answers=lambda p: True, port_check=lambda p: False, listeners=lambda p: [LISTENER], send_signal=refused, timeout=0.05)
    assert result == 2 and fake.sent == []


def test_a_listener_that_exits_first_counts_as_stopped():
    def gone(pid, sig):
        raise ProcessLookupError

    answers = iter([True, False])
    assert local.stop(PORT, answers=lambda p: next(answers, False), port_check=lambda p: True, listeners=lambda p: [LISTENER], send_signal=gone, timeout=0.05) == 0


def test_listener_lookup_without_lsof_is_an_error_not_a_crash(monkeypatch, capsys):
    def missing(*a, **k):
        raise FileNotFoundError("lsof")

    monkeypatch.setattr(local.subprocess, "run", missing)
    assert local.stop(PORT, answers=lambda p: True, port_check=lambda p: False, send_signal=lambda p, s: None, timeout=0.05) == 2


@pytest.mark.parametrize("flags", [["--rebuild"], ["--rotate-token"], ["--no-branch"], ["--no-open"], ["--ui-token", "x" * 30]])
def test_stop_refuses_flags_that_only_make_sense_for_a_start(flags, capsys, monkeypatch):
    monkeypatch.setattr(local, "stop", lambda port: pytest.fail("must not stop"))
    assert cli.main(["local", "--stop", *flags]) == 2
    assert "--stop" in capsys.readouterr().err


def test_the_command_passes_the_port_through(monkeypatch):
    seen = []
    monkeypatch.setattr(local, "stop", lambda port: seen.append(port) or 0)
    assert cli.main(["local", "--agent", "--stop", "--port", "4999"]) == 0
    assert seen == [4999]


def test_a_start_without_the_flag_never_stops(monkeypatch):
    monkeypatch.setattr(local, "stop", lambda port: pytest.fail("must not stop"))
    monkeypatch.setattr(local, "launch", lambda root, args: 0)
    assert local.cmd_local(None, SimpleNamespace(port=PORT, stop=False)) == 0


@pytest.mark.parametrize("code", [0, 143, -15])
def test_a_manager_stopped_on_purpose_is_not_an_error(code, capsys):
    assert local._finished(code) == 0
    assert capsys.readouterr().err == ""


def test_a_manager_that_crashed_is_still_an_error(capsys):
    assert local._finished(1) == 2
    assert "exited with code 1" in capsys.readouterr().err


def test_more_than_one_listener_is_refused_and_nothing_is_signalled(capsys):
    fake = Fake(pids=(LISTENER, LISTENER + 1))
    assert fake.stop() == 2
    assert fake.sent == []


@pytest.mark.parametrize("body", [{}, {"server_pid": None}, {"server_pid": str(LISTENER)}, []])
def test_a_run_marker_of_the_wrong_shape_refuses_the_stop(config, body):
    runs = config / "jf-local" / "runs"
    runs.mkdir(parents=True)
    (runs / "active.pid").write_text(json.dumps(body))
    fake = Fake()
    assert fake.stop() == 2
    assert fake.sent == []


class HealthServer:
    """A real listener on loopback that answers /api/health with the shape the manager uses."""

    def __init__(self, ident):
        body = json.dumps({"ok": True, "id": ident}).encode()

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200)
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


def test_a_process_imitating_the_health_answer_is_never_signalled(capsys):
    server = HealthServer("a" * 16)
    sent = []
    try:
        result = local.stop(server.port, listeners=lambda p: [LISTENER], send_signal=lambda pid, sig: sent.append(pid), timeout=0.05)
    finally:
        server.close()
    assert result == 2 and sent == []
    assert "not stopping it" in capsys.readouterr().err


def test_the_manager_this_launcher_recorded_is_recognised(config):
    server = HealthServer("b" * 16)
    local.record_launched_id(server.port, "b" * 16)
    sent = []

    def term(pid, sig):
        sent.append(pid)
        server.close()

    assert local.stop(server.port, listeners=lambda p: [LISTENER], send_signal=term, timeout=2) == 0
    assert sent == [LISTENER]


def test_a_recorded_id_is_readable_only_by_the_owner(config):
    local.record_launched_id(PORT, "c" * 16)
    path = local.launched_id_path(PORT)
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    local.forget_launched_id(PORT)
    assert not path.exists()

