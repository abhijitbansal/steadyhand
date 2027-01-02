"""The apply run's rules (scripts/hooks/runner_apply_guard.py, loaded by runner_bash_guard.py): `JF_RUN_KIND=apply`, `JF_RUN_APPLY=<n>`, `JF_RUN_APPLY_STATE=<path>`.

Every browser call is judged against the state `jf apply-run` wrote and the hold report the manager touched, direct and inside a batch.
"""
import importlib.util
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
SCRIPT = REPO / "scripts" / "hooks" / "runner_bash_guard.py"
RUNNER_SETTINGS = REPO / ".claude" / "runner-settings.json"

_spec = importlib.util.spec_from_file_location("runner_bash_guard_apply", SCRIPT)
hook = importlib.util.module_from_spec(_spec)
sys.modules["runner_bash_guard_apply"] = hook
_spec.loader.exec_module(hook)

JOB = "2026-10-21-acme-vp"
URL = "https://job-boards.greenhouse.io/acme/jobs/1"
TAB = 41
CHROME = "mcp__claude-in-chrome__"
SCREENSHOT = ("computer", {"action": "screenshot", "tabId": TAB})
LOOKS = [
    ("tabs_context_mcp", {"createIfEmpty": True}), ("read_page", {"tabId": TAB, "filter": "all"}), ("get_page_text", {"tabId": TAB}), ("find", {"tabId": TAB, "query": "name"}), SCREENSHOT,
    ("computer", {"action": "scroll", "coordinate": [1, 1], "scroll_direction": "down", "tabId": TAB}), ("computer", {"action": "wait", "duration": 2, "tabId": TAB}),
    ("computer", {"action": "zoom", "region": [0, 0, 9, 9], "tabId": TAB}), ("computer", {"action": "scroll_to", "ref": "ref_1", "tabId": TAB})]
FILL = ("form_input", {"ref": "ref_1", "value": "Ada", "tabId": TAB, "action_summary": "Sets the name"})
CLICK = ("computer", {"action": "left_click", "ref": "ref_2", "tabId": TAB, "action_summary": "Opens the list"})
TYPE = ("computer", {"action": "type", "text": "Ada", "tabId": TAB})
NAVIGATE = ("navigate", {"url": URL, "tabId": TAB})
CREATE = ("tabs_create_mcp", {})


class Run:
    """One run's files: a job folder in a project of its own, the state file and the hold report outside it."""

    def __init__(self, tmp_path):
        self.project = tmp_path / "project"
        self.folder = self.project / "tracker" / "jobs" / JOB
        self.run_folder = self.folder / "apply-runs" / "3"
        self.run_folder.mkdir(parents=True)
        self.resume, self.cover = self.folder / "A-Resume-Acme.pdf", self.folder / "A-Cover-Letter-Acme.pdf"
        self.resume.write_bytes(b"x")
        self.cover.write_bytes(b"x")
        runs = tmp_path / "runs"
        runs.mkdir()
        self.state_file, self.hold = runs / f"apply-{JOB}-3.json", runs / f"apply-{JOB}-3.hold"
        self.state()
        self.report()

    def state(self, **change):
        now = {"v": 1, "job": JOB, "n": 3, "state": "working", "page": 1, "scan": "abc", "tab": TAB, "pending": None, "urls": [URL], "files": [str(self.resume), str(self.cover)], **change}
        self.state_file.write_text(json.dumps(now), encoding="utf-8")
        self.state_file.chmod(0o600)

    def report(self, age=0.0, scan="abc"):
        self.hold.write_text(scan, encoding="utf-8")
        at = time.time() - age
        os.utime(self.hold, (at, at))

    def env(self, **change):
        env = {"JF_RUN_KIND": "apply", "JF_RUN_JOB": JOB, "JF_RUN_APPLY": "3", "JF_RUN_APPLY_STATE": str(self.state_file), "CLAUDE_PROJECT_DIR": str(self.project), **change}
        return {key: value for key, value in env.items() if value is not None}

    def call(self, tool, tool_input, **env):
        return hook.denial({"tool_name": tool, "tool_input": tool_input, "cwd": str(self.project)}, self.env(**env))

    def chrome(self, call, *, batch=False, **env):
        name, tool_input = call
        if batch:
            return self.call(f"{CHROME}browser_batch", {"actions": [{"name": name, "input": tool_input}]}, **env)
        return self.call(CHROME + name, tool_input, **env)

    def both(self, call, **env):
        return [self.chrome(call, **env), self.chrome(call, batch=True, **env)]


