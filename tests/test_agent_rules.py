"""The agent-facing rules read right for any person who owns a copy, and the headless commands stay typed-only.

AGENTS.md is one shared file: a copy and the repository it came from ship the same text. It must fit Codex's default
project-doc cap (32 KiB), carry no dated history, and cite only files that ship. Long reference detail lives in
`docs/reference/` and is linked from AGENTS.md. The runner quotes rules from AGENTS.md verbatim; that pin is in
`local/lib/runner-config.test.ts`.
"""
from __future__ import annotations

import re
from pathlib import Path

import yaml

REPO = Path(__file__).resolve().parent.parent
AGENTS = REPO / "AGENTS.md"
REFERENCE = REPO / "docs" / "reference"
CODEX_DEFAULT_CAP = 32 * 1024
SIZE_BUDGET = 30 * 1024  # headroom under the cap for the wording the next edit adds
REFERENCE_FILES = ("local-manager-and-extension.md", "headless-runs.md", "tooling.md", "site-and-links.md")
HEADLESS_COMMANDS = ("jf-tailor-headless", "jf-check-email-job", "jf-find-jobs-headless", "jf-doctor", "jf-answer-headless", "jf-form-plan-headless", "jf-apply-headless")
# Paths the template never ships (template/manifest.yaml): a shipped doc may not send an agent to read them.
UNSHIPPED = ("docs/superpowers", "docs/test-checklists", "docs/follow-ups", "docs/decisions-pending", "docs/handoff", "docs/explainer")
OWNER_ONLY_SKILLS = ("jf-template-export",)  # never shipped (template/manifest.yaml), so it may name the owner's history
OWNER_RULING = re.compile(r"\bowner(?:'s)?[ -](?:ruling|decision|request|override|yes|approved)|\bOpen owner decision", re.I)
OWNER_HISTORY = (
    re.compile(r"\b20\d\d-\d\d-\d\d\b"),  # a dated note is history, not a rule (`<yyyy-mm-dd>` placeholders are fine)
    OWNER_RULING,
    re.compile(r"\b\d+ jobs\b|\b(?:twice|once)-(?:weekly|daily)\b|required since|no longer builds|dependabot-auto-merge|overlay folder", re.I),
)


def _rule_docs() -> list[Path]:
    """The pages that state the rules: they hold no dated note and no count of the owner's own jobs."""
    return [AGENTS, *(REFERENCE / name for name in REFERENCE_FILES), *sorted((REPO / "docs" / "local").glob("*.md"))]


def _shipped_agent_docs() -> list[Path]:
    """Everything an agent or a newcomer is sent to read. Examples and recipes in these may carry a date or a count (an observed
    page, a job id in a command), so they are checked for owner rulings and unshipped citations only."""
    skills = [path for path in sorted((REPO / ".agents" / "skills").glob("*/SKILL.md")) if path.parent.name not in OWNER_ONLY_SKILLS]
    guides = [REPO / "docs" / name for name in ("getting-started.md", "user-guide.md", "privacy.md", "other-agents.md")]
    # The owner's repository keeps the newcomer files in template/overlay/; an exported copy has them at the root, where
    # `jf template export` copied them over their twins, and no overlay folder.
    overlay_dir = REPO / "template" / "overlay"
    newcomer_base = overlay_dir if overlay_dir.is_dir() else REPO
    overlay = [newcomer_base / name for name in ("README.md", "CONTRIBUTING.md", "SECURITY.md", "CHANGELOG.md")]
    return [*_rule_docs(), *skills, *guides, REPO / "extension" / "README.md", *overlay]


def _frontmatter(path: Path) -> dict:
    text = path.read_text(encoding="utf-8")
    assert text.startswith("---\n"), path
    return yaml.safe_load(text.split("---\n", 2)[1])


def test_agents_md_fits_the_codex_default_cap():
    size = len(AGENTS.read_bytes())
    assert size <= SIZE_BUDGET, f"AGENTS.md is {size} bytes; the budget is {SIZE_BUDGET} (Codex reads {CODEX_DEFAULT_CAP} by default)"


def test_every_reference_file_exists_and_agents_md_links_it():
    text = AGENTS.read_text(encoding="utf-8")
    for name in REFERENCE_FILES:
        assert (REFERENCE / name).is_file(), name
        assert f"docs/reference/{name}" in text, name
    on_disk = sorted(path.name for path in REFERENCE.glob("*.md"))
    assert on_disk == sorted(REFERENCE_FILES), "a reference file nobody links, or a link nobody wrote"


