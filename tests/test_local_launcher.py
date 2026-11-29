"""`jf local`: pairing token, env contract, preflight, port check and launcher orchestration (no Node needed)."""
import hashlib
import http.server
import io
import json
import os
import threading
import time
import signal
import socket
import stat
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from jobfinder import cli, local

ENV_KEYS = {"JF_ROOT", "JF_PYTHON", "JF_LOCAL_PORT", "JF_LOCAL_UI_TOKEN", "JF_LOCAL_PAIR_TOKEN_FILE", "JF_LOCAL_REPO"}
UI_TOKEN = "ui-secret-token-for-tests"


@pytest.fixture
def config_dir(tmp_path, monkeypatch):
    """Keeps every token write inside tmp_path, never the real ~/.config."""
    cfg = tmp_path / "cfg"
    monkeypatch.setenv("JF_CONFIG_DIR", str(cfg))
    return cfg


def mode(path: Path) -> int:
    return stat.S_IMODE(path.stat().st_mode)


def test_pair_token_file_is_0600_and_stable(config_dir):
    token = local.ensure_pair_token()
    path = local.pair_token_path()
    assert path == config_dir / "jf-local" / "pair-token"
    assert path.read_text(encoding="utf-8").strip() == token
    assert len(token) >= 43
    assert mode(path) == 0o600
    assert mode(path.parent) == 0o700
    assert local.ensure_pair_token() == token


def test_pair_token_is_created_0600_even_under_a_permissive_umask(config_dir, monkeypatch):
    """Guards creation-time mode: a chmod after a default-mode write would leave a readable window."""
    seen = {}
    real_replace = os.replace

    def spy(src, dst):
        seen["mode"] = stat.S_IMODE(os.stat(src).st_mode)
        real_replace(src, dst)

    monkeypatch.setattr(local.os, "replace", spy)
    previous = os.umask(0)
    try:
        local.ensure_pair_token()
    finally:
        os.umask(previous)
    assert seen["mode"] == 0o600


def test_pair_token_repairs_loose_file_mode(config_dir):
    token = local.ensure_pair_token()
    path = local.pair_token_path()
    path.chmod(0o644)
    assert local.ensure_pair_token() == token
    assert mode(path) == 0o600


def test_rotate_changes_token(config_dir):
    first = local.ensure_pair_token()
    second = local.ensure_pair_token(rotate=True)
    assert second != first
    assert local.pair_token_path().read_text(encoding="utf-8").strip() == second
    assert mode(local.pair_token_path()) == 0o600
    assert local.ensure_pair_token() == second


@pytest.mark.parametrize("var", ["JF_CONFIG_DIR", "XDG_CONFIG_HOME"])
def test_pair_token_path_is_absolute_for_relative_env(tmp_path, monkeypatch, var):
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("JF_CONFIG_DIR", raising=False)
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setenv(var, "relcfg")
    path = local.pair_token_path()
    assert path.is_absolute()
    assert path == (tmp_path / "relcfg" / "jf-local" / "pair-token").resolve()


def test_launch_hands_child_the_path_the_token_was_written_to(tmp_path, monkeypatch, capsys):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("JF_CONFIG_DIR", "relcfg")
    h = Harness(tmp_path, built=True, start_outcome=0)
    assert h.go(tmp_path / "ws") == 0
    (child,) = h.starts
    handed = Path(child.env["JF_LOCAL_PAIR_TOKEN_FILE"])
    assert handed.is_absolute()
    assert handed.is_file()
    assert handed == (tmp_path / "relcfg" / "jf-local" / "pair-token").resolve()


def test_pair_token_path_falls_back_to_xdg_then_home(tmp_path, monkeypatch):
    monkeypatch.delenv("JF_CONFIG_DIR", raising=False)
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    assert local.pair_token_path() == tmp_path / "xdg" / "jf-local" / "pair-token"
    monkeypatch.delenv("XDG_CONFIG_HOME")
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path / "home"))
    assert local.pair_token_path() == tmp_path / "home" / ".config" / "jf-local" / "pair-token"


def test_build_env_has_every_key_and_loopback_only_port(tmp_path):
    token_file = tmp_path / "pair-token"
    env = local.build_env(tmp_path / "ws", 4827, UI_TOKEN, token_file)
    assert set(env) == ENV_KEYS
    assert env["JF_ROOT"] == str(tmp_path / "ws")
    assert env["JF_PYTHON"] == sys.executable
    assert env["JF_LOCAL_PORT"] == "4827"
    assert env["JF_LOCAL_UI_TOKEN"] == UI_TOKEN
    assert env["JF_LOCAL_PAIR_TOKEN_FILE"] == str(token_file)
    assert (Path(env["JF_LOCAL_REPO"]) / "jobfinder" / "local.py").is_file()
    assert all(isinstance(v, str) for v in env.values())
    for bad in (0, -1, 65536):
        with pytest.raises(ValueError):
            local.build_env(tmp_path, bad, UI_TOKEN, token_file)


def make_local_dir(tmp_path, modules=True, built=False):
    local_dir = tmp_path / "local"
    local_dir.mkdir()
    if modules:
        (local_dir / "node_modules").mkdir()
    if built:
        (local_dir / ".next").mkdir()
        (local_dir / ".next" / "BUILD_ID").write_text("test-build")
    return local_dir


