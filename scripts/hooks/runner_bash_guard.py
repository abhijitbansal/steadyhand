#!/usr/bin/env python3
"""PreToolUse hook of headless runs: Bash may run only the exact commands of the run kind, a check-email run may search Gmail and
create drafts only inside the limits the local manager set for it, and a find-jobs run has the Gmail search of alerts mode, the web
(WebFetch and WebSearch, free, link and links modes only) and the files of its mode, each judged here. The find-jobs rules (its commands, web
and file judgements) live in `scripts/hooks/runner_find_guard.py`, loaded from this script's own folder; its docstring has them.

Wired through `.claude/runner-settings.json`, the settings file the local manager passes to a headless `claude -p` run
(`--settings`). The project's own `.claude/settings.json`, which interactive sessions read, does not carry it. The manager
puts the run kind and job id in `JF_RUN_KIND` and `JF_RUN_JOB`, and the CLI gives `CLAUDE_PROJECT_DIR` (required; the working directory is never
used instead of it. One use only: a check-email Write may name a scratch file relative to the project folder, and the hook then joins it to `CLAUDE_PROJECT_DIR` only when the payload's `cwd` is that same folder). For check-email the manager also puts what it computed BEFORE the run started: the statuses the job may move to
(`JF_RUN_STATUS_TARGETS`: screen and interview only; an empty value is legal and means none), the seeds of the Gmail search
(`JF_RUN_SEED_DOMAINS`, `JF_RUN_SEED_ADDRESSES`, `JF_RUN_SEED_RELAYS`, from `jf email-seeds`), the exact query built from them
(`JF_RUN_QUERY`), the job's company (`JF_RUN_COMPANY`: not empty, never the current employer) and a per-run counter file (`JF_RUN_COUNTER_FILE`, `JF_RUN_NONCE`).
A missing or invalid value denies every call of the run, and so does a seed of a class `jf email-seeds` never emits: a free-mail, mail-platform
or generic domain, the owner's own domain or mailbox, or a relay that is not exactly a mail platform's domain.

For find-jobs the "job" is the run id and the manager adds `JF_RUN_MODE`, for alerts `JF_RUN_QUERY` and for score `JF_RUN_TARGET`; a missing or malformed one denies every call.

A doctor run (the daily Gmail and Claude check) has the run id `<date>-doctor-<8 hex>` as its "job" and `JF_RUN_QUERY` set to `newer_than:1d`, which the hook checks itself (any other value
denies every call). It may make one Gmail search, `query` exactly that and `pageSize` exactly 1 and no other field (`includeTrash` only as false, which the connector may send by default), and read one file, `.claude/commands/jf-doctor.md` (an absolute path,
judged like a find run's files). It runs no Bash command, writes and edits no file, creates no draft and has no web. Its tool list offers `Read` only and has no `get_thread` or
`get_message`; those two are not wired to this hook, so the hook would refuse them too ("not one of the tools it judges") but the run's `--allowedTools` and `--disallowedTools` are the line.

An answer run (a drafted answer to one application question) has the job id as its "job" and `JF_RUN_ANSWER=<n>` (1 to 99, no leading zero; a missing or malformed value denies every call). Bash is exactly
`uv run jf answer-guard <job> <n>`. Read is one of nine exact files (the command file, `profile/fact-sheet.md`, the job's `jd.md`, `case.yaml`, `resume.md` and `cover.md`, and its own request, draft and claims
files), Write is one of the two draft files of this job and number, judged like a find run's files (symbolic links followed, project-relative only from the project folder), Edit and every other tool are refused.

A form-plan run (one application form; `form-plan` kind) has the job id as its "job" and `JF_RUN_FORM_PLAN=<n>` (1 to 99, no leading zero; a missing or malformed value denies every call). Bash is exactly
`uv run jf form-plan values <job> <n>` or `check <job> <n>`; Read is one of 31 exact files and Write one of 21, Edit and every other tool are refused. The file lists and the full rule are in the sibling
`scripts/hooks/runner_form_plan_guard.py`, loaded from this script's own folder.

An apply run (one application form filled in Chrome; `apply` kind) is the only one with browser tools; its rules are in the sibling `scripts/hooks/runner_apply_guard.py`.

Bash: a command is allowed only when it is printable ASCII, contains none of `; & | < > ` $ ( ) { } * ? [ ] ' " \\ ~ #`, and
matches, in full, one of the kind's patterns below. The permission rules in the run's allow list are the first layer; this is the
second, and it does not depend on how the CLI splits compound commands or expands globs and quotes. For check-email every field
of `jf add-message` and `jf add-contact` has one shape (a fixed channel and direction, a real date from 2000-01-01 through
tomorrow, a bare address, an id), the `--body-file` is one of ten numbered files in this job's `messages/` folder (resolved with
symbolic links followed), `--counterpart` and `--email` must be a seed address or an address on a seed domain (exact domain), the
contact is `--new-only` and its `--company` is this job's company, and `jf set-status` names one status from the runner's list.
Counted in the run's counter file: at most 3 contacts, 3 drafts, 1 status change and 8 `jf guard` commands per run. The slot is taken when
the hook ALLOWS the call, before the command runs: a call the hook refuses uses no slot, a call it allows uses one even if `jf` then refuses it.
For find-jobs only the mode's commands run (see the find guard).

`mcp__claude_ai_Gmail__search_threads`: the `query` must equal `JF_RUN_QUERY` exactly, with at most `pageSize` 20, no `pageToken` and no `includeTrash`. A check-email
run may leave the page size out; a find run (alerts mode only, with `JF_RUN_QUERY` verified as the LinkedIn alert query) must state one from 1 to 20.

`mcp__claude_ai_Gmail__create_draft`: exactly the fields `to` (one plain address that is a seed address or on a seed domain, never an
address of the current employer), `body`, `replyToMessageId` and optionally `subject`, which must start with `Re: `. The `body` must be the content of one of
`draft-1..3.txt` of this job. The hook then writes the subject line and the body it was given to a private 0600 copy in the runs folder (where the
counter file is; the model cannot write there), runs `jf guard --quiet-terms` on THAT copy (never on the model's file, so a swap of the file after
the comparison changes nothing) and deletes the copy. The guard run is stopped after 20 seconds, which is shorter than the hook entry's own timeout
(a hook the CLI times out is no decision at all), and a timeout or any failure to run it is a denial. The hook's own guard runs are counted too (6
per run), so `create_draft` is not a free yes-or-no oracle. The connector has no `threadId` input. This cannot prove that `to` is the sender of the
message replied to, or that `replyToMessageId` belongs to a matched thread; docs/decisions-pending.md records that.

`WebFetch`, `WebSearch`, `Read`, `Write`, `Edit`: only a find-jobs run may use the web (free, link and links modes), and only a find-jobs run's files are judged (path, fields and
types: `scripts/hooks/runner_find_guard.py`). A check-email run's Write must be one of its thirteen scratch files (ten `inbox-N.txt`, three `draft-N.txt` in this job's `messages/`),
by exact path judged like a find run's, and it edits no file; its Read is left to the permission rules. For a tailor run these file tools are left to the permission rules, once the
run's kind and project folder check out, as before the hook was wired to them; the web is refused to every run but a find run in free, link or links mode.

The hook JSON must be strict: a repeated key, `NaN` or `Infinity`, or any `run_in_background` or `dangerouslyDisableSandbox` key is
a denial. Anything it does not recognise (another tool, a missing field, bad JSON, a bug in this script) is a denial: it never
falls open.

Reads the hook JSON from stdin. Prints nothing to allow; prints a PreToolUse `deny` decision to refuse. Exit code is 0 either
way (the settings command adds `|| exit 2` so a crash of the interpreter blocks the call).
"""
from __future__ import annotations

