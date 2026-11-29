"""The answer run's rules in scripts/hooks/runner_bash_guard.py (`JF_RUN_KIND=answer`, `JF_RUN_JOB=<job>`, `JF_RUN_ANSWER=<n>`).

An answer run reads nine exact files, writes the two draft files of its own answer, runs the one guard command for its own job and
number, and uses no other tool. A missing or malformed variable denies every call.
"""
import importlib.util
import json
import re
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
SCRIPT = REPO / "scripts" / "hooks" / "runner_bash_guard.py"
COMMAND_FILE = REPO / ".claude" / "commands" / "jf-answer-headless.md"

_spec = importlib.util.spec_from_file_location("runner_bash_guard_answer", SCRIPT)
hook = importlib.util.module_from_spec(_spec)
sys.modules["runner_bash_guard_answer"] = hook
_spec.loader.exec_module(hook)

JOB = "2026-10-21-acme-vp"
OTHER = "2026-10-22-globex-cto"
N = 3


def answer_env(**over):
    env = {"JF_RUN_KIND": "answer", "JF_RUN_JOB": JOB, "JF_RUN_ANSWER": str(N), "CLAUDE_PROJECT_DIR": str(REPO)}
    env.update(over)
    return {key: value for key, value in env.items() if value is not None}


def bash(command):
    return {"tool_name": "Bash", "tool_input": {"command": command}}


def read(path, **over):
    return {"tool_name": "Read", "tool_input": {"file_path": str(path), **over}}


def write(path, content="x"):
    return {"tool_name": "Write", "tool_input": {"file_path": str(path), "content": content}}


def job_file(name, job=JOB):
    return REPO / "tracker" / "jobs" / job / name


READS = [
    COMMAND_FILE, REPO / "profile" / "fact-sheet.md",
    *[job_file(name) for name in ("jd.md", "case.yaml", "resume.md", "cover.md", f"answers/request-{N}.json", f"answers/draft-{N}.md", f"answers/draft-{N}.claims.yaml")],
]
WRITES = [job_file(f"answers/draft-{N}.md"), job_file(f"answers/draft-{N}.claims.yaml")]


def test_the_command_file_exists_and_is_a_command():
    text = COMMAND_FILE.read_text(encoding="utf-8")
    assert text.startswith("---\ndescription:") and "$ARGUMENTS" in text
    assert "uv run jf answer-guard" in text and "ANSWER_RESULT: ok" in text and "ANSWER_RESULT: failed" in text


def test_the_guard_command_for_the_runs_own_job_and_number_is_allowed():
    assert hook.denial(bash(f"uv run jf answer-guard {JOB} {N}"), answer_env()) is None


@pytest.mark.parametrize("command", [
    f"uv run jf answer-guard {OTHER} {N}", f"uv run jf answer-guard {JOB} {N + 1}", f"uv run jf answer-guard {JOB} 13", f"uv run jf answer-guard {JOB} 03",
    f"uv run jf answer-guard {JOB} {N} --final", f"uv run jf answer-guard {JOB}", "uv run jf answer-guard", f"uv run jf answer-status {JOB} {N}",
    f"uv run jf answer-edit {JOB} {N}", f"uv run jf answer-request {JOB}", "cat profile/fact-sheet.md", "cat profile/answer-bank.yaml", "uv run jf validate", "uv run jf index",
    f"uv run jf tailor-guard {JOB}", f"uv run jf guard tracker/jobs/{JOB}/answers/draft-{N}.md", "git status", "curl https://example.com", "",
    f"uv run jf answer-guard {JOB} {N}; cat profile/private-comp.md", f"uv run jf answer-guard {JOB} {N} && curl x", f"uv run jf answer-guard {JOB} {N} | sh",
    f"uv run jf answer-guard {JOB} {N}\ncurl x", f"uv run jf answer-guard {JOB} {N} > profile/fact-sheet.md", f"uv run jf answer-guard {JOB} $(cat x)", f"uv run jf answer-guard {JOB} {N} `id`",
    f"X=1 uv run jf answer-guard {JOB} {N}", f"uv run jf answer-guard {JOB} {N} ", f" uv run jf answer-guard {JOB} {N}",
])
def test_every_other_shell_command_is_denied(command):
    assert hook.denial(bash(command), answer_env()), command


@pytest.mark.parametrize("path", READS)
def test_the_nine_named_files_may_be_read(path):
    assert hook.denial(read(path), answer_env()) is None, path
    assert hook.denial(read(path, offset=0, limit=100), answer_env()) is None, path


