"""The form-plan run's rules in scripts/hooks/runner_bash_guard.py (`JF_RUN_KIND=form-plan`, `JF_RUN_JOB=<job>`, `JF_RUN_FORM_PLAN=<n>`).

A form-plan run reads its command file, the fact sheet, four files of its job and the files of its own plan folder, writes `plan.json` and the
draft files of that folder (k 1 to 10), runs exactly `uv run jf form-plan values <job> <n>` and `uv run jf form-plan check <job> <n>`, and uses no
other tool. A missing or malformed variable denies every call. The folder holds page text, so it is the one place an injected label could reach.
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
COMMAND_FILE = REPO / ".claude" / "commands" / "jf-form-plan-headless.md"

_spec = importlib.util.spec_from_file_location("runner_bash_guard_form_plan", SCRIPT)
hook = importlib.util.module_from_spec(_spec)
sys.modules["runner_bash_guard_form_plan"] = hook
_spec.loader.exec_module(hook)

JOB = "2026-10-21-acme-vp"
OTHER = "2026-10-22-globex-cto"
N = 3
DRAFTS = range(1, 11)


def plan_env(**over):
    env = {"JF_RUN_KIND": "form-plan", "JF_RUN_JOB": JOB, "JF_RUN_FORM_PLAN": str(N), "CLAUDE_PROJECT_DIR": str(REPO)}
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


def plan_file(name, job=JOB, n=N):
    return job_file(f"form-plans/{n}/{name}", job)


FIXED = ("request.json", "hint.json", "bank-index.json", "values.json", "plan.json")
DRAFT_FILES = [name for k in DRAFTS for name in (f"draft-{k}.md", f"draft-{k}.claims.yaml")]
READS = [
    COMMAND_FILE, REPO / "profile" / "fact-sheet.md",
    *[job_file(name) for name in ("jd.md", "case.yaml", "resume.md", "cover.md")],
    *[plan_file(name) for name in (*FIXED, *DRAFT_FILES)],
]
WRITES = [plan_file(name) for name in ("plan.json", *DRAFT_FILES)]


def test_the_command_file_exists_and_is_a_command():
    text = COMMAND_FILE.read_text(encoding="utf-8")
    assert text.startswith("---\ndescription:") and "$ARGUMENTS" in text
    assert "uv run jf form-plan values" in text and "uv run jf form-plan check" in text
    assert "FORM_PLAN_RESULT: ok" in text and "FORM_PLAN_RESULT: failed" in text


def test_the_command_file_describes_values_json_as_jf_writes_it():
    """`jf form-plan values` writes {"rows": [...]}: a select or radio `jf` matched is {field_id, key, option} (no value), the rest {field_id, key, value}.
    A run told otherwise would guess its own option, which `check` accepts (it tests membership only) and `resolve` fills."""
    text = COMMAND_FILE.read_text(encoding="utf-8")
    assert '{"rows": [...]}' in text and "{field_id, key, option}" in text and "{field_id, key, value}" in text
    assert "{field_id, key, value}`." not in text  # the old one-shape sentence
    assert "copy `option` exactly" in text


def test_the_command_file_states_the_rules_check_applies():
    """The command file must not be looser or narrower than jobfinder/formplan_check.py (a wasted check-and-fix turn, or a draft the check refuses)."""
    text = COMMAND_FILE.read_text(encoding="utf-8")
    assert "grievance" in text and "no amount of money" in text  # `ask`: money and grievance terms are refused
    assert "a text field must have one" in text  # `draft`: a text field needs a maxLength, 100 or more; a textarea's, when it has one, is 100 or more too
    assert "`#<position>`" in text  # the row id of an unknown or repeated row
    assert "You have 20 turns" not in text and "a limited number of turns" in text  # JF_RUN_MAX_TURNS can lower the cap


@pytest.mark.parametrize("sub", ["values", "check"])
def test_the_two_commands_for_the_runs_own_job_and_number_are_allowed(sub):
    assert hook.denial(bash(f"uv run jf form-plan {sub} {JOB} {N}"), plan_env()) is None


@pytest.mark.parametrize("command", [
    f"uv run jf form-plan resolve {JOB} {N}", f"uv run jf form-plan request {JOB}", f"uv run jf form-plan status {JOB} {N}", f"uv run jf form-plan edit {JOB} {N}",
    f"uv run jf form-plan clear {JOB}", f"uv run jf form-plan check {OTHER} {N}", f"uv run jf form-plan check {JOB} {N + 1}", f"uv run jf form-plan check {JOB} 13",
    f"uv run jf form-plan check {JOB} 03", f"uv run jf form-plan values {OTHER} {N}", f"uv run jf form-plan values {JOB} {N + 1}", f"uv run jf form-plan check {JOB}",
    f"uv run jf form-plan check {JOB} {N} --final", "uv run jf form-plan check", "uv run jf form-plan", f"uv run jf form-plan {JOB} {N}",
    f"uv run jf answer-guard {JOB} {N}", f"uv run jf answer-status {JOB} {N}", f"uv run jf answer-request {JOB}", "uv run jf bank show", "uv run jf bank resolve",
    "uv run jf validate", "uv run jf index", f"uv run jf tailor-guard {JOB}", f"uv run jf guard tracker/jobs/{JOB}/form-plans/{N}/plan.json", "cat profile/fact-sheet.md",
    "cat profile/answer-bank.yaml", "git status", "curl https://example.com", "",
    f"uv run jf form-plan check {JOB} {N}; ls", f"uv run jf form-plan check {JOB} {N}; cat profile/private-comp.md", f"uv run jf form-plan values {JOB} {N} && curl x",
    f"uv run jf form-plan check {JOB} {N} | sh", f"uv run jf form-plan check {JOB} {N}\ncurl x", f"uv run jf form-plan check {JOB} {N} > profile/fact-sheet.md",
    f"uv run jf form-plan check {JOB} $(cat x)", f"uv run jf form-plan check {JOB} {N} `id`", f"X=1 uv run jf form-plan check {JOB} {N}",
    f"uv run jf form-plan check {JOB} {N} ", f" uv run jf form-plan check {JOB} {N}",
])
def test_every_other_shell_command_is_denied(command):
    assert hook.denial(bash(command), plan_env()), command


@pytest.mark.parametrize("path", READS)
def test_the_named_files_may_be_read(path):
    assert hook.denial(read(path), plan_env()) is None, path
    assert hook.denial(read(path, offset=0, limit=100), plan_env()) is None, path


def test_there_are_thirty_one_read_files_and_twenty_one_write_files():
    assert len(READS) == 31 and len(set(READS)) == 31
    assert len(WRITES) == 21 and len(set(WRITES)) == 21


@pytest.mark.parametrize("path", [
    REPO / "profile" / "answer-bank.yaml", REPO / "profile" / "application-answers.md", REPO / "profile" / "private-comp.md", REPO / "profile" / "search-criteria.md",
    REPO / ".claude" / "runner-settings.json", REPO / ".claude" / "commands" / "jf-tailor-headless.md", REPO / ".claude" / "commands" / "jf-answer-headless.md",
    REPO / ".claude" / "commands" / "jf-form-plan-headless.md.bak",
    job_file("job.md"), job_file("claims.md"), job_file("messages/inbox-1.txt"), job_file("link-intro.txt"), job_file("jd.md", OTHER), job_file("case.yaml", OTHER),
    plan_file("user.json"), plan_file("draft-1.user.md"), plan_file("draft-11.md"), plan_file("draft-11.claims.yaml"), plan_file("draft-0.md"), plan_file("plan.json.bak"),
    plan_file("request.json", n=N + 1), plan_file("plan.json", n=N + 1), plan_file("request.json", job=OTHER), plan_file("values.json", job=OTHER), plan_file(".values.lock"),
    plan_file("request.json", n="03"), plan_file("request.json", n=0),
    job_file("answers/request-1.json"), job_file("answers/draft-1.md"),
    "~/.claude/commands/jf-form-plan-headless.md", ".claude/commands/jf-form-plan-headless.md", "profile/fact-sheet.md", "/etc/hosts", "", str(COMMAND_FILE) + "/",
    str(REPO / "profile" / ".." / "profile" / "fact-sheet.md"), str(plan_file("request.json")).replace("form-plans", "form-plans/../form-plans"),
])
def test_any_other_file_is_not_read(path):
    assert hook.denial(read(path), plan_env()), path


def test_a_read_through_a_link_at_a_named_file_is_denied(tmp_path):
    project = tmp_path.resolve()
    (project / "profile").mkdir()
    secret = project / "profile" / "private.md"
    secret.write_text("x")
    link = project / "profile" / "fact-sheet.md"
    link.symlink_to(secret)
    env = plan_env(CLAUDE_PROJECT_DIR=str(project))
    assert hook.denial(read(link), env)  # the link resolves to another file
    link.unlink()
    link.write_text("x")
    assert hook.denial(read(link), env) is None  # the control: the same path as a plain file


def test_the_plan_folder_as_a_link_is_denied_for_read_and_write(tmp_path):
    project = tmp_path.resolve()
    jobs = project / "tracker" / "jobs" / JOB / "form-plans"
    jobs.mkdir(parents=True)
    elsewhere = project / "elsewhere"
    elsewhere.mkdir()
    (elsewhere / "plan.json").write_text("x")
    (elsewhere / "request.json").write_text("x")
    folder = jobs / str(N)
    env = plan_env(CLAUDE_PROJECT_DIR=str(project))
    folder.symlink_to(elsewhere, target_is_directory=True)
    assert hook.denial(read(folder / "request.json"), env)
    assert hook.denial(write(folder / "plan.json"), env)
    folder.unlink()
    folder.mkdir()
    (folder / "plan.json").write_text("x")
    (folder / "request.json").write_text("x")
    assert hook.denial(read(folder / "plan.json"), env) is None  # the control: a plain folder at the same path
    assert hook.denial(write(folder / "plan.json"), env) is None


def test_read_fields_are_limited():
    assert hook.denial({"tool_name": "Read", "tool_input": {}}, plan_env())
    assert hook.denial({"tool_name": "Read", "tool_input": {"file_path": str(READS[1]), "extra": 1}}, plan_env())
    assert hook.denial(read(READS[1], offset=-1), plan_env())


def live_project(tmp_path, with_request=True):
    """A project folder whose plan folder holds `request.json` (a live plan), or does not (the plan was cleared under the run)."""
    project = tmp_path.resolve()
    folder = project / "tracker" / "jobs" / JOB / "form-plans" / str(N)
    folder.mkdir(parents=True)
    if with_request:
        (folder / "request.json").write_text("{}", encoding="utf-8")
    return project


@pytest.mark.parametrize("path", WRITES)
def test_plan_json_and_the_ten_drafts_may_be_written(path, tmp_path):
    project = live_project(tmp_path)
    assert hook.denial(write(project / path.relative_to(REPO)), plan_env(CLAUDE_PROJECT_DIR=str(project))) is None, path


@pytest.mark.parametrize("path", WRITES)
def test_no_write_lands_in_a_plan_folder_whose_request_is_gone(path, tmp_path):
    """A job that left `tailored` has its form-plans folder cleared; a run still going must not write a plan and drafts into the empty folder (nothing would ever clear them)."""
    project = live_project(tmp_path, with_request=False)
    assert hook.denial(write(project / path.relative_to(REPO)), plan_env(CLAUDE_PROJECT_DIR=str(project)))
    (project / "tracker" / "jobs" / JOB / "form-plans" / str(N) / "request.json").write_text("{}", encoding="utf-8")
    assert hook.denial(write(project / path.relative_to(REPO)), plan_env(CLAUDE_PROJECT_DIR=str(project))) is None  # the control: the same call with the request back


def test_a_write_is_denied_when_the_whole_plan_folder_is_gone(tmp_path):
    project = tmp_path.resolve()
    assert hook.denial(write(project / "tracker" / "jobs" / JOB / "form-plans" / str(N) / "plan.json"), plan_env(CLAUDE_PROJECT_DIR=str(project)))


def test_a_request_json_that_is_a_link_does_not_count_as_a_live_plan(tmp_path):
    project = live_project(tmp_path, with_request=False)
    folder = project / "tracker" / "jobs" / JOB / "form-plans" / str(N)
    (project / "x.json").write_text("{}", encoding="utf-8")
    (folder / "request.json").symlink_to(project / "x.json")
    assert hook.denial(write(folder / "plan.json"), plan_env(CLAUDE_PROJECT_DIR=str(project)))


def test_a_project_relative_write_is_allowed_only_from_the_project_folder(tmp_path):
    project = live_project(tmp_path)
    env = plan_env(CLAUDE_PROJECT_DIR=str(project))
    relative = f"tracker/jobs/{JOB}/form-plans/{N}/plan.json"
    call = {"tool_name": "Write", "tool_input": {"file_path": relative, "content": "x"}, "cwd": str(project)}
    assert hook.denial(call, env) is None
    assert hook.denial({**call, "cwd": "/tmp"}, env)
    assert hook.denial({k: v for k, v in call.items() if k != "cwd"}, env)


@pytest.mark.parametrize("path", [
    plan_file("user.json"), plan_file("request.json"), plan_file("hint.json"), plan_file("bank-index.json"), plan_file("values.json"), plan_file(".values.lock"),
    plan_file("draft-1.user.md"), plan_file("draft-11.md"), plan_file("draft-11.claims.yaml"), plan_file("draft-0.md"), plan_file("draft-1.txt"), plan_file("draft-1.origin"),
    plan_file("plan.json", n=N + 1), plan_file("draft-1.md", n=N + 1), plan_file("plan.json", job=OTHER), plan_file("draft-1.md", job=OTHER),
    job_file("job.md"), job_file("resume.md"), job_file("cover.md"), job_file("case.yaml"), job_file("claims.md"), job_file("jd.md"),
    job_file(f"answers/draft-{N}.md"), REPO / "profile" / "fact-sheet.md", REPO / "tracker" / "INDEX.md", COMMAND_FILE, "/tmp/x", "",
    f"tracker/jobs/{JOB}/form-plans/{N}/../{N}/../../job.md", f"tracker/jobs/{JOB}/form-plans/{N}/plan.json/",
])
def test_no_other_file_is_written(path):
    assert hook.denial(write(path), plan_env()), path


def test_edit_is_refused():
    for path in (*WRITES, *READS):
        assert hook.denial({"tool_name": "Edit", "tool_input": {"file_path": str(path), "old_string": "a", "new_string": "b"}}, plan_env()), path


def test_write_fields_are_limited():
    assert hook.denial({"tool_name": "Write", "tool_input": {"file_path": str(WRITES[0])}}, plan_env())
    assert hook.denial({"tool_name": "Write", "tool_input": {"file_path": str(WRITES[0]), "content": "x", "extra": 1}}, plan_env())
    assert hook.denial({"tool_name": "Write", "tool_input": {"file_path": str(WRITES[0]), "content": 5}}, plan_env())


@pytest.mark.parametrize("tool, tool_input", [
    ("WebFetch", {"url": "https://boards.example/jobs", "prompt": "list"}), ("WebSearch", {"query": "vp engineering", "mode": "standard"}),
    ("mcp__claude_ai_Gmail__search_threads", {"query": "newer_than:1d", "pageSize": 1}), ("mcp__claude_ai_Gmail__get_thread", {"threadId": "18f2a3b4c5d6e7f8"}),
    ("mcp__claude_ai_Gmail__create_draft", {"to": ["a@acme.ai"], "body": "x", "replyToMessageId": "18f2a3b4c5d6e7f8"}), ("Agent", {"prompt": "x"}), ("Glob", {"pattern": "*"}),
])
def test_every_other_tool_is_denied(tool, tool_input):
    assert hook.denial({"tool_name": tool, "tool_input": tool_input}, plan_env()), tool


@pytest.mark.parametrize("env", [
    plan_env(JF_RUN_FORM_PLAN=None), plan_env(JF_RUN_FORM_PLAN=""), plan_env(JF_RUN_FORM_PLAN="0"), plan_env(JF_RUN_FORM_PLAN="100"), plan_env(JF_RUN_FORM_PLAN="03"),
    plan_env(JF_RUN_FORM_PLAN="-1"), plan_env(JF_RUN_FORM_PLAN="1.5"), plan_env(JF_RUN_FORM_PLAN="3 "), plan_env(JF_RUN_FORM_PLAN="3; rm"), plan_env(JF_RUN_FORM_PLAN="x"),
    plan_env(JF_RUN_JOB=None), plan_env(JF_RUN_JOB=""), plan_env(JF_RUN_JOB="../x"), plan_env(JF_RUN_JOB=JOB + "\n"), plan_env(JF_RUN_JOB="2026-10-26-doctor-0a1b2c3d/.."),
    plan_env(JF_RUN_KIND="Form-Plan"), plan_env(JF_RUN_KIND="form_plan"), plan_env(JF_RUN_KIND="form-plans"), plan_env(JF_RUN_KIND=None),
    plan_env(CLAUDE_PROJECT_DIR="relative/dir"), plan_env(CLAUDE_PROJECT_DIR="/no/such/dir"), plan_env(CLAUDE_PROJECT_DIR=None),
])
def test_a_run_without_its_identity_may_do_nothing(env):
    for call in (bash(f"uv run jf form-plan check {JOB} {N}"), read(READS[1]), write(WRITES[0])):
        assert hook.denial(call, env), (env, call)


def test_other_kinds_may_not_use_the_form_plan_commands():
    for kind in ("tailor", "check-email", "doctor", "find-jobs", "answer"):
        env = {"JF_RUN_KIND": kind, "JF_RUN_JOB": JOB, "JF_RUN_FORM_PLAN": str(N), "JF_RUN_ANSWER": str(N), "CLAUDE_PROJECT_DIR": str(REPO)}
        for sub in ("values", "check"):
            assert hook.denial(bash(f"uv run jf form-plan {sub} {JOB} {N}"), env), (kind, sub)
        if kind in ("doctor", "find-jobs", "answer"):  # the kinds whose file calls the hook judges; a tailor run's and a check-email run's reads are left to their permission rules, as before
            assert hook.denial(read(plan_file("request.json")), env), kind


def test_the_answer_run_gets_none_of_the_form_plan_files():
    env = {"JF_RUN_KIND": "answer", "JF_RUN_JOB": JOB, "JF_RUN_ANSWER": str(N), "CLAUDE_PROJECT_DIR": str(REPO)}
    assert hook.denial(read(plan_file("plan.json")), env)
    assert hook.denial(write(plan_file("plan.json")), env)
    assert hook.denial(read(COMMAND_FILE), env)


def test_the_scripts_verdicts_are_the_functions_verdicts():
    def run_script(call):
        import os

        env = {**os.environ, **plan_env()}
        return subprocess.run([sys.executable, str(SCRIPT)], input=json.dumps(call), capture_output=True, text=True, env=env, check=False)

    allowed = run_script(bash(f"uv run jf form-plan check {JOB} {N}"))
    assert allowed.returncode == 0 and allowed.stdout == ""
    for call in (bash("uv run jf validate"), read(REPO / "profile" / "answer-bank.yaml"), write(job_file("job.md")), write(plan_file("values.json"))):
        denied = run_script(call)
        assert json.loads(denied.stdout)["hookSpecificOutput"]["permissionDecision"] == "deny", call


def test_the_command_file_names_no_path_the_read_and_write_rules_lack():
    allowed = {str(path.relative_to(REPO)) for path in (*READS, *WRITES)}
    text = COMMAND_FILE.read_text(encoding="utf-8")
    named = set(re.findall(r"`((?:profile|tracker|\.claude)/[^`\s]+)`", text))
    normalised = {re.sub(r"<job>", JOB, re.sub(r"<n>", str(N), name)) for name in named}
    expanded = set()
    for name in normalised:
        if "<k>" in name:
            expanded |= {name.replace("<k>", str(k)) for k in DRAFTS}
        else:
            expanded.add(name)
    assert expanded and expanded <= allowed, expanded - allowed