@pytest.fixture
def run(tmp_path):
    return Run(tmp_path)


def refused(answers):
    return all(isinstance(answer, str) and answer.startswith("runner_bash_guard: ") for answer in answers)


def passes(run, call):
    """Alone and in a batch; a wait only alone."""
    return run.chrome(call) is None and (call[1].get("action") == "wait" or run.chrome(call, batch=True) is None)


def test_working_with_a_fresh_report_lets_claude_look_and_fill(run):
    for call in (*LOOKS, FILL):
        assert passes(run, call), call
    for call in (CLICK, TYPE):
        assert run.chrome(call) is None, call


@pytest.mark.parametrize("break_it", [
    lambda run: run.state(state="paused"), lambda run: run.state(state="ended"), lambda run: run.state(state="other"), lambda run: run.state(v=2), lambda run: run.state(n=4),
    lambda run: run.state(job="2026-10-22-globex-cto"), lambda run: run.state_file.unlink(), lambda run: run.state_file.write_text("{"), lambda run: run.state_file.write_text("[]")])
def test_paused_ended_missing_or_unreadable_state_refuses_every_chrome_tool(run, break_it):
    break_it(run)
    for call in (*LOOKS, FILL, CLICK, TYPE, NAVIGATE, CREATE):
        assert refused(run.both(call)), call


@pytest.mark.parametrize("age", [7.5, 60, -30, None])
def test_without_a_hold_report_in_7_seconds_only_looking_and_opening_pass(run, age):
    if age is None:
        run.hold.unlink()
    else:
        run.report(age)
    for call in LOOKS:
        assert passes(run, call), call
    for call in (FILL, CLICK, TYPE, ("file_upload", {"paths": [str(run.resume)], "ref": "ref_1", "tabId": TAB})):
        assert refused(run.both(call)), call
    run.report(6)
    assert run.chrome(FILL) is None


@pytest.mark.parametrize("scan", ["", "abd", "abc ", "abcabc" * 100])
def test_a_hold_report_made_for_other_questions_counts_as_none(run, scan):
    """The page may be sorted again while a report is on its way: that report says nothing about the new questions."""
    run.report(scan=scan)
    assert refused(run.both(FILL))
    run.report()
    assert run.chrome(FILL) is None


def test_a_hold_report_that_is_a_link_counts_as_none(run, tmp_path):
    run.hold.unlink()
    (tmp_path / "fresh").write_text("abc", encoding="utf-8")
    run.hold.symlink_to(tmp_path / "fresh")
    assert refused(run.both(FILL))


@pytest.mark.parametrize("pending", [{"kind": "ask", "k": 1, "questions": {}}, {"kind": "page"}])
def test_acting_is_refused_while_a_question_or_a_page_turn_is_pending(run, pending):
    run.state(pending=pending)
    assert refused([*run.both(FILL), run.chrome(CLICK), run.chrome(TYPE)]) and run.both(SCREENSHOT) == [None, None]


def test_acting_needs_a_sorted_page_and_a_known_tab(run):
    for change in ({"page": 0}, {"scan": ""}, {"tab": None}, {"tab": True}):
        run.state(**change)
        assert refused(run.both(FILL)), change


def test_any_call_on_another_tab_than_the_runs_is_refused(run):
    for name, tool_input in (*LOOKS[1:], FILL, CLICK, TYPE, NAVIGATE):
        for tab in (42, None, "41", True, 41.5):
            assert refused(run.both((name, {**tool_input, "tabId": tab}))), (name, tab)
        assert refused(run.both((name, {key: value for key, value in tool_input.items() if key != "tabId"}))), name


def test_a_second_new_tab_and_navigate_before_the_first_one_are_refused(run):
    run.state(tab=None, page=0, scan="")
    assert refused(run.both(NAVIGATE))
    assert run.chrome(CREATE) is None
    assert refused(run.both(CREATE))
    assert run.chrome(NAVIGATE) is None
    run.state()
    assert refused(run.both(CREATE))  # the run has its tab


def test_opening_the_form_again_needs_a_new_hold_report(run):
    run.state(tab=None, page=0, scan="")
    assert run.chrome(CREATE) is None and run.chrome(NAVIGATE) is None
    run.state()
    assert refused(run.both(FILL))
    run.report()
    assert run.chrome(FILL) is None