def set_mtime(path: Path, seconds: float) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists():
        path.write_text("x")
    os.utime(path, (seconds, seconds))
    return path


BUILT_AT = 1_800_000_000


def test_build_is_stale_without_build_id(tmp_path):
    local_dir = make_local_dir(tmp_path)
    (local_dir / ".next").mkdir()
    assert local.build_is_stale(local_dir) is True


def test_build_is_fresh_when_every_source_is_older(tmp_path):
    local_dir = make_local_dir(tmp_path, built=True)
    set_mtime(local_dir / ".next" / "BUILD_ID", BUILT_AT)
    set_mtime(local_dir / "components" / "Panel.tsx", BUILT_AT - 60)
    set_mtime(tmp_path / "site" / "lib" / "rows.ts", BUILT_AT - 60)
    assert local.build_is_stale(local_dir) is False


@pytest.mark.parametrize("source", [
    "local/components/RunActivityPanel.tsx",
    "local/app/layout.tsx",
    "local/next.config.ts",
    "local/package.json",
    "site/components/mc/Block.tsx",
    "site/lib/rows.ts",
    "site/content/explainers.json",
    "local/node_modules/.package-lock.json",  # npm writes it on every install, so a fresh `npm ci` counts
])
def test_build_is_stale_when_a_source_is_newer(tmp_path, source):
    local_dir = make_local_dir(tmp_path, built=True)
    set_mtime(local_dir / ".next" / "BUILD_ID", BUILT_AT)
    set_mtime(tmp_path / source, BUILT_AT + 60)
    assert local.build_is_stale(local_dir) is True


@pytest.mark.parametrize("ignored", [
    "local/node_modules/next/dist/index.js",
    "local/.next/server/app.js",
    "local/tsconfig.tsbuildinfo",
    "site/node_modules/react/index.js",
    "site/app/page.tsx",
])
def test_build_ignores_outputs_dependencies_and_unshared_site_files(tmp_path, ignored):
    local_dir = make_local_dir(tmp_path, built=True)
    set_mtime(local_dir / ".next" / "BUILD_ID", BUILT_AT)
    set_mtime(tmp_path / ignored, BUILT_AT + 60)
    assert local.build_is_stale(local_dir) is False


def test_preflight_reports_missing_node_and_modules(tmp_path):
    local_dir = make_local_dir(tmp_path, modules=False)
    problems = local.preflight(local_dir, which=lambda name: None)
    text = "\n".join(problems)
    assert "node" in text and "npm" in text
    assert "run: npm --prefix local install" in text
    only_modules = local.preflight(local_dir, which=lambda name: "/usr/bin/" + name)
    assert only_modules and all("node_modules" in problem for problem in only_modules)


def test_preflight_clean_when_everything_present(tmp_path):
    local_dir = make_local_dir(tmp_path)
    assert local.preflight(local_dir, which=lambda name: "/usr/bin/" + name) == []


def test_preflight_reports_missing_local_app(tmp_path):
    problems = local.preflight(tmp_path / "nope", which=lambda name: "/usr/bin/" + name)
    assert problems and "local" in problems[0]


def test_port_busy_reports_clear_error():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as busy:
        busy.bind(("127.0.0.1", 0))
        busy.listen()
        port = busy.getsockname()[1]
        assert local.port_is_free(port) is False
    assert local.port_is_free(port) is True


# --- orchestration ---------------------------------------------------------------------------------

class FakeProc:
    _next_pid = 4000

    def __init__(self, argv, env, cwd, behavior, new_session):
        self.argv, self.env, self.cwd, self.new_session = argv, env, cwd, new_session
        FakeProc._next_pid += 1
        self.pid = FakeProc._next_pid
        self.returncode = None
        self.on_grace_wait = None
        self.terminated = False
        self.killed = False
        self._behavior = behavior

    def wait(self, timeout=None):
        if self.terminated and timeout is not None and self.on_grace_wait:
            hook, self.on_grace_wait = self.on_grace_wait, None
            hook()
        if self.terminated or self.killed or self.returncode is not None:
            return self.returncode
        outcome = self._behavior(self)
        if isinstance(outcome, BaseException):
            raise outcome
        if self.returncode is None:
            self.returncode = outcome
        return self.returncode

    def poll(self):
        return self.returncode

    def stop_by(self, sig):
        self.terminated = sig == signal.SIGTERM or self.terminated
        self.killed = sig == signal.SIGKILL or self.killed
        if self.returncode is None:
            self.returncode = -int(sig)