import datetime
import fcntl
import importlib.util
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]


def _load(name: str, path: Path):
    """Load a standard-library-only module: the employer predicate, the host classes, the archetype folders (jobfinder/), the find-jobs rules (the sibling runner_find_guard.py); a hook that cannot load one crashes, which blocks the call (`|| exit 2`)."""
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


employer = _load("jf_employer", REPO / "jobfinder" / "employer.py")
EMPLOYER = employer.load(REPO / "profile" / "employer.json")  # unusable: load raises here, the hook crashes, every call of the run is blocked
EMPLOYER_MISSING = EMPLOYER is None and employer.required(REPO)  # absent while profile/owner.yaml wants one: a check-email run is refused (fail closed)
platforms = _load("jf_platforms", REPO / "jobfinder" / "platforms.py")
find_guard = _load("jf_runner_find_guard", HERE / "runner_find_guard.py")
form_plan_guard = _load("jf_runner_form_plan_guard", HERE / "runner_form_plan_guard.py")  # the form-plan run's numbers and file lists
apply_guard_rules = _load("jf_runner_apply_guard", HERE / "runner_apply_guard.py")  # the apply run's browser, file and command rules (not apply_guard.py, which the project settings wire)
_project_dir, _plain_text = find_guard.project_dir, find_guard.plain_text  # the two helpers both halves use

JOB_REF = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z0-9-]{1,120}")
# The folders under profile/resumes/archetypes (jobfinder/archetypes.py: real directories, plain names only), the list the manager builds the tailor run's allowlist from.
ARCHETYPES = _load("jf_archetypes", REPO / "jobfinder" / "archetypes.py").names(REPO)
METACHARACTERS = frozenset(";&|<>`$(){}\n\r\0*?[]'\"\\~#")
PRINTABLE_ASCII = re.compile(r"[ -~]+")
FORBIDDEN_KEYS = frozenset({"run_in_background", "dangerouslyDisableSandbox"})
DRAFT_TOOL = "mcp__claude_ai_Gmail__create_draft"
SEARCH_TOOL = "mcp__claude_ai_Gmail__search_threads"
WEB_TOOLS = ("WebFetch", "WebSearch")
FILE_TOOLS = ("Read", "Write", "Edit")
JUDGED_TOOLS = ("Bash", DRAFT_TOOL, SEARCH_TOOL, *WEB_TOOLS, *FILE_TOOLS)

