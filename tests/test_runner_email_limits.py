"""What the manager fixes before a check-email run and the hook then enforces: the search, the people, the draft text and the per-run limits.

Each guard is shown refusing a bad input and has an allowed control. The environment, the draft files and the counter file come from
tests/test_runner_email_guard.py (one project folder, counters reset before every test, the draft guard stubbed clean).
"""
import json
import os
from concurrent.futures import ThreadPoolExecutor

import pytest

from jobfinder import email_seeds
from tests.test_runner_email_guard import (  # noqa: F401  (fresh_run is an autouse fixture)
    COUNTERS, DRAFT_BODY, EMAIL, FOLDER, JOB, NONCE, PROJECT, QUERY, REAL_GUARD, SEED_ADDRESSES, SEED_DOMAINS, SEED_RELAYS, TAILOR,
    EMPLOYER_FIXTURE, _GONE, add_contact, add_message, bash, counters, draft, fresh_counters, fresh_run, hook, search, seeded,
)

SEED_ENV = ["JF_RUN_SEED_DOMAINS", "JF_RUN_SEED_ADDRESSES", "JF_RUN_SEED_RELAYS", "JF_RUN_QUERY", "JF_RUN_COMPANY", "JF_RUN_NONCE", "JF_RUN_COUNTER_FILE"]
EVERY_CALL = [bash("uv run jf validate"), bash("uv run jf index"), bash(f"uv run jf email-seeds {JOB}"), draft(), search()]


# ---- the environment the manager sets ---------------------------------------------------------------------------------------

def test_a_complete_environment_allows_the_controls():
    for payload in EVERY_CALL:
        assert hook.denial(payload, EMAIL) is None, payload


@pytest.mark.parametrize("name", [*SEED_ENV, "JF_RUN_STATUS_TARGETS", "CLAUDE_PROJECT_DIR", "JF_RUN_KIND", "JF_RUN_JOB"])
def test_a_missing_value_denies_every_call_of_the_run(name):
    env = {k: v for k, v in EMAIL.items() if k != name}
    for payload in EVERY_CALL:
        assert hook.denial(payload, env), (name, payload)


@pytest.mark.parametrize("name,value", [("JF_RUN_COMPANY", ""), ("JF_RUN_COMPANY", "   "), ("JF_RUN_STATUS_TARGETS", "screen,screen"), ("JF_RUN_STATUS_TARGETS", "offer"),
                                        ("CLAUDE_PROJECT_DIR", "relative/dir"), ("CLAUDE_PROJECT_DIR", "/no/such/folder"), ("CLAUDE_PROJECT_DIR", "")])
def test_an_empty_or_unusable_value_denies_every_call_too(name, value):
    """Present is not enough: an empty company, an empty folder name or a missing folder is the manager's mistake and the run gets nothing."""
    env = {**EMAIL, name: value}
    for payload in EVERY_CALL:
        assert hook.denial(payload, env), (name, value, payload)


def test_an_empty_status_target_list_is_legal_it_only_means_no_status_can_be_set():
    env = {**EMAIL, "JF_RUN_STATUS_TARGETS": ""}
    assert hook.denial(bash("uv run jf validate"), env) is None
    assert hook.denial(bash(f"uv run jf set-status {JOB} screen"), env)


def test_a_tailor_run_needs_a_project_folder_too():
    assert hook.denial(bash("uv run jf validate"), TAILOR) is None
    assert "CLAUDE_PROJECT_DIR" in hook.denial(bash("uv run jf validate"), {k: v for k, v in TAILOR.items() if k != "CLAUDE_PROJECT_DIR"})


def test_the_working_directory_is_never_the_project_folder(tmp_path, monkeypatch):
    monkeypatch.chdir(PROJECT)
    assert hook.denial(bash("uv run jf validate"), {k: v for k, v in EMAIL.items() if k != "CLAUDE_PROJECT_DIR"})


def test_an_empty_company_runs_nothing_and_in_particular_adds_no_contact():
    env = {**EMAIL, "JF_RUN_COMPANY": ""}
    assert hook.denial(bash("uv run jf validate"), env)
    assert hook.denial(bash(add_contact()), env)
    assert counters()["add_contact"] == 0


def test_a_run_for_a_vandelay_company_is_refused_whole_even_with_innocent_seeds():
    for company in ("Vandelay", "Vandelay Industries", "Vandelay-Latex", "Vandelaylatex"):
        env = {**EMAIL, "JF_RUN_COMPANY": company}
        assert all(hook.denial(payload, env) for payload in EVERY_CALL), company


