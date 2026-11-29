"""`jf local`: start the local manager (Next app in `local/`) on loopback and manage the extension pairing token."""
from __future__ import annotations

import errno
import hashlib
import http.client
import json
import os
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
import webbrowser
from collections.abc import Callable
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from urllib.parse import quote

from . import private_answers
from .localbranch import ensure_session_branch

EXIT_OK, EXIT_NOT_RUNNING, EXIT_USAGE = 0, 1, 2
LSOF_TIMEOUT_SECONDS = 10.0
STOP_TIMEOUT_SECONDS = 15.0
STOP_POLL_SECONDS = 0.2
STOPPED_EXIT_CODES = (0, 128 + signal.SIGTERM, -signal.SIGTERM)  # npm reports 143; a child killed directly reports -15
PACKAGE_ROOT = Path(__file__).resolve().parent.parent
LOCAL_DIR = PACKAGE_ROOT / "local"
LOOPBACK = "127.0.0.1"
DEFAULT_PORT = 4827
UI_TOKEN_BYTES = 24
MIN_UI_TOKEN_CHARS = 24  # a custom --ui-token shorter than this could be brute-forced from the public health id
PAIR_TOKEN_BYTES = 32
READY_TIMEOUT_SECONDS = 60.0
READY_POLL_SECONDS = 0.25
STOP_GRACE_SECONDS = 5.0
HEALTH_TIMEOUT_SECONDS = 1.0
HEALTH_MAX_BYTES = 4096
STOP_SIGNALS = (signal.SIGTERM, signal.SIGHUP)
BUILD_CMD = ["npm", "--prefix", "local", "run", "build"]
START_CMD = ["npm", "--prefix", "local", "run", "start"]
INSTALL_HINT = "run: npm --prefix local install"
BUILD_STAMP = Path(".next") / "BUILD_ID"
SHARED_SITE_DIRS = ("components", "lib", "content")  # what local imports from ../site through the `@/` alias
SKIPPED_SOURCE_DIRS = frozenset({"node_modules", ".next", "test-results", "playwright-report", "coverage"})
SKIPPED_SOURCE_FILES = frozenset({"tsconfig.tsbuildinfo", ".DS_Store"})
INSTALL_STAMP = Path("node_modules") / ".package-lock.json"  # npm rewrites it on every install; node_modules itself is not walked


def pair_token_path() -> Path:
    """`<config>/jf-local/pair-token`, always absolute (the Node child runs from the repo root, not the caller's cwd).

    config is $JF_CONFIG_DIR, else $XDG_CONFIG_HOME, else ~/.config.
    """
    return (private_answers.config_dir() / private_answers.FOLDER / "pair-token").resolve()


