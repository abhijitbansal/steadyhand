"""The check-email half of the runner hook (scripts/hooks/runner_bash_guard.py).

Two tools are judged for a check-email run: Bash (the exact commands of `.claude/commands/jf-check-email-job.md`) and the one Gmail
write the run has, `create_draft`. Each guard is shown refusing the bad input: the table-driven lists below are the evasions,
and every list has an allowed control so a refusal cannot be an accident of a broken fixture.
"""
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import pytest

from jobfinder import model

REPO = Path(__file__).resolve().parents[1]
SCRIPT = REPO / "scripts" / "hooks" / "runner_bash_guard.py"
RUNNER_SETTINGS = REPO / ".claude" / "runner-settings.json"

_spec = importlib.util.spec_from_file_location("runner_bash_guard_email", SCRIPT)
hook = importlib.util.module_from_spec(_spec)
sys.modules["runner_bash_guard_email"] = hook
_spec.loader.exec_module(hook)
from jobfinder import employer as _employer  # noqa: E402

EMPLOYER_FIXTURE = _employer.load(REPO / "tests" / "fixtures" / "employer" / "vandelay.json")
hook.EMPLOYER = EMPLOYER_FIXTURE  # the fictional current employer; never the owner's profile/employer.json

JOB = "2026-10-21-acme-vp"
OTHER = "2026-10-22-globex-cto"
DRAFT_TOOL = "mcp__claude_ai_Gmail__create_draft"
SEARCH_TOOL = "mcp__claude_ai_Gmail__search_threads"
TARGETS = "screen,interview"
FOLDER = f"tracker/jobs/{JOB}/messages"
DRAFT_BODY = "Thank you, I can talk Tuesday."
NONCE = "0123456789abcdef0123456789abcdef"
SEED_DOMAINS, SEED_ADDRESSES, SEED_RELAYS = ["acme.ai"], ["indie@gmail.com"], ["no-reply@us.greenhouse-mail.io"]
QUERY = "(from:acme.ai OR to:acme.ai OR from:indie@gmail.com OR to:indie@gmail.com OR from:no-reply@us.greenhouse-mail.io)"
# One project folder for the whole file: a fact sheet (the real guard needs it) and the draft files; one counter file reset before every test.
PROJECT = Path(tempfile.mkdtemp(prefix="jf-hook-project-"))
COUNTERS = PROJECT / f"counters-{NONCE}.json"
EMAIL = {
    "JF_RUN_KIND": "check-email", "JF_RUN_JOB": JOB, "JF_RUN_STATUS_TARGETS": TARGETS, "CLAUDE_PROJECT_DIR": str(PROJECT),
    "JF_RUN_SEED_DOMAINS": ",".join(SEED_DOMAINS), "JF_RUN_SEED_ADDRESSES": ",".join(SEED_ADDRESSES), "JF_RUN_SEED_RELAYS": ",".join(SEED_RELAYS),
    "JF_RUN_QUERY": QUERY, "JF_RUN_COMPANY": "Acme AI", "JF_RUN_NONCE": NONCE, "JF_RUN_COUNTER_FILE": str(COUNTERS), "JF_TODAY": "2026-10-25",
}
TAILOR = {"JF_RUN_KIND": "tailor", "JF_RUN_JOB": JOB, "CLAUDE_PROJECT_DIR": str(PROJECT)}
REAL_GUARD = hook._run_guard


def bash(command):
    return {"tool_name": "Bash", "tool_input": {"command": command}}


def draft(**over):
    fields = {"to": ["recruiter@acme.ai"], "subject": "Re: Interview", "body": DRAFT_BODY, "replyToMessageId": "18f2a3b4c5d6e7f8"}
    fields.update(over)
    return {"tool_name": DRAFT_TOOL, "tool_input": {k: v for k, v in fields.items() if v is not _GONE}}


def search(**over):
    fields = {"query": QUERY, "pageSize": 20}
    fields.update(over)
    return {"tool_name": SEARCH_TOOL, "tool_input": {k: v for k, v in fields.items() if v is not _GONE}}


def fresh_counters(**over):
    return {"nonce": NONCE, "create_draft": 0, "add_contact": 0, "set_status": 0, "guard": 0, "draft_guard": 0, **over}


def counters():
    return json.loads(COUNTERS.read_text())


