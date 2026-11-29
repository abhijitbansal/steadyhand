"""Skill and command layout: one prefix, one canonical home, one discovery path per agent.

`.agents/skills/jf-*/SKILL.md` holds every skill. `.claude/skills/<name>` and `.cursor/skills/<name>` are symlinks to it, so Claude Code,
Cursor and any agent that reads `.agents/skills` see the same file. Runner-pinned headless commands stay in `.claude/commands/` and
carry the same prefix. `layout_problems(root)` is reusable; the unit tests feed it bad trees to prove each check fires.
"""
from __future__ import annotations

import os
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
PREFIX = "jf-"
LINK_DIRS = (".claude/skills", ".cursor/skills")  # Claude Code, and Cursor (its own help names .cursor/skills/ as the project location)


def layout_problems(root: Path) -> list[str]:
    root = Path(root)
    problems: list[str] = []
    canonical = root / ".agents" / "skills"
    names = sorted(p.name for p in canonical.iterdir() if p.is_dir()) if canonical.is_dir() else []
    for name in names:
        if not name.startswith(PREFIX):
            problems.append(f".agents/skills/{name}: name must start with `{PREFIX}`")
        if (canonical / name).is_symlink():
            problems.append(f".agents/skills/{name}: the canonical folder must be a real directory, not a symlink")
        skill_file = canonical / name / "SKILL.md"
        if skill_file.is_symlink():
            problems.append(f".agents/skills/{name}/SKILL.md: must be a regular file, not a symlink (it could point at a private file)")
        elif not skill_file.is_file():
            problems.append(f".agents/skills/{name}: missing SKILL.md")
    for link_dir in LINK_DIRS:
        links = root / link_dir
        for name in names:
            link = links / name
            if not link.is_symlink():
                problems.append(f"{link_dir}/{name}: must be a symlink to ../../.agents/skills/{name}")
            elif os.readlink(link) != f"../../.agents/skills/{name}":
                problems.append(f"{link_dir}/{name}: symlink target must be exactly ../../.agents/skills/{name}, not {os.readlink(link)}")
        if links.is_dir():
            for entry in sorted(links.iterdir()):
                if not entry.name.startswith(".") and entry.name not in names:
                    problems.append(f"{link_dir}/{entry.name}: not backed by .agents/skills/{entry.name}")
    commands = root / ".claude" / "commands"
    if commands.is_dir():
        for path in sorted(commands.glob("*.md")):
            if not path.name.startswith(PREFIX):
                problems.append(f".claude/commands/{path.name}: name must start with `{PREFIX}`")
    return problems


def _skill(root: Path, name: str, link: bool = True) -> None:
    (root / ".agents" / "skills" / name).mkdir(parents=True)
    (root / ".agents" / "skills" / name / "SKILL.md").write_text(f"---\nname: {name}\ndescription: x\n---\n")
    if link:
        for link_dir in LINK_DIRS:
            (root / link_dir).mkdir(parents=True, exist_ok=True)
            (root / link_dir / name).symlink_to(f"../../.agents/skills/{name}")


def test_clean_tree_has_no_problems(tmp_path):
    _skill(tmp_path, "jf-one")
    (tmp_path / ".claude" / "commands").mkdir(parents=True)
    (tmp_path / ".claude" / "commands" / "jf-two-headless.md").write_text("x")
    assert layout_problems(tmp_path) == []


def test_unprefixed_skill_is_reported(tmp_path):
    _skill(tmp_path, "score")
    assert layout_problems(tmp_path) == [".agents/skills/score: name must start with `jf-`"]


def test_unprefixed_command_is_reported(tmp_path):
    (tmp_path / ".claude" / "commands").mkdir(parents=True)
    (tmp_path / ".claude" / "commands" / "doctor.md").write_text("x")
    assert layout_problems(tmp_path) == [".claude/commands/doctor.md: name must start with `jf-`"]


