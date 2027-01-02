"""Schema checks for tracker files. Every function returns a list of human-readable errors.

Application records: the full-record checks key off the job's `applied_on` date (see APPLY_RECORD_REQUIRED_FROM),
which `jf apply-record --date` can set. Known limit: an owner who passes a backdated --date can place a job
before the cutoff and so skip the full-record checks; nothing in the tracker can tell a backdated date from a
real one. A fields.yaml that exists is validated whatever the date.
"""
from __future__ import annotations

import json
import os
import subprocess
from contextlib import contextmanager
from datetime import date
from pathlib import Path

import yaml

from . import frontmatter, history, ignored
from .frontmatter import SKIPPABLE, FrontmatterError, one_line
from .model import (
    APPLY_METHODS,
    APPLY_URL_SOURCES,
    ATS_VENDORS,
    CHANNELS,
    COMP_FLAGS,
    CONTACT_KINDS,
    DIRECTIONS,
    QUEUE_STATUSES,
    REMOTE_VALUES,
    SCORE_BANDS,
    SOURCES,
    STATUS_VALUES,
)

JOB_REQUIRED = ("id", "company", "title", "urls", "source_ids", "sources", "remote", "found", "status", "comp_flag", "updated")
JOB_NON_EMPTY_LISTS = ("urls", "source_ids", "sources")
JOB_STR_LISTS = ("urls", "source_ids", "sources", "contacts", "score_reasons")
JOB_TEXT = ("next_action", "title", "company", "location", "comp_posted")
JOB_DATES = ("found", "updated", "applied_on", "next_action_due")
SCORE_MIN, SCORE_MAX = 0, 100

# Applications confirmed on or after this date must carry the full record. The five 2026-10-19 records predate
# fields.yaml, so they keep the lighter check (resume PDF and jd.md).
APPLY_RECORD_REQUIRED_FROM = date(2026, 10, 20)
RESUME_PDF_GLOB = "*-Resume-*.pdf"
COVER_TXT_GLOB = "*-Cover-Letter-*.txt"
FIELDS_FILE = "fields.yaml"
RECORD_CHANNEL = "ats-form"
# Files of an application record (AGENTS.md "Application record", rule 1); the resume PDF and fields.yaml are
# checked separately. The cover .txt is required unless fields.yaml says cover_letter: none.
RECORD_FILES = ("jd.md", "cover.md", "resume.md", "resume.html", "claims.md")
COVER_MODES = ("file", "pasted", "none")
FIELD_TYPES = ("text", "select", "react-select", "typeahead", "checkbox", "radio", "file", "date", "textarea")
FIELD_SOURCES = ("bank", "user", "generated", "assumed")
FIELDS_REQUIRED = ("ats", "form_url", "cover_letter")


def _missing(meta: dict, keys: tuple[str, ...]) -> list[str]:
    return [f"missing {k}" for k in keys if meta.get(k) in (None, "")]


def _enum(meta: dict, key: str, allowed: tuple[str, ...], optional: bool = False) -> list[str]:
    value = meta.get(key)
    if value is None and optional:
        return []
    if value not in allowed:
        return [f"{key} must be one of {', '.join(allowed)} (got {value!r})"]
    return []


def _dates(meta: dict, keys: tuple[str, ...]) -> list[str]:
    return [
        f"{k} must be a date written YYYY-MM-DD (got {meta[k]!r})"
        for k in keys
        if meta.get(k) is not None and not isinstance(meta[k], date)
    ]