@pytest.fixture(autouse=True)
def fresh_run(monkeypatch):
    """Zero counters, the three draft files written, and the guard stubbed clean (a few tests put the real one back)."""
    folder = PROJECT / "tracker" / "jobs" / JOB / "messages"
    folder.mkdir(parents=True, exist_ok=True)
    for n in (1, 2, 3):
        (folder / f"draft-{n}.txt").unlink(missing_ok=True)
        (folder / f"draft-{n}.txt").write_text(DRAFT_BODY + ("" if n == 1 else f" ({n})") + "\n")
    (PROJECT / "profile").mkdir(exist_ok=True)
    (PROJECT / "profile" / "fact-sheet.md").write_text("$2M+ savings\n")
    COUNTERS.unlink(missing_ok=True)
    COUNTERS.write_text(json.dumps(fresh_counters()))
    monkeypatch.setattr(hook.platforms, "_git_email", lambda root: None)  # the machine's own git identity must not decide a test
    monkeypatch.setattr(hook, "_run_guard", lambda text, env, context: None)


_GONE = object()


def add_message(n=1, **over):
    parts = {
        "direction": "in", "channel": "email", "date": "2026-10-14", "counterpart": "recruiter@acme.ai", "subject-first-line": None,
        "body-file": f"{FOLDER}/inbox-{n}.txt", "gmail-id": "18f2a3b4c5d6e7f8", "thread-id": "18f2a3b4c5d6e7f0",
    }
    parts.update({k.replace("_", "-"): v for k, v in over.items()})
    pieces = [f"--{k}" if v is None else f"--{k} {v}" for k, v in parts.items() if v is not _GONE]
    return f"uv run jf add-message {JOB} " + " ".join(pieces)


def add_contact(**over):
    parts = {"new-only": None, "name": "Jane Q. Doe", "kind": "recruiter", "company": "Acme AI", "email": "jane@acme.ai", "job": JOB}
    parts.update(over)
    return "uv run jf add-contact " + " ".join(f"--{k}" if v is None else f"--{k} {v}" for k, v in parts.items() if v is not _GONE)


ALLOWED = [
    f"uv run jf email-seeds {JOB}", "uv run jf validate", "uv run jf index",
    *[add_message(n) for n in range(1, 11)],
    *[f"uv run jf guard --quiet-terms {FOLDER}/draft-{n}.txt" for n in (1, 2, 3)],
    f"uv run jf set-status {JOB} screen", f"uv run jf set-status {JOB} interview",
    add_contact(), add_contact(kind="search-firm"), add_contact(kind="hiring-manager"), add_contact(name="Jane", company="acme AI"),
]


@pytest.mark.parametrize("command", ALLOWED)
def test_a_check_email_run_may_run_exactly_its_own_commands(command):
    assert hook.denial(bash(command), EMAIL) is None


@pytest.mark.parametrize("call", [bash("uv run jf validate"), bash(f"uv run jf email-seeds {JOB}"), draft(), search()])
def test_a_check_email_run_is_refused_when_the_employer_block_is_required_but_missing(monkeypatch, call):
    """Final review A-F5: profile/owner.yaml says `current_employer: true` and profile/employer.json is gone, so nothing would stop a draft
    to the employer; the hook refuses every Bash, search and draft call of the run (fail closed)."""
    assert hook.denial(call, EMAIL) is None
    monkeypatch.setattr(hook, "EMPLOYER_MISSING", True, raising=False)
    reason = hook.denial(call, EMAIL)
    assert reason and "profile/employer.json" in reason


def test_other_run_kinds_do_not_need_the_employer_block(monkeypatch):
    monkeypatch.setattr(hook, "EMPLOYER_MISSING", True, raising=False)
    reason = hook.denial(bash("uv run jf validate"), TAILOR)
    assert reason is None or "employer" not in reason


# ---- set-status -----------------------------------------------------------------------------------------------------------

def test_set_status_is_allowed_only_to_a_target_the_runner_listed_for_this_status():
    assert hook.denial(bash(f"uv run jf set-status {JOB} screen"), EMAIL) is None
    assert hook.denial(bash(f"uv run jf set-status {JOB} offer"), EMAIL)  # not in this run's targets
    assert hook.denial(bash(f"uv run jf set-status {JOB} interview"), {**EMAIL, "JF_RUN_STATUS_TARGETS": "screen"})


@pytest.mark.parametrize("status", [
    "offer", "rejected", "accepted", "declined", "withdrawn", "applied", "ghosted", "tailored", "pursue", "skip", "scored", "found", "nonsense", "",
])
def test_a_status_an_email_cannot_justify_is_denied_even_when_the_environment_lists_it(status):
    """Offer and rejected cannot be undone by `jf set-status`, so a forged mail must not be able to set them: they are reported for the owner."""
    poisoned = {**EMAIL, "JF_RUN_STATUS_TARGETS": f"{TARGETS},{status}"}
    assert hook.denial(bash(f"uv run jf set-status {JOB} {status}"), poisoned), status
    assert counters()["set_status"] == 0