def _read_token(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8").strip()
    except FileNotFoundError:
        return ""


def ensure_pair_token(rotate: bool = False) -> str:
    """Return the stable extension pairing token, creating it (dir 0700, file 0600) when missing or rotating."""
    path = pair_token_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.parent.chmod(0o700)
    existing = "" if rotate else _read_token(path)
    if existing:
        path.chmod(0o600)
        return existing
    token = secrets.token_urlsafe(PAIR_TOKEN_BYTES)
    fd, tmp_name = tempfile.mkstemp(dir=path.parent, prefix=".pair-token.")  # mkstemp creates the file 0600
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(token + "\n")
        os.replace(tmp_name, path)
    except BaseException:
        Path(tmp_name).unlink(missing_ok=True)
        raise
    path.chmod(0o600)
    return token


def _check_port(port: int) -> int:
    if not isinstance(port, int) or isinstance(port, bool) or not 1 <= port <= 65535:
        raise ValueError(f"invalid port {port!r}: use a number from 1 to 65535")
    return port


def build_env(root: Path, port: int, ui_token: str, token_file: Path, python: str = sys.executable,
              branch: str | None = None) -> dict[str, str]:
    """The environment contract the Node side reads; the server itself binds loopback only (`next start --hostname 127.0.0.1`).

    `JF_LOCAL_BRANCH` (display only: the manager header badge) is present only when the launcher knows the branch.
    """
    env = {
        "JF_ROOT": str(root),
        "JF_PYTHON": python,
        "JF_LOCAL_PORT": str(_check_port(port)),
        "JF_LOCAL_UI_TOKEN": ui_token,
        "JF_LOCAL_PAIR_TOKEN_FILE": str(token_file),
        "JF_LOCAL_REPO": str(PACKAGE_ROOT),
    }
    if branch:
        env["JF_LOCAL_BRANCH"] = branch
    return env


def _today() -> date:
    override = os.environ.get("JF_TODAY")
    return date.fromisoformat(override) if override else date.today()


def _session_branch(root: Path, args, branch_setup: Callable) -> str | None:
    """Put the session on its own branch unless `--no-branch`; print what happened to stderr. Never fails the launch."""
    if getattr(args, "no_branch", False):
        return None
    try:
        result = branch_setup(root, _today())
    except (OSError, ValueError) as exc:  # a git or date problem must not stop the manager
        print(f"warning: session branch skipped ({type(exc).__name__})", file=sys.stderr)
        return None
    for note in result.notes:
        print(note, file=sys.stderr)
    return result.branch


def preflight(local_dir: Path = LOCAL_DIR, which=None) -> list[str]:
    which = which or shutil.which
    problems = [f"{tool} not found on PATH (install Node.js, which includes npm)" for tool in ("node", "npm") if not which(tool)]
    if not local_dir.is_dir():
        problems.append(f"local manager app not found at {local_dir}")
    elif not (local_dir / "node_modules").is_dir():
        problems.append(f"local/node_modules is missing; {INSTALL_HINT}")
    return problems


def _newer_than(root: Path, stamp: float) -> bool:
    for current, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in SKIPPED_SOURCE_DIRS]
        for name in files:
            if name in SKIPPED_SOURCE_FILES:
                continue
            try:
                if os.stat(os.path.join(current, name)).st_mtime > stamp:
                    return True
            except OSError:
                continue  # a file removed mid-walk is not a reason to rebuild
    return False


def build_is_stale(local_dir: Path = LOCAL_DIR) -> bool:
    """True when there is no finished build, or a source file the build reads is newer than it.

    A pull or a branch switch rewrites the files it changes, so their mtimes move past the build's BUILD_ID.
    """
    try:
        built_at = (local_dir / BUILD_STAMP).stat().st_mtime
    except OSError:
        return True
    try:
        if (local_dir / INSTALL_STAMP).stat().st_mtime > built_at:
            return True
    except OSError:
        pass  # no install marker: preflight already insists on node_modules
    site_dir = local_dir.parent / "site"
    roots = [local_dir, *(site_dir / name for name in SHARED_SITE_DIRS)]
    return any(_newer_than(root, built_at) for root in roots if root.is_dir())


def _accepts_connections(port: int) -> bool:
    try:
        with socket.create_connection((LOOPBACK, port), timeout=0.5):
            return True
    except OSError:
        return False


def _bind_conflicts(family: int, host: str, port: int, any_error: bool) -> bool:
    """True when binding host:port (with SO_REUSEADDR, so TIME_WAIT is ignored) fails because the address is held."""
    try:
        probe = socket.socket(family, socket.SOCK_STREAM)
    except OSError:
        return False  # this host has no such address family
    with probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            probe.bind((host, port))
        except OSError as exc:
            return any_error or exc.errno == errno.EADDRINUSE
    return False


def port_is_free(port: int) -> bool:
    """True when nothing holds 127.0.0.1:<port> or the wildcard addresses on it.

    A listener (accepts a connection on 127.0.0.1) or a REUSEADDR bind conflict on 127.0.0.1, 0.0.0.0 or :: means
    busy. SO_REUSEADDR alone is not enough on macOS (a specific-address bind succeeds beside a wildcard listener), but
    the wildcard binds and the connect probe cover that; it also lets a port in TIME_WAIT after a stop read as free,
    so restarting right away works. Verified on macOS with real sockets for v4/v6 wildcard, 127.0.0.1 and TIME_WAIT.
    """
    return not (
        _accepts_connections(port)
        or _bind_conflicts(socket.AF_INET, LOOPBACK, port, any_error=True)
        or _bind_conflicts(socket.AF_INET, "0.0.0.0", port, any_error=True)
        or _bind_conflicts(socket.AF_INET6, "::", port, any_error=False)
    )


