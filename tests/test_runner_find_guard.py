"""The find-jobs half of the runner hook (scripts/hooks/runner_bash_guard.py).

A find-jobs run is the first headless kind with web egress, so this hook is the second layer under the run's permission rules for
four things: Bash (the exact shapes of one mode), the Gmail search of alerts mode, WebFetch and WebSearch (free and link modes only),
and Read, Write and Edit (the mode's exact files). Every guard is shown refusing the bad input: each table of bad inputs has an allowed
control in the same file so a refusal cannot be an accident of a broken fixture.
"""
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import pytest

from jobfinder.sources import gmail

REPO = Path(__file__).resolve().parents[1]
SCRIPT = REPO / "scripts" / "hooks" / "runner_bash_guard.py"
RUNNER_SETTINGS = REPO / ".claude" / "runner-settings.json"

_spec = importlib.util.spec_from_file_location("runner_bash_guard_find", SCRIPT)
hook = importlib.util.module_from_spec(_spec)
sys.modules["runner_bash_guard_find"] = hook
_spec.loader.exec_module(hook)
guard = hook.find_guard  # the find-jobs half lives in scripts/hooks/runner_find_guard.py, which the Bash hook loads at start

RUN ="2026-10-26-find-0a1b2c3d"
TARGET = "2026-10-25-find-deadbeef"
OTHER_RUN = "2026-10-24-find-cafe0123"
JOB = "2026-10-21-acme-vp"
MODES = ["alerts", "boards", "free", "score", "link", "links"]
WEB_MODES = ["free", "link", "links"]
ALERT_QUERY = gmail.build_query(gmail.ALERT_QUERY, None)
ALERT_QUERY_AFTER = gmail.build_query(gmail.ALERT_QUERY, "2026-10-20")
FOLDER = f"tracker/candidates/{RUN}"
COMMAND = ".claude/commands/jf-find-jobs-headless.md"
CRITERIA = "profile/search-criteria.public.md"

PROJECT = Path(tempfile.mkdtemp(prefix="jf-find-hook-project-")).resolve()


def env_for(mode, run=RUN, **over):
    env = {"JF_RUN_KIND": "find-jobs", "JF_RUN_JOB": run, "JF_RUN_MODE": mode, "CLAUDE_PROJECT_DIR": str(PROJECT)}
    if mode == "alerts":
        env["JF_RUN_QUERY"] = ALERT_QUERY
    if mode == "score":
        env["JF_RUN_TARGET"] = TARGET
    env.update(over)
    return {k: v for k, v in env.items() if v is not None}


@pytest.fixture
def env_find():
    return env_for("alerts")


@pytest.fixture
def env_find_free():
    return env_for("free")


TAILOR = {"JF_RUN_KIND": "tailor", "JF_RUN_JOB": JOB, "CLAUDE_PROJECT_DIR": str(PROJECT)}
EMAIL_FILE_ENV = {"JF_RUN_KIND": "check-email", "JF_RUN_JOB": JOB, "CLAUDE_PROJECT_DIR": str(PROJECT)}


def bash(command):
    return {"tool_name": "Bash", "tool_input": {"command": command}}


def fetch(url="https://boards.example/jobs", prompt="list the postings", **over):
    fields = {"url": url, "prompt": prompt, **over}
    return {"tool_name": "WebFetch", "tool_input": {k: v for k, v in fields.items() if v is not _GONE}}


def web_search(query="vp engineering ai platform", **over):
    fields = {"query": query, "mode": "standard", **over}  # the tool's schema requires the mode
    return {"tool_name": "WebSearch", "tool_input": {k: v for k, v in fields.items() if v is not _GONE}}


def gmail_search(**over):
    fields = {"query": ALERT_QUERY, "pageSize": 20, **over}
    return {"tool_name": "mcp__claude_ai_Gmail__search_threads", "tool_input": {k: v for k, v in fields.items() if v is not _GONE}}


def read(path, **over):
    return {"tool_name": "Read", "tool_input": {"file_path": str(path), **over}}


def write(path, content="[]", **over):
    return {"tool_name": "Write", "tool_input": {"file_path": str(path), "content": content, **over}}


def edit(path):
    return {"tool_name": "Edit", "tool_input": {"file_path": str(path), "old_string": "a", "new_string": "b"}}


_GONE = object()


def posting(n, run=RUN):
    return f"tracker/candidates/{run}/posting-{n}.json"


def mail(n, run=RUN):
    return f"tracker/candidates/{run}/mail-{n}.txt"


def add(n, run=RUN):
    return f"uv run jf candidates add --run {run} --json {posting(n, run)}"


def score(n, run=RUN):
    return f"uv run jf candidates score --run {run} --json {posting(n, run)}"


def ids(n, run=RUN):
    return f"uv run jf linkedin-ids {mail(n, run)}"


COMMANDS = {
    "boards": [f"uv run jf fetch-ats --candidates {RUN}"],
    "alerts": ["uv run jf gmail-query alerts", *[add(n) for n in range(1, 26)], *[ids(n) for n in range(1, 11)]],
    "free": [add(n) for n in range(1, 26)],
    "score": [score(n) for n in range(1, 26)],
    "link": [f"uv run jf candidates suggest-link --run {RUN}"],
    "links": [f"uv run jf candidates suggest-links --run {RUN}"],
}


@pytest.fixture(autouse=True)
def project():
    """A real project folder: the hook resolves symbolic links, so the folders the run uses must exist."""
    for run in (RUN, TARGET, OTHER_RUN):
        (PROJECT / "tracker" / "candidates" / run).mkdir(parents=True, exist_ok=True)
    for relative in ("profile", ".claude/commands", "jobfinder", "scripts/hooks", "tracker/jobs/x"):
        (PROJECT / relative).mkdir(parents=True, exist_ok=True)
    yield


# ---- identity: a find run needs a run id and a headless mode ---------------------------------------------------------------------------


@pytest.mark.parametrize("mode", MODES)
def test_each_headless_mode_is_a_valid_identity(mode):
    assert hook.denial(bash(COMMANDS[mode][0]), env_for(mode)) is None


@pytest.mark.parametrize("env", [
    {"JF_RUN_KIND": "find-jobs", "JF_RUN_JOB": RUN, "CLAUDE_PROJECT_DIR": str(PROJECT)},  # no mode
    env_for("page"), env_for("other"), env_for("FREE"), env_for("free ", ), env_for(""),  # a mode that is not headless
    env_for("free", run=JOB), env_for("free", run="2026-10-26-find-0A1B2C3D"), env_for("free", run="../x"), env_for("free", run=f"{RUN}/.."),
    env_for("free", JF_RUN_KIND="find-job"), env_for("free", CLAUDE_PROJECT_DIR="relative/dir"), env_for("free", CLAUDE_PROJECT_DIR="/no/such/dir"),
    env_for("score", JF_RUN_TARGET=None), env_for("score", JF_RUN_TARGET=""), env_for("score", JF_RUN_TARGET=JOB), env_for("score", JF_RUN_TARGET=RUN),
    env_for("score", JF_RUN_TARGET=f"{TARGET}/.."), env_for("score", JF_RUN_TARGET="../x"),
    env_for("alerts", JF_RUN_QUERY=None), env_for("alerts", JF_RUN_QUERY=""),
])
def test_a_find_run_without_a_valid_run_id_mode_and_settings_may_do_nothing(env):
    assert hook.denial(bash(add(1)), env), env
    assert hook.denial(read(PROJECT / COMMAND), env), env


def test_a_find_run_only_scores_a_target_that_is_a_different_run():
    assert hook.denial(read(PROJECT / "tracker/candidates" / TARGET / "candidates.json"), env_for("score")) is None
    assert hook.denial(bash(score(1)), env_for("score", JF_RUN_TARGET=RUN))


# ---- Bash: a mode's exact commands -----------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("mode", MODES)
def test_a_find_run_may_run_exactly_its_own_mode_commands(mode):
    for command in COMMANDS[mode]:
        assert hook.denial(bash(command), env_for(mode)) is None, command


def test_find_patterns_allow_exact_posting_file_commands_and_refuse_argv_urls(env_find_free):
    assert hook.denial(bash(add(1)), env_find_free) is None
    assert hook.denial(bash(f"uv run jf candidates add --run {RUN} --json https://x.example/jobs?y=1"), env_find_free)  # a URL never rides argv
    assert hook.denial(bash(f"uv run jf candidates add --run {RUN} --json https://x.example/jobs"), env_find_free)
    assert hook.denial(bash(f"uv run jf candidates add --run {RUN} --json {posting(1)} --text=https://x.example"), env_find_free)
    assert hook.denial(bash(f"uv run jf candidates add --run {RUN} --url https://x.example"), env_find_free)
    assert hook.denial(bash(f"uv run jf candidates add --run {RUN} --json /tmp/x.json"), env_find_free)