def validate_job(meta: dict) -> list[str]:
    errors = _missing(meta, JOB_REQUIRED)
    for key in JOB_NON_EMPTY_LISTS:
        if key in meta and (not isinstance(meta[key], list) or not meta[key]):
            errors.append(f"{key} must be a non-empty list")
    for key in JOB_STR_LISTS:
        value = meta.get(key)
        if value is not None and (not isinstance(value, list) or not all(isinstance(v, str) for v in value)):
            errors.append(f"{key} must be a list of text entries (got {value!r})")
    errors += _enum(meta, "status", STATUS_VALUES)
    errors += _enum(meta, "remote", REMOTE_VALUES)
    errors += _enum(meta, "comp_flag", COMP_FLAGS)
    errors += _enum(meta, "apply_method", APPLY_METHODS, optional=True)
    errors += _enum(meta, "ats", ATS_VENDORS, optional=True)
    errors += _enum(meta, "score_band", SCORE_BANDS, optional=True)
    sources = meta.get("sources") if isinstance(meta.get("sources"), list) else []
    for source in sources:
        if source not in SOURCES:
            errors.append(f"sources entry must be one of {', '.join(SOURCES)} (got {source!r})")
    score = meta.get("score")
    if score is not None and not (isinstance(score, int) and SCORE_MIN <= score <= SCORE_MAX):
        errors.append(f"score must be an integer {SCORE_MIN}-{SCORE_MAX} (got {score!r})")
    errors += _dates(meta, JOB_DATES)
    apply_url = meta.get("apply_url")
    if apply_url is not None and not _clean_http_url(apply_url):
        errors.append(f"apply_url {_BAD_LINK}")
    errors += _enum(meta, "apply_url_source", APPLY_URL_SOURCES, optional=True)
    if meta.get("apply_url_source") is not None and apply_url is None:
        errors.append("apply_url_source is set but apply_url is empty")
    suggested = meta.get("apply_url_suggested")
    if suggested is not None and not _clean_http_url(suggested):
        errors.append(f"apply_url_suggested {_BAD_LINK}")
    errors += [
        f"{k} must be text (got {meta[k]!r})"
        for k in JOB_TEXT
        if meta.get(k) is not None and not isinstance(meta[k], str)
    ]
    errors += history.validate_history(meta.get("history"))
    return errors


def validate_contact(meta: dict) -> list[str]:
    errors = _missing(meta, ("name", "kind"))
    errors += _enum(meta, "kind", CONTACT_KINDS)
    errors += _enum(meta, "channel", CHANNELS, optional=True)
    errors += _dates(meta, ("last_touch", "next_action_due"))
    return errors


def validate_message(meta: dict) -> list[str]:
    errors = _missing(meta, ("direction", "channel", "date", "job"))
    errors += _enum(meta, "direction", DIRECTIONS)
    errors += _enum(meta, "channel", CHANNELS)
    errors += _dates(meta, ("date",))
    return errors


def has_value(value) -> bool:
    """False for None, blank text and an empty list; True for everything else (including False and 0)."""
    if value is None:
        return False
    if isinstance(value, str):
        return bool(value.strip())
    return value != []


def _value_type_ok(value) -> bool:
    scalar = (str, bool, int, float)
    if value is None or isinstance(value, scalar):
        return True
    return isinstance(value, list) and all(isinstance(v, scalar) for v in value)


def _row_errors(row) -> list[str]:
    if not isinstance(row, dict):
        return [f"must be a mapping (got {row!r})"]
    errors = []
    label, value = row.get("label"), row.get("value")
    if not isinstance(label, str) or not label.strip():
        errors.append("label must be non-empty text")
    errors += _enum(row, "type", FIELD_TYPES)
    errors += _enum(row, "source", FIELD_SOURCES)
    if row.get("canonical_key") is not None and not isinstance(row["canonical_key"], str):
        errors.append("canonical_key must be text")
    if not _value_type_ok(value):
        errors.append("value must be text, a number, true/false or a list of those")
    for flag in ("read_back", "guarded"):
        if flag in row and not isinstance(row[flag], bool):
            errors.append(f"{flag} must be true or false (got {row[flag]!r})")
    if not isinstance(row.get("read_back"), bool):
        errors.append("read_back must be true or false (required)")
    source = row.get("source")
    if source == "user" and not has_value(value):
        errors.append("source user needs a value")
    if source == "assumed" and row.get("read_back") is not False:
        errors.append("assumed row must have read_back false")
    if row.get("read_back") is True and not has_value(value):
        errors.append("read_back true needs a value")
    if source == "generated" and row.get("type") == "textarea" and row.get("guarded") is not True:
        errors.append("guarded must be true for a generated textarea")
    return errors