def test_the_hook_targets_are_screen_and_interview_only_and_a_subset_of_every_legal_move():
    assert set(hook.EMAIL_STATUS_TARGETS) == {"screen", "interview"}
    assert set(hook.EMAIL_STATUS_TARGETS) <= set(model.STATUS_VALUES)
    assert not set(hook.EMAIL_STATUS_TARGETS) & {"offer", "rejected", "accepted", "declined", "withdrawn", "applied", "ghosted"}


@pytest.mark.parametrize("env", [
    {**{k: v for k, v in EMAIL.items() if k != "JF_RUN_STATUS_TARGETS"}},
    {**EMAIL, "JF_RUN_STATUS_TARGETS": ""},
    {**EMAIL, "JF_RUN_STATUS_TARGETS": ",,"},
    {**EMAIL, "JF_RUN_STATUS_TARGETS": "Screen"},
    {**EMAIL, "JF_RUN_STATUS_TARGETS": "screen interview"},
])
def test_set_status_needs_a_well_formed_target_list(env):
    assert hook.denial(bash(f"uv run jf set-status {JOB} screen"), env)


@pytest.mark.parametrize("command", [
    f"uv run jf set-status {JOB} screen --next-action x", f"uv run jf set-status {JOB} screen --due 2026-10-30", f"uv run jf set-status {JOB} screen --field status=offer",
    f"uv run jf set-status {OTHER} screen", f"uv run jf set-status {JOB}", f"uv run jf set-status {JOB} screen interview", "uv run jf set-status screen",
    f"uv run jf set-status {JOB}  screen", f"uv run jf set-status {JOB} SCREEN", f"uv run jf set-status {JOB} screen ",
])
def test_set_status_takes_the_job_and_one_status_and_nothing_else(command):
    assert hook.denial(bash(command), EMAIL), command


def test_a_tailor_run_cannot_set_a_status():
    assert hook.denial(bash(f"uv run jf set-status {JOB} screen"), {**TAILOR, "JF_RUN_STATUS_TARGETS": TARGETS})


# ---- add-message ----------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("n", [0, 11, 100, -1])
def test_only_ten_numbered_inbox_files_exist(n):
    assert hook.denial(bash(add_message(n)), EMAIL)


@pytest.mark.parametrize("path", [
    f"{FOLDER}/inbox-1.md", f"{FOLDER}/inbox-1.txt/..", f"{FOLDER}/../inbox-1.txt", f"{FOLDER}/inbox-01.txt", f"{FOLDER}/Inbox-1.txt",
    f"{FOLDER}/draft-1.txt", f"{FOLDER}/other.txt", f"tracker/jobs/{JOB}/inbox-1.txt", f"tracker/jobs/{OTHER}/messages/inbox-1.txt",
    f"./{FOLDER}/inbox-1.txt", f"/{FOLDER}/inbox-1.txt", f"{FOLDER}//inbox-1.txt", "profile/private-comp.md", "profile/fact-sheet.md", "/etc/passwd", "~/.ssh/id_ed25519",
])
def test_a_body_file_is_only_one_of_the_ten_inbox_files_of_this_job(path):
    assert hook.denial(bash(add_message(body_file=path)), EMAIL), path


@pytest.mark.parametrize("override", [
    {"direction": "out"}, {"channel": "linkedin"}, {"channel": "ats-form"}, {"date": "2026-13-45"}, {"date": "26-10-14"}, {"date": "2026-10-14x"}, {"date": "yesterday"},
    {"counterpart": "Acme Careers"}, {"counterpart": "a@b"}, {"counterpart": "<a@b.com>"}, {"counterpart": "x@y.example,z@w.example"}, {"counterpart": "-x@y.example"},
    {"gmail_id": _GONE}, {"thread_id": _GONE}, {"gmail_id": "a b"}, {"thread_id": "x/y"}, {"gmail_id": "x" * 65}, {"gmail_id": "--evil"},
    {"subject_first_line": _GONE}, {"subject": "Hello"}, {"body": "x"}, {"body_file": _GONE},
])
def test_each_add_message_field_has_exactly_one_shape(override):
    assert hook.denial(bash(add_message(**override)), EMAIL), override