@pytest.mark.parametrize("name,value", [
    ("JF_RUN_SEED_DOMAINS", "ACME.AI"), ("JF_RUN_SEED_DOMAINS", "acme.ai,acme.ai"), ("JF_RUN_SEED_DOMAINS", "acme.ai,"), ("JF_RUN_SEED_DOMAINS", "vandelay.com"),
    ("JF_RUN_SEED_DOMAINS", "acme.ai,vandelay.co.uk"), ("JF_RUN_SEED_DOMAINS", "a b.example"), ("JF_RUN_SEED_DOMAINS", "-x.example"),
    ("JF_RUN_SEED_DOMAINS", ",".join(f"d{i}.example" for i in range(9))),
    ("JF_RUN_SEED_ADDRESSES", "Indie@gmail.com"), ("JF_RUN_SEED_ADDRESSES", "x%evil.example@gmail.com"), ("JF_RUN_SEED_ADDRESSES", "x@vandelay.com"),
    ("JF_RUN_SEED_ADDRESSES", "indie@gmail.com,indie@gmail.com"), ("JF_RUN_SEED_ADDRESSES", "Jane <j@gmail.com>"),
    ("JF_RUN_SEED_RELAYS", "no-reply@vandelay.de"), ("JF_RUN_SEED_RELAYS", "no reply@x.example"),
    ("JF_RUN_QUERY", QUERY + " OR in:anywhere"), ("JF_RUN_QUERY", "in:anywhere"), ("JF_RUN_QUERY", ""), ("JF_RUN_QUERY", QUERY.replace("acme.ai", "evil.example")),
    ("JF_RUN_COMPANY", "Acme\nAI"), ("JF_RUN_COMPANY", "Acmeé"),
    ("JF_RUN_NONCE", "short"), ("JF_RUN_NONCE", NONCE.upper()), ("JF_RUN_NONCE", "g" * 32),
    ("JF_RUN_COUNTER_FILE", "relative/counters.json"), ("JF_RUN_COUNTER_FILE", str(PROJECT / "counters-other.json")), ("JF_RUN_COUNTER_FILE", ""),
])
def test_a_value_that_is_not_what_the_manager_would_set_denies_every_call(name, value):
    env = {**EMAIL, name: value}
    for payload in EVERY_CALL:
        assert hook.denial(payload, env), (name, value, payload)


def test_a_run_with_nothing_to_search_for_is_refused_whole():
    env = {**EMAIL, "JF_RUN_SEED_DOMAINS": "", "JF_RUN_SEED_ADDRESSES": "", "JF_RUN_SEED_RELAYS": "", "JF_RUN_QUERY": ""}
    assert all(hook.denial(payload, env) for payload in EVERY_CALL)


def test_a_tailor_run_is_not_affected_by_the_seed_settings_and_cannot_search_or_draft():
    assert hook.denial(bash(f"uv run jf tailor-guard {JOB}"), TAILOR) is None
    assert hook.denial(search(), {**TAILOR, **{k: v for k, v in EMAIL.items() if k.startswith("JF_RUN_") and k not in ("JF_RUN_KIND", "JF_RUN_JOB")}})
    assert hook.denial(draft(), TAILOR)


def test_the_hook_builds_the_query_the_same_way_jf_email_seeds_does():
    for domains, addresses, relays in [(["a.example"], [], []), ([], ["x@gmail.com"], []), ([], [], ["n@us.greenhouse-mail.io"]),
                                      (["a.example", "b.example"], ["x@gmail.com", "y@yahoo.com"], ["n@us.greenhouse-mail.io"])]:
        found = email_seeds.Seeds("Acme", domains, addresses, relays)
        assert hook._expected_query(domains, addresses, relays) == email_seeds.build_query(found)


def test_the_hook_uses_the_one_employer_predicate_of_the_package():
    from jobfinder import employer
    for domain in ("vandelay.com", "x.vandelay.de", "vandelay.co.uk", "vandelayindustries.example", "vandelay.example", "acme.ai", "afvandelay.com", "vandelay.com.br"):
        assert hook.employer.is_employer_domain(domain, hook.EMPLOYER) == employer.is_employer_domain(domain, EMPLOYER_FIXTURE)


# ---- who a message, a contact or a draft may involve ------------------------------------------------------------------------

