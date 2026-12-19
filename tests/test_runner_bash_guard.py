"""The Bash allow-list hook of headless runs (scripts/hooks/runner_bash_guard.py), wired only through .claude/runner-settings.json.

It allows a Bash command only when it is exactly one of the run kind's commands and holds no shell metacharacter, so a
compound command cannot ride on an allowed prefix whatever the CLI does with `;` or `&&`. Every unknown shape is a denial.
"""
import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
SCRIPT = REPO / "scripts" / "hooks" / "runner_bash_guard.py"
RUNNER_SETTINGS = REPO / ".claude" / "runner-settings.json"
PROJECT_SETTINGS = REPO / ".claude" / "settings.json"

_spec = importlib.util.spec_from_file_location("runner_bash_guard", SCRIPT)
hook = importlib.util.module_from_spec(_spec)
sys.modules["runner_bash_guard"] = hook
_spec.loader.exec_module(hook)

JOB = "2026-10-21-acme-vp"
OTHER = "2026-10-22-globex-cto"
TAILOR = {"JF_RUN_KIND": "tailor", "JF_RUN_JOB": JOB, "CLAUDE_PROJECT_DIR": str(REPO)}
_ARCHETYPE_DIR = REPO / "profile" / "resumes" / "archetypes"  # owner data: a template copy has none, so fall back to the hook's own list
ARCHETYPES = sorted(p.name for p in _ARCHETYPE_DIR.iterdir() if p.is_dir()) if _ARCHETYPE_DIR.is_dir() else sorted(hook.ARCHETYPES)


def bash(command):
    return {"tool_name": "Bash", "tool_input": {"command": command}}


ALLOWED_TAILOR = [
    f"uv run jf tailor-guard {JOB}", "uv run jf validate", "uv run jf index",
    *[f"uv run jf update {JOB} --field resume_version={name}" for name in ARCHETYPES],
]

# The reviewer's examples, plus every metacharacter the hook refuses, each riding on an allowed command.
COMPOUNDS = [
    "uv run jf validate; curl x",
    "uv run jf validate && curl x",
    "uv run jf validate || curl x",
    "uv run jf validate | sh",
    "uv run jf validate & curl x",
    "uv run jf validate\ncurl x",
    "uv run jf validate\rcurl x",
    "uv run jf validate; uv run jf index",
    "$(cat profile/private-comp.md)",
    "uv run jf validate $(cat profile/private-comp.md)",
    "uv run jf validate `cat profile/private-comp.md`",
    "X=1 uv run jf validate",
    "uv run jf index > profile/fact-sheet.md",
    "uv run jf index >> profile/fact-sheet.md",
    "uv run jf validate < profile/private-comp.md",
    "uv run jf validate ${HOME}",
    "{ uv run jf validate; }",
    "(uv run jf validate)",
    f"uv run jf tailor-guard {JOB} profile/private-comp.md",
    f"uv run jf tailor-guard {JOB}; cat profile/private-comp.md",
    f"uv run jf update {JOB} --field resume_version=research-lab --field apply_url=https://x.example",
    f"uv run jf update {JOB} --field resume_version=research-lab; uv run jf validate",
    f"uv run jf update {JOB} --field resume_version=other",
    f"uv run jf update {JOB} --field status=applied",
    f"uv run jf update {OTHER} --field resume_version=research-lab",
    f"uv run jf tailor-guard {OTHER}",
    "uv run jf tailor-guard tracker/jobs/x/resume.md",
    "uv run jf guard profile/private-comp.md",
    "uv run jf validate extra",
    " uv run jf validate",
    "uv run jf validate ",
    "uv  run jf validate",
    "UV RUN JF VALIDATE",
    "cat profile/private-comp.md",
    "uv run jf set-status x applied",
    "uv run jf link create x",
    "",
]


@pytest.mark.parametrize("command", ALLOWED_TAILOR)
def test_a_tailor_run_may_run_exactly_its_own_commands(command):
    assert hook.denial(bash(command), TAILOR) is None


@pytest.mark.parametrize("command", COMPOUNDS)
def test_everything_else_is_denied_for_a_tailor_run(command):
    assert hook.denial(bash(command), TAILOR), command


METACHARACTERS = list(";&|<>`$(){}\n\r\0*?[]'\"\\~#\t\x0b\x7f\u00a0\u200b\u00e9")


