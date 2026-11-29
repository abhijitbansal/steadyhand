"""The onboarding and profile skills (phase 2 Task 10, spec 6.4 and 6.10): they exist in every agent's skill folder, sit in a
Help page group, and carry the rules a first session must not break."""
from pathlib import Path

import pytest

from jobfinder import frontmatter, skills_index

ROOT = Path(__file__).resolve().parent.parent
NEW = ("jf-start", "jf-profile", "jf-bank", "jf-companies")


def _skill(name: str) -> str:
    return (ROOT / ".agents" / "skills" / name / "SKILL.md").read_text(encoding="utf-8")


@pytest.mark.parametrize("name", NEW)
def test_skill_exists_with_frontmatter_and_links(name):
    doc = frontmatter.read(ROOT / ".agents" / "skills" / name / "SKILL.md")
    assert doc.meta["name"] == name and doc.meta["description"] and doc.meta.get("compatibility")
    for agent_dir in (".claude/skills", ".cursor/skills"):
        link = ROOT / agent_dir / name
        assert link.is_symlink() and link.resolve() == (ROOT / ".agents" / "skills" / name).resolve()


def test_new_skills_have_help_page_groups():
    assert skills_index.GROUPS["start"][0] == "jf-start"
    assert {"jf-profile", "jf-bank", "jf-companies"} <= set(skills_index.GROUPS["daily"])


def test_jf_start_works_from_onboard_status_and_restates_the_rules():
    text = _skill("jf-start")
    for words in ("uv run jf onboard status --json", "uv run jf bank set-comp", "own terminal", "uv run jf floors set",
                  "Title filter", "Location filter", "uv run jf criteria render", "uv run jf companies check", "/jf-local",
                  "AskUserQuestion", "uv run jf repo visibility", "uv run jf init --here --starter", "fact-sheet"):
        assert words in text, words
    assert "never read" in text.lower() and "private answers file" in text
    assert "never send" in text.lower() or "never sends" in text.lower()


def test_jf_bank_keeps_the_salary_typed_by_its_owner():
    text = _skill("jf-bank")
    assert "uv run jf bank set-comp" in text and "own terminal" in text and "needs-human" in text


def test_jf_companies_checks_the_boards():
    assert "uv run jf companies check" in _skill("jf-companies")


def test_jf_profile_ends_with_render_and_validate():
    text = _skill("jf-profile")
    assert "uv run jf criteria render" in text and "uv run jf validate" in text


def test_jf_help_answers_from_the_docs_and_onboarding():
    text = _skill("jf-help")
    assert "uv run jf onboard status" in text and "README.md" in text and "docs/user-guide.md" in text