class Harness:
    def __init__(self, tmp_path, built=False, modules=True, start_outcome=0, build_outcome=0, port_free=True,
                 grace_hook=None):
        self.grace_hook = grace_hook
        self.port_checks = []
        self.local_dir = make_local_dir(tmp_path, modules=modules, built=built)
        self.procs = []
        self.opened = []
        self.start_outcome, self.build_outcome = start_outcome, build_outcome
        self.port_free = port_free
        self.killpg_calls = []

    def run(self, argv, env=None, cwd=None, start_new_session=False):
        is_build = argv[-1] == "build"
        outcome = self.build_outcome if is_build else self.start_outcome
        behavior = outcome if callable(outcome) else (lambda p: outcome)
        proc = FakeProc(argv, env, cwd, behavior, start_new_session)
        proc.on_grace_wait = self.grace_hook
        self.procs.append(proc)
        return proc

    def port_check(self, port):
        self.port_checks.append(port)
        free = self.port_free(len(self.port_checks)) if callable(self.port_free) else self.port_free
        return free

    def killpg(self, pid, sig):
        self.killpg_calls.append((pid, sig))
        for proc in self.procs:
            if proc.pid == pid:
                proc.stop_by(sig)

    def go(self, root, **overrides):
        args = SimpleNamespace(port=4827, ui_token=UI_TOKEN, no_open=False, rotate_token=False, rebuild=False)
        for key, value in overrides.items():
            setattr(args, key, value)
        return local.launch(
            root, args, run=self.run, open_browser=self.opened.append, which=lambda n: "/usr/bin/" + n,
            port_check=self.port_check, wait_ready=lambda port, proc, expected: True, local_dir=self.local_dir,
            killpg=self.killpg,
        )

    @property
    def builds(self):
        return [p for p in self.procs if p.argv[-1] == "build"]

    @property
    def starts(self):
        return [p for p in self.procs if p.argv[-1] == "start"]


def test_cmd_local_exits_2_on_preflight_problem(tmp_path, config_dir, monkeypatch, capsys):
    monkeypatch.setattr(local.shutil, "which", lambda name: None)
    code = cli.main(["--root", str(tmp_path), "local", "--no-open"])
    err = capsys.readouterr().err
    assert code == 2
    assert "run: npm --prefix local install" in err or "node" in err
    assert not (config_dir / "jf-local").exists()  # nothing written on a failed preflight


def test_launch_preflight_failure_exits_2_without_spawning(tmp_path, config_dir, capsys):
    h = Harness(tmp_path, modules=False)
    assert h.go(tmp_path) == 2
    assert h.procs == [] and h.opened == []
    assert "run: npm --prefix local install" in capsys.readouterr().err


def test_launch_port_busy_exits_2_without_spawning_or_token(tmp_path, config_dir, capsys):
    h = Harness(tmp_path, port_free=False)
    assert h.go(tmp_path, port=4999) == 2
    err = capsys.readouterr().err
    assert "4999" in err and "--port" in err
    assert h.procs == [] and h.opened == []
    assert not (config_dir / "jf-local").exists()


def test_launch_rejects_invalid_port(tmp_path, config_dir, capsys):
    h = Harness(tmp_path)
    assert h.go(tmp_path, port=70000) == 2
    assert h.procs == []


def test_launch_builds_only_when_next_dir_missing(tmp_path, config_dir):
    h = Harness(tmp_path, built=False)
    assert h.go(tmp_path) == 0
    assert [p.argv for p in h.builds] == [["npm", "--prefix", "local", "run", "build"]]


def test_launch_skips_build_when_next_dir_exists(tmp_path, config_dir):
    h = Harness(tmp_path, built=True)
    assert h.go(tmp_path) == 0
    assert h.builds == []


def test_launch_rebuilds_when_build_is_older_than_source(tmp_path, config_dir, capsys):
    h = Harness(tmp_path, built=True)
    set_mtime(h.local_dir / ".next" / "BUILD_ID", BUILT_AT)
    set_mtime(h.local_dir / "components" / "RunActivityPanel.tsx", BUILT_AT + 60)
    assert h.go(tmp_path) == 0
    assert [p.argv for p in h.builds] == [["npm", "--prefix", "local", "run", "build"]]
    assert "older than the source" in capsys.readouterr().err


def test_launch_rebuild_flag_forces_build(tmp_path, config_dir):
    h = Harness(tmp_path, built=True)
    assert h.go(tmp_path, rebuild=True) == 0
    assert len(h.builds) == 1


def test_launch_build_failure_exits_2_and_does_not_start(tmp_path, config_dir, capsys):
    h = Harness(tmp_path, built=False, build_outcome=1)
    assert h.go(tmp_path) == 2
    assert h.starts == []
    assert "build" in capsys.readouterr().err


def test_launch_starts_child_with_argv_list_env_and_prints_two_lines(tmp_path, config_dir, capsys):
    h = Harness(tmp_path, built=True, start_outcome=0)
    root = tmp_path / "ws"
    assert h.go(root) == 0
    (child,) = h.starts
    assert child.argv == ["npm", "--prefix", "local", "run", "start"]
    assert child.cwd == local.PACKAGE_ROOT
    assert ENV_KEYS <= set(child.env)
    assert child.env["JF_ROOT"] == str(root)
    assert child.env["JF_LOCAL_UI_TOKEN"] == UI_TOKEN
    assert child.env["JF_LOCAL_PORT"] == "4827"
    token = local.pair_token_path().read_text(encoding="utf-8").strip()
    assert child.env["JF_LOCAL_PAIR_TOKEN_FILE"] == str(local.pair_token_path())
    out = capsys.readouterr()
    assert f"Local manager: http://127.0.0.1:4827/?t={UI_TOKEN}" in out.out
    assert f"Extension pairing token (also at {local.pair_token_path()}): {token}" in out.out
    assert UI_TOKEN not in out.err and token not in out.err
    assert len(out.out.strip().splitlines()) == 2