def requisition_error(requisition_id, source_ids) -> str | None:
    """requisition_id must equal the last colon-separated segment of one of the job's source_ids."""
    ids = [s for s in source_ids if isinstance(s, str)] if isinstance(source_ids, list) else []
    if any(s.rsplit(":", 1)[-1] == requisition_id for s in ids):
        return None
    return f"requisition_id {requisition_id!r} matches no source_id of this job ({', '.join(ids) or 'none'})"


def validate_fields_doc(doc, source_ids=None) -> list[str]:
    """Schema check for a job's fields.yaml; pass the job's source_ids to also check requisition_id."""
    if not isinstance(doc, dict):
        return ["fields.yaml must be a mapping"]
    errors = _missing(doc, FIELDS_REQUIRED)
    if doc.get("ats") not in (None, ""):
        errors += _enum(doc, "ats", ATS_VENDORS)
    if doc.get("cover_letter") not in (None, ""):
        errors += _enum(doc, "cover_letter", COVER_MODES)
    for key in ("form_url", "requisition_id"):
        if doc.get(key) is not None and not isinstance(doc[key], str):
            errors.append(f"{key} must be text (got {doc[key]!r})")
    if "save_link" in doc and not isinstance(doc["save_link"], bool):
        errors.append(f"save_link must be true or false (got {doc['save_link']!r})")
    rows = doc.get("fields")
    if not isinstance(rows, list):
        return errors + ["fields must be a list of rows"]
    if not rows:
        errors.append("fields must not be empty")
    for index, row in enumerate(rows):
        label = row.get("label") if isinstance(row, dict) else None
        errors += [f"fields[{index}] ({label}): {e}" for e in _row_errors(row)]
    requisition = doc.get("requisition_id")
    if source_ids is not None and isinstance(requisition, str) and requisition:
        problem = requisition_error(requisition, source_ids)
        errors += [problem] if problem else []
    return errors


def _exactly_one(job_dir: Path, pattern: str) -> list[str]:
    found = len(list(job_dir.glob(pattern)))
    return [] if found == 1 else [f"exactly one {pattern} required (found {found})"]


def resume_pdf_errors(job_dir: Path) -> list[str]:
    return _exactly_one(job_dir, RESUME_PDF_GLOB)


def cover_txt_errors(job_dir: Path) -> list[str]:
    return _exactly_one(job_dir, COVER_TXT_GLOB)


def missing_file_errors(job_dir: Path, names: tuple[str, ...]) -> list[str]:
    return [f"{name} is missing" for name in names if not (job_dir / name).is_file()]


def _fields_file_errors(job_dir: Path, meta: dict, required: bool) -> tuple[list[str], dict | None]:
    """fields.yaml findings; a file that exists is always checked, a missing one only when required."""
    path = job_dir / FIELDS_FILE
    if not path.is_file():
        return ([f"{FIELDS_FILE} is missing (required for applications from {APPLY_RECORD_REQUIRED_FROM})"]
                if required else []), None
    try:
        doc = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (yaml.YAMLError, OSError, UnicodeDecodeError) as exc:
        return [f"{FIELDS_FILE}: cannot read ({one_line(exc)})"], None
    return [f"{FIELDS_FILE}: {e}" for e in validate_fields_doc(doc, meta.get("source_ids"))], doc


def _has_record_message(job_dir: Path) -> bool:
    for path in sorted((job_dir / "messages").glob("*.md")):
        try:
            message = frontmatter.read(path).meta
        except SKIPPABLE:
            continue  # reported on its own by validate_tree
        if message.get("channel") == RECORD_CHANNEL and message.get("direction") == "out":
            return True
    return False