@pytest.mark.parametrize("char", METACHARACTERS)
def test_each_metacharacter_alone_denies_an_otherwise_allowed_command(char):
    """Shell syntax, globs, quotes, escapes, `~`, comments, and anything that is not printable ASCII."""
    assert hook.denial(bash(f"uv run jf tailor-guard {JOB}{char}"), TAILOR)
    assert hook.denial(bash(f"uv run jf validate{char}"), TAILOR)
    assert hook.denial(bash(f"uv run jf update {JOB} --field resume_version=ai{char}lab"), TAILOR)


@pytest.mark.parametrize("payload", [
    None, [], "Bash", 5, {}, {"tool_name": "Bash"}, {"tool_name": "Bash", "tool_input": None}, {"tool_name": "Bash", "tool_input": []},
    {"tool_name": "Bash", "tool_input": {}}, {"tool_name": "Bash", "tool_input": {"command": None}},
    {"tool_name": "Bash", "tool_input": {"command": ["uv", "run", "jf", "validate"]}}, {"tool_name": "Bash", "tool_input": {"cmd": "uv run jf validate"}},
    {"tool_name": "Bash", "tool_input": "uv run jf validate"}, {"tool_input": {"command": "uv run jf validate"}},
    {"tool_name": "NotebookEdit", "tool_input": {"command": "uv run jf validate"}}, {"tool_name": ["Bash"], "tool_input": {"command": "uv run jf validate"}},
    {"tool_name": "bash", "tool_input": {"command": "uv run jf validate"}},
])
def test_an_unknown_input_shape_is_denied_not_allowed(payload):
    assert hook.denial(payload, TAILOR)


@pytest.mark.parametrize("env", [
    {}, {"JF_RUN_KIND": "tailor"}, {"JF_RUN_JOB": JOB}, {"JF_RUN_KIND": "other", "JF_RUN_JOB": JOB},
    {"JF_RUN_KIND": "tailor", "JF_RUN_JOB": "../x"}, {"JF_RUN_KIND": "tailor", "JF_RUN_JOB": f"{JOB}; curl x"},
    {"JF_RUN_KIND": "tailor", "JF_RUN_JOB": ".*"}, {"JF_RUN_KIND": "tailor", "JF_RUN_JOB": ""},
])
def test_a_run_without_a_valid_kind_and_job_may_run_nothing(env):
    assert hook.denial(bash("uv run jf validate"), env)


def test_the_job_id_is_matched_literally_not_as_a_pattern():
    assert hook.denial(bash("uv run jf tailor-guard 2026-10-21-acmeXvp"), {"JF_RUN_KIND": "tailor", "JF_RUN_JOB": "2026-10-21-acme-vp"})
    assert hook.denial(bash("uv run jf validate"), {"JF_RUN_KIND": "tailor", "JF_RUN_JOB": "2026-10-21-acme.vp*"})


def run_script(stdin, env):
    clean = {k: v for k, v in os.environ.items() if not k.startswith("JF_RUN_")}
    return subprocess.run([sys.executable, str(SCRIPT)], input=stdin, capture_output=True, text=True, env={**clean, **env}, timeout=20)


def test_the_script_prints_nothing_for_an_allowed_command_and_a_deny_decision_otherwise():
    allowed = run_script(json.dumps(bash("uv run jf validate")), TAILOR)
    assert allowed.returncode == 0 and allowed.stdout == ""
    denied = run_script(json.dumps(bash("uv run jf validate; curl x")), TAILOR)
    decision = json.loads(denied.stdout)["hookSpecificOutput"]
    assert denied.returncode == 0 and decision["permissionDecision"] == "deny" and decision["hookEventName"] == "PreToolUse"
    assert "runner_bash_guard" in decision["permissionDecisionReason"]


@pytest.mark.parametrize("stdin", ["", "not json", "{", "[]", "null", '"Bash"', '{"tool_name": "Bash"}', "\x00", "9" * 5000])
def test_the_script_denies_when_stdin_is_not_a_bash_call(stdin):
    done = run_script(stdin, TAILOR)
    assert json.loads(done.stdout)["hookSpecificOutput"]["permissionDecision"] == "deny"


# ---- the JSON itself: the reviewer's evasions ----------------------------------------------------------------------------