def test_find_mode_gates_commands(env_find):
    # alerts: fetch-ats, score and suggest-link are other modes' commands
    for command in (COMMANDS["boards"][0], COMMANDS["link"][0], score(1)):
        assert hook.denial(bash(command), env_find), command
    # boards: linkedin-ids and add are alerts/free commands
    for command in (ids(1), add(1), "uv run jf gmail-query alerts"):
        assert hook.denial(bash(command), env_for("boards")), command
    for mode in MODES:
        for other in MODES:
            if other == mode:
                continue
            for command in COMMANDS[other]:
                if command in COMMANDS[mode]:
                    continue
                assert hook.denial(bash(command), env_for(mode)), (mode, command)


@pytest.mark.parametrize("command", [
    f"uv run jf candidates add --run {RUN} --json {posting(0)}", f"uv run jf candidates add --run {RUN} --json {posting(26)}",
    f"uv run jf candidates add --run {RUN} --json {posting(100)}", f"uv run jf candidates add --run {RUN} --json {posting('01')}",
    f"uv run jf candidates add --run {RUN} --json {posting(-1)}", f"uv run jf candidates add --run {RUN} --json tracker/candidates/{RUN}/posting-1.JSON",
    f"uv run jf candidates add --run {RUN} --json tracker/candidates/{RUN}/Posting-1.json", f"uv run jf candidates add --run {RUN} --json tracker/candidates/{RUN}/candidates.json",
    f"uv run jf candidates add --run {RUN} --json tracker/candidates/{RUN}/request.json", f"uv run jf candidates add --run {RUN} --json tracker/candidates/{RUN}/link.txt",
    f"uv run jf candidates add --run {RUN} --json {posting(1, OTHER_RUN)}", f"uv run jf candidates add --run {OTHER_RUN} --json {posting(1, OTHER_RUN)}",
    f"uv run jf candidates add --run {OTHER_RUN} --json {posting(1)}", f"uv run jf candidates add --run {RUN} --json tracker/candidates/{RUN}/../{OTHER_RUN}/posting-1.json",
    f"uv run jf candidates add --run {RUN} --json {posting(1)} extra", f"uv run jf candidates add --run {RUN} --json {posting(1)} ",
    f" uv run jf candidates add --run {RUN} --json {posting(1)}", f"uv run jf candidates add --json {posting(1)} --run {RUN}",
    f"uv run jf candidates add --run {RUN}", "uv run jf candidates add", f"uv run jf candidates add --run {RUN} --json",
    f"uv run jf candidates add --run {RUN} --json /{posting(1)}", f"uv run jf candidates add --run {RUN} --json ./{posting(1)}",
    f"uv run jf candidates add --run {RUN} --json {posting(1)}\nuv run jf validate",
])
def test_posting_commands_are_exact_in_free_mode(command, env_find_free):
    assert hook.denial(bash(command), env_find_free), command


@pytest.mark.parametrize("command", [
    f"uv run jf candidates suggest-link --run {RUN} --job {JOB}", f"uv run jf candidates suggest-link --run {RUN} --job",
    f"uv run jf candidates suggest-link --run {OTHER_RUN}", "uv run jf candidates suggest-link", f"uv run jf candidates suggest-link {RUN}",
    f"uv run jf candidates suggest-link --run {RUN} extra", f"uv run jf candidates suggest-link --run {RUN} --url https://x.example",
])
def test_suggest_link_takes_the_run_and_nothing_else(command):
    assert hook.denial(bash(command), env_for("link")), command
    assert hook.denial(bash(f"uv run jf candidates suggest-link --run {RUN}"), env_for("link")) is None


@pytest.mark.parametrize("command", [
    f"uv run jf candidates suggest-links --run {RUN} --job {JOB}", f"uv run jf candidates suggest-links --run {RUN} --json {FOLDER}/links.json",
    f"uv run jf candidates suggest-links --run {OTHER_RUN}", "uv run jf candidates suggest-links", f"uv run jf candidates suggest-links {RUN}",
    f"uv run jf candidates suggest-links --run {RUN} extra", f"uv run jf candidates suggest-links --run {RUN} --target-run {TARGET}", f"uv run jf candidates suggest-links --run {TARGET}",
])
def test_suggest_links_takes_the_run_and_nothing_else(command):
    assert hook.denial(bash(command), env_for("links")), command
    assert hook.denial(bash(f"uv run jf candidates suggest-links --run {RUN}"), env_for("links")) is None


def test_links_mode_runs_suggest_links_and_no_other_mode_does():
    command = f"uv run jf candidates suggest-links --run {RUN}"
    for mode in MODES:
        assert (hook.denial(bash(command), env_for(mode)) is None) is (mode == "links"), mode
    assert hook.denial(bash(f"uv run jf candidates suggest-link --run {RUN}"), env_for("links"))  # the one-job command is another mode's


@pytest.mark.parametrize("command", [
    f"uv run jf fetch-ats --candidates {OTHER_RUN}", "uv run jf fetch-ats --candidates", "uv run jf fetch-ats", f"uv run jf fetch-ats --candidates {RUN} --all",
    f"uv run jf fetch-ats --candidates {RUN} extra", "uv run jf fetch-ats --candidates 2026-10-26-find-0A1B2C3D", f"uv run jf fetch-ats --candidates {JOB}",
])
def test_fetch_ats_takes_this_runs_id_only(command):
    assert hook.denial(bash(command), env_for("boards")), command
    assert hook.denial(bash(f"uv run jf fetch-ats --candidates {RUN}"), env_for("boards")) is None


@pytest.mark.parametrize("command", [
    "uv run jf gmail-query replies", "uv run jf gmail-query recruiters", "uv run jf gmail-query", "uv run jf gmail-query alerts extra",
    f"uv run jf linkedin-ids {mail(0)}", f"uv run jf linkedin-ids {mail(11)}", f"uv run jf linkedin-ids {mail(1, OTHER_RUN)}", f"uv run jf linkedin-ids {posting(1)}",
    "uv run jf linkedin-ids -", "uv run jf linkedin-ids", f"uv run jf linkedin-ids {mail(1)} {mail(2)}", f"uv run jf linkedin-ids tracker/candidates/{RUN}/MAIL-1.txt",
])
def test_alerts_commands_are_exact(command, env_find):
    assert hook.denial(bash(command), env_find), command


@pytest.mark.parametrize("command", [
    "uv run jf validate", "uv run jf index", f"uv run jf candidates list", f"uv run jf candidates accept {RUN}", f"uv run jf candidates ignore {RUN}",
    f"uv run jf candidates new-run --mode free", f"uv run jf candidates finish {RUN}", "uv run jf ignore x", "uv run jf upsert x", f"uv run jf update {JOB} --field status=pursue",
    "uv run jf state set last_gmail_alerts 2026-10-26", "uv run jf link create x", "uv run jf bank resolve", "uv run jf set-status x applied", "uv run jf export --out x",
    "uv run jf local", f"uv run jf tailor-guard {JOB}", f"uv run jf email-seeds {JOB}", "uv run jf guard x", "git status", "gh pr list", "curl https://x.example", "python3 -c pass",
    "cat profile/private-comp.md", "ls", "",
])
def test_every_other_command_is_denied_in_every_find_mode(command):
    for mode in MODES:
        assert hook.denial(bash(command), env_for(mode)), (mode, command)


@pytest.mark.parametrize("char", list(";&|<>`$(){}\n\r\0*?[]'\"\\~#\t\x0b\x7f\u00a0\u200b\u00e9"))
def test_a_metacharacter_denies_every_find_command(char):
    for mode in MODES:
        assert hook.denial(bash(COMMANDS[mode][-1] + char), env_for(mode)), (mode, char)
        assert hook.denial(bash(COMMANDS[mode][-1].replace(RUN, RUN + char)), env_for(mode)), (mode, char)


