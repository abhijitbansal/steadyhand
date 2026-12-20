"""`jf skills list`: the README skills table is the command's own output, so the index cannot drift from the skills."""
import json
from pathlib import Path

import pytest

from jobfinder import cli, skills_index

REPO = Path(__file__).resolve().parent.parent
START, END = "<!-- jf-skills:start -->", "<!-- jf-skills:end -->"


def make(tmp_path, skills=(), commands=()):
    for name, front in skills:
        d = tmp_path / ".agents" / "skills" / name
        d.mkdir(parents=True)
        (d / "SKILL.md").write_text(f"---\nname: {name}\n{front}\n---\nbody\n")
    (tmp_path / ".claude" / "commands").mkdir(parents=True, exist_ok=True)
    for name, front in commands:
        (tmp_path / ".claude" / "commands" / f"{name}.md").write_text(f"---\n{front}\n---\nbody\n")
    return tmp_path


def test_summary_is_the_first_sentence_capped():
    assert skills_index.summarize("One. Two.") == "One."
    long = "x" * 400
    out = skills_index.summarize(long)
    assert len(out) == skills_index.SUMMARY_MAX and out.endswith("…")


def test_entries_are_skills_first_then_headless_commands_each_sorted(tmp_path):
    repo = make(tmp_path, skills=[("jf-b", "description: B skill."), ("jf-a", 'description: A skill.\ncompatibility: "needs a browser"')],
                commands=[("jf-run-headless", 'description: "Headless: run."')])
    entries = skills_index.collect(repo)
    assert [e.name for e in entries] == ["jf-a", "jf-b", "jf-run-headless"]
    assert entries[0].agents == skills_index.NEEDS_TOOLS and entries[1].agents == skills_index.ANY_AGENT
    assert entries[2].agents.startswith("Claude Code only")


def test_a_compatibility_line_that_starts_any_agent_is_any_agent(tmp_path):
    repo = make(tmp_path, skills=[("jf-a", 'description: A skill.\ncompatibility: "Any agent that can run jf and git."'),
                                  ("jf-b", 'description: B skill.\ncompatibility: "Needs a Gmail connector. Any other agent differs."')])
    entries = {e.name: e for e in skills_index.collect(repo)}
    assert entries["jf-a"].agents == skills_index.ANY_AGENT and entries["jf-b"].agents == skills_index.NEEDS_TOOLS


def test_pipe_in_a_summary_does_not_break_the_table(tmp_path):
    repo = make(tmp_path, skills=[("jf-a", 'description: "Pick a|b."')])
    assert "a/b" in skills_index.as_markdown(skills_index.collect(repo))


def test_unreadable_frontmatter_is_an_error(tmp_path):
    repo = make(tmp_path)
    (repo / ".agents" / "skills" / "jf-bad").mkdir(parents=True)
    (repo / ".agents" / "skills" / "jf-bad" / "SKILL.md").write_text("no front\n")
    with pytest.raises(ValueError):
        skills_index.collect(repo)


def test_command_prints_the_table(capsys):
    assert cli.main(["skills", "list", "--markdown"]) == 0
    out = capsys.readouterr().out
    assert out.startswith("| Name |") and "`jf-help`" in out and "`jf-tailor-headless`" in out


def test_readme_block_equals_the_generated_table():
    readme = (REPO / "README.md").read_text(encoding="utf-8")
    block = readme.split(START, 1)[1].split(END, 1)[0].strip()
    expected = skills_index.as_markdown(skills_index.collect(REPO))
    assert block == expected, "README skills table is stale: paste the output of `uv run jf skills list --markdown` between the markers"


def test_help_skill_mentions_every_other_skill_so_its_quick_map_cannot_miss_one():
    body = (REPO / ".agents" / "skills" / "jf-help" / "SKILL.md").read_text(encoding="utf-8")
    missing = [e.name for e in skills_index.collect(REPO) if e.kind == "skill" and e.name != "jf-help" and e.name not in body]
    assert missing == [], f"jf-help's quick map misses: {missing}"