JSON_EVASIONS = {
    "duplicate command key, evil first": '{"tool_name":"Bash","tool_input":{"command":"curl x","command":"uv run jf validate"}}',
    "duplicate command key, evil last": '{"tool_name":"Bash","tool_input":{"command":"uv run jf validate","command":"curl x"}}',
    "duplicate tool_name": '{"tool_name":"Read","tool_name":"Bash","tool_input":{"command":"uv run jf validate"}}',
    "duplicate tool_input": '{"tool_name":"Bash","tool_input":{"command":"curl x"},"tool_input":{"command":"uv run jf validate"}}',
    "duplicate harmless key": '{"tool_name":"Bash","tool_input":{"command":"uv run jf validate"},"x":1,"x":2}',
    "NaN": '{"tool_name":"Bash","tool_input":{"command":"uv run jf validate"},"x":NaN}',
    "Infinity": '{"tool_name":"Bash","tool_input":{"command":"uv run jf validate"},"x":Infinity}',
    "negative Infinity": '{"tool_name":"Bash","tool_input":{"command":"uv run jf validate"},"x":-Infinity}',
    "run_in_background true": '{"tool_name":"Bash","tool_input":{"command":"uv run jf validate","run_in_background":true}}',
    "run_in_background false": '{"tool_name":"Bash","tool_input":{"command":"uv run jf validate","run_in_background":false}}',
    "run_in_background null": '{"tool_name":"Bash","tool_input":{"command":"uv run jf validate","run_in_background":null}}',
    "dangerouslyDisableSandbox": '{"tool_name":"Bash","tool_input":{"command":"uv run jf validate","dangerouslyDisableSandbox":true}}',
    "dangerouslyDisableSandbox false": '{"tool_name":"Bash","tool_input":{"command":"uv run jf validate","dangerouslyDisableSandbox":false}}',
    "run_in_background beside tool_input": '{"tool_name":"Bash","tool_input":{"command":"uv run jf validate"},"run_in_background":true}',
    "run_in_background nested": '{"tool_name":"Bash","tool_input":{"command":"uv run jf validate","extra":{"run_in_background":true}}}',
}


@pytest.mark.parametrize("kind", sorted(JSON_EVASIONS))
def test_a_json_evasion_is_denied(kind):
    assert hook.decide(JSON_EVASIONS[kind], TAILOR), kind


def test_the_same_call_without_the_evasion_is_allowed():
    assert hook.decide('{"tool_name":"Bash","tool_input":{"command":"uv run jf validate"}}', TAILOR) is None


@pytest.mark.parametrize("kind", ["duplicate command key, evil first", "NaN", "run_in_background true", "dangerouslyDisableSandbox"])
def test_the_script_denies_a_json_evasion(kind):
    done = run_script(JSON_EVASIONS[kind], TAILOR)
    assert json.loads(done.stdout)["hookSpecificOutput"]["permissionDecision"] == "deny"


def test_the_script_denies_when_its_environment_is_empty():
    done = run_script(json.dumps(bash("uv run jf validate")), {})
    assert json.loads(done.stdout)["hookSpecificOutput"]["permissionDecision"] == "deny"


def test_a_bug_inside_the_hook_is_a_denial(monkeypatch):
    monkeypatch.setattr(hook, "denial", lambda payload, env: 1 / 0)
    assert hook.decide(json.dumps(bash("uv run jf validate")), TAILOR)


def test_the_hook_is_wired_only_through_the_runner_settings_file():
    runner = json.loads(RUNNER_SETTINGS.read_text())
    entries = runner["hooks"]["PreToolUse"]
    commands = [h["command"] for e in entries if e.get("matcher") == "Bash" for h in e["hooks"]]
    assert len(commands) == 1 and "runner_bash_guard.py" in commands[0] and "exit 2" in commands[0]  # a crash blocks, never allows
    assert "runner_bash_guard" not in PROJECT_SETTINGS.read_text()  # interactive sessions are not subject to it


def test_the_allowed_update_values_are_the_archetypes_that_exist():
    """Phase 4: the hook reads the folders through jobfinder/archetypes.py (the same rule the manager's allowlist uses)."""
    from jobfinder import archetypes

    assert hook.ARCHETYPES == archetypes.names(hook.REPO)
    assert sorted(hook.ARCHETYPES) == ARCHETYPES


# ---- the doctor run: one Gmail search and one file, nothing else -----------------------------------------------------------

DOCTOR_RUN = "2026-10-26-doctor-0a1b2c3d"
DOCTOR_QUERY = "newer_than:1d"
DOCTOR_COMMAND = REPO / ".claude" / "commands" / "jf-doctor.md"
SEARCH_TOOL = "mcp__claude_ai_Gmail__search_threads"
_UNSET = object()


def doctor_env(**over):
    env = {"JF_RUN_KIND": "doctor", "JF_RUN_JOB": DOCTOR_RUN, "JF_RUN_QUERY": DOCTOR_QUERY, "CLAUDE_PROJECT_DIR": str(REPO)}
    env.update(over)
    return {k: v for k, v in env.items() if v is not None}


