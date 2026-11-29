"""The icon family: one mark on the hosted site, a local variant for the manager, PNGs for the extension toolbar.

Icons are tiny static files. This test pins their size budget, the manifest's four sizes (and that each file really is
that size), and that the SVGs carry nothing that runs or fetches. Pixels are checked by eye at commit time (a guard
cannot see a company name in an image).
"""
from __future__ import annotations

import json
import re
import struct
from pathlib import Path

import pytest
from tests import owner_data

REPO = Path(__file__).resolve().parent.parent
MAX_IMAGE_BYTES = 150 * 1024
SIZES = (16, 32, 48, 128)
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
APP_SURFACES = ("site", "local")
APPLE_SIZE = 180


def icon_dir(surface: str, name: str) -> Path:
    """Where a surface keeps an icon file. The hosted site's favicon.ico sits at the root (Cloudflare Access bypasses it);
    its icon.svg and apple-icon.png live under the Access-protected /mc segment, so case pages never link a path Access
    would answer with a login redirect. The local manager keeps all three in its app folder."""
    app = REPO / surface / "app"
    return app / "mc" if surface == "site" and name != "favicon.ico" else app

SVG_FORBIDDEN = (
    (re.compile(r"<\s*script", re.I), "a script element"),
    (re.compile(r"<\s*image\b", re.I), "an image element"),
    (re.compile(r"\b(xlink:)?href\s*=\s*[\"'](?!#)", re.I), "an external href"),
    (re.compile(r"url\(\s*[\"']?(?!#)", re.I), "an external url()"),
    (re.compile(r"\bon[a-z]+\s*=", re.I), "an event handler"),
    (re.compile(r"@import", re.I), "an @import"),
)


def icon_files() -> list[Path]:
    found: list[Path] = []
    for surface in APP_SURFACES:
        for ext in ("svg", "png", "ico"):
            found.extend(sorted((REPO / surface / "app").glob(f"*.{ext}")))
            if surface == "site":
                found.extend(sorted((REPO / surface / "app" / "mc").glob(f"*.{ext}")))
    found.extend(sorted((REPO / "extension" / "icons").glob("*.png")))
    return found


def png_size(path: Path) -> tuple[int, int]:
    head = path.read_bytes()[:24]
    assert head[:8] == PNG_MAGIC, f"{path} is not a PNG"
    return struct.unpack(">II", head[16:24])


def ico_sizes(path: Path) -> list[int]:
    data = path.read_bytes()
    reserved, kind, count = struct.unpack("<HHH", data[:6])
    assert (reserved, kind) == (0, 1), f"{path} is not an .ico"
    return [data[6 + 16 * i] or 256 for i in range(count)]


def svg_problems(text: str) -> list[str]:
    return [label for pattern, label in SVG_FORBIDDEN if pattern.search(text)]


@owner_data.requires_site
def test_every_icon_is_under_the_size_budget():
    files = icon_files()
    names = {f.relative_to(REPO).as_posix() for f in files}
    assert {"site/app/mc/icon.svg", "site/app/favicon.ico", "local/app/icon.svg", "extension/icons/icon-128.png"} <= names
    for path in files:
        assert path.stat().st_size < MAX_IMAGE_BYTES, f"{path} is over {MAX_IMAGE_BYTES} bytes"


def test_manifest_icons_exist_at_16_32_48_128():
    manifest = json.loads((REPO / "extension" / "manifest.json").read_text())
    for label, declared in (("icons", manifest.get("icons")), ("action.default_icon", manifest.get("action", {}).get("default_icon"))):
        assert declared is not None, f"manifest has no {label}"
        assert sorted(declared) == sorted(str(s) for s in SIZES), f"{label} sizes: {sorted(declared)}"
        for size, rel in declared.items():
            path = REPO / "extension" / rel
            assert path.is_file(), f"{label}[{size}] names a missing file: {rel}"
            assert png_size(path) == (int(size), int(size)), f"{rel} is not {size}x{size}"


@owner_data.requires_site
def test_svg_icons_carry_no_script_or_external_reference():
    for surface in APP_SURFACES:
        path = icon_dir(surface, "icon.svg") / "icon.svg"
        text = path.read_text()
        assert 'viewBox="0 0 32 32"' in text, f"{path} is not a 32x32 viewBox"
        assert svg_problems(text) == [], f"{path}: {svg_problems(text)}"


@pytest.mark.parametrize(
    "bad,label",
    [
        ("<svg><script>alert(1)</script></svg>", "a script element"),
        ('<svg><image href="data:image/png;base64,AA"/></svg>', "an image element"),
        ('<svg><a href="https://example.com"/></svg>', "an external href"),
        ('<svg><rect fill="url(https://example.com/x)"/></svg>', "an external url()"),
        ('<svg onload="x()"></svg>', "an event handler"),
    ],
)
def test_svg_check_catches_a_bad_icon(bad, label):
    assert label in svg_problems(bad)


def test_svg_check_accepts_a_local_gradient_reference():
    assert svg_problems('<svg viewBox="0 0 32 32"><rect fill="url(#g)"/></svg>') == []


