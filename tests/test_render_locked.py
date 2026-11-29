"""The locked-down render of a model-written page: checked text, served over loopback HTTP with a policy header, never `file://`."""
import http.client
import http.server
import shutil
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

import pytest

from jobfinder import html_safety, render

ARCHETYPES = sorted((Path(__file__).parent.parent / "profile" / "resumes" / "archetypes").glob("*/resume.html"))
PAGE = "<!doctype html><html><head><title>t</title></head><body><p>hello</p></body></html>"
MARKER = "JFSECRETMARKER-7f3a91"


def chrome_or_skip():
    try:
        return render.find_chrome()
    except render.RenderError:
        pytest.skip("needs Google Chrome")


def pdftotext_or_skip():
    if shutil.which("pdftotext") is None:
        pytest.skip("needs pdftotext to read the PDF text")
    return lambda pdf: subprocess.run(["pdftotext", str(pdf), "-"], capture_output=True, text=True, check=True).stdout


def run_with_a_fetch(monkeypatch, tmp_path, *, fetch=True):
    """Replace Chrome with a function that fetches the page the way Chrome would, and report what it saw."""
    seen = {}

    def fake_run(cmd, **kwargs):
        url = cmd[-1]
        seen["url"] = url
        if fetch:
            with urllib.request.urlopen(url, timeout=5) as response:
                seen["status"] = response.status
                seen["headers"] = dict(response.headers)
                seen["body"] = response.read().decode("utf-8")
        (tmp_path / "o.pdf").write_bytes(b"%PDF-1.4 /Type /Page")

    monkeypatch.setattr(render.subprocess, "run", fake_run)
    return seen


def test_chrome_gets_an_http_loopback_url_never_a_file_url(monkeypatch, tmp_path):
    seen = run_with_a_fetch(monkeypatch, tmp_path)
    source = tmp_path / "in.html"
    source.write_text(PAGE)
    render.html_to_pdf(source, tmp_path / "o.pdf", chrome="chrome", locked_down=True)
    assert seen["url"].startswith("http://127.0.0.1:") and "file:" not in seen["url"]
    assert seen["status"] == 200 and seen["body"] == PAGE


def test_the_response_carries_the_policy_in_a_header_and_nosniff(monkeypatch, tmp_path):
    seen = run_with_a_fetch(monkeypatch, tmp_path)
    source = tmp_path / "in.html"
    source.write_text(PAGE)
    render.html_to_pdf(source, tmp_path / "o.pdf", chrome="chrome", locked_down=True)
    headers = {k.lower(): v for k, v in seen["headers"].items()}
    policy = headers["content-security-policy"]
    assert "default-src 'none'" in policy and "style-src 'unsafe-inline'" in policy and "img-src data:" in policy
    assert "script" not in policy and "http" not in policy and "*" not in policy
    assert headers["x-content-type-options"] == "nosniff" and headers["content-type"].startswith("text/html")


def test_the_page_chrome_reads_is_the_checked_text_with_plain_comments_removed(monkeypatch, tmp_path):
    seen = run_with_a_fetch(monkeypatch, tmp_path)
    source = tmp_path / "in.html"
    source.write_text(PAGE.replace("<p>", "<!-- note --><p>"))
    render.html_to_pdf(source, tmp_path / "o.pdf", chrome="chrome", locked_down=True)
    assert seen["body"] == PAGE


def test_only_the_one_page_is_served(monkeypatch, tmp_path):
    secret = tmp_path / "secret.txt"
    secret.write_text(MARKER)
    results = {}

    def fake_run(cmd, **kwargs):
        base = cmd[-1].rsplit("/", 1)[0]
        urllib.request.urlopen(cmd[-1], timeout=5).read()
        for probe in ("/", "/../secret.txt", f"/{secret.name}", "/%2e%2e/secret.txt", "/favicon.ico", "//etc/hosts"):
            try:
                results[probe] = urllib.request.urlopen(base + probe, timeout=5).status
            except urllib.error.HTTPError as error:
                results[probe] = error.code
        (tmp_path / "o.pdf").write_bytes(b"%PDF-1.4 /Type /Page")

    monkeypatch.setattr(render.subprocess, "run", fake_run)
    source = tmp_path / "in.html"
    source.write_text(PAGE)
    render.html_to_pdf(source, tmp_path / "o.pdf", chrome="chrome", locked_down=True)
    assert set(results.values()) == {404}