def test_reference_files_ship_with_the_template():
    manifest = yaml.safe_load((REPO / "template" / "manifest.yaml").read_text(encoding="utf-8"))
    assert "docs/reference/**" in manifest["include"]


def test_rule_docs_carry_no_owner_history():
    problems = []
    for path in _rule_docs():
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            problems += [f"{path.relative_to(REPO)}:{number}: {pattern.pattern}" for pattern in OWNER_HISTORY if pattern.search(line)]
    assert problems == []


def test_every_shipped_doc_and_skill_names_no_owner_ruling():
    problems = []
    for path in _shipped_agent_docs():
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            if OWNER_RULING.search(line):
                problems.append(f"{path.relative_to(REPO)}:{number}: {line.strip()[:80]}")
    assert problems == []


def test_shipped_agent_docs_cite_no_unshipped_file():
    problems = []
    for path in _shipped_agent_docs():
        text = path.read_text(encoding="utf-8")
        problems += [f"{path.relative_to(REPO)} cites {name}" for name in UNSHIPPED if name in text]
    assert problems == []


def test_no_reference_file_is_long_enough_to_need_splitting_again():
    for path in (REFERENCE / name for name in REFERENCE_FILES):
        assert len(path.read_text(encoding="utf-8").splitlines()) < 400, path.name


def test_agents_md_names_every_headless_command_as_typed_only():
    text = AGENTS.read_text(encoding="utf-8")
    assert "disable-model-invocation" in text
    for name in HEADLESS_COMMANDS:
        assert f"`/{name}" in text or f"`{name}" in text, name


def test_the_seven_headless_commands_are_the_ones_on_disk():
    on_disk = sorted(path.stem for path in (REPO / ".claude" / "commands").glob("jf-*.md"))
    assert on_disk == sorted(HEADLESS_COMMANDS)


CONFIRMED_LEGAL = "only after the applicant presses Confirm under that form's exact wording"


def test_the_panel_rule_for_a_legal_answer_is_written_where_it_binds():
    """The one press that selects a legal answer: the rule, the extension's own page and both guides say the same words."""
    for name in ("AGENTS.md", "extension/README.md", "docs/reference/local-manager-and-extension.md", "docs/local/apply-run.md"):
        text = " ".join((REPO / name).read_text(encoding="utf-8").split())
        assert CONFIRMED_LEGAL in text, name


def test_no_doc_still_says_the_panel_never_selects_a_legal_answer():
    readme = (REPO / "extension" / "README.md").read_text(encoding="utf-8")
    assert "It never fills checkboxes, consents, compensation answers" not in readme


def test_the_user_guide_explains_the_apply_run():
    guide = (REPO / "docs" / "user-guide.md").read_text(encoding="utf-8")
    assert "### 4.4c Apply with Claude" in guide
    for words in ("| `/jf-apply-headless <job-id> <n>` |", "| Apply with Claude (one form) | $5 | 120 | 90 minutes |", "- Apply with Claude (panel or job page).", "docs/local/apply-run.md"):
        assert words in guide, words


def test_headless_commands_cannot_be_started_by_the_model():
    """They run uncontained outside the manager's runner (no hook, no tool lists), so only the runner or a typed command starts them."""
    for name in HEADLESS_COMMANDS:
        assert _frontmatter(REPO / ".claude" / "commands" / f"{name}.md").get("disable-model-invocation") is True, name


def test_every_skill_description_says_when_to_use_it():
    missing = []
    for path in sorted((REPO / ".agents" / "skills").glob("*/SKILL.md")):
        description = str(_frontmatter(path)["description"])
        if not re.search(r"\bUse (?:when|at|on|before|after)\b", description):
            missing.append(path.parent.name)
    assert missing == []


def test_other_agents_page_names_every_headless_command_and_the_secret_denies():
    text = (REPO / "docs" / "other-agents.md").read_text(encoding="utf-8")
    for name in HEADLESS_COMMANDS:
        assert name in text, name
    assert "seven headless commands" in text
    assert "jf bank show" in text and "pair-token" in text


def test_the_session_skill_assumes_no_scheduled_run_or_admin_merge():
    text = (REPO / ".agents" / "skills" / "jf-session" / "SKILL.md").read_text(encoding="utf-8")
    assert "--admin" not in text
    assert "if you run a scheduled job" in text.lower() or "if you run a scheduled run" in text.lower()