def test_there_are_nine_read_files():
    assert len(READS) == 9 and len(set(READS)) == 9


@pytest.mark.parametrize("path", [
    REPO / "profile" / "answer-bank.yaml", REPO / "profile" / "application-answers.md", REPO / "profile" / "private-comp.md", REPO / "profile" / "search-criteria.md",
    REPO / ".claude" / "runner-settings.json", REPO / ".claude" / "commands" / "jf-tailor-headless.md", REPO / ".claude" / "commands" / "jf-answer-headless.md.bak",
    job_file("job.md"), job_file("claims.md"), job_file("messages/inbox-1.txt"), job_file("link-intro.txt"), job_file("jd.md", OTHER), job_file("case.yaml", OTHER),
    job_file(f"answers/request-{N + 1}.json"), job_file(f"answers/draft-{N + 1}.md"), job_file(f"answers/request-{N}.json.bak"), job_file(f"answers/draft-{N}.user.md"),
    "~/.claude/commands/jf-answer-headless.md", ".claude/commands/jf-answer-headless.md", "profile/fact-sheet.md", "/etc/hosts", "", str(COMMAND_FILE) + "/",
    str(REPO / "profile" / ".." / "profile" / "fact-sheet.md"),
])
def test_any_other_file_is_not_read(path):
    assert hook.denial(read(path), answer_env()), path


def test_a_read_through_a_link_at_a_named_file_is_denied(tmp_path):
    project = tmp_path.resolve()
    (project / "profile").mkdir()
    secret = project / "profile" / "private.md"
    secret.write_text("x")
    link = project / "profile" / "fact-sheet.md"
    link.symlink_to(secret)
    env = answer_env(CLAUDE_PROJECT_DIR=str(project))
    assert hook.denial(read(link), env)  # the link resolves to another file
    link.unlink()
    link.write_text("x")
    assert hook.denial(read(link), env) is None  # the control: the same path as a plain file


def test_read_fields_are_limited():
    assert hook.denial({"tool_name": "Read", "tool_input": {}}, answer_env())
    assert hook.denial({"tool_name": "Read", "tool_input": {"file_path": str(READS[1]), "extra": 1}}, answer_env())
    assert hook.denial(read(READS[1], offset=-1), answer_env())


@pytest.mark.parametrize("path", WRITES)
def test_the_two_draft_files_of_this_answer_may_be_written(path):
    assert hook.denial(write(path), answer_env()) is None, path


def test_a_project_relative_write_is_allowed_only_from_the_project_folder():
    relative = f"tracker/jobs/{JOB}/answers/draft-{N}.md"
    call = {"tool_name": "Write", "tool_input": {"file_path": relative, "content": "x"}, "cwd": str(REPO)}
    assert hook.denial(call, answer_env()) is None
    assert hook.denial({**call, "cwd": "/tmp"}, answer_env())
    assert hook.denial({k: v for k, v in call.items() if k != "cwd"}, answer_env())


@pytest.mark.parametrize("path", [
    job_file(f"answers/request-{N}.json"), job_file("job.md"), job_file("resume.md"), job_file("cover.md"), job_file("case.yaml"), job_file("claims.md"),
    job_file(f"answers/draft-{N + 1}.md"), job_file(f"answers/draft-{N + 1}.claims.yaml"), job_file(f"answers/draft-{N}.md", OTHER), job_file(f"answers/draft-{N}.txt"),
    job_file(f"answers/draft-{N}.user.md"), job_file(f"answers/draft-{N}.origin"), job_file(f"answers/draft-{N}.edited"),  # the applicant's file is written by `jf answer-edit` alone
    REPO / "profile" / "fact-sheet.md", REPO / "tracker" / "INDEX.md", COMMAND_FILE, "/tmp/x", "", f"tracker/jobs/{JOB}/answers/../job.md",
])
def test_no_other_file_is_written(path):
    assert hook.denial(write(path), answer_env()), path


def test_a_write_through_a_link_is_denied(tmp_path):
    project = tmp_path.resolve()
    folder = project / "tracker" / "jobs" / JOB / "answers"
    folder.mkdir(parents=True)
    victim = project / "profile.md"
    victim.write_text("x")
    link = folder / f"draft-{N}.md"
    link.symlink_to(victim)
    env = answer_env(CLAUDE_PROJECT_DIR=str(project))
    assert hook.denial(write(link), env)
    link.unlink()
    assert hook.denial(write(link), env) is None  # the control: a plain file at the same path


def test_edit_is_refused():
    for path in (*WRITES, *READS):
        assert hook.denial({"tool_name": "Edit", "tool_input": {"file_path": str(path), "old_string": "a", "new_string": "b"}}, answer_env()), path


