"""Isolation guard: the hosted site never imports the local manager or the extension, and never ships them.

`find_violations(site_dir)` is a pure helper; the planted-import tests feed it bad trees so each rule is shown to fire
(a guard that has only ever passed is unproven), then `test_site_has_no_local_or_shell_imports` applies it to the real
`site/` tree. Relative specifiers are resolved against the importing file, so `../../local/x` from `site/app/` is caught
while a site-owned `./local` or `@/lib/local` is not.
"""
from __future__ import annotations

import json
import os
import re
from fnmatch import fnmatch
from pathlib import Path

import yaml
from tests import owner_data

REPO = Path(__file__).resolve().parent.parent
SITE = REPO / "site"
DEPLOY_WORKFLOW = REPO / ".github" / "workflows" / "deploy-site.yml"

SOURCE_SUFFIXES = {".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"}
SKIP_DIRS = {"node_modules", ".next", ".open-next", ".wrangler"}  # dependencies and (gitignored) build output, never source
SHELL_MODULES = {"child_process", "node:child_process"}
FORBIDDEN_TOP_DIRS = ("local", "extension", "examples")
OFF_LIMITS = ("local", "extension")
ALIASES = ("@local", "@extension")
# Playwright runners (site/e2e) shell out to seed local D1 and run `jf`; they are never bundled into the Worker.
SHELL_ALLOWED_DIRS = {"e2e"}
CONFIG_GLOBS = ("*.config.*", "wrangler.json", "wrangler.jsonc", "wrangler.toml")  # every build/test config file at site/ top level
# paths the hosted deploy must never trigger on
SAMPLE_PRIVATE_PATHS = ("local/lib/auth.ts", "local/app/page.tsx", "extension/src/api.js", "examples/workspace/README.md")

# every module specifier in a source file: `from "x"`, bare `import "x"`, dynamic `import("x")`, `require("x")`,
# `require.resolve("x")`, template literals, `new URL("x", import.meta.url)` and `/// <reference path="x" />`
SPECIFIER_RE = re.compile(
    r"""(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire(?:\.resolve)?\s*\(\s*|\bnew\s+URL\s*\(\s*|\breference\s+path\s*=\s*)"""
    r"""(?P<q>["'`])(?P<spec>[^"'`\n]+)(?P=q)""",
)
PATH_CALL_RE = re.compile(r"""path\.(?:join|resolve)|["']\.\.["']""")
STRING_LITERAL_RE = re.compile(r"""(["'`])(?P<body>[^"'`\n]*)\1""")


def _segments(text: str) -> list[str]:
    return [s for s in re.split(r"[\\/]", text) if s]


def _reaches_private_dir(spec: str, file: Path, site_dir: Path) -> bool:
    """True when a specifier resolves outside `site_dir` into local/ or extension/ (alias, bare or relative)."""
    segments = _segments(spec)
    if not segments:
        return False
    if segments[0] in ALIASES or segments[0] in OFF_LIMITS:
        return True  # `@local/lib/x`, or a bare `local/x` that no site package provides
    if spec.startswith("."):
        resolved = Path(os.path.normpath(file.parent / spec))
        try:
            parts = resolved.relative_to(site_dir.parent).parts
        except ValueError:
            return True  # climbs out of the repo: never legitimate for site code
        return bool(parts) and parts[0] in OFF_LIMITS
    return False


def _source_files(site_dir: Path):
    for path in sorted(site_dir.rglob("*")):
        if not path.is_file() or path.suffix not in SOURCE_SUFFIXES:
            continue
        if SKIP_DIRS & set(path.relative_to(site_dir).parts):
            continue
        yield path


def find_violations(site_dir: Path) -> list[str]:
    """`file:line: message` for every site/ source that imports local/, extension/, child_process or site/e2e."""
    problems: list[str] = []
    for path in _source_files(site_dir):
        rel = path.relative_to(site_dir).as_posix()
        in_e2e = rel.split("/")[0] in SHELL_ALLOWED_DIRS
        text = path.read_text(encoding="utf-8", errors="replace")
        for number, line in enumerate(text.splitlines(), start=1):
            for match in SPECIFIER_RE.finditer(line):
                spec = match.group("spec")
                reason = None
                if _reaches_private_dir(spec, path, site_dir):
                    reason = "reaches local/ or extension/"
                elif spec in SHELL_MODULES and not in_e2e:
                    reason = "shell module outside site/e2e"
                elif not in_e2e and "e2e" in _segments(spec):
                    reason = "imports site/e2e (which may use child_process)"
                if reason:
                    problems.append(f"{rel}:{number}: forbidden import {spec!r}: {reason}")
    return problems