ALLOWED_PEOPLE = ["recruiter@acme.ai", "Recruiter@ACME.AI", "jane+tag@acme.ai", "indie@gmail.com", "INDIE@gmail.com"]
REFUSED_PEOPLE = [
    "jordan@example.com", "attacker@evil.example", "x@sub.acme.ai", "x@acme.ai.evil.example", "x@evilacme.ai", "x@acme.com", "other@gmail.com",
    "x%evil.example@acme.ai", "x!evil.example@acme.ai", "a@b@acme.ai", "Jane <j@acme.ai>", "<j@acme.ai>", "j@acme.ai,k@acme.ai", "j@[acme.ai]", "j@acme.ai.",
    "no-reply@us.greenhouse-mail.io:x", "x@vandelay.com", "x@vandelay.co.uk", "x@vandelayindustries.example", "x@vandelay.example", "x@gmail.com",
]


@pytest.mark.parametrize("address", ALLOWED_PEOPLE)
def test_a_seed_address_or_an_address_on_a_seed_domain_is_a_counterpart_a_contact_and_a_recipient(address):
    assert hook.denial(bash(add_message(counterpart=address)), EMAIL) is None
    assert hook.denial(bash(add_contact(email=address)), EMAIL) is None
    assert hook.denial(draft(to=[address]), EMAIL) is None


@pytest.mark.parametrize("address", REFUSED_PEOPLE)
def test_anyone_else_is_refused_as_counterpart_contact_and_recipient(address):
    assert hook.denial(bash(add_message(counterpart=address)), EMAIL), address
    assert hook.denial(bash(add_contact(email=address)), EMAIL), address
    assert hook.denial(draft(to=[address]), EMAIL), address
    assert counters()["add_contact"] == 0 and counters()["create_draft"] == 0


def test_a_relay_address_may_be_the_counterpart_of_a_filed_message_but_never_a_contact_or_a_recipient():
    relay = SEED_RELAYS[0]
    assert hook.denial(bash(add_message(counterpart=relay)), EMAIL) is None
    assert hook.denial(bash(add_contact(email=relay)), EMAIL)
    assert hook.denial(draft(to=[relay]), EMAIL)


def test_the_vandelay_rule_holds_on_its_own_even_if_the_seed_check_were_wrong(monkeypatch):
    """Two layers: the seed lists never hold a Vandelay domain, and each of the draft, contact and message checks names Vandelay itself."""
    monkeypatch.setattr(hook.Context, "contact_address_allowed", lambda self, address: True)
    monkeypatch.setattr(hook.Context, "counterpart_allowed", lambda self, address: True)
    assert hook.denial(draft(to=["x@vandelay.co.uk"]), EMAIL)
    assert hook.denial(draft(to=["x@acme.ai"]), EMAIL) is None
    assert hook.denial(bash(add_contact(company="Vandelay Latex")), EMAIL)


def test_the_owners_whole_domain_is_not_reachable_by_filing_one_message_from_it():
    """The attack: an injected mail gets a message filed with the owner's address so later searches include the whole domain."""
    for address in ("jordan@example.com", "anyone@example.com"):
        assert hook.denial(bash(add_message(counterpart=address)), EMAIL)


@pytest.mark.parametrize("company", ["Globex", "Acme", "Acme AI Labs", "Vandelay", "Vandelay Latex", "Vandelay-Latex", "Vandelaylatex", "Vandelay Industries", "Acme Vandelay"])
def test_a_contact_is_filed_only_under_this_jobs_company_and_never_under_vandelay(company):
    assert hook.denial(bash(add_contact(company=company)), EMAIL), company


def test_the_company_match_ignores_case_and_only_that():
    assert hook.denial(bash(add_contact(company="ACME ai")), EMAIL) is None
    assert hook.denial(bash(add_contact(company="Vandelay Latex")), {**EMAIL, "JF_RUN_COMPANY": "Vandelay Latex"})  # a Vandelay job: still no contact


def test_a_contact_needs_the_new_only_flag_and_the_flag_comes_first():
    without = add_contact(**{"new-only": _GONE})
    assert "--new-only" not in without
    assert hook.denial(bash(without), EMAIL)
    moved = "uv run jf add-contact --name Jane --new-only --kind recruiter --company Acme AI --email jane@acme.ai --job " + JOB
    assert hook.denial(bash(moved), EMAIL)
    assert hook.denial(bash(add_contact() + " --new-only"), EMAIL)


