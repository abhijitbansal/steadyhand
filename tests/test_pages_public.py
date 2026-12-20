"""Nothing private reaches the public showcase site. A Pages site is public even from a private repo.

Each failure names a file and a term index, never the term, so a CI log cannot carry a private word. The planted tests show each guard firing.
The films' pixels are not scanned: their text comes from `pages/film/motion.json` and `pages/film-how/motion.json`, which are, and their screens come from the fictional workspace.
"""
from __future__ import annotations

import json
import os
import re
from pathlib import Path

import pytest
import yaml

from jobfinder.comp_scan import comp_findings

REPO = Path(__file__).resolve().parent.parent
# The owner's files: in the private repository this file sits in template/overlay/tests/, so walk up to the folder that holds both
# profile/owner.yaml and template/overlay/. A copy of the template has a profile/ too once /jf-start has run (the starter's "Your Name",
# then the person's own), so profile/ alone is no owner marker: there the owner-term checks have nothing to look for and skip.
OWNER_ROOT = next((p for p in Path(__file__).resolve().parents
                   if (p / "profile" / "owner.yaml").is_file() and (p / "template" / "overlay").is_dir()), None)
owner_repo_only = pytest.mark.skipif(OWNER_ROOT is None, reason="no owner data here: a template copy's own profile is not the owner's")
PAGES = REPO / "pages"
DIST = PAGES / "dist"
TEXT_SUFFIXES = {".html", ".js", ".css", ".json", ".txt"}
PUBLISHED_SUFFIXES = TEXT_SUFFIXES - {".json"} | {".woff", ".woff2", ".mp4", ".jpg"}
SKIP_DIRS = {"node_modules", "dist", "out"}
SKIP_FILES = {"package-lock.json"}
# Products the site names as tools it uses. They are not read as "jobs I am looking at", whatever the tracker holds.
TOOL_NAMES = {"Anthropic", "Ashby", "Chrome", "Claude", "Cloudflare", "Gmail", "GitHub", "Google", "Greenhouse", "Lever", "LinkedIn"}
LARGE_MONEY = re.compile(r"\$\s?\d{2,3}[,.]?\d*\s?k\b|\$\s?\d{3}|\b\d{3},000\b", re.I)  # catches 250k, $250 and 250,000; plain coordinates in code do not match
ROBOTS = re.compile(r'<meta name="robots" content="noindex,nofollow,noarchive,nosnippet,noimageindex">')
# Owner ruling 2026-11-05: the only two addresses that may carry the account name. Link previews need the site's own
# absolute address (the name is already in it, ruling 2026-11-04), and the films credit make-motion by link.
SITE_URL = "https://abhijitbansal.github.io/steadyhand/"
MAKE_MOTION_URL = "https://abhijitbansal.github.io/claude-skills/features/portable-artifacts.html#showcase-motion"
# Owner rulings 2026-12-19: the showcase's Get Steadyhand action links the repository itself, and its issue links open the
# repository's new-issue chooser; each by that whole address only.
REPO_URL = "https://github.com/abhijitbansal/steadyhand"
ISSUES_URL = f"{REPO_URL}/issues/new/choose"
ALLOWED_URLS = (SITE_URL, f"{SITE_URL}guide/", f"{SITE_URL}og-image.jpg", MAKE_MOTION_URL, REPO_URL, ISSUES_URL)
ALLOWED_TAG_VALUE = re.compile(r'(?:content|href)="(?:' + "|".join(re.escape(url) for url in ALLOWED_URLS) + r')"')
ACCOUNT = SITE_URL.split("//")[1].split(".")[0]  # the account in the allowed address, never written out
SHARE_IMAGE = PAGES / "public" / "og-image.jpg"
SHARE_TITLES = {"index.html": "Steadyhand: A Working Job Search You Can Take Apart", "guide/index.html": "Steadyhand User Guide"}
SMALL_WORDS = {"a", "an", "and", "as", "at", "for", "in", "of", "on", "or", "the", "to"}


