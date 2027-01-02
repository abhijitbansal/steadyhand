"""`jf form-plan edit`, `resolve` and `clear`: the applicant's side of a form plan, the executable plan, and cleanup.

`edit <job> <n>` (the manager's; JSON on stdin) stores one thing the applicant did and prints `plan_status`:

- `{"kind": "answer", "id": <ask row>, "text": "..."}` (1 to 2000 characters) goes to `user.json` under `answers`.
- `{"kind": "approve", "id": <draft row>, "value": true|false}` (the panel's **Use this answer**) goes to `approvals`.
- `{"kind": "choice", "id": <conflict row>, "value": "bank"|"claude"}` goes to `choices` (no choice means `bank`, the exact match).
- `{"kind": "draft", "id": <draft row>, "text": "..."}` goes to `draft-<k>.user.md`, never into `draft-<k>.md`. Which text a draft shows is the
  own-text rule of `jf answer-status` (`answers.shown`; `formplan_check` applies it): a whitespace-only change, or a revert, deletes the file.
  An edit that changes the shown text also sets that row's approval to false (the applicant approves the new words with a fresh `approve`).

`user.json` is `{"answers": {row id: text}, "approvals": {row id: bool}, "choices": {row id: "bank"|"claude"}}`, written whole under a lock
(`.user.lock`). Every id is checked against the checked plan's rows and the kind against the row's action, else exit 2 and nothing is written.
The text is comp-scanned **first** (`answers.comp_held`): a scan that cannot run is exit 2 with the answer run's fixed sentence; an answer or a
draft that holds the figure deletes the plan, the drafts and the applicant's files (what `status` does) and answers `held` (exit 0), the same
for both kinds, so a caller cannot try figures one after the other against a plan that survives a miss. An edit is allowed in state `ready` and `needs-edits` (a draft is fixed this way).

`resolve <job> <n>` prints the plan the panel types on Fill, `{"rows": [...]}`, only when `status` is `ready` (else it prints the status and
exits 1). A row is `{id, widget, action, key?, value?, chosen_option?, option_texts?, file?, text?, source}` and only rows Fill types or attaches
are carried (`yours`, `copy`, `attach none`, an unanswered question, an unapproved draft, a file that is not exactly one plain file of the job,
a bank key whose value `jf` may not release: all left out):

- `bank`: `value` is the bank's own (read here by `jf`, `formplan_values.releasable`: a non-comp `fill` entry, never a value holding the figure).
  A select or radio carries `chosen_option`, the page's own option text (the run saw `request.json`'s masked, index-marked texts; `options.json` maps them back); so does a react-select or typeahead whose options the panel read, with that one text as its `option_texts`; any other carries `option_texts`: `bank.option_texts` first, then the run's
  proposals, each text once, at most 8. A conflict row (the run chose another key or option than the exact hint) follows `choices`, default
  the exact hint (its key and option; no proposals).
- `ask` (text and textarea only): `text` is the stored answer, `source` `user`. `draft`: the approved draft's shown text, `source` `generated`
  while it is Claude's text, `user` once it is the applicant's own. `attach`: `file` is the job's real file name (resume: exactly one
  `<file stem>-Resume-*.pdf`; cover: exactly one `<file stem>-Cover-Letter-*.pdf`, else exactly one `.txt`; the file stem is `profile/owner.yaml`'s, and with no owner file there is none), `source` `file`.
- `source` of a bank row: `bank` when `jf` made the match (a text field, the exact hint, an option `jf`'s own match picks, type-ahead texts
  that are all the bank's), `claude-option` when the run's option, proposal or choice decided it.

`clear <job> [<n>]` removes `form-plans/` (a link is unlinked, never followed), or with `n` (1 to 99) only `form-plans/<n>/` (a plan that is not there is
fine; a `form-plans` folder that is a link is refused). `store.set_status` (so `jf set-status` and `jf apply-record`) calls
`clear_after_write` once a move away from `tailored` has been written, and `jf apply-record` calls it again at its end; a failure there is a
stderr warning, never a failed command. A reminder dismissal, snooze, comment or follow-up never clears.

Exit codes: 0 ok, 1 findings (`resolve` of a plan that is not ready), 2 error (message on stderr).
"""
from __future__ import annotations

import fcntl
import json
import os
import re
import shutil
import sys
from pathlib import Path

