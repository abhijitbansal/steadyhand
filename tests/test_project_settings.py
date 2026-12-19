"""Project .claude/settings.json: outbound-tool denies, the secret-file readers, the apply guard hook, ignored worktrees.

Static checks. They pin the rules AGENTS.md states in prose ("never send email", "agents never merge to
main", comp file never read) so a settings edit that drops one fails CI. They do not exercise Claude Code's
permission engine; that part is a manual check.
"""
from __future__ import annotations

import fnmatch
import json
from pathlib import Path

import pytest

from tests import owner_data

REPO =Path(__file__).resolve().parent.parent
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
    "Bash(cat *jf-local/private-answers*)",
    "Bash(head *jf-local/private-answers*)",
    "Bash(tail *jf-local/private-answers*)",
    "Bash(less *jf-local/private-answers*)",
    "Bash(sed *jf-local/private-answers*)",
    "Bash(awk *jf-local/private-answers*)",
    "Bash(grep *jf-local/private-answers*)",
    "Bash(rg *jf-local/private-answers*)",
    # `jf bank show` prints stored values, the comp figure included, into whatever session runs it
    # (combined review plan, T12 and the D1 interim deny, owner yes 2026-12-09).
    "Bash(uv run jf bank show*)",
    "Bash(jf bank show*)",
    "Bash(* jf bank show*)",
    # The extension pairing token (<config>/jf-local/pair-token) lets a caller read answers one key at a time through the
    # pair-gated routes, the comp figure's included, so it gets the same readers denied as the private answers file.
    "Read(**/jf-local/pair-token)",
    "Read(**/pair-token)",
    "Bash(cat *jf-local/pair-token*)",
    "Bash(head *jf-local/pair-token*)",
    "Bash(tail *jf-local/pair-token*)",
    "Bash(less *jf-local/pair-token*)",
    "Bash(sed *jf-local/pair-token*)",
    "Bash(awk *jf-local/pair-token*)",
    "Bash(grep *jf-local/pair-token*)",
    "Bash(rg *jf-local/pair-token*)",
    # A path rule with no prefix is anchored at the working directory, so the rules above miss `~/.config/jf-local/...`.
    # `//` is "absolute from the filesystem root" (code.claude.com/docs/en/permissions), and `//**/x` matches anywhere.
    "Read(//**/jf-local/pair-token)",
    "Read(//**/jf-local/private-answers.yaml)",
    "Read(//**/private-answers.yaml)",
    # Edit rules also cover the Write tool. A path-scoped Write(...) rule never matches, so none is listed. Only the two
    # files: a rule on the whole folder name would also lock the shipped `.agents/skills/jf-local/` skill.
    "Edit(//**/jf-local/pair-token)",
    "Edit(//**/jf-local/private-answers.yaml)",
    # The readers above are anchored on the folder name, so `cd ~/.config/jf-local && cat pair-token` would pass them. A
    # command that ends on the bare file name (after a space or a slash) is denied too; one that only mentions the name in
    # the middle, such as `grep -n pair-token AGENTS.md`, is not (review F5).
    "Bash(* pair-token)",
    "Bash(*/pair-token)",
    "Bash(* private-answers.yaml)",
    "Bash(*/private-answers.yaml)",
    # The runner starts `claude -p` through Node execFile, which the permission engine never sees; an interactive agent that
    # starts one itself gets an uncontained headless run (no runner settings, no hook).
    "Bash(claude -p*)",
    "Bash(claude --print*)",
    "Bash(* claude -p*)",
    "Bash(* claude --print*)",
    "Bash(claude * -p*)",
    "Bash(claude * --print*)",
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


def _rules(kind: str) -> list[str]:
    return SETTINGS.get("permissions", {}).get(kind, [])


@pytest.mark.parametrize("rule", REQUIRED_DENY)
def test_required_deny_rule_present(rule):
    assert rule in _rules("deny")


@pytest.mark.parametrize("rule", REQUIRED_ASK)
def test_outbound_calendar_and_drive_tools_ask_first(rule):
    assert rule in _rules("ask")


def _denied_by_edit_rule(absolute_path: str) -> bool:
    """Stand-in for the engine on absolute `Edit(//...)` rules: `**` and `*` match anything. Static."""
    patterns = [r[len("Edit(/"):-1].replace("**", "*") for r in _rules("deny") if r.startswith("Edit(//")]
    return any(fnmatch.fnmatchcase(absolute_path, pattern) for pattern in patterns)


