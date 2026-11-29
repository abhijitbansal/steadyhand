"""Hosted-site guard: `site/` never gains pairing, extension or local-only routes.

`find_pairing_references(site_dir)` reuses the walk and skips of `tests/test_isolation.py` (`_source_files`, so
`node_modules` and build output are skipped) and leaves out `*.test.*` files. It looks only at string literals (the
shape of an `href`, a `fetch` target, a header name or a route constant), never at code or comment prose, so `/find`
fires on `href="/find"` but not on `list.findIndex(...)` or on a comment that mentions it. Each rule is shown firing on a
planted tree (a guard that has only ever passed is unproven), then applied to the real `site/` tree.

Besides source files it reads `*.json`/`*.jsonc` under `site/content/` and the top-level config files of `site/`
(`package.json`, `wrangler.jsonc` ...; `package-lock.json` is skipped) with the route rule only. Route folders are judged
after dropping `(group)`, `[dynamic]`, `[[optional]]`, `[...catchall]` and `@slot` segments, so a local-only folder is found
under any wrapper.

The tripwire's limit: it reads names, not behaviour. A catch-all such as `app/[...slug]/page.tsx` that serves `/pair` at
run time from a slug, or a route built from a computed string, is invisible to it; the deploy gate and review cover that.
"""
from __future__ import annotations

import re
from pathlib import Path

import pytest

from tests.test_isolation import SITE, SKIP_DIRS, _source_files
from tests import owner_data

# a route path starts the literal, after an optional origin or a `${base}` template prefix, and ends at `/`, `?`, `#` or the end
ROUTE_PREFIX = r"""^(?:https?://[^/\s]+|\$\{[^}]*\})?"""
ROUTE_END = r"""(?:[/?#]|$)"""
LOCAL_PAGES = ("pair", "find", "doctor", "commit")
LOCAL_API = ("ext", "doctor", "git", "bank", "candidates")
ROUTE_RE = re.compile(
    ROUTE_PREFIX + r"/(?:(?:" + "|".join(LOCAL_PAGES) + r")|api/(?:" + "|".join(LOCAL_API) + r"))" + ROUTE_END
)
# header and token names are matched as whole words inside a literal (`x-jf-pair-token` is one word)
TOKEN_RE = re.compile(r"(?<![\w-])(?:x-jf-pair-token|pair-token)(?![\w-])", re.IGNORECASE)
STRING_RE = re.compile(r"""(["'`])(?P<body>(?:\\.|(?!\1)[^\\\n])*)\1""")
LINE_COMMENT_RE = re.compile(r"""(?:^|(?<=\s))//.*$""")
# folders anywhere under site/app (route groups, dynamic, catch-all and slot segments ignored) that would serve a local-only page or route
FORBIDDEN_API_PAIRS = tuple(("api", name) for name in LOCAL_API)
# files of site/ that are not source suffixes but can carry a route: JSON under content/, and the top-level config files
CONFIG_SKIP_NAMES = {"package-lock.json"}
CONFIG_SUFFIXES = {".json", ".jsonc"}
# the words, at a word start or after a lowercase letter (showPairCard), but not "repair" or "compair"
SHARED_MC_FORBIDDEN_WORDS = re.compile(
    r"\b(?:[Ee]xtension|EXTENSION|[Pp]air|PAIR|[Uu]npaired)|(?<=[a-z])(?:Extension|Pair|Unpaired)"
    r"|_(?:[Ee]xtension|EXTENSION|[Pp]air|PAIR|[Uu]npaired|UNPAIRED)"
)


def _strip_comments(text: str) -> str:
    """Drop `/* ... */` blocks and trailing or whole-line `//` comments, keeping line numbers."""
    text = re.sub(r"/\*.*?\*/", lambda m: "\n" * m.group(0).count("\n"), text, flags=re.DOTALL)
    return "\n".join(LINE_COMMENT_RE.sub("", line) for line in text.split("\n"))


def _is_test_file(path: Path) -> bool:
    return ".test." in path.name


def _is_wrapper_segment(segment: str) -> bool:
    """`(group)`, `[dynamic]`, `[[optional]]`, `[...catchall]` and `@slot` add no path segment of their own to a route."""
    return (segment.startswith("(") and segment.endswith(")")) or (segment.startswith("[") and segment.endswith("]")) or segment.startswith("@")


def _forbidden_folders(site_dir: Path) -> list[str]:
    app = site_dir / "app"
    if not app.is_dir():
        return []
    problems = []
    for directory in sorted(p for p in app.rglob("*") if p.is_dir()):
        rel = directory.relative_to(site_dir)
        if SKIP_DIRS & set(rel.parts):
            continue
        parts = tuple(p for p in rel.parts[1:] if not _is_wrapper_segment(p))
        named = any(part in LOCAL_PAGES for part in parts)
        api = any(pair in FORBIDDEN_API_PAIRS for pair in zip(parts, parts[1:]))
        if named or api:
            problems.append(f"{rel.as_posix()}: forbidden local-only route folder")
    return problems