from . import answers, bank, fillplan, formplan_check as check, localdata, owner, store
from .formplan import EXIT_FINDINGS, EXIT_OK, FORM_PLANS_DIR, MAX_NUMBER, check_job_status, job_dir, number, plan_dir, plans_folder, write_whole
from .formplan_check import USER_DRAFT_FILE, USER_FILE, plan_status
from .formplan_request import MAX_BODY_BYTES, MAX_ID, REQUEST_FILE, _load_bank, read_live_options
from .formplan_values import COMBO_WIDGETS, releasable

KINDS = ("answer", "draft", "approve", "choice")
CHOICES = ("bank", "claude")
BODY_KEYS = frozenset({"kind", "id", "text", "value"})
MAX_ANSWER = 2000
READ_CHARS = answers.EDIT_CHARS + 1000  # more than any valid body (a draft edit plus its JSON frame); a longer one is refused unread
MAX_OPTION_TEXTS = 8
LOCK_FILE = ".user.lock"
TEXT_WIDGETS = frozenset({"text", "textarea"})

def upload_names(root: Path) -> tuple[re.Pattern | None, re.Pattern | None]:
    """The resume and cover-letter name patterns of the owner's upload files (`<file stem>-Resume-*.pdf`, `<file stem>-Cover-Letter-*.{pdf,txt}`, profile/owner.yaml);
    `(None, None)` with no owner file: with no stem nothing is an upload name."""
    me = owner.load_or_none(root)
    if me is None:
        return None, None
    stem = re.escape(me.file_stem)
    return (re.compile(rf"{stem}-Resume-[A-Za-z0-9][A-Za-z0-9._-]{{0,80}}\.pdf"),
            re.compile(rf"{stem}-Cover-Letter-[A-Za-z0-9][A-Za-z0-9._-]{{0,80}}\.(pdf|txt)"))


SENTENCES = {
    "body": f"the edit is not JSON of the expected shape (kind {', '.join(KINDS)}; id; text or value)",
    "row": "the plan has no such row for that kind of edit",
    "answer": f"an answer must be 1 to {MAX_ANSWER} characters",
    "draft": f"an edited draft must be 1 to {answers.EDIT_CHARS} characters",
    "user": f"{USER_FILE} is not readable; it was left as it is",
    "no_plan": "the plan has no plan.json yet",
    "clear": "the form-plans folder could not be removed",
}


# ---- user.json -------------------------------------------------------------------------------------------------------------

def _empty_user() -> dict:
    return {"answers": {}, "approvals": {}, "choices": {}}


def _shape_ok(data) -> bool:
    if not isinstance(data, dict) or not set(data) <= set(_empty_user()):
        return False
    parts = {name: data.get(name, {}) for name in _empty_user()}
    kinds = {"answers": str, "approvals": bool, "choices": str}
    if not all(isinstance(part, dict) and all(isinstance(key, str) and isinstance(value, kinds[name]) for key, value in part.items())
               for name, part in parts.items()):
        return False
    return all(value in CHOICES for value in parts["choices"].values())


def read_user(folder: Path) -> dict:
    """`user.json` as `{answers, approvals, choices}` (all empty when the file is absent). A link, a file that is too big or one of another shape is an error."""
    path = folder / USER_FILE
    if not os.path.lexists(path):
        return _empty_user()
    try:
        if path.is_symlink() or not path.is_file() or path.stat().st_size > MAX_BODY_BYTES:
            raise store.TrackerError(SENTENCES["user"])
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise store.TrackerError(SENTENCES["user"]) from None
    if not _shape_ok(data):
        raise store.TrackerError(SENTENCES["user"])
    return {**_empty_user(), **data}


