"""The apply run's rules, loaded by `scripts/hooks/runner_bash_guard.py` from its own folder (standard library only; a hook that cannot load it crashes, which blocks the call).

An apply run fills one application form in Chrome. It has the job id as its "job", `JF_RUN_APPLY=<n>` (1 to 99) and `JF_RUN_APPLY_STATE`, the absolute path of the state file
`jf apply-run` keeps outside the repository (`jobfinder/applyrun.py` describes it). That file and the hold report beside it decide what the browser may do right now:

- the state is not `working`, or is missing, not this run's, readable by others or not JSON: no browser call at all;
- no good hold report in the last HOLD_SECONDS, no sorted page, no known tab, or a question or page turn open: looking only;
- otherwise Claude may also fill, click, type and upload, in the run's own tab only.

Opening: one new tab (a marker file beside the state remembers it, and its time is the last opening), and `navigate` only to an address in the state, never LinkedIn, and only until the
first page was sorted: later it would throw away what is filled. A page that was just opened is looked at once the panel has sorted it, or LOOK_AFTER_SECONDS later: the panel takes back a page
that opens with a pay answer on it. Uploads: only the files in the state. A batch may look, or look and use `form_input`; a click, typing or an upload comes alone, so each is judged on
the page as it is then. In a batch the looks come last, and `find`, which asks a model, comes alone. Everything not named here is refused. The words of a click and the keys that submit are judged by `apply_guard.py` too, which stays wired beside this hook.

A call is judged once, when it begins, and the panel opens the page for the applicant five seconds after a pause. So no call may take long: no wait in a batch, and caps on a wait, a batch,
a typed text, repeated keys and a scroll.

Bash is exactly `uv run jf apply-run form|ask|wait <job> <n>`. Read is the command file, five form skills, the job's `jd.md`, the run folder's numbered files and the released files;
Write is `ask-1.json` to `ask-20.json`, and only while the run folder is there.
"""
from __future__ import annotations

import json
import os
import re
import stat
from urllib.parse import urlsplit

APPLY_NUMBER = re.compile(r"[1-9][0-9]?")  # JF_RUN_APPLY: 1 to 99, no leading zero
CHROME_PREFIX = "mcp__claude-in-chrome__"
SUBCOMMANDS = ("form", "ask", "wait")  # the only `jf apply-run` commands a run may run
COMMAND_FILE = ".claude/commands/jf-apply-headless.md"
SKILLS = ("jf-ats-ashby", "jf-ats-greenhouse", "jf-ats-workday", "jf-ats-new-or-custom", "jf-chrome-form-widgets")
MAX_PAGES, MAX_ASKS = 10, 20
HOLD_SECONDS = 7
LOOK_AFTER_SECONDS = 15  # the panel reads a new page within two looks of three seconds and a pause of five
MAX_BATCH, MAX_BATCH_LOOKS, MAX_WAIT_SECONDS, MAX_TYPED, MAX_KEYS, MAX_SCROLL, MAX_UPLOADS = 8, 3, 3, 300, 20, 20, 2
MAX_SCAN_BYTES = 200
MAX_STATE_BYTES = 4 * 1024 * 1024

# Each tool and the most its input may carry.
FIELDS = {
    "tabs_context_mcp": {"createIfEmpty"},
    "tabs_create_mcp": set(),
    "navigate": {"url", "tabId", "force"},
    "read_page": {"tabId", "filter", "depth", "max_chars", "ref_id"},
    "get_page_text": {"tabId", "max_chars"},
    "find": {"tabId", "query"},
    "computer": {"action", "tabId", "action_summary", "coordinate", "duration", "ref", "region", "repeat", "scale", "scroll_amount", "scroll_direction", "text", "save_to_disk"},
    "form_input": {"tabId", "ref", "value", "action_summary"},
    "file_upload": {"tabId", "ref", "paths"},
}
NO_TAB = ("tabs_context_mcp", "tabs_create_mcp")
LOOK_ACTIONS = ("screenshot", "scroll", "scroll_to", "wait", "zoom")
ACT_ACTIONS = ("left_click", "double_click", "triple_click", "hover", "type", "key")  # no right click, no drag, no modifier keys: none is needed, and some open another tab
KEY = re.compile(r"(?:(?:shift\+)?Tab|(?:Arrow)?(?:Up|Down|Left|Right)|Backspace|Delete|Esc(?:ape)?|Home|End|Page_?(?:Up|Down)|Enter|Return|Space|(?:cmd|ctrl)\+a|[a-z0-9])", re.IGNORECASE)