@pytest.mark.parametrize("change", [{"page": 1}, {"page": 3}, {"page": 0, "pending": {"kind": "page"}}, {"page": 0, "pending": {"kind": "ask", "k": 1, "questions": {}}}])
def test_the_form_is_not_opened_again_once_it_was_sorted_or_while_something_waits(opened, change):
    """It would throw away what is filled, a confirmed legal answer included."""
    opened.state(**change)
    assert refused(opened.both(NAVIGATE))


def test_a_page_the_panel_has_not_read_is_looked_at_only_after_it_had_the_time(opened):
    """The panel takes back a page that opens with a pay answer on it; until then Claude looks at nothing."""
    tab_note = opened.state_file.with_suffix(".tab")
    looks = LOOKS[1:]
    for call in looks:
        assert refused(opened.both(call)), call
    long_ago = time.time() - 16
    os.utime(tab_note, (long_ago, long_ago))
    assert opened.chrome(SCREENSHOT) is None
    assert opened.chrome(NAVIGATE) is None
    assert refused(opened.both(SCREENSHOT))  # another page: the time starts again
    opened.state(page=1)
    assert opened.chrome(SCREENSHOT) is None
    opened.state(page=0)
    tab_note.unlink()
    assert refused(opened.both(SCREENSHOT))


def test_before_the_first_page_only_the_tab_the_form_was_opened_in_is_looked_at_or_opened_again(run):
    run.state(tab=None, page=0, scan="")
    assert run.chrome(CREATE) is None
    note = run.state_file.with_suffix(".tab")
    long_ago = time.time() - 16
    os.utime(note, (long_ago, long_ago))
    assert refused(run.both(SCREENSHOT))  # no form was opened yet: there is nothing to look at
    assert run.chrome(NAVIGATE) is None
    os.utime(note, (long_ago, long_ago))
    for name, tool_input in LOOKS[1:]:
        assert refused(run.both((name, {**tool_input, "tabId": 999}))), name
    assert refused(run.both(("navigate", {"url": URL, "tabId": 999})))
    assert run.chrome(SCREENSHOT) is None
    assert run.chrome(NAVIGATE) is None


@pytest.fixture
def opened(run):
    run.state(tab=None, page=0, scan="")
    assert run.chrome(CREATE) is None and run.chrome(NAVIGATE) is None
    run.state(page=0, scan="")
    return run


def test_navigate_back_and_forward_are_refused(opened):
    for url in ("back", "forward"):
        assert refused(opened.both(("navigate", {"url": url, "tabId": TAB})))


@pytest.mark.parametrize("url", [
    "https://example.com/acme/jobs/1", "https://job-boards.greenhouse.io/acme/jobs/2", f"{URL}?x=1", f"{URL}#x", f"{URL}/", "job-boards.greenhouse.io/acme/jobs/1", "javascript:alert(1)",
    "https://www.linkedin.com/jobs/view/1", "", None, [URL]])
def test_navigate_only_to_the_state_files_urls(opened, url):
    assert refused(opened.both(("navigate", {"url": url, "tabId": TAB})))
    assert opened.both(NAVIGATE) == [None, None]


def test_navigate_never_goes_to_linkedin_or_past_an_unsaved_page(opened):
    for url in ("https://www.linkedin.com/jobs/view/1", "https://lnkd.in/x", "https://de.linkedin.co.uk/x", "https://www.linkedin.com./x", "https:///x"):
        opened.state(urls=[url], page=0, scan="")
        assert refused(opened.both(("navigate", {"url": url, "tabId": TAB}))), url
    opened.state(page=0, scan="")
    assert refused(opened.both(("navigate", {"url": URL, "tabId": TAB, "force": True})))


def test_upload_only_the_released_files(run, tmp_path):
    def upload(*paths):
        return run.chrome(("file_upload", {"paths": list(map(str, paths)), "ref": "ref_1", "tabId": TAB}))

    assert upload(run.resume) is None and upload(run.cover) is None
    other_job = run.folder.parent / "2026-10-22-globex-cto" / run.resume.name
    other_job.parent.mkdir()
    other_job.write_bytes(b"x")
    (run.folder / "jd.md").write_text("x", encoding="utf-8")
    for bad in (run.folder / "jd.md", other_job, run.folder / "x" / ".." / run.resume.name, "/etc/hosts", run.resume.name):
        assert refused([upload(bad), upload(run.resume, bad)]), bad
    assert refused([upload()])
    run.resume.unlink()
    run.resume.symlink_to("/etc/hosts")
    assert refused([upload(run.resume)])