def _locked(folder: Path) -> int:
    fd = os.open(folder / LOCK_FILE, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    fcntl.flock(fd, fcntl.LOCK_EX)
    return fd


def _store_user(folder: Path, section: str, ident: str, value) -> None:
    data = read_user(folder)
    data[section] = {**data[section], ident: value}
    write_whole(folder / USER_FILE, json.dumps(data, indent=2, ensure_ascii=False) + "\n")


# ---- edit ------------------------------------------------------------------------------------------------------------------

def parse_body(text: str) -> dict:
    """The stdin body, rebuilt key by key: `{kind, id, text}` for an answer or draft, `{kind, id, value}` for an approval or choice."""
    if len(text) > READ_CHARS:
        raise store.TrackerError(SENTENCES["body"])
    try:
        data = json.loads(text)
    except ValueError:
        raise store.TrackerError(SENTENCES["body"]) from None
    ident, kind = (data.get(name) if isinstance(data, dict) else None for name in ("id", "kind"))
    if not isinstance(data, dict) or not set(data) <= BODY_KEYS or kind not in KINDS or not isinstance(kind, str):
        raise store.TrackerError(SENTENCES["body"])
    if not isinstance(ident, str) or not 1 <= len(ident) <= MAX_ID:
        raise store.TrackerError(SENTENCES["body"])
    if kind in ("answer", "draft"):
        value = data.get("text")
        if "value" in data or not isinstance(value, str):
            raise store.TrackerError(SENTENCES["body"])
        limit = MAX_ANSWER if kind == "answer" else answers.EDIT_CHARS
        if not value.strip() or len(value) > limit:
            raise store.TrackerError(SENTENCES[kind])
        return {"kind": kind, "id": ident, "text": value}
    value = data.get("value")
    ok = isinstance(value, bool) if kind == "approve" else isinstance(value, str) and value in CHOICES
    if "text" in data or not ok:
        raise store.TrackerError(SENTENCES["body"])
    return {"kind": kind, "id": ident, "value": value}


def _target(status: dict, body: dict) -> dict:
    """The status row the edit is for, or an error: the id must be a row of the plan and the kind must fit its action."""
    row = next((item for item in status["rows"] if item["id"] == body["id"]), None)
    wanted = {"answer": "ask", "draft": "draft", "approve": "draft"}
    fits = row is not None and ((body["kind"] == "choice" and "conflict" in row) or (row["action"] == wanted.get(body["kind"])))
    if not fits:
        raise store.TrackerError(SENTENCES["row"])
    if body["kind"] in ("draft", "approve") and str(row.get("draft")) not in status["drafts"]:
        raise store.TrackerError(SENTENCES["row"])  # a draft row the checks could not read (draft-not-allowed, a bad number)
    return row


def _hold(folder: Path) -> dict:
    """A comp hit in an edit's text, answer or draft alike (so the two look the same to a caller): the plan, the drafts and the applicant's files go, and the status is `held`."""
    for path in check._run_files(folder):
        path.unlink(missing_ok=True)
    return check.blank_status("held")


def _edit_draft(folder: Path, k: int, ident: str, text: str) -> None:
    """Store the applicant's edit of draft k (the text is already scanned). A text that differs from the one shown withdraws the row's approval:
    the applicant approved the old words, and the panel's note after Save edit asks for a fresh Use this answer (an approval left standing would
    make that press switch the row off)."""
    user_path, draft_path = folder / USER_DRAFT_FILE.format(k=k), folder / check.DRAFT_FILE.format(k=k)
    fd = _locked(folder)
    try:
        changed = False
        if answers.normalise(text) == answers.normalise(answers.read_text(draft_path)):  # Claude's own text again: every rule applies
            changed = os.path.lexists(user_path)
            user_path.unlink(missing_ok=True)
        elif answers.normalise(text) != answers.normalise(answers.read_text(user_path)):
            write_whole(user_path, text)
            changed = True
        if changed and read_user(folder)["approvals"].get(ident) is True:
            _store_user(folder, "approvals", ident, False)
    finally:
        os.close(fd)


def edit_plan(root: Path, job: str, n: int, body: dict) -> dict:
    """Apply one parsed edit (`parse_body`) and return `plan_status` after it."""
    check_job_status(job_dir(root, job))
    folder = plan_dir(root, job, n)
    status = plan_status(root, job, n)  # also the comp scan of the folder as it is now
    if status["state"] == "held":
        return status
    if status["state"] == "none":
        raise store.TrackerError(SENTENCES["no_plan"])
    row, kind = _target(status, body), body["kind"]
    if kind in ("answer", "draft") and answers.comp_held(root, {USER_FILE: body["text"]}):  # first: a scan that cannot run raises and leaves everything as it was
        return _hold(folder)  # one answer for both kinds: a yes/no that kept the plan would let a caller try figures one after the other
    if kind == "draft":
        _edit_draft(folder, row["draft"], body["id"], body["text"])
    else:
        section, value = {"answer": ("answers", body.get("text")), "approve": ("approvals", body.get("value")),
                          "choice": ("choices", body.get("value"))}[kind]
        fd = _locked(folder)
        try:
            _store_user(folder, section, body["id"], value)
        finally:
            os.close(fd)
    return plan_status(root, job, n)


def cmd_edit(root: Path, args) -> int:
    body = parse_body(sys.stdin.read(READ_CHARS + 1))
    print(json.dumps(edit_plan(root, args.job, number(args.n), body)))
    return EXIT_OK


# ---- resolve ---------------------------------------------------------------------------------------------------------------

def _job_file(job_folder: Path, pattern: re.Pattern | None, prefer_pdf: bool) -> str | None:
    """The name of the job's one plain file that matches `pattern` (a link is never one); for a cover letter the one `.pdf`, else the one `.txt`. No pattern (no owner file): no file."""
    if pattern is None:
        return None
    names =sorted(path.name for path in job_folder.iterdir() if pattern.fullmatch(path.name) and path.is_file() and not path.is_symlink())
    if prefer_pdf:
        pdfs = [name for name in names if name.endswith(".pdf")]
        names = pdfs if pdfs else names
    return names[0] if len(names) == 1 else None


class _Resolver:
    def __init__(self, root: Path, job: str, n: int, status: dict) -> None:
        self.status, self.folder, self.job_folder = status, plan_dir(root, job, n), job_dir(root, job)
        self.resume_name, self.cover_name = upload_names(root)
        self.fields, _slots = check.targets(self.folder)
        self.plan = {item["id"]: item for item in check.plan_rows(self.folder) if isinstance(item, dict) and isinstance(item.get("id"), str)}
        request = check.read_json(self.folder / REQUEST_FILE, "request")
        self.ats = request.get("ats") if isinstance(request, dict) and isinstance(request.get("ats"), str) else None
        self.user = read_user(self.folder)
        self.live = read_live_options(self.folder)  # the page's own option texts, which the run never saw (None for a plan minted without the file)
        self.bank = _load_bank(root)  # fixed sentences on a missing private file or an unreadable bank
        self.holds_figure = localdata.comp_literal_matcher(root, self.bank)

    def rows(self) -> list[dict]:
        out = []
        for item in self.status["rows"]:
            built = self.row(item)
            if built is not None:
                out.append(built)
        return out

    def row(self, item: dict) -> dict | None:
        ident, action = item["id"], item["action"]
        widget = self.fields[ident]["widget"] if ident in self.fields else "file"
        base = {"id": ident, "widget": widget, "action": action}
        if action == "bank":
            return self.bank_row(base, item, self.plan[ident], self.fields[ident])
        if action == "ask":
            text = self.user["answers"].get(ident)
            return {**base, "text": text, "source": "user"} if isinstance(text, str) and widget in TEXT_WIDGETS else None
        if action == "draft":
            draft = self.status["drafts"].get(str(item["draft"]))
            if self.user["approvals"].get(ident) is not True or draft is None or not isinstance(draft.get("text"), str):
                return None
            return {**base, "text": draft["text"], "source": "user" if draft["own"] else "generated"}
        if action == "attach" and self.plan[ident].get("file") in ("resume", "cover"):
            resume = self.plan[ident]["file"] == "resume"
            name = _job_file(self.job_folder, self.resume_name if resume else self.cover_name, prefer_pdf=not resume)
            return {**base, "file": name, "source": "file"} if name else None
        return None  # yours, copy, attach none

    def live_option(self, ident: str, field: dict, shown) -> str | None:
        """The text the page really has for the option the run (or the hint) named. `request.json` holds the masked texts the run saw; `options.json`
        holds the live ones in the same order. A plan minted before `options.json` existed has none: the shown text is used as it is. A text that
        is not one of the field's shown options, or lists that do not line up, gives None (the row is left out)."""
        if not isinstance(shown, str):
            return None
        if self.live is None:
            return shown
        options, live = field.get("options"), self.live.get(ident)
        if not isinstance(options, list) or live is None or len(live) != len(options) or shown not in options:
            return None
        return live[options.index(shown)]

    def bank_row(self, base: dict, item: dict, raw: dict, field: dict) -> dict | None:
        conflict = item.get("conflict")
        claude = conflict is not None and self.user["choices"].get(base["id"]) == "claude"
        exact = conflict is not None and not claude  # the exact hint wins unless the applicant switched to Claude's row
        key = conflict["hint_key"] if exact else raw["key"]
        entry = releasable(self.bank, key, self.holds_figure)
        if entry is None:
            return None
        out = {**base, "key": key, "value": entry.value}
        decided_by_run = claude
        if fillplan.picks_option(field):
            option = conflict.get("hint_option") if exact else raw.get("option")
            live = self.live_option(base["id"], field, option)
            if live is None:
                return None
            out["chosen_option"] = live
            if base["widget"] in COMBO_WIDGETS:
                out["option_texts"] = [live]  # what combo.js looks for in the open list: this one text, no other wording
            decided_by_run = claude or (not exact and option != fillplan.choose(field, entry, self.ats))
        elif base["widget"] in COMBO_WIDGETS:
            own = bank.option_texts(entry, self.ats)
            proposals = [] if exact else [text for text in raw.get("proposals", []) if isinstance(text, str)]
            texts = list(dict.fromkeys([*own, *proposals]))[:MAX_OPTION_TEXTS]
            if not texts:
                return None
            out["option_texts"] = texts
            decided_by_run = claude or any(text not in own for text in proposals)
        return {**out, "source": "claude-option" if decided_by_run else "bank"}


def resolve_plan(root: Path, job: str, n: int) -> tuple[int, dict]:
    """`(exit code, document)`: the executable plan `{"rows": [...]}` for a `ready` plan, else the status itself with exit 1."""
    check_job_status(job_dir(root, job))
    status = plan_status(root, job, n)
    if status["state"] != "ready":
        return EXIT_FINDINGS, status
    return EXIT_OK, {"rows": _Resolver(root, job, n, status).rows()}


def cmd_resolve(root: Path, args) -> int:
    code, document = resolve_plan(root, args.job, number(args.n))
    print(json.dumps(document))
    return code


# ---- clear -----------------------------------------------------------------------------------------------------------------

def clear(root: Path, job: str, n: int | None = None) -> None:
    """Remove `<job>/form-plans`, or with `n` only `<job>/form-plans/<n>` (the manager cancels one queued plan and must keep an earlier ready one). A link at
    that path is unlinked and what it leads to is left alone; inside the folder `shutil.rmtree` unlinks links, never follows them. With `n`, the
    `form-plans` folder itself must be a plain folder, and a missing plan is fine."""
    job_folder = job_dir(root, job)
    folder = job_folder / FORM_PLANS_DIR
    if n is not None:
        if isinstance(n, bool) or not isinstance(n, int) or not 1 <= n <= MAX_NUMBER:
            raise store.TrackerError(f"the plan number must be a whole number from 1 to {MAX_NUMBER}")
        folder = plans_folder(job_folder) / str(n)  # refuses a form-plans folder that is a link or leads out of the job folder
    try:
        if folder.is_symlink() or (os.path.lexists(folder) and not folder.is_dir()):
            folder.unlink()
        elif folder.is_dir():
            shutil.rmtree(folder)
    except OSError:
        raise store.TrackerError(SENTENCES["clear"]) from None


def clear_after_write(root: Path, job: str) -> None:
    """For `jf apply-record` and `jf dismiss`, after their own write succeeded: a failure is a warning on stderr, never a failed command."""
    try:
        clear(root, job)
    except store.TrackerError as exc:
        print(f"warning: {exc}", file=sys.stderr)


def cmd_clear(root: Path, args) -> int:
    n = None if args.n is None else number(args.n)
    clear(root, args.job, n)
    print(f"cleared: {args.job}" if n is None else f"cleared: {args.job} {n}")
    return EXIT_OK


def add_commands(inner) -> None:
    """Register `jf form-plan edit`, `resolve` and `clear` on the `form-plan` sub-parser."""
    p = inner.add_parser("edit", help="store an answer, a draft edit, an approval or a conflict choice (JSON on stdin), then print the plan status; for the manager")
    p.add_argument("job", help="a job id such as 2026-10-01-company-title (not a path)")
    p.add_argument("n", help="the plan number, 1 to 99")
    p.set_defaults(func=cmd_edit)
    p = inner.add_parser("resolve", help="the executable plan as JSON, with bank values, for a plan that is ready (else the status, exit 1); for the manager")
    p.add_argument("job")
    p.add_argument("n")
    p.set_defaults(func=cmd_resolve)
    p = inner.add_parser("clear", help="remove the job's form-plans folder, or with a plan number only form-plans/<n>")
    p.add_argument("job")
    p.add_argument("n", nargs="?", default=None, help="the plan number, 1 to 99 (omit to remove every plan of the job)")
    p.set_defaults(func=cmd_clear)