# check-email. The runner repeats these numbers (local/lib/runner-config.ts, with a drift test).
MAX_MESSAGES = 10  # inbox-1.txt .. inbox-10.txt
MAX_DRAFTS = 3  # draft-1.txt .. draft-3.txt
MAX_CONTACTS = 3
MAX_STATUS_CHANGES = 1
MAX_SEARCH_PAGE = 20
EMAIL_SCRATCH_FILES = (  # the only files a check-email run writes, relative to the job folder; repeats EMAIL_SCRATCH_FILES in local/lib/runner-config.ts (drift test)
    *(f"messages/inbox-{n}.txt" for n in range(1, MAX_MESSAGES + 1)), *(f"messages/draft-{n}.txt" for n in range(1, MAX_DRAFTS + 1)),
)
EMAIL_STATUS_TARGETS = ("screen", "interview")  # what an email can justify and `jf set-status` can undo; offer and rejected are reported for the owner
CONTACT_KINDS = ("recruiter", "search-firm", "hiring-manager")
MAX_DRAFT_BODY = 20000
MAX_DRAFT_SUBJECT = 300
EARLIEST_MESSAGE_DATE = datetime.date(2000, 1, 1)
MAX_GUARD_CALLS = 8  # `jf guard` runs the model asks for: each answers yes or no per line, so the count is capped
MAX_DRAFT_GUARD_CALLS = 6  # guard runs this hook makes for create_draft calls (three drafts and a retry each)
COUNTER_LIMITS = {
    "create_draft": MAX_DRAFTS, "add_contact": MAX_CONTACTS, "set_status": MAX_STATUS_CHANGES, "guard": MAX_GUARD_CALLS, "draft_guard": MAX_DRAFT_GUARD_CALLS,
}
MAX_SEED_DOMAINS, MAX_SEED_ADDRESSES, MAX_SEED_RELAYS = 8, 12, 6  # jobfinder/email_seeds.py
GUARD_TIMEOUT_SECONDS = 20  # the hook entries in .claude/runner-settings.json time out later (HOOK_TIMEOUT_SECONDS there); a hook that times out FAILS OPEN, so this must be first
REQUIRED_SUBJECT_PREFIX = "Re: "

# doctor. The runner repeats these (local/lib/runner-config.ts, with a drift test in local/lib/runner-doctor.test.ts).
DOCTOR_RUN_ID = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}-doctor-[0-9a-f]{8}")  # <date>-doctor-<8 hex>; also a JOB_REF
DOCTOR_QUERY = "newer_than:1d"  # the one Gmail search a doctor run makes, one thread of the last day: it only shows whether the connector answers
DOCTOR_PAGE_SIZE = 1
DOCTOR_COMMAND_FILE = ".claude/commands/jf-doctor.md"  # the only file a doctor run reads
DOCTOR_SEARCH_FIELDS = frozenset({"query", "pageSize", "includeTrash"})  # includeTrash only as false (the check in _search_denial), like the other searches

# answer. The runner repeats these (local/lib/runner-config.ts, with a drift test in local/lib/runner-answer-config.test.ts).
ANSWER_NUMBER = re.compile(r"[1-9][0-9]?")  # JF_RUN_ANSWER: 1 to 99, no leading zero
ANSWER_COMMAND_FILE = ".claude/commands/jf-answer-headless.md"
ANSWER_JOB_READS = ("jd.md", "case.yaml", "resume.md", "cover.md")  # the job's own files an answer run may read, beside its three answer files

_LABEL = r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?"
DOMAIN_RE = re.compile(rf"(?:{_LABEL}\.)+[A-Za-z]{{2,24}}")
ADDRESS = rf"[A-Za-z0-9][A-Za-z0-9._+-]{{0,63}}@(?:{_LABEL}\.)+[A-Za-z]{{2,24}}"  # no `%`, `!` or other relay form
ADDRESS_RE = re.compile(ADDRESS)
ID = r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}"
ID_RE = re.compile(ID)
WORD = r"[A-Za-z][A-Za-z0-9.-]{0,39}"
WORDS = rf"{WORD}(?: {WORD}){{0,3}}"
DATE = r"[0-9]{4}-[0-9]{2}-[0-9]{2}"
NONCE_RE = re.compile(r"[0-9a-f]{32}")


def _has_project_dir(env) -> bool:
    value = env.get("CLAUDE_PROJECT_DIR")
    return isinstance(value, str) and os.path.isabs(value) and os.path.isdir(value)


def _scratch_problem(relative: str, job: str, env) -> str | None:
    """Why this scratch file is refused, or None: the real path of its folder and of the file must stay inside this job's folder."""
    job_folder = os.path.realpath(os.path.join(_project_dir(env), "tracker", "jobs", job))
    resolved = os.path.realpath(os.path.join(_project_dir(env), relative))
    if os.path.commonpath([job_folder, resolved]) != job_folder or resolved == job_folder:
        return f"{relative} resolves outside tracker/jobs/{job}/"
    return None


def _status_targets(env) -> tuple[str, ...] | None:
    """The runner's list (empty when no status can be set from the job's status), or None when the variable is missing or any entry is
    not one of the statuses an email can justify."""
    raw = env.get("JF_RUN_STATUS_TARGETS")
    if not isinstance(raw, str):
        return None
    parts = tuple(raw.split(",")) if raw else ()
    return parts if all(part in EMAIL_STATUS_TARGETS for part in parts) and len(set(parts)) == len(parts) else None


class Context:
    """What the manager fixed before the run started (seeds, query, company, counters). Built only from a complete, well-formed environment."""

    def __init__(self, domains, addresses, relays, query, company, counter_file, nonce, owner_mailboxes=frozenset()):
        self.domains, self.addresses, self.relays = domains, addresses, relays
        self.query, self.company, self.counter_file, self.nonce = query, company, counter_file, nonce
        self.owner_mailboxes = owner_mailboxes

    def contact_address_allowed(self, address: str) -> bool:
        """A seed address, or an address on a seed domain (exact domain). Never a relay, never the current employer, never the owner's own mailbox."""
        lowered = address.lower()
        if employer.is_employer_address(lowered, EMPLOYER) or platforms.mailbox_key(lowered) in self.owner_mailboxes:
            return False
        return lowered in self.addresses or lowered.rsplit("@", 1)[1] in self.domains

    def counterpart_allowed(self, address: str) -> bool:
        return self.contact_address_allowed(address) or (not employer.is_employer_address(address, EMPLOYER) and address.lower() in self.relays)