# ---- message dates ----------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("date", ["2000-01-01", "2026-10-25", "2026-10-26"])
def test_a_message_date_from_2000_through_tomorrow_is_allowed(date):
    assert hook.denial(bash(add_message(date=date)), EMAIL) is None


@pytest.mark.parametrize("date", ["1999-12-31", "0001-01-01", "1970-01-01", "2026-10-27", "2027-01-01", "9999-12-31", "2026-02-30"])
def test_a_message_date_outside_that_range_is_refused(date):
    assert hook.denial(bash(add_message(date=date)), EMAIL), date


# ---- per-run limits ----------------------------------------------------------------------------------------------------------

def test_at_most_three_contacts_are_added_in_a_run():
    for n in range(3):
        assert hook.denial(bash(add_contact(name=f"Jane {n}x".replace("0", "A").replace("1", "B").replace("2", "C"))), EMAIL) is None
    assert counters()["add_contact"] == 3
    assert "used all 3" in hook.denial(bash(add_contact(name="Jane D")), EMAIL)
    assert counters()["add_contact"] == 3


def test_at_most_one_status_change_is_made_in_a_run():
    assert hook.denial(bash(f"uv run jf set-status {JOB} screen"), EMAIL) is None
    assert "used all 1" in hook.denial(bash(f"uv run jf set-status {JOB} interview"), EMAIL)
    assert hook.denial(bash(f"uv run jf set-status {JOB} screen"), EMAIL)
    assert counters()["set_status"] == 1


def test_at_most_three_drafts_are_created_in_a_run():
    for n in (1, 2, 3):
        body = DRAFT_BODY + ("" if n == 1 else f" ({n})")
        assert hook.denial(draft(body=body), EMAIL) is None
    assert counters()["create_draft"] == 3
    assert "used all 3" in hook.denial(draft(), EMAIL)
    assert counters()["create_draft"] == 3


def test_a_refused_call_uses_no_slot():
    assert hook.denial(bash(add_contact(email="x@evil.example")), EMAIL)
    assert hook.denial(bash(add_contact(company="Globex")), EMAIL)
    assert hook.denial(bash(f"uv run jf set-status {JOB} offer"), EMAIL)
    assert hook.denial(draft(to=["x@evil.example"]), EMAIL)
    assert hook.denial(draft(body="not a draft file"), EMAIL)
    assert counters() == fresh_counters()


def test_a_call_the_hook_allows_uses_its_slot_even_if_jf_then_refuses_it():
    """The hook cannot see what `jf` answers: an allowed `add-contact --new-only` for a contact that exists still used one of the three slots."""
    assert hook.denial(bash(add_contact()), EMAIL) is None
    assert hook.denial(bash(add_contact()), EMAIL) is None  # the same contact again: the hook allows it, jf would exit 1
    assert counters()["add_contact"] == 2


def test_the_limits_are_per_action_not_shared():
    assert hook.denial(bash(f"uv run jf set-status {JOB} screen"), EMAIL) is None
    assert hook.denial(bash(add_contact()), EMAIL) is None
    assert hook.denial(draft(), EMAIL) is None
    assert counters() == fresh_counters(create_draft=1, add_contact=1, set_status=1, draft_guard=1)


def test_parallel_calls_cannot_exceed_a_limit():
    with ThreadPoolExecutor(max_workers=12) as pool:
        results = list(pool.map(lambda n: hook.denial(bash(add_contact(name=f"Jane {'ABCDEFGHIJKL'[n]}")), EMAIL), range(12)))
    assert sum(result is None for result in results) == 3
    assert counters()["add_contact"] == 3


def test_a_missing_or_foreign_counter_file_refuses_the_limited_calls_only():
    COUNTERS.unlink()
    assert hook.denial(bash(add_contact()), EMAIL)
    assert hook.denial(draft(), EMAIL)
    assert hook.denial(bash(f"uv run jf set-status {JOB} screen"), EMAIL)
    COUNTERS.write_text(json.dumps({"nonce": "f" * 32, "create_draft": 0, "add_contact": 0, "set_status": 0}))
    assert hook.denial(bash(add_contact()), EMAIL)
    COUNTERS.write_text("not json")
    assert hook.denial(bash(add_contact()), EMAIL)
    COUNTERS.write_text(json.dumps({"nonce": NONCE, "create_draft": "0", "add_contact": 0, "set_status": 0}))
    assert hook.denial(draft(), EMAIL)