@pytest.mark.parametrize("tail", [
    " --linkedin-url x", " --notes x", " --body-file profile/private-comp.md", f" --body-file {FOLDER}/inbox-2.txt", " --direction in", " --evil", " -h", " x",
    " --subject-first-line",
])
def test_an_extra_option_or_word_after_the_last_field_is_denied(tail):
    assert hook.denial(bash(add_message() + tail), EMAIL), tail


def test_the_fields_must_come_in_the_order_the_command_file_shows():
    command = add_message()
    parts = command.split(" --")
    swapped = " --".join([parts[0], parts[2], parts[1], *parts[3:]])
    assert hook.denial(bash(command), EMAIL) is None
    assert hook.denial(bash(swapped), EMAIL)


def test_a_message_for_another_job_is_denied():
    assert hook.denial(bash(add_message().replace(f"add-message {JOB}", f"add-message {OTHER}")), EMAIL)


def test_a_body_file_symlinked_out_of_the_job_folder_is_denied(tmp_path):
    folder = tmp_path / "tracker" / "jobs" / JOB / "messages"
    folder.mkdir(parents=True)
    (tmp_path / "outside.txt").write_text("x")
    (folder / "inbox-1.txt").symlink_to(tmp_path / "outside.txt")
    (folder / "inbox-2.txt").write_text("x")
    env = {**EMAIL, "CLAUDE_PROJECT_DIR": str(tmp_path)}
    assert hook.denial(bash(add_message(2)), env) is None
    assert hook.denial(bash(add_message(1)), env)


def test_a_messages_folder_that_is_a_symlink_out_of_the_job_is_denied(tmp_path):
    job = tmp_path / "tracker" / "jobs" / JOB
    job.mkdir(parents=True)
    (tmp_path / "elsewhere").mkdir()
    (job / "messages").symlink_to(tmp_path / "elsewhere")
    env = {**EMAIL, "CLAUDE_PROJECT_DIR": str(tmp_path)}
    assert hook.denial(bash(add_message(1)), env)
    assert hook.denial(bash(f"uv run jf guard {FOLDER}/draft-1.txt"), env)


# ---- add-contact ----------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("override", [
    {"kind": "network"}, {"kind": "Recruiter"}, {"kind": "recruiter,search-firm"}, {"kind": _GONE}, {"name": _GONE}, {"company": _GONE}, {"email": _GONE}, {"job": _GONE},
    {"job": OTHER}, {"name": "-x"}, {"name": "A B C D E"}, {"name": "Jane,Doe"}, {"name": "Jane O'Brien"}, {"name": "Jane  Doe"}, {"name": "jane@x.example"},
    {"company": "Acme/AI"}, {"company": "-Acme"}, {"email": "jane"}, {"email": "jane@acme"}, {"email": "Jane Doe@acme.ai"}, {"email": "<jane@acme.ai>"},
    {"name": "x" * 41},
])
def test_each_add_contact_field_has_exactly_one_shape(override):
    assert hook.denial(bash(add_contact(**override)), EMAIL), override


@pytest.mark.parametrize("tail", [" --notes done", " --linkedin-url https://x.example", " --channel email", " --job " + OTHER, " --job " + JOB, " x"])
def test_an_extra_contact_option_is_denied(tail):
    assert hook.denial(bash(add_contact() + tail), EMAIL), tail


def test_the_contact_options_must_come_in_the_order_the_command_file_shows():
    assert hook.denial(bash(f"uv run jf add-contact --kind recruiter --name Jane --company Acme --email j@acme.ai --job {JOB}"), EMAIL)


# ---- guard and email-seeds -------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("command", [
    f"uv run jf guard {FOLDER}/draft-0.txt", f"uv run jf guard {FOLDER}/draft-4.txt", f"uv run jf guard {FOLDER}/inbox-1.txt", "uv run jf guard profile/private-comp.md",
    "uv run jf guard profile/fact-sheet.md", f"uv run jf guard tracker/jobs/{OTHER}/messages/draft-1.txt", f"uv run jf guard {FOLDER}/draft-1.txt profile/private-comp.md",
    f"uv run jf guard {FOLDER}/../draft-1.txt", f"uv run jf guard {FOLDER}/draft-1.md", "uv run jf guard", f"uv run jf email-seeds {OTHER}", "uv run jf email-seeds",
    f"uv run jf email-seeds {JOB} extra",
])
def test_guard_and_email_seeds_take_only_their_exact_arguments(command):
    assert hook.denial(bash(command), EMAIL), command