def test_launch_opens_browser_unless_no_open(tmp_path, config_dir):
    h = Harness(tmp_path, built=True)
    h.go(tmp_path)
    assert h.opened == [f"http://127.0.0.1:4827/?t={UI_TOKEN}"]


def test_launch_no_open_skips_browser(tmp_path, config_dir):
    h = Harness(tmp_path, built=True)
    h.go(tmp_path, no_open=True)
    assert h.opened == []


def test_launch_generates_ui_token_when_not_given(tmp_path, config_dir, capsys):
    h = Harness(tmp_path, built=True)
    h.go(tmp_path, ui_token=None)
    (child,) = h.starts
    generated = child.env["JF_LOCAL_UI_TOKEN"]
    assert len(generated) >= 16
    assert f"/?t={generated}" in capsys.readouterr().out


def test_launch_rotate_token_changes_pair_token(tmp_path, config_dir):
    before = local.ensure_pair_token()
    h = Harness(tmp_path, built=True)
    h.go(tmp_path, rotate_token=True)
    assert local.pair_token_path().read_text(encoding="utf-8").strip() != before


def test_launch_children_run_in_their_own_session(tmp_path, config_dir):
    h = Harness(tmp_path, built=False)
    h.go(tmp_path)
    assert h.builds and h.starts
    assert all(p.new_session is True for p in h.procs)


def test_launch_ctrl_c_stops_the_whole_process_group(tmp_path, config_dir):
    h = Harness(tmp_path, built=True, start_outcome=KeyboardInterrupt())
    code = h.go(tmp_path)
    (child,) = h.starts
    assert code == 0
    assert (child.pid, signal.SIGTERM) in h.killpg_calls
    assert h.killpg_calls[-1] == (child.pid, signal.SIGKILL)  # sweep for stragglers after the grace period


@pytest.mark.parametrize("sig", [signal.SIGTERM, signal.SIGHUP])
def test_launch_stop_signals_take_the_ctrl_c_path(tmp_path, config_dir, sig):
    before = {s: signal.getsignal(s) for s in local.STOP_SIGNALS}

    def deliver(proc):
        if proc.terminated:
            return proc.returncode
        os.kill(os.getpid(), sig)  # handler raises KeyboardInterrupt, as for Ctrl-C
        return 0

    h = Harness(tmp_path, built=True, start_outcome=deliver)
    code = h.go(tmp_path)
    (child,) = h.starts
    assert code == 0
    assert (child.pid, signal.SIGTERM) in h.killpg_calls
    assert {s: signal.getsignal(s) for s in local.STOP_SIGNALS} == before


def test_launch_signal_during_build_stops_the_build_group(tmp_path, config_dir):
    h = Harness(tmp_path, built=False, build_outcome=KeyboardInterrupt())
    assert h.go(tmp_path) == 0
    (build,) = h.builds
    assert (build.pid, signal.SIGTERM) in h.killpg_calls
    assert h.starts == []


def test_launch_child_exit_0_is_exit_0(tmp_path, config_dir):
    h = Harness(tmp_path, built=True, start_outcome=0)
    assert h.go(tmp_path) == 0


@pytest.mark.parametrize("child_code", [1, 3, 130, -9])
def test_launch_child_failing_on_its_own_is_exit_2_without_secrets(tmp_path, config_dir, capsys, child_code):
    h = Harness(tmp_path, built=True, start_outcome=child_code)
    assert h.go(tmp_path) == 2
    err = capsys.readouterr().err
    assert str(child_code) in err
    assert UI_TOKEN not in err
    assert local.pair_token_path().read_text(encoding="utf-8").strip() not in err


class FlushSpy(io.StringIO):
    """Text that has been flushed so far, to prove the lines left the process buffer before the server wait."""

    def __init__(self):
        super().__init__()
        self.flushed = ""

    def flush(self):
        super().flush()
        self.flushed = self.getvalue()


def test_launch_flushes_the_two_lines_before_waiting_on_the_server(tmp_path, config_dir, monkeypatch):
    spy = FlushSpy()
    monkeypatch.setattr(sys, "stdout", spy)
    seen = {}

    def server(proc):
        seen["flushed"] = spy.flushed
        return 0

    h = Harness(tmp_path, built=True, start_outcome=server)
    h.go(tmp_path)
    assert "Local manager: http://127.0.0.1:4827/?t=" in seen["flushed"]
    assert "Extension pairing token (also at " in seen["flushed"]


def test_port_busy_on_wildcard_address_is_not_free():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as wildcard:
        wildcard.bind(("0.0.0.0", 0))
        wildcard.listen()
        port = wildcard.getsockname()[1]
        assert local.port_is_free(port) is False