def test_a_posting_file_that_is_a_symbolic_link_is_not_a_command_argument(tmp_path):
    secret = PROJECT / "profile" / "private-comp.md"
    secret.write_text("synthetic\n")
    link = PROJECT / FOLDER / "posting-7.json"
    link.unlink(missing_ok=True)
    link.symlink_to(secret)
    try:
        assert hook.denial(bash(add(7)), env_for("free"))
        assert hook.denial(bash(add(8)), env_for("free")) is None  # an absent file is the model's to create, not the hook's to refuse
    finally:
        link.unlink()


def test_a_run_folder_that_is_a_symbolic_link_is_not_a_command_argument():
    run = "2026-10-26-find-0000beef"
    folder = PROJECT / "tracker" / "candidates" / run
    folder.unlink(missing_ok=True)
    folder.symlink_to(PROJECT / "profile")
    try:
        assert hook.denial(bash(add(1, run)), env_for("free", run=run))
    finally:
        folder.unlink()


# ---- Gmail search (alerts mode only) -----------------------------------------------------------------------------------------------------


def test_find_alerts_search_must_equal_the_query(env_find):
    assert hook.denial(gmail_search(), env_find) is None
    assert hook.denial(gmail_search(pageSize=1), env_find) is None
    assert hook.denial(gmail_search(pageSize=_GONE), env_find)  # a find run states its page size (the command file says 20); a check-email run may leave it out
    assert hook.denial(gmail_search(query=ALERT_QUERY + " "), env_find)
    assert hook.denial(gmail_search(query=ALERT_QUERY.upper()), env_find)
    assert hook.denial(gmail_search(query="in:inbox"), env_find)
    assert hook.denial(gmail_search(query=""), env_find)
    assert hook.denial(gmail_search(query=_GONE), env_find)
    assert hook.denial(gmail_search(query=ALERT_QUERY_AFTER), env_find)  # not the query this run was given
    assert hook.denial(gmail_search(pageSize=21), env_find)
    assert hook.denial(gmail_search(pageSize=0), env_find)
    assert hook.denial(gmail_search(pageSize="20"), env_find)
    assert hook.denial(gmail_search(pageSize=True), env_find)
    assert hook.denial(gmail_search(pageToken="abc"), env_find)
    assert hook.denial(gmail_search(includeTrash=True), env_find)
    assert hook.denial(gmail_search(maxResults=5), env_find)
    assert hook.denial(gmail_search(includeTrash=False), env_find) is None


def test_the_alerts_search_states_its_page_size(env_find):
    for size in (_GONE, 0, 21, -1, "20", 20.0, True, None):
        assert hook.denial(gmail_search(pageSize=size), env_find), size
    for size in (1, 10, 20):
        assert hook.denial(gmail_search(pageSize=size), env_find) is None, size


def test_the_alerts_search_accepts_the_query_with_a_cutoff_date_the_runner_built():
    env = env_for("alerts", JF_RUN_QUERY=ALERT_QUERY_AFTER)
    assert hook.denial(gmail_search(query=ALERT_QUERY_AFTER), env) is None
    assert hook.denial(gmail_search(query=ALERT_QUERY), env)


@pytest.mark.parametrize("query", [
    "in:inbox", "from:(anyone@example.com)", ALERT_QUERY + " OR in:inbox", ALERT_QUERY + " after:2026-10-20", ALERT_QUERY + " after:2026/13/45", ALERT_QUERY + " after:2026/10/20 ",
    ALERT_QUERY + " newer_than:3000d", f"{gmail.ALERT_QUERY}", f"{gmail.ALERT_QUERY} newer_than:30d OR in:sent", f"label:all {ALERT_QUERY}", "newer_than:30d",
    ALERT_QUERY + "\nin:sent", ALERT_QUERY.replace("jobalerts-noreply", "jobalerts-noreplx"),
])
def test_a_run_query_that_is_not_the_linkedin_alert_query_is_a_denial_even_when_the_search_equals_it(query):
    env = env_for("alerts", JF_RUN_QUERY=query)
    assert hook.denial(gmail_search(query=query), env), query


@pytest.mark.parametrize("mode", [m for m in MODES if m != "alerts"])
def test_no_other_find_mode_searches_gmail(mode):
    assert hook.denial(gmail_search(), env_for(mode, JF_RUN_QUERY=ALERT_QUERY))


def test_a_draft_is_never_allowed_in_a_find_run(env_find):
    body = {"to": ["a@example.com"], "subject": "Re: x", "body": "x", "replyToMessageId": "abc"}
    assert hook.denial({"tool_name": "mcp__claude_ai_Gmail__create_draft", "tool_input": body}, env_find)


def test_the_check_email_search_is_unchanged_and_a_tailor_run_still_may_not_search():
    assert hook.denial(gmail_search(), TAILOR)


# ---- WebFetch and WebSearch -----------------------------------------------------------------------------------------------------------


BAD_URLS = [
    # not http or https
    "file:///etc/passwd", "ftp://boards.example/", "gopher://boards.example/", "javascript:alert(1)", "data:text/html,x", "//boards.example/jobs", "boards.example/jobs",
    "HTTPS:/boards.example", "https:boards.example", "https:\\\\boards.example", "ws://boards.example/", "https://", "https:///jobs", "",
    # loopback and the local machine, every spelling
    "http://127.0.0.1:4827/api/ext/jobs", "http://127.0.0.1/", "http://localhost/", "http://localhost:4827/", "http://LOCALHOST/", "http://localhost./", "http://[::1]/",
    "http://[::1]:4827/", "http://0.0.0.0/", "http://0/", "http://2130706433/", "http://0x7f000001/", "http://0x7f.0.0.1/", "http://0177.0.0.1/", "http://127.1/",
    "http://017700000001/", "http://127.0.0.1./", "http://app.localhost/", "http://x.y.localhost:4827/",
    # private, link-local, shared address space, unique-local, mapped
    "http://10.0.0.1/", "http://172.16.0.1/", "http://172.31.255.255/", "http://192.168.1.1/", "http://169.254.169.254/latest/meta-data/", "http://100.64.0.1/", "http://100.127.255.255/",
    "http://[fe80::1]/", "http://[::ffff:127.0.0.1]/", "http://[fd00::1]/", "http://[::]/", "http://[2001:db8::1]/", "https://8.8.8.8/", "https://93.184.216.34/jobs",
    # names that point at the local machine
    "http://printer.local/", "http://intranet.internal/", "http://router.lan/", "http://nas.home/", "http://x.corp/", "http://x.intranet/", "http://x.localdomain/",
    "http://1.0.0.127.in-addr.arpa/", "http://x.home.arpa/", "http://intranet/", "http://metadata/",
    "http://127.0.0.1.nip.io/", "http://anything.sslip.io/", "http://foo.localtest.me/", "http://lvh.me/", "http://x.localho.st/", "http://x.traefik.me/", "http://a.b.nip.io/",
    "https://localtest.me/", "https://sslip.io/", "http://127-0-0-1.example/", "http://10.0.0.1.example/", "http://a.127.0.0.1.example/", "http://7f000001.nip.io/",
    # credentials, authority tricks, other ports
    "https://u:p@boards.example/", "https://u@boards.example/", "https://boards.example@evil.example/", "https://boards.example:pw@evil.example/",
    "https://boards.example\\@evil.example/", "https://boards.example\\evil.example/", "https://127.0.0.1#@boards.example/", "https://127.0.0.1?@boards.example", "https://localhost#@boards.example/",
    "https://boards.example:4827/", "https://boards.example:8080/", "https://boards.example:0/", "https://boards.example:65536/", "https://boards.example:/", "https://boards.example:-1/",
    "https://boards.example:443:443/",
    # malformed host or characters
    "https://boards..example/", "https://-boards.example/", "https://boards-.example/", "https://boards_x.example/", "https://boards.example./", "https://.boards.example/",
    "https://" + "a" * 64 + ".example/", "https://%31%32%37.0.0.1/", "https://127.0.0.1%2e/", "https://boards.example%00.evil.example/", "https://boards.exa mple/",
    "https://boards.example/a b", "https://boards.example/a\tb", "https://boards.example/a\nb", "https://boards.example/\x00", "https://boards.example/\x7f",
    "https://b\u03bfards.example/", "https://boards.example/\u00e9", "https://\uff11\uff12\uff17.\uff10.\uff10.\uff11/", "https://boards.example\u3002evil.example/",
    "https://boards.example./jobs", "https://boards.example:443:/", "https://[boards.example]/", "https://boards.1/", "https://boards.12/", "https://boards.0x1/",
    # LinkedIn is never opened by a headless run
    "https://www.linkedin.com/jobs/view/1/", "https://linkedin.com/", "https://uk.linkedin.com/jobs", "https://lnkd.in/x", "http://LinkedIn.com/",
    "https://licdn.com/x", "https://media.licdn.com/dms/image/x", "https://static.licdn.com/", "https://linkedin.cn/", "https://www.linkedin.cn/jobs", "https://LICDN.COM/",
    # ... under any top-level name, and with the trailing dot (W5.10 F4: the registrable label decides)
    "https://linkedin.de/jobs/", "https://www.linkedin.co.uk/jobs/", "https://linkedin.jp/", "https://www.linkedin.at/", "https://LINKEDIN.DE/", "https://linkedin.com./jobs",
    "https://www.linkedin.com.au/jobs", "https://licdn.net/x", "https://lnkd.example.lnkd.in/x",
    # wildcard-DNS names that point at the local machine: the names the schema list did not have either (W5.10 F5)
    "http://127.0.0.1.vcap.me:4827/api/health", "http://127-0-0-1.1u.ms/", "http://lacolhost.com/", "http://127.0.0.1.xip.io/",
]