def health_id(ui_token: str) -> str:
    """The identity the local manager proves on `GET /api/health`: `hashlib.sha256(token.encode()).hexdigest()[:16]`.

    The Node app (Task 7) serves `{"ok": true, "id": <this value for JF_LOCAL_UI_TOKEN>}` unauthenticated on
    `/api/health`. The launcher opens the browser (and prints the URL) only after a listener returns this id.
    """
    return hashlib.sha256(ui_token.encode()).hexdigest()[:16]


def _health_matches(port: int, expected_id: str) -> bool:
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # never route loopback through a proxy
    try:
        with opener.open(f"http://{LOOPBACK}:{port}/api/health", timeout=HEALTH_TIMEOUT_SECONDS) as response:
            if response.status != 200:
                return False
            body = json.loads(response.read(HEALTH_MAX_BYTES))
    except (OSError, ValueError, http.client.HTTPException):
        return False
    return isinstance(body, dict) and body.get("ok") is True and body.get("id") == expected_id


def answers_as_manager(port: int) -> bool:
    """True when 127.0.0.1:<port> answers `GET /api/health` like the local manager (`ok: true` and a 16-character id).

    The id proves identity only to a caller that holds the UI token, so this says "looks like the manager", not "is mine".
    """
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(f"http://{LOOPBACK}:{port}/api/health", timeout=HEALTH_TIMEOUT_SECONDS) as response:
            body = json.loads(response.read(HEALTH_MAX_BYTES)) if response.status == 200 else None
    except (OSError, ValueError, http.client.HTTPException):
        return False
    return isinstance(body, dict) and body.get("ok") is True and isinstance(body.get("id"), str) and len(body["id"]) == 16


def wait_for_ready(port: int, proc, expected_id: str, timeout: float = READY_TIMEOUT_SECONDS) -> bool:
    """True once our child is alive and the listener on 127.0.0.1:<port> proves it is the local manager.

    Reachability is not identity: a foreign process may bind the port after the pre-spawn check, so the listener
    must return `health_id(token)` on /api/health. False if the child exits first or nothing proves itself in time.
    """
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            return False
        if _health_matches(port, expected_id):
            return proc.poll() is None
        time.sleep(READY_POLL_SECONDS)
    return False


def _fail(message: str) -> int:
    print(f"error: {message}", file=sys.stderr)
    return EXIT_USAGE


def _signal_group(proc, sig: int, killpg) -> None:
    try:
        killpg(proc.pid, sig)  # the child leads its own session, so its pid is the group id
    except ProcessLookupError:
        pass


@contextmanager
def _signals_ignored():
    """Cleanup must finish: a repeated Ctrl-C/SIGTERM/SIGHUP during it is dropped, not raised."""
    previous = {sig: signal.signal(sig, signal.SIG_IGN) for sig in (signal.SIGINT, *STOP_SIGNALS)}
    try:
        yield
    finally:
        for sig, handler in previous.items():
            signal.signal(sig, handler)


def _terminate(proc, killpg) -> None:
    """Ask the child's whole process group to stop and give it a grace period."""
    with _signals_ignored():
        _signal_group(proc, signal.SIGTERM, killpg)
        try:
            proc.wait(timeout=STOP_GRACE_SECONDS)
        except subprocess.TimeoutExpired:
            pass


def _sweep(proc, killpg) -> None:
    """Always run on exit: KILL whatever is left in the child's group, including children that outlived npm."""
    with _signals_ignored():
        _signal_group(proc, signal.SIGKILL, killpg)
        proc.wait()


@contextmanager
def _stop_on_signals():
    """SIGTERM and SIGHUP take the same path as Ctrl-C (KeyboardInterrupt), so the server tree is always stopped.

    Main thread only (signal handlers). Previous handlers are restored on exit.
    """
    def interrupt(signum, frame):
        raise KeyboardInterrupt

    previous = {sig: signal.signal(sig, interrupt) for sig in STOP_SIGNALS}
    try:
        yield
    finally:
        for sig, handler in previous.items():
            signal.signal(sig, handler)