def test_the_server_is_stopped_after_the_render_and_after_a_failure(monkeypatch, tmp_path):
    urls = []

    def fake_run(cmd, **kwargs):
        urls.append(cmd[-1])
        urllib.request.urlopen(cmd[-1], timeout=5).read()
        if len(urls) == 2:
            raise subprocess.CalledProcessError(1, cmd, stderr=b"boom")
        (tmp_path / "o.pdf").write_bytes(b"%PDF-1.4 /Type /Page")

    monkeypatch.setattr(render.subprocess, "run", fake_run)
    source = tmp_path / "in.html"
    source.write_text(PAGE)
    render.html_to_pdf(source, tmp_path / "o.pdf", chrome="chrome", locked_down=True)
    with pytest.raises(render.RenderError, match="boom"):
        render.html_to_pdf(source, tmp_path / "o.pdf", chrome="chrome", locked_down=True)
    for url in urls:
        with pytest.raises(urllib.error.URLError):
            urllib.request.urlopen(url, timeout=2)


def test_a_page_the_static_check_refuses_never_reaches_chrome(monkeypatch, tmp_path):
    calls = []
    monkeypatch.setattr(render.subprocess, "run", lambda *a, **k: calls.append(a))
    source = tmp_path / "in.html"
    source.write_text(PAGE.replace("<p>", "<!--><iframe src=file:///etc/hosts></iframe>-->"))
    with pytest.raises(render.RenderRefused, match="refusing to render in.html"):
        render.html_to_pdf(source, tmp_path / "o.pdf", chrome="chrome", locked_down=True)
    assert calls == [] and not (tmp_path / "o.pdf").exists()


def test_it_refuses_to_render_when_the_server_cannot_bind(monkeypatch, tmp_path):
    calls = []

    def no_bind(*args, **kwargs):
        raise OSError("no sockets here")

    monkeypatch.setattr(render, "_Server", no_bind)
    monkeypatch.setattr(render.subprocess, "run", lambda *a, **k: calls.append(a))
    source = tmp_path / "in.html"
    source.write_text(PAGE)
    with pytest.raises(render.RenderRefused, match="loopback"):
        render.html_to_pdf(source, tmp_path / "o.pdf", chrome="chrome", locked_down=True)
    assert calls == []


def test_it_refuses_a_pdf_when_chrome_never_fetched_the_page(monkeypatch, tmp_path):
    run_with_a_fetch(monkeypatch, tmp_path, fetch=False)
    source = tmp_path / "in.html"
    source.write_text(PAGE)
    with pytest.raises(render.RenderRefused, match="did not fetch"):
        render.html_to_pdf(source, tmp_path / "o.pdf", chrome="chrome", locked_down=True)
    assert not (tmp_path / "o.pdf").exists()


def test_the_page_path_is_random_for_each_render(monkeypatch, tmp_path):
    urls = []

    def fake_run(cmd, **kwargs):
        urls.append(cmd[-1])
        urllib.request.urlopen(cmd[-1], timeout=5).read()
        (tmp_path / "o.pdf").write_bytes(b"%PDF-1.4 /Type /Page")

    monkeypatch.setattr(render.subprocess, "run", fake_run)
    source = tmp_path / "in.html"
    source.write_text(PAGE)
    for _ in range(2):
        render.html_to_pdf(source, tmp_path / "o.pdf", chrome="chrome", locked_down=True)
    paths = [url.split("/", 3)[3] for url in urls]
    assert paths[0] != paths[1] and all(len(path) >= 20 and "page" not in path for path in paths)


def test_a_head_request_or_a_guessed_path_is_not_the_chrome_fetch(monkeypatch, tmp_path):
    """A process that only curls (HEAD, or the old fixed path) must not make a PDF Chrome never printed look trusted."""
    def fake_run(cmd, **kwargs):
        url = cmd[-1]
        urllib.request.urlopen(urllib.request.Request(url, method="HEAD"), timeout=5).read()
        for guess in ("/page.html", "/index.html", "/"):
            try:
                urllib.request.urlopen(url.rsplit("/", 1)[0] + guess, timeout=5).read()
            except urllib.error.HTTPError:
                pass
        (tmp_path / "o.pdf").write_bytes(b"%PDF-1.4 /Type /Page")

    monkeypatch.setattr(render.subprocess, "run", fake_run)
    source = tmp_path / "in.html"
    source.write_text(PAGE)
    with pytest.raises(render.RenderRefused, match="did not fetch"):
        render.html_to_pdf(source, tmp_path / "o.pdf", chrome="chrome", locked_down=True)
    assert not (tmp_path / "o.pdf").exists()