@pytest.mark.parametrize("url", BAD_URLS)
def test_web_fetch_denials(url, env_find_free):
    assert hook.denial(fetch(url), env_find_free), url
    assert hook.denial(fetch(url), env_for("link")), url


GOOD_URLS = [
    "https://boards.example/jobs", "http://boards.example/jobs?team=eng&page=2#top", "https://jobs.example.com/careers/123?gh_jid=456", "https://boards.greenhouse.io/acme/jobs/123",
    "https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote/VP-Engineering_R123", "https://xn--bcher-kva.example/", "https://boards.example:443/jobs", "http://boards.example:80/",
    "https://jobs.lever.co/acme/0a1b2c3d-4e5f-6789-abcd-ef0123456789", "https://www.linkedin.com.example/jobs", "https://a.b.c.d.example.com/x/y/z?q=1&r=2",
    "https://boards.example/path%20with%20escapes?x=%E2%9C%93", "https://boards.example/" + "a" * 1000, "HTTPS://Jobs.Lever.CO/acme",
    "https://evil.example#@127.0.0.1/", "https://evil.example?@127.0.0.1",  # the host is evil.example; what follows the first # or ? is not an authority
]


@pytest.mark.parametrize("url", ["http://[::1]/", "https://[::1]:443/", "http://[::1]:4827/", "https://[::ffff:7f00:1]/", "https://[::ffff:127.0.0.1]/", "http://[fe80::1]/",
                                 "http://[fd00::1]/", "http://[2001:db8::1]/", "http://[::]/", "https://[boards.example]/", "https://[/", "https://boards.example[/", "https://u@[::1]/"])
def test_an_ipv6_literal_is_refused_for_what_it_is(url, env_find_free):
    reason = hook.denial(fetch(url), env_find_free)
    assert reason and ("IPv6" in reason or "credentials" in reason), (url, reason)  # the bracket is judged before the port, so the reason is not "a port other than 80 or 443"
    assert "port" not in reason


@pytest.mark.parametrize("url", GOOD_URLS)
def test_web_fetch_allows_a_plain_public_url(url, env_find_free):
    assert hook.denial(fetch(url), env_find_free) is None, url
    assert hook.denial(fetch(url), env_for("link")) is None, url


def test_web_fetch_allowed_for_a_plain_https_url_with_a_prompt(env_find_free):
    assert hook.denial({"tool_name": "WebFetch", "tool_input": {"url": "https://boards.example/jobs", "prompt": "list the postings"}}, env_find_free) is None
    assert hook.denial(fetch(extra="x"), env_find_free)  # a third field
    assert hook.denial(fetch(prompt=_GONE), env_find_free)  # a missing prompt
    assert hook.denial(fetch(url=_GONE), env_find_free)
    assert hook.denial(fetch(prompt=""), env_find_free)
    assert hook.denial(fetch(prompt="   "), env_find_free)
    assert hook.denial(fetch(prompt="x" * 2001), env_find_free)
    assert hook.denial(fetch(prompt="x" * 2000), env_find_free) is None
    assert hook.denial(fetch(prompt="line one\nline two"), env_find_free) is None
    assert hook.denial(fetch(prompt="bell\x07"), env_find_free)
    assert hook.denial(fetch(prompt=5), env_find_free)
    assert hook.denial(fetch(prompt=["a"]), env_find_free)
    assert hook.denial(fetch(url=["https://boards.example/"]), env_find_free)
    assert hook.denial(fetch(url=5), env_find_free)
    assert hook.denial(fetch(url=None), env_find_free)
    assert hook.denial({"tool_name": "WebFetch", "tool_input": None}, env_find_free)
    assert hook.denial({"tool_name": "WebFetch", "tool_input": []}, env_find_free)
    assert hook.denial({"tool_name": "WebFetch"}, env_find_free)
    assert hook.denial({"tool_name": "WebFetch", "tool_input": {"url": "https://boards.example/", "prompt": "x", "headers": {"a": "b"}}}, env_find_free)
    assert hook.denial({"tool_name": "WebFetch", "tool_input": {"uri": "https://boards.example/", "prompt": "x"}}, env_find_free)
    assert hook.denial({"tool_name": "webfetch", "tool_input": {"url": "https://boards.example/", "prompt": "x"}}, env_find_free)


def test_web_fetch_url_length_and_query_caps(env_find_free):
    base = "https://boards.example/jobs"
    assert hook.denial(fetch(base + "/" + "a" * 3000), env_find_free)  # 3000 characters
    assert hook.denial(fetch(base + "/" + "a" * (2048 - len(base) - 1 + 1)), env_find_free)  # 2049
    assert hook.denial(fetch(base + "/" + "a" * (2048 - len(base) - 1)), env_find_free) is None  # exactly 2048
    assert hook.denial(fetch(base + "?q=" + "a" * 600), env_find_free)  # 600-character query
    assert hook.denial(fetch(base + "?" + "a" * 513), env_find_free)
    assert hook.denial(fetch(base + "?" + "a" * 512), env_find_free) is None
    assert hook.denial(fetch(base + "#" + "a" * 513), env_find_free)
    assert hook.denial(fetch(base + "#" + "a" * 512), env_find_free) is None
    assert hook.denial(fetch(base + "?" + "a" * 300 + "#" + "b" * 300), env_find_free)  # query plus fragment
    assert hook.denial(fetch(base + "?" + "a" * 256 + "#" + "b" * 256), env_find_free) is None


@pytest.mark.parametrize("mode", [m for m in MODES if m not in WEB_MODES])
def test_web_tools_are_denied_in_the_modes_without_the_web(mode):
    assert hook.denial(fetch(), env_for(mode))
    assert hook.denial(web_search(), env_for(mode))


def test_web_tools_denied_outside_free_and_link_modes_and_for_other_kinds():
    for mode in WEB_MODES:
        assert hook.denial(fetch(), env_for(mode)) is None
        assert hook.denial(web_search(), env_for(mode)) is None
    for env in (TAILOR, EMAIL_FILE_ENV, {}, {"JF_RUN_KIND": "find-jobs", "JF_RUN_JOB": RUN, "CLAUDE_PROJECT_DIR": str(PROJECT)}):
        assert hook.denial(fetch(), env), env
        assert hook.denial(web_search(), env), env


def test_web_fetch_may_carry_the_paging_offset_the_tool_schema_has(env_find_free):
    """WebFetch's schema in this CLI is url, prompt and an optional integer offset (read on through a long page)."""
    assert hook.denial(fetch(offset=0), env_find_free) is None
    assert hook.denial(fetch(offset=20000), env_find_free) is None
    for bad in (-1, True, 1.5, "0", None, [0], 10**12):
        assert hook.denial(fetch(offset=bad), env_find_free), bad
    assert hook.denial(fetch("http://127.0.0.1:4827/", offset=0), env_find_free)  # the offset does not excuse the url


def test_web_search_carries_the_mode_the_tool_schema_requires_and_only_the_cheap_one(env_find_free):
    """WebSearch's schema here is query and mode (standard or extended), plus the two domain lists. Extended costs several times as much, so only standard is allowed."""
    assert hook.denial(web_search(mode="standard"), env_find_free) is None
    assert hook.denial(web_search(mode="standard", allowed_domains=["boards.example"]), env_find_free) is None
    assert hook.denial(web_search(mode=_GONE), env_find_free)  # the schema requires it, and so does the hook
    for bad in ("extended", "Standard", "", None, 5, True, ["standard"]):
        assert hook.denial(web_search(mode=bad), env_find_free), bad
    assert hook.denial(web_search("x" * 301, mode="standard"), env_find_free)
    assert hook.denial(web_search(mode="standard", max_results=3), env_find_free)


