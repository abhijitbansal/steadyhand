import pytest

from jobfinder import render


def chrome_or_skip():
    try:
        return render.find_chrome()
    except render.RenderError:
        pytest.skip("Chrome not installed")


def test_render_two_page_html(tmp_path):
    chrome_or_skip()
    html = tmp_path / "doc.html"
    html.write_text("<html><body>" + "<p style='page-break-after:always'>one</p><p>two</p>" + "</body></html>")
    pdf = tmp_path / "doc.pdf"
    render.html_to_pdf(html, pdf)
    assert pdf.stat().st_size > 0
    assert render.page_count(pdf) == 2


def test_find_chrome_honours_env(monkeypatch, tmp_path):
    fake = tmp_path / "chrome"
    fake.write_text("")
    monkeypatch.setenv("JF_CHROME", str(fake))
    assert render.find_chrome() == str(fake)


def test_find_chrome_raises_when_missing(monkeypatch):
    monkeypatch.setenv("JF_CHROME", "/nope/chrome")
    monkeypatch.setattr(render, "CHROME_PATHS", ())
    with pytest.raises(render.RenderError, match="Chrome"):
        render.find_chrome()


def test_find_chrome_looks_for_a_linux_command_on_the_path(monkeypatch, tmp_path):
    fake = tmp_path / "chromium"
    fake.write_text("")
    monkeypatch.delenv("JF_CHROME", raising=False)
    monkeypatch.setattr(render, "CHROME_PATHS", ())
    monkeypatch.setattr(render.shutil, "which", lambda name: str(fake) if name == "chromium" else None)
    assert render.find_chrome() == str(fake)


def test_find_chrome_knows_the_common_linux_install_paths():
    assert {"/usr/bin/google-chrome", "/usr/bin/chromium", "/snap/bin/chromium"} <= set(render.CHROME_PATHS)
    assert {"google-chrome", "google-chrome-stable", "chromium", "chromium-browser"} <= set(render.CHROME_COMMANDS)


def test_the_missing_chrome_message_names_the_override(monkeypatch):
    monkeypatch.delenv("JF_CHROME", raising=False)
    monkeypatch.setattr(render, "CHROME_PATHS", ())
    monkeypatch.setattr(render.shutil, "which", lambda name: None)
    with pytest.raises(render.RenderError, match="JF_CHROME"):
        render.find_chrome()


def _fake_chrome(tmp_path, body):
    script = tmp_path / "fakechrome"
    script.write_text("#!/bin/sh\n" + body + "\n")
    script.chmod(0o755)
    return str(script)


def test_stale_pdf_is_not_accepted(tmp_path):
    html = tmp_path / "doc.html"
    html.write_text("<html></html>")
    pdf = tmp_path / "doc.pdf"
    pdf.write_bytes(b"%PDF-stale")
    with pytest.raises(render.RenderError):
        render.html_to_pdf(html, pdf, chrome="/usr/bin/true")
    assert not pdf.exists()


def test_chrome_stderr_is_in_error(tmp_path):
    html = tmp_path / "doc.html"
    html.write_text("<html></html>")
    chrome = _fake_chrome(tmp_path, "echo kaboom-detail >&2\nexit 1")
    with pytest.raises(render.RenderError, match="kaboom-detail"):
        render.html_to_pdf(html, tmp_path / "doc.pdf", chrome=chrome)


def test_jf_chrome_missing_path_is_named(monkeypatch):
    monkeypatch.setenv("JF_CHROME", "/nope/chrome")
    with pytest.raises(render.RenderError, match="/nope/chrome"):
        render.find_chrome()