@pytest.mark.parametrize("name, tool_input", [
    ("javascript_tool", {"action": "javascript_exec", "text": "1", "tabId": TAB}), ("tabs_close_mcp", {"tabId": TAB}), ("shortcuts_execute", {"tabId": TAB}), ("upload_image", {"tabId": TAB}),
    ("gif_creator", {"tabId": TAB}), ("read_network_requests", {"tabId": TAB}), ("something_new", {"tabId": TAB}), ("", {}), ("browser_batch", {"actions": [{"name": "read_page", "input": {"tabId": TAB}}]})])
def test_javascript_tool_tabs_close_and_unknown_chrome_tools_are_refused(run, name, tool_input):
    assert refused([run.chrome((name, tool_input), batch=True)])
    if name != "browser_batch":
        assert refused([run.chrome((name, tool_input))])


@pytest.mark.parametrize("change", [
    {"action": "left_click_drag"}, {"action": "right_click"}, {"action": "other"}, {"action": None}, {"modifiers": "cmd"}, {"action": "key", "text": "cmd+w"}, {"action": "key", "text": "cmd+Enter"},
    {"action": "type", "text": "a\nb"}, {"action": "screenshot", "save_to_disk": True}, {"extra": 1}])
def test_a_computer_action_outside_the_list_is_refused(run, change):
    assert refused(run.both(("computer", {**CLICK[1], **change})))


def test_the_keys_a_form_needs_pass(run):
    for keys in ("Tab", "shift+Tab", "ArrowDown ArrowDown", "Escape", "Backspace", "cmd+a", "Enter"):
        assert run.chrome(("computer", {"action": "key", "text": keys, "tabId": TAB})) is None, keys


def test_a_batch_may_only_look_scroll_and_use_form_input(run):
    def batch(*calls):
        return run.call(f"{CHROME}browser_batch", {"actions": [{"name": name, "input": tool_input} for name, tool_input in calls]})

    assert batch(FILL, FILL, SCREENSHOT, LOOKS[5]) is None
    assert refused([batch(SCREENSHOT, FILL), batch(FILL, LOOKS[0], FILL)])  # a slow look would put the next field long after the page was judged
    for acting in (CLICK, TYPE, ("file_upload", {"paths": [str(run.resume)], "ref": "ref_1", "tabId": TAB})):
        assert refused([batch(acting), batch(FILL, acting)])
    assert refused([batch(), run.call(f"{CHROME}browser_batch", {}), run.call(f"{CHROME}browser_batch", {"actions": [FILL]}), run.call(f"{CHROME}browser_batch", {"actions": [{"name": "find"}]})])
    assert refused([run.call(f"{CHROME}browser_batch", {"actions": [{"name": "find", "input": LOOKS[3][1]}], "extra": 1})])


def test_nothing_goes_on_long_after_the_applicant_asked_for_the_page(run):
    """The panel opens the page five seconds after the pause, and a call that has begun is not judged again."""
    def batch(*calls):
        return run.call(f"{CHROME}browser_batch", {"actions": [{"name": name, "input": tool_input} for name, tool_input in calls]})

    def computer(**tool_input):
        return run.chrome(("computer", {"tabId": TAB, **tool_input}))

    assert batch(*[FILL] * 8) is None
    assert refused([batch(*[FILL] * 9), batch(LOOKS[6]), batch(LOOKS[6], SCREENSHOT), batch(LOOKS[6], FILL)])
    for duration in (0.5, 3):
        assert computer(action="wait", duration=duration) is None
    assert refused([computer(action="wait", duration=value) for value in (3.5, 30, 100000, -1, 0, "2", True, None, float("nan"))] + [computer(action="wait")])
    assert computer(action="type", text="a" * 300) is None and refused([computer(action="type", text="a" * 301)])
    assert computer(action="key", text="Tab", repeat=20) is None and computer(action="key", text=" ".join(["Tab"] * 20)) is None
    assert refused([batch(SCREENSHOT, SCREENSHOT, SCREENSHOT, SCREENSHOT), batch(FILL, LOOKS[3])]) and run.chrome(LOOKS[3]) is None
    assert computer(action="scroll", scroll_direction="down", scroll_amount=20) is None
    assert refused([computer(action="scroll", scroll_direction="down", scroll_amount=value) for value in (21, 10**9, "5", True)])
    assert refused([computer(action="screenshot", duration=100), computer(action="left_click", ref="ref_1", duration=3), computer(action="type", text="a", repeat=2)])
    assert refused([run.chrome(("file_upload", {"paths": [str(run.resume)] * 3, "ref": "ref_1", "tabId": TAB}))])
    assert refused([computer(action="key", text="Tab", repeat=value) for value in (21, 0, "2", True)] + [computer(action="key", text=" ".join(["Tab"] * 21))])