def _config_files(site_dir: Path):
    """JSON under site/content/ and the top-level files of site/ that are not source suffixes (the source walk has the rest)."""
    for path in sorted(site_dir.rglob("*")):
        if not path.is_file() or path.suffix not in CONFIG_SUFFIXES or path.name in CONFIG_SKIP_NAMES:
            continue
        rel = path.relative_to(site_dir)
        if SKIP_DIRS & set(rel.parts):
            continue
        if rel.parts[0] == "content" or len(rel.parts) == 1:
            yield path


def find_pairing_references(site_dir: Path) -> list[str]:
    """`file:line: message` for every site/ route folder or string literal that names a pairing or local-only route."""
    problems = _forbidden_folders(site_dir)
    for path in _source_files(site_dir):
        if _is_test_file(path):
            continue
        rel = path.relative_to(site_dir).as_posix()
        text = _strip_comments(path.read_text(encoding="utf-8", errors="replace"))
        for number, line in enumerate(text.splitlines(), start=1):
            for literal in STRING_RE.finditer(line):
                body = literal.group("body")
                if ROUTE_RE.search(body):
                    problems.append(f"{rel}:{number}: local-only route {body!r}")
                elif TOKEN_RE.search(body):
                    problems.append(f"{rel}:{number}: pairing token name in {body!r}")
    for path in _config_files(site_dir):
        rel = path.relative_to(site_dir).as_posix()
        text = _strip_comments(path.read_text(encoding="utf-8", errors="replace"))
        for number, line in enumerate(text.splitlines(), start=1):
            for literal in STRING_RE.finditer(line):
                if ROUTE_RE.search(literal.group("body")):
                    problems.append(f"{rel}:{number}: local-only route {literal.group('body')!r}")
    return problems


@owner_data.requires_site
def test_site_has_no_pairing_or_local_routes():
    assert SITE.is_dir()
    assert find_pairing_references(SITE) == []


@pytest.mark.parametrize(
    "name,body",
    [
        ("pair.ts", 'export const R = "/pair";'),
        ("pair_query.tsx", 'const a = <a href="/pair?x=1">x</a>;'),
        ("token.ts", "const t = 'pair-token';"),
        ("header.ts", 'fetch(u, { headers: { "x-jf-pair-token": t } });'),
        ("header_mixed_case.ts", 'fetch(u, { headers: { "X-JF-Pair-Token": t } });'),
        ("token_upper.ts", "const t = 'PAIR-TOKEN';"),
        ("ext.ts", "fetch(`${base}/api/ext/ping`);"),
        ("doctor_api.ts", 'fetch("/api/doctor");'),
        ("git.ts", 'fetch("/api/git/status");'),
        ("bank.ts", "fetch('/api/bank/value', { method: 'POST' });"),
        ("candidates.ts", 'fetch("/api/candidates/accept");'),
        ("find.tsx", 'const a = <a href="/find">Find</a>;'),
        ("find_sub.ts", 'router.push("/find/run-1");'),
        ("doctor.ts", 'redirect("/doctor");'),
        ("commit.ts", 'const next = "/commit";'),
        ("origin.ts", 'fetch("http://127.0.0.1:4827/pair");'),
        ("js_file.mjs", 'export default "/api/ext/run";'),
    ],
)
def test_each_reference_rule_fires_on_a_planted_tree(tmp_path, name, body):
    site = tmp_path / "site"
    (site / "lib").mkdir(parents=True)
    (site / "lib" / name).write_text(body + "\n", encoding="utf-8")
    found = find_pairing_references(site)
    assert [f for f in found if f.startswith(f"lib/{name}:1:")], found


@pytest.mark.parametrize(
    "folder",
    [
        "pair", "doctor", "find", "commit", "api/ext", "api/doctor", "api/git", "api/bank", "api/candidates", "(group)/pair",
        "[locale]/pair", "@modal/pair", "(g)/[x]/pair", "mc/pair", "mc/find/run", "[[...opt]]/doctor", "[...rest]/commit",
        "mc/api/git", "api/[v]/bank", "(g)/api/@slot/ext",
    ],
)
def test_each_forbidden_route_folder_fires(tmp_path, folder):
    site = tmp_path / "site"
    (site / "app" / folder).mkdir(parents=True)
    found = find_pairing_references(site)
    assert [f for f in found if "forbidden local-only route folder" in f], found


@pytest.mark.parametrize(
    "rel,body",
    [
        ("content/story.json", '{"cta": {"href": "/pair"}}'),
        ("content/nested/page.json", '{"link": "http://127.0.0.1:4827/pair?x=1"}'),
        ("content/chrome.jsonc", '{\n  // a comment\n  "next": "/doctor"\n}'),
        ("wrangler.jsonc", '{ "routes": ["/api/ext/ping"] }'),
        ("package.json", '{ "homepage": "/commit" }'),
        ("custom.config.mjs", 'export default { redirect: "/find/run-1" };'),
    ],
)
def test_json_content_and_top_level_config_are_scanned_with_the_route_rule(tmp_path, rel, body):
    site = tmp_path / "site"
    target = site / rel
    target.parent.mkdir(parents=True)
    target.write_text(body + "\n", encoding="utf-8")
    found = find_pairing_references(site)
    assert [f for f in found if f.startswith(f"{rel}:") and "local-only route" in f], found


