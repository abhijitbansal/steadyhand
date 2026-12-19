"""`jf answer-request`, `answer-guard`, `answer-status`, `answer-edit`: a drafted answer to one application question.

A job folder gains `answers/request-<n>.json` (`{question, max_chars, created}`, written here, never by a model), `answers/draft-<n>.md`
(the answer) and `answers/draft-<n>.claims.yaml` (a list of `{claim, source}`, every `source` a verbatim fact-sheet quote). `n` is 1 to 99.

Two checks share one set of rules and differ in one thing, on purpose:

- `jf answer-guard <job> <n>` is the headless run's own check. It prints one `rule: claim <i>` (`i` counted from 1: the first claim in the claims
  file is claim 1) or `rule` line per finding, or `guard: clean`, never a word of the draft, and does **not** scan for compensation: an answer
  from here about the figure would let the run bisect it (the reason `jf tailor-guard` has no comp scan either).
- `jf answer-status` and `jf answer-edit` are the manager's. They add the comp scan (`comp_scan.comp_findings`). A hit deletes both draft
  files and reports `held`. A scan that could not run (bank missing or unreadable, private answers file missing or unusable) is a third
  outcome: exit 2 with one fixed sentence, nothing deleted, and no text shown, because a scan that silently scans nothing is not allowed.
  `answer-edit` scans the new text before it writes anything, so a scan that could not run leaves the old draft as it was.

Claude's own text is judged by every rule. Text the applicant really changed is the applicant's own (owner decision 2026-11-28, docs/local/answer-run.md),
and it lives in its own file, `draft-<n>.user.md`, written only by `jf answer-edit` (the headless run's hook allows only `draft-<n>.md` and
`draft-<n>.claims.yaml`, so a run cannot write it); `draft-<n>.md` stays Claude's text and an edit never touches it. Every comparison first removes
zero-width characters (U+200B, U+200C, U+200D, U+2060, U+FEFF), then collapses every whitespace run to one space and strips the ends. On every read:
when `user.md` exists and its normalised text differs from the normalised Claude draft, the shown text is `user.md` and it is the applicant's own
(`own: true`); otherwise the shown text is Claude's draft and every rule applies. Nothing is stored as a flag, so a revert or a whitespace-only
change brings every rule back, and a run that writes `draft-<n>.md` later can never make its own text the applicant's. For the applicant's own text
the claims-based rules (`claims-missing`, `claims-invalid`, `source-*`, `number-not-in-source`) are skipped, since the applicant cannot rewrite the
claims file; the outbound guard, pronoun, length, empty and comp rules still apply. An `answer-edit` whose text equals Claude's draft (normalised)
deletes `user.md`. `answer-request` removes any draft, claims, user and old `.origin` and `.edited` files left under the number it mints, before the
request file appears, so nothing carries over to a new request; a `.origin` or `.edited` file left from before is never read.

Exit codes: 0 ok, 1 findings (`answer-guard` only), 2 error.
"""
from __future__ import annotations

import json
import os
import re
import secrets
import sys
import unicodedata
from datetime import datetime, timezone
from pathlib import Path

import yaml

from . import case, comp_scan, guard, localdata, store
from .tailor_guard import JOB_REF

EXIT_OK, EXIT_FINDINGS = 0, 1
ANSWERS_DIR = "answers"
ANSWER_JOB_STATUSES = ("pursue", "tailored", "applied", "screen", "interview")
ANSWER_STATES = ("queued", "running", "ready", "needs-edits", "held", "failed", "cancelled")  # `answer-status` may also print `none`
ANSWER_RULES = ("claims-missing", "claims-invalid", "source-not-verbatim", "source-too-short", "number-not-in-source", "too-long", "empty",
                "money", "comp-term", "grievance-term", "confidential-term", "pronoun")