@pytest.fixture
def live_server():
    server = render._Server(b"<p>PAGE</p>")
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server
    server.shutdown()
    server.server_close()


def raw_request(server, data: bytes) -> bytes:
    with socket.create_connection(("127.0.0.1", server.server_address[1]), timeout=5) as sock:
        sock.sendall(data)
        received = b""
        while chunk := sock.recv(65536):
            received += chunk
    return received


@pytest.mark.parametrize("label,request_bytes,status", [
    ("not found", b"GET /nope HTTP/1.1\r\nConnection: close\r\n\r\n", b"404"),
    ("unsupported method", b"PUT /x HTTP/1.1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", b"501"),
    ("post", b"POST /x HTTP/1.1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", b"501"),
    ("path too long", b"GET /" + b"a" * 70000 + b" HTTP/1.1\r\nConnection: close\r\n\r\n", b"414"),
    ("header too long", b"GET /x HTTP/1.1\r\nX-Long: " + b"a" * 70000 + b"\r\nConnection: close\r\n\r\n", b"431"),
], ids=["not-found", "unsupported-method", "post", "path-too-long", "header-too-long"])
def test_every_response_carries_the_policy_header_error_responses_too(live_server, label, request_bytes, status):
    response = raw_request(live_server, request_bytes)
    head = response.split(b"\r\n\r\n", 1)[0].decode("latin-1").lower()
    assert status in head.splitlines()[0].encode(), label
    assert "content-security-policy: " + render.CONTENT_SECURITY_POLICY.lower() in head, label
    assert head.count("content-security-policy") == 1 and "x-content-type-options: nosniff" in head


def test_the_page_response_has_the_policy_header_exactly_once(live_server):
    response = raw_request(live_server, f"GET {live_server.page_path} HTTP/1.1\r\nConnection: close\r\n\r\n".encode())
    head = response.split(b"\r\n\r\n", 1)[0].decode("latin-1").lower()
    assert head.startswith("http/1.") and " 200 " in head.splitlines()[0] and head.count("content-security-policy") == 1 and head.count("x-content-type-options") == 1


def test_a_connection_that_sends_nothing_is_dropped_by_a_handler_timeout(monkeypatch):
    monkeypatch.setattr(render._Handler, "timeout", 0.3)
    server = render._Server(b"<p>PAGE</p>")
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        started = time.monotonic()
        with socket.create_connection(("127.0.0.1", server.server_address[1]), timeout=5) as idle:
            assert idle.recv(10) == b""  # the server closed it
        assert time.monotonic() - started < 3
        other = http.client.HTTPConnection("127.0.0.1", server.server_address[1], timeout=5)  # still serving
        other.request("GET", server.page_path)
        assert other.getresponse().status == 200
    finally:
        server.shutdown()
        server.server_close()


def test_the_handler_has_a_real_timeout_by_default():
    assert isinstance(render._Handler.timeout, (int, float)) and 0 < render._Handler.timeout <= 30


def test_a_head_request_on_the_page_path_does_not_set_the_fetched_flag(live_server):
    raw_request(live_server, f"HEAD {live_server.page_path} HTTP/1.1\r\nConnection: close\r\n\r\n".encode())
    assert not live_server.page_fetched.is_set()
    raw_request(live_server, f"GET {live_server.page_path} HTTP/1.1\r\nConnection: close\r\n\r\n".encode())
    assert live_server.page_fetched.is_set()


def test_a_page_that_is_not_utf8_is_a_refusal_with_a_clear_message(tmp_path):
    source = tmp_path / "in.html"
    source.write_bytes(b"<html><body>\xff\xfe broken</body></html>")
    with pytest.raises(render.RenderRefused, match="in.html is not valid UTF-8 text"):
        render.html_to_pdf(source, tmp_path / "o.pdf", chrome="chrome", locked_down=True)
    assert not (tmp_path / "o.pdf").exists()


def test_an_unlocked_render_still_uses_the_file(monkeypatch, tmp_path):
    seen = {}
    monkeypatch.setattr(render.subprocess, "run", lambda cmd, **k: (seen.update(url=cmd[-1]), (tmp_path / "o.pdf").write_bytes(b"%PDF /Type /Page")))
    source = tmp_path / "in.html"
    source.write_text(PAGE)
    render.html_to_pdf(source, tmp_path / "o.pdf", chrome="chrome")
    assert seen["url"] == source.resolve().as_uri()