def _list(env, name: str, pattern, limit: int, *, domains: bool = False):
    raw = env.get(name)
    if not isinstance(raw, str):
        return None  # a missing variable is not an empty list
    items = raw.split(",") if raw else []
    if len(items) > limit or any(not pattern.fullmatch(item) or item != item.lower() for item in items) or len(set(items)) != len(items):
        return None
    if any(employer.is_employer_domain(item if domains else item.rsplit("@", 1)[1], EMPLOYER) for item in items):
        return None
    return tuple(items)


def _seed_class_problem(domains, addresses, relays, owner_domains, owner_mailboxes) -> bool:
    """True when a seed is of a class `jf email-seeds` never emits: a whole free-mail, mail-platform, generic or owner domain, the owner's own mailbox,
    or a relay that is not exactly a mail platform's domain. The manager builds the lists, but the hook does not trust the class they claim."""
    if any(platforms.is_platform(d) or (platforms.registrable(d) or d) in owner_domains for d in domains):
        return True
    if any(platforms.mailbox_key(a) in owner_mailboxes or (platforms.registrable(a.rsplit("@", 1)[1]) or "") in owner_domains for a in addresses):
        return True
    return any(not platforms.is_relay_domain(r.rsplit("@", 1)[1]) for r in relays)


def _expected_query(domains, addresses, relays) -> str:
    """The same text jobfinder.email_seeds.build_query makes (a drift test compares them)."""
    terms = [t for d in domains for t in (f"from:{d}", f"to:{d}")]
    terms += [t for a in addresses for t in (f"from:{a}", f"to:{a}")]
    terms += [f"from:{r}" for r in relays]
    return f"({' OR '.join(terms)})" if terms else ""


def _context(env) -> Context | None:
    """None unless every value the manager sets for a check-email run is present and well formed."""
    domains = _list(env, "JF_RUN_SEED_DOMAINS", DOMAIN_RE, MAX_SEED_DOMAINS, domains=True)
    addresses = _list(env, "JF_RUN_SEED_ADDRESSES", ADDRESS_RE, MAX_SEED_ADDRESSES)
    relays = _list(env, "JF_RUN_SEED_RELAYS", ADDRESS_RE, MAX_SEED_RELAYS)
    if domains is None or addresses is None or relays is None or not (domains or addresses or relays) or _status_targets(env) is None:
        return None
    query, company, nonce, counter_file = (env.get(name) for name in ("JF_RUN_QUERY", "JF_RUN_COMPANY", "JF_RUN_NONCE", "JF_RUN_COUNTER_FILE"))
    if not all(isinstance(value, str) for value in (query, company, nonce, counter_file)):
        return None
    if query != _expected_query(domains, addresses, relays):
        return None
    if company.strip() == "" or not PRINTABLE_ASCII.fullmatch(company) or len(company) > 120 or employer.mentions_employer(company, EMPLOYER):
        return None
    if not NONCE_RE.fullmatch(nonce) or not os.path.isabs(counter_file) or os.path.basename(counter_file) != f"counters-{nonce}.json":
        return None
    root = Path(_project_dir(env))
    owner_mailboxes = platforms.owner_addresses(root)
    owner_domains = platforms.owner_domains(root, env, owner_mailboxes)
    if _seed_class_problem(domains, addresses, relays, owner_domains, owner_mailboxes):
        return None
    return Context(frozenset(domains), frozenset(addresses), frozenset(relays), query, company, counter_file, nonce, owner_mailboxes)


def _take_slot(context: Context, name: str) -> str | None:
    """Count one use of a limited action in the run's counter file (created 0600 by the manager, outside the run's write scope); a reason when over the limit."""
    limit = COUNTER_LIMITS[name]
    try:
        fd = os.open(context.counter_file, os.O_RDWR | os.O_NOFOLLOW)
    except OSError:
        return "the run's counter file is missing"
    with os.fdopen(fd, "r+") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        try:
            data = json.loads(handle.read())
        except ValueError:
            return "the run's counter file is not valid"
        used = data.get(name) if isinstance(data, dict) else None
        if not isinstance(data, dict) or data.get("nonce") != context.nonce or not isinstance(used, int) or isinstance(used, bool) or used < 0:
            return "the run's counter file is not this run's"
        if data[name] >= limit:
            return f"this run has used all {limit} allowed {name.replace('_', ' ')} call(s)"
        data[name] += 1
        handle.seek(0)
        handle.truncate()
        handle.write(json.dumps(data))
        handle.flush()
        os.fsync(handle.fileno())
    return None


def _email_patterns(job: str, env) -> list[str]:
    job_part = re.escape(job)
    folder = re.escape(f"tracker/jobs/{job}/messages")
    inbox = rf"{folder}/inbox-(?:10|[1-9])\.txt"
    draft = rf"{folder}/draft-[1-3]\.txt"
    patterns = [
        rf"uv run jf email-seeds {job_part}",
        rf"uv run jf add-message {job_part} --direction in --channel email --date {DATE} --counterpart {ADDRESS} --subject-first-line"
        rf" --body-file {inbox} --gmail-id {ID} --thread-id {ID}",
        rf"uv run jf guard --quiet-terms {draft}",  # counted: "guard" in the run's counter file
        rf"uv run jf add-contact --new-only --name {WORDS} --kind (?:{'|'.join(map(re.escape, CONTACT_KINDS))}) --company {WORDS} --email {ADDRESS} --job {job_part}",
    ]
    patterns += [rf"uv run jf set-status {job_part} {re.escape(target)}" for target in _status_targets(env) or ()]
    return patterns