@pytest.mark.parametrize("command", [
    "uv run jf upsert --json x", "uv run jf state set last_check_email 2026-10-25", f"uv run jf update {JOB} --field status=applied", f"uv run jf tailor-guard {JOB}",
    "uv run jf link create x", "uv run jf bank resolve", "git status", "cat profile/private-comp.md", "uv run jf match x", "uv run jf contacts Acme", "uv run jf gmail-query replies",
    "uv run jf validate extra", "uv run jf index extra", "uv run jf local",
])
def test_every_other_command_is_denied_for_a_check_email_run(command):
    assert hook.denial(bash(command), EMAIL), command


@pytest.mark.parametrize("char", list(";&|<>`$(){}\n\r\0*?[]'\"\\~#\t\x0b\x7f\u00a0\u200b\u00e9"))
def test_a_metacharacter_in_any_field_of_any_command_is_denied(char):
    assert hook.denial(bash(add_message(counterpart=f"a{char}b@acme.ai")), EMAIL)
    assert hook.denial(bash(add_message(gmail_id=f"a{char}b")), EMAIL)
    assert hook.denial(bash(add_contact(name=f"Jane{char}")), EMAIL)
    assert hook.denial(bash(f"uv run jf set-status {JOB} screen{char}"), EMAIL)
    assert hook.denial(bash(f"uv run jf guard {FOLDER}/draft-1.txt{char}"), EMAIL)
    assert hook.denial(bash(f"uv run jf email-seeds {JOB}{char}"), EMAIL)


@pytest.mark.parametrize("char", list(";&|<>`$(){}\n\r\0*?[]'\"\\~#\t\x0b\x7f\u00a0\u200b\u00e9"))
def test_the_metacharacter_check_does_not_rely_on_the_patterns(monkeypatch, char):
    """Even if a pattern were widened to match anything, a command with a shell character or a non-ASCII one is still refused."""
    monkeypatch.setattr(hook, "_patterns", lambda kind, job, env: [".*"])
    assert hook.denial(bash(f"uv run jf validate{char}x"), EMAIL)
    assert hook.denial(bash("uv run jf validate"), EMAIL) is None  # the widened pattern does admit a clean command


# ---- create_draft ---------------------------------------------------------------------------------------------------------

def test_a_well_formed_reply_draft_is_allowed():
    assert hook.denial(draft(), EMAIL) is None
    assert hook.denial(draft(subject=_GONE), EMAIL) is None
    assert hook.denial(draft(to=["Recruiter@Acme.AI"]), EMAIL) is None


@pytest.mark.parametrize("missing", ["to", "body", "replyToMessageId"])
def test_a_draft_without_a_recipient_a_body_or_the_message_it_replies_to_is_denied(missing):
    assert hook.denial(draft(**{missing: _GONE}), EMAIL)


@pytest.mark.parametrize("value", ["", None, 5, [], {}, "a b", "x" * 65, "../x", "id/1", "id;1", " "])
def test_the_reply_target_must_be_a_plain_message_id(value):
    assert hook.denial(draft(replyToMessageId=value), EMAIL), value


def test_a_threadId_alone_does_not_make_a_reply_the_connector_has_no_such_field():
    """The Gmail connector's create_draft takes `replyToMessageId`; `threadId` is only in its answer. A draft that names a thread
    but no message would be a brand-new mail to any recipient, so it is denied."""
    assert hook.denial(draft(replyToMessageId=_GONE, threadId="18f2a3b4c5d6e7f0"), EMAIL)
    assert hook.denial(draft(threadId="18f2a3b4c5d6e7f0"), EMAIL)  # not a field the hook knows: an unknown shape


@pytest.mark.parametrize("extra", [
    {"cc": ["a@acme.ai"]}, {"bcc": ["a@acme.ai"]}, {"cc": []}, {"bcc": []}, {"attachments": []}, {"attachments": [{"content": "eA=="}]}, {"htmlBody": "<p>x</p>"},
    {"includeSignature": True}, {"includeSignature": False}, {"from": "x@y.example"}, {"threadId": "x"}, {"labelIds": ["INBOX"]}, {"send": True}, {"x": 1},
    {"run_in_background": True}, {"dangerouslyDisableSandbox": False},
])
def test_any_field_beyond_to_subject_body_and_reply_target_is_denied(extra):
    assert hook.denial(draft(**extra), EMAIL), extra