# ---- real Chrome -------------------------------------------------------------------------------------------------------

def bypass_pages(secret_uri: str) -> dict[str, str]:
    """Pages that put a local file's text in the PDF when Chrome renders them from `file://` with no policy. Each one is checked
    against that control below, so a case cannot pass only because it never leaked (measured: `<math><style>` and
    `<svg><style><iframe>` do not leak even unlocked, so they are not here)."""
    frame = f"<iframe src={secret_uri} width=700 height=300></iframe>"
    embed = f"<embed src={secret_uri} width=700 height=300>"
    srcdoc = frame.replace('"', "&quot;")
    shell = "<!doctype html><html><head><title>t</title></head><body>{}</body></html>"
    return {
        "plain iframe": shell.format(frame),
        "abrupt comment": shell.format(f"<!-->{frame}-->"),
        "abrupt comment dash": shell.format(f"<!--->{frame}-->"),
        "comment closed by bang": shell.format(f"<!-- x --!>{frame}-->"),
        "comment hiding head": f"<!-- <head> -->" + shell.format(frame),
        "title hiding head": f"<!doctype html><html><head><title>a <head></title></head><body>{frame}</body></html>",
        "svg style embed": shell.format(f"<svg><style>{embed}</style></svg>"),
        "xmp raw text": shell.format(f"<xmp><!--</xmp>{frame}-->"),
        "noscript raw text": shell.format(f'<noscript><p title="</noscript>{frame}"></noscript>'),
        "textarea raw text": shell.format(f'<textarea><p title="</textarea>{frame}"></textarea>'),
        "noframes raw text": shell.format(f'<noframes><p title="</noframes>{frame}"></noframes>'),
        "iframe srcdoc": shell.format(f'<iframe srcdoc="{srcdoc}" width=700 height=300></iframe>'),
        "frameset": f"<!doctype html><html><head><title>t</title></head><frameset><frame src={secret_uri}></frameset></html>",
        "cdata": shell.format(f"<![CDATA[ > {frame} ]]>"),
        "style end with attribute": shell.format(f"<style></style foo>{frame}"),
        "object": shell.format(f"<object data={secret_uri} width=700 height=300></object>"),
        "embed": shell.format(embed),
    }


@pytest.fixture
def secret_uri(tmp_path):
    secret = tmp_path / "secret.txt"
    secret.write_text(f"{MARKER} is the text of a local file")
    return secret.as_uri()


@pytest.mark.parametrize("kind", sorted(bypass_pages("file:///x")))
def test_control_each_page_shows_the_local_file_when_rendered_unlocked_from_file(tmp_path, secret_uri, kind):
    """Without this, "the secret is absent" below could be true because the page never leaks at all."""
    chrome_or_skip()
    text_of = pdftotext_or_skip()
    page = tmp_path / "control.html"
    page.write_text(bypass_pages(secret_uri)[kind])
    render.html_to_pdf(page, tmp_path / "control.pdf")
    assert MARKER in text_of(tmp_path / "control.pdf"), f"{kind} does not leak unlocked, so it proves nothing"


@pytest.mark.parametrize("kind", sorted(bypass_pages("file:///x")))
def test_real_chrome_never_puts_a_local_file_in_the_pdf_even_when_the_static_check_is_skipped(tmp_path, secret_uri, kind):
    """The header policy and the http origin are the second layer: this feeds Chrome pages the static check would refuse."""
    chrome_or_skip()
    text_of = pdftotext_or_skip()
    pdf = tmp_path / "out.pdf"
    render._print_from_loopback(bypass_pages(secret_uri)[kind], pdf, render.find_chrome(), "bypass.html")
    assert MARKER not in text_of(pdf)


@pytest.mark.parametrize("kind", sorted(bypass_pages("file:///x")))
def test_the_full_locked_down_render_refuses_each_leaking_page_before_chrome(tmp_path, secret_uri, kind):
    """Both layers named: the static check refuses first (`RenderRefused`), and what it would have missed the header stops."""
    page = tmp_path / "in.html"
    page.write_text(bypass_pages(secret_uri)[kind])
    with pytest.raises(render.RenderRefused):
        render.html_to_pdf(page, tmp_path / "o.pdf", chrome="chrome-is-never-started", locked_down=True)