def _patterns(kind: str, job: str, env) -> list[str]:
    """Regular expressions (matched in full) for the commands a run of this kind may issue."""
    common = [r"uv run jf validate", r"uv run jf index"]
    if kind == "tailor":
        job_part = re.escape(job)
        return [
            rf"uv run jf tailor-guard {job_part}",
            rf"uv run jf update {job_part} --field resume_version=(?:{'|'.join(map(re.escape, ARCHETYPES))})",
            *common,
        ]
    if kind == "check-email":
        return [*_email_patterns(job, env), *common]
    if kind == "answer":
        return [rf"uv run jf answer-guard {re.escape(job)} {_answer_number(env)}"]  # the one command, for this run's own job and number; no validate, no index
    if kind == "form-plan":
        # exactly `values` and `check` for this run's own job and number; `request`, `status`, `edit`, `resolve` and `clear` are the manager's, and no validate, no index
        return [rf"uv run jf form-plan {sub} {re.escape(job)} {form_plan_guard.number(env)}" for sub in form_plan_guard.FORM_PLAN_SUBCOMMANDS]
    if kind == "apply":
        return apply_guard_rules.patterns(job, env)
    return []  # doctor: no shell command at all (its tool list does not offer Bash; this is the second layer)


def _today(env) -> datetime.date:
    try:
        return datetime.date.fromisoformat(env.get("JF_TODAY", ""))
    except ValueError:
        return datetime.date.today()


def _message_problem(command: str, context: Context, env) -> str | None:
    date = re.search(rf" --date ({DATE}) ", command)
    try:
        on = datetime.date.fromisoformat(date.group(1) if date else "")
    except ValueError:
        return "the --date is not a real date"
    if not EARLIEST_MESSAGE_DATE <= on <= _today(env) + datetime.timedelta(days=1):
        return "the --date is outside 2000-01-01 through tomorrow"
    counterpart = re.search(r" --counterpart (\S+) ", command)
    if counterpart is None or not context.counterpart_allowed(counterpart.group(1)):
        return "the --counterpart is not an address or domain this run's search was built from (or it is an address of the current employer)"
    return None


def _contact_problem(command: str, context: Context) -> str | None:
    email = re.search(r" --email (\S+) ", command)
    if email is None or not context.contact_address_allowed(email.group(1)):
        return "the contact's --email is not an address or domain this run's search was built from (or it is an address of the current employer)"
    company = re.search(rf" --company ({WORDS}) --email ", command)
    if company is None or employer.mentions_employer(company.group(1), EMPLOYER):
        return "the contact's --company names the current employer"
    if " ".join(company.group(1).split()).lower() != " ".join(context.company.split()).lower():
        return "the contact's --company is not this job's company"
    return None


def _email_command_problem(command: str, job: str, context: Context, env) -> str | None:
    """Checks a pattern cannot make: dates, who the people are, scratch files that stay in the job folder, and the per-run limits."""
    action = None
    if command.startswith("uv run jf add-message "):
        if problem := _message_problem(command, context, env):
            return problem
    elif command.startswith("uv run jf add-contact "):
        if problem := _contact_problem(command, context):
            return problem
        action = "add_contact"
    elif command.startswith("uv run jf set-status "):
        action = "set_status"
    elif command.startswith("uv run jf guard "):
        action = "guard"
    scratch = re.search(rf"(tracker/jobs/{re.escape(job)}/messages/(?:inbox|draft)-[0-9]+\.txt)", command)
    if scratch and (problem := _scratch_problem(scratch.group(1), job, env)):
        return problem
    return _take_slot(context, action) if action else None


def _has_forbidden_key(node) -> bool:
    if isinstance(node, dict):
        return any(key in FORBIDDEN_KEYS or _has_forbidden_key(value) for key, value in node.items())
    if isinstance(node, list):
        return any(_has_forbidden_key(item) for item in node)
    return False


def _answer_number(env) -> str | None:
    """The run's answer number from `JF_RUN_ANSWER` (1 to 99, written plainly), or None."""
    raw = env.get("JF_RUN_ANSWER")
    return raw if isinstance(raw, str) and ANSWER_NUMBER.fullmatch(raw) else None


def _run_identity(env) -> tuple[str, str] | None:
    kind, job = env.get("JF_RUN_KIND", ""), env.get("JF_RUN_JOB", "")
    if not isinstance(kind, str) or not isinstance(job, str) or not JOB_REF.fullmatch(job):
        return None
    if kind in ("tailor", "check-email"):
        return (kind, job)
    if kind == "answer":
        return (kind, job) if _answer_number(env) else None
    if kind == "form-plan":
        return (kind, job) if form_plan_guard.number(env) else None
    if kind == "apply":
        return (kind, job) if apply_guard_rules.number(env) else None
    if kind == "find-jobs" and find_guard.FIND_RUN_ID.fullmatch(job):
        return (kind, job)
    return (kind, job) if kind == "doctor" and DOCTOR_RUN_ID.fullmatch(job) else None