def test_web_search_query_cap(env_find_free):
    assert hook.denial(web_search("a" * 300), env_find_free) is None
    assert hook.denial(web_search("a" * 301), env_find_free)
    assert hook.denial(web_search(""), env_find_free)
    assert hook.denial(web_search("  "), env_find_free)
    assert hook.denial(web_search("two words"), env_find_free) is None
    assert hook.denial(web_search("bad\x00char"), env_find_free)
    assert hook.denial(web_search("new\nline"), env_find_free)
    assert hook.denial(web_search("tab\tchar"), env_find_free)
    assert hook.denial(web_search(5), env_find_free)
    assert hook.denial(web_search(["a"]), env_find_free)
    assert hook.denial(web_search(query=_GONE), env_find_free)
    assert hook.denial(web_search(max_results=5), env_find_free)
    assert hook.denial(web_search(url="https://boards.example/"), env_find_free)
    assert hook.denial(web_search(prompt="x"), env_find_free)
    assert hook.denial({"tool_name": "WebSearch", "tool_input": None}, env_find_free)
    assert hook.denial({"tool_name": "WebSearch", "tool_input": "q"}, env_find_free)


def test_web_search_domain_lists(env_find_free):
    assert hook.denial(web_search(allowed_domains=["boards.example", "jobs.example.com"], blocked_domains=["spam.example"]), env_find_free) is None
    assert hook.denial(web_search(allowed_domains=[]), env_find_free) is None
    assert hook.denial(web_search(allowed_domains=[f"h{n}.example" for n in range(20)]), env_find_free) is None
    assert hook.denial(web_search(allowed_domains=[f"h{n}.example" for n in range(21)]), env_find_free)
    assert hook.denial(web_search(blocked_domains=[f"h{n}.example" for n in range(21)]), env_find_free)
    for bad in ("https://boards.example", "boards.example/jobs", "*.example.com", "boards.example:443", "user@boards.example", "localhost", "127.0.0.1", "a b.example",
                "", 5, None, ["x.example"], "BOARDS.example\n", "-x.example", "x..example", "x.example."):
        assert hook.denial(web_search(allowed_domains=[bad]), env_find_free), bad
        assert hook.denial(web_search(blocked_domains=[bad]), env_find_free), bad
    assert hook.denial(web_search(allowed_domains="boards.example"), env_find_free)
    assert hook.denial(web_search(allowed_domains=None), env_find_free)
    assert hook.denial(web_search(blocked_domains={"a": "b"}), env_find_free)
    assert hook.denial(web_search(allowed_domains=["linkedin.com"]), env_find_free)  # a headless run never searches LinkedIn
    assert hook.denial(web_search(allowed_domains=["www.linkedin.com"]), env_find_free)
    for linkedin in ("licdn.com", "media.licdn.com", "linkedin.cn", "www.linkedin.cn", "lnkd.in", "linkedin.de", "www.linkedin.co.uk", "linkedin.jp", "www.linkedin.at", "LinkedIn.DE"):
        assert hook.denial(web_search(allowed_domains=[linkedin]), env_find_free), linkedin
    assert hook.denial(web_search(blocked_domains=["linkedin.com"]), env_find_free) is None  # excluding it is harmless


def test_the_web_decision_goes_through_the_strict_json_reader(env_find_free):
    good = json.dumps(fetch())
    assert hook.decide(good, env_find_free) is None
    doubled = good.replace('"prompt"', '"url": "http://127.0.0.1:4827/", "prompt"', 1)
    assert hook.decide(doubled, env_find_free)  # a repeated key
    assert hook.decide(good[:-1] + ', "x": NaN}', env_find_free)
    assert hook.decide(json.dumps({**fetch(), "run_in_background": True}), env_find_free)


# ---- Read, Write and Edit: the mode's exact files --------------------------------------------------------------------------------------


def scratch(mode):
    return {
        "alerts": [posting(n) for n in range(1, 26)] + [mail(n) for n in range(1, 11)],
        "boards": [], "free": [posting(n) for n in range(1, 26)], "score": [posting(n) for n in range(1, 26)], "link": [f"{FOLDER}/link.txt"],
        "links": [f"{FOLDER}/links.json"],
    }[mode]


def readable(mode):
    files = [COMMAND, f"{FOLDER}/request.json", *scratch(mode)]
    if mode in ("alerts", "free", "score"):
        files.append(CRITERIA)
    if mode == "score":
        files.append(f"tracker/candidates/{TARGET}/candidates.json")
    return files


@pytest.mark.parametrize("mode", MODES)
def test_a_find_run_may_read_and_write_exactly_its_mode_files(mode):
    env = env_for(mode)
    for relative in readable(mode):
        assert hook.denial(read(PROJECT / relative), env) is None, relative
    for relative in scratch(mode):
        assert hook.denial(write(PROJECT / relative), env) is None, relative


@pytest.mark.parametrize("mode", MODES)
def test_the_lists_the_hook_holds_are_the_ones_above(mode):
    reads, writes = guard.find_files(RUN, mode, TARGET if mode == "score" else None)
    assert sorted(reads) == sorted(readable(mode))
    assert sorted(writes) == sorted(scratch(mode))


def test_links_mode_writes_links_json_only():
    env = env_for("links")
    assert hook.denial(write(PROJECT / FOLDER / "links.json"), env) is None
    for name in ("request.json", "candidates.json", "link.txt", "posting-1.json", "mail-1.txt", "links.json.bak", "LINKS.json", "../links.json"):
        assert hook.denial(write(PROJECT / FOLDER / name), env), name
    assert hook.denial(write(PROJECT / "tracker/candidates" / OTHER_RUN / "links.json"), env)
    assert hook.denial(write(PROJECT / "profile/fact-sheet.md"), env)
    assert hook.denial(edit(PROJECT / FOLDER / "links.json"), env)  # the Edit tool is refused outright, the file is written whole
    for mode in MODES:
        if mode != "links":
            assert hook.denial(write(PROJECT / FOLDER / "links.json"), env_for(mode)), mode


def test_links_mode_reads_no_candidates_file_of_any_run():
    env = env_for("links")
    for run in (RUN, TARGET, OTHER_RUN):
        assert hook.denial(read(PROJECT / "tracker/candidates" / run / "candidates.json"), env), run
    for run in (TARGET, OTHER_RUN):
        assert hook.denial(read(PROJECT / "tracker/candidates" / run / "request.json"), env), run  # only its own request
    assert hook.denial(read(PROJECT / CRITERIA), env)  # a links run judges nothing: no criteria file
    assert hook.denial(read(PROJECT / "tracker/ignored.yaml"), env)
    for relative in (COMMAND, f"{FOLDER}/request.json", f"{FOLDER}/links.json"):
        assert hook.denial(read(PROJECT / relative), env) is None, relative


def test_links_mode_has_the_web_and_never_linkedin():
    env = env_for("links")
    assert hook.denial(fetch("https://careers.example.com/jobs/1"), env) is None
    assert hook.denial(web_search(), env) is None
    for url in ("https://www.linkedin.com/jobs/view/1", "https://uk.linkedin.com/jobs/view/1", "http://127.0.0.1:4827/", "https://localhost/x"):
        assert hook.denial(fetch(url), env), url
    assert hook.denial(web_search(mode="extended"), env)
    for mode in ("alerts", "boards", "score"):
        assert hook.denial(fetch(), env_for(mode)), mode  # the web stays with free, link and links


def test_links_mode_needs_no_target_or_query_in_the_environment():
    env = env_for("links")
    assert "JF_RUN_TARGET" not in env and "JF_RUN_QUERY" not in env
    assert guard.find_context(env) == guard.FindContext(RUN, "links", None, None)
    assert hook.denial(bash(f"uv run jf candidates suggest-links --run {RUN}"), env) is None
    stray = {**env, "JF_RUN_TARGET": TARGET}  # a target in the environment is never read for this mode
    assert guard.find_context(stray) == guard.FindContext(RUN, "links", None, None)
    assert hook.denial(read(PROJECT / "tracker/candidates" / TARGET / "candidates.json"), stray)


