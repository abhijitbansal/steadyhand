"""`jf form-plan check <job> <n>` and `jf form-plan status <job> <n>`: the checks on the plan a headless run writes for one application form.

The run writes `form-plans/<n>/plan.json` (`{"rows": [...]}`, one row per field and file slot of `request.json`) and, for each `draft` row,
`draft-<k>.md` with `draft-<k>.claims.yaml` (k 1 to 10). Nothing reaches the page unchecked.

- `check` is the run's own check, the counterpart of `jf answer-guard`: it prints `guard: clean`, or one `<rule>: <row id>` line per finding
  (exit 1), never a word of the plan, and does **not** scan for compensation (an answer from here about the figure would let the run bisect
  it). A row id on a line is one of `request.json`'s; a row with an unknown, missing or repeated id is `#<position>` (counted from 1).
  A draft's findings are the answer rules of `jobfinder/answers.py` (`find_problems`, the code `jf answer-guard` uses) named
  `draft-<k>:<answer rule>`, on the row of that draft.
- `status` is the manager's, the counterpart of `jf answer-status`: JSON `{state, rows, findings, drafts, user}` (`user` is `user.json`'s
  `{answers, approvals, choices}` as stored, empty for `none` and `held`, so the panel can restore what the applicant typed; every text in it was
  comp-scanned when it was written and is scanned again here) and the comp scan over the text the run wrote and the applicant's (`plan.json`, the
  draft and claims files, `user.json`, `draft-<k>.user.md`), never over the files `jf` wrote itself (`request.json` and the rest hold numbers copied
  from the form, such as a field's `maxLength`). A hit deletes `plan.json`, the draft files and the applicant's files and answers `held`. A scan that could not run is exit 2 with one fixed
  sentence, nothing deleted and nothing shown. The applicant's files are `user.json` and `draft-<k>.user.md` (`jf form-plan edit`; a draft
  with one is judged by the own-text rule of `jf answer-status`). State is `none` (no `plan.json` yet), `ready`, `needs-edits` or `held`. Rows carry no
  value; a `bank` row where `hint.json` had an exact `fill` and the plan chose another key (or another option, for a select or radio)
  carries `conflict: {hint_key, hint_option?}`: keys and option texts only. A row's `proposals` are left out of status (a type-ahead's
  first wording is likely the banked value the run was shown); `reason` is shown as data.

What a plan row may be (rules in `PLAN_RULES`):

- `bank` `{id, action, key, reason}` on a text, textarea, select, radio, react-select or typeahead field, naming a non-comp `fill`-policy key of
  `bank-index.json`. A select or radio carries `option`, one of its scanned options (with none scanned Fill cannot pick one: the row is `copy`, not `bank`). A react-select or typeahead carries `proposals`
  (one to five strings of at most 200 characters) and no `option`; a text or textarea carries neither. A field that `values.json` released
  under a key keeps it (`key-changed-after-release`, with `formplan_values.released`).
- `copy` `{id, action, key, reason}`: a non-comp key that is not `fill` policy, or a `fill` key on a widget that is not autofilled.
- `draft` `{id, action, draft, reason}` on a textarea, or a text field whose `maxLength` is 100 or more, at most ten per plan, each draft
  number once. The draft's length limit is the field's `maxLength` (at most the answer run's 2000), else 600.
- `ask` `{id, action, question, reason}` on a text or textarea field only (`ask-not-allowed` on a select, radio, react-select, typeahead or any other
  widget: the applicant's answer is typed into a text box, so a dropdown the bank cannot answer is `yours`): one line, at most 300 characters, no money
  amount, no grievance term. `check` judges nothing that
  depends on the comp figure or a bank value (its answer per question would tell the run where they are); `status` also requires the
  question to be unchanged by the request mask, and its comp scan over `plan.json` holds a plan that carries the figure.
- `attach` `{id, action, file, reason}` on a file slot, `file` one of `resume`, `cover`, `none`; resume and cover at most once each.
- `yours` `{id, action, reason}`. Every checkbox, every `[withheld]` label and every label or context (heading, help text) of `consent_labels.is_withheld_label` is `yours`.
- `reason` is one line of at most 120 characters on every row.

Exit codes: 0 ok, 1 findings (`check` only), 2 error (message on stderr).
"""
from __future__ import annotations