# ---- a meta refresh is stopped by the static check alone ------------------------------------------------------------

REFRESH_SPELLINGS = [
    '<meta http-equiv="refresh" content="0;url={url}">', "<meta http-equiv=refresh content='0;url={url}'>",
    '<META HTTP-EQUIV="Refresh" CONTENT="0; URL={url}">', '<meta content="0;url={url}" http-equiv="refresh">',
    '<meta http-equiv="  refresh " content="0;url={url}">', '<meta http-equiv="refresh" content="0">',
    '<meta http-equiv="&#114;efresh" content="0;url={url}">', '<meta http-equiv="Location" content="{url}">',
]


@pytest.mark.parametrize("spelling", REFRESH_SPELLINGS)
def test_a_meta_refresh_in_any_spelling_is_refused_by_the_static_check(tmp_path, spelling):
    page = PAGE.replace("<head>", "<head>" + spelling.format(url="http://127.0.0.1:9/r"))
    assert html_safety.html_problems(page), spelling
    source = tmp_path / "in.html"
    source.write_text(page)
    with pytest.raises(render.RenderRefused):
        render.html_to_pdf(source, tmp_path / "o.pdf", chrome="chrome-is-never-started", locked_down=True)


def test_the_header_policy_does_not_stop_a_meta_refresh_so_the_static_check_is_the_only_layer(tmp_path):
    """Measured: Chrome follows a 0-second refresh to another origin under `default-src 'none'`, because the policy has no
    navigation directive. If this test ever fails (Chrome stops following it), the static check is no longer the only layer and
    the two tests above can be relaxed; until then they must not be."""
    chrome_or_skip()
    hits = []

    class Canary(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            hits.append(self.path)
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(b"<p>canary</p>")

        def log_message(self, *args):
            pass

    canary = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Canary)
    threading.Thread(target=canary.serve_forever, daemon=True).start()
    try:
        url = f"http://127.0.0.1:{canary.server_address[1]}/r"
        page = PAGE.replace("<head>", f'<head><meta http-equiv="refresh" content="0;url={url}">')
        for _attempt in range(3):
            render._print_from_loopback(page, tmp_path / "out.pdf", render.find_chrome(), "refresh.html")
            if "/r" in hits:
                break
    finally:
        canary.shutdown()
        canary.server_close()
    assert "/r" in hits


def test_real_chrome_makes_no_request_the_policy_forbids(tmp_path):
    """A page that tries to fetch from another local server (an image, a stylesheet, a frame): the policy header stops all of it."""
    chrome_or_skip()
    hits = []

    class Canary(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            hits.append(self.path)
            self.send_response(200)
            self.send_header("Content-Type", "text/css")
            self.end_headers()
            self.wfile.write(b"p{color:red}")

        def log_message(self, *args):
            pass

    canary = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Canary)
    threading.Thread(target=canary.serve_forever, daemon=True).start()
    try:
        base = f"http://127.0.0.1:{canary.server_address[1]}"
        page = (f'<!doctype html><html><head><title>t</title><link rel=stylesheet href="{base}/a.css"></head><body>'
                f'<img src="{base}/p.png"><iframe src="{base}/f.html"></iframe><div style="background:url({base}/b.png)">x</div></body></html>')
        render._print_from_loopback(page, tmp_path / "out.pdf", render.find_chrome(), "canary.html")
    finally:
        canary.shutdown()
        canary.server_close()
    assert hits == []


@pytest.mark.parametrize("html", ARCHETYPES, ids=lambda p: p.parent.name)
def test_a_real_archetype_resume_renders_locked_down_at_about_its_old_size(tmp_path, html):
    chrome_or_skip()
    plain, locked = tmp_path / "plain.pdf", tmp_path / "locked.pdf"
    render.html_to_pdf(html, plain)
    render.html_to_pdf(html, locked, locked_down=True)
    assert render.page_count(locked) == render.page_count(plain)
    assert 0.9 <= locked.stat().st_size / plain.stat().st_size <= 1.1


def test_the_policy_is_the_one_the_resumes_need():
    policy = render.CONTENT_SECURITY_POLICY
    assert policy.startswith("default-src 'none'") and "style-src 'unsafe-inline'" in policy and "img-src data:" in policy
    if ARCHETYPES:  # the owner's archetype resumes; a template copy has none, and the policy check above still runs
        assert html_safety.html_problems(ARCHETYPES[0].read_text(encoding="utf-8")) == []