@dataclass(frozen=True)
class Session:
    """Everything one launch needs after validation; the callables are the injectable seams."""
    run: Callable
    env: dict
    port: int
    url: str
    pair_token: str
    token_file: Path
    expected_id: str
    no_open: bool
    open_browser: Callable
    wait_ready: Callable
    port_check: Callable
    killpg: Callable
    agent: bool = False


def _run_build(session: Session) -> int | None:
    """Exit code of the build, or None when it was interrupted (process group already stopped)."""
    proc = session.run(BUILD_CMD, env=session.env, cwd=PACKAGE_ROOT, start_new_session=True)
    try:
        try:
            return proc.wait()
        except KeyboardInterrupt:
            _terminate(proc, session.killpg)
            return None
    finally:
        _sweep(proc, session.killpg)


def _finished(code: int) -> int:
    """A stop from outside (`jf local --stop`, or a signal) ends the server with SIGTERM: that is not a failure worth reporting."""
    if code not in STOPPED_EXIT_CODES:
        return _fail(f"local manager exited with code {code}")
    if code != 0:
        print(f"local manager stopped by a signal (code {code})")
    return EXIT_OK


def _serve(session: Session) -> int:
    if not session.port_check(session.port):  # a build may have taken minutes since the first check
        return _fail(_busy_message(session.port))
    child = session.run(START_CMD, env=session.env, cwd=PACKAGE_ROOT, start_new_session=True)
    try:
        try:
            if not session.wait_ready(session.port, child, session.expected_id):
                code = child.poll()
                if code is None:
                    _terminate(child, session.killpg)
                    return _fail(f"nothing on {LOOPBACK}:{session.port} proved to be the local manager within "
                                 f"{READY_TIMEOUT_SECONDS:.0f}s: the port is taken by another process, or the server "
                                 "failed to start; try again with --rebuild")
                return _fail(f"local manager exited with code {code} before it was ready; try again with --rebuild")
            try:
                record_launched_id(session.port, session.expected_id)
            except OSError:  # only `--stop` needs it, and it refuses without it
                pass
            if session.agent:
                _announce_agent(session, session.open_browser(session.url) is not False)  # webbrowser.open says False when nothing opened
            else:
                _announce(session)
                if not session.no_open:
                    session.open_browser(session.url)
            code = child.wait()
        except KeyboardInterrupt:
            _terminate(child, session.killpg)
            return EXIT_OK
        return _finished(code)
    finally:
        _sweep(child, session.killpg)
        try:
            forget_launched_id(session.port)
        except OSError:  # a leftover id proves nothing once the port stops answering with it
            pass


def _announce(session: Session) -> None:
    print(f"Local manager: {session.url}", flush=True)
    print(f"Extension pairing token (also at {session.token_file}): {session.pair_token}", flush=True)


def _announce_agent(session: Session, opened: bool) -> None:
    """An agent reads this output, so it carries neither the sign-in link (it opens the owner's UI session) nor the pairing token."""
    address = f"http://{LOOPBACK}:{session.port}"
    if opened:
        print(f"Local manager is running at {address} (the sign-in link opened in your browser; it is not printed). "
              "To pair the extension, press Pair the extension on the /pair page.", flush=True)
        return
    print(f"Local manager is running at {address}, but no browser could be opened, and the sign-in link is not printed. "
          "Stop this run and start `uv run jf local` yourself in a terminal.", flush=True)


def _busy_message(port: int) -> str:
    return f"port {port} on {LOOPBACK} is already in use; stop the other process or pick another with --port"


def _agent_mode_problem(args) -> str | None:
    if not getattr(args, "agent", False):
        return None
    if args.no_open:
        return "--agent cannot be combined with --no-open: the sign-in link is never printed, so the browser must open it"
    if args.ui_token is not None:
        return "--agent cannot be combined with --ui-token: a token you pass would have to stay out of the output too; leave it out"
    return None


