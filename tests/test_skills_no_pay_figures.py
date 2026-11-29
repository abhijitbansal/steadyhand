"""No skill or command carries a pay figure (final review H1): the screening floors live only in the private answers file, and a
skill gets a pay check's flag from `jf comp`, never from numbers written into its own text."""
import re
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
ROUND_FIGURE = re.compile(r"(?<![\d.])[1-9]\d{2}[,_ ]?000(?![\d])|\$\s?[1-9]\d{2}\s?[kK]\b")


def test_no_skill_or_command_names_a_pay_figure():
    files = sorted([*(REPO / ".agents" / "skills").glob("*/SKILL.md"), *(REPO / ".claude" / "commands").glob("*.md")])
    hits = [f"{path.relative_to(REPO)}:{n}" for path in files
            for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1) if ROUND_FIGURE.search(line)]
    assert hits == []
