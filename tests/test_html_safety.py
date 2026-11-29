"""The static check of a model-written resume.html. Python's parser and Chrome's disagree on comments, foreign content and
raw-text ends, so the check is an allow-list that does not rely on the two agreeing, and the render adds a header policy."""
from tests import owner_data
from pathlib import Path

import pytest

from jobfinder import html_safety

SECRET = "file:///Users/someone/secret.txt"
CLEAN = (
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
    "<title>Jordan Example</title><style>body{font:10pt serif} a{color:#123}</style></head>"
    '<body><h1>Name</h1><p><a href="mailto:me@example.com">me</a> <a href="https://github.com/x/y">repo</a> '
    '<a href="{{CASE_LINK}}">case</a> <a href="#top">top</a> <img src="data:image/png;base64,AAAA"></p>'
    "<ul><li><strong>one</strong></li></ul></body></html>"
)

# Each of these made the old check say "fine" while Chrome fetched or ran something (measured in Chrome).
BYPASSES = {
    "abrupt comment": f"<!--><iframe src={SECRET}></iframe>-->",
    "abrupt comment dash": f"<!---><iframe src={SECRET}></iframe>-->",
    "comment closed by bang": f"<!-- x --!><iframe src={SECRET}></iframe>-->",
    "unterminated comment": f"<!-- <iframe src={SECRET}></iframe>",
    "comment holding a tag": f"<!-- <iframe src={SECRET}> -->",
    "comment holding an angle": "<!-- a > b -->",
    "cdata section": f"<![CDATA[ > <iframe src={SECRET}></iframe> ]]>",
    "other declaration": f"<!ELEMENT x > <iframe src={SECRET}></iframe>",
    "processing instruction": f"<?x > <iframe src={SECRET}></iframe>",
    "svg style": f"<svg><style><iframe src={SECRET}></iframe></style></svg>",
    "svg embed": f"<svg><style><embed src={SECRET}></style></svg>",
    "svg image": f"<svg><style><img src={SECRET}></style></svg>",
    "math style": f"<math><style><iframe src={SECRET}></iframe></style></math>",
    "svg entity url": "<svg><style>a{background:&#117;rl(file:///etc/hosts)}</style></svg>",
    "svg set href": f"<svg><a><set attributeName=href to={SECRET}></a></svg>",
    "style end with attribute": f"<style></style foo><iframe src={SECRET}></iframe>",
    "style end with slash": f"<style></style/><iframe src={SECRET}></iframe>",
    "title hiding head": "<title>a <head></title>",
    "title hiding a tag": f"<title><iframe src={SECRET}></title>",
    "embed": f"<embed src={SECRET}>",
    "object": f"<object data={SECRET}></object>",
    "iframe": f"<iframe src={SECRET}></iframe>",
    "iframe slash attribute": f"<iframe/src={SECRET}></iframe>",
    "frame": f"<frameset><frame src={SECRET}></frameset>",
    "script": "<script>document.write(1)</script>",
    "script uppercase": "<SCRIPT SRC=x.js></SCRIPT>",
    "link": '<link rel=stylesheet href="https://evil.example/a.css">',
    "base": '<base href="file:///etc/">',
    "meta refresh": f'<meta http-equiv=refresh content="0;url={SECRET}">',
    "meta refresh uppercase": f'<META HTTP-EQUIV="Refresh" CONTENT="0;url={SECRET}">',
    "form": '<form action="https://evil.example/"><input name=a></form>',
    "img file": f"<img src={SECRET}>",
    "img remote": '<img src="https://evil.example/p.png">',
    "img relative": '<img src="../../profile/x.png">',
    "img srcset": f'<img srcset="{SECRET} 1x">',
    "img svg data": '<img src="data:image/svg+xml;base64,AAAA">',
    "css url file": f"<div style='background:url({SECRET})'>x</div>",
    "css url data text": "<div style=\"background:url('data:text/html,<p>x')\">x</div>",
    "css import": "<style>@import 'x.css';</style>",
    "css import url": "<style>@import url(https://evil.example/a.css);</style>",
    "css url in style": f"<style>a{{background:url({SECRET})}}</style>",
    "css escaped url": r"<style>a{background:\75rl(file:///etc/hosts)}</style>",
    "css entity url in attribute": "<div style=\"background:&#117;rl(file:///etc/hosts)\">x</div>",
    "css font face": f"<style>@font-face{{font-family:x;src:url({SECRET})}}</style>",
    "event handler": '<body onload="x()">y</body>',
    "anchor file": f'<a href="{SECRET}">x</a>',
    "anchor javascript": '<a href="javascript:alert(1)">x</a>',
    "anchor entity scheme": '<a href="&#102;ile:///etc/hosts">x</a>',
    "anchor relative": '<a href="../../profile/fact-sheet.md">x</a>',
    "background attribute": f"<table background={SECRET}><tr><td>x</td></tr></table>",
    "video": f"<video src={SECRET}></video>",
    "template": f"<template><iframe src={SECRET}></iframe></template>",
    "noscript": f"<noscript><iframe src={SECRET}></iframe></noscript>",
    "textarea": f"<textarea><iframe src={SECRET}></iframe></textarea>",
    "scheme anywhere": f"<p>{SECRET}</p>",
    "javascript url in text": "<p>javascript:alert(1)</p>",
    "anchor javascript spaced": '<a href=" javascript: alert(1)">x</a>',
    "anchor javascript unquoted": "<a href=javascript:alert(1)>x</a>",
    "anchor javascript space after colon": '<a href="javascript: alert(1)">x</a>',
    "anchor file spaced equals": f'<a href = "file: {SECRET}">x</a>',
    "anchor javascript newline equals": '<a href\n=\n"javascript:alert(1)">x</a>',
    "data attribute with scheme": '<div data-x="vbscript: x">y</div>',
    "chrome internal in attribute": '<a href="chrome://settings">x</a>',
    "view-source in attribute": '<a href="view-source:https://x.example">x</a>',
    "blob in img": '<img src="blob:https://x.example/id">',
    "ftp in anchor": '<a href="ftp://x.example/a">x</a>',
    "filesystem in attribute": '<p title="filesystem: x">y</p>',
}

