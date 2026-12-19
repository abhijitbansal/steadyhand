"""Doc lint: agent-facing docs must not name `jf` subcommands, repo files or skills that do not exist.

`lint_docs(root)` is reusable; the unit tests feed it synthetic bad trees to prove each check fires, and
`test_real_tree_has_no_doc_problems` applies it to this repo (no xfail, no allow-list: it reports every problem).
"""
from __future__ import annotations

import argparse
import re
from fnmatch import fnmatch
from pathlib import Path

from tests import owner_data

import yaml

from jobfinder import cli

REPO = Path(__file__).resolve().parent.parent
DOC_GLOBS = (".claude/commands/*.md", ".agents/skills/*/SKILL.md", "AGENTS.md", "docs/site/runbook.md")
PATH_ROOTS = ("profile", "tracker", "docs", "scripts", ".claude", ".agents", "jobfinder", "site", "research")
PLACEHOLDER_CHARS = ("<", ">", "*", "{", "}", "$", "...")
MAX_SKILL_LINES = 150

SPAN_RE = re.compile(r"`([^`\n]+)`")
JF_RE = re.compile(r"(?<![\w./-])jf +([a-z][a-z0-9|-]*)(?: +([a-z][a-z0-9|-]*))?")
PATH_RE = re.compile(r"(?<![\w./:@-])((?:" + "|".join(re.escape(r) for r in PATH_ROOTS) + r")/[^\s`'\",;()\[\]|:]*)")
SKILL_NAME_RE = re.compile(r"^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$")
SKILL_REF_LINE_RE = re.compile(r"defers? to|load the|loads the", re.I)
FENCE_RE = re.compile(r"^\s*```")
KEY_LINE_RE = re.compile(r"^[A-Za-z_][\w-]*:")


def _subcommands(parser: argparse.ArgumentParser) -> dict:
    for action in parser._actions:
        if isinstance(action, argparse._SubParsersAction):
            return dict(action.choices)
    return {}


def _jf_tree() -> dict[str, frozenset]:
    """Top-level `jf` subcommands mapped to their nested subcommand names (empty when leaf)."""
    return {name: frozenset(_subcommands(sub)) for name, sub in _subcommands(cli.build_parser()).items()}


def _gitignore_patterns(path: Path) -> list[str]:
    lines = (line.strip() for line in path.read_text(encoding="utf-8").splitlines())
    return [line for line in lines if line and not line.startswith(("#", "!"))]


def _pattern_matches(pattern: str, parts: list[str]) -> bool:
    pattern = pattern.rstrip("/")
    anchored = "/" in pattern
    pattern = pattern.lstrip("/")
    for depth in range(1, len(parts) + 1):
        target = "/".join(parts[:depth]) if anchored else parts[depth - 1]
        if fnmatch(target, pattern):
            return True
    return False


def _is_ignored(root: Path, rel: str) -> bool:
    """True when a root or nested .gitignore (simple patterns, no negation) covers `rel`."""
    parts = rel.split("/")
    for depth in range(len(parts)):
        gitignore = root.joinpath(*parts[:depth]) / ".gitignore"
        if gitignore.is_file() and any(_pattern_matches(p, parts[depth:]) for p in _gitignore_patterns(gitignore)):
            return True
    return False


def _check_jf(rel: str, number: int, text: str, tree: dict) -> list[str]:
    problems = []
    for match in JF_RE.finditer(text):
        first, second = match.group(1), match.group(2)
        for name in filter(None, first.split("|")):
            if name not in tree:
                problems.append(f"{rel}:{number}: unknown jf subcommand `{name}`")
        nested = tree.get(first, frozenset())
        for name in filter(None, (second or "").split("|")) if nested else ():
            if name not in nested:
                problems.append(f"{rel}:{number}: unknown jf {first} subcommand `{name}`")
    return problems


def _check_paths(root: Path, rel: str, number: int, span: str) -> list[str]:
    problems = []
    for match in PATH_RE.finditer(span):
        raw = match.group(1)
        if any(mark in raw for mark in PLACEHOLDER_CHARS):
            continue
        token = raw.split("#")[0].rstrip(".,")
        target = token.rstrip("/")
        if not (root / target).exists() and not _is_ignored(root, target):
            problems.append(f"{rel}:{number}: missing path `{token}`")
    return problems


def _check_skill_refs(rel: str, number: int, spans: list[str], skills: set[str]) -> list[str]:
    return [f"{rel}:{number}: unknown skill `{s}`" for s in spans if SKILL_NAME_RE.match(s) and s not in skills]