import json
import unicodedata
from dataclasses import dataclass, field as dc_field
from pathlib import Path

from . import answers, bank, export, fillplan, guard, localdata, private_answers, store
from .formplan import EXIT_FINDINGS, EXIT_OK, check_job_status, job_dir, must_be_yours, number, plan_dir
from .formplan_request import BANK_INDEX_FILE, HINT_FILE, MAX_BODY_BYTES, REQUEST_FILE, WITHHELD
from .formplan_values import PLAN_FILE, released

PLAN_ACTIONS = ("bank", "copy", "draft", "ask", "attach", "yours")
PLAN_RULES = (
    "unknown-row", "missing-row", "bad-row", "bad-reason", "unknown-key", "key-not-fill", "comp-key", "copy-of-fill-key",
    "option-not-offered", "bad-proposals", "widget-not-fillable", "bad-file", "file-twice", "not-a-file-slot", "must-be-yours",
    "bad-question", "ask-not-allowed", "too-many-drafts", "draft-not-allowed", "key-changed-after-release",
)  # plus `draft-<k>:<rule>` for each of answers.ANSWER_RULES (see `draft_rule`)
MAX_DRAFTS = 10
MAX_QUESTION, MAX_REASON = 300, 120
MAX_PROPOSALS, MAX_PROPOSAL = 5, 200
DEFAULT_DRAFT_CHARS, MIN_DRAFT_MAXLENGTH = 600, 100
FILES = ("resume", "cover", "none")
DRAFT_WIDGETS = frozenset({"text", "textarea"})
ASK_WIDGETS = frozenset({"text", "textarea"})  # `formplan_user.TEXT_WIDGETS`: an answered `ask` is typed only into these
OPTION_WIDGETS, COMBO_WIDGETS, FILLABLE_WIDGETS = fillplan.OPTION_WIDGETS, fillplan.COMBO_WIDGETS, fillplan.FILLABLE_WIDGETS
DRAFT_FILE, CLAIMS_FILE = "draft-{k}.md", "draft-{k}.claims.yaml"
USER_DRAFT_FILE, USER_FILE = "draft-{k}.user.md", "user.json"  # the applicant's edit of a draft and the applicant's answers, approvals and choices (`jf form-plan edit`)
_COMMON = {"id", "action", "reason"}
ROW_KEYS = {  # action -> (keys it may carry, keys it must carry besides the common ones)
    "bank": (_COMMON | {"key", "option", "proposals"}, {"key"}),
    "copy": (_COMMON | {"key"}, {"key"}),
    "draft": (_COMMON | {"draft"}, {"draft"}),
    "ask": (_COMMON | {"question"}, {"question"}),
    "attach": (_COMMON | {"file"}, {"file"}),
    "yours": (_COMMON, set()),
}
SENTENCES = {
    "plan": "plan.json is missing or not JSON of the expected shape",
    "request": "request.json is missing or not readable",
    "hint": "hint.json is missing or not readable",
    "index": "bank-index.json is missing or not readable",
    "bank": "answer bank invalid; run jf bank check",
}


def draft_rule(k: int, rule: str) -> str:
    return f"draft-{k}:{rule}"


@dataclass
class _Review:
    findings: list[tuple[str, str]] = dc_field(default_factory=list)
    rows: list[dict] = dc_field(default_factory=list)  # the rows with a known id and a known action, reduced to their plain fields
    drafts: dict[int, dict] = dc_field(default_factory=dict)
    fields: dict[str, dict] = dc_field(default_factory=dict)

    def add(self, rule: str, ident: str) -> None:
        if (rule, ident) not in self.findings:
            self.findings.append((rule, ident))


# ---- reading the folder ----------------------------------------------------------------------------------------------------

def _read_json(path: Path, kind: str):
    """The parsed file, or a fixed-sentence TrackerError when it is absent, a link, not a plain file, too big or not JSON."""
    try:
        if path.is_symlink() or not path.is_file() or path.stat().st_size > MAX_BODY_BYTES:
            raise store.TrackerError(SENTENCES[kind])
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise store.TrackerError(SENTENCES[kind]) from None


def _folder(root: Path, job: str, n: int) -> Path:
    folder = plan_dir(root, job, n)
    if not folder.is_dir():
        raise store.TrackerError(SENTENCES["request"])
    return folder