def _owner_terms() -> list[str]:
    """The owner's name, file stem and handle (profile/owner.yaml) and the current employer's words (profile/employer.json): read
    from the owner's own files, so this test names none of them. Empty in a template copy, which has neither file."""
    terms: list[str] = []
    if OWNER_ROOT is None:
        return terms
    owner_file, employer_file = OWNER_ROOT / "profile" / "owner.yaml", OWNER_ROOT / "profile" / "employer.json"
    if owner_file.is_file():
        data = yaml.safe_load(owner_file.read_text()) or {}
        name = str(data.get("display_name") or "")
        terms += [name.lower(), *name.lower().split(), str(data.get("file_stem") or "").lower(), str(data.get("github_handle") or "").lower()]
    if employer_file.is_file():
        data = json.loads(employer_file.read_text())
        terms += [str(data.get("name") or "").lower(), *data.get("company_words", []), *data.get("brand_words", []), *data.get("domains", [])]
    return [t for t in terms if t]


def _confidential_terms() -> list[str]:
    path = OWNER_ROOT / "profile" / "confidential-terms.txt" if OWNER_ROOT else None
    extra = path.read_text().splitlines() if path and path.is_file() else []
    return [*_owner_terms(), *(t.strip() for t in extra if t.strip() and not t.startswith("#"))]


def _tracked_companies(root: Path | None = None) -> list[str]:
    """Every company on the owner's tracker or candidate lists: the jobs being looked at. [] without an owner (a template copy:
    the person's own jobs are theirs to track, whatever the showcase names)."""
    root = root or OWNER_ROOT
    if root is None:
        return []
    names = set()
    for job in sorted((root / "tracker" / "jobs").glob("*/job.md")):
        head = job.read_text().split("---")[1]
        names.add(str(yaml.safe_load(head).get("company") or "").strip())
    for run in sorted((root / "tracker" / "candidates").glob("*/candidates.json")):
        items = json.loads(run.read_text())
        items = items.get("items", []) if isinstance(items, dict) else items
        names.update(str(i.get("company") or "").strip() for i in items if isinstance(i, dict))
    ignored = root / "tracker" / "ignored.yaml"
    if ignored.is_file():
        entries = yaml.safe_load(ignored.read_text()) or []
        entries = entries.get("entries", entries.get("ignored", [])) if isinstance(entries, dict) else entries
        names.update(str(e.get("company") or "").strip() for e in entries if isinstance(e, dict))
    watchlist = root / "research" / "companies.yaml"
    if watchlist.is_file():
        def walk(node):
            if isinstance(node, dict):
                names.update(str(node[k]).strip() for k in ("company", "name") if node.get(k))
                for value in node.values():
                    walk(value)
            elif isinstance(node, list):
                for value in node:
                    walk(value)
        walk(yaml.safe_load(watchlist.read_text()))
    return sorted(n for n in names if len(n) > 1 and n not in TOOL_NAMES)


def _text_files(root: Path, *, built: bool) -> list[Path]:
    paths = [p for p in sorted(root.rglob("*")) if p.is_file() and p.suffix in TEXT_SUFFIXES and p.name not in SKIP_FILES]
    return paths if built else [p for p in paths if not SKIP_DIRS & set(p.relative_to(root).parts)]


def _without_allowed_urls(path: Path, text: str) -> str:
    """Only a page's tag attribute holding a whole listed address is exempt: never visible text, a script or film source.

    The address becomes a space, so removing it cannot join the words on either side."""
    return ALLOWED_TAG_VALUE.sub(" ", text) if path.suffix == ".html" else text


def leaks(paths: list[Path], terms: list[str], *, ignorecase: bool = True) -> list[str]:
    """Return 'path: term index' only, so a failure never prints a private term."""
    flags = re.I if ignorecase else 0
    found = []
    for path in paths:
        text = _without_allowed_urls(path, path.read_text(errors="ignore"))
        found += [f"{path}: term {i}" for i, term in enumerate(terms) if re.search(rf"\b{re.escape(term)}\b", text, flags)]
    return found