@pytest.mark.parametrize("to", [
    [], ["a@acme.ai", "b@acme.ai"], "a@acme.ai", None, 5, [None], [5], ["a b@acme.ai"], ["<a@acme.ai>"], ["Jane <a@acme.ai>"], ["a@acme"], ["@acme.ai"], ["a@acme.ai,b@acme.ai"],
    ["a@acme.ai;b@acme.ai"], ['"a"@acme.ai'], ["a@acme.ai\nbcc: b@acme.ai"], [""], ["a@-acme.ai"], ["a@acme..ai"],
])
def test_exactly_one_plain_address_is_the_recipient(to):
    assert hook.denial(draft(to=to), EMAIL), to


def seeded(domain: str) -> dict:
    """The environment of a run whose search was (wrongly) built from this domain: the Vandelay rule must hold even then."""
    query = f"(from:{domain} OR to:{domain})"
    return {**EMAIL, "JF_RUN_SEED_DOMAINS": domain, "JF_RUN_SEED_ADDRESSES": "", "JF_RUN_SEED_RELAYS": "", "JF_RUN_QUERY": query}


VANDELAY_ADDRESSES = [
    "x@vandelay.com", "X@VANDELAY.COM", "x@mail.vandelay.com", "x@corp.eu.vandelay.com", "x@vandelay.com.", "x@VaNdElAy.CoM", "x@vandelay.co.uk", "x@vandelay.de", "x@vandelayindustries.example",
    "x@vandelay.example", "x@vandelay.com.br", "x@vandelay.co.za", "x@importers.vandelay.example",
]


@pytest.mark.parametrize("address", VANDELAY_ADDRESSES)
def test_nothing_is_ever_drafted_to_a_vandelay_address_because_no_clearance_is_recorded(address):
    assert hook.denial(draft(to=[address]), EMAIL), address


@pytest.mark.parametrize("address", [a for a in VANDELAY_ADDRESSES if not a.endswith(".")])
def test_a_vandelay_address_is_refused_even_if_its_domain_is_somehow_a_seed(address):
    domain = address.split("@")[1].lower()
    env = seeded(domain)
    assert hook.denial(bash(add_contact(email=address)), env), address
    assert hook.denial(bash(add_message(counterpart=address)), env), address
    assert hook.denial(draft(to=[address]), env), address
    assert hook.denial(search(query=env["JF_RUN_QUERY"]), env), address


@pytest.mark.parametrize("address", ["x@afvandelay.com", "x@vandelayfoundation.example", "x@vandelay.com.example", "x@notvandelay.com"])
def test_a_domain_that_only_contains_vandelay_is_not_vandelay(address):
    domain = address.split("@")[1]
    assert hook.denial(draft(to=[address]), seeded(domain)) is None, address
    assert hook.denial(draft(to=[address]), EMAIL), address  # allowed as Vandelay-free, still refused as outside this run's seeds


@pytest.mark.parametrize("field,value", [
    ("body", ""), ("body", "   "), ("body", None), ("body", 5), ("body", ["x"]), ("body", "x" * 20001), ("subject", None), ("subject", 5), ("subject", "x" * 301), ("subject", "a\nb"),
])
def test_subject_and_body_have_a_type_and_a_size(field, value):
    assert hook.denial(draft(**{field: value}), EMAIL), (field, value)


@pytest.mark.parametrize("env", [
    {}, TAILOR, {"JF_RUN_KIND": "check-email"}, {"JF_RUN_KIND": "check-email", "JF_RUN_JOB": "../x"}, {"JF_RUN_KIND": "other", "JF_RUN_JOB": JOB},
])
def test_a_draft_needs_a_check_email_run_with_a_valid_job(env):
    assert hook.denial(draft(), env)


@pytest.mark.parametrize("payload", [
    None, [], "x", 5, {}, {"tool_name": DRAFT_TOOL}, {"tool_name": DRAFT_TOOL, "tool_input": None}, {"tool_name": DRAFT_TOOL, "tool_input": []}, {"tool_name": DRAFT_TOOL, "tool_input": "x"},
    {"tool_name": DRAFT_TOOL, "tool_input": {}}, {"tool_input": draft()["tool_input"]}, {"tool_name": [DRAFT_TOOL], "tool_input": draft()["tool_input"]},
    {"tool_name": DRAFT_TOOL.upper(), "tool_input": draft()["tool_input"]},
])
def test_an_unknown_input_shape_is_denied_for_the_draft_tool(payload):
    assert hook.denial(payload, EMAIL)