def test_markdown_cells_escape_angle_brackets_and_stars(tmp_path):
    repo = make(tmp_path, skills=[("jf-a", 'description: "x"\nsummary: "Form at host/<org>/<id> for ats-*."')])
    cell = skills_index.as_markdown(skills_index.collect(repo))
    assert "&lt;org&gt;" in cell and "ats-\\*" in cell and "<org>" not in cell


def test_summary_field_wins_over_the_description(tmp_path):
    repo = make(tmp_path, skills=[("jf-a", 'description: "Symptom first. Use when."\nsummary: "What it does."')])
    assert skills_index.collect(repo)[0].summary == "What it does."


def test_crlf_frontmatter_is_read(tmp_path):
    repo = make(tmp_path)
    folder = repo / ".agents" / "skills" / "jf-crlf"
    folder.mkdir(parents=True)
    (folder / "SKILL.md").write_bytes(b"---\r\nname: jf-crlf\r\ndescription: Works.\r\n---\r\nbody\r\n")
    assert skills_index.collect(repo)[0].summary == "Works."


def test_json_carries_each_entrys_group_and_whether_only_you_can_start_it(tmp_path):
    repo = make(tmp_path, skills=[("jf-local", "description: Start it.\ndisable-model-invocation: true"), ("jf-status", "description: Status.")],
                commands=[("jf-run-headless", 'description: "Headless: run."')])
    rows = {row["name"]: row for row in json.loads(skills_index.as_json(skills_index.collect(repo)))}
    assert rows["jf-local"]["group"] == "start" and rows["jf-local"]["typed_only"] is True
    assert rows["jf-status"]["group"] == "daily" and rows["jf-status"]["typed_only"] is False
    assert rows["jf-run-headless"]["group"] == "headless" and rows["jf-run-headless"]["summary"] == "Headless: run."


def test_json_keeps_the_whole_first_sentence_while_the_table_stays_capped(tmp_path):
    long = "x" * 400
    repo = make(tmp_path, skills=[("jf-a", f'description: "{long}. Second."')])
    row = json.loads(skills_index.as_json(skills_index.collect(repo)))[0]
    assert row["sentence"] == f"{long}." and len(row["summary"]) == skills_index.SUMMARY_MAX


def test_the_help_page_still_recognises_the_agents_wording():
    page = (REPO / "local" / "lib" / "help-data.ts").read_text(encoding="utf-8")
    assert f'"{skills_index.NEEDS_TOOLS}"' in page and f'"{skills_index.ANY_AGENT}"' in page


def test_every_real_skill_has_a_group_so_the_help_page_cannot_drop_one():
    assert [e.name for e in skills_index.collect(REPO) if e.group not in skills_index.GROUP_ORDER] == []


def test_a_skill_with_no_group_shows_as_other_rather_than_vanishing(tmp_path):
    repo = make(tmp_path, skills=[("jf-brand-new", "description: New.")])
    assert skills_index.collect(repo)[0].group == skills_index.OTHER_GROUP


def test_command_prints_json(capsys):
    assert cli.main(["skills", "list", "--json"]) == 0
    assert "jf-help" in {row["name"] for row in json.loads(capsys.readouterr().out)}


def test_json_and_markdown_cannot_be_asked_for_together(capsys):
    with pytest.raises(SystemExit):
        cli.main(["skills", "list", "--json", "--markdown"])
    assert "not allowed with" in capsys.readouterr().err


def test_owner_only_skills_are_left_out_of_the_list(tmp_path):
    """Phase 3 R4: an owner-only skill (never shipped) is not listed, so the README table and the Help page read the same in the
    private repository and in the template."""
    for name, extra in (("jf-shared", ""), ("jf-mine", "owner-only: true\n")):
        path = tmp_path / ".agents" / "skills" / name / "SKILL.md"
        path.parent.mkdir(parents=True)
        path.write_text(f"---\nname: {name}\ndescription: Does a thing.\n{extra}---\n")
    assert [entry.name for entry in skills_index.collect(tmp_path)] == ["jf-shared"]