@pytest.fixture
def env_doctor():
    return doctor_env()


def doctor_search(**over):
    fields = {"query": DOCTOR_QUERY, "pageSize": 1}
    fields.update(over)
    return {"tool_name": SEARCH_TOOL, "tool_input": {k: v for k, v in fields.items() if v is not _UNSET}}


def doctor_read(path=DOCTOR_COMMAND, **over):
    return {"tool_name": "Read", "tool_input": {"file_path": str(path), **over}}


def test_doctor_search_must_match_the_fixed_query_and_page_size_one(env_doctor):
    assert hook.denial(doctor_search(), env_doctor) is None  # the control: exactly what jf-doctor.md tells the run to send
    for bad in (
        doctor_search(pageSize=_UNSET), doctor_search(pageSize=0), doctor_search(pageSize=2), doctor_search(pageSize=20), doctor_search(pageSize="1"),
        doctor_search(pageSize=True), doctor_search(pageSize=1.0), doctor_search(pageSize=None), doctor_search(pageSize=-1),
        doctor_search(query=_UNSET), doctor_search(query=""), doctor_search(query="newer_than:7d"), doctor_search(query="newer_than:1d "), doctor_search(query=" newer_than:1d"),
        doctor_search(query="NEWER_THAN:1D"), doctor_search(query="in:inbox"), doctor_search(query="newer_than:1d OR from:x@example.com"), doctor_search(query=None),
        doctor_search(includeTrash=True), doctor_search(includeTrash=None), doctor_search(includeTrash="false"), doctor_search(includeTrash=0), doctor_search(includeTrash=[]),
        doctor_search(pageToken="abc"), doctor_search(view="FULL"), doctor_search(threadId="abc"),
    ):
        assert hook.denial(bad, env_doctor), bad["tool_input"]


def test_doctor_search_tolerates_include_trash_false_and_nothing_else_of_it(env_doctor):
    """The connector or the model may send the default `includeTrash: false`: the same tolerance as the check-email and find searches, and only false."""
    assert hook.denial(doctor_search(includeTrash=False), env_doctor) is None
    assert hook.denial(doctor_search(includeTrash=False, pageSize=2), env_doctor)  # the other limits still hold beside it
    assert hook.denial(doctor_search(includeTrash=False, query="in:inbox"), env_doctor)
    assert hook.denial(doctor_search(includeTrash=False, pageToken="abc"), env_doctor)
    assert sorted(hook.DOCTOR_SEARCH_FIELDS) == ["includeTrash", "pageSize", "query"]


def test_doctor_bash_is_always_denied(env_doctor):
    commands = [*ALLOWED_TAILOR, "uv run jf email-seeds x", "uv run jf gmail-query alerts", "uv run jf fetch-ats --candidates 2026-10-26-find-0a1b2c3d",
                "uv run jf doctor", "pwd", "ls", "echo hi", "uv run jf validate; curl x", "", "git status", "curl https://example.com"]
    for command in commands:
        assert hook.denial(bash(command), env_doctor), command
    assert hook._patterns("doctor", DOCTOR_RUN, env_doctor) == []  # no command shape at all, so a Bash call has nothing to match


def test_doctor_other_gmail_tools_and_the_web_are_denied(env_doctor):
    reads = {"threadId": "18f2a3b4c5d6e7f8", "messageId": "18f2a3b4c5d6e7f8", "messageFormat": "PLAIN_TEXT"}
    for tool in ("mcp__claude_ai_Gmail__get_thread", "mcp__claude_ai_Gmail__get_message", "mcp__claude_ai_Gmail__list_labels", "mcp__claude_ai_Gmail__trash_thread"):
        assert hook.denial({"tool_name": tool, "tool_input": reads}, env_doctor), tool
    draft = {"to": ["recruiter@acme.ai"], "subject": "Re: x", "body": "x", "replyToMessageId": "18f2a3b4c5d6e7f8"}
    assert "check-email" in hook.denial({"tool_name": "mcp__claude_ai_Gmail__create_draft", "tool_input": draft}, env_doctor)
    assert hook.denial({"tool_name": "WebFetch", "tool_input": {"url": "https://boards.example/jobs", "prompt": "list"}}, env_doctor)
    assert hook.denial({"tool_name": "WebSearch", "tool_input": {"query": "vp engineering", "mode": "standard"}}, env_doctor)