def test_launch_wildcard_squatter_exits_2_without_spawning(tmp_path, config_dir, capsys):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as wildcard:
        wildcard.bind(("0.0.0.0", 0))
        wildcard.listen()
        port = wildcard.getsockname()[1]
        h = Harness(tmp_path, built=True)
        args = SimpleNamespace(port=port, ui_token=UI_TOKEN, no_open=False, rotate_token=False, rebuild=False)
        code = local.launch(tmp_path, args, run=h.run, open_browser=h.opened.append, which=lambda n: "/usr/bin/" + n,
                            local_dir=h.local_dir, killpg=h.killpg)  # real port_check
    assert code == 2
    assert h.procs == [] and h.opened == []
    assert str(port) in capsys.readouterr().err


class PollProc:
    """poll() answers from a script of return values, then keeps repeating the last one."""

    def __init__(self, *polls):
        self._polls = list(polls)

    def poll(self):
        return self._polls.pop(0) if len(self._polls) > 1 else self._polls[0]


class HealthServer:
    """A real loopback HTTP server answering /api/health with a fixed status and body."""

    def __init__(self, status=200, body=b""):
        outer = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                outer.paths.append(self.path)
                self.send_response(status)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        self.paths = []
        self.httpd = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


@pytest.fixture
def health_server():
    made = []

    def make(status=200, body=b""):
        server = HealthServer(status, body)
        made.append(server)
        return server

    yield make
    for server in made:
        server.close()


def health_body(token, ok=True):
    return json.dumps({"ok": ok, "id": local.health_id(token)}).encode()


def test_health_id_is_sha256_prefix_of_the_token():
    assert local.health_id(UI_TOKEN) == hashlib.sha256(UI_TOKEN.encode()).hexdigest()[:16]
    assert len(local.health_id(UI_TOKEN)) == 16


def test_wait_for_ready_true_when_the_right_id_is_served(health_server):
    server = health_server(200, health_body(UI_TOKEN))
    assert local.wait_for_ready(server.port, PollProc(None), local.health_id(UI_TOKEN), timeout=3) is True
    assert server.paths == ["/api/health"]


@pytest.mark.parametrize("status,body", [
    (200, json.dumps({"ok": True, "id": "0123456789abcdef"}).encode()),  # a foreign server with some other id
    (200, json.dumps({"ok": True}).encode()),  # no id
    (200, json.dumps({"ok": False, "id": local.health_id(UI_TOKEN)}).encode()),  # right id but ok is not true
    (200, b"<html>hello</html>"),  # not JSON
    (200, json.dumps(["ok"]).encode()),  # not an object
    (404, b""),
    (500, b""),
])
def test_wait_for_ready_false_for_a_foreign_listener_that_answers(health_server, status, body):
    server = health_server(status, body)
    assert local.wait_for_ready(server.port, PollProc(None), local.health_id(UI_TOKEN), timeout=0.3) is False


def test_wait_for_ready_false_for_a_listener_that_never_speaks_http(monkeypatch):
    monkeypatch.setattr(local, "HEALTH_TIMEOUT_SECONDS", 0.2)
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        sock.listen()
        port = sock.getsockname()[1]
        assert local.wait_for_ready(port, PollProc(None), local.health_id(UI_TOKEN), timeout=0.3) is False


def test_wait_for_ready_false_when_child_already_exited(health_server):
    server = health_server(200, health_body(UI_TOKEN))
    assert local.wait_for_ready(server.port, PollProc(1), local.health_id(UI_TOKEN), timeout=2) is False


def test_wait_for_ready_false_when_child_dies_right_after_a_good_answer(health_server):
    server = health_server(200, health_body(UI_TOKEN))
    assert local.wait_for_ready(server.port, PollProc(None, 1), local.health_id(UI_TOKEN), timeout=2) is False


def test_wait_for_ready_false_on_timeout_when_nothing_listens():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        free_port = sock.getsockname()[1]
    assert local.wait_for_ready(free_port, PollProc(None), local.health_id(UI_TOKEN), timeout=0.3) is False


def test_wait_for_ready_ignores_proxy_environment(health_server, monkeypatch):
    monkeypatch.setenv("http_proxy", "http://127.0.0.1:9")
    monkeypatch.setenv("HTTP_PROXY", "http://127.0.0.1:9")
    server = health_server(200, health_body(UI_TOKEN))
    assert local.wait_for_ready(server.port, PollProc(None), local.health_id(UI_TOKEN), timeout=3) is True


def test_launch_foreign_listener_that_binds_after_the_check_is_not_trusted(tmp_path, config_dir, health_server, capsys):
    """Child alive and something answering on the port, but with the wrong id: no URL, no browser, exit 2."""
    foreign = health_server(200, json.dumps({"ok": True, "id": "ffffffffffffffff"}).encode())
    h = Harness(tmp_path, built=True, start_outcome=0)
    args = SimpleNamespace(port=foreign.port, ui_token=UI_TOKEN, no_open=False, rotate_token=False, rebuild=False)
    code = local.launch(
        tmp_path, args, run=h.run, open_browser=h.opened.append, which=lambda n: "/usr/bin/" + n,
        port_check=lambda p: True, wait_ready=lambda port, proc, expected: local.wait_for_ready(
            port, PollProc(None), expected, timeout=0.3),
        local_dir=h.local_dir, killpg=h.killpg,
    )
    out = capsys.readouterr()
    assert code == 2
    assert h.opened == []
    assert "Local manager:" not in out.out and UI_TOKEN not in out.out + out.err
    assert "taken by another process" in out.err
    (child,) = h.starts
    assert (child.pid, signal.SIGTERM) in h.killpg_calls  # our child is stopped, not left running