def _config_references(site_dir: Path) -> list[str]:
    """Hosted build config entries (tsconfig include/paths, config-file string literals) that reach local/ or extension/."""
    problems: list[str] = []
    tsconfig = site_dir / "tsconfig.json"
    if tsconfig.is_file():
        config = json.loads(tsconfig.read_text(encoding="utf-8"))
        entries = list(config.get("include", [])) + list(config.get("files", []))
        for targets in config.get("compilerOptions", {}).get("paths", {}).values():
            entries.extend(targets)
        for entry in entries:
            segments = _segments(entry)
            if segments and (segments[0] in ALIASES or any(s in OFF_LIMITS for s in segments)):
                problems.append(f"tsconfig.json: {entry!r} reaches local/ or extension/")
    config_files = sorted({f for pattern in CONFIG_GLOBS for f in site_dir.glob(pattern) if f.is_file()})
    for config_file in config_files:
        name = config_file.name
        for number, line in enumerate(config_file.read_text(encoding="utf-8").splitlines(), start=1):
            if line.lstrip().startswith("//"):
                continue
            path_call = bool(PATH_CALL_RE.search(line))
            for literal in STRING_LITERAL_RE.finditer(line):
                body = literal.group("body")
                if _segments(body) == [body] and body in OFF_LIMITS and not path_call:
                    continue  # a bare word such as mode: "local" is not a path unless a path call or ".." is on the line
                if any(s in OFF_LIMITS or s in ALIASES for s in _segments(literal.group("body"))):
                    problems.append(f"{name}:{number}: {literal.group('body')!r} references local/ or extension/")
    return problems


@owner_data.requires_site
def test_site_has_no_local_or_shell_imports():
    assert SITE.is_dir()
    assert find_violations(SITE) == []


def test_find_violations_flags_planted_import(tmp_path):
    site = tmp_path / "site"
    (site / "app").mkdir(parents=True)
    (site / "app" / "page.ts").write_text('import { x } from "../../local/lib/auth";\n', encoding="utf-8")
    assert find_violations(site), "a relative import of local/ must be flagged"


def test_find_violations_flags_every_forbidden_import_shape(tmp_path):
    site = tmp_path / "site"
    (site / "lib").mkdir(parents=True)
    shapes = {
        "rel_local.ts": 'import a from "../../local/lib/auth";',
        "alias_local.tsx": 'import a from "@local/lib/auth";',
        "alias_ext.ts": 'import a from "@extension/src/api.js";',
        "rel_ext.mts": "import a from '../../extension/src/api.js';",
        "side_effect.js": 'import "../../local/x";',
        "require.cjs": 'const a = require("../../extension/y");',
        "resolve.js": 'const a = require.resolve("../../local/x");',
        "dynamic.ts": 'const a = await import("@local/lib/z");',
        "template.ts": "const a = await import(`../../local/x`);",
        "new_url.mjs": 'const a = new URL("../../local/x", import.meta.url);',
        "reference.cts": '/// <reference path="../../local/types.d.ts" />',
        "jsx_file.jsx": 'import a from "../../local/lib/auth";',
        "shell.ts": 'import { exec } from "child_process";',
        "shell_node.ts": 'import cp from "node:child_process";',
        "reexport.ts": 'export * from "../../local/lib/auth";',
        "bare.ts": 'import a from "local/lib/auth";',
        "deep.ts": 'import a from "../lib/../../local/x";',
    }
    for name, body in shapes.items():
        (site / "lib" / name).write_text(body + "\n", encoding="utf-8")
    found = find_violations(site)
    for name in shapes:
        assert any(name in problem for problem in found), f"{name} not flagged: {found}"


def test_shell_modules_allowed_only_in_e2e(tmp_path):
    site = tmp_path / "site"
    (site / "e2e").mkdir(parents=True)
    (site / "app").mkdir()
    (site / "e2e" / "setup.ts").write_text('import { execSync } from "node:child_process";\n', encoding="utf-8")
    assert find_violations(site) == []
    (site / "app" / "route.ts").write_text('import { execSync } from "node:child_process";\n', encoding="utf-8")
    assert [p for p in find_violations(site) if p.startswith("app/route.ts")]
    (site / "e2e" / "bad.ts").write_text('import x from "../../local/lib/auth";\n', encoding="utf-8")
    assert [p for p in find_violations(site) if p.startswith("e2e/bad.ts")], "e2e may shell out but never import local/"