def _targets(folder: Path) -> tuple[dict[str, dict], dict[str, dict]]:
    """(fields by id, slots by id) of `request.json`, in file order."""
    data = _read_json(folder / REQUEST_FILE, "request")
    fields, slots = (data.get(name) if isinstance(data, dict) else None for name in ("fields", "slots"))
    if not isinstance(fields, list) or not isinstance(slots, list):
        raise store.TrackerError(SENTENCES["request"])
    keep = lambda items: {item["id"]: item for item in items if isinstance(item, dict) and isinstance(item.get("id"), str)}  # noqa: E731
    return keep(fields), keep(slots)


def _bank_index(folder: Path) -> dict[str, dict]:
    data = _read_json(folder / BANK_INDEX_FILE, "index")
    if not isinstance(data, list):
        raise store.TrackerError(SENTENCES["index"])
    return {item["key"]: item for item in data if isinstance(item, dict) and isinstance(item.get("key"), str)}


def _tracked_keys(root: Path) -> set[str]:
    """Every key of the bank, read through `bank.load_merged` (the raw loader is pinned to a few callers; a missing private file is fine here,
    only the keys are used): a key that is here but not in `bank-index.json` is a comp entry or one holding the figure."""
    if not (Path(root) / bank.BANK_PATH).is_file():
        return set()
    try:
        return {entry.key for entry in bank.load_merged(root, missing_ok=True).entries}
    except private_answers.PrivateAnswersError as exc:
        raise store.TrackerError(private_answers.explain(exc)) from None
    except bank.BankError:
        raise store.TrackerError(SENTENCES["bank"]) from None


def _plan_rows(folder: Path) -> list:
    data = _read_json(folder / PLAN_FILE, "plan")
    rows = data.get("rows") if isinstance(data, dict) else None
    if not isinstance(rows, list):
        raise store.TrackerError(SENTENCES["plan"])
    return rows


# ---- the rules -------------------------------------------------------------------------------------------------------------

_must_be_yours = must_be_yours  # the one rule lives in formplan.py, where `jf form-plan values` shares it


def _reason_ok(reason) -> bool:
    return isinstance(reason, str) and bool(reason.strip()) and len(reason) <= MAX_REASON and len(reason.splitlines()) == 1


def _proposals_ok(value) -> bool:
    return (isinstance(value, list) and 1 <= len(value) <= MAX_PROPOSALS
            and all(isinstance(item, str) and item.strip() and len(item) <= MAX_PROPOSAL for item in value))


def _row_shape_ok(row: dict, action) -> bool:
    if not isinstance(action, str) or action not in ROW_KEYS:  # a list or dict action is unhashable: never test it against the table
        return False
    allowed, required = ROW_KEYS[action]
    return set(row) <= allowed and required <= set(row)