# Ordinary resume wording: a skills label, a tool name or a protocol name followed by a colon is text, not a URL.
PLAIN_TEXT_WITH_SCHEME_WORDS = {
    "javascript skills line": "<p><b>Languages:</b> JavaScript: React, Node; TypeScript: Next.js</p>",
    "chrome label": "<p>Chrome: built an extension used by 300+ people</p>",
    "ftp": "<p>Replaced FTP: moved to managed file transfer</p>",
    "label closing tag": "<p><b>Chrome:</b> extensions</p><p><strong>JavaScript:</strong> React</p><p><i>Blob:</i> storage</p>",
    "file label": "<p>File: the review checklist</p>",
    "all words": "<p>Skills: JavaScript: React. Chrome: extensions. FTP: legacy. Blob: storage. Profile: x. Filesystem: ext4.</p>",
    "view source label": "<p>View-source: how teams learn</p>",
    "vbscript label": "<p>VBScript: retired in 2024</p>",
    "colon at end of text": "<p>Platforms: JavaScript:</p>",
}


def page(body: str) -> str:
    return CLEAN.replace("</body>", body + "</body>")


def test_a_clean_resume_passes():
    assert html_safety.html_problems(CLEAN) == []


@pytest.mark.parametrize("kind", sorted(PLAIN_TEXT_WITH_SCHEME_WORDS))
def test_body_text_that_names_a_scheme_with_a_colon_is_not_refused(kind):
    assert html_safety.html_problems(page(PLAIN_TEXT_WITH_SCHEME_WORDS[kind])) == [], kind


@owner_data.owner_instance("profile/resumes/archetypes")
def test_the_real_archetype_resumes_with_a_skills_line_of_scheme_words_pass():
    root = Path(__file__).parent.parent / "profile" / "resumes"
    for html in sorted(root.glob("archetypes/*/resume.html")) + [root / "master-exec" / "resume.html"]:
        text = html.read_text(encoding="utf-8")
        assert "</body>" in text
        with_line = text.replace("</body>", "<p><b>Tools:</b> JavaScript: React; Chrome: extensions; FTP: legacy</p></body>")
        assert html_safety.html_problems(with_line) == [], html


@owner_data.owner_instance("profile/resumes/archetypes")
def test_the_real_archetype_and_master_resumes_pass():
    root = Path(__file__).parent.parent / "profile" / "resumes"
    pages = sorted(root.glob("archetypes/*/resume.html")) + [root / "master-exec" / "resume.html"]
    assert len(pages) == 5
    for html in pages:
        assert html_safety.html_problems(html.read_text(encoding="utf-8")) == [], html


@pytest.mark.parametrize("kind", sorted(BYPASSES))
def test_each_bypass_is_refused(kind):
    assert html_safety.html_problems(page(BYPASSES[kind])), kind


@pytest.mark.parametrize("kind", sorted(BYPASSES))
def test_each_bypass_is_refused_even_before_html_or_head(kind):
    assert html_safety.html_problems(BYPASSES[kind] + CLEAN), kind


@pytest.mark.parametrize("comment", ["<!-- a plain note -->", "<!---->", "<!-- two -- dashes -->", "<!--\nmulti\nline\n-->"])
def test_a_plain_text_comment_is_allowed_and_removed(comment):
    text = page(comment)
    assert html_safety.html_problems(text) == []
    cleaned, problems = html_safety.prepare(text)
    assert problems == [] and "<!--" not in cleaned and "-->" not in cleaned


def test_removing_a_comment_cannot_glue_a_tag_together():
    cleaned, problems = html_safety.prepare(page(f"<ifr<!-- x -->ame src={SECRET}></iframe>"))
    assert problems


def test_the_prepared_text_is_what_was_checked():
    cleaned, problems = html_safety.prepare(CLEAN)
    assert problems == [] and cleaned == CLEAN


def test_a_page_the_parser_cannot_read_is_refused():
    assert html_safety.html_problems("<a href='x" + "\x00" * 3)