@pytest.mark.parametrize("tool", [
    "mcp__claude_ai_Gmail__send_message", "mcp__claude_ai_Gmail__reply", "mcp__claude_ai_Gmail__forward", "mcp__claude_ai_Gmail__update_draft",
    "mcp__claude_ai_Gmail__delete_draft", "mcp__claude_ai_Gmail__trash_thread", "mcp__claude_ai_Gmail__label_thread", "mcp__claude_ai_Gmail__search_threads",
    "WebFetch", "WebSearch", "Glob", "Grep", "NotebookEdit", "mcp__plugin_imessage_imessage__reply",
])
def test_any_other_tool_reaching_the_hook_is_denied(tool):
    assert hook.denial({"tool_name": tool, "tool_input": draft()["tool_input"]}, EMAIL)


def test_a_check_email_run_leaves_its_reads_to_the_permission_rules():
    """The hook says nothing about a check-email Read, as before it was wired to the file tools; its writes are judged below."""
    assert hook.denial({"tool_name": "Read", "tool_input": {"file_path": str(PROJECT / "profile" / "fact-sheet.md")}}, EMAIL) is None


def write_call(path, tool="Write", **extra):
    fields = {"file_path": str(path), "content": "x"} if tool == "Write" else {"file_path": str(path), "old_string": "a", "new_string": "b"}
    return {"tool_name": tool, "tool_input": {**fields, **extra}}


SCRATCH = [f"inbox-{n}.txt" for n in range(1, 11)] + [f"draft-{n}.txt" for n in range(1, 4)]


@pytest.mark.parametrize("name", SCRATCH)
def test_a_check_email_run_may_write_each_of_its_thirteen_scratch_files(name):
    assert hook.denial(write_call(PROJECT / FOLDER / name), EMAIL) is None


@pytest.mark.parametrize("relative", [
    "profile/fact-sheet.md", "profile/answer-bank.yaml", f"tracker/jobs/{JOB}/job.md", f"tracker/jobs/{JOB}/messages/inbox-11.txt",
    f"tracker/jobs/{JOB}/messages/inbox-0.txt", f"tracker/jobs/{JOB}/messages/draft-4.txt", f"tracker/jobs/{JOB}/messages/2026-10-14-in-acme.md",
    f"tracker/jobs/{OTHER}/messages/inbox-1.txt", "scripts/hooks/runner_bash_guard.py", "research/learnings.md", ".claude/settings.json",
    f"tracker/jobs/{JOB}/messages/INBOX-1.txt", f"tracker/jobs/{JOB}/messages/inbox-1.txt.bak",
])
def test_a_check_email_run_may_write_nothing_else(relative):
    reason = hook.denial(write_call(PROJECT / relative), EMAIL)
    assert reason and reason.startswith("runner_bash_guard: ")


@pytest.mark.parametrize("raw", [
    "messages/inbox-1.txt", f"{FOLDER}/../messages/inbox-1.txt", f"{FOLDER}//inbox-1.txt", f"./{FOLDER}/inbox-1.txt", f"{FOLDER}/", "~/x", "../x/inbox-1.txt",
    f"tracker/jobs/{OTHER}/messages/inbox-1.txt", f"{FOLDER}/inbox-11.txt", f"{FOLDER}/job.md", "/etc/passwd",
])
def test_a_check_email_write_refuses_a_path_that_is_not_an_exact_scratch_file_in_normal_form(raw):
    assert hook.denial({"tool_name": "Write", "tool_input": {"file_path": raw, "content": "x"}}, EMAIL)


@pytest.mark.parametrize("name", SCRATCH)
def test_a_check_email_write_may_name_a_scratch_file_relative_to_the_project_folder(name):
    """The command names the files relative to the project folder; the hook resolves them against it before the exact comparison, but only when the call's own working directory is that folder."""
    call = {"tool_name": "Write", "tool_input": {"file_path": f"{FOLDER}/{name}", "content": "x"}, "cwd": str(PROJECT)}
    assert hook.denial(call, EMAIL) is None


@pytest.mark.parametrize("cwd", [None, "", "relative/dir", "/tmp", 5, ["x"]])
def test_a_relative_check_email_write_is_denied_when_the_working_directory_is_not_the_project_folder(cwd):
    """The CLI opens a relative path against its own working directory, so the hook may join it to CLAUDE_PROJECT_DIR only when the payload says they are the same."""
    call = {"tool_name": "Write", "tool_input": {"file_path": f"{FOLDER}/inbox-1.txt", "content": "x"}}
    if cwd is not None:
        call["cwd"] = cwd
    reason = hook.denial(call, EMAIL)
    assert reason and reason.startswith("runner_bash_guard: ")


def test_a_relative_check_email_write_is_denied_from_a_folder_inside_the_project():
    call = {"tool_name": "Write", "tool_input": {"file_path": f"{FOLDER}/inbox-1.txt", "content": "x"}, "cwd": str(PROJECT / "tracker")}
    assert hook.denial(call, EMAIL)


