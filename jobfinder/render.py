"""HTML to PDF through headless Chrome."""
from __future__ import annotations

import http.server
import os
import re
import secrets
import shutil
import subprocess
import threading
from pathlib import Path

from . import html_safety

CHROME_PATHS = (
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/opt/google/chrome/chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/snap/bin/chromium",
)
# Linux installs that put the binary elsewhere (Nix, Homebrew on Linux, a package manager's own prefix) are found on PATH.
CHROME_COMMANDS = ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser")
RENDER_TIMEOUT_SECONDS = 90
STDERR_TAIL_CHARS = 2000
_PAGE = re.compile(rb"/Type\s*/Page(?!s)")


class RenderError(RuntimeError):
    """Raised when Chrome is missing or the PDF was not produced."""


class RenderRefused(RenderError):
    """A locked-down render that was refused on purpose (the page failed the static check, the loopback server could not
    start, or Chrome did not fetch the page from it): findings for the caller, not a crash."""


def find_chrome() -> str:
    override = os.environ.get("JF_CHROME")
    if override:
        if Path(override).exists():
            return override
        raise RenderError(f"Chrome binary from JF_CHROME not found: {override}")
    for candidate in CHROME_PATHS:
        if Path(candidate).exists():
            return candidate
    for command in CHROME_COMMANDS:
        found = shutil.which(command)
        if found:
            return found
    raise RenderError("Google Chrome not found; install it or set JF_CHROME to the binary path")


def _stderr_tail(exc: subprocess.SubprocessError) -> str:
    raw = getattr(exc, "stderr", None)
    if not raw:
        return ""
    text = raw.decode("utf-8", "replace") if isinstance(raw, bytes) else str(raw)
    return f"\nChrome stderr: {text[-STDERR_TAIL_CHARS:]}"


# Chrome's `--blink-settings=scriptEnabled=false` stops headless print-to-pdf from producing a PDF at all (checked against
# Chrome on this machine), so scripts are stopped by policy instead. A page an agent wrote is never opened from `file://`
# (a file page can name local files, and Python's HTML parser and Chrome disagree about what a page contains, so no
# static check is airtight). It is checked, then served from a loopback HTTP server that sends this policy as a response
# header: markup cannot change a header, and an http origin cannot load `file:` at all.
CONTENT_SECURITY_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
LOOPBACK_HOST = "127.0.0.1"
HANDLER_TIMEOUT_SECONDS = 10  # a connection that sends nothing is dropped, so an idle client cannot hold a handler thread
PAGE_PATH_BYTES = 16  # random bytes in the path of the one page; another process on the machine cannot guess it


class _Handler(http.server.BaseHTTPRequestHandler):
    """Serves exactly one response, at exactly one random path. Every other path is a 404, and every response (errors
    too) carries the same policy headers: they are added in `end_headers`, which `send_error` also goes through."""

    timeout = HANDLER_TIMEOUT_SECONDS

    def end_headers(self) -> None:
        self.send_header("Content-Security-Policy", CONTENT_SECURITY_POLICY)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _send(self, status: int, body: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_GET(self) -> None:
        if self.path == self.server.page_path:  # type: ignore[attr-defined]
            self.server.page_fetched.set()  # type: ignore[attr-defined]
            self._send(200, self.server.page_bytes)  # type: ignore[attr-defined]
        else:
            self._send(404, b"")

    def do_HEAD(self) -> None:
        """Answers like GET but is never counted as Chrome's fetch: a probe that only asks for headers proves nothing."""
        self._send(200 if self.path == self.server.page_path else 404, b"")  # type: ignore[attr-defined]

    def log_message(self, *args) -> None:
        pass


class _Server(http.server.ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, page: bytes) -> None:
        super().__init__((LOOPBACK_HOST, 0), _Handler)
        self.page_bytes = page
        self.page_path = "/" + secrets.token_urlsafe(PAGE_PATH_BYTES)
        self.page_fetched = threading.Event()


def _print_from_loopback(page: str, pdf: Path, binary: str, label: str) -> None:
    """Print already-checked page text to `pdf` by serving it over loopback. Refuses (RenderError) if it cannot bind or if
    Chrome did not fetch the page. The server is always shut down."""
    try:
        server = _Server(page.encode("utf-8"))
    except OSError as exc:
        raise RenderRefused(f"cannot start the loopback server, so {label} is not rendered: {exc}") from exc
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        url = f"http://{LOOPBACK_HOST}:{server.server_address[1]}{server.page_path}"
        cmd = [
            binary, "--headless=new", "--disable-gpu", "--no-pdf-header-footer", "--print-to-pdf-no-header", "--no-proxy-server",
            f"--print-to-pdf={pdf.resolve()}", url,
        ]
        try:
            subprocess.run(cmd, check=True, capture_output=True, timeout=RENDER_TIMEOUT_SECONDS)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
            raise RenderError(f"Chrome failed to render {label}: {exc}{_stderr_tail(exc)}") from exc
        if not server.page_fetched.is_set():
            pdf.unlink(missing_ok=True)
            raise RenderRefused(f"Chrome did not fetch {label} from the loopback server, so the PDF is not trusted")
    finally:
        server.shutdown()
        server.server_close()


def html_to_pdf(html: Path, pdf: Path, chrome: str | None = None, *, locked_down: bool = False) -> None:
    """Render with headless Chrome. `locked_down` is for pages an agent wrote: the page is checked (`html_safety.prepare`),
    then served from a loopback server that sends a Content-Security-Policy header (no scripts, frames, objects or fetches;
    only inline CSS and data: images). A page the check refuses, or a server that cannot start, is a RenderError."""
    binary = chrome or find_chrome()
    pdf.parent.mkdir(parents=True, exist_ok=True)
    pdf.unlink(missing_ok=True)
    if locked_down:
        try:
            text = html.read_text(encoding="utf-8")
        except UnicodeDecodeError as exc:
            raise RenderRefused(f"refusing to render {html.name}: {html.name} is not valid UTF-8 text") from exc
        page, problems = html_safety.prepare(text)
        if problems:
            raise RenderRefused(f"refusing to render {html.name}: " + "; ".join(problems))
        _print_from_loopback(page, pdf, binary, html.name)
    else:
        cmd = [
            binary, "--headless=new", "--disable-gpu", "--no-pdf-header-footer", "--print-to-pdf-no-header",
            f"--print-to-pdf={pdf.resolve()}", html.resolve().as_uri(),
        ]
        try:
            subprocess.run(cmd, check=True, capture_output=True, timeout=RENDER_TIMEOUT_SECONDS)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
            raise RenderError(f"Chrome failed to render {html.name}: {exc}{_stderr_tail(exc)}") from exc
    if not pdf.exists() or pdf.stat().st_size == 0:
        raise RenderError(f"Chrome produced no PDF for {html.name}")


def page_count(pdf: Path) -> int:
    return len(_PAGE.findall(pdf.read_bytes()))