class _Checker:
    def __init__(self, root: Path, job: str, n: int, folder: Path, full_mask: bool = False) -> None:
        self.root, self.folder, self.full_mask = root, folder, full_mask
        self.fields, self.slots = _targets(folder)
        self.index, self.tracked = _bank_index(folder), _tracked_keys(root)
        self.released = released(root, job, n)
        self.review = _Review(fields=self.fields)
        self.draft_rows = 0
        self.draft_numbers: set[int] = set()
        self.attached: dict[str, list[str]] = {}
        self._mask = self._config = None

    def question_ok(self, question) -> bool:
        """One line of 1 to 300 characters with no money amount and no grievance term. `check` judges nothing that depends on the comp figure or
        a bank value (the whole request mask would: its answer per question would tell the run where the figure is); `status` adds that mask,
        and its comp scan over `plan.json` holds a plan that carries the figure."""
        if not isinstance(question, str) or not 1 <= len(question) <= MAX_QUESTION or len(question.splitlines()) != 1:
            return False
        if export.redact_amounts(question) != question or guard.money_amounts(unicodedata.normalize("NFKC", question)):
            return False
        if guard.grievance_hits(question, self.guard_config()):
            return False
        return not self.full_mask or self.mask()(question) == question

    def guard_config(self):
        if self._config is None:
            try:
                self._config = guard.load_config(self.root)
            except ValueError:
                raise store.TrackerError("guard config invalid; run jf validate") from None
        return self._config

    def mask(self):
        if self._mask is None:
            try:
                self._mask = localdata.request_text_masker(self.root)
            except ValueError as exc:
                raise store.TrackerError(str(exc)) from None  # a fixed message: the bank or the private file cannot be read
        return self._mask

    # -- keys
    def key_rule(self, key, want_fill: bool) -> str | None:
        """The rule a key breaks: bank rows need a `fill` key, copy rows anything but the comp entry (`want_fill` False)."""
        if not isinstance(key, str):
            return "bad-row"
        entry = self.index.get(key)
        if entry is None:
            return "comp-key" if key in self.tracked else "unknown-key"
        return "key-not-fill" if want_fill and entry.get("policy") != "fill" else None

    # -- one row
    def row(self, ident: str, target: dict, is_slot: bool, row: dict, action: str) -> None:
        add = lambda rule: self.review.add(rule, ident)  # noqa: E731
        if is_slot and action not in ("attach", "yours"):
            add("widget-not-fillable")
            return
        widget = target.get("widget")
        if action == "bank":
            self.bank_row(ident, target, row, widget)
        elif action == "copy":
            rule = self.key_rule(row["key"], want_fill=False)
            entry = self.index.get(row["key"]) if isinstance(row["key"], str) else None
            if rule:
                add(rule)
            elif entry is not None and entry.get("policy") == "fill" and self.autofilled(target, widget):
                add("copy-of-fill-key")
        elif action == "draft":
            self.draft_row(ident, target, row, widget)
        elif action == "ask":
            if not self.question_ok(row["question"]):
                add("bad-question")
            if widget not in ASK_WIDGETS:  # `resolve` carries an answered `ask` only for a text or textarea: nothing else could be filled with it
                add("ask-not-allowed")
        elif action == "attach":
            file = row["file"]
            if not isinstance(file, str) or file not in FILES:
                add("bad-file")
            elif file != "none":
                self.attached.setdefault(file, []).append(ident)
            if not is_slot:
                add("not-a-file-slot")

    @staticmethod
    def autofilled(target: dict, widget) -> bool:
        """Whether Fill can type into this field: a fillable widget, and (as `fill-plan` has it, fillplan.py) a select or radio with scanned options."""
        options = target.get("options")
        if widget in OPTION_WIDGETS and not (isinstance(options, list) and options):
            return False
        return widget in FILLABLE_WIDGETS

    def bank_row(self, ident: str, target: dict, row: dict, widget) -> None:
        add = lambda rule: self.review.add(rule, ident)  # noqa: E731
        if widget not in FILLABLE_WIDGETS:
            add("widget-not-fillable")
        rule = self.key_rule(row["key"], want_fill=True)
        if rule:
            add(rule)
        elif isinstance(row["key"], str) and self.released.get(ident) not in (None, row["key"]):
            add("key-changed-after-release")
        options = target.get("options")
        scanned = isinstance(options, list) and bool(options)
        if fillplan.picks_option(target):  # a select, radio or read dropdown names the scanned option it means; a select or radio with none scanned cannot be picked from, so the row is `copy`
            if not scanned or not isinstance(row.get("option"), str) or row["option"] not in options:
                add("option-not-offered")
        elif "option" in row:
            add("option-not-offered")
        if widget in COMBO_WIDGETS and not fillplan.picks_option(target):
            if not _proposals_ok(row.get("proposals")):
                add("bad-proposals")
        elif "proposals" in row:
            add("bad-proposals")

    def draft_row(self, ident: str, target: dict, row: dict, widget) -> None:
        add = lambda rule: self.review.add(rule, ident)  # noqa: E731
        k = row["draft"]
        if isinstance(k, bool) or not isinstance(k, int) or k < 1 or k in self.draft_numbers:
            add("bad-row")
            return
        self.draft_numbers.add(k)
        self.draft_rows += 1
        if k > MAX_DRAFTS or self.draft_rows > MAX_DRAFTS:
            add("too-many-drafts")
            return
        max_length = target.get("maxLength")
        sized = isinstance(max_length, int) and not isinstance(max_length, bool)
        if widget not in DRAFT_WIDGETS or (sized and max_length < MIN_DRAFT_MAXLENGTH) or (widget == "text" and not sized):
            add("draft-not-allowed")
            return
        limit = min(max_length, answers.MAX_MAX_CHARS) if sized else DEFAULT_DRAFT_CHARS
        draft = answers.read_text(self.folder / DRAFT_FILE.format(k=k))
        text, own = answers.shown(draft, answers.read_text(self.folder / USER_DRAFT_FILE.format(k=k)))  # the own-text rule of `jf answer-status`
        problems = answers.find_problems(self.root, text, answers.read_text(self.folder / CLAIMS_FILE.format(k=k)), limit, edited=own)
        for rule in problems:
            add(draft_rule(k, rule))
        self.review.drafts[k] = {
            "state": "needs-edits" if problems else "ready",
            "findings": [{"rule": rule, "claims": claims} for rule, claims in problems.items()],
            "text": text, "own": own,
        }

    # -- the whole plan
    def run(self, rows: list) -> _Review:
        seen: set[str] = set()
        for position, item in enumerate(rows, start=1):
            ident = item.get("id") if isinstance(item, dict) else None
            is_slot = isinstance(ident, str) and ident in self.slots
            target = (self.slots if is_slot else self.fields).get(ident) if isinstance(ident, str) else None
            if target is None or ident in seen:
                self.review.add("unknown-row", f"#{position}")
                continue
            seen.add(ident)
            action = item.get("action")
            if not _reason_ok(item.get("reason")):
                self.review.add("bad-reason", ident)
            if not _row_shape_ok(item, action):
                self.review.add("bad-row", ident)
                continue
            self.review.rows.append(item)
            if action != "yours" and _must_be_yours(target, is_slot):
                self.review.add("must-be-yours", ident)
                continue
            self.row(ident, target, is_slot, item, action)
        for ident in (*self.fields, *self.slots):
            if ident not in seen:
                self.review.add("missing-row", ident)
        for file, idents in self.attached.items():
            if len(idents) > 1:
                for ident in idents:
                    self.review.add("file-twice", ident)
        return self.review