def _money(paths: list[Path]) -> list[str]:
    return [str(p) for p in paths if LARGE_MONEY.search(p.read_text(errors="ignore"))]


def _own_built_text() -> list[Path]:
    """Every built text file: the HTML, CSS and the page script (the smooth-scroll library is bundled into it)."""
    return _text_files(DIST, built=True)


def _require_dist() -> None:
    if not DIST.is_dir():
        if os.environ.get("PAGES_DIST_REQUIRED"):
            pytest.fail("pages/dist is missing; CI runs this after the build")
        pytest.skip("pages/dist is not built here")


def test_term_guard_fires_on_a_planted_term(tmp_path):
    page = tmp_path / "index.html"
    page.write_text("Built at Vandelay.")
    assert leaks([page], ["vandelay"]) == [f"{page}: term 0"]


def test_term_guard_allows_the_named_addresses_in_a_page_tag(tmp_path):
    page = tmp_path / "index.html"
    page.write_text(
        f'<meta property="og:url" content="{SITE_URL}"><meta property="og:url" content="{SITE_URL}guide/">'
        f'<meta property="og:image" content="{SITE_URL}og-image.jpg"><a href="{MAKE_MOTION_URL}">credit</a>'
    )
    assert leaks([page], [ACCOUNT]) == []


@pytest.mark.parametrize(
    "text",
    [
        f"https://{ACCOUNT}.github.io/claude-skills/",
        f"https://{ACCOUNT}.com/",
        f'<a href="{SITE_URL}private-notes.html">x</a>',
        f'<a href="{SITE_URL}../">x</a>',
        f'<a href="{SITE_URL}?who=x">x</a>',
        f'<a href="{MAKE_MOTION_URL}-extra">x</a>',
        f"<p>Site: {SITE_URL}</p>",
    ],
)
def test_term_guard_fires_on_any_other_use_of_the_name(tmp_path, text):
    page = tmp_path / "index.html"
    page.write_text(text)
    assert leaks([page], [ACCOUNT]) == [f"{page}: term 0"]


def test_term_guard_does_not_let_a_removed_address_join_two_words(tmp_path):
    page = tmp_path / "index.html"
    page.write_text(f'xcontent="{SITE_URL}"vandelay')
    assert leaks([page], ["vandelay"]) == [f"{page}: term 0"]


@pytest.mark.parametrize("name", ["tools.js", "motion.json", "scene.txt", "style.css"])
def test_term_guard_allows_no_address_outside_a_page(tmp_path, name):
    source = tmp_path / name
    source.write_text(f'<meta content="{SITE_URL}">')
    assert leaks([source], [ACCOUNT]) == [f"{source}: term 0"]


def test_money_guard_fires_on_a_salary_but_not_a_run_cap(tmp_path):
    salary, cap = tmp_path / "a.html", tmp_path / "b.html"
    salary.write_text("Asking $250,000 base")
    cap.write_text("Budget 5 USD, 0.50 USD")
    assert _money([salary, cap]) == [str(salary)]


def test_company_reader_finds_jobs_and_candidates(tmp_path):
    job = tmp_path / "tracker" / "jobs" / "x"
    job.mkdir(parents=True)
    (job / "job.md").write_text("---\ncompany: Secret Co\n---\n")
    run = tmp_path / "tracker" / "candidates" / "r"
    run.mkdir(parents=True)
    (run / "candidates.json").write_text(json.dumps({"items": [{"company": "Other Inc"}, {"company": "Lever"}]}))
    (tmp_path / "research").mkdir()
    (tmp_path / "research" / "companies.yaml").write_text("companies:\n- name: Watched Ltd\n")
    (tmp_path / "tracker" / "ignored.yaml").write_text("- company: Skipped Corp\n")
    assert _tracked_companies(tmp_path) == ["Other Inc", "Secret Co", "Skipped Corp", "Watched Ltd"]


@owner_repo_only
def test_public_site_has_no_owner_or_confidential_terms():
    assert leaks(_text_files(PAGES, built=False), _confidential_terms()) == []