def _bash_denial(payload, env, identity, context, find) -> str | None:
    tool_input = payload.get("tool_input")
    command = tool_input.get("command") if isinstance(tool_input, dict) else None
    if not isinstance(command, str) or command == "":
        return "runner_bash_guard: the Bash call has no command text"
    kind, job = identity
    if not PRINTABLE_ASCII.fullmatch(command) or any(char in METACHARACTERS for char in command):
        return "runner_bash_guard: a shell command in a headless run is printable ASCII without ; & | < > ` $ ( ) { } * ? [ ] ' \" \\ ~ # or a line break"
    patterns = find_guard.patterns(find) if find else _patterns(kind, job, env)
    if not any(re.fullmatch(pattern, command) for pattern in patterns):
        return "runner_bash_guard: this command is not one of the commands this run may run"
    if kind == "check-email" and (problem := _email_command_problem(command, job, context, env)):
        return f"runner_bash_guard: {problem}"
    if find and (problem := find_guard.command_problem(command, find, env)):
        return f"runner_bash_guard: {problem}"
    return None


def _guard_text(subject: str | None, body: str) -> str:
    """What the guard reads: the subject line (when there is one), a blank line, the body. The subject goes out in the mail, so it is checked like the text."""
    return body if subject is None else f"{subject}\n\n{body}"


def _run_guard(text: str, env, context: Context) -> str | None:
    """`jf guard --quiet-terms` on a private copy of `text`, fixed argv, no shell; None when clean, else why not. The output is never passed on.

    The copy is a 0600 file in the run's runs folder (where the manager keeps the counter file; the model cannot write there), made from the
    exact text that will go to Gmail and deleted afterwards. The model's own draft file is never what the guard reads, so a swap of that file
    between the comparison and the guard changes nothing. A timeout or any failure to run is a refusal."""
    folder = os.path.dirname(context.counter_file)
    try:
        fd, copy = tempfile.mkstemp(prefix=f"guard-{context.nonce}-", suffix=".txt", dir=folder)
    except OSError:
        return "the draft guard could not be run"
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as handle:
            handle.write(text)
        argv = ["uv", "run", "--frozen", "--offline", "--quiet", "--project", str(REPO), "jf", "--root", _project_dir(env), "guard", "--quiet-terms", copy]
        child_env = {"PATH": env.get("PATH") or os.environ.get("PATH", os.defpath), "HOME": env.get("HOME") or os.environ.get("HOME", "")}
        try:
            done = subprocess.run(argv, capture_output=True, text=True, timeout=GUARD_TIMEOUT_SECONDS, check=False, env=child_env, cwd=str(REPO))
        except (OSError, subprocess.SubprocessError):  # TimeoutExpired is a SubprocessError
            return "the draft guard could not be run"
        if done.returncode == 0:
            return None
        return "the draft guard found a problem in the draft" if done.returncode == 1 else "the draft guard could not be run"
    except OSError:
        return "the draft guard could not be run"
    finally:
        try:
            os.unlink(copy)
        except OSError:
            pass


