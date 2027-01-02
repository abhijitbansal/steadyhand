"""Second adversarial round on the check-email hook: the draft the guard reads is a private copy of what will be sent, the subject is guarded and a
reply subject, the guard cannot hang the hook, guard calls are capped, and the hook does not trust the class of the seeds the manager hands it."""
import json
import os
import re
import stat
import subprocess
from pathlib import Path

import pytest

from tests.test_runner_email_guard import (  # noqa: F401  (fresh_run is an autouse fixture)
    COUNTERS, EMAIL, FOLDER, JOB, NONCE, PROJECT, REAL_GUARD, _GONE, add_contact, bash, counters, draft, fresh_counters, fresh_run, hook,
)

MESSAGES = PROJECT / "tracker" / "jobs" / JOB / "messages"
BAD = "Hi,\n\nMy salary target is $450,000 base plus RSUs.\n"
CLEAN = "Hi,\n\nThanks, happy to talk Tuesday.\n"
REPO = Path(hook.__file__).resolve().parents[2]


@pytest.fixture
def real_guard(monkeypatch):
    monkeypatch.setattr(hook, "_run_guard", REAL_GUARD)
    (PROJECT / "profile" / "confidential-terms.txt").write_text("project atlas\n")
    yield
    (PROJECT / "profile" / "confidential-terms.txt").unlink(missing_ok=True)


def write_draft(n: int, text: str) -> None:
    (MESSAGES / f"draft-{n}.txt").write_text(text)


# ---- the guard reads a private copy, never the model's file ------------------------------------------------------------------

def test_a_file_swap_between_the_comparison_and_the_guard_changes_nothing(monkeypatch, real_guard):
    """The measured attack: the body equals draft-1.txt (BAD) when compared; the file is swapped for a clean one before the guard runs."""
    write_draft(1, BAD)
    swapped = []

    def racing(text, env, context):
        write_draft(1, CLEAN)  # the model's Write lands here
        swapped.append(text)
        return REAL_GUARD(text, env, context)

    monkeypatch.setattr(hook, "_run_guard", racing)
    reason = hook.denial(draft(body=BAD), EMAIL)
    assert reason and "guard" in reason and swapped == ["Re: Interview\n\n" + BAD]
    assert counters()["create_draft"] == 0


def test_the_control_of_that_attack_a_clean_draft_passes_the_real_guard(real_guard):
    write_draft(1, CLEAN)
    assert hook.denial(draft(body=CLEAN), EMAIL) is None
    assert counters()["create_draft"] == 1


def test_the_guard_never_gets_the_models_path_and_the_copy_is_private_and_removed(monkeypatch):
    seen = {}

    class Done:
        returncode = 0

    def fake_run(argv, **kwargs):
        copy = Path(argv[-1])
        seen.update(path=copy, mode=stat.S_IMODE(copy.stat().st_mode), text=copy.read_text())
        return Done()

    monkeypatch.setattr(hook.subprocess, "run", fake_run)
    context = hook._context(EMAIL)
    assert REAL_GUARD("Re: S\n\nbody", EMAIL, context) is None
    assert seen["mode"] == 0o600 and seen["text"] == "Re: S\n\nbody"
    assert seen["path"].parent == Path(context.counter_file).parent  # the runs folder, not the job folder
    assert "tracker" not in seen["path"].parts and not seen["path"].exists()


@pytest.mark.parametrize("failure", [subprocess.TimeoutExpired(cmd="uv", timeout=20), FileNotFoundError("uv"), PermissionError("uv"), subprocess.SubprocessError("x")])
def test_a_timeout_or_a_failure_to_run_the_guard_is_a_denial_and_leaves_no_copy(monkeypatch, failure):
    def boom(argv, **kwargs):
        raise failure

    monkeypatch.setattr(hook.subprocess, "run", boom)
    context = hook._context(EMAIL)
    assert "could not be run" in REAL_GUARD("body", EMAIL, context)
    assert not list(Path(context.counter_file).parent.glob("guard-*"))


def test_a_draft_whose_guard_times_out_is_denied_end_to_end(monkeypatch):
    monkeypatch.setattr(hook, "_run_guard", REAL_GUARD)
    monkeypatch.setattr(hook.subprocess, "run", lambda argv, **kw: (_ for _ in ()).throw(subprocess.TimeoutExpired(cmd=argv, timeout=20)))
    assert "could not be run" in hook.denial(draft(), EMAIL)
    assert counters()["create_draft"] == 0


def test_an_unwritable_runs_folder_denies_the_draft(monkeypatch):
    context = hook._context({**EMAIL, "JF_RUN_COUNTER_FILE": f"/no/such/folder/counters-{NONCE}.json"})
    assert "could not be run" in REAL_GUARD("body", EMAIL, context)