def _record_required(meta: dict) -> bool:
    applied_on = meta.get("applied_on")
    return isinstance(applied_on, date) and applied_on >= APPLY_RECORD_REQUIRED_FROM


def record_errors(job_dir: Path, meta: dict) -> list[str]:
    """What a job folder must hold.

    Any job with applied_on set (screen, interview, offer, rejected, ghosted and withdrawn included, not only
    status applied) needs exactly one resume PDF and jd.md. From APPLY_RECORD_REQUIRED_FROM it also needs the
    full record: a valid fields.yaml, exactly one cover .txt unless fields.yaml says cover_letter none, cover.md,
    resume.md, resume.html, claims.md and an out ats-form message. A fields.yaml in any folder must validate.
    """
    applied = meta.get("applied_on") is not None
    required = _record_required(meta)
    errors: list[str] = []
    if applied:
        errors += resume_pdf_errors(job_dir) + missing_file_errors(job_dir, ("jd.md",))
    fields_errors, doc = _fields_file_errors(job_dir, meta, required)
    errors += fields_errors
    if not required:
        return errors
    errors += missing_file_errors(job_dir, RECORD_FILES[1:])
    if not isinstance(doc, dict) or doc.get("cover_letter") != "none":
        errors += cover_txt_errors(job_dir)
    if not _has_record_message(job_dir):
        errors.append(f"no out {RECORD_CHANNEL} message in messages/ (the submitted field values are logged there)")
    return errors


def _check_file(root: Path, path: Path, check) -> tuple[list[str], dict | None]:
    rel = path.relative_to(root).as_posix()
    try:
        meta = frontmatter.read(path).meta
    except FrontmatterError as exc:
        return [f"{rel}: {one_line(exc)}"], None
    except SKIPPABLE as exc:
        return [f"{rel}: cannot read file ({one_line(exc)})"], None
    return [f"{rel}: {e}" for e in check(meta)], meta


SCRATCH_PATTERNS = ("inbox-*.txt", "draft-*.txt")
RUN_KIND_ENV, RUN_JOB_ENV = "JF_RUN_KIND", "JF_RUN_JOB"  # set by the local manager for a headless run (scripts/hooks/runner_bash_guard.py reads them too)