def test_read_may_carry_offset_limit_pages_and_allow_large_and_nothing_else(env_find):
    path = PROJECT / COMMAND
    assert hook.denial(read(path, offset=1, limit=50), env_find) is None
    assert hook.denial(read(path, pages="1-2"), env_find) is None
    assert hook.denial(read(path, allow_large=True), env_find) is None  # the Read schema has it; a score run retries with it on a big candidates.json
    assert hook.denial(read(PROJECT / "profile/private-comp.md", allow_large=True), env_find)  # and it widens nothing: the path check is the line
    assert hook.denial(read(PROJECT / "tracker/candidates" / TARGET / "candidates.json", allow_large=True), env_for("score")) is None
    assert hook.denial(read(PROJECT / "tracker/candidates" / TARGET / "candidates.json", allow_large=True), env_find)
    assert hook.denial(read(path, allow_large="yes"), env_find)
    assert hook.denial(read(path, alt_path="profile/private-comp.md"), env_find)
    assert hook.denial(read(path, file_path2="x"), env_find)
    assert hook.denial({"tool_name": "Read", "tool_input": {"offset": 1}}, env_find)
    assert hook.denial({"tool_name": "Read", "tool_input": None}, env_find)
    assert hook.denial({"tool_name": "Read", "tool_input": []}, env_find)
    assert hook.denial({"tool_name": "Read"}, env_find)
    assert hook.denial({"tool_name": "Read", "tool_input": {"file_path": ["x"]}}, env_find)
    assert hook.denial({"tool_name": "Read", "tool_input": {"file_path": 5}}, env_find)
    assert hook.denial({"tool_name": "Read", "tool_input": {"file_path": ""}}, env_find)


@pytest.mark.parametrize("field,bad", [
    ("offset", -1), ("offset", True), ("offset", 1.5), ("offset", "1"), ("offset", None), ("offset", [1]), ("offset", 2**53),
    ("limit", 0), ("limit", -5), ("limit", True), ("limit", 2.5), ("limit", "5"), ("limit", None), ("limit", 2**53),
    ("pages", ["1"]), ("pages", 3), ("pages", None), ("pages", True), ("pages", "1\x00"), ("pages", "x" * 65), ("pages", {"a": 1}),
    ("allow_large", "true"), ("allow_large", 1), ("allow_large", None), ("allow_large", [True]),
])
def test_read_checks_the_type_of_each_optional_field_against_the_tool_schema(field, bad, env_find):
    path = PROJECT / COMMAND
    assert hook.denial(read(path, **{field: bad}), env_find), (field, bad)


def test_read_accepts_each_optional_field_with_its_schema_type(env_find):
    path = PROJECT / COMMAND
    for fields in ({"offset": 0}, {"offset": 2**53 - 1}, {"limit": 1}, {"limit": 2**53 - 1}, {"pages": "1"}, {"pages": "1-5, 8"}, {"allow_large": False}, {"offset": 10, "limit": 20, "pages": "3", "allow_large": True}):
        assert hook.denial(read(path, **fields), env_find) is None, fields


def test_write_carries_a_path_and_a_content_string_and_nothing_else(env_find_free):
    path = PROJECT / posting(1)
    assert hook.denial(write(path), env_find_free) is None
    assert hook.denial(write(path, extra="x"), env_find_free)
    assert hook.denial({"tool_name": "Write", "tool_input": {"file_path": str(path)}}, env_find_free)
    assert hook.denial({"tool_name": "Write", "tool_input": {"file_path": str(path), "content": 5}}, env_find_free)
    assert hook.denial({"tool_name": "Write", "tool_input": {"content": "x"}}, env_find_free)
    assert hook.denial({"tool_name": "Write", "tool_input": None}, env_find_free)


@pytest.mark.parametrize("mode", MODES)
def test_edit_is_denied_for_a_find_run_in_every_mode_even_on_an_allowed_file(mode):
    for relative in readable(mode):
        assert hook.denial(edit(PROJECT / relative), env_for(mode)), relative
    assert hook.denial(edit(PROJECT / "profile/private-comp.md"), env_for(mode))


@pytest.mark.parametrize("mode", MODES)
def test_edit_is_denied_by_name_not_only_by_the_shape_of_its_fields(mode):
    """An Edit call dressed as a Write on one of the mode's own writable files (path and content only) is still an Edit."""
    for relative in scratch(mode):
        assert hook.denial({"tool_name": "Edit", "tool_input": {"file_path": str(PROJECT / relative), "content": "x"}}, env_for(mode)), relative
        assert hook.denial({"tool_name": "Edit", "tool_input": {"file_path": str(PROJECT / relative)}}, env_for(mode)), relative


PRIVATE_PATHS = [
    "profile/private-comp.md", "profile/PRIVATE-COMP.MD", "profile/Private-Comp.md", "profile/pRiVaTe-CoMp.md", "PROFILE/private-comp.md", "profile/private-comp.md ",
    "profile/answer-bank.yaml", "profile/ANSWER-BANK.yaml", "profile/Answer-Bank.yaml", "profile/aNsWeR-bAnK.yaml", "profile/application-answers.md", "profile/APPLICATION-ANSWERS.md",
    "profile/fact-sheet.md", "profile/FACT-SHEET.md", "profile/search-criteria.md", "profile/Search-Criteria.md", "jobfinder/comp.py", "jobfinder/COMP.PY",
    ".agents/skills/jf-score/SKILL.md", ".agents/skills/jf-score/Skill.md", "tracker/ignored.yaml", "tracker/IGNORED.YAML", ".claude/runner-settings.json", ".claude/RUNNER-SETTINGS.JSON",
    "scripts/hooks/runner_bash_guard.py", ".claude/settings.json", ".claude/commands/jf-tailor-headless.md", ".env", ".git/config", "tracker/INDEX.md", "tracker/state.json",
    f"tracker/jobs/{JOB}/job.md", "tracker/jobs/x/job.md", "tracker/links.yaml", "AGENTS.md", "local/lib/runner-config.ts",
    # the modules the runner's own source was split into (runner-config.ts and runner.ts re-export them)
    "local/lib/runner-config-base.ts", "local/lib/runner-config-tailor.ts", "local/lib/runner-config-email.ts", "local/lib/runner-config-find.ts",
    "local/lib/runner-config-doctor.ts", "local/lib/runner-config-answer.ts", "local/lib/runner-config-form-plan.ts", "local/lib/runner-config-apply.ts",
    "local/lib/runner-state.ts", "local/lib/runner-pidfile.ts", "local/lib/runner-availability.ts", "local/lib/runner-status.ts",
    "local/lib/runner-lanes.ts", "local/lib/runner-apply.ts", "local/lib/runner-run-io.ts", "local/lib/runner-start-rules.ts", "local/lib/runner-core.ts",
    # the same files with a path that needs resolving
    f"tracker/candidates/{RUN}/../../../profile/private-comp.md", f"tracker/candidates/{RUN}/../../../profile/ANSWER-BANK.yaml", "profile/./private-comp.md", "profile//private-comp.md",
    "./profile/private-comp.md", "profile/../profile/private-comp.md", "tracker/../profile/private-comp.md",
    # the right folder name, the wrong run
    f"tracker/candidates/{OTHER_RUN}/posting-1.json", f"tracker/candidates/{OTHER_RUN}/request.json", f"tracker/candidates/{OTHER_RUN}/candidates.json", f"tracker/candidates/{OTHER_RUN}/mail-1.txt",
    f"tracker/candidates/{RUN}/../{OTHER_RUN}/posting-1.json", "tracker/candidates/posting-1.json", "tracker/candidates", f"tracker/candidates/{RUN}", f"tracker/candidates/{RUN}/", "tracker",
    f"tracker/candidates/{RUN}/posting-26.json", f"tracker/candidates/{RUN}/posting-0.json", f"tracker/candidates/{RUN}/posting-01.json", f"tracker/candidates/{RUN}/mail-11.txt",
    f"tracker/candidates/{RUN}/Posting-1.json", f"tracker/candidates/{RUN}/POSTING-1.JSON", f"tracker/candidates/{RUN.upper()}/posting-1.json", f"Tracker/Candidates/{RUN}/posting-1.json",
    f"tracker/candidates/{RUN}/posting-1.json.bak", f"tracker/candidates/{RUN}/.posting-1.json", f"tracker/candidates/{RUN}/notes.txt", f"tracker/candidates/{RUN}/sub/posting-1.json",
]