NONE_STATE = "none"  # a request with no draft; not an ANSWER_STATE
MAX_NUMBER = 99
DEFAULT_MAX_CHARS, MIN_MAX_CHARS, MAX_MAX_CHARS = 600, 100, 2000
QUESTION_CHARS = 1000
EDIT_CHARS = 4000
READ_CHARS = 20000  # most of a question read from stdin before it is cleaned and cut
COMP_SCAN_UNAVAILABLE = "the compensation check could not run, so the draft was not checked or shown; run jf validate"
QUESTION_WITHHELD = "the question holds text that may not be sent to a drafting run; reword it"
CLAIMS_RULES = frozenset({"claims-missing", "claims-invalid", "source-not-verbatim", "source-too-short", "number-not-in-source"})  # not applied to an applicant's edit
_NUMBER_ARG = re.compile(r"[1-9][0-9]?")
_DIGITS = re.compile(r"\d+")
_PRONOUN = re.compile(r"\b(?:he|him|his|she|her|hers|himself|herself)\b", re.IGNORECASE)
_GUARD_RULES = {  # the outbound guard's four finding kinds, by name only
    "dollar amount not in fact sheet": "money",
    "comp term": "comp-term",
    "grievance term": "grievance-term",
    "confidential term": "confidential-term",
}
_GUARD_LINE = re.compile(r"^line \d+: (" + "|".join(re.escape(kind) for kind in _GUARD_RULES) + ")")
_COMP_HIT = "compensation value found in"


class CompScanUnavailable(store.TrackerError):
    """The comp scan could not run; the message is fixed text, never a path or a value."""


def _fixed_error() -> CompScanUnavailable:
    return CompScanUnavailable(COMP_SCAN_UNAVAILABLE)


# ---- paths and arguments ---------------------------------------------------------------------------------------------------

def _job_dir(root: Path, job: str) -> Path:
    if not JOB_REF.fullmatch(job):
        raise store.TrackerError("job is not a valid job reference (an id like 2026-10-01-company-title, not a path)")
    job_dir = store.jobs_dir(root) / job
    if not (job_dir / "job.md").is_file():
        raise store.TrackerError("no such job")
    return job_dir


def _number(value: str) -> int:
    if not _NUMBER_ARG.fullmatch(value):
        raise store.TrackerError(f"the answer number must be a whole number from 1 to {MAX_NUMBER}")
    return int(value)


def _answers_dir(job_dir: Path, create: bool = False) -> Path:
    folder = job_dir / ANSWERS_DIR
    if folder.is_symlink() or (folder.exists() and not folder.is_dir()) or (folder.exists() and folder.resolve().parent != job_dir.resolve()):
        raise store.TrackerError("the answers folder is not a plain folder")
    if create:
        folder.mkdir(exist_ok=True)
    return folder


def _request_path(job_dir: Path, n: int) -> Path:
    return job_dir / ANSWERS_DIR / f"request-{n}.json"


def _draft_path(job_dir: Path, n: int) -> Path:
    return job_dir / ANSWERS_DIR / f"draft-{n}.md"


def _claims_path(job_dir: Path, n: int) -> Path:
    return job_dir / ANSWERS_DIR / f"draft-{n}.claims.yaml"


def _user_path(job_dir: Path, n: int) -> Path:
    """The applicant's own text (`draft-<n>.user.md`): written by `jf answer-edit` and by nothing else."""
    return job_dir / ANSWERS_DIR / f"draft-{n}.user.md"


def _legacy_paths(job_dir: Path, n: int) -> tuple[Path, ...]:
    """The markers earlier builds wrote (`draft-<n>.origin`, `draft-<n>.edited`). They are never read now; they are only cleared."""
    return tuple(job_dir / ANSWERS_DIR / f"draft-{n}.{suffix}" for suffix in ("origin", "edited"))


def _all_files(job_dir: Path, n: int) -> tuple[Path, ...]:
    """Every file a draft of this number can leave, the request excepted."""
    return (_draft_path(job_dir, n), _claims_path(job_dir, n), _user_path(job_dir, n), *_legacy_paths(job_dir, n))


_HANGUL_FILLERS = frozenset((0x115F, 0x1160, 0x3164, 0xFFA0))  # letters by category, blank on screen


def _invisible(char: str) -> bool:
    """A character that shows nothing: every format character (Cf, so the zero-width ones, the soft hyphen and the tags), a variation selector or a Hangul filler."""
    code = ord(char)
    return (
        unicodedata.category(char) == "Cf"
        or 0xFE00 <= code <= 0xFE0F
        or 0xE0100 <= code <= 0xE01EF
        or code in _HANGUL_FILLERS
    )


def _normalise(text: str | None) -> str:
    """The one comparison text: compatibility forms folded (NFKC), every invisible character removed, then every run of whitespace one space and the ends stripped."""
    folded = unicodedata.normalize("NFKC", text or "")
    return " ".join("".join(char for char in folded if not _invisible(char)).split())


def _shown(draft: str | None, user: str | None) -> tuple[str | None, bool]:
    """(text shown, whether it is the applicant's own). Computed on every read, never stored: the applicant's file counts only while its normalised
    text differs from Claude's draft (a revert or a whitespace-only change, and a run that writes the same words, bring every rule back)."""
    if user is not None and _normalise(user) not in ("", _normalise(draft)):
        return user, True
    return draft, False