def test_missing_symlink_is_reported(tmp_path):
    _skill(tmp_path, "jf-one", link=False)
    assert layout_problems(tmp_path) == [f"{d}/jf-one: must be a symlink to ../../.agents/skills/jf-one" for d in LINK_DIRS]


def test_copy_instead_of_symlink_is_reported(tmp_path):
    _skill(tmp_path, "jf-one", link=False)
    (tmp_path / ".claude" / "skills" / "jf-one").mkdir(parents=True)
    assert layout_problems(tmp_path)[0] == ".claude/skills/jf-one: must be a symlink to ../../.agents/skills/jf-one"


def test_symlink_to_the_wrong_skill_is_reported(tmp_path):
    _skill(tmp_path, "jf-one")
    _skill(tmp_path, "jf-two")
    link = tmp_path / ".claude" / "skills" / "jf-one"
    link.unlink()
    link.symlink_to("../../.agents/skills/jf-two")
    assert layout_problems(tmp_path) == [".claude/skills/jf-one: symlink target must be exactly ../../.agents/skills/jf-one, not ../../.agents/skills/jf-two"]


def test_claude_only_skill_is_reported(tmp_path):
    (tmp_path / ".claude" / "skills" / "jf-stray").mkdir(parents=True)
    assert layout_problems(tmp_path) == [".claude/skills/jf-stray: not backed by .agents/skills/jf-stray"]


def test_cursor_copy_that_is_not_a_symlink_is_reported(tmp_path):
    _skill(tmp_path, "jf-one")
    link = tmp_path / ".cursor" / "skills" / "jf-one"
    link.unlink()
    link.mkdir()
    assert layout_problems(tmp_path) == [".cursor/skills/jf-one: must be a symlink to ../../.agents/skills/jf-one"]


def test_missing_skill_file_is_reported(tmp_path):
    (tmp_path / ".agents" / "skills" / "jf-empty").mkdir(parents=True)
    for link_dir in LINK_DIRS:
        (tmp_path / link_dir).mkdir(parents=True)
        (tmp_path / link_dir / "jf-empty").symlink_to("../../.agents/skills/jf-empty")
    assert layout_problems(tmp_path) == [".agents/skills/jf-empty: missing SKILL.md"]


def test_absolute_symlink_target_is_reported_even_though_it_resolves(tmp_path):
    _skill(tmp_path, "jf-one")
    link = tmp_path / ".cursor" / "skills" / "jf-one"
    link.unlink()
    link.symlink_to(tmp_path / ".agents" / "skills" / "jf-one")
    (problem,) = layout_problems(tmp_path)
    assert problem.startswith(".cursor/skills/jf-one: symlink target must be exactly ../../.agents/skills/jf-one")


def test_canonical_folder_that_is_a_symlink_is_reported(tmp_path):
    outside = tmp_path / "outside" / "jf-one"
    outside.mkdir(parents=True)
    (outside / "SKILL.md").write_text("x")
    (tmp_path / ".agents" / "skills").mkdir(parents=True)
    (tmp_path / ".agents" / "skills" / "jf-one").symlink_to(outside)
    for link_dir in LINK_DIRS:
        (tmp_path / link_dir).mkdir(parents=True)
        (tmp_path / link_dir / "jf-one").symlink_to("../../.agents/skills/jf-one")
    assert layout_problems(tmp_path) == [".agents/skills/jf-one: the canonical folder must be a real directory, not a symlink"]


def test_skill_file_that_is_a_symlink_is_reported(tmp_path):
    _skill(tmp_path, "jf-one")
    skill = tmp_path / ".agents" / "skills" / "jf-one" / "SKILL.md"
    skill.unlink()
    secret = tmp_path / "private.md"
    secret.write_text("secret")
    skill.symlink_to(secret)
    assert layout_problems(tmp_path) == [".agents/skills/jf-one/SKILL.md: must be a regular file, not a symlink (it could point at a private file)"]


def test_real_tree_has_no_layout_problems():
    assert layout_problems(REPO) == []
