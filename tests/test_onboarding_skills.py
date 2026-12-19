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


def test_jf_start_names_every_onboarding_step_in_the_order_status_lists_them(tmp_path):
    from jobfinder import init_workspace, onboard

    init_workspace.scaffold_starter(tmp_path / "copy", here=False)
    ids = [s.id for s in onboard.status(tmp_path / "copy", setup=lambda: [], visibility=lambda root: "private", repo_state=lambda root: None)]
    text = _skill("jf-start")
    positions = [text.index(f"**{step}") for step in ids if f"**{step}" in text]
    assert positions == sorted(positions)
    assert [step for step in ids if step not in text] == []


def test_jf_start_asks_for_the_salary_choice_before_any_standing_answer_and_can_record_none():
    text = _skill("jf-start")
    assert text.index("**salary**") < text.index("**bank-core**") < text.index("**first-search**")
    assert "uv run jf bank set-comp --none" in text and "own terminal" in text


def test_jf_start_never_runs_the_no_figure_choice_itself():
    """`--none` switches the comp scans off, so the person types it in their own terminal; the agent only asks (review F3, F15)."""
    step = _skill("jf-start").split("**salary**")[1].split("**bank-core**")[0]
    assert "uv run jf bank set-comp --none" in step
    assert "never run it yourself" in step.lower() and "word `none`" in step and "own terminal window" in step
    assert "run `uv run jf bank set-comp --none`" not in step
    assert "no terminal is needed" not in step


def test_jf_start_puts_the_person_on_a_session_branch_before_writing_files_and_ends_committed():
    text = _skill("jf-start")
    assert text.index("uv run jf session start --prefix jobs --topic setup") < text.index("uv run jf init --here --starter")
    assert "uv run jf git push" in text and "profile/rules.md" in text
    assert text.index("**committed**") < text.index("**first-search**")
    ending = text[text.index("**first-search**"):]  # the search leaves results under tracker/: the session ends committed and pushed too
    assert "uv run jf git push" in ending


def test_jf_start_stages_named_files_and_checks_visibility_right_before_each_push():
    """No whole-folder `git add`, and the repository must still be private at the moment of the push (review F14)."""
    text = _skill("jf-start")
    assert "git add profile research tracker" not in text and "git add tracker research" not in text
    committed = text[text.index("**committed**"):text.index("**first-search**")]
    ending = text[text.index("**first-search**"):]
    for part in (committed, ending):
        assert "named files" in part and "never a folder" in part
        assert part.index("uv run jf repo visibility") < part.index("uv run jf git push")
        assert "stop unless it says `private`" in part


def test_jf_update_says_to_merge_the_update_pull_request_with_a_merge_commit():
    text = _skill("jf-update")
    assert "merge commit" in text and "gh pr merge <number> --merge" in text and "never a squash" in text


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


def test_jf_profile_names_the_archetype_files_tailoring_copies():
    text = _skill("jf-profile")
    assert "resume.html" in text and "Highlights for {{TARGET_ROLE}}" in text and "optional" in text


def test_jf_tailor_covers_the_site_off_and_the_no_archetype_copy():
    text = _skill("jf-tailor")
    assert "Case-study site off" in text and "step 9" in text and "No archetype folder" in text and "master_resume_dir" in text