def number(env) -> str | None:
    """The run's number from `JF_RUN_APPLY` (1 to 99, written plainly), or None."""
    raw = env.get("JF_RUN_APPLY")
    return raw if isinstance(raw, str) and APPLY_NUMBER.fullmatch(raw) else None


def patterns(job: str, env) -> list[str]:
    return [rf"uv run jf apply-run {sub} {re.escape(job)} {number(env)}" for sub in SUBCOMMANDS]


# ---- the state and the hold report ------------------------------------------------------------------------------------------

def _state_file(env, job: str) -> str | None:
    raw = env.get("JF_RUN_APPLY_STATE")
    if not isinstance(raw, str) or not os.path.isabs(raw) or raw != os.path.normpath(raw) or os.path.basename(raw) != f"apply-{job}-{number(env)}.json":
        return None
    project = os.path.realpath(env["CLAUDE_PROJECT_DIR"])
    return None if os.path.commonpath([project, os.path.realpath(raw)]) == project else raw


def _beside(state_file: str, suffix: str) -> str:
    return state_file[: -len(".json")] + suffix


def read_state(env, job: str) -> tuple[str, dict] | None:
    """`(path, state)` when the file is this run's own and only its owner can read it, else None."""
    path = _state_file(env, job)
    if path is None:
        return None
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
        with os.fdopen(fd, "rb") as handle:
            about = os.fstat(handle.fileno())
            if not stat.S_ISREG(about.st_mode) or about.st_uid != os.getuid() or about.st_mode & 0o077 or about.st_size > MAX_STATE_BYTES:
                return None
            state = json.loads(handle.read())
    except (OSError, ValueError):
        return None
    if not isinstance(state, dict) or state.get("v") != 1 or state.get("job") != job or state.get("n") != int(number(env)):
        return None
    return path, state