def _read_text(path: Path) -> str | None:
    """The file's text, or None when it is missing, a symbolic link (never followed) or not UTF-8."""
    if path.is_symlink() or not path.is_file():
        return None
    try:
        return path.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        return None


def _write_whole(path: Path, text: str) -> None:
    """Replace the file whole or not at all (a temp file in the same folder, then a rename; a symbolic link at `path` is replaced, never written through)."""
    temp = path.with_name(f".{path.name}.{os.getpid()}.{secrets.token_hex(4)}.tmp")
    try:
        with open(temp, "x", encoding="utf-8") as handle:
            handle.write(text)
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def _request_data(job_dir: Path, n: int) -> dict:
    text = _read_text(_request_path(job_dir, n))
    if text is None:
        raise store.TrackerError("no such answer request")
    try:
        data = json.loads(text)
    except ValueError:
        raise store.TrackerError("the answer request is not readable") from None
    max_chars = data.get("max_chars") if isinstance(data, dict) else None
    if not isinstance(max_chars, int) or isinstance(max_chars, bool) or not MIN_MAX_CHARS <= max_chars <= MAX_MAX_CHARS:
        raise store.TrackerError("the answer request is not readable")
    return data


# ---- answer-request --------------------------------------------------------------------------------------------------------

def _clean_question(root: Path, raw: str) -> str:
    """One line, masked as candidate text is (money becomes `[amount]`; a bank literal or grievance term withholds the whole text), cut to 1000."""
    one_line = " ".join(raw.split())
    if not one_line:
        raise store.TrackerError("the question is empty")
    masked = localdata.request_text_masker(root)(one_line)
    if masked == localdata.WITHHELD:
        raise store.TrackerError(QUESTION_WITHHELD)  # a run on a question the model cannot read is billed for nothing, and a guess at a literal would learn from the outcome
    return masked[:QUESTION_CHARS]


def _max_chars(value: str | None) -> int:
    if value is None:
        return DEFAULT_MAX_CHARS
    if not re.fullmatch(r"\d{1,5}", value) or not MIN_MAX_CHARS <= int(value) <= MAX_MAX_CHARS:
        raise store.TrackerError(f"--max-chars must be a whole number from {MIN_MAX_CHARS} to {MAX_MAX_CHARS}")
    return int(value)


def make_request(root: Path, job: str, question: str, max_chars: int = DEFAULT_MAX_CHARS) -> int:
    """Write the next free `answers/request-<n>.json` and return n. Refuses a job with no `jd.md` or a status outside ANSWER_JOB_STATUSES."""
    job_dir = _job_dir(root, job)
    status = store.read_job(job_dir).meta.get("status")
    if status not in ANSWER_JOB_STATUSES:
        raise store.TrackerError(f"a job in status {status} takes no answer draft (allowed: {', '.join(ANSWER_JOB_STATUSES)})")
    jd = job_dir / "jd.md"
    if jd.is_symlink() or not jd.is_file():
        raise store.TrackerError("the job has no posting text (jd.md)")
    text = _clean_question(root, question)
    folder = _answers_dir(job_dir, create=True)
    body = json.dumps({"question": text, "max_chars": max_chars, "created": datetime.now(timezone.utc).isoformat(timespec="seconds")}, indent=2) + "\n"
    temp = folder / f".request.{os.getpid()}.{secrets.token_hex(4)}.tmp"
    try:
        temp.write_text(body, encoding="utf-8")
        for n in range(1, MAX_NUMBER + 1):
            if os.path.lexists(_request_path(job_dir, n)):
                continue
            for stale in _all_files(job_dir, n):
                stale.unlink(missing_ok=True)  # files left by an earlier request of this number (its request file was removed) belong to no request now; cleared BEFORE the new request file appears, so a poll never pairs them
            try:
                os.link(temp, _request_path(job_dir, n))  # never replaces a request another call just took
            except FileExistsError:
                continue
            return n
        raise store.TrackerError(f"all {MAX_NUMBER} answer numbers of this job are used")
    finally:
        temp.unlink(missing_ok=True)


def cmd_answer_request(root: Path, args) -> int:
    print(make_request(root, args.job, sys.stdin.read(READ_CHARS), _max_chars(args.max_chars)))
    return EXIT_OK


# ---- the rules -------------------------------------------------------------------------------------------------------------