def _lint_lines(root: Path, rel: str, lines: list[str], tree: dict, skills: set[str]) -> list[str]:
    problems, in_fence, in_related = [], False, False
    for number, line in enumerate(lines, 1):
        if FENCE_RE.match(line):
            in_fence = not in_fence
            continue
        if in_fence:
            problems += _check_jf(rel, number, line, tree)
            continue
        if line.startswith("#"):
            in_related = "related" in line.lower()
        spans = SPAN_RE.findall(line)
        for span in spans:
            problems += _check_jf(rel, number, span, tree) + _check_paths(root, rel, number, span)
        if in_related or SKILL_REF_LINE_RE.search(line):
            problems += _check_skill_refs(rel, number, spans, skills)
    return problems


def _frontmatter(lines: list[str]) -> list[str] | None:
    if not lines or lines[0].strip() != "---":
        return None
    end = next((i for i, line in enumerate(lines[1:], 1) if line.strip() == "---"), None)
    return None if end is None else lines[1:end]


def _description_span(front: list[str]) -> int:
    """Physical lines the description value occupies (1 when it sits on its own `description:` line)."""
    start = next((i for i, line in enumerate(front) if line.startswith("description:")), None)
    if start is None:
        return 0
    extra = 0
    for line in front[start + 1:]:
        if KEY_LINE_RE.match(line):
            break
        extra += 1
    return 1 + extra


def _lint_skill(rel: str, directory: str, lines: list[str]) -> list[str]:
    problems = [f"{rel}:1: {len(lines)} lines, limit is {MAX_SKILL_LINES}"] if len(lines) > MAX_SKILL_LINES else []
    front = _frontmatter(lines)
    if front is None:
        return problems + [f"{rel}:1: missing YAML frontmatter"]
    try:
        meta = yaml.safe_load("\n".join(front))
    except yaml.YAMLError as exc:
        return problems + [f"{rel}:1: frontmatter is not valid YAML ({str(exc).splitlines()[0]})"]
    if not isinstance(meta, dict):
        return problems + [f"{rel}:1: frontmatter is not a mapping"]
    if meta.get("name") != directory:
        problems.append(f"{rel}:2: name {meta.get('name')!r} must equal directory {directory!r}")
    if not isinstance(meta.get("description"), str) or not meta["description"].strip():
        problems.append(f"{rel}:3: description missing or empty")
    elif _description_span(front) != 1:
        problems.append(f"{rel}:3: description spans {_description_span(front)} physical lines, must be one")
    return problems


def _doc_files(root: Path) -> list[Path]:
    return sorted({p for pattern in DOC_GLOBS for p in root.glob(pattern) if p.is_file()})


def lint_docs(root: Path) -> list[str]:
    """Return one `relpath:line: problem` string per finding; empty means the docs are consistent.

    Checks: (a) backticked `jf ...` subcommands exist in the argparse tree; (b) backticked repo paths under
    PATH_ROOTS exist or are gitignored (paths with placeholder characters are skipped); (c) hyphenated skill
    names in a "Related" section or after "defer to"/"load the" are directories under .agents/skills;
    (d) SKILL.md frontmatter (name equals directory, one-line YAML description) and a 150 line cap.
    Not implemented: the opposite-claims rule on "Never click LinkedIn Apply" (open item).
    """
    root = Path(root)
    tree = _jf_tree()
    skills = {p.name for p in (root / ".agents" / "skills").glob("*") if p.is_dir()}
    problems: list[str] = []
    for path in _doc_files(root):
        rel = path.relative_to(root).as_posix()
        lines = path.read_text(encoding="utf-8").splitlines()
        problems += _lint_lines(root, rel, lines, tree, skills)
        if path.name == "SKILL.md":
            problems += _lint_skill(rel, path.parent.name, lines)
    return problems


# synthetic bad trees: each check must fire on its bad input and stay quiet on the good one

GOOD_SKILL = '---\nname: {name}\ndescription: "One line, valid YAML: with a colon."\n---\n\n# {name}\n'


def _tree(tmp_path, files):
    for rel, text in files.items():
        target = tmp_path / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
    return tmp_path


def _lint(tmp_path, files):
    return lint_docs(_tree(tmp_path, files))


def test_clean_tree_has_no_problems(tmp_path):
    files = {
        ".claude/commands/go.md": "Run `uv run jf validate; uv run jf index`, then see `docs/plan.md`.\n",
        "docs/plan.md": "plan\n",
        ".agents/skills/alpha-one/SKILL.md": GOOD_SKILL.format(name="alpha-one"),
    }
    assert _lint(tmp_path, files) == []


def test_missing_doc_files_are_not_a_problem(tmp_path):
    assert lint_docs(tmp_path) == []


# (a) jf subcommands

def test_unknown_jf_subcommand_is_reported_with_file_and_line(tmp_path):
    problems = _lint(tmp_path, {".claude/commands/go.md": "ok\nRun `uv run jf no-such-cmd now`.\n"})
    assert problems == [".claude/commands/go.md:2: unknown jf subcommand `no-such-cmd`"]


