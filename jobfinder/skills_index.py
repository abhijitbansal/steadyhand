"""`jf skills list [--markdown|--json]`: every `jf-` skill and command in the repo, from their own frontmatter.

The README table is this command's `--markdown` output (a test fails when the two differ), so the index cannot drift.
Read-only. Exit 0, 2 on a skill file that cannot be read.
"""
from __future__ import annotations

import json
import re
from dataclasses import asdict, dataclass
from pathlib import Path

from . import frontmatter

PACKAGE_ROOT = Path(__file__).resolve().parent.parent
SUMMARY_MAX = 150
ANY_AGENT = "any agent"
NEEDS_TOOLS = "any agent with the tools in its compatibility line"
HEADLESS_GROUP, OTHER_GROUP = "headless", "other"
# The groups of the manager's Help page, in its order. A test fails when a real skill has none; until then it shows under "other".
GROUPS = {
    "start": ("jf-start", "jf-setup", "jf-local", "jf-extension", "jf-session", "jf-help"),
    "daily": ("jf-status", "jf-find-jobs", "jf-score", "jf-revalidate", "jf-tailor", "jf-apply", "jf-check-email", "jf-log-response", "jf-add-job", "jf-outreach", "jf-profile", "jf-bank", "jf-companies", "jf-update", "jf-site-setup"),
    "support": ("jf-apply-core", "jf-apply-handoff-record", "jf-chrome-form-widgets", "jf-ats-greenhouse", "jf-ats-ashby", "jf-ats-workday", "jf-ats-new-or-custom"),
}
GROUP_ORDER = (*GROUPS, HEADLESS_GROUP)


@dataclass(frozen=True)
class Entry:
    name: str
    kind: str  # skill | headless command
    agents: str
    summary: str
    group: str = OTHER_GROUP
    typed_only: bool = False  # the model cannot start it: the user types it
    sentence: str = ""  # the first sentence uncapped, for the Help page; the README table keeps the capped summary


def _group(name: str) -> str:
    return next((group for group, names in GROUPS.items() if name in names), OTHER_GROUP)


def _front(path: Path) -> dict:
    try:
        return frontmatter.read(path).meta
    except frontmatter.FrontmatterError as exc:
        raise ValueError(f"{path}: {frontmatter.one_line(exc)}") from exc


def first_sentence(description: str) -> str:
    return re.split(r"(?<=[.!?])\s", " ".join(str(description).split()), maxsplit=1)[0]


def summarize(description: str) -> str:
    sentence = first_sentence(description)
    if len(sentence) <= SUMMARY_MAX:
        return sentence
    return sentence[: SUMMARY_MAX - 1].rstrip() + "…"


def collect(repo: Path = PACKAGE_ROOT) -> list[Entry]:
    entries = []
    for path in sorted((repo / ".agents" / "skills").glob("*/SKILL.md")):
        front = _front(path)
        if front.get("owner-only") is True:  # never shipped in the template (template/manifest.yaml): not listed either
            continue
        compatibility = str(front.get("compatibility") or "")
        agents = ANY_AGENT if not compatibility or compatibility.lower().startswith("any agent") else NEEDS_TOOLS
        text = front.get("summary") or front.get("description", "")
        entries.append(Entry(path.parent.name, "skill", agents, summarize(text), _group(path.parent.name), front.get("disable-model-invocation") is True, first_sentence(text)))
    for path in sorted((repo / ".claude" / "commands").glob("jf-*.md")):
        text = _front(path).get("description", "")
        entries.append(Entry(path.stem, "headless command (run by the local manager)", "Claude Code only (the manager runs it)", summarize(text), HEADLESS_GROUP, sentence=first_sentence(text)))
    return sorted(entries, key=lambda e: (e.kind != "skill", e.name))


def as_text(entries: list[Entry]) -> str:
    return "\n".join(f"{e.name}  [{e.kind}; {e.agents}]\n    {e.summary}" for e in entries)


def _cell(text: str) -> str:
    return text.replace("|", "/").replace("<", "&lt;").replace(">", "&gt;").replace("*", "\\*")


def as_markdown(entries: list[Entry]) -> str:
    rows = ["| Name | Kind | Agents | What it does |", "|---|---|---|---|"]
    rows += [f"| `{e.name}` | {e.kind} | {e.agents} | {_cell(e.summary)} |" for e in entries]
    return "\n".join(rows)


def as_json(entries: list[Entry]) -> str:
    return json.dumps([asdict(entry) for entry in entries])


def cmd_list(root, args) -> int:
    entries = collect()
    print(as_json(entries) if args.json else as_markdown(entries) if args.markdown else as_text(entries))
    return 0


def add_commands(sub) -> None:
    parser = sub.add_parser("skills", help="list the jf- skills and commands of this repo")
    actions = parser.add_subparsers(dest="skills_command", required=True)
    listing = actions.add_parser("list", help="every skill and command with its one-line summary")
    shape = listing.add_mutually_exclusive_group()
    shape.add_argument("--markdown", action="store_true", help="a markdown table (the README block is this output)")
    shape.add_argument("--json", action="store_true", help="a JSON list with each entry's group (the manager's Help page reads this)")
    listing.set_defaults(func=cmd_list)