def test_launch_rechecks_the_port_right_before_spawning_the_server(tmp_path, config_dir, capsys):
    h = Harness(tmp_path, built=False, port_free=lambda call: call == 1)  # free at preflight, taken after the build
    assert h.go(tmp_path) == 2
    assert len(h.port_checks) == 2
    assert len(h.builds) == 1 and h.starts == []
    assert "in use" in capsys.readouterr().err


def test_launch_passes_the_expected_health_id_to_the_readiness_probe(tmp_path, config_dir):
    seen = {}
    h = Harness(tmp_path, built=True)
    args = SimpleNamespace(port=4827, ui_token=UI_TOKEN, no_open=True, rotate_token=False, rebuild=False)

    def ready(port, proc, expected):
        seen["args"] = (port, expected)
        return True

    local.launch(tmp_path, args, run=h.run, open_browser=h.opened.append, which=lambda n: "/usr/bin/" + n,
                 port_check=lambda p: True, wait_ready=ready, local_dir=h.local_dir, killpg=h.killpg)
    assert seen["args"] == (4827, local.health_id(UI_TOKEN))


# --- port check on real sockets --------------------------------------------------------------------

@pytest.mark.parametrize("family,host", [(socket.AF_INET, "127.0.0.1"), (socket.AF_INET, "0.0.0.0"), (socket.AF_INET6, "::")])
def test_port_is_busy_for_any_listener_on_it(family, host):
    try:
        sock = socket.socket(family, socket.SOCK_STREAM)
        sock.bind((host, 0))
    except OSError:
        pytest.skip(f"no {host} on this host")
    with sock:
        sock.listen()
        assert local.port_is_free(sock.getsockname()[1]) is False


def test_port_in_time_wait_after_a_stop_is_free():
    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    # Like the real server (libuv sets SO_REUSEADDR on every listener). On Linux the TIME_WAIT entry inherits the
    # listener's SO_REUSEADDR, and a later bind conflicts with it unless BOTH sockets set the option, so without this
    # line the port is genuinely unbindable there (also for Next itself) and "busy" would be the right answer.
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server.bind(("127.0.0.1", 0))
    server.listen()
    port = server.getsockname()[1]
    client = socket.create_connection(("127.0.0.1", port))
    accepted, _ = server.accept()
    accepted.close()  # the server side closes first, which leaves TIME_WAIT on the port
    time.sleep(0.1)
    client.close()
    server.close()
    time.sleep(0.1)
    assert local.port_is_free(port) is True


# --- repeated stop signals and group sweep ---------------------------------------------------------

def test_second_stop_signal_during_cleanup_does_not_skip_the_kill_sweep(tmp_path, config_dir):
    def second_signal():
        os.kill(os.getpid(), signal.SIGTERM)  # must be dropped, not raised, while cleaning up
        os.kill(os.getpid(), signal.SIGINT)

    before = {s: signal.getsignal(s) for s in (signal.SIGINT, *local.STOP_SIGNALS)}
    h = Harness(tmp_path, built=True, start_outcome=KeyboardInterrupt(), grace_hook=second_signal)
    code = h.go(tmp_path)
    (child,) = h.starts
    assert code == 0
    assert h.killpg_calls[-1] == (child.pid, signal.SIGKILL)
    assert {s: signal.getsignal(s) for s in before} == before


@pytest.mark.parametrize("child_code", [0, 3])
def test_group_is_swept_when_the_server_exits_on_its_own(tmp_path, config_dir, child_code):
    h = Harness(tmp_path, built=True, start_outcome=child_code)
    h.go(tmp_path)
    (child,) = h.starts
    assert h.killpg_calls == [(child.pid, signal.SIGKILL)]  # stragglers die; no TERM needed for a dead leader


def test_group_is_swept_when_the_build_fails(tmp_path, config_dir):
    h = Harness(tmp_path, built=False, build_outcome=1)
    h.go(tmp_path)
    (build,) = h.builds
    assert h.killpg_calls == [(build.pid, signal.SIGKILL)]


def test_launch_child_dying_before_ready_exits_2(tmp_path, config_dir, capsys):
    h = Harness(tmp_path, built=True, start_outcome=1)
    args = SimpleNamespace(port=4827, ui_token=UI_TOKEN, no_open=False, rotate_token=False, rebuild=False)
    code = local.launch(
        tmp_path, args, run=h.run, open_browser=h.opened.append, which=lambda n: "/usr/bin/" + n,
        port_check=lambda p: True, wait_ready=lambda port, proc, expected: False, local_dir=h.local_dir, killpg=h.killpg,
    )
    assert code == 2
    assert h.opened == []
    assert UI_TOKEN not in capsys.readouterr().err


# ---- C2: a short --ui-token is a usage error that never echoes the token ----------------------