def review(root: Path, job: str, n: int) -> _Review:
    folder = _folder(root, job, n)
    return _Checker(root, job, n, folder).run(_plan_rows(folder))


def check_plan(root: Path, job: str, n: int) -> list[tuple[str, str]]:
    """`(rule, row id)` for every finding of the plan in `form-plans/<n>/plan.json`, in row order. No comp scan, and never a word of the plan."""
    check_job_status(job_dir(root, job))
    return review(root, job, n).findings


# ---- status ----------------------------------------------------------------------------------------------------------------

def _plain_row(row: dict, mask, question_flagged: bool) -> dict:
    """The row's own fields, each only if it has the shape the schema gives it (nothing else is carried). Text the run wrote goes through the
    request mask (money becomes `[amount]`, a bank literal, the figure or a grievance term makes it `[withheld]`); a question that was
    flagged is replaced whole."""
    out = {key: row[key] if key in ("id", "action") else mask(row[key])
           for key in ("id", "action", "key", "option", "file", "question", "reason") if isinstance(row.get(key), str)}
    if question_flagged and "question" in out:
        out["question"] = WITHHELD
    if isinstance(row.get("draft"), int) and not isinstance(row.get("draft"), bool) and row["draft"] >= 1:  # a draft number below 1 is `bad-row`; the manager's parser takes 1 and up only
        out["draft"] = row["draft"]
    return out  # `proposals` stay out: a type-ahead's first wording is likely the bank value the run was shown; the values route builds the executable plan


def _hints(folder: Path) -> dict[str, dict]:
    data = _read_json(folder / HINT_FILE, "hint")
    if not isinstance(data, list):
        raise store.TrackerError(SENTENCES["hint"])
    return {item["id"]: item for item in data if isinstance(item, dict) and isinstance(item.get("id"), str)}


def _conflict(row: dict, field: dict, hint: dict | None) -> dict | None:
    """`{hint_key, hint_option?}` when `hint.json` had an exact `fill` for this field and the bank row chose another key or option."""
    if row.get("action") != "bank" or hint is None or hint.get("action") != "fill" or not isinstance(hint.get("key"), str):
        return None
    option = hint.get("chosen_option") if fillplan.picks_option(field) and isinstance(hint.get("chosen_option"), str) else None
    differs = row.get("key") != hint["key"] or (option is not None and isinstance(row.get("option"), str) and row["option"] != option)
    if not differs:
        return None
    return {"hint_key": hint["key"], **({"hint_option": option} if option is not None else {})}