def test_an_absolute_check_email_write_does_not_need_the_working_directory():
    assert hook.denial(write_call(PROJECT / FOLDER / "inbox-1.txt"), EMAIL) is None
    assert hook.denial({**write_call(PROJECT / FOLDER / "inbox-1.txt"), "cwd": "/tmp"}, EMAIL) is None


def test_a_relative_check_email_write_through_a_symlink_is_denied(tmp_path):
    outside = tmp_path / "outside.txt"
    outside.write_text("x")
    link = PROJECT / FOLDER / "inbox-6.txt"
    link.unlink(missing_ok=True)
    link.symlink_to(outside)
    try:
        assert hook.denial({"tool_name": "Write", "tool_input": {"file_path": f"{FOLDER}/inbox-6.txt", "content": "x"}, "cwd": str(PROJECT)}, EMAIL)
    finally:
        link.unlink(missing_ok=True)


def test_a_check_email_write_carries_only_a_path_and_a_content_string():
    assert hook.denial(write_call(PROJECT / FOLDER / "inbox-1.txt", extra="y"), EMAIL)
    assert hook.denial({"tool_name": "Write", "tool_input": {"file_path": str(PROJECT / FOLDER / "inbox-1.txt"), "content": 5}}, EMAIL)


def test_a_check_email_write_through_a_symlink_out_of_the_folder_is_denied(tmp_path):
    outside = tmp_path / "outside.txt"
    outside.write_text("x")
    link = PROJECT / FOLDER / "inbox-5.txt"
    link.unlink(missing_ok=True)
    link.symlink_to(outside)
    try:
        assert hook.denial(write_call(link), EMAIL)
    finally:
        link.unlink(missing_ok=True)


@pytest.mark.parametrize("name", ["inbox-1.txt", "draft-1.txt", "job.md"])
def test_a_check_email_run_edits_no_file(name):
    """Its tool list has no Edit: it writes whole scratch files."""
    assert hook.denial(write_call(PROJECT / FOLDER / name, tool="Edit"), EMAIL)


def test_a_tailor_run_leaves_its_file_tools_to_the_permission_rules():
    """Unchanged for tailor: its files are governed by the allow list alone."""
    assert hook.denial(write_call(PROJECT / "profile" / "fact-sheet.md"), TAILOR) is None


def test_the_scratch_names_are_the_runners():
    assert hook.EMAIL_SCRATCH_FILES == tuple(f"messages/{name}" for name in SCRATCH)


def test_the_draft_decision_goes_through_the_strict_json_reader():
    good = json.dumps(draft())
    assert hook.decide(good, EMAIL) is None
    doubled = good.replace('"body"', '"body": "x", "body"', 1)
    assert hook.decide(doubled, EMAIL)  # a repeated key
    assert hook.decide(good[:-1] + ', "x": NaN}', EMAIL)


def run_script(stdin, env):
    clean = {k: v for k, v in os.environ.items() if not k.startswith("JF_RUN_")}
    return subprocess.run([sys.executable, str(SCRIPT)], input=stdin, capture_output=True, text=True, env={**clean, **env}, timeout=20)


def test_the_script_allows_a_good_draft_and_denies_a_bad_one():
    ok = run_script(json.dumps(draft()), EMAIL)
    assert ok.returncode == 0 and ok.stdout == ""
    bad = run_script(json.dumps(draft(replyToMessageId=_GONE)), EMAIL)
    assert json.loads(bad.stdout)["hookSpecificOutput"]["permissionDecision"] == "deny"


def test_the_constants_the_runner_repeats_are_the_ones_the_command_file_uses():
    assert hook.MAX_MESSAGES == 10 and hook.MAX_DRAFTS == 3
    command = (REPO / ".claude" / "commands" / "jf-check-email-job.md").read_text()
    assert "at most 10" in command and "n = 1, 2, 3" in command
    assert set(hook.CONTACT_KINDS) == {"recruiter", "search-firm", "hiring-manager"} <= set(model.CONTACT_KINDS)


def test_the_draft_hook_is_wired_through_the_runner_settings_with_a_block_on_crash_tail():
    entries = json.loads(RUNNER_SETTINGS.read_text())["hooks"]["PreToolUse"]
    drafts = [h["command"] for e in entries if e.get("matcher") == DRAFT_TOOL for h in e["hooks"]]
    assert len(drafts) == 1 and "runner_bash_guard.py" in drafts[0] and "exit 2" in drafts[0]
