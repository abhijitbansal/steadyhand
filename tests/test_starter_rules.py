"""The starter's profile/rules.md (release review C2): CLAUDE.md imports `@profile/rules.md`, so a fresh copy must have it, and the
outreach clearance it records must agree with profile/employer.json (`jf validate` checks the one parseable line)."""
import json
from pathlib import Path

import pytest

from jobfinder import cli, employer_cmd, init_workspace

REPO = Path(__file__).resolve().parent.parent
BLOCK = {"name": "Example Corp", "domains": ["example-corp.example"], "name_label": "example-corp",
         "brand_words": ["examplecorp"], "company_words": ["example"], "outreach_cleared": False}


@pytest.fixture
def ws(tmp_path):
    root = tmp_path / "copy"
    init_workspace.scaffold_starter(root, here=False)
    return root


def set_rules_line(root, answer):
    path = root / "profile" / "rules.md"
    path.write_text(path.read_text(encoding="utf-8").replace("Outreach cleared: no", f"Outreach cleared: {answer}"), encoding="utf-8")


def write_block(root, cleared):
    (root / "profile" / "employer.json").write_text(json.dumps({**BLOCK, "outreach_cleared": cleared}), encoding="utf-8")


def test_the_starter_writes_the_file_claude_md_imports(ws):
    assert "@profile/rules.md" in (REPO / "CLAUDE.md").read_text(encoding="utf-8")
    text = (ws / "profile" / "rules.md").read_text(encoding="utf-8")
    assert "Outreach cleared: no" in text and "never relaxes a hard rule" in text and "Pronouns" in text and "Positioning" in text


def test_the_starter_rules_pass_validate_and_the_employer_check(ws, capsys):
    assert cli.main(["--root", str(ws), "validate"]) == 0, capsys.readouterr().out
    assert employer_cmd.problems(ws) == []


def test_the_starter_rules_hold_no_owner_or_example_terms():
    text = (REPO / "examples" / "starter" / "profile" / "rules.md").read_text(encoding="utf-8")
    assert not any(term in text for term in ("Jordan", "Vandelay", "Initech", "Globex"))


def test_agreeing_rules_and_block_have_no_problem(ws):
    write_block(ws, False)
    assert employer_cmd.problems(ws) == []
    set_rules_line(ws, "yes")
    write_block(ws, True)
    assert employer_cmd.problems(ws) == []


@pytest.mark.parametrize("rules,block", [("yes", False), ("no", True)])
def test_a_disagreement_is_a_validate_error_that_names_the_authority(ws, capsys, rules, block):
    set_rules_line(ws, rules)
    write_block(ws, block)
    found = employer_cmd.problems(ws)
    assert len(found) == 1 and "profile/rules.md" in found[0] and "authority" in found[0] and "outreach_cleared" in found[0]
    assert cli.main(["--root", str(ws), "validate"]) == 1
    assert "outreach_cleared" in capsys.readouterr().out


def test_an_absent_line_or_file_is_fine_while_the_block_says_not_cleared(ws):
    write_block(ws, False)
    (ws / "profile" / "rules.md").write_text("# my rules\n\nNothing about outreach here.\n", encoding="utf-8")
    assert employer_cmd.problems(ws) == []
    (ws / "profile" / "rules.md").unlink()
    assert employer_cmd.problems(ws) == []


def test_a_cleared_block_needs_a_yes_line_in_the_rules_file(ws, capsys):
    """Absence is not clearance: `outreach_cleared: true` with no `Outreach cleared: yes` line is a validate problem (review F7)."""
    write_block(ws, True)
    for text in ("# my rules\n\nNothing about outreach here.\n", None):
        if text is None:
            (ws / "profile" / "rules.md").unlink()
        else:
            (ws / "profile" / "rules.md").write_text(text, encoding="utf-8")
        found = employer_cmd.problems(ws)
        assert len(found) == 1 and "profile/rules.md" in found[0] and "Outreach cleared: yes" in found[0]
    assert cli.main(["--root", str(ws), "validate"]) == 1
    assert "Outreach cleared: yes" in capsys.readouterr().out


@pytest.mark.parametrize("line,expected", [
    ("- Outreach cleared: yes", True),
    ("- **Outreach cleared:** yes", True),
    ("- Outreach cleared: **yes**", True),
    ("- Outreach cleared: `yes`", True),
    ("* __Outreach cleared:__ yes", True),
    ("1. Outreach cleared: yes", True),
    ("12) Outreach cleared: yes", True),
    ("> - Outreach cleared: yes", True),
    ("    - *Outreach cleared:* yes", True),
    ("Outreach cleared: Yes", True),
    ("- **Outreach cleared:** no", False),
    ("1. Outreach cleared: `no`", False),
    ("> Outreach cleared: maybe", False),
    ("- Outreach cleared: yesterday", False),
])
def test_the_outreach_line_is_read_through_markdown_marks(ws, line, expected):
    (ws / "profile" / "rules.md").write_text(f"# my rules\n\n{line}\n", encoding="utf-8")
    assert employer_cmd.rules_outreach(ws) is expected


def test_a_line_inside_a_fenced_code_block_is_not_the_rule(ws):
    fenced = "# my rules\n\n```\n- Outreach cleared: yes\n```\n\n- Outreach cleared: no\n"
    (ws / "profile" / "rules.md").write_text(fenced, encoding="utf-8")
    assert employer_cmd.rules_outreach(ws) is False
    tilde = "# my rules\n\n~~~md\n- Outreach cleared: yes\n~~~\n"
    (ws / "profile" / "rules.md").write_text(tilde, encoding="utf-8")
    assert employer_cmd.rules_outreach(ws) is None


def test_conflicting_lines_never_count_as_cleared(ws):
    (ws / "profile" / "rules.md").write_text("- Outreach cleared: yes\n- Outreach cleared: no\n", encoding="utf-8")
    assert employer_cmd.rules_outreach(ws) is False


def test_a_rules_line_without_an_employer_block_is_not_a_problem(ws):
    set_rules_line(ws, "yes")
    assert employer_cmd.problems(ws) == []