def test_the_jf_local_edit_denies_cover_the_two_secret_files_only():
    """The `jf-local` skill folder shares the config folder's name: an edit deny on the whole folder would lock it."""
    assert _denied_by_edit_rule("/Users/jane/.config/jf-local/pair-token")
    assert _denied_by_edit_rule("/Users/jane/.config/jf-local/private-answers.yaml")
    assert not _denied_by_edit_rule("/Users/jane/copy/.agents/skills/jf-local/SKILL.md")


def _bash_patterns() -> list[str]:
    return [r[len("Bash("):-1] for r in _rules("deny") if r.startswith("Bash(") and r.endswith(")")]


def _denied_by_bash_rule(command: str) -> bool:
    """A simple stand-in for the engine's glob: `*` matches anything. Static, like the rest of this file."""
    return any(fnmatch.fnmatchcase(command, pattern) for pattern in _bash_patterns())


@pytest.mark.parametrize(
    "command",
    [
        "cat ~/.config/jf-local/pair-token",
        "head -c 20 /Users/jane/.config/jf-local/pair-token",
        "grep . $HOME/.config/jf-local/pair-token",
        "cat ~/.config/jf-local/private-answers.yaml",
        "grep . ~/.config/jf-local/private-answers.yaml",
        "cd ~/.config/jf-local && cat pair-token",
        "cat pair-token",
        "head -c 20 ./pair-token",
        "cat jf-local//pair-token",
        "cd ~/.config/jf-local && cat private-answers.yaml",
        "awk 1 ./private-answers.yaml",
    ],
)
def test_bash_readers_still_deny_the_two_secret_files(command):
    assert _denied_by_bash_rule(command)


@pytest.mark.parametrize(
    "command",
    [
        "grep -n pair-token AGENTS.md",
        "cat docs/pair-token-notes.md",
        "rg pair-token docs",
        "grep -n private-answers AGENTS.md",
        "rg private-answers docs",
        "cat docs/private-answers-notes.md",
    ],
)
def test_a_search_for_the_word_pair_token_or_private_answers_is_not_denied(command):
    """The readers are anchored on the secret files' folder, so reading the docs that mention them is not blocked (review F12)."""
    assert not _denied_by_bash_rule(command)


@pytest.mark.parametrize(
    "command",
    [
        "claude -p hello",
        "claude --print hello",
        "cd x && claude -p '/jf-tailor-headless job'",
        "FOO=1 claude --print hello",
        "claude --model x -p hello",
        "claude --model x --print hello",
    ],
)
def test_an_agent_cannot_start_a_headless_claude(command):
    assert _denied_by_bash_rule(command)


def test_mcp_rules_have_no_parentheses():
    """Claude Code skips an `mcp__` rule that carries parentheses, which would silently disable it."""
    bad = [r for r in _rules("deny") + _rules("ask") if r.startswith("mcp__") and "(" in r]
    assert bad == []


def test_a_plugin_trim_only_turns_plugins_off_and_never_ships():
    """The owner's plugin trim names plugins and marketplaces only the owner has installed. It may only turn plugins off, and
    `jf template export` drops it (`template_export.PERSONAL_SETTINGS_KEYS`), so a copy's settings never carry it."""
    from jobfinder import template_export
    assert set(template_export.PERSONAL_SETTINGS_KEYS) == {"enabledPlugins", "extraKnownMarketplaces"}
    assert "extraKnownMarketplaces" not in SETTINGS
    assert all(value is False for value in SETTINGS.get("enabledPlugins", {}).values())


@owner_data.private_repo_only
def test_the_owners_imessage_plugin_stays_off():
    """The reply deny is not enough: the plugin's read tools return when it is on. A template copy ships no plugin trim at all,
    so this pin runs only in the owner's repository (review F16)."""
    assert SETTINGS.get("enabledPlugins", {}).get("imessage@claude-plugins-official") is False


def test_apply_guard_hook_still_wired():
    hooks = SETTINGS["hooks"]["PreToolUse"]
    commands = [h["command"] for entry in hooks for h in entry["hooks"]]
    assert any("apply_guard.py" in c for c in commands)


def test_nested_worktrees_are_gitignored():
    ignored = (REPO / ".gitignore").read_text(encoding="utf-8").splitlines()
    assert ".claude/worktrees/" in ignored


def test_guard_escape_hatch_not_set_in_any_project_settings_file():
    """JF_APPLY_GUARD_OFF=1 disables apply_guard; it must never ride in a project settings file."""
    files = sorted((REPO / ".claude").glob("settings*.json"))
    assert files, "no project settings files found"
    assert [f.name for f in files if "JF_APPLY_GUARD_OFF" in f.read_text(encoding="utf-8")] == []