def test_site_code_cannot_import_e2e_helpers(tmp_path):
    site = tmp_path / "site"
    (site / "e2e").mkdir(parents=True)
    (site / "app").mkdir()
    (site / "e2e" / "helper.ts").write_text("export const x = 1;\n", encoding="utf-8")
    (site / "app" / "page.ts").write_text('import { x } from "../e2e/helper";\n', encoding="utf-8")
    assert [p for p in find_violations(site) if p.startswith("app/page.ts")]


def test_find_violations_ignores_allowed_imports_and_skipped_dirs(tmp_path):
    site = tmp_path / "site"
    (site / "lib").mkdir(parents=True)
    (site / "node_modules" / "pkg").mkdir(parents=True)
    (site / ".next").mkdir()
    (site / "lib" / "ok.ts").write_text(
        'import { a } from "@/lib/time";\nimport b from "./localize";\nimport c from "next/server";\n'
        'import d from "../components/local-time";\nimport e from "@/lib/extension-points";\n'
        'import f from "@/lib/local";\nimport g from "./local";\nimport h from "../lib/extension";\n',
        encoding="utf-8",
    )
    (site / "node_modules" / "pkg" / "i.js").write_text('require("../local/x");\n', encoding="utf-8")
    (site / ".next" / "o.js").write_text('require("../extension/x");\n', encoding="utf-8")
    assert find_violations(site) == []


def test_hosted_build_config_does_not_reach_local_or_extension():
    assert _config_references(SITE) == []


def test_config_guard_flags_planted_config(tmp_path):
    site = tmp_path / "site"
    site.mkdir()
    (site / "tsconfig.json").write_text(
        json.dumps({"include": ["**/*.ts", "../local/**/*.ts"], "compilerOptions": {"paths": {"@x/*": ["../extension/*"]}}}),
        encoding="utf-8",
    )
    (site / "next.config.ts").write_text('const root = "../local/app";\n', encoding="utf-8")
    (site / "open-next.config.ts").write_text('const dir = path.join(here, "..", "extension");\n', encoding="utf-8")
    (site / "vitest.config.ts").write_text('export default { alias: { x: "local/app" } };\n', encoding="utf-8")
    found = _config_references(site)
    assert len(found) == 5, found


def test_config_guard_covers_any_config_file_and_wrangler(tmp_path):
    site = tmp_path / "site"
    site.mkdir()
    (site / "postcss.config.mjs").write_text('export default { dir: "local/app" };\n', encoding="utf-8")
    (site / "custom.config.cjs").write_text("module.exports = { dir: '../extension' };\n", encoding="utf-8")
    (site / "wrangler.jsonc").write_text('{\n  // comment "local/ignored"\n  "main": "../local/worker.ts"\n}\n', encoding="utf-8")
    found = _config_references(site)
    assert len(found) == 3, found
    assert any("postcss.config.mjs" in f for f in found) and any("custom.config.cjs" in f for f in found)
    assert any("wrangler.jsonc" in f for f in found)


def test_config_guard_ignores_bare_word_but_not_paths(tmp_path):
    site = tmp_path / "site"
    site.mkdir()
    (site / "a.config.ts").write_text('export default { mode: "local", target: "extension" };\n', encoding="utf-8")
    assert _config_references(site) == []
    (site / "a.config.ts").write_text('export default { mode: "local", dir: "local/app" };\n', encoding="utf-8")
    assert len(_config_references(site)) == 1
    (site / "a.config.ts").write_text('const d = path.join(here, "..", "local");\n', encoding="utf-8")
    assert _config_references(site), "a bare segment inside a path call is still a path"


@owner_data.requires_site
def test_deploy_workflow_paths_exclude_local_and_extension():
    workflow = yaml.safe_load(DEPLOY_WORKFLOW.read_text(encoding="utf-8"))
    triggers = workflow.get("on", workflow.get(True))  # PyYAML parses a bare `on:` key as boolean True
    paths = triggers["push"]["paths"]
    assert paths, "deploy-site.yml must list explicit paths"
    for path in paths:
        assert not path.startswith(tuple(f"{d}/" for d in FORBIDDEN_TOP_DIRS)), path
        assert not path.startswith("*"), f"{path!r} is a catch-all that would cover local/ or extension/"
        for sample in SAMPLE_PRIVATE_PATHS:
            assert not fnmatch(sample, path), f"{path!r} matches {sample}"