def _is_held(path: str, scan, now: float) -> bool:
    """A fresh report, and one made for the questions as they are sorted now: the file holds the `scan` it was made for."""
    try:
        fd = os.open(_beside(path, ".hold"), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as handle:
            about = os.fstat(handle.fileno())
            fresh = stat.S_ISREG(about.st_mode) and about.st_uid == os.getuid() and -1 <= now - about.st_mtime <= HOLD_SECONDS
            return fresh and isinstance(scan, str) and handle.read(MAX_SCAN_BYTES) == scan.encode("utf-8")
    except OSError:
        return False


def _acting_problem(path: str, state: dict, now: float) -> str | None:
    if state.get("pending") is not None:
        return "the applicant has an open question or is turning the page: wait for it with the ask or wait command"
    if not state.get("page") or not state.get("scan") or not _is_tab(state.get("tab")):
        return "the page was not sorted yet: run the form command first"
    if not _is_held(path, state.get("scan"), now):
        return "the page is not confirmed as held right now: wait a few seconds, run the form command, then try again"
    return None


# ---- one browser call -------------------------------------------------------------------------------------------------------

def _is_tab(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_number(value, least: float, most: float) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and least <= value <= most


def _acts(name: str, tool_input: dict) -> bool:
    return name in ("form_input", "file_upload") or (name == "computer" and tool_input.get("action") not in LOOK_ACTIONS)


def _computer_problem(tool_input: dict) -> str | None:
    action, text = tool_input.get("action"), tool_input.get("text")
    if action not in LOOK_ACTIONS + ACT_ACTIONS:
        return "this browser action is not one an apply run may use"
    if tool_input.get("save_to_disk", False) is not False:
        return "an apply run saves no screenshot"
    if action == "key" and not (isinstance(text, str) and text.split() and all(KEY.fullmatch(key) for key in text.split())):
        return "an apply run presses only the keys a form field needs"
    if action == "type" and not (isinstance(text, str) and text.isprintable()):
        return "typed text is one line without control characters; use form_input for more"
    if action == "type" and len(text) > MAX_TYPED:
        return f"typed text has at most {MAX_TYPED} characters; use form_input for more"
    if action == "wait" and not _is_number(tool_input.get("duration"), 0.1, MAX_WAIT_SECONDS):
        return f"one wait takes at most {MAX_WAIT_SECONDS} seconds"
    if action != "wait" and "duration" in tool_input or action != "key" and tool_input.get("repeat", 1) != 1:
        return "only a wait has a duration, and only a key press is repeated"
    if not _is_number(tool_input.get("scroll_amount", 1), 0, MAX_SCROLL):
        return f"one scroll has an amount of at most {MAX_SCROLL}"
    repeat = tool_input.get("repeat", 1)
    if not _is_number(repeat, 1, MAX_KEYS) or (action == "key" and len(text.split()) * repeat > MAX_KEYS):
        return f"at most {MAX_KEYS} key presses at a time"
    return None


def _navigate_problem(tool_input: dict, state: dict, path: str, is_linkedin_host) -> str | None:
    url, urls = tool_input.get("url"), state.get("urls")
    if state.get("page") or state.get("pending") is not None:
        return "the form is open already, and opening it again would throw away what is filled"
    if not os.path.lexists(_beside(path, ".tab")):
        return "open the run's own new tab first"
    if _noted_tab(path) not in ("", str(tool_input.get("tabId"))):
        return "an apply run works only in its own tab"
    if not isinstance(url, str) or not isinstance(urls, list) or url not in urls:
        return "an apply run opens only the application's own address"
    parts = urlsplit(url)
    if parts.scheme != "https" or not parts.hostname or is_linkedin_host(parts.hostname):
        return "an apply run never opens LinkedIn or an address that is not https"
    return "an apply run never discards what is on the page" if tool_input.get("force", False) is not False else None


def _noted_tab(path: str) -> str | None:
    """The tab the form was opened in: "" before that, None when the note cannot be read."""
    try:
        fd = os.open(_beside(path, ".tab"), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as handle:
            return handle.read(MAX_SCAN_BYTES).decode("ascii", "replace")
    except OSError:
        return None


def _looking_problem(path: str, state: dict, now: float, tab) -> str | None:
    if state.get("page"):
        return None
    if _noted_tab(path) != str(tab):
        return "only the tab the form was opened in may be looked at: open the form in the run's own new tab first"
    try:
        opened = os.lstat(_beside(path, ".tab")).st_mtime
    except OSError:
        return "open the form in the run's own new tab first"
    return None if now - opened >= LOOK_AFTER_SECONDS else "the panel has not read this page yet: run the form command first"


def _upload_problem(tool_input: dict, state: dict) -> str | None:
    paths, released = tool_input.get("paths"), state.get("files")
    if not isinstance(paths, list) or not 1 <= len(paths) <= MAX_UPLOADS or not isinstance(released, list):
        return "an upload names the released files"
    for path in paths:
        if not isinstance(path, str) or path not in released or os.path.islink(path) or not os.path.isfile(path):
            return "an apply run uploads only this job's released resume and cover letter"
    return None


def _call_problem(name, tool_input, path: str, state: dict, now: float, is_linkedin_host) -> str | None:
    """Why a browser call, direct or inside a batch, is refused. Changes nothing."""
    if not isinstance(name, str) or name not in FIELDS:
        return "this browser tool is not one an apply run may use"
    if not isinstance(tool_input, dict) or set(tool_input) - FIELDS[name]:
        return "the browser call carries a field an apply run may not use"
    tab = state.get("tab")
    if name not in NO_TAB and (not _is_tab(tool_input.get("tabId")) or (tab is not None and (not _is_tab(tab) or tool_input["tabId"] != tab))):
        return "an apply run works only in its own tab"
    if name == "tabs_create_mcp" and (tab is not None or os.path.lexists(_beside(path, ".tab"))):
        return "the run already has its tab"
    problem = None
    if name == "navigate":
        problem = _navigate_problem(tool_input, state, path, is_linkedin_host)
    elif name == "computer":
        problem = _computer_problem(tool_input)
    elif name == "file_upload":
        problem = _upload_problem(tool_input, state)
    if problem or name in (*NO_TAB, "navigate"):
        return problem
    return _acting_problem(path, state, now) if _acts(name, tool_input) else _looking_problem(path, state, now, tool_input.get("tabId"))


def _batch(tool_input) -> list[tuple] | None:
    """The calls of a batch, or None when it is not a plain list of them."""
    actions = tool_input.get("actions") if isinstance(tool_input, dict) and set(tool_input) == {"actions"} else None
    if not isinstance(actions, list) or not actions or not all(isinstance(one, dict) and set(one) == {"name", "input"} for one in actions):
        return None
    return [(one["name"], one["input"]) for one in actions]


def _batch_problem(calls: list[tuple]) -> str | None:
    names = [name for name, _ in calls]
    acting = [name for name, tool_input in calls if isinstance(tool_input, dict) and isinstance(name, str) and _acts(name, tool_input)]
    if len(calls) > MAX_BATCH:
        return f"a batch has at most {MAX_BATCH} calls"
    if any(isinstance(tool_input, dict) and tool_input.get("action") == "wait" for _, tool_input in calls):
        return "a batch does not wait: send a wait as its own call"
    if any(name != "form_input" for name in acting):
        return "in a batch an apply run may only look, scroll and use form_input: send a click, typing or an upload as its own call"
    looks = [name not in acting for name in names]
    if "find" in names and len(calls) > 1:
        return "find takes long: send it as its own call"
    if sum(looks) > MAX_BATCH_LOOKS or sorted(looks) != looks:
        return f"in a batch fill first and look last, with at most {MAX_BATCH_LOOKS} looks"
    opens = "navigate" in names or "tabs_create_mcp" in names
    return "open the tab and the form in calls of their own" if opens and len(calls) > 1 else None


def _note_opening(calls: list[tuple], path: str) -> str | None:
    """Remember the new tab and which one the form opens in, and drop the hold report of the page that is about to go. A reason when that cannot be done."""
    opened = dict(calls)
    try:
        if "tabs_create_mcp" in opened:
            os.close(os.open(_beside(path, ".tab"), os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600))
        if "navigate" in opened:
            with os.fdopen(os.open(_beside(path, ".tab"), os.O_WRONLY | os.O_TRUNC | os.O_NOFOLLOW), "w", encoding="ascii") as note:
                note.write(str(opened["navigate"]["tabId"]))
            if os.path.lexists(_beside(path, ".hold")):
                os.unlink(_beside(path, ".hold"))
    except OSError:
        return "the run's tab could not be noted"
    return None


def chrome_denial(tool: str, tool_input, env, job: str, now: float, is_linkedin_host) -> str | None:
    """Why this browser call is refused right now, or None. `is_linkedin_host` is the one test of jobfinder/platforms.py."""
    found = read_state(env, job)
    if found is None:
        return "this run has no valid state from the local manager, so no browser call is allowed"
    path, state = found
    if state.get("state") == "ended":
        return "the run has ended: stop here"
    if state.get("state") != "working":
        return "the page is the applicant's right now: wait with the ask or wait command"
    name = tool[len(CHROME_PREFIX):]
    calls = _batch(tool_input) if name == "browser_batch" else [(name, tool_input)]
    if calls is None:
        return "a batch is a plain list of browser calls"
    problem = _batch_problem(calls) if name == "browser_batch" else None
    for one, its_input in calls:
        problem = problem or _call_problem(one, its_input, path, state, now, is_linkedin_host)
    return problem or _note_opening(calls, path)


# ---- files ------------------------------------------------------------------------------------------------------------------

def files(job: str, n: str, released: list[str]) -> tuple[list[str], list[str]]:
    """(reads, writes) of an apply run, relative to the project folder (the released files as they are, absolute)."""
    job_folder = f"tracker/jobs/{job}"
    folder = f"{job_folder}/apply-runs/{n}"
    writes = [f"{folder}/ask-{k}.json" for k in range(1, MAX_ASKS + 1)]
    reads = [COMMAND_FILE, *(f".agents/skills/{name}/SKILL.md" for name in SKILLS), f"{job_folder}/jd.md", *(f"{folder}/form-{page}.json" for page in range(1, MAX_PAGES + 1)),
             f"{folder}/pending.json", *writes, *released]
    return reads, writes


def file_denial(tool: str, tool_input, env, job: str, find_guard) -> str | None:
    """`tool_input` is the Read input as given, or the Write input with its path made absolute from the project folder (the hook does that)."""
    if tool not in ("Read", "Write"):
        return "an apply run edits no file and uses only the browser, Read, Write and its three commands"
    found = read_state(env, job)
    named = found[1].get("files") if found else None
    job_folder = os.path.join(find_guard.project_dir(env), "tracker", "jobs", job)
    released = [os.path.realpath(path) for path in named if isinstance(path, str)] if isinstance(named, list) else []
    reads, writes = files(job, number(env), [path for path in released if os.path.dirname(path) == job_folder])
    problem = find_guard.exact_file_problem(tool, tool_input, reads, writes, env, "an apply run", "its named files")
    if problem or tool != "Write":
        return problem
    folder = os.path.join(job_folder, "apply-runs", number(env))
    return None if os.path.isdir(folder) and not os.path.islink(folder) else "the run's folder is gone: the run was cleared"