@pytest.mark.parametrize("token", ["short", "x" * 23, "", "secret-sh0rt-tok"])
def test_short_ui_token_is_refused_without_echoing_it(tmp_path, config_dir, capsys, token):
    h = Harness(tmp_path, built=True)
    assert h.go(tmp_path, ui_token=token) == 2
    captured = capsys.readouterr()
    assert "--ui-token" in captured.err and "24" in captured.err
    assert token == "" or token not in captured.out + captured.err
    assert h.starts == [], "nothing is started"


def test_a_ui_token_of_24_characters_is_accepted(tmp_path, config_dir):
    h = Harness(tmp_path, built=True)
    h.go(tmp_path, ui_token="x" * 24)
    assert len(h.starts) == 1


# ---- session branch wiring ------------------------------------------------------------------------

def branch_result(branch="jobs/2026-10-25-local", created=True, notes=("branch: created jobs/2026-10-25-local",)):
    return SimpleNamespace(branch=branch, created=created, notes=notes)


def test_launch_hands_the_branch_to_the_child_and_prints_notes_to_stderr(tmp_path, config_dir, capsys):
    h = Harness(tmp_path, built=True)
    calls = []

    def setup(root, today):
        calls.append(root)
        return branch_result()

    args = SimpleNamespace(port=4827, ui_token=UI_TOKEN, no_open=True, rotate_token=False, rebuild=False, no_branch=False)
    local.launch(tmp_path / "ws", args, run=h.run, open_browser=h.opened.append, which=lambda n: "/usr/bin/" + n,
                 port_check=h.port_check, wait_ready=lambda port, proc, expected: True, local_dir=h.local_dir,
                 killpg=h.killpg, branch_setup=setup)
    (child,) = h.starts
    assert calls == [tmp_path / "ws"]
    assert child.env["JF_LOCAL_BRANCH"] == "jobs/2026-10-25-local"
    out = capsys.readouterr()
    assert "branch: created jobs/2026-10-25-local" in out.err
    assert len(out.out.strip().splitlines()) == 2  # the two startup lines are unchanged


def test_launch_no_branch_flag_never_calls_the_brancher(tmp_path, config_dir):
    h = Harness(tmp_path, built=True)
    args = SimpleNamespace(port=4827, ui_token=UI_TOKEN, no_open=True, rotate_token=False, rebuild=False, no_branch=True)

    def boom(root, today):
        raise AssertionError("must not run")

    local.launch(tmp_path, args, run=h.run, open_browser=h.opened.append, which=lambda n: "/usr/bin/" + n,
                 port_check=h.port_check, wait_ready=lambda port, proc, expected: True, local_dir=h.local_dir,
                 killpg=h.killpg, branch_setup=boom)
    (child,) = h.starts
    assert "JF_LOCAL_BRANCH" not in child.env


def test_launch_drops_a_stale_branch_variable_from_the_parent_environment(tmp_path, config_dir, monkeypatch):
    monkeypatch.setenv("JF_LOCAL_BRANCH", "stale/branch")
    h = Harness(tmp_path, built=True)
    args = SimpleNamespace(port=4827, ui_token=UI_TOKEN, no_open=True, rotate_token=False, rebuild=False, no_branch=False)
    local.launch(tmp_path, args, run=h.run, open_browser=h.opened.append, which=lambda n: "/usr/bin/" + n,
                 port_check=h.port_check, wait_ready=lambda port, proc, expected: True, local_dir=h.local_dir,
                 killpg=h.killpg, branch_setup=lambda root, today: branch_result(None, False, ()))
    (child,) = h.starts
    assert "JF_LOCAL_BRANCH" not in child.env


@pytest.mark.parametrize("case", ["preflight", "port", "short-token"])
def test_a_refused_launch_leaves_git_alone(tmp_path, config_dir, case):
    h = Harness(tmp_path, built=True, modules=case != "preflight", port_free=case != "port")
    args = SimpleNamespace(port=4827, ui_token="x" * 5 if case == "short-token" else UI_TOKEN, no_open=True,
                           rotate_token=False, rebuild=False, no_branch=False)

    def boom(root, today):
        raise AssertionError("git must not be touched when the launch is refused")

    code = local.launch(tmp_path, args, run=h.run, open_browser=h.opened.append, which=lambda n: "/usr/bin/" + n,
                        port_check=h.port_check, wait_ready=lambda port, proc, expected: True, local_dir=h.local_dir,
                        killpg=h.killpg, branch_setup=boom)
    assert code == 2


def test_a_brancher_that_raises_does_not_stop_the_manager(tmp_path, config_dir, capsys):
    h = Harness(tmp_path, built=True)
    args = SimpleNamespace(port=4827, ui_token=UI_TOKEN, no_open=True, rotate_token=False, rebuild=False, no_branch=False)

    def broken(root, today):
        raise OSError("disk on fire")

    code = local.launch(tmp_path, args, run=h.run, open_browser=h.opened.append, which=lambda n: "/usr/bin/" + n,
                        port_check=h.port_check, wait_ready=lambda port, proc, expected: True, local_dir=h.local_dir,
                        killpg=h.killpg, branch_setup=broken)
    assert code == 0 and len(h.starts) == 1
    assert "session branch skipped" in capsys.readouterr().err


# --- agent mode: a coding agent runs the server in the background and reads its output, so neither secret may be printed ---