def test_unrelated_words_comments_tests_and_skipped_dirs_do_not_fire(tmp_path):
    site = tmp_path / "site"
    (site / "lib").mkdir(parents=True)
    (site / "node_modules" / "pkg").mkdir(parents=True)
    (site / ".wrangler" / "tmp").mkdir(parents=True)
    (site / "app" / "mc").mkdir(parents=True)
    (site / "app" / "c" / "[token]").mkdir(parents=True)
    for benign in ("[...slug]", "[[...opt]]/about", "@modal/photo", "(g)/[x]/about", "mc/finder", "mc/paired", "api/links", "api/ext-like"):
        (site / "app" / benign).mkdir(parents=True)
    (site / "content").mkdir()
    (site / "content" / "story.json").write_text('{"note": "/findings and /pairing-token-free", "u": "https://example.com/finder"}\n', encoding="utf-8")
    (site / "package-lock.json").write_text('{"resolved": "/pair"}\n', encoding="utf-8")
    (site / "lib" / "ok.ts").write_text(
        "const i = rows.findIndex((r) => r.id === id);\n"
        "const a = needles.find((n) => n.ok);\n"
        "// the /find page lives in local/, and the '/pair' token never reaches here\n"
        "/* GET /api/ext/ping and '/doctor' are local-only\n   '/commit' too */\n"
        "const note = 'repair /compair /findings /doctors /commits /pairing-token-free';\n"
        'import { x } from "@/lib/find";\nimport { y } from "./pair";\n'
        'const link = "/mc"; const c = "/c/abc"; const api = "/api/links"; const d = "/api/ext-like";\n'
        "const url = 'https://example.com/finder'; // trailing '/find' comment\n",
        encoding="utf-8",
    )
    (site / "lib" / "ok.test.ts").write_text('expect(href).toBe("/pair");\n', encoding="utf-8")
    (site / "node_modules" / "pkg" / "i.js").write_text('fetch("/api/ext/ping");\n', encoding="utf-8")
    (site / ".wrangler" / "tmp" / "worker.js").write_text('fetch("/pair");\n', encoding="utf-8")
    assert find_pairing_references(site) == []


def _shared_mc_offenders(components_dir: Path) -> list[str]:
    offenders = []
    for path in sorted(components_dir.rglob("*.ts*")):
        if not path.is_file():
            continue
        rel = path.relative_to(components_dir).as_posix()
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
            if SHARED_MC_FORBIDDEN_WORDS.search(line):
                offenders.append(f"{rel}:{number}: {line.strip()}")
    return offenders


@owner_data.requires_site
def test_shared_mc_components_never_mention_the_extension():
    """The /mc components are shared with the local manager; local-only hints live under local/."""
    components = SITE / "components" / "mc"
    assert list(components.glob("*.tsx")), "site/components/mc/*.tsx not found"
    assert _shared_mc_offenders(components) == []


def test_shared_mc_rule_reads_every_ts_and_tsx_file_and_catches_underscore_and_unpaired_spellings(tmp_path):
    nested = tmp_path / "deep" / "er"
    nested.mkdir(parents=True)
    (nested / "helpers.ts").write_text("export const show_pair = true;\n", encoding="utf-8")
    (nested / "Row.test.tsx").write_text("const x = isUnpaired;\n", encoding="utf-8")
    (tmp_path / "Hint.ts").write_text("const label = 'unpaired';\n", encoding="utf-8")
    (tmp_path / "Env.ts").write_text("const PAIR_TOKEN = 1;\nconst EXTENSION_ID = 2;\nconst m_extension = 3;\n", encoding="utf-8")
    (tmp_path / "Fine.ts").write_text("const repair = 1; const compair = 2; const prepaired = 3;\n", encoding="utf-8")
    found = _shared_mc_offenders(tmp_path)
    for expected in ("deep/er/helpers.ts:1", "deep/er/Row.test.tsx:1", "Hint.ts:1", "Env.ts:1", "Env.ts:2", "Env.ts:3"):
        assert any(f.startswith(expected) for f in found), (expected, found)
    assert not any(f.startswith("Fine.ts") for f in found), found


def test_shared_mc_rule_fires_on_a_planted_component(tmp_path):
    (tmp_path / "Hint.tsx").write_text("export const Hint = () => <p>Install the Extension</p>;\n", encoding="utf-8")
    (tmp_path / "Card.tsx").write_text("const showPairCard = true;\nconst pair = 1;\n", encoding="utf-8")
    (tmp_path / "Fine.tsx").write_text("const repair = 1; const compair = 2; const rows = [];\n", encoding="utf-8")
    found = _shared_mc_offenders(tmp_path)
    assert any(f.startswith("Hint.tsx:1") for f in found)
    assert any(f.startswith("Card.tsx:1") for f in found) and any(f.startswith("Card.tsx:2") for f in found)
    assert not any(f.startswith("Fine.tsx") for f in found)