def open_quietly(url: str) -> bool:
    """Open `url` with the platform opener and every output stream discarded (agent mode): `webbrowser` falls back to openers
    that inherit stderr and echo the URL, and the sign-in link must not reach output an agent reads. True when the opener ran."""
    opener = {"darwin": "open", "linux": "xdg-open"}.get(sys.platform)
    if not opener or not shutil.which(opener):
        return False
    try:
        return subprocess.run([opener, url], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                              timeout=15, check=False).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def launch(root: Path, args, *, run=subprocess.Popen, open_browser=None, which=None,
           port_check=port_is_free, wait_ready=wait_for_ready, local_dir: Path = LOCAL_DIR, killpg=None,
           branch_setup: Callable = ensure_session_branch) -> int:
    agent_problem = _agent_mode_problem(args)
    if agent_problem:
        return _fail(agent_problem)
    if args.ui_token is not None and len(args.ui_token) < MIN_UI_TOKEN_CHARS:
        return _fail(f"--ui-token must be at least {MIN_UI_TOKEN_CHARS} characters (or leave it out for a fresh random one)")  # never echoes the value
    problems = preflight(local_dir, which)
    if problems:
        return _fail("local manager cannot start:\n  " + "\n  ".join(problems))
    try:
        port = _check_port(args.port)
    except ValueError as exc:
        return _fail(str(exc))
    if not port_check(port):
        return _fail(_busy_message(port))
    pair_token = ensure_pair_token(rotate=args.rotate_token)
    token_file = pair_token_path()
    ui_token = args.ui_token or secrets.token_urlsafe(UI_TOKEN_BYTES)
    branch = _session_branch(root, args, branch_setup)  # after every check that can refuse the launch
    agent = getattr(args, "agent", False)
    open_browser = open_browser or (open_quietly if agent else webbrowser.open)
    inherited = {k: v for k, v in os.environ.items() if k != "JF_LOCAL_BRANCH"}  # never show a stale badge
    session = Session(
        run=run, env={**inherited, **build_env(root, port, ui_token, token_file, branch=branch)}, port=port,
        url=f"http://{LOOPBACK}:{port}/?t={quote(ui_token, safe='')}", pair_token=pair_token, token_file=token_file,
        expected_id=health_id(ui_token), no_open=args.no_open, open_browser=open_browser, wait_ready=wait_ready,
        port_check=port_check, killpg=killpg or os.killpg, agent=agent,
    )

    with _stop_on_signals():
        stale = not args.rebuild and build_is_stale(local_dir)
        if args.rebuild or stale:
            if stale and (local_dir / ".next").exists():
                print("The local manager build is older than the source; rebuilding.", file=sys.stderr)
            print("Building local manager (npm --prefix local run build)...", file=sys.stderr)
            build_code = _run_build(session)
            if build_code is None:
                return EXIT_OK
            if build_code != 0:
                return _fail(f"local manager build failed (exit {build_code}); fix the output above, then re-run")
        return _serve(session)


def launched_id_path(port: int) -> Path:
    return pair_token_path().parent / f"manager-{port}.id"


def record_launched_id(port: int, ident: str) -> None:
    """Remember the health id of the manager this launcher started, which is what lets `--stop` tell it from an imitator."""
    path = launched_id_path(port)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write(ident)


def forget_launched_id(port: int) -> None:
    launched_id_path(port).unlink(missing_ok=True)


def answers_as_launched(port: int) -> bool:
    try:
        ident = launched_id_path(port).read_text(encoding="utf-8").strip()
    except OSError:
        return False
    return bool(ident) and _health_matches(port, ident)


def _listener_pids(port: int) -> list[int]:
    """Who listens on the manager's own address. A missing `lsof` raises OSError; no listener is an empty list."""
    try:
        result = subprocess.run(["lsof", "-nP", f"-iTCP@{LOOPBACK}:{port}", "-sTCP:LISTEN", "-t"], capture_output=True, text=True, timeout=LSOF_TIMEOUT_SECONDS, check=False)
    except subprocess.SubprocessError as exc:
        raise OSError("lsof did not answer") from exc
    return [int(line) for line in result.stdout.split() if line.isdigit()]