@owner_repo_only
def test_public_site_names_no_tracked_company():
    assert leaks(_text_files(PAGES, built=False), _tracked_companies(), ignorecase=False) == []


def test_public_site_has_no_salary_like_amount():
    assert _money(_text_files(PAGES, built=False)) == []


def test_public_site_has_no_comp_figure():
    texts = {str(p): p.read_text(errors="ignore") for p in _text_files(PAGES, built=False)}
    findings = comp_findings(OWNER_ROOT or REPO, texts)  # the owner's answer bank, in the private repository; REPO (the overlay) has none
    if any("cannot run" in f or "could not run" in f for f in findings):
        pytest.skip("no private answers file or answer bank here (a template copy); the money check still runs")
    assert findings == []


def test_built_site_is_clean():
    _require_dist()
    paths = _own_built_text()
    assert leaks(paths, _confidential_terms()) == []
    assert leaks(paths, _tracked_companies(), ignorecase=False) == []
    assert _money(paths) == []
    # A bare figure carries no comma or dollar sign. Our own built text has no reason to hold a run of five or six digits.
    assert [str(p) for p in paths if re.search(r"(?<![\d.#-])\d{5,6}(?![\d.])", p.read_text(errors="ignore"))] == []
    assert [str(p) for p in paths if "<!--" in p.read_text(errors="ignore") and p.suffix == ".html"] == []


def test_built_site_has_no_comp_figure():
    _require_dist()
    findings = comp_findings(OWNER_ROOT or REPO, {str(p): p.read_text(errors="ignore") for p in _own_built_text()})
    if any("cannot run" in f or "could not run" in f for f in findings):
        pytest.skip("no private answers file here; the number checks still run")
    assert findings == []


def test_built_site_holds_only_expected_file_types():
    _require_dist()
    assert [str(p) for p in sorted(DIST.rglob("*")) if p.is_file() and p.suffix not in PUBLISHED_SUFFIXES] == []


def test_built_films_carry_no_authoring_metadata():
    _require_dist()
    films = sorted(DIST.glob("*.mp4"))
    assert [p.name for p in films] == ["film.mp4", "how-it-works.mp4"]
    assert [p.name for p in films if b"claude-" in p.read_bytes() or b"make-motion" in p.read_bytes()] == []


def _says_the_verb(paths: list[Path]) -> list[str]:
    """Kokoro reads a plain 'resume' as the verb (ri-ZOOM). Only the accented spelling gets REZ-oo-may."""
    return [str(p) for p in paths if re.search(r"\bresumes?\b", p.read_text(), re.I)]


def test_pronunciation_guard_fires_on_the_plain_spelling(tmp_path):
    verb, noun = tmp_path / "a.txt", tmp_path / "b.txt"
    verb.write_text("Drafts your resume.")
    noun.write_text("Drafts your résumé.")
    assert _says_the_verb([verb, noun]) == [str(verb)]


def test_narration_spells_the_noun_with_accents():
    assert _says_the_verb(sorted(PAGES.glob("film*/voice/*.txt"))) == []


def test_every_page_tells_crawlers_to_stay_out():
    sources = [PAGES / "index.html", PAGES / "guide" / "index.html"]
    assert [str(p) for p in sources if not ROBOTS.search(p.read_text())] == []
    assert (PAGES / "public" / "robots.txt").read_text() == "User-agent: *\nDisallow: /\n"


def test_every_built_page_tells_crawlers_to_stay_out():
    _require_dist()
    pages = sorted(DIST.rglob("*.html"))
    assert len(pages) == 2 and [str(p) for p in pages if not ROBOTS.search(p.read_text())] == []
    assert (DIST / "robots.txt").is_file() and not list(DIST.rglob("sitemap*"))


def _meta(html: str, attr: str, name: str) -> str | None:
    match = re.search(rf'<meta {attr}="{re.escape(name)}" content="([^"]*)">', html)
    return match.group(1) if match else None


def _is_title_case(title: str) -> bool:
    words = re.findall(r"[A-Za-z-]+", title)
    return bool(words) and words[0][0].isupper() and all(w[0].isupper() or w in SMALL_WORDS for w in words)