def _claims(text: str | None) -> tuple[list[tuple[str, str]], str | None]:
    """(rows, problem): problem is `claims-missing` or `claims-invalid`."""
    if text is None:
        return [], "claims-missing"
    try:
        data = yaml.safe_load(text)
    except yaml.YAMLError:
        return [], "claims-invalid"
    if not isinstance(data, list):
        return [], "claims-invalid" if data is not None else "claims-missing"
    if not data:
        return [], "claims-missing"
    rows = []
    for row in data:
        claim, source = (row.get("claim"), row.get("source")) if isinstance(row, dict) else (None, None)
        if not (isinstance(claim, str) and claim.strip() and isinstance(source, str) and source.strip()) or set(row) != {"claim", "source"}:
            return [], "claims-invalid"
        rows.append((claim, source))
    return rows, None


def _outbound_rules(root: Path, text: str) -> set[str]:
    fact_sheet = (root / "profile" / "fact-sheet.md").read_text(encoding="utf-8")
    terms = guard.load_terms(root / "profile" / "confidential-terms.txt")
    found = guard.check_outbound(text, fact_sheet, terms, config=guard.load_config(root))
    return {_GUARD_RULES[m.group(1)] for m in map(_GUARD_LINE.match, found) if m}


def find_problems(root: Path, text: str | None, claims_text: str | None, max_chars: int, edited: bool = False) -> dict[str, list[int]]:
    """Rule name -> claim indexes (0-based; empty list when the rule has none), for the draft. No comp scan, and never a word of the draft.
    An `edited` draft is the applicant's own text: the claims-based rules (CLAIMS_RULES) are left out."""
    problems = _all_problems(root, text, claims_text, max_chars)
    return {rule: claims for rule, claims in problems.items() if not (edited and rule in CLAIMS_RULES)}


def _all_problems(root: Path, text: str | None, claims_text: str | None, max_chars: int) -> dict[str, list[int]]:
    found: dict[str, set[int]] = {}
    body = (text or "").strip()
    if not body:
        found["empty"] = set()
    if len(body) > max_chars:
        found["too-long"] = set()
    if body:
        for rule in _outbound_rules(root, body):
            found[rule] = set()
        if _PRONOUN.search(body):
            found["pronoun"] = set()
    rows, problem = _claims(claims_text)
    if problem:
        found[problem] = set()
    fact_sheet = (root / "profile" / "fact-sheet.md").read_text(encoding="utf-8")
    for i, (_claim, source) in enumerate(rows):
        for message in case.source_problems(source, fact_sheet):
            rule = "source-not-verbatim" if "verbatim" in message else "source-too-short"
            found.setdefault(rule, set()).add(i)
    if body and rows:
        held = {number for _claim, source in rows for number in _DIGITS.findall(source)}
        stray = {number for number in _DIGITS.findall(body) if number not in held}
        if stray:
            found["number-not-in-source"] = {i for i, (claim, _source) in enumerate(rows) if stray & set(_DIGITS.findall(claim))}
    elif body and _DIGITS.search(body):
        found["number-not-in-source"] = set()
    return {rule: sorted(found[rule]) for rule in ANSWER_RULES if rule in found}


def _findings(problems: dict[str, list[int]]) -> list[dict]:
    return [{"rule": rule, "claims": claims} for rule, claims in problems.items()]


def _load(root: Path, job: str, number: str) -> tuple[Path, int, dict]:
    job_dir = _job_dir(root, job)
    n = _number(number)
    _answers_dir(job_dir)  # a folder that is a link, or that leads out of the job, is refused here, before anything is read, written or deleted
    return job_dir, n, _request_data(job_dir, n)


# ---- answer-guard ----------------------------------------------------------------------------------------------------------

def cmd_answer_guard(root: Path, args) -> int:
    job_dir, n, request = _load(root, args.job, args.n)
    problems = find_problems(root, _read_text(_draft_path(job_dir, n)), _read_text(_claims_path(job_dir, n)), request["max_chars"])
    lines = []
    for rule, claims in problems.items():
        lines += [f"{rule}: claim {i + 1}" for i in claims] if claims else [rule]  # the command file counts claims from 1
    print("\n".join(lines) if lines else "guard: clean")
    return EXIT_FINDINGS if lines else EXIT_OK


# ---- answer-status and answer-edit -----------------------------------------------------------------------------------------