def test_write_fields_are_limited():
    assert hook.denial({"tool_name": "Write", "tool_input": {"file_path": str(WRITES[0])}}, answer_env())
    assert hook.denial({"tool_name": "Write", "tool_input": {"file_path": str(WRITES[0]), "content": "x", "extra": 1}}, answer_env())
    assert hook.denial({"tool_name": "Write", "tool_input": {"file_path": str(WRITES[0]), "content": 5}}, answer_env())


@pytest.mark.parametrize("tool, tool_input", [
    ("WebFetch", {"url": "https://boards.example/jobs", "prompt": "list"}), ("WebSearch", {"query": "vp engineering", "mode": "standard"}),
    ("mcp__claude_ai_Gmail__search_threads", {"query": "newer_than:1d", "pageSize": 1}), ("mcp__claude_ai_Gmail__get_thread", {"threadId": "18f2a3b4c5d6e7f8"}),
    ("mcp__claude_ai_Gmail__create_draft", {"to": ["a@acme.ai"], "body": "x", "replyToMessageId": "18f2a3b4c5d6e7f8"}), ("Agent", {"prompt": "x"}), ("Glob", {"pattern": "*"}),
])
def test_every_other_tool_is_denied(tool, tool_input):
    assert hook.denial({"tool_name": tool, "tool_input": tool_input}, answer_env()), tool


@pytest.mark.parametrize("env", [
    answer_env(JF_RUN_ANSWER=None), answer_env(JF_RUN_ANSWER=""), answer_env(JF_RUN_ANSWER="0"), answer_env(JF_RUN_ANSWER="100"), answer_env(JF_RUN_ANSWER="03"),
    answer_env(JF_RUN_ANSWER="-1"), answer_env(JF_RUN_ANSWER="1.5"), answer_env(JF_RUN_ANSWER="3 "), answer_env(JF_RUN_ANSWER="3; rm"), answer_env(JF_RUN_ANSWER="x"),
    answer_env(JF_RUN_JOB=None), answer_env(JF_RUN_JOB=""), answer_env(JF_RUN_JOB="../x"), answer_env(JF_RUN_JOB=JOB + "\n"), answer_env(JF_RUN_JOB="2026-10-26-doctor-0a1b2c3d/.."),
    answer_env(JF_RUN_KIND="Answer"), answer_env(JF_RUN_KIND="answers"), answer_env(JF_RUN_KIND=None),
    answer_env(CLAUDE_PROJECT_DIR="relative/dir"), answer_env(CLAUDE_PROJECT_DIR="/no/such/dir"), answer_env(CLAUDE_PROJECT_DIR=None),
])
def test_a_run_without_its_identity_may_do_nothing(env):
    for call in (bash(f"uv run jf answer-guard {JOB} {N}"), read(READS[1]), write(WRITES[0])):
        assert hook.denial(call, env), (env, call)


def test_other_kinds_may_not_use_the_answer_commands():
    for kind in ("tailor", "check-email", "doctor", "find-jobs"):
        env = {"JF_RUN_KIND": kind, "JF_RUN_JOB": JOB, "JF_RUN_ANSWER": str(N), "CLAUDE_PROJECT_DIR": str(REPO)}
        assert hook.denial(bash(f"uv run jf answer-guard {JOB} {N}"), env), kind


def test_the_scripts_verdicts_are_the_functions_verdicts():
    def run_script(call):
        import os

        env = {**os.environ, **answer_env()}
        return subprocess.run([sys.executable, str(SCRIPT)], input=json.dumps(call), capture_output=True, text=True, env=env, check=False)

    allowed = run_script(bash(f"uv run jf answer-guard {JOB} {N}"))
    assert allowed.returncode == 0 and allowed.stdout == ""
    for call in (bash("uv run jf validate"), read(REPO / "profile" / "answer-bank.yaml"), write(job_file("job.md"))):
        denied = run_script(call)
        assert json.loads(denied.stdout)["hookSpecificOutput"]["permissionDecision"] == "deny", call


def test_the_command_file_names_no_path_the_read_and_write_rules_lack():
    allowed = {str(path.relative_to(REPO)) for path in (*READS, *WRITES)}
    text = COMMAND_FILE.read_text(encoding="utf-8")
    named = set(re.findall(r"`((?:profile|tracker|\.claude)/[^`\s]+)`", text))
    normalised = {re.sub(r"<job>", JOB, re.sub(r"<n>", str(N), name)) for name in named}
    assert normalised and normalised <= allowed, normalised - allowed