def _share_problems(html: str, title: str, url: str) -> list[str]:
    """Everything a link preview reads. Each problem names the tag, never its value."""
    want = {
        ("property", "og:title"): title,
        ("property", "og:url"): url,
        ("property", "og:type"): "website",
        ("property", "og:site_name"): "Steadyhand",
        ("property", "og:image"): f"{SITE_URL}og-image.jpg",
        ("property", "og:image:type"): "image/jpeg",
        ("property", "og:image:width"): "1200",
        ("property", "og:image:height"): "630",
        ("name", "twitter:card"): "summary_large_image",
    }
    problems = [name for (attr, name), value in want.items() if _meta(html, attr, name) != value]
    for attr, name in (("name", "description"), ("property", "og:description"), ("property", "og:image:alt")):
        text = _meta(html, attr, name) or ""
        if not text[:1].isupper() or not text.endswith("."):
            problems.append(name)
    if f"<title>{title}</title>" not in html:
        problems.append("title")
    return problems


def test_share_check_fires_on_a_lowercase_title_and_a_relative_image():
    html = '<meta property="og:title" content="job-finder"><meta property="og:image" content="./og-image.jpg">'
    problems = _share_problems(html, "Job Finder", SITE_URL)
    assert "og:title" in problems and "og:image" in problems


def test_share_check_names_every_tag_when_a_page_has_none():
    assert sorted(_share_problems("", "Job Finder", SITE_URL)) == sorted([
        "og:title", "og:url", "og:type", "og:site_name", "og:image", "og:image:type", "og:image:width",
        "og:image:height", "twitter:card", "description", "og:description", "og:image:alt", "title",
    ])


def test_title_case_check_fires_on_a_lowercase_word():
    assert not _is_title_case("Job Finder: a working job search")
    assert _is_title_case("Job Finder: A Working Job Search You Can Take Apart")


def test_every_page_unfurls_with_a_capitalised_title_and_an_absolute_image():
    for rel, title in SHARE_TITLES.items():
        html = (PAGES / rel).read_text()
        assert _is_title_case(title), rel
        assert _share_problems(html, title, SITE_URL + rel.removesuffix("index.html")) == [], rel


def _jpeg_size(data: bytes) -> tuple[int, int]:
    """Read width and height from a JPEG's start-of-frame marker."""
    assert data[:2] == b"\xff\xd8", "not a JPEG"
    at = 2
    while at < len(data):
        marker, length = data[at + 1], int.from_bytes(data[at + 2:at + 4])
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            return int.from_bytes(data[at + 7:at + 9]), int.from_bytes(data[at + 5:at + 7])
        at += 2 + length
    raise AssertionError("no start-of-frame marker")


def test_jpeg_size_reader_reports_a_wrong_size_and_refuses_other_files():
    frame = b"\xff\xc0\x00\x11\x08" + (630).to_bytes(2) + (800).to_bytes(2)
    assert _jpeg_size(b"\xff\xd8\xff\xe0\x00\x04ab" + frame) == (800, 630)
    with pytest.raises(AssertionError):
        _jpeg_size(b"\x89PNG")


def test_share_image_is_the_size_previews_expect():
    data = SHARE_IMAGE.read_bytes()
    assert _jpeg_size(data) == (1200, 630)
    assert len(data) < 1_000_000


def test_share_image_carries_no_metadata():
    data = SHARE_IMAGE.read_bytes()
    assert [m for m in (b"Exif\x00", b"http://", b"https://", b"/Users/") if m in data] == []


def test_built_pages_keep_the_share_tags_and_image():
    _require_dist()
    for rel, title in SHARE_TITLES.items():
        html = (DIST / rel).read_text()
        assert _share_problems(html, title, SITE_URL + rel.removesuffix("index.html")) == [], rel
    assert (DIST / "og-image.jpg").read_bytes() == SHARE_IMAGE.read_bytes()