def _agent_args(**extra):
    return {"agent": True, "ui_token": None, **extra}


def test_agent_mode_prints_neither_the_sign_in_link_nor_the_pairing_token(tmp_path, config_dir, capsys):
    h = Harness(tmp_path, built=True)
    assert h.go(tmp_path, **_agent_args()) == 0
    (child,) = h.starts
    ui_token = child.env["JF_LOCAL_UI_TOKEN"]
    pair_token = local.pair_token_path().read_text(encoding="utf-8").strip()
    out = capsys.readouterr()
    for secret in (ui_token, pair_token):
        assert secret not in out.out and secret not in out.err
    assert "?t=" not in out.out + out.err
    assert "http://127.0.0.1:4827" in out.out and "/pair" in out.out


def test_agent_mode_still_opens_the_browser_with_the_sign_in_link(tmp_path, config_dir):
    h = Harness(tmp_path, built=True)
    h.go(tmp_path, **_agent_args())
    (child,) = h.starts
    assert h.opened == [f"http://127.0.0.1:4827/?t={child.env['JF_LOCAL_UI_TOKEN']}"]


def test_agent_mode_refuses_no_open_because_the_link_could_not_reach_the_owner(tmp_path, config_dir, capsys):
    h = Harness(tmp_path, built=True)
    assert h.go(tmp_path, **_agent_args(no_open=True)) == 2
    assert h.procs == []
    assert "--agent" in capsys.readouterr().err


def test_agent_mode_refuses_a_caller_supplied_ui_token(tmp_path, config_dir, capsys):
    h = Harness(tmp_path, built=True)
    assert h.go(tmp_path, **_agent_args(ui_token=UI_TOKEN)) == 2
    assert h.procs == []
    err = capsys.readouterr().err
    assert "--agent" in err and UI_TOKEN not in err


def test_default_mode_output_is_unchanged(tmp_path, config_dir, capsys):
    h = Harness(tmp_path, built=True)
    assert h.go(tmp_path) == 0
    assert f"Local manager: http://127.0.0.1:4827/?t={UI_TOKEN}" in capsys.readouterr().out


def test_agent_mode_says_so_when_no_browser_could_be_opened(tmp_path, config_dir, capsys):
    h = Harness(tmp_path, built=True)
    args = SimpleNamespace(port=4827, ui_token=None, no_open=False, rotate_token=False, rebuild=False, agent=True)
    code = local.launch(tmp_path, args, run=h.run, open_browser=lambda url: False, which=lambda n: "/usr/bin/" + n,
                        port_check=h.port_check, wait_ready=lambda port, proc, expected: True, local_dir=h.local_dir, killpg=h.killpg)
    out = capsys.readouterr()
    (child,) = h.starts
    pair_token = local.pair_token_path().read_text(encoding="utf-8").strip()
    assert code == 0
    assert "no browser could be opened" in out.out and "opened in your browser" not in out.out
    for secret in (child.env["JF_LOCAL_UI_TOKEN"], pair_token):
        assert secret not in out.out and secret not in out.err


def test_open_quietly_discards_every_output_stream_and_reports_the_result(monkeypatch):
    seen = {}

    def fake_run(argv, **kw):
        seen.update(argv=argv, **kw)
        return SimpleNamespace(returncode=0)

    monkeypatch.setattr(local.sys, "platform", "darwin")
    monkeypatch.setattr(local.shutil, "which", lambda name: "/usr/bin/" + name)
    monkeypatch.setattr(local.subprocess, "run", fake_run)
    assert local.open_quietly("http://127.0.0.1:4827/?t=secret") is True
    assert seen["argv"] == ["open", "http://127.0.0.1:4827/?t=secret"]
    assert seen["stdout"] is local.subprocess.DEVNULL and seen["stderr"] is local.subprocess.DEVNULL and seen["stdin"] is local.subprocess.DEVNULL


def test_open_quietly_is_false_without_an_opener(monkeypatch):
    monkeypatch.setattr(local.sys, "platform", "win32")
    assert local.open_quietly("http://x") is False
    monkeypatch.setattr(local.sys, "platform", "linux")
    monkeypatch.setattr(local.shutil, "which", lambda name: None)
    assert local.open_quietly("http://x") is False


def test_agent_mode_defaults_to_the_quiet_opener_and_normal_mode_to_webbrowser(tmp_path, config_dir, monkeypatch):
    chosen = []
    monkeypatch.setattr(local, "open_quietly", lambda url: chosen.append("quiet") or True)
    monkeypatch.setattr(local.webbrowser, "open", lambda url: chosen.append("webbrowser") or True)
    for agent, ui in ((True, None), (False, UI_TOKEN)):
        h = Harness(tmp_path / str(agent), built=True) if (tmp_path / str(agent)).mkdir() is None else None
        args = SimpleNamespace(port=4827, ui_token=ui, no_open=False, rotate_token=False, rebuild=False, agent=agent)
        local.launch(tmp_path, args, run=h.run, which=lambda n: "/usr/bin/" + n, port_check=h.port_check,
                     wait_ready=lambda port, proc, expected: True, local_dir=h.local_dir, killpg=h.killpg)
    assert chosen == ["quiet", "webbrowser"]