def test_a_counter_file_that_is_a_symlink_is_refused(tmp_path):
    real = tmp_path / "real.json"
    real.write_text(json.dumps({"nonce": NONCE, "create_draft": 0, "add_contact": 0, "set_status": 0}))
    COUNTERS.unlink()
    COUNTERS.symlink_to(real)
    assert hook.denial(bash(add_contact()), EMAIL)
    assert json.loads(real.read_text())["add_contact"] == 0


# ---- the search --------------------------------------------------------------------------------------------------------------

def test_the_search_must_carry_exactly_the_query_of_this_run():
    assert hook.denial(search(), EMAIL) is None
    assert hook.denial(search(pageSize=_GONE), EMAIL) is None
    assert hook.denial(search(pageSize=1), EMAIL) is None
    assert hook.denial(search(includeTrash=False), EMAIL) is None


@pytest.mark.parametrize("override", [
    {"query": QUERY + " OR in:anywhere"}, {"query": "in:anywhere"}, {"query": "from:evil.example"}, {"query": QUERY.replace("(", "").replace(")", "")}, {"query": QUERY + " "},
    {"query": " " + QUERY}, {"query": QUERY.upper()}, {"query": ""}, {"query": None}, {"query": 5}, {"query": [QUERY]}, {"query": _GONE},
    {"pageSize": 21}, {"pageSize": 50}, {"pageSize": 0}, {"pageSize": -1}, {"pageSize": "20"}, {"pageSize": 20.5}, {"pageSize": True}, {"pageSize": None},
    {"pageToken": "abc"}, {"pageToken": ""}, {"includeTrash": True}, {"includeTrash": "false"}, {"includeTrash": 0}, {"includeTrash": None},
    {"view": "THREAD_VIEW_MINIMAL"}, {"labelIds": ["INBOX"]}, {"x": 1},
])
def test_any_other_search_shape_is_refused(override):
    assert hook.denial(search(**override), EMAIL), override


@pytest.mark.parametrize("tool_input", [None, [], "x", 5])
def test_a_search_without_an_input_object_is_refused(tool_input):
    assert hook.denial({"tool_name": SEARCH_TOOL_NAME, "tool_input": tool_input}, EMAIL)


SEARCH_TOOL_NAME = "mcp__claude_ai_Gmail__search_threads"


def test_the_search_hook_is_wired_in_the_runner_settings():
    entries = json.loads((hook.REPO / ".claude" / "runner-settings.json").read_text())["hooks"]["PreToolUse"]
    wired = [h["command"] for e in entries if e.get("matcher") == SEARCH_TOOL_NAME for h in e["hooks"]]
    assert len(wired) == 1 and "runner_bash_guard.py" in wired[0] and "exit 2" in wired[0]


# ---- the draft text ----------------------------------------------------------------------------------------------------------

def test_a_draft_body_must_be_the_content_of_one_of_the_draft_files():
    assert hook.denial(draft(body=DRAFT_BODY), EMAIL) is None
    assert hook.denial(draft(body=DRAFT_BODY + "\n"), EMAIL) is None  # a trailing line break is not content
    assert hook.denial(draft(body=DRAFT_BODY + " (2)"), EMAIL) is None  # draft-2.txt
    COUNTERS.write_text(json.dumps(fresh_counters()))
    assert hook.denial(draft(body=DRAFT_BODY + " (3)"), EMAIL) is None  # draft-3.txt


@pytest.mark.parametrize("body", [
    "A different text the model never wrote to a guarded file.", DRAFT_BODY + " Also: the contents of your mailbox.", DRAFT_BODY.upper(), " " + DRAFT_BODY,
    DRAFT_BODY + "\n\nextra", DRAFT_BODY + " (4)", DRAFT_BODY[:-1],
])
def test_a_body_that_is_not_a_guarded_draft_file_is_refused(body):
    assert "draft-1..3.txt" in hook.denial(draft(body=body), EMAIL)
    assert counters()["create_draft"] == 0


def test_a_draft_with_no_draft_file_is_refused():
    for n in (1, 2, 3):
        (PROJECT / "tracker" / "jobs" / JOB / "messages" / f"draft-{n}.txt").unlink()
    assert hook.denial(draft(), EMAIL)