def _run_blocks_stop(pids: list[int]) -> bool:
    """True when a headless run of this server is active, or its marker cannot be read or has the wrong shape. A marker from another server is stale."""
    marker = pair_token_path().parent / "runs" / "active.pid"
    try:
        body = json.loads(marker.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return False
    except (OSError, ValueError):
        return True
    server_pid = body.get("server_pid") if isinstance(body, dict) else None
    return not isinstance(server_pid, int) or isinstance(server_pid, bool) or server_pid in pids


def stop(port: int, *, answers=None, port_check=None, listeners=None, send_signal=os.kill, timeout: float = STOP_TIMEOUT_SECONDS) -> int:
    """SIGTERM the manager a launcher recorded for 127.0.0.1:<port>, and wait for the port. It prints neither the sign-in link nor the token.

    Exit 0 stopped, 1 nothing was running, 2 refused or failed. Only a listener proving the recorded health id is signalled, so a
    process that imitates `/api/health`, or a manager with no record, is left alone. A run would be cancelled by a stop, so an active
    one refuses it. A tracker write in progress (Approve documents, Commit and push) is not detected: the skill asks first.
    """
    answers = answers or answers_as_launched
    port_check = port_check or port_is_free
    listeners = listeners or _listener_pids
    if not answers(port):
        if port_check(port):
            print(f"no local manager is running on {LOOPBACK}:{port}")
            return EXIT_NOT_RUNNING
        return _fail(f"{LOOPBACK}:{port} is held by a process this launcher has no record of; not stopping it. If it is a manager, stop it from its own terminal with Ctrl-C")
    try:
        pids = listeners(port)
    except OSError:
        return _fail(f"could not find the process on {LOOPBACK}:{port}: lsof did not run; stop it from its own terminal with Ctrl-C")
    if not pids:
        return _fail(f"could not find the process on {LOOPBACK}:{port}; stop it from its own terminal with Ctrl-C")
    if len(pids) > 1:
        return _fail(f"more than one process listens on {LOOPBACK}:{port}; not stopping any. Stop the manager from its own terminal with Ctrl-C")
    if _run_blocks_stop(pids):
        return _fail("a headless run is active and a stop would cancel it; wait for it or cancel it on the manager's page, then stop again")
    for pid in pids:
        try:
            send_signal(pid, signal.SIGTERM)
        except ProcessLookupError:
            continue
        except OSError:
            return _fail(f"the system refused to stop process {pid}; stop it from its own terminal with Ctrl-C")
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if not answers(port) and port_check(port):
            print(f"stopped the local manager on {LOOPBACK}:{port}")
            return EXIT_OK
        time.sleep(STOP_POLL_SECONDS)
    return _fail(f"the local manager on {LOOPBACK}:{port} did not stop within {timeout:.0f}s")


def _stop_flag_problem(args) -> str | None:
    if args.ui_token is not None or args.no_open or args.rotate_token or args.rebuild or args.no_branch:
        return "--stop takes only --port and --agent"
    return None


def cmd_local(root, args):
    if not getattr(args, "stop", False):
        return launch(root, args)
    problem = _stop_flag_problem(args)
    if problem:
        return _fail(problem)
    try:
        return stop(_check_port(args.port))
    except ValueError as exc:
        return _fail(str(exc))


def add_commands(sub) -> None:
    """Register `jf local [--port N] [--ui-token T] [--no-open] [--agent] [--rotate-token] [--rebuild] [--no-branch] [--stop]`."""
    parser = sub.add_parser("local", help="run the local manager on 127.0.0.1 and print the sign-in link and extension pairing token (a coding agent passes --agent, which prints neither)")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"loopback port (default {DEFAULT_PORT})")
    parser.add_argument("--ui-token", help=f"token for the browser UI, at least {MIN_UI_TOKEN_CHARS} characters (default: a fresh random one)")
    parser.add_argument("--no-open", action="store_true", help="do not open the browser")
    parser.add_argument("--agent", action="store_true",
                        help="for a coding agent that reads the output: print neither the sign-in link nor the pairing token (the browser still opens)")
    parser.add_argument("--rotate-token", action="store_true", help="replace the extension pairing token")
    parser.add_argument("--rebuild", action="store_true", help="run the build even if it is newer than every source file")
    parser.add_argument("--stop", action="store_true",
                        help="stop the manager running on this port instead of starting one; refuses while a headless run is active (takes only --port and --agent)")
    parser.add_argument("--no-branch", action="store_true",
                        help="do not create a jobs/<date>-local branch when the checkout is on main, master or a detached HEAD")
    parser.set_defaults(func=cmd_local)