@owner_data.requires_site
def test_each_app_ships_a_favicon_and_an_apple_touch_icon():
    for surface in APP_SURFACES:
        sizes = ico_sizes(icon_dir(surface, "favicon.ico") / "favicon.ico")
        assert {16, 32} <= set(sizes), f"{surface} favicon.ico sizes {sizes}"
        assert png_size(icon_dir(surface, "apple-icon.png") / "apple-icon.png") == (APPLE_SIZE, APPLE_SIZE)


@owner_data.requires_site
def test_the_hosted_root_links_only_the_favicon_and_the_other_icons_sit_under_mc():
    """Case pages and the not-found page are public; Access answers any path outside its bypass list with a login redirect."""
    app = REPO / "site" / "app"
    assert (app / "favicon.ico").is_file()
    for name in ("icon.svg", "apple-icon.png"):
        assert not (app / name).exists(), f"site/app/{name} would be linked from every public page"
        assert (app / "mc" / name).is_file(), f"site/app/mc/{name} is missing"
    stray = [p.name for p in app.iterdir() if p.is_file() and p.stem in ("icon", "apple-icon", "favicon", "opengraph-image", "twitter-image") and p.name != "favicon.ico"]
    assert stray == [], stray


ART_DIR = REPO / "site" / "art"
ART_EXTENSIONS = (".svg", ".webp", ".avif")
# The stylesheets that may reference the art. A url() there is bundled to /_next/static/media/, a path Access already bypasses
# (site/e2e/site.spec.ts BYPASSED), so the drawings need no new public path.
ART_CSS = (
    REPO / "site" / "app" / "globals.css",
    REPO / "site" / "app" / "c" / "[token]" / "case.css",
    REPO / "local" / "app" / "local.css",
    REPO / "extension" / "src" / "panel.css",
)
CSS_COMMENT = re.compile(r"/\*.*?\*/", re.S)


def css_rules(text: str) -> str:
    """A stylesheet without its comments: a file named only in a comment is not used."""
    return CSS_COMMENT.sub("", text)


def art_problems(folder: Path) -> list[str]:
    """Everything wrong with an art folder: a file over the budget, a file type the pages do not use, an SVG that runs or fetches."""
    problems: list[str] = []
    for path in sorted(p for p in folder.rglob("*") if p.is_file()):
        name = path.relative_to(folder).as_posix()
        if path.suffix.lower() not in ART_EXTENSIONS:
            problems.append(f"{name}: not one of {', '.join(ART_EXTENSIONS)}")
        if path.stat().st_size >= MAX_IMAGE_BYTES:
            problems.append(f"{name}: {path.stat().st_size} bytes, over {MAX_IMAGE_BYTES}")
        if path.suffix.lower() == ".svg":
            problems.extend(f"{name}: {label}" for label in svg_problems(path.read_text(errors="replace")))
    return problems


@owner_data.requires_site
def test_the_art_folder_is_within_budget_and_inert():
    files = [p for p in ART_DIR.rglob("*") if p.is_file()]
    assert files, f"{ART_DIR} has no art"
    assert art_problems(ART_DIR) == []


def unused_art(folder: Path, css: str) -> list[str]:
    rules = css_rules(css)
    return [p.name for p in sorted(folder.glob("*")) if p.is_file() and f"art/{p.name}" not in rules]


@owner_data.requires_site
def test_every_art_file_is_used_by_a_stylesheet():
    css = "\n".join(path.read_text() for path in ART_CSS)
    unused = unused_art(ART_DIR, css)
    assert unused == [], f"art files no stylesheet references: {unused}"


def test_an_art_file_named_only_in_a_comment_counts_as_unused(tmp_path):
    (tmp_path / "mark.svg").write_text('<svg viewBox="0 0 8 8"/>')
    assert unused_art(tmp_path, '/* see art/mark.svg */ .x { color: red; }') == ["mark.svg"]
    assert unused_art(tmp_path, '.x { mask: url("../art/mark.svg"); }') == []


def test_art_check_catches_an_oversized_file_a_wrong_type_and_a_script(tmp_path):
    (tmp_path / "big.webp").write_bytes(b"\0" * (200 * 1024))
    (tmp_path / "photo.jpg").write_bytes(b"\xff\xd8\xff")
    (tmp_path / "bad.svg").write_text('<svg viewBox="0 0 8 8"><script>alert(1)</script></svg>')
    (tmp_path / "remote.svg").write_text('<svg viewBox="0 0 8 8"><image href="https://example.com/a.png"/></svg>')
    found = art_problems(tmp_path)
    assert any(p.startswith("big.webp:") and "over" in p for p in found), found
    assert any(p.startswith("photo.jpg:") and "not one of" in p for p in found), found
    assert "bad.svg: a script element" in found
    assert "remote.svg: an image element" in found and "remote.svg: an external href" in found


@owner_data.requires_site
def test_the_local_icons_differ_from_the_site_icons():
    for name in ("icon.svg", "apple-icon.png", "favicon.ico"):
        site = (icon_dir("site", name) / name).read_bytes()
        local = (REPO / "local" / "app" / name).read_bytes()
        assert site != local, name