def _comp_held(root: Path, texts: dict[str, str]) -> bool:
    """True when a draft file carries the comp figure. Raises CompScanUnavailable when the scan could not run (nothing is judged then)."""
    if not texts:
        return False
    found = comp_scan.comp_findings(root, texts)
    if any(not finding.startswith(_COMP_HIT) for finding in found):
        raise _fixed_error()
    return bool(found)


def check_answer(root: Path, job: str, number: str) -> dict:
    """The manager's check of one answer: `{state, findings, text, max_chars, own}`. A comp hit deletes every draft file and answers `held`."""
    job_dir, n, request = _load(root, job, number)
    draft, claims, user = (_read_text(path) for path in (_draft_path(job_dir, n), _claims_path(job_dir, n), _user_path(job_dir, n)))
    paths = (_draft_path(job_dir, n), _claims_path(job_dir, n), _user_path(job_dir, n))
    texts = {path.name: text for path, text in zip(paths, (draft, claims, user)) if text is not None}
    if _comp_held(root, texts):
        return _hold(job_dir, n, request["max_chars"])
    shown, own = _shown(draft, user)
    if shown is None:
        return {"state": NONE_STATE, "findings": [], "text": None, "max_chars": request["max_chars"], "own": False}
    findings = _findings(find_problems(root, shown, claims, request["max_chars"], edited=own))
    return {"state": "needs-edits" if findings else "ready", "findings": findings, "text": shown, "max_chars": request["max_chars"], "own": own}


def _hold(job_dir: Path, n: int, max_chars: int) -> dict:
    """A comp hit: every draft file (the applicant's and the old markers too) goes, and nothing of them is answered."""
    for path in _all_files(job_dir, n):
        path.unlink(missing_ok=True)
    return {"state": "held", "findings": [], "text": None, "max_chars": max_chars, "own": False}


read_text, comp_held, shown, normalise = _read_text, _comp_held, _shown, _normalise  # public names for `jf form-plan` (formplan_check.py, formplan_user.py), which judge drafts with the same code


def cmd_answer_status(root: Path, args) -> int:
    print(json.dumps(check_answer(root, args.job, args.n)))
    return EXIT_OK


def cmd_answer_edit(root: Path, args) -> int:
    job_dir, n, request = _load(root, args.job, args.n)
    text = sys.stdin.read(EDIT_CHARS + 2)
    if not text.strip() or len(text) > EDIT_CHARS:
        raise store.TrackerError(f"the edited answer must be 1 to {EDIT_CHARS} characters")
    path = _draft_path(job_dir, n)
    if _comp_held(root, {path.name: text}):  # the scan comes first: a scan that cannot run (it raises) leaves the old draft as it was, and nothing unchecked reaches the disk
        print(json.dumps(_hold(job_dir, n, request["max_chars"])))
        return EXIT_OK
    user_path = _user_path(job_dir, n)
    if _normalise(text) == _normalise(_read_text(path)):  # Claude's own text again (a revert, or whitespace and invisible characters only): back to it, every rule applies
        user_path.unlink(missing_ok=True)
    elif _normalise(text) != _normalise(_read_text(user_path)):  # the applicant's own text: its own file, Claude's draft is never touched
        _write_whole(user_path, text)
    print(json.dumps(check_answer(root, args.job, args.n)))
    return EXIT_OK


def add_commands(sub) -> None:
    """Register `jf answer-request`, `answer-guard`, `answer-status` and `answer-edit`."""
    p = sub.add_parser("answer-request", help="mint answers/request-<n>.json for one job from a question on stdin; prints n")
    p.add_argument("job", help="a job id such as 2026-10-01-company-title (not a path)")
    p.add_argument("--max-chars", help=f"the most characters the answer may have ({MIN_MAX_CHARS} to {MAX_MAX_CHARS}; default {DEFAULT_MAX_CHARS})")
    p.set_defaults(func=cmd_answer_request)
    p = sub.add_parser("answer-guard", help="check a drafted answer by rule name only (no excerpts, no comp scan); for headless runs")
    p.add_argument("job")
    p.add_argument("n", help=f"the answer number, 1 to {MAX_NUMBER}")
    p.set_defaults(func=cmd_answer_guard)
    p = sub.add_parser("answer-status", help="the state of a drafted answer as JSON, with the comp scan (a hit deletes the draft); for the manager")
    p.add_argument("job")
    p.add_argument("n")
    p.set_defaults(func=cmd_answer_status)
    p = sub.add_parser("answer-edit", help="replace a drafted answer with text on stdin, then answer as answer-status; for the manager")
    p.add_argument("job")
    p.add_argument("n")
    p.set_defaults(func=cmd_answer_edit)