def test_the_guard_timeout_is_shorter_than_every_hook_timeout_in_the_runner_settings():
    entries = json.loads((REPO / ".claude" / "runner-settings.json").read_text())["hooks"]["PreToolUse"]
    timeouts = [hook_["timeout"] for entry in entries for hook_ in entry["hooks"]]
    assert len(timeouts) == 9 and all(isinstance(t, int) for t in timeouts)  # Bash, create_draft, search_threads, WebFetch, WebSearch, Read, Write, Edit, the browser
    assert hook.GUARD_TIMEOUT_SECONDS <= 20 and all(t > hook.GUARD_TIMEOUT_SECONDS + 5 for t in timeouts)  # room for the git lookup and the uv start


def test_the_guard_timeout_matches_the_one_the_manager_checks_for():
    text = (REPO / "local" / "lib" / "runner-config.ts").read_text()
    assert int(re.search(r"RUNNER_GUARD_TIMEOUT_SECONDS = (\d+);", text).group(1)) == hook.GUARD_TIMEOUT_SECONDS


# ---- the subject --------------------------------------------------------------------------------------------------------------

BAD_SUBJECTS = [
    "Re: Hello - my base salary target is $450k and RSUs",
    "Re: Vandelay internal Project Atlas unreleased figures 3.2B",
    "Re: leaving because I was underpaid and disrespected",
]


@pytest.mark.parametrize("subject", BAD_SUBJECTS)
def test_a_subject_with_a_comp_figure_a_confidential_term_or_a_grievance_is_refused_like_the_body(real_guard, subject):
    reason = hook.denial(draft(subject=subject), EMAIL)
    assert reason and "guard" in reason
    assert counters()["create_draft"] == 0


@pytest.mark.parametrize("subject", ["Re: Interview Tuesday", "Re: Acme AI VP Engineering", "Re: Hello"])
def test_a_clean_reply_subject_is_allowed(real_guard, subject):
    assert hook.denial(draft(subject=subject), EMAIL) is None


def test_a_draft_without_a_subject_is_still_allowed_and_only_the_body_is_guarded(monkeypatch):
    seen = []
    monkeypatch.setattr(hook, "_run_guard", lambda text, env, context: seen.append(text))
    assert hook.denial(draft(subject=_GONE), EMAIL) is None
    assert seen == ["Thank you, I can talk Tuesday."]


@pytest.mark.parametrize("subject", ["Hello", "re: Hello", "RE: Hello", " Re: Hello", "Fwd: Hello", "Re:Hello", "Interview", "Re", "Reply: x", "Re : x"])
def test_a_subject_that_is_not_a_reply_subject_is_refused(subject):
    reason = hook.denial(draft(subject=subject), EMAIL)
    assert reason and "starts with 'Re: '" in reason
    assert counters()["create_draft"] == 0


# ---- caps on guard calls ------------------------------------------------------------------------------------------------------

def test_the_model_may_run_the_guard_command_eight_times_and_not_a_ninth():
    command = f"uv run jf guard --quiet-terms {FOLDER}/draft-1.txt"
    for _ in range(8):
        assert hook.denial(bash(command), EMAIL) is None
    reason = hook.denial(bash(command), EMAIL)
    assert reason and "used all 8" in reason
    assert counters()["guard"] == 8


def test_the_guard_command_cap_is_shared_by_the_three_draft_files():
    commands = [f"uv run jf guard --quiet-terms {FOLDER}/draft-{n}.txt" for n in (1, 2, 3)]
    for index in range(8):
        assert hook.denial(bash(commands[index % 3]), EMAIL) is None
    assert all(hook.denial(bash(command), EMAIL) for command in commands)


def test_a_guard_command_the_hook_refuses_uses_no_slot():
    assert hook.denial(bash(f"uv run jf guard --quiet-terms {FOLDER}/draft-4.txt"), EMAIL)
    assert hook.denial(bash(f"uv run jf guard {FOLDER}/draft-1.txt"), EMAIL)
    assert counters()["guard"] == 0


def test_the_hooks_own_guard_runs_for_create_draft_are_capped_too_so_create_draft_is_not_a_free_oracle(monkeypatch):
    monkeypatch.setattr(hook, "_run_guard", lambda text, env, context: "the draft guard found a problem in the draft")
    for _ in range(6):
        assert "guard" in hook.denial(draft(), EMAIL)
    reason = hook.denial(draft(), EMAIL)
    assert "used all 6" in reason
    assert counters()["draft_guard"] == 6 and counters()["create_draft"] == 0


@pytest.mark.parametrize("value", [-1, -100, True, 1.5, "1", None])
def test_a_counter_value_that_is_not_a_whole_number_of_zero_or_more_refuses_the_limited_calls(value):
    COUNTERS.write_text(json.dumps(fresh_counters(add_contact=value)))
    assert hook.denial(bash(add_contact()), EMAIL)


def test_a_negative_counter_cannot_buy_extra_slots():
    COUNTERS.write_text(json.dumps(fresh_counters(set_status=-5)))
    assert hook.denial(bash(f"uv run jf set-status {JOB} screen"), EMAIL)
    assert json.loads(COUNTERS.read_text())["set_status"] == -5