def test_a_batch_that_opens_the_form_holds_nothing_else(opened):
    def batch(*calls):
        return opened.call(f"{CHROME}browser_batch", {"actions": [{"name": name, "input": tool_input} for name, tool_input in calls]})

    assert refused([batch(NAVIGATE, FILL), batch(NAVIGATE, SCREENSHOT), batch(SCREENSHOT, NAVIGATE)]) and batch(NAVIGATE) is None


def test_a_batch_with_one_refused_item_uses_nothing_up(run):
    run.state(tab=None)
    assert refused([run.call(f"{CHROME}browser_batch", {"actions": [{"name": "tabs_create_mcp", "input": {}}, {"name": "javascript_tool", "input": {}}]})])
    assert run.chrome(CREATE) is None


def test_bash_is_exactly_form_ask_wait_for_this_job_and_number(run):
    for sub in ("form", "ask", "wait"):
        assert run.call("Bash", {"command": f"uv run jf apply-run {sub} {JOB} 3", "timeout": 600000, "description": "x"}) is None
    for command in (f"uv run jf apply-run form {JOB} 4", "uv run jf apply-run form 2026-10-22-globex-cto 3", f"uv run jf apply-run status {JOB} 3", f"uv run jf apply-run answer {JOB} 3",
                    f"uv run jf apply-run form {JOB} 3 --state-dir /tmp", f"uv run jf apply-run set-state {JOB} 3 working", "uv run jf validate", f"uv run jf apply-run form {JOB} 3; ls", "ls", ""):
        assert refused([run.call("Bash", {"command": command})]), command
    assert refused([run.call("Bash", {"command": f"uv run jf apply-run ask {JOB} 3", "run_in_background": True})])


def test_reads_and_writes_are_the_named_files_only(run):
    def read(path):
        return run.call("Read", {"file_path": str(path)})

    def write(path):
        return run.call("Write", {"file_path": str(path), "content": "{}"})

    project = run.project.resolve()
    folder = project / "tracker" / "jobs" / JOB
    skills = project / ".agents" / "skills"
    for path in (project / ".claude/commands/jf-apply-headless.md", folder / "jd.md", folder / "apply-runs/3/form-1.json", folder / "apply-runs/3/form-10.json", folder / "apply-runs/3/pending.json",
                 folder / "apply-runs/3/ask-20.json", folder / run.resume.name, folder / run.cover.name, *(skills / name / "SKILL.md" for name in ("jf-ats-greenhouse", "jf-ats-workday", "jf-chrome-form-widgets"))):
        assert read(path) is None, path
    for path in (project / "profile/fact-sheet.md", project / "profile/answer-bank.yaml", folder / "resume.md", folder / "job.md", folder / "apply-runs/4/form-1.json", folder / "apply-runs/3/form-11.json",
                 run.state_file, skills / "jf-apply-handoff-record" / "SKILL.md", project / ".claude/runner-settings.json"):
        assert refused([read(path)]), path
    assert write(folder / "apply-runs/3/ask-1.json") is None and write(folder / "apply-runs/3/ask-20.json") is None
    for path in (folder / "apply-runs/3/ask-21.json", folder / "apply-runs/3/form-1.json", folder / "apply-runs/3/pending.json", run.state_file, run.hold, folder / "jd.md", folder / run.resume.name):
        assert refused([write(path)]), path
    assert refused([run.call("Edit", {"file_path": str(folder / "apply-runs/3/ask-1.json"), "old_string": "a", "new_string": "b"})])
    (run.run_folder).rmdir()
    assert refused([write(folder / "apply-runs/3/ask-1.json")])  # a cleared run must not grow a folder again


def test_a_released_file_is_read_only_from_the_jobs_own_folder(run, tmp_path):
    (tmp_path / "elsewhere.pdf").write_bytes(b"x")
    outside = (tmp_path / "elsewhere.pdf").resolve()
    run.state(files=[str(outside)])
    assert refused([run.call("Read", {"file_path": str(outside)})])