def test_bare_jf_placeholder_and_prose_forms_are_ignored(tmp_path):
    text = "Via `jf`, `jf <subcommand>`, `jf-site`, `uv run jf --root x` and `jf ...`.\n"
    assert _lint(tmp_path, {"AGENTS.md": text}) == []


def test_nested_subcommand_is_checked_and_alternation_is_expanded(tmp_path):
    good = _lint(tmp_path, {"AGENTS.md": "`uv run jf link create|revoke|list|sql|pdfs`\n"})
    bad = lint_docs(_tree(tmp_path / "b", {"AGENTS.md": "`jf link create|bogus`\n"}))
    assert good == []
    assert bad == ["AGENTS.md:1: unknown jf link subcommand `bogus`"]


def test_unknown_jf_subcommand_inside_a_fenced_block_is_reported(tmp_path):
    text = "```bash\nuv run jf validate\nuv run jf fenced-nope --x\n```\n"
    assert _lint(tmp_path, {"AGENTS.md": text}) == ["AGENTS.md:3: unknown jf subcommand `fenced-nope`"]


def test_every_real_jf_command_the_parser_knows_passes(tmp_path):
    names = sorted(_jf_tree())
    text = "".join(f"`jf {name}`\n" for name in names)
    assert _lint(tmp_path, {"AGENTS.md": text}) == []


# (b) repo paths

def test_missing_repo_path_is_reported(tmp_path):
    problems = _lint(tmp_path, {"AGENTS.md": "Read `profile/absent.md` first.\n"})
    assert problems == ["AGENTS.md:1: missing path `profile/absent.md`"]


def test_existing_file_directory_and_trailing_period_pass(tmp_path):
    files = {"AGENTS.md": "See `docs/a.md`, `docs/sub/` and `docs/a.md`.\n", "docs/a.md": "x", "docs/sub/b.md": "y"}
    assert _lint(tmp_path, files) == []


def test_paths_with_placeholder_characters_are_skipped(tmp_path):
    text = "`tracker/jobs/<job>/x.md` `site/*.ts` `jobfinder/{a,b}.py` `docs/$X/y` `research/...`\n"
    assert _lint(tmp_path, {"AGENTS.md": text}) == []


def test_gitignored_absent_path_passes_via_root_and_nested_gitignore(tmp_path):
    files = {
        ".gitignore": "site/data/\n",
        "profile/.gitignore": "secret.md\n",
        "AGENTS.md": "`site/data/x.json` and `profile/secret.md` stay local.\n",
    }
    assert _lint(tmp_path, files) == []


def test_ignored_pattern_does_not_hide_a_different_missing_path(tmp_path):
    files = {".gitignore": "site/data/\n", "AGENTS.md": "`site/other/x.json`\n"}
    assert _lint(tmp_path, files) == ["AGENTS.md:1: missing path `site/other/x.json`"]


def test_url_segments_and_unbackticked_paths_are_not_treated_as_repo_paths(tmp_path):
    text = "`https://example.com/docs/missing.md` and plain profile/missing.md in prose.\n"
    assert _lint(tmp_path, {"AGENTS.md": text}) == []


def test_line_number_suffix_and_anchor_are_stripped_before_the_check(tmp_path):
    files = {"AGENTS.md": "`jobfinder/x.py:12` and `docs/a.md#top`\n", "jobfinder/x.py": "", "docs/a.md": ""}
    assert _lint(tmp_path, files) == []


# (c) skill references

def test_related_section_skill_name_that_does_not_exist_is_reported(tmp_path):
    files = {
        ".agents/skills/alpha-one/SKILL.md": GOOD_SKILL.format(name="alpha-one")
        + "\n## Related\n\n`alpha-one`, `ghost-skill`, AGENTS.md\n",
    }
    assert _lint(tmp_path, files) == [".agents/skills/alpha-one/SKILL.md:10: unknown skill `ghost-skill`"]


def test_defer_to_and_load_the_lines_check_skill_names(tmp_path):
    files = {".claude/commands/go.md": "Before step 1, load the `ghost-skill` skill and the `ats-*` skill.\nEvery ats skill defers to `phantom-core`.\n"}
    assert _lint(tmp_path, files) == [
        ".claude/commands/go.md:1: unknown skill `ghost-skill`",
        ".claude/commands/go.md:2: unknown skill `phantom-core`",
    ]


def test_hyphenated_words_outside_related_sections_are_not_skill_refs(tmp_path):
    text = "## Notes\n\nUse `read-back` and `fill-loop` freely.\n\n## Related\n\n`x.md`\n"
    assert _lint(tmp_path, {"AGENTS.md": text}) == []