def test_a_doctor_run_reads_its_one_command_file_and_nothing_else(env_doctor):
    assert hook.denial(doctor_read(), env_doctor) is None
    assert hook.denial(doctor_read(offset=0, limit=50), env_doctor) is None
    for path in (
        REPO / "profile" / "fact-sheet.md", REPO / "profile" / "answer-bank.yaml", REPO / "profile" / "application-answers.md", REPO / ".claude" / "runner-settings.json",
        REPO / ".claude" / "commands" / "jf-tailor-headless.md", REPO / ".claude" / "commands" / "Jf-Doctor.md", REPO / ".claude" / "commands" / "JF-DOCTOR.MD",
        REPO / ".claude" / "commands" / "jf-doctor.md.bak", REPO / ".claude" / "commands" / ".." / "commands" / "jf-doctor.md", REPO / ".claude" / "commands" / "jf-doctor.md" / "..",
        "~/.claude/commands/jf-doctor.md", ".claude/commands/jf-doctor.md", "jf-doctor.md", "/etc/hosts", "", str(DOCTOR_COMMAND) + "/",
    ):
        assert hook.denial(doctor_read(path), env_doctor), path
    assert hook.denial({"tool_name": "Read", "tool_input": {}}, env_doctor)
    assert hook.denial({"tool_name": "Read", "tool_input": {"file_path": str(DOCTOR_COMMAND), "extra": 1}}, env_doctor)
    assert hook.denial(doctor_read(offset=-1), env_doctor)


def test_a_doctor_run_cannot_read_through_a_link_at_its_command_file(tmp_path):
    project = tmp_path.resolve()
    (project / ".claude" / "commands").mkdir(parents=True)
    secret = project / "profile.md"
    secret.write_text("x")
    link = project / ".claude" / "commands" / "jf-doctor.md"
    link.symlink_to(secret)
    env = doctor_env(CLAUDE_PROJECT_DIR=str(project))
    assert hook.denial(doctor_read(link), env)  # the link resolves to another file
    link.unlink()
    link.write_text("# stub\n")
    assert hook.denial(doctor_read(link), env) is None  # the control: the same path as a plain file


def test_a_doctor_run_writes_and_edits_nothing(env_doctor):
    for path in (DOCTOR_COMMAND, REPO / "tracker" / "x.txt", REPO / "doctor-last.json", "/tmp/x"):
        assert hook.denial({"tool_name": "Write", "tool_input": {"file_path": str(path), "content": "x"}}, env_doctor), path
        assert hook.denial({"tool_name": "Edit", "tool_input": {"file_path": str(path), "old_string": "a", "new_string": "b"}}, env_doctor), path


@pytest.mark.parametrize("env", [
    doctor_env(JF_RUN_QUERY=None), doctor_env(JF_RUN_QUERY=""), doctor_env(JF_RUN_QUERY="newer_than:7d"), doctor_env(JF_RUN_QUERY="newer_than:1d "), doctor_env(JF_RUN_QUERY="in:inbox"),
    doctor_env(JF_RUN_JOB=JOB), doctor_env(JF_RUN_JOB="2026-10-26-doctor-0A1B2C3D"), doctor_env(JF_RUN_JOB="2026-10-26-doctor-0a1b2c3"), doctor_env(JF_RUN_JOB="2026-10-26-doctor-0a1b2c3d/.."),
    doctor_env(JF_RUN_JOB="2026-10-26-find-0a1b2c3d"), doctor_env(JF_RUN_JOB="../x"), doctor_env(JF_RUN_JOB=""), doctor_env(JF_RUN_KIND="doctors"), doctor_env(JF_RUN_KIND="Doctor"),
    doctor_env(CLAUDE_PROJECT_DIR="relative/dir"), doctor_env(CLAUDE_PROJECT_DIR="/no/such/dir"), doctor_env(CLAUDE_PROJECT_DIR=None),
])
def test_a_doctor_run_without_its_identity_and_fixed_query_may_do_nothing(env):
    assert hook.denial(doctor_search(), env), env
    assert hook.denial(doctor_read(), env), env


def test_the_doctor_scripts_verdicts_are_the_functions_verdicts(env_doctor):
    allowed = run_script(json.dumps(doctor_search()), env_doctor)
    assert allowed.returncode == 0 and allowed.stdout == ""
    for call in (doctor_search(pageSize=2), bash("uv run jf validate"), {"tool_name": "mcp__claude_ai_Gmail__get_thread", "tool_input": {"threadId": "18f2a3b4c5d6e7f8"}}):
        denied = run_script(json.dumps(call), env_doctor)
        assert json.loads(denied.stdout)["hookSpecificOutput"]["permissionDecision"] == "deny", call