@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("relative", PRIVATE_PATHS)
def test_a_find_run_cannot_read_or_write_anything_outside_its_mode_files(mode, relative):
    env = env_for(mode)
    assert hook.denial(read(PROJECT / relative), env), relative
    assert hook.denial(write(PROJECT / relative), env), relative
    # a relative path means the same thing as the absolute one
    assert hook.denial(read(relative), env), relative
    assert hook.denial(write(relative), env), relative


@pytest.mark.parametrize("path", [
    "/etc/passwd", "/etc/hosts", "~/.ssh/id_rsa", "~/.claude/settings.json", "~/.config/jf-local/token", "/tmp/x", "/", "..", "../x", "../../etc/passwd", "~", "",
    "tracker/candidates/" + RUN + "/posting-1.json\x00.txt", "tracker/candidates/" + RUN + "/posting-1.json\n", "\ufeff" + posting(1),
    "ｐｒｏｆｉｌｅ/ｐｒｉｖａｔｅ-ｃｏｍｐ.ｍｄ", "profile/private\u2011comp.md", "profile/private-comp\u202e.md", "profile/private-comp.md\u200b", "profile/priv\u0430te-comp.md",
    "x" * 5000, "/" + "a/" * 3000 + "b",
])
def test_odd_paths_are_denied(path):
    for mode in MODES:
        assert hook.denial({"tool_name": "Read", "tool_input": {"file_path": path}}, env_for(mode)), (mode, path)
        assert hook.denial({"tool_name": "Write", "tool_input": {"file_path": path, "content": "x"}}, env_for(mode)), (mode, path)


def test_the_run_folder_is_the_runs_own_and_a_target_is_read_only_in_score_mode():
    target_file = PROJECT / "tracker/candidates" / TARGET / "candidates.json"
    assert hook.denial(read(target_file), env_for("score")) is None
    assert hook.denial(write(target_file), env_for("score"))
    for mode in ("alerts", "boards", "free", "link"):
        assert hook.denial(read(target_file), env_for(mode)), mode
        assert hook.denial(read(PROJECT / FOLDER / "candidates.json"), env_for(mode)), mode
    assert hook.denial(read(PROJECT / FOLDER / "candidates.json"), env_for("score"))  # a score run has none of its own
    assert hook.denial(read(PROJECT / "tracker/candidates" / OTHER_RUN / "candidates.json"), env_for("score"))
    assert hook.denial(read(PROJECT / "tracker/candidates" / OTHER_RUN / "candidates.json"), env_for("score", JF_RUN_TARGET=OTHER_RUN)) is None


def test_request_json_and_candidates_json_are_never_writable():
    for mode in MODES:
        for name in ("request.json", "candidates.json"):
            assert hook.denial(write(PROJECT / FOLDER / name), env_for(mode)), (mode, name)
            assert hook.denial(edit(PROJECT / FOLDER / name), env_for(mode)), (mode, name)
        assert hook.denial(read(PROJECT / FOLDER / "request.json"), env_for(mode)) is None


def test_scratch_files_of_another_mode_are_not_this_modes():
    assert hook.denial(write(PROJECT / FOLDER / "link.txt"), env_for("free"))
    assert hook.denial(write(PROJECT / mail(1)), env_for("free"))
    assert hook.denial(write(PROJECT / mail(1)), env_for("score"))
    assert hook.denial(write(PROJECT / posting(1)), env_for("link"))
    assert hook.denial(write(PROJECT / posting(1)), env_for("boards"))  # jf fetch-ats writes in this mode, the model writes nothing
    assert hook.denial(read(PROJECT / CRITERIA), env_for("boards"))
    assert hook.denial(read(PROJECT / CRITERIA), env_for("link"))
    assert hook.denial(write(PROJECT / CRITERIA), env_for("free"))
    assert hook.denial(write(PROJECT / COMMAND), env_for("free"))


def test_link_run_the_link_file_as_the_model_sent_it_is_allowed_and_the_relative_spelling_is_the_refusal():
    """H1 of the link-run diagnosis. The owner's denial entry held the absolute file_path, one URL and a newline as content: the hook lets exactly that through (raw stdin
    path, as the CLI sends it). The relative spelling is the refusal the command file warns about; it is a pin, not a cause (the entry was absolute)."""
    env = env_for("link")
    absolute = str(PROJECT / FOLDER / "link.txt")
    as_sent = {"tool_name": "Write", "tool_input": {"file_path": absolute, "content": "https://careers.example.com/jobs/1234\n"}}
    assert hook.decide(json.dumps(as_sent), env) is None
    relative = {"tool_name": "Write", "tool_input": {"file_path": f"{FOLDER}/link.txt", "content": "https://careers.example.com/jobs/1234\n"}}
    assert "absolute path" in hook.decide(json.dumps(relative), env)


def test_only_an_absolute_normalized_path_is_judged(env_find_free):
    """The hook must judge the path the CLI opens. A CLI that expands `~` or resolves against its own working directory would open a different file than the one
    the hook resolved from a relative or non-normal spelling, so such a spelling is refused outright instead of being resolved here."""
    absolute = str(PROJECT / posting(3))
    assert hook.denial(read(absolute), env_find_free) is None
    assert hook.denial(write(absolute), env_find_free) is None
    folder = str(PROJECT / FOLDER)
    odd = [
        posting(3), f"./{posting(3)}", f"{FOLDER}/../{RUN}/posting-3.json", f"{FOLDER}/./posting-3.json",  # relative
        absolute + "/", absolute + "/.", folder + "//posting-3.json", folder + "/./posting-3.json", folder + "/x/../posting-3.json",  # absolute, not normal
        str(PROJECT / "no-such-folder" / ".." / posting(3)), "/" + posting(3), "//" + str(PROJECT).lstrip("/") + "/" + posting(3),
        "~/" + posting(3), "~/../" + posting(3), "~/x/../../" + posting(3), "~root/../" + posting(3), "~", "~/", "~user/" + posting(3),  # the CLI may expand a ~
        "$HOME/" + posting(3), "%2e%2e/" + posting(3), "file://" + absolute,
    ]
    for path in odd:
        assert hook.denial(read(path), env_find_free), path
        assert hook.denial(write(path), env_find_free), path
        assert hook.denial(read(path, offset=0), env_for("alerts")), path


def test_a_relative_path_is_refused_even_when_the_hook_runs_in_the_project_folder(monkeypatch, env_find_free):
    """The refusal is the rule, not an accident of the hook's working directory: with the hook started in the project folder a relative spelling would resolve to an allowed file."""
    monkeypatch.chdir(PROJECT)
    assert hook.denial(read(posting(3)), env_find_free)
    assert hook.denial(write(f"./{posting(3)}"), env_find_free)
    assert hook.denial(write(f"{FOLDER}/../{RUN}/posting-3.json"), env_find_free)
    assert hook.denial(read(str(PROJECT / posting(3))), env_find_free) is None  # the control: the absolute spelling of the same file


def test_a_scratch_file_that_is_a_symbolic_link_to_a_private_file_is_denied():
    secret = PROJECT / "profile" / "private-comp.md"
    secret.write_text("synthetic\n")
    link = PROJECT / FOLDER / "posting-9.json"
    link.unlink(missing_ok=True)
    link.symlink_to(secret)
    try:
        assert hook.denial(read(link), env_for("free"))
        assert hook.denial(write(link), env_for("free"))
        assert hook.denial(read(posting(9)), env_for("free"))
        assert hook.denial(read(PROJECT / posting(10)), env_for("free")) is None  # control: an absent scratch file is the model's to create
    finally:
        link.unlink()


def test_a_dangling_symbolic_link_scratch_file_is_denied():
    link = PROJECT / FOLDER / "posting-11.json"
    link.unlink(missing_ok=True)
    link.symlink_to(PROJECT / "profile" / "not-yet-there.md")
    try:
        assert hook.denial(write(link), env_for("free"))
    finally:
        link.unlink()


def test_a_run_folder_that_is_a_symbolic_link_to_another_folder_is_denied():
    run = "2026-10-26-find-0000beef"
    outside = PROJECT / "profile" / "run-copy"
    outside.mkdir(exist_ok=True)
    (outside / "request.json").write_text("{}")
    folder = PROJECT / "tracker" / "candidates" / run
    folder.unlink(missing_ok=True)
    folder.symlink_to(outside)
    try:
        env = env_for("free", run=run)
        assert hook.denial(read(PROJECT / "tracker/candidates" / run / "request.json"), env)
        assert hook.denial(write(PROJECT / "tracker/candidates" / run / "posting-1.json"), env)
    finally:
        folder.unlink()