def _scanned_texts(folder: Path) -> dict[str, str]:
    """The text the comp scan reads: the files the run wrote and the applicant's (`_run_files`), as `jf answer-status` scans only an answer's own files.
    The files `jf` wrote itself (`request.json`, `hint.json`, `bank-index.json`, `values.json`) are not scanned: they hold numbers copied from the form
    (a field's `maxLength`) and bank rows `jf` chose to release, so a form whose `maxlength` equals the figure would otherwise hold every plan of it."""
    texts = {}
    for path in _run_files(folder):
        text = answers.read_text(path)
        if text is not None:
            texts[path.name] = text
    return texts


def _run_files(folder: Path) -> list[Path]:
    """The files a comp hit deletes: the run's (`plan.json`, the draft and claims files) and the applicant's (`user.json`, `draft-<k>.user.md`)."""
    return [path for path in sorted(folder.iterdir())
            if path.name in (PLAN_FILE, USER_FILE) or (path.name.startswith("draft-") and path.name.endswith((".md", ".claims.yaml")))]


def _status(state: str, rows=(), findings=(), drafts=None, user=None) -> dict:
    return {"state": state, "rows": list(rows), "findings": list(findings), "drafts": drafts or {},
            "user": user or {"answers": {}, "approvals": {}, "choices": {}}}


def plan_status(root: Path, job: str, n: int) -> dict:
    """`{state, rows, findings, drafts, user}`; see the module text. A comp hit deletes the plan and drafts; a scan that cannot run raises."""
    from .formplan_user import read_user  # formplan_user imports this module: the name is needed only once a plan is read
    folder = _folder(root, job, n)
    written = _run_files(folder)
    if written and answers.comp_held(root, _scanned_texts(folder)):
        for path in written:
            path.unlink(missing_ok=True)
        return _status("held")
    if not (folder / PLAN_FILE).exists():
        return _status("none")
    checker = _Checker(root, job, n, folder, full_mask=True)
    result = checker.run(_plan_rows(folder))
    hints = _hints(folder)
    rows = []
    for item in result.rows:
        plain = _plain_row(item, checker.mask(), ("bad-question", item["id"]) in result.findings)
        conflict = _conflict(item, result.fields.get(item["id"], {}), hints.get(item["id"]))
        rows.append({**plain, "conflict": conflict} if conflict else plain)
    grouped: dict[str, list[str]] = {}
    for rule, ident in result.findings:
        grouped.setdefault(rule, []).append(ident)
    findings = [{"rule": rule, "rows": idents} for rule, idents in grouped.items()]
    return _status("needs-edits" if findings else "ready", rows, findings, {str(k): v for k, v in sorted(result.drafts.items())}, read_user(folder))


plan_rows, targets, hints, blank_status, read_json = _plan_rows, _targets, _hints, _status, _read_json  # public names for `jf form-plan edit` and `resolve` (formplan_user.py)


# ---- commands --------------------------------------------------------------------------------------------------------------

def cmd_check(root: Path, args) -> int:
    findings = check_plan(root, args.job, number(args.n))
    print("\n".join(f"{rule}: {ident}" for rule, ident in findings) if findings else "guard: clean")
    return EXIT_FINDINGS if findings else EXIT_OK


def cmd_status(root: Path, args) -> int:
    print(json.dumps(plan_status(root, args.job, number(args.n))))
    return EXIT_OK


def add_commands(inner) -> None:
    """Register `jf form-plan check` and `jf form-plan status` on the `form-plan` sub-parser."""
    p = inner.add_parser("check", help="check plan.json and its drafts by rule name and row id only (no excerpts, no comp scan); for headless runs")
    p.add_argument("job", help="a job id such as 2026-10-01-company-title (not a path)")
    p.add_argument("n", help="the plan number, 1 to 99")
    p.set_defaults(func=cmd_check)
    p = inner.add_parser("status", help="the checked plan as JSON, with the comp scan (a hit deletes the plan and drafts); for the manager")
    p.add_argument("job")
    p.add_argument("n")
    p.set_defaults(func=cmd_status)
