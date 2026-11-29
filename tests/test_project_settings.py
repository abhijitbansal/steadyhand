"""Project .claude/settings.json: outbound-tool denies, plugin trim, ignored worktrees.

Static checks. They pin the rules AGENTS.md states in prose ("never send email", "agents never merge to
main", comp file never read) so a settings edit that drops one fails CI. They do not exercise Claude Code's
permission engine; that part is on the manual checklist (docs/test-checklists/).
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parent.parent
SETTINGS = json.loads((REPO / ".claude" / "settings.json").read_text(encoding="utf-8"))

REQUIRED_DENY = (
    "mcp__claude_ai_Gmail__send_message",
    "mcp__claude_ai_Gmail__reply",
    "mcp__claude_ai_Gmail__forward",
    "mcp__claude_ai_Gmail__send*",
    "mcp__plugin_imessage_imessage__reply",
    "Bash(gh pr merge *)",
    "Bash(git push --force*)",
    "Bash(git push -f *)",
    "Bash(git push * --force*)",
    "Bash(git push * -f*)",
    "Bash(git push * +*)",
    "Bash(git push * main)",
    "Bash(git push * main *)",
    "Bash(git push *:main*)",
    "Read(**/private-comp.md)",
    "Read(/profile/private-comp.md)",
    "Bash(cat *private-comp*)",
    "Bash(grep *private-comp*)",
    # The private answers file (the bank's comp figure) gets the same readers denied as the comp file.
    "Read(**/jf-local/private-answers.yaml)",
    "Read(**/private-answers.yaml)",
    "Bash(cat *private-answers*)",
    "Bash(head *private-answers*)",
    "Bash(tail *private-answers*)",
    "Bash(less *private-answers*)",
    "Bash(sed *private-answers*)",
    "Bash(awk *private-answers*)",
    "Bash(grep *private-answers*)",
    "Bash(rg *private-answers*)",
)
REQUIRED_ASK = (
    "mcp__claude_ai_Google_Calendar__create_event",
    "mcp__claude_ai_Google_Calendar__update_event",
    "mcp__claude_ai_Google_Calendar__respond_to_event",
    "mcp__claude_ai_Google_Calendar__delete_event",
    "mcp__claude_ai_Google_Drive__share_file",
    "mcp__claude_ai_Google_Drive__create_file",
    "mcp__claude_ai_Google_Drive__update_file",
    "mcp__claude_ai_Google_Drive__copy_file",
    "mcp__claude_ai_Google_Drive__trash_file",
)
# Plugins that add skills, agents, hooks or connectors this repo never uses (Python + Next.js on Cloudflare).
REQUIRED_DISABLED_PLUGINS = (
    "ios-dev@claude-skills",
    "swift-lsp@claude-plugins-official",
    "vercel@claude-plugins-official",
    "sonarqube@claude-plugins-official",
    "plugin-dev@claude-plugins-official",
    "mattpocock-skills@claude-plugins-official",
    "imessage@claude-plugins-official",
    "cowork-plugin-management@synced",
    "data@synced",
    "design@synced",
    "engineering@synced",
    "enterprise-search@synced",
    "finance@synced",
    "legal@synced",
    "marketing@synced",
    "operations@synced",
    "pdf-viewer@synced",
    "product-management@synced",
    "productivity@synced",
)


def _rules(kind: str) -> list[str]:
    return SETTINGS.get("permissions", {}).get(kind, [])


@pytest.mark.parametrize("rule", REQUIRED_DENY)
def test_required_deny_rule_present(rule):
    assert rule in _rules("deny")


@pytest.mark.parametrize("rule", REQUIRED_ASK)
def test_outbound_calendar_and_drive_tools_ask_first(rule):
    assert rule in _rules("ask")


def test_mcp_rules_have_no_parentheses():
    """Claude Code skips an `mcp__` rule that carries parentheses, which would silently disable it."""
    bad = [r for r in _rules("deny") + _rules("ask") if r.startswith("mcp__") and "(" in r]
    assert bad == []


@pytest.mark.parametrize("plugin", REQUIRED_DISABLED_PLUGINS)
def test_unused_plugin_disabled(plugin):
    assert SETTINGS.get("enabledPlugins", {}).get(plugin) is False


def test_apply_guard_hook_still_wired():
    hooks = SETTINGS["hooks"]["PreToolUse"]
    commands = [h["command"] for entry in hooks for h in entry["hooks"]]
    assert any("apply_guard.py" in c for c in commands)


def test_nested_worktrees_are_gitignored():
    ignored = (REPO / ".gitignore").read_text(encoding="utf-8").splitlines()
    assert ".claude/worktrees/" in ignored


def test_design_plugin_stays_enabled_for_site_work():
    """~/.claude/skills/design-router sends site/ UI work to impeccable:impeccable."""
    assert SETTINGS["enabledPlugins"].get("impeccable@impeccable", True) is True


def test_guard_escape_hatch_not_set_in_any_project_settings_file():
    """JF_APPLY_GUARD_OFF=1 disables apply_guard; it must never ride in a project settings file."""
    files = sorted((REPO / ".claude").glob("settings*.json"))
    assert files, "no project settings files found"
    assert [f.name for f in files if "JF_APPLY_GUARD_OFF" in f.read_text(encoding="utf-8")] == []