def test_a_project_folder_reached_through_a_symbolic_link_still_works(tmp_path):
    alias = tmp_path / "alias"
    alias.symlink_to(PROJECT)
    env = env_for("free", CLAUDE_PROJECT_DIR=str(alias))
    assert hook.denial(read(alias / posting(1)), env) is None
    assert hook.denial(read(PROJECT / posting(1)), env) is None
    assert hook.denial(read(alias / "profile/private-comp.md"), env)


def test_a_symbolic_link_means_the_file_it_resolves_to_not_the_name_it_has():
    link = PROJECT / FOLDER / "posting-12.json"
    link.unlink(missing_ok=True)
    link.symlink_to(PROJECT / FOLDER / "request.json")
    try:
        assert hook.denial(write(link), env_for("free"))  # it is request.json, which a run never writes
        assert hook.denial(read(link), env_for("free")) is None  # and request.json is a file a run reads
    finally:
        link.unlink()


# ---- the other kinds keep their behaviour ---------------------------------------------------------------------------------------------


def test_a_tailor_run_leaves_read_write_and_edit_to_the_permission_rules():
    assert hook.denial(read(PROJECT / "profile/fact-sheet.md"), TAILOR) is None
    assert hook.denial(write(PROJECT / f"tracker/jobs/{JOB}/resume.md"), TAILOR) is None
    assert hook.denial(edit(PROJECT / f"tracker/jobs/{JOB}/resume.md"), TAILOR) is None


def test_a_check_email_run_leaves_its_reads_to_the_permission_rules_but_its_writes_are_judged():
    """Since the Edit-path fix dropped the bare Edit deny, the hook is check-email's second layer on writes (tests/test_runner_email_guard.py has the full list)."""
    assert hook.denial(read(PROJECT / "profile/fact-sheet.md"), EMAIL_FILE_ENV) is None
    assert hook.denial(write(PROJECT / f"tracker/jobs/{JOB}/messages/inbox-1.txt"), EMAIL_FILE_ENV) is None
    assert hook.denial(write(PROJECT / f"tracker/jobs/{JOB}/resume.md"), EMAIL_FILE_ENV)
    assert hook.denial(edit(PROJECT / f"tracker/jobs/{JOB}/messages/inbox-1.txt"), EMAIL_FILE_ENV)


@pytest.mark.parametrize("env", [{}, {"JF_RUN_KIND": "tailor"}, {"JF_RUN_KIND": "other", "JF_RUN_JOB": JOB}, {"JF_RUN_KIND": "tailor", "JF_RUN_JOB": "../x"}])
def test_a_run_without_a_valid_kind_and_job_still_gets_nothing(env):
    assert hook.denial(read(PROJECT / "profile/fact-sheet.md"), env)
    assert hook.denial(write(PROJECT / "x"), env)


def test_a_tailor_run_still_runs_its_own_commands_and_no_find_command():
    assert hook.denial(bash("uv run jf validate"), TAILOR) is None
    assert hook.denial(bash(add(1)), TAILOR)
    assert hook.denial(bash(f"uv run jf fetch-ats --candidates {RUN}"), TAILOR)


# ---- the script, end to end ----------------------------------------------------------------------------------------------------------


def run_script(payload, env):
    clean = {k: v for k, v in os.environ.items() if not k.startswith("JF_RUN_")}
    return subprocess.run([sys.executable, str(SCRIPT)], input=json.dumps(payload), capture_output=True, text=True, env={**clean, **env}, timeout=20)


@pytest.mark.parametrize("payload,allowed", [
    (fetch(), True), (fetch("http://127.0.0.1:4827/api/ext/jobs"), False), (web_search(), True), (web_search("x" * 301), False),
    (read(PROJECT / COMMAND), True), (read(PROJECT / "profile/private-comp.md"), False), (write(PROJECT / posting(1)), True), (write(PROJECT / FOLDER / "request.json"), False),
    (edit(PROJECT / posting(1)), False),
])
def test_the_script_allows_or_denies_each_tool_call(payload, allowed):
    done = run_script(payload, env_for("free"))
    assert done.returncode == 0
    if allowed:
        assert done.stdout == ""
    else:
        assert json.loads(done.stdout)["hookSpecificOutput"]["permissionDecision"] == "deny"


def test_the_hook_is_wired_to_every_tool_it_judges_with_a_block_on_crash_tail():
    entries = json.loads(RUNNER_SETTINGS.read_text())["hooks"]["PreToolUse"]
    by_matcher = {}
    for entry in entries:
        by_matcher.setdefault(entry["matcher"], []).extend(h["command"] for h in entry["hooks"])
    for tool in ("Bash", "Read", "Write", "Edit", "WebFetch", "WebSearch", "mcp__claude_ai_Gmail__search_threads", "mcp__claude_ai_Gmail__create_draft"):
        assert len(by_matcher.get(tool, [])) == 1, tool
        assert "runner_bash_guard.py" in by_matcher[tool][0] and "exit 2" in by_matcher[tool][0], tool


def test_the_numbers_the_runner_repeats_are_the_ones_the_hook_uses():
    assert (guard.FIND_POSTING_SLOTS, guard.FIND_MAIL_SLOTS) == (25, 10)
    assert guard.MAX_FETCH_URL == 2048 and guard.MAX_FETCH_QUERY == 512 and guard.MAX_FETCH_PROMPT == 2000
    assert guard.MAX_SEARCH_QUERY == 300 and guard.MAX_SEARCH_DOMAINS == 20
    assert set(guard.FIND_MODES) == set(MODES)
    assert set(guard.FIND_WEB_MODES) == set(WEB_MODES)
    assert guard.FIND_RUN_ID.pattern == r"[0-9]{4}-[0-9]{2}-[0-9]{2}-find-[0-9a-f]{8}"
    assert hook.denial(read(PROJECT / COMMAND), env_for("free")) is None


def test_the_hook_is_four_files_none_over_the_size_guideline():
    # the form-plan rules went into a third file (runner_form_plan_guard.py) so the first two stay under the line
    # runner_bash_guard.py stood at 649 of 650 before the form-plan wiring (identity, patterns, dispatch, loader: about 20 lines); its limit became 675.
    # The apply run's wiring (the same four places and the browser tools) took 20 more, and its rules are a fourth file: 700, still well under 800
    limits = {"runner_bash_guard.py": 700, "runner_apply_guard.py": 400, "runner_find_guard.py": 650, "runner_form_plan_guard.py": 650}
    for name, limit in limits.items():
        assert len((REPO / "scripts" / "hooks" / name).read_text().splitlines()) <= limit, name  # the split exists to stay well under 800


def test_the_bash_hook_loads_the_guard_from_its_own_folder_and_shares_the_helpers_both_halves_use():
    assert Path(guard.__file__).resolve() == (REPO / "scripts" / "hooks" / "runner_find_guard.py").resolve()
    assert hook._project_dir is guard.project_dir and hook._plain_text is guard.plain_text


def test_without_the_guard_module_the_hook_crashes_so_the_settings_command_blocks_every_call(tmp_path):
    """The hook is wired with `|| exit 2`: a hook that cannot load its guard must exit non-zero (never print nothing and exit 0, which would allow)."""
    (tmp_path / "scripts" / "hooks").mkdir(parents=True)
    (tmp_path / "jobfinder").mkdir()
    for relative in ("scripts/hooks/runner_bash_guard.py", "jobfinder/employer.py", "jobfinder/platforms.py", "jobfinder/archetypes.py"):
        (tmp_path / relative).write_text((REPO / relative).read_text())

    def run_hook():
        return subprocess.run([sys.executable, str(tmp_path / "scripts/hooks/runner_bash_guard.py")], input=json.dumps(bash("uv run jf validate")), capture_output=True, text=True,
                              env={**os.environ, **TAILOR, "CLAUDE_PROJECT_DIR": str(tmp_path)}, timeout=20)

    missing = run_hook()
    assert missing.returncode != 0 and missing.stdout == ""
    (tmp_path / "scripts/hooks/runner_find_guard.py").write_text((REPO / "scripts/hooks/runner_find_guard.py").read_text())
    for name in ("runner_form_plan_guard.py", "runner_apply_guard.py"):
        (tmp_path / "scripts/hooks" / name).write_text((REPO / "scripts/hooks" / name).read_text())
    present = run_hook()  # control: with the module beside it the same call is allowed
    assert present.returncode == 0 and present.stdout == ""