def test_both_films_credit_make_motion_by_link():
    html = (PAGES / "index.html").read_text()
    for section in ("run", "built"):
        body = html.split(f'<section id="{section}">')[1].split("</section>")[0]
        assert f'<a class="tape" href="{MAKE_MOTION_URL}">Made with make-motion</a>' in body, section
        assert "Portable Artifacts" in body, section


def test_every_page_carries_the_beta_notice_and_says_it_is_public():
    for page in (PAGES / "index.html", PAGES / "guide" / "index.html"):
        text = page.read_text()
        assert "Beta testing" in text and "public and ready to install" in text, page


def test_no_page_says_the_repository_is_still_private_or_not_installable():
    """Release day: the repository is public and installable. These phrases were true before it, and would now be wrong."""
    stale = ("private today", "going public", "goes public", "nothing to install", "once it opens", "when it opens")
    pages = (PAGES / "index.html", PAGES / "guide" / "index.html")
    assert [f"{p.relative_to(PAGES)}: phrase {i}" for p in pages for i, s in enumerate(stale) if s in p.read_text().lower()] == []


def test_the_guide_walks_the_private_copy_and_jf_start_before_the_manager():
    html = (PAGES / "guide" / "index.html").read_text()
    setup = html.split('<section id="setup">')[1].split("</section>")[0]
    for step in ("git remote rename origin upstream", "gh repo create", "--private", "/jf-start"):
        assert step in setup, step
    assert setup.index("/jf-start") < setup.index("uv run jf local")


def test_pages_deploy_is_off_by_default_and_ships_only_the_build():
    workflow = (REPO / ".github" / "workflows" / "deploy-pages.yml").read_text()
    assert "vars.PAGES_DEPLOY_ENABLED == 'true'" in workflow
    assert "github.ref == 'refs/heads/main'" in workflow
    assert "path: pages/dist" in workflow
    assert "push:" not in workflow
    assert workflow.index("npm run build") < workflow.index("tests/test_pages_public.py") < workflow.index("upload-pages-artifact")


def _top_nav_is_a_page_level_sticky_bar(html_path: Path) -> None:
    html = html_path.read_text(encoding="utf-8")
    nav = html.index('<nav class="topnav"')
    # A sticky element sticks only inside its parent, so the bar must sit outside the hero and the guide head.
    for block in ('<header class="hero"', '<header class="guide-head"'):
        if block in html:
            assert nav < html.index(block), f"{html_path.name}: the menu bar is inside {block}"


def test_the_menu_bar_stays_on_screen():
    pages = Path(__file__).resolve().parent.parent / "pages"
    _top_nav_is_a_page_level_sticky_bar(pages / "index.html")
    _top_nav_is_a_page_level_sticky_bar(pages / "guide" / "index.html")
    css = (pages / "src" / "style.css").read_text(encoding="utf-8")
    rule = css[css.index(".topnav {"):]
    assert "position:sticky" in rule[: rule.index("}")] and "top:0" in rule[: rule.index("}")]


def test_stage_overlays_above_the_hero_let_clicks_through():
    """The closing line and the amber apron sit above the hero (z-index 7 and 6) while invisible at the top of the
    page. Without pointer-events: none the closing line covered Get Steadyhand and Watch the film, so neither link
    could be clicked."""
    css = (Path(__file__).resolve().parent.parent / "pages" / "src" / "style.css").read_text(encoding="utf-8")
    for selector in (".stage__close {", ".stage__apron {"):
        rule = css[css.index(selector):]
        assert "pointer-events: none" in rule[: rule.index("}")], f"{selector.rstrip(' {')} must not take clicks"


def test_the_showcase_says_steadyhand_not_the_old_name():
    """Phase 3: the showcase is Steadyhand's. The package path jobfinder/ is real code and may be named."""
    old = re.compile(r"job[- ]finder", re.I)
    sources = [PAGES / "index.html", PAGES / "guide" / "index.html", PAGES / "DESIGN.md", *sorted((PAGES / "src").glob("*.js"))]
    assert [str(p.relative_to(PAGES)) for p in sources if old.search(p.read_text(encoding="utf-8"))] == []