def _draft_file_for(body: str, job: str, env) -> str | None:
    """The relative path of the draft file whose content is this body (a trailing line break aside), or None. Each file is read once, as bytes."""
    wanted = body.rstrip("\r\n")
    for n in range(1, MAX_DRAFTS + 1):
        relative = f"tracker/jobs/{job}/messages/draft-{n}.txt"
        if _scratch_problem(relative, job, env):
            continue
        try:
            with open(os.path.join(_project_dir(env), relative), "rb") as handle:
                content = handle.read(MAX_DRAFT_BODY * 4 + 1).decode("utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        if content.rstrip("\r\n") == wanted:
            return relative
    return None


def _draft_denial(payload, env, identity, context) -> str | None:
    if identity[0] != "check-email":
        return "runner_bash_guard: only a check-email run may create a Gmail draft"
    tool_input = payload.get("tool_input")
    if not isinstance(tool_input, dict):
        return "runner_bash_guard: the draft call has no input object"
    unknown = sorted(set(tool_input) - {"to", "subject", "body", "replyToMessageId"})
    if unknown:
        return f"runner_bash_guard: a draft may carry only to, subject, body and replyToMessageId, not {', '.join(map(str, unknown))}"
    reply_to = tool_input.get("replyToMessageId")
    if not isinstance(reply_to, str) or not ID_RE.fullmatch(reply_to):
        return "runner_bash_guard: a draft must be a reply: replyToMessageId must be the id of the message answered"
    to = tool_input.get("to")
    if not isinstance(to, list) or len(to) != 1 or not isinstance(to[0], str) or not ADDRESS_RE.fullmatch(to[0]):
        return "runner_bash_guard: a draft goes to exactly one plain address"
    if employer.is_employer_address(to[0], EMPLOYER):
        return "runner_bash_guard: no draft to an address of the current employer (profile/employer.json)"
    if not context.contact_address_allowed(to[0]):
        return "runner_bash_guard: a draft goes only to an address, or an address on a domain, that this run's search was built from"
    body = tool_input.get("body")
    if not _plain_text(body, MAX_DRAFT_BODY, allow_newlines=True):
        return "runner_bash_guard: a draft needs a plain-text body of at most 20000 characters"
    subject = tool_input.get("subject")
    if "subject" in tool_input and (not _plain_text(subject, MAX_DRAFT_SUBJECT, allow_newlines=False) or not subject.startswith(REQUIRED_SUBJECT_PREFIX)):
        return f"runner_bash_guard: a draft is a reply: the subject, when there is one, is one line of at most 300 characters that starts with '{REQUIRED_SUBJECT_PREFIX}'"
    if _draft_file_for(body, identity[1], env) is None:
        return "runner_bash_guard: the draft body must be the content of one of this job's draft-1..3.txt files, written before the guard was run"
    if problem := _take_slot(context, "draft_guard"):
        return f"runner_bash_guard: {problem}"
    if problem := _run_guard(_guard_text(subject if "subject" in tool_input else None, body), env, context):
        return f"runner_bash_guard: {problem}"
    if problem := _take_slot(context, "create_draft"):
        return f"runner_bash_guard: {problem}"
    return None


def _search_denial(payload, expected_query: str, *, page_size_required: bool, exact_page_size: int | None = None, fields=frozenset({"query", "pageSize", "includeTrash"})) -> str | None:
    """`exact_page_size` (the doctor run) pins the page size to one value and makes it required; `fields` is the most a search may carry."""
    tool_input = payload.get("tool_input")
    if not isinstance(tool_input, dict):
        return "runner_bash_guard: the search call has no input object"
    unknown = sorted(set(tool_input) - fields)
    if unknown:
        return f"runner_bash_guard: a search may carry only query and pageSize, not {', '.join(map(str, unknown))}"
    if tool_input.get("query") != expected_query:
        return "runner_bash_guard: the search query must be exactly the one the local manager built for this run"
    if "includeTrash" in tool_input and tool_input["includeTrash"] is not False:
        return "runner_bash_guard: a search may not include the trash"
    size = tool_input.get("pageSize")
    if exact_page_size is not None:
        if not isinstance(size, int) or isinstance(size, bool) or size != exact_page_size:
            return f"runner_bash_guard: the search page size must be stated and is {exact_page_size}"
        return None
    if ("pageSize" in tool_input or page_size_required) and (not isinstance(size, int) or isinstance(size, bool) or not 1 <= size <= MAX_SEARCH_PAGE):
        return f"runner_bash_guard: the search page size{' must be stated and' if page_size_required else ''} is from 1 to {MAX_SEARCH_PAGE}"
    return None


def _doctor_file_denial(tool: str, payload, env) -> str | None:
    """A doctor run reads its command file and nothing else; it writes and edits no file."""
    if tool != "Read":
        return f"runner_bash_guard: a doctor run {tool.lower()}s no file"
    problem = find_guard.exact_file_problem("Read", payload.get("tool_input"), [DOCTOR_COMMAND_FILE], [], env, "a doctor run", "its command file")
    return f"runner_bash_guard: {problem}" if problem else None


def _against_project(payload, env):
    """The command names its scratch files relative to the project folder, and the CLI opens a relative path against ITS working directory. So a relative `file_path` in
    normal form (no `~`, `..`, `.`, repeated or trailing slash) is joined to the project folder here only when the hook payload's `cwd` is that folder (compared by real path);
    a missing, non-string, relative or different `cwd`, like any other relative spelling, leaves the path as it is and it is refused. An absolute path never needs `cwd`."""
    tool_input = payload.get("tool_input")
    if not isinstance(tool_input, dict):
        return tool_input
    raw = tool_input.get("file_path")
    if not isinstance(raw, str) or raw == "" or os.path.isabs(raw) or raw != os.path.normpath(raw) or raw.startswith(("~", "..")):
        return tool_input
    cwd = payload.get("cwd")
    project = find_guard.project_dir(env)
    if not isinstance(cwd, str) or not os.path.isabs(cwd) or not cwd.isprintable() or os.path.realpath(cwd) != project:
        return tool_input
    return {**tool_input, "file_path": os.path.join(project, raw)}


def _email_write_denial(tool: str, payload, job: str, env) -> str | None:
    """A check-email run writes whole scratch files by exact path (ten inbox, three draft files of this job) and edits none; the `Edit(//...)` allows are the first layer, this the second."""
    if tool == "Edit":
        return "runner_bash_guard: a check-email run edits no file; it writes whole scratch files"
    writes = [f"tracker/jobs/{job}/{name}" for name in EMAIL_SCRATCH_FILES]
    problem = find_guard.exact_file_problem("Write", _against_project(payload, env), [], writes, env, "a check-email run", "its numbered scratch files")
    return f"runner_bash_guard: {problem}" if problem else None


def _answer_denial(tool: str, payload, env, identity) -> str | None:
    """Bash is the one guard command, Read is nine exact files, Write is two draft files (links followed, as for a find run), Edit and every other tool are refused."""
    if tool == "Bash":
        return _bash_denial(payload, env, identity, None, None)
    if tool not in ("Read", "Write"):
        return "runner_bash_guard: an answer run edits no file and uses only Read, Write and its one guard command"
    folder, n = f"tracker/jobs/{identity[1]}", _answer_number(env)
    writes = [f"{folder}/answers/draft-{n}.md", f"{folder}/answers/draft-{n}.claims.yaml"]
    reads = [ANSWER_COMMAND_FILE, "profile/fact-sheet.md", *(f"{folder}/{name}" for name in ANSWER_JOB_READS), f"{folder}/answers/request-{n}.json", *writes]
    problem = find_guard.exact_file_problem(tool, payload.get("tool_input") if tool == "Read" else _against_project(payload, env), reads, writes, env, "an answer run", "its named files")
    return f"runner_bash_guard: {problem}" if problem else None


def _form_plan_denial(tool: str, payload, env, identity) -> str | None:
    """Bash is the two commands; the file rules (Read 31 files, Write 21, no Edit) are in the sibling runner_form_plan_guard.py."""
    if tool == "Bash":
        return _bash_denial(payload, env, identity, None, None)
    problem = form_plan_guard.file_denial(tool, payload.get("tool_input") if tool == "Read" else _against_project(payload, env), env, identity[1], find_guard)
    return f"runner_bash_guard: {problem}" if problem else None


def _apply_denial(tool: str, payload, env, identity) -> str | None:
    """Bash is the three commands; the browser and file rules are in the sibling runner_apply_guard.py."""
    if tool == "Bash":
        return _bash_denial(payload, env, identity, None, None)
    if _is_chrome(tool):
        problem = apply_guard_rules.chrome_denial(tool, payload.get("tool_input"), env, identity[1], time.time(), platforms.is_linkedin_host)
    else:
        problem = apply_guard_rules.file_denial(tool, payload.get("tool_input") if tool == "Read" else _against_project(payload, env), env, identity[1], find_guard)
    return f"runner_bash_guard: {problem}" if problem else None


def _is_chrome(tool) -> bool:
    return isinstance(tool, str) and tool.startswith(apply_guard_rules.CHROME_PREFIX)


def denial(payload, env) -> str | None:
    """The reason to refuse this tool call, or None to let the permission rules decide."""
    if not isinstance(payload, dict):
        return "runner_bash_guard: this hook only judges Bash, Gmail search and draft, web, browser and file calls, and this is not a well-formed one"
    if _has_forbidden_key(payload):
        return "runner_bash_guard: a headless call may not set run_in_background or dangerouslyDisableSandbox"
    tool = payload.get("tool_name")
    if tool not in JUDGED_TOOLS and not _is_chrome(tool):
        return "runner_bash_guard: this hook only judges Bash, Gmail search and draft, web, browser and file calls, and this is not one of them"
    identity = _run_identity(env)
    if identity is None:
        return "runner_bash_guard: this run has no valid kind and job, so no call is allowed"
    if not _has_project_dir(env):
        return "runner_bash_guard: this run has no usable CLAUDE_PROJECT_DIR, so no call is allowed"
    kind = identity[0]
    if kind == "apply":
        return _apply_denial(tool, payload, env, identity)
    if _is_chrome(tool):
        return "runner_bash_guard: only an apply run uses the browser"
    if kind == "doctor" and env.get("JF_RUN_QUERY") != DOCTOR_QUERY:
        return "runner_bash_guard: this run has no valid query from the local manager, so no call is allowed"  # the hook does not take the manager's word for what the query is
    if kind == "answer":
        return _answer_denial(tool, payload, env, identity)
    if kind == "form-plan":
        return _form_plan_denial(tool, payload, env, identity)  # before the file-tool shortcut below, which would leave a tailor-like kind to its permission rules alone
    if tool in ("Write", "Edit") and kind == "check-email":
        return _email_write_denial(tool, payload, identity[1], env)
    if tool in FILE_TOOLS and kind not in ("find-jobs", "doctor"):
        return None  # a tailor run's files (and a check-email run's reads) are governed by its permission rules alone, as before this hook was wired to them
    find = find_guard.find_context(env) if kind == "find-jobs" else None
    if kind == "find-jobs" and find is None:
        return "runner_bash_guard: this run has no valid mode and settings from the local manager, so no call is allowed"
    context = _context(env) if kind == "check-email" else None
    if kind == "check-email" and (context is None or EMPLOYER_MISSING):
        return "runner_bash_guard: this run has no complete seed, query and counter settings from the local manager, or profile/employer.json (the current-employer block) is missing, so no call is allowed"
    if tool == "Bash":
        return _bash_denial(payload, env, identity, context, find)
    if tool == DRAFT_TOOL:
        return _draft_denial(payload, env, identity, context)
    if tool in WEB_TOOLS:
        return find_guard.web_denial(tool, payload, find)
    if tool in FILE_TOOLS:
        return _doctor_file_denial(tool, payload, env) if kind == "doctor" else find_guard.file_denial(tool, payload, find, env)
    if kind == "doctor":
        return _search_denial(payload, DOCTOR_QUERY, page_size_required=True, exact_page_size=DOCTOR_PAGE_SIZE, fields=DOCTOR_SEARCH_FIELDS)
    if context is not None:
        return _search_denial(payload, context.query, page_size_required=False)
    if find is not None and find.mode == "alerts":
        return _search_denial(payload, find.query, page_size_required=True)
    return "runner_bash_guard: only a check-email run, or a find run in alerts mode, may search Gmail"


def _strict_object(pairs):
    keys = [key for key, _ in pairs]
    if len(keys) != len(set(keys)):
        raise ValueError("duplicate key")
    return dict(pairs)


def _refuse_constant(name):
    raise ValueError(f"{name} is not allowed")


def decide(stdin_text: str, env) -> str | None:
    """Judge raw stdin; any failure, including a bug here, is a denial."""
    try:
        payload = json.loads(stdin_text, object_pairs_hook=_strict_object, parse_constant=_refuse_constant)
    except (ValueError, RecursionError):
        return "runner_bash_guard: stdin is not strict JSON (invalid, a repeated key, or NaN or Infinity)"
    try:
        return denial(payload, env)
    except Exception as exc:  # a safety hook must never fall open on its own bug
        return f"runner_bash_guard: failed while inspecting this call ({type(exc).__name__}); denied"


def main() -> int:
    try:
        text = sys.stdin.read()
    except (OSError, UnicodeDecodeError):
        text = ""
    reason = decide(text, os.environ)
    if reason:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": reason}}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