def test_related_section_ends_at_next_heading(tmp_path):
    text = "## Related\n\n`real-one`\n\n## Later\n\n`not-a-ref`\n"
    files = {"AGENTS.md": text, ".agents/skills/real-one/SKILL.md": GOOD_SKILL.format(name="real-one")}
    assert _lint(tmp_path, files) == []


# (d) SKILL.md structure

def test_skill_name_must_equal_directory(tmp_path):
    files = {".agents/skills/dir-name/SKILL.md": GOOD_SKILL.format(name="other-name")}
    assert _lint(tmp_path, files) == [".agents/skills/dir-name/SKILL.md:2: name 'other-name' must equal directory 'dir-name'"]


def test_multiline_description_is_reported(tmp_path):
    text = "---\nname: wrap-me\ndescription: >\n  first\n  second\n---\n"
    problems = _lint(tmp_path, {".agents/skills/wrap-me/SKILL.md": text})
    assert problems == [".agents/skills/wrap-me/SKILL.md:3: description spans 3 physical lines, must be one"]


def test_plain_scalar_description_continued_on_next_line_is_reported(tmp_path):
    text = "---\nname: wrap-me\ndescription: first part\n  and the rest\n---\n"
    problems = _lint(tmp_path, {".agents/skills/wrap-me/SKILL.md": text})
    assert problems == [".agents/skills/wrap-me/SKILL.md:3: description spans 2 physical lines, must be one"]


def test_invalid_yaml_frontmatter_is_reported(tmp_path):
    text = "---\nname: bad-yaml\ndescription: has: an unquoted colon\n---\n"
    problems = _lint(tmp_path, {".agents/skills/bad-yaml/SKILL.md": text})
    assert len(problems) == 1 and "not valid YAML" in problems[0]


def test_missing_frontmatter_and_missing_description_are_reported(tmp_path):
    files = {
        ".agents/skills/no-front/SKILL.md": "# no frontmatter\n",
        ".agents/skills/no-desc/SKILL.md": "---\nname: no-desc\n---\n",
    }
    problems = _lint(tmp_path, files)
    assert any("no-front" in p and "missing YAML frontmatter" in p for p in problems)
    assert any("no-desc" in p and "description missing" in p for p in problems)


def test_skill_over_150_lines_is_reported_and_exactly_150_passes(tmp_path):
    body = "line\n" * (MAX_SKILL_LINES - 6)
    ok = GOOD_SKILL.format(name="ok-size") + body
    too_long = GOOD_SKILL.format(name="too-long") + body + "extra\n"
    assert len(ok.splitlines()) == MAX_SKILL_LINES
    problems = _lint(tmp_path, {".agents/skills/ok-size/SKILL.md": ok, ".agents/skills/too-long/SKILL.md": too_long})
    assert problems == [f".agents/skills/too-long/SKILL.md:1: {MAX_SKILL_LINES + 1} lines, limit is {MAX_SKILL_LINES}"]


def test_name_check_applies_only_to_skill_files_not_commands(tmp_path):
    assert _lint(tmp_path, {".claude/commands/free.md": "---\ndescription: x\n---\n"}) == []


# the real tree

@owner_data.owner_instance("profile/fact-sheet.md")  # a copy lacks the owner's data paths its docs cite
def test_real_tree_has_no_doc_problems():
    problems = lint_docs(REPO)
    assert problems == [], "doc lint found %d problem(s):\n%s" % (len(problems), "\n".join(problems))


# --- LinkedIn rule consistency (rule e) -----------------------------------

_STALE_LINKEDIN_BAN = re.compile(r"never click linkedin apply\b", re.IGNORECASE)


def linkedin_rule_problems(agents_text: str) -> list[str]:
    """AGENTS.md must carry the owner exception, not the older blanket ban on LinkedIn Apply."""
    problems = []
    if _STALE_LINKEDIN_BAN.search(agents_text):
        problems.append("AGENTS.md still says 'Never click LinkedIn Apply' without the external-ATS exception")
    if "external" not in agents_text.lower() or "linkedin apply" not in agents_text.lower():
        problems.append("AGENTS.md does not state the LinkedIn Apply external-ATS exception")
    return problems


def test_linkedin_rule_lint_fires_on_the_old_blanket_ban():
    assert linkedin_rule_problems("- Never click LinkedIn Apply, Easy Apply, Connect.")


def test_linkedin_rule_lint_passes_with_the_exception():
    text = "Never click LinkedIn Easy Apply. LinkedIn Apply may be clicked only when it hands off to an external ATS."
    assert linkedin_rule_problems(text) == []


def test_real_agents_md_carries_the_linkedin_exception():
    assert linkedin_rule_problems((REPO / "AGENTS.md").read_text()) == []