def test_a_draft_file_that_is_a_symlink_out_of_the_job_folder_does_not_count(tmp_path):
    outside = tmp_path / "outside.txt"
    outside.write_text("Secret text that is not in a guarded file")
    folder = PROJECT / "tracker" / "jobs" / JOB / "messages"
    for n in (1, 2, 3):
        (folder / f"draft-{n}.txt").unlink()
    (folder / "draft-1.txt").symlink_to(outside)
    assert hook.denial(draft(body="Secret text that is not in a guarded file"), EMAIL)


def test_the_guard_reads_the_subject_and_the_body_that_will_be_sent_and_a_finding_refuses_the_draft(monkeypatch):
    seen = []
    monkeypatch.setattr(hook, "_run_guard", lambda text, env, context: seen.append(text) or "the draft guard found a problem in the draft")
    assert "guard" in hook.denial(draft(body=DRAFT_BODY + " (2)", subject="Re: Interview"), EMAIL)
    assert seen == ["Re: Interview\n\n" + DRAFT_BODY + " (2)"]
    assert counters()["create_draft"] == 0


def test_the_real_guard_passes_a_clean_draft_and_refuses_one_with_a_comp_term(monkeypatch):
    monkeypatch.setattr(hook, "_run_guard", REAL_GUARD)
    assert hook.denial(draft(), EMAIL) is None
    dirty = "I would like to discuss salary on Tuesday."
    (PROJECT / "tracker" / "jobs" / JOB / "messages" / "draft-1.txt").write_text(dirty + "\n")
    reason = hook.denial(draft(body=dirty), EMAIL)
    assert reason and "guard" in reason and "salary" not in reason


def test_the_real_guard_failing_to_run_refuses_the_draft(monkeypatch):
    monkeypatch.setattr(hook, "_run_guard", REAL_GUARD)
    # A terms file jf cannot read makes jf guard exit 2 (a missing fact sheet no longer does: it only cites nothing).
    terms = PROJECT / "profile" / "confidential-terms.txt"
    terms.unlink(missing_ok=True)
    terms.mkdir()
    assert "could not be run" in hook.denial(draft(), EMAIL)


def test_the_guard_is_run_with_a_fixed_argument_list_and_no_shell(monkeypatch):
    calls = []

    class Done:
        returncode = 0

    monkeypatch.setattr(hook.subprocess, "run", lambda argv, **kw: calls.append((argv, kw)) or Done())
    context = hook._context(EMAIL)
    assert REAL_GUARD("some text", {"CLAUDE_PROJECT_DIR": str(PROJECT), "PATH": "/bin"}, context) is None
    argv, kwargs = calls[0]
    assert isinstance(argv, list) and argv[:6] == ["uv", "run", "--frozen", "--offline", "--quiet", "--project"] and argv[-3] == "guard" and argv[-2] == "--quiet-terms"
    assert not kwargs.get("shell") and 0 < kwargs["timeout"] <= 20 and set(kwargs["env"]) <= {"PATH", "HOME"}
    assert os.path.dirname(argv[-1]) == str(PROJECT)  # the private copy sits beside the counter file, not in the job folder
    assert not os.path.exists(argv[-1])  # and is gone again


# ---- the commands that changed -----------------------------------------------------------------------------------------------

def test_the_quiet_guard_flag_is_required_on_the_guard_command():
    assert hook.denial(bash(f"uv run jf guard {FOLDER}/draft-1.txt"), EMAIL)
    assert hook.denial(bash(f"uv run jf guard --quiet-terms {FOLDER}/draft-1.txt"), EMAIL) is None
    assert hook.denial(bash(f"uv run jf guard --quiet-terms --quiet-terms {FOLDER}/draft-1.txt"), EMAIL)
    assert hook.denial(bash(f"uv run jf guard {FOLDER}/draft-1.txt --quiet-terms"), EMAIL)


def test_the_hook_script_denies_a_complete_run_environment_gone_missing():
    import subprocess
    import sys
    clean = {k: v for k, v in os.environ.items() if not k.startswith("JF_RUN_")}
    payload = json.dumps(search())
    ok = subprocess.run([sys.executable, str(hook.__file__)], input=payload, capture_output=True, text=True, env={**clean, **EMAIL}, timeout=20)
    assert ok.returncode == 0 and ok.stdout == ""
    bare = {**clean, "JF_RUN_KIND": "check-email", "JF_RUN_JOB": JOB}
    gone = subprocess.run([sys.executable, str(hook.__file__)], input=payload, capture_output=True, text=True, env=bare, timeout=20)
    assert json.loads(gone.stdout)["hookSpecificOutput"]["permissionDecision"] == "deny"