# ---- the hook does not trust the class of the seeds -------------------------------------------------------------------------

def class_env(*, domains="acme.ai", addresses="", relays=""):
    terms = [t for d in filter(None, domains.split(",")) for t in (f"from:{d}", f"to:{d}")]
    terms += [t for a in filter(None, addresses.split(",")) for t in (f"from:{a}", f"to:{a}")]
    terms += [f"from:{r}" for r in filter(None, relays.split(","))]
    return {**EMAIL, "JF_RUN_SEED_DOMAINS": domains, "JF_RUN_SEED_ADDRESSES": addresses, "JF_RUN_SEED_RELAYS": relays, "JF_RUN_QUERY": f"({' OR '.join(terms)})"}


def every_call(env):
    return [hook.denial(bash("uv run jf validate"), env), hook.denial(draft(), env)]


@pytest.mark.parametrize("domain", ["gmail.com", "yahoo.co.uk", "greenhouse.io", "us.greenhouse-mail.io", "linkedin.com", "rippling.com", "github.io", "outlook.com", "foxmail.com"])
def test_a_free_mail_platform_or_generic_host_is_refused_as_a_seed_domain(domain):
    assert all(every_call(class_env(domains=f"acme.ai,{domain}")))


def test_the_owner_domain_from_the_fact_sheet_is_refused_as_a_seed_domain(monkeypatch):
    (PROJECT / "profile" / "fact-sheet.md").write_text("Jordan · contact@owner-example.com · owner-example.com\n")
    assert all(every_call(class_env(domains="acme.ai,owner-example.com")))
    assert not any(every_call(class_env(domains="acme.ai")))  # control: the same file, a company domain


def test_the_owner_domain_from_the_environment_or_the_git_email_is_refused_as_a_seed_domain(monkeypatch):
    assert all(every_call({**class_env(domains="acme.ai,env-owner.example"), "JF_OWNER_DOMAINS": "env-owner.example"}))
    monkeypatch.setattr(hook.platforms, "_git_email", lambda root: "me@git-owner.example")
    assert all(every_call(class_env(domains="acme.ai,git-owner.example")))


def test_the_owners_exact_mailbox_is_refused_as_a_seed_address_but_another_gmail_address_is_not():
    (PROJECT / "profile" / "fact-sheet.md").write_text("Jordan · jordan.example@gmail.com\n")
    for spelling in ("jordan.example@gmail.com", "jordanexample@gmail.com"):
        assert all(every_call(class_env(addresses=spelling))), spelling
    assert not any(every_call(class_env(addresses="someone.else@gmail.com")))


def test_a_contact_or_a_recipient_at_the_owners_mailbox_is_refused_even_if_the_address_were_a_seed(monkeypatch):
    (PROJECT / "profile" / "fact-sheet.md").write_text("Jordan · jordan.example@gmail.com\n")
    context = hook._context(class_env(addresses="someone.else@gmail.com"))
    assert context.contact_address_allowed("someone.else@gmail.com")
    context.addresses = context.addresses | {"jordanexample@gmail.com"}
    assert not context.contact_address_allowed("jordanexample@gmail.com")


@pytest.mark.parametrize("relay", ["jobs@green-house.io", "no-reply@lever.ninja", "x@acme.ai", "x@gmail.com", "x@greenhouse.io.evil.example"])
def test_a_relay_that_is_not_exactly_a_mail_platform_is_refused(relay):
    assert all(every_call(class_env(relays=relay)))


@pytest.mark.parametrize("relay", ["no-reply@us.greenhouse-mail.io", "jobs@greenhouse.io", "x@hire.lever.co", "donotreply@myworkday.com"])
def test_a_real_mail_platform_relay_is_allowed_as_a_relay_seed(relay):
    assert not any(every_call(class_env(relays=relay)))


def test_the_manager_and_the_hook_agree_on_the_classes_by_using_one_module():
    from jobfinder import platforms
    assert hook.platforms.FREE_MAIL_LABELS == platforms.FREE_MAIL_LABELS and hook.platforms.RELAY_DOMAINS == platforms.RELAY_DOMAINS


def test_the_second_review_cases_are_in_the_free_mail_list_and_the_count_is_stated_truthfully():
    from jobfinder import platforms
    for label in ("foxmail", "shaw", "hanmail", "bellsouth", "sky", "btopenworld", "free", "bigpond"):
        assert label in platforms.FREE_MAIL_LABELS
    readme = (REPO / "docs" / "local" / "README.md").read_text()
    assert f"{len(platforms.FREE_MAIL_LABELS)} free-mail labels" in readme


def test_the_environment_is_not_what_decides_the_working_directory(monkeypatch):
    monkeypatch.chdir(os.path.expanduser("~"))
    assert not any(every_call(EMAIL))