def active_run_jobs(kind: str) -> frozenset[str]:
    """The job ids whose headless run of this kind is active right now (a find-jobs run's "job" is its run folder), from the local manager's `active.pid` (<config>/jf-local/runs; the
    manager writes it for every run it starts and removes it when the last one ends). Empty when there is no such file, it cannot be
    read, or the server that wrote it is gone or cannot be shown to be the same process (`marker_alive`: a reused pid, or a marker with no start time, is not
    believed): nothing is then known to be running. Only ids are read, never the tokens beside it."""
    from . import private_answers

    marker = private_answers.config_dir() / private_answers.FOLDER / "runs" / "active.pid"
    try:
        body = json.loads(marker.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return frozenset()
    runs = body.get("runs") if isinstance(body, dict) else None
    server = body.get("server_pid") if isinstance(body, dict) else None
    if not isinstance(runs, list) or not isinstance(server, int) or isinstance(server, bool) or not marker_alive(server, body.get("server_start")):
        return frozenset()
    return frozenset(r["job"] for r in runs if isinstance(r, dict) and r.get("kind") == kind and isinstance(r.get("job"), str))


PS_TIMEOUT_S = 3


_ps_answers: dict[int, str | None] | None = None  # set only inside `ps_cache()`


@contextmanager
def ps_cache():
    """One `jf validate` run asks `ps` about a pid once: inside a headless tailor run every job's draft check asks whether the manager's marker is believed. The cache
    lives only inside this block (nested use shares the outer one), so a later call, or another test, asks again."""
    global _ps_answers
    if _ps_answers is not None:
        yield
        return
    _ps_answers = {}
    try:
        yield
    finally:
        _ps_answers = None


def process_start(pid: int) -> str | None:
    """`_ps_lookup`, remembered for the rest of the enclosing `ps_cache()` block, if any."""
    if _ps_answers is None:
        return _ps_lookup(pid)
    if pid not in _ps_answers:
        _ps_answers[pid] = _ps_lookup(pid)
    return _ps_answers[pid]


def _ps_lookup(pid: int) -> str | None:
    """When a process started, as `ps` prints it (`ps -o lstart=`, C locale, one-second resolution: the text the manager records as `server_start`), or None when there is
    no such process or `ps` cannot say."""
    try:
        done = subprocess.run(
            ["ps", "-o", "lstart=", "-p", str(pid)], capture_output=True, text=True, timeout=PS_TIMEOUT_S, check=False,
            env={"PATH": os.environ.get("PATH", ""), "LC_ALL": "C"},
        )
    except (OSError, ValueError, subprocess.SubprocessError):
        return None
    return " ".join(done.stdout.split()) or None if done.returncode == 0 else None


def marker_alive(pid: int, recorded_start) -> bool:
    """True only when the process now at `pid` is the one that wrote the marker: it exists and started when the marker says. A reused id (another start time), a marker with
    no start time (an older file, or a server whose own lookup failed) and a process `ps` cannot see are all False: the marker is not trusted, so nothing is skipped on its word."""
    if not isinstance(recorded_start, str) or not recorded_start.strip():
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        pass  # it exists and is another user's: its start time decides
    except (OverflowError, OSError):
        return False  # the id is not one a process can have
    now = process_start(pid)
    return now is not None and now == " ".join(recorded_start.split())


def other_runs_draft(root: Path, job_dir: Path) -> bool:
    """True when this is a headless tailor run and `job_dir` is another job whose own tailor run is active right now (by job id). Up to
    three tailor runs go at once, each writing its own job's drafts, and every one of them runs `jf validate`: judging a draft that
    another run is still writing would fail a run for something it did not write. True whether or not the job has an active link (a
    `tailored` job is redrafted under its link), but only while a verified-live manager lists that job's own tailor run: never for the
    run's own job, and never when no run of that job is listed. Only the draft-file checks ask this (case.yaml tracing, the
    `{{TARGET_ROLE}}` check and the draft half of the dossier build); every job's job.md and every link's own checks (intro, alias, PDF)
    still run. `root` is kept for callers."""
    running = os.environ.get(RUN_JOB_ENV)
    if os.environ.get(RUN_KIND_ENV) != "tailor" or not running or running == job_dir.name:
        return False
    return job_dir.name in active_run_jobs("tailor")


TAILOR_DRAFT_NAMES = ("resume.html", "resume.md", "cover.md", "case.yaml", "claims.md", "link-intro.txt")  # tailor_guard.DRAFT_FILES (a test pins them equal)


def leftover_placeholders(root: Path, job_dir: Path, meta: dict, status: str) -> list[str]:
    """Drafts of a job in `status` that still hold the archetype's `{{TARGET_ROLE}}`: it would reach the employer as the Highlights heading. Names the
    file only, never a line of it. Another run's half-written draft is left to that run (`other_runs_draft`). The check is per job: a `tailored` job (it
    shipped) is an error in `validate_tree`; a `pursue` one is a warning in `validate_warnings`, so one job's cut-short draft never blocks another job's
    Approve or a headless run's "0 problem(s)". `tailor-finalize` judges its own job's drafts itself (`_precheck`)."""
    from .highlights import TARGET_ROLE_PLACEHOLDER

    if meta.get("status") != status or other_runs_draft(root, job_dir):
        return []
    found = []
    for name in TAILOR_DRAFT_NAMES:
        try:
            text = (job_dir / name).read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue  # a missing file is no leftover; one that cannot be read is not judged here
        if TARGET_ROLE_PLACEHOLDER in text:
            found.append(f"{job_dir.relative_to(root).as_posix()}/{name}: still holds {TARGET_ROLE_PLACEHOLDER}; put the job title there")
    return found


CASE_LINK_PLACEHOLDER = "{{CASE_LINK}}"  # tailor_guard.PLACEHOLDER
CASE_LINK_FILES = ("resume.html", "resume.md", "cover.md")  # tailor_finalize.LINK_FILES; the plain-text cover letter is found by its name


def leftover_case_links(root: Path, job_dir: Path, meta: dict, status: str) -> list[str]:
    """Materials of a job in `status` that still hold `{{CASE_LINK}}` (the resume, the cover letter and its plain-text copy): nothing put the link
    there or took the placeholder out, and `jf render`, `jf cover-pdf` and the HTML check all accept it, so it would reach the employer as text. Names the
    file only. An `applied` job is an error in `validate_tree` (its files are what the employer received), and so is a `tailored` one with an `applied_on` date
    while the site is off. A `tailored` job with no `applied_on` and a `pursue` draft are warnings in `validate_warnings`, with the site off only: each is a
    draft in progress (with the site on a redraft holds the placeholder by design until Approve documents puts the link in again), and an error would fail
    every other headless run's validate step. `tailor-finalize` excuses its own job's findings: it is what removes or fills them."""
    if meta.get("status") != status or other_runs_draft(root, job_dir):
        return []
    folder = job_dir.relative_to(root).as_posix()
    found = []
    for path in [*(job_dir / name for name in CASE_LINK_FILES), *sorted(job_dir.glob("*-Cover-Letter-*.txt"))]:
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue  # a missing file is no leftover; one that cannot be read is not judged here
        if CASE_LINK_PLACEHOLDER in text:
            found.append(f"{folder}/{path.name}: still holds {CASE_LINK_PLACEHOLDER}; Approve documents (jf tailor-finalize) puts the link in or takes the placeholder out")
    return found


def temp_warnings(root: Path, job_dir: Path) -> list[str]:
    """A killed `jf` write leaves `.job.md.<pid>.<hex>.tmp` (a full copy of the job, owner-only notes and history included) or the like in the job folder or its
    messages folder. Reported by path only, and only when its writer is gone (a live writer's temp lives for milliseconds). A warning, not an error: a headless
    run cannot clear it, so it must not fail the run; the next write of that file removes it."""
    found = [*frontmatter.leftover_temps(job_dir), *frontmatter.leftover_temps(job_dir / "messages")]
    return [f"{path.relative_to(root).as_posix()}: leftover temp file of an interrupted write; delete it" for path in found]


def scratch_errors(root: Path, job_dir: Path) -> list[str]:
    """A headless Check email run writes mail text into numbered scratch files and the manager deletes them; one still here (a crash)
    holds an email body that must not reach `git add`."""
    if os.environ.get(RUN_KIND_ENV) == "check-email" and os.environ.get(RUN_JOB_ENV) == job_dir.name:
        return []  # this very run is writing them (command step 9 runs `jf validate` before it stops); the manager deletes them when it ends
    messages = job_dir / "messages"
    found = sorted({path for pattern in SCRATCH_PATTERNS for path in messages.glob(pattern)})
    return [f"{path.relative_to(root).as_posix()}: leftover Check email scratch file; delete it" for path in found]


# The value is never echoed: a rejected link may be the one that carries a credential, and the message reaches logs and the page.
_BAD_LINK = "must be an http(s):// URL with a host and no credentials"


def _clean_http_url(value) -> bool:
    """Parsed the way the Apply button and the extension parse it (apply_record._parse_http): http(s), a host, no userinfo."""
    from .apply_record import _parse_http  # apply_record imports this module

    return _parse_http(value) is not None


def link_warning(meta: dict) -> str | None:
    """A queue job (pursue, tailored) with no usable application link: the Apply button has nothing to open. A warning, not an error,
    so CI stays green; a pending suggested link is mentioned but is not a link until the owner confirms it."""
    from .apply_record import usable_apply_url  # apply_record imports this module

    if meta.get("status") not in QUEUE_STATUSES or usable_apply_url(meta):
        return None
    pending = "; a suggested link is waiting for you to confirm it" if meta.get("apply_url_suggested") else ""
    return f"{meta.get('id')}: status {meta.get('status')} but no usable application link{pending} (set apply_url)"


def history_warning(meta: dict) -> str | None:
    """A job with no history entries at all: the backfill has not run on it. A warning, so a fresh fixture tree still validates."""
    if meta.get("history") in (None, []):
        return f"{meta.get('id')}: no history yet; run jf history backfill"
    return None


def private_answers_warning(root: Path) -> str | None:
    """The comp figure lives outside the repo (jobfinder/private_answers.py), so a fresh machine or a lost file goes unnoticed: say so.
    Existence of the file and of the key only; the value never reaches a message. Skipped in CI, whose checkout never has it,
    outside a workspace with a profile folder, and when the bank has no comp entry."""
    from . import bank, private_answers  # both import this package's siblings; keep the imports out of module load

    if os.environ.get("CI") or not (root / "profile").is_dir() or not (root / bank.BANK_PATH).is_file():
        return None
    try:
        keys = [entry.key for entry in bank.load_bank(root).entries if entry.comp]
        held = private_answers.load_or_empty()
    except bank.BankError:
        return None  # a broken bank or private file is reported by validate on its own terms
    gaps = [key for key in keys if key not in held and not private_answers.declined(held, key)]
    if not gaps:
        return None
    where = private_answers.path()
    state = "does not hold" if where.is_file() else "is missing"
    return (f"{where} {state} a salary figure for bank entry {', '.join(gaps)}; the local manager, `jf bank add|set` and the draft "
            "comp scan refuse until the person chooses: the person types `uv run jf bank set-comp` (their figure) or "
            "`uv run jf bank set-comp --none` (no figure) in their own terminal window")


def floors_warning(root: Path) -> str | None:
    """With no pay floors every pay check is `unknown` and the below-floor gate never fires: say so on the owner's machine.
    By key name only; never a value. Skipped in CI and outside a workspace with a profile folder, like the warning above."""
    from . import comp, private_answers  # comp imports store, which imports this module

    if os.environ.get("CI") or not (root / "profile").is_dir():
        return None
    try:
        held = comp.floors()
    except private_answers.PrivateAnswersError as exc:
        return f"pay floors are unusable: {exc}"
    if held is None:
        # a demo workspace runs with its own example file (JF_PRIVATE_ANSWERS): the hint says to keep that variable, without naming the path
        keep = "; keep the JF_PRIVATE_ANSWERS prefix you run jf with, or the floors go into your real file" if os.environ.get("JF_PRIVATE_ANSWERS") else ""
        return f"no pay floors are set, so posted pay is not screened (run in your own terminal: uv run jf floors set{keep})"
    return None


def validate_warnings(root: Path) -> list[str]:
    with ps_cache():
        return _validate_warnings(root)


def form_plan_warnings(root: Path, job_dir: Path) -> list[str]:
    """A `form-plans/<n>/plan.json` that is not valid JSON (a run killed mid-write, or a hand edit). Named by path only, never by text; a link is not read.
    A warning, not an error: the folder is gitignored and `jf form-plan clear <job>` removes it."""
    plans = job_dir / "form-plans"
    if plans.is_symlink() or not plans.is_dir():
        return []
    found = []
    for plan in sorted(plans.glob("*/plan.json")):
        try:
            if plan.is_symlink():
                raise ValueError("link")
            json.loads(plan.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            found.append(f"{plan.relative_to(root).as_posix()}: not valid JSON; run jf form-plan clear {job_dir.name}")
    return found


def apply_run_warnings(root: Path, job_dir: Path) -> list[str]:
    """A file of `apply-runs/<n>/` that is not valid JSON, named by path only. A warning for the reasons `form_plan_warnings` gives."""
    runs = job_dir / "apply-runs"
    if runs.is_symlink() or not runs.is_dir():
        return []
    found = []
    for path in sorted(runs.glob("*/*.json")):
        try:
            if path.is_symlink():
                raise ValueError("link")
            json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            found.append(f"{path.relative_to(root).as_posix()}: not valid JSON; stop the apply run, then delete {runs.relative_to(root).as_posix()}")
    return found


def _validate_warnings(root: Path, job: str | None = None) -> list[str]:
    """Findings that do not fail `jf validate`. Unreadable job files are skipped here; validate_tree already reports them."""
    warnings: list[str] = [w for w in [private_answers_warning(root), floors_warning(root)] if w]
    from .linktokens import site_url  # linktokens imports store, which imports this module

    site_off = site_url(root) is None
    for job_md in sorted((root / "tracker" / "jobs").glob("*/job.md")):
        try:
            meta = frontmatter.read(job_md).meta
        except SKIPPABLE:
            continue
        warnings += [w for w in (link_warning(meta), history_warning(meta)) if w]
        warnings += leftover_placeholders(root, job_md.parent, meta, "pursue")
        if site_off:
            warnings += leftover_case_links(root, job_md.parent, meta, "pursue")
            if not meta.get("applied_on"):  # a redraft in progress: an error would fail every other headless run's validate step
                warnings += leftover_case_links(root, job_md.parent, meta, "tailored")
        warnings += temp_warnings(root, job_md.parent)
        warnings += form_plan_warnings(root, job_md.parent)
        warnings += apply_run_warnings(root, job_md.parent)
    return warnings


def validate_tree(root: Path) -> list[str]:
    with ps_cache():
        return _validate_tree(root)


def _validate_tree(root: Path) -> list[str]:
    from .linktokens import site_url  # linktokens imports store, which imports this module

    site_off = site_url(root) is None
    errors: list[str] = []
    seen_sources: dict[str, str] = {}
    jobs_dir = root / "tracker" / "jobs"
    for job_md in sorted(jobs_dir.glob("*/job.md")):
        file_errors, meta = _check_file(root, job_md, validate_job)
        errors += file_errors
        if meta is None:
            continue
        rel = job_md.relative_to(root).as_posix()
        folder = job_md.parent.name
        if meta.get("id") != folder:
            errors.append(f"{rel}: id {meta.get('id')!r} does not match folder {folder!r}")
        folder_rel = job_md.parent.relative_to(root).as_posix()
        errors += [f"{folder_rel}: {e}" for e in record_errors(job_md.parent, meta)]
        errors += leftover_placeholders(root, job_md.parent, meta, "tailored")
        errors += leftover_case_links(root, job_md.parent, meta, "applied")
        if site_off and meta.get("applied_on"):  # a `tailored` job with no applied date is a redraft in progress: a warning (validate_warnings)
            errors += leftover_case_links(root, job_md.parent, meta, "tailored")
        source_ids = meta.get("source_ids")
        for source_id in source_ids if isinstance(source_ids, list) else []:
            if not isinstance(source_id, str):
                continue
            if source_id in seen_sources:
                errors.append(f"{rel}: duplicate source_id {source_id} (also in {seen_sources[source_id]})")
            else:
                seen_sources[source_id] = folder
        for msg in sorted((job_md.parent / "messages").glob("*.md")):
            errors += _check_file(root, msg, validate_message)[0]
        errors += scratch_errors(root, job_md.parent)
    for contact in sorted((root / "tracker" / "contacts").glob("*.md")):
        errors += _check_file(root, contact, validate_contact)[0]
    from . import candidates  # candidates imports store, which imports this module

    return errors + ignored.validate_errors(root) + candidates.validate_errors(root)