def test_the_web_and_mail_tools_are_refused(run):
    for tool, tool_input in (("WebFetch", {"url": URL, "prompt": "x"}), ("WebSearch", {"query": "x"}), (hook.SEARCH_TOOL, {"query": "x"}), (hook.DRAFT_TOOL, {"to": ["a@b.co"]})):
        assert refused([run.call(tool, tool_input)])


@pytest.mark.parametrize("env", [
    {"JF_RUN_KIND": "tailor"}, {"JF_RUN_KIND": "check-email"}, {"JF_RUN_KIND": "answer", "JF_RUN_ANSWER": "1"}, {"JF_RUN_KIND": "form-plan", "JF_RUN_FORM_PLAN": "1"},
    {"JF_RUN_KIND": "find-jobs", "JF_RUN_JOB": "2026-10-21-find-0a1b2c3d"}, {"JF_RUN_KIND": "doctor", "JF_RUN_JOB": "2026-10-21-doctor-0a1b2c3d", "JF_RUN_QUERY": "newer_than:1d"}, {"JF_RUN_KIND": "other"}])
def test_other_kinds_cannot_use_any_chrome_tool(run, env):
    for call in (*LOOKS, FILL, CREATE):
        assert refused(run.both(call, **env)), call


@pytest.mark.parametrize("env", [{"JF_RUN_APPLY": None}, {"JF_RUN_APPLY": "0"}, {"JF_RUN_APPLY": "03"}, {"JF_RUN_APPLY": "4"}, {"JF_RUN_APPLY_STATE": None}, {"JF_RUN_APPLY_STATE": ""}, {"CLAUDE_PROJECT_DIR": None}])
def test_a_missing_or_wrong_variable_refuses_every_chrome_tool(run, env):
    assert refused([*run.both(SCREENSHOT, **env), *run.both(FILL, **env)])


def test_a_state_path_of_another_shape_or_owner_is_refused(run, tmp_path, monkeypatch):
    text = run.state_file.read_text(encoding="utf-8")

    def refuses(path):
        return refused(run.both(SCREENSHOT, JF_RUN_APPLY_STATE=str(path)))

    def copy(path, mode=0o600):
        path.parent.mkdir(exist_ok=True)
        path.write_text(text, encoding="utf-8")
        path.chmod(mode)
        return path

    link = tmp_path / "linked"
    link.mkdir()
    (link / run.state_file.name).symlink_to(run.state_file)
    assert refuses(link / run.state_file.name)
    assert refuses(copy(tmp_path / "runs" / "state.json"))
    assert refuses(copy(run.run_folder / run.state_file.name))  # inside the project, where the run may write
    assert refuses(copy(tmp_path / "open" / run.state_file.name, 0o644))
    assert refuses(run.state_file.name)
    assert refuses(run.state_file.parent / ".." / "runs" / run.state_file.name)
    monkeypatch.setattr(os, "getuid", lambda: 12345)
    assert refuses(run.state_file)


def test_the_script_refuses_a_browser_call_by_itself(run):
    def decide(call, **env):
        payload = json.dumps({"tool_name": CHROME + call[0], "tool_input": call[1]})
        done = subprocess.run([sys.executable, str(SCRIPT)], input=payload, capture_output=True, text=True, env={"PATH": os.environ["PATH"], **run.env(**env)}, check=True)
        return done.stdout

    assert decide(FILL) == ""
    assert '"deny"' in decide(("javascript_tool", {"tabId": TAB})) and '"deny"' in decide(FILL, JF_RUN_KIND="tailor")


def test_runner_settings_wire_the_chrome_matcher_with_block_on_crash_and_the_project_file_still_wires_apply_guard():
    entries = json.loads(RUNNER_SETTINGS.read_text(encoding="utf-8"))["hooks"]["PreToolUse"]
    [chrome] = [entry for entry in entries if entry["matcher"] == "mcp__claude-in-chrome__.*"]
    [only] = chrome["hooks"]
    assert only["type"] == "command" and only["timeout"] == 30
    assert only["command"].startswith('python3 "$CLAUDE_PROJECT_DIR"/scripts/hooks/runner_bash_guard.py || {') and only["command"].endswith("exit 2; }")
    project = json.loads((REPO / ".claude" / "settings.json").read_text(encoding="utf-8"))["hooks"]["PreToolUse"]
    assert any("hrome" in entry["matcher"] and "scripts/hooks/apply_guard.py" in entry["hooks"][0]["command"] and "exit 2" in entry["hooks"][0]["command"] for entry in project)
