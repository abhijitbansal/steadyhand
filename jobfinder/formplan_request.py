"""`jf form-plan request <job>`: a scanned application form (JSON on stdin) in, `form-plans/<n>/` out; prints `n`.

Writes four files; the headless run reads the first three and nothing else about the form (it never reads `options.json`):

- `request.json`: the inventory, masked as a search request is masked (`localdata.request_text_masker`: money becomes `[amount]`; a field or
  slot label that holds a guarded bank literal, the comp figure or a grievance term refuses the WHOLE request, exit 2 with one fixed sentence and
  nothing written, because each such label would be a row that must be `yours`, and a partial request would let one start test many guesses at the
  figure; a withheld option or context is dropped). Options that read the same after the mask get ` (option N)` (see `_mask_options`). The page
  address keeps its scheme, host and path only. Before any of this, a job with every plan number used is refused (that refusal says nothing about the form).
- `options.json`: `{field id: [live option text, ...]}`, parallel to each field's `options` in `request.json` (same order, the same options kept), for
  `jf form-plan resolve` only: it maps the option the run chose back to the text the page really has. jf's own file, like `hint.json`.
- `hint.json`: `fillplan.plan` on the same masked fields, as `{id, action, key, chosen_option, reason}` rows. `value` and `option_texts` are
  never written (a combo's `option_texts` carry the banked value), and `chosen_option` is kept only for a select or radio.
- `bank-index.json`: `[{key, question, labels, policy, has_value}]`, no values; the comp entry and any entry found holding the comp figure
  are left out (`bank.guarded`, the treatment the bank listing relies on).

A missing private answers file, or an unreadable bank, refuses with exit 2 and a fixed sentence: a plan made without the guard text would let a
value through.

Exit codes: 0 ok, 2 error.
"""
from __future__ import annotations

import json
import os
import secrets
import sys
import unicodedata
from collections import Counter
from pathlib import Path
from urllib.parse import urlsplit

from . import bank, export, fillplan, guard, localdata, private_answers, store
from .formplan import EXIT_OK, MAX_NUMBER, check_job_status, job_dir, plan_dir, plans_folder, write_whole

MAX_FIELDS, MAX_SLOTS = 150, 20
MAX_LABEL, MAX_OPTIONS, MAX_OPTION, MAX_CONTEXT = 1000, 200, 200, 300
MAX_ID, MAX_WIDGET, MAX_ACCEPT, MAX_HINTS, MAX_HINT = 100, 50, 200, 10, 200
MAX_BODY_BYTES = 512 * 1024
MAX_PAGE_LENGTH = 1_000_000  # the most a field's `maxLength` may claim
REQUEST_FILE, HINT_FILE, BANK_INDEX_FILE, OPTIONS_FILE = "request.json", "hint.json", "bank-index.json", "options.json"
WITHHELD = localdata.WITHHELD
FIELD_KEYS = frozenset({"id", "label", "widget", "required", "options", "maxLength", "context"})
SLOT_KEYS = frozenset({"id", "label", "accept", "hints", "has_file"})
TOP_KEYS = frozenset({"url", "ats", "fields", "slots"})
VALUE_WIDGETS = frozenset({"select", "radio"})  # the only widgets whose chosen option the hint keeps
SENTENCES = {
    "body": "the form inventory is not readable JSON of the expected shape",
    "size": f"the form inventory is over {MAX_BODY_BYTES // 1024} KB",
    "fields": f"the form has more than {MAX_FIELDS} fields",
    "slots": f"the form has more than {MAX_SLOTS} file slots",
    "label": f"a label is over {MAX_LABEL} characters",
    "options": f"a field has more than {MAX_OPTIONS} options",
    "option": f"an option is over {MAX_OPTION} characters",
    "context": f"a context is over {MAX_CONTEXT} characters",
    "url": "the page address is not an http or https address",
    "empty": "the form has no fields or file slots",
    "withheld": "a label holds text that may not be sent to a planning run; the form was not planned",
    "id": "a field or slot id is missing, repeated, too long or holds white space",
    "bank": "answer bank invalid; run jf bank check",
    "bank_text": "a bank entry's key, question or label holds text that may not be sent to a planning run; run jf local-data",
    "live_options": "options.json is not readable",
}


def _refuse(kind: str) -> store.TrackerError:
    return store.TrackerError(SENTENCES[kind])


# ---- reading and checking the inventory ------------------------------------------------------------------------------------

def _text(value, limit: int, kind: str) -> str:
    if not isinstance(value, str):
        raise _refuse("body")
    if len(value) > limit:
        raise _refuse(kind)
    return value


def _id(value, seen: set) -> str:
    if not isinstance(value, str) or not 1 <= len(value) <= MAX_ID or value in seen or any(c.isspace() or not c.isprintable() for c in value):
        raise _refuse("id")
    seen.add(value)
    return value


def _string_list(value, count: int, limit: int, count_kind: str, item_kind: str) -> list[str] | None:
    if value is None:
        return None
    if not isinstance(value, list):
        raise _refuse("body")
    if len(value) > count:
        raise _refuse(count_kind)
    return [_text(item, limit, item_kind) for item in value]


def _field(raw, seen: set) -> dict:
    if not isinstance(raw, dict) or not set(raw) <= FIELD_KEYS:
        raise _refuse("body")
    required, max_length = raw.get("required", False), raw.get("maxLength")
    if not isinstance(required, bool) or not (max_length is None or (isinstance(max_length, int) and not isinstance(max_length, bool) and 0 <= max_length <= MAX_PAGE_LENGTH)):
        raise _refuse("body")
    context = raw.get("context")
    return {
        "id": _id(raw.get("id"), seen),
        "label": _text(raw.get("label"), MAX_LABEL, "label"),
        "widget": _text(raw.get("widget"), MAX_WIDGET, "body"),
        "required": required,
        "options": _string_list(raw.get("options"), MAX_OPTIONS, MAX_OPTION, "options", "option"),
        "maxLength": max_length,
        "context": None if context is None else _text(context, MAX_CONTEXT, "context"),
    }


def _slot(raw, seen: set) -> dict:
    if not isinstance(raw, dict) or not set(raw) <= SLOT_KEYS or not isinstance(raw.get("has_file", False), bool):
        raise _refuse("body")
    accept = raw.get("accept")
    return {
        "id": _id(raw.get("id"), seen),
        "label": _text(raw.get("label"), MAX_LABEL, "label"),
        "accept": None if accept is None else _text(accept, MAX_ACCEPT, "body"),
        "hints": _string_list(raw.get("hints"), MAX_HINTS, MAX_HINT, "body", "body") or [],
        "has_file": raw.get("has_file", False),
    }


def _clean_url(raw) -> str:
    """Scheme, host and path only: no credentials, port, query or fragment."""
    if not isinstance(raw, str):
        raise _refuse("url")
    try:
        parts = urlsplit(raw.strip())
        host = parts.hostname
    except ValueError:
        raise _refuse("url") from None
    if parts.scheme.lower() not in ("http", "https") or not host:
        raise _refuse("url")
    return f"{parts.scheme.lower()}://{host}{parts.path}"


def parse_inventory(text: str) -> dict:
    """The stdin body as `{url, ats, fields, slots}`, every cap checked, and every field and slot rebuilt key by key (nothing else is carried)."""
    if len(text.encode("utf-8")) > MAX_BODY_BYTES:
        raise _refuse("size")
    try:
        data = json.loads(text)
    except ValueError:
        raise _refuse("body") from None
    if not isinstance(data, dict) or not set(data) <= TOP_KEYS or not isinstance(data.get("fields"), list):
        raise _refuse("body")
    raw_slots = data.get("slots") or []
    if not isinstance(raw_slots, list):
        raise _refuse("body")
    if len(data["fields"]) > MAX_FIELDS:
        raise _refuse("fields")
    if len(raw_slots) > MAX_SLOTS:
        raise _refuse("slots")
    ats = data.get("ats")
    if ats is not None and (not isinstance(ats, str) or not 1 <= len(ats) <= MAX_WIDGET):
        raise _refuse("body")
    seen: set = set()
    fields = [_field(item, seen) for item in data["fields"]]
    slots = [_slot(item, seen) for item in raw_slots]
    if not fields and not slots:
        raise _refuse("empty")
    return {"url": _clean_url(data.get("url")), "ats": ats, "fields": fields, "slots": slots}


# ---- masking ---------------------------------------------------------------------------------------------------------------

def _mask_options(live: list[str], mask) -> tuple[list[str], list[str]]:
    """`(shown, kept_live)`, parallel lists. A withheld option is dropped from both. Money in an option is masked, so two options can read the same
    (`1,001-5,000 employees` and `5,001-10,000 employees`): every member of such a group gets ` (option N)` (N the 1-based place among the kept
    options), so the run can tell them apart; `resolve` maps its choice back to the live text through `options.json`."""
    kept = [(masked, text) for text in live for masked in (mask(text),) if masked != WITHHELD]
    shown = [masked for masked, _ in kept]
    counts = Counter(shown)
    if any(count > 1 for count in counts.values()):
        shown = [f"{masked} (option {place})" if counts[masked] > 1 else masked for place, masked in enumerate(shown, start=1)]
        if len(set(shown)) < len(shown):  # a suffixed text equals another option: suffix them all (each ends in its own place, so none can repeat)
            shown = [f"{masked} (option {place})" for place, (masked, _) in enumerate(kept, start=1)]
    return shown, [text for _, text in kept]


def _mask_field(field: dict, mask) -> tuple[dict, list[str] | None]:
    """The masked field and the live texts of its kept options (None when it has no scanned options)."""
    label = mask(field["label"])
    if label == WITHHELD:
        return {**field, "label": WITHHELD, "options": None, "context": None}, None
    options, live = (None, None) if field["options"] is None else _mask_options(field["options"], mask)
    context = None if field["context"] is None else mask(field["context"])
    return {**field, "label": label, "options": options, "context": None if context == WITHHELD else context}, live


def _mask_slot(slot: dict, mask) -> dict:
    label = mask(slot["label"])
    if label == WITHHELD:
        return {**slot, "label": WITHHELD, "accept": None, "hints": []}
    accept = None if slot["accept"] is None else mask(slot["accept"])
    return {**slot, "label": label, "accept": None if accept == WITHHELD else accept, "hints": [m for m in map(mask, slot["hints"]) if m != WITHHELD]}


def _masked(root: Path, inventory: dict) -> tuple[dict, dict[str, list[str]]]:
    """`(request, live_options)`: the masked inventory the run reads, and `{field id: live option texts}` for `options.json` (jf's own file)."""
    mask = localdata.request_text_masker(root)  # ValueError with a fixed message when the bank or the private file cannot be read
    for item in (*inventory["fields"], *inventory["slots"]):
        if mask(item["id"]) != item["id"]:
            raise _refuse("withheld")  # an id is the join key: it is never rewritten, so one that the mask would change is refused, with the one sentence every mask refusal gives (the panel keeps its slot for it; a separate sentence would be a free guess at the figure)
    path = urlsplit(inventory["url"]).path
    url = inventory["url"] if mask(path) == path else inventory["url"][: -len(path)]  # a path the mask would change goes, the host stays
    pairs = [_mask_field(f, mask) for f in inventory["fields"]]
    fields = [masked for masked, _ in pairs]
    slots = [_mask_slot(s, mask) for s in inventory["slots"]]
    if any(item["label"] == WITHHELD for item in (*fields, *slots)):
        raise _refuse("withheld")  # the whole form, nothing written: a withheld label is a row that must be `yours`, and a partial request would let one start test many guesses at the figure
    live = {masked["id"]: texts for masked, texts in pairs if texts is not None}
    return {"url": url, "ats": inventory["ats"], "fields": fields, "slots": slots}, live


# ---- the hint and the bank index -------------------------------------------------------------------------------------------

def _load_bank(root: Path) -> bank.Bank:
    """The bank readers see (comp entry's value from the private file; an entry holding the figure is a comp entry). Fixed sentences on failure."""
    if not (Path(root) / bank.BANK_PATH).is_file():
        return bank.Bank(entries=())
    try:
        return bank.load_guarded(root)
    except private_answers.PrivateAnswersError as exc:
        raise store.TrackerError(private_answers.explain(exc)) from None
    except bank.BankError:
        raise _refuse("bank") from None


def build_hint(fields: list[dict], ats: str | None, the_bank: bank.Bank) -> list[dict]:
    """`fillplan.plan` on the masked fields, values and `option_texts` removed; `chosen_option` only for a select or radio."""
    plain = [{"id": f["id"], "label": f["label"], "widget": f["widget"], "options": f["options"]} for f in fields]
    try:
        planned = fillplan.plan(plain, ats, bank=the_bank)
    except bank.BankError:
        raise _refuse("body") from None  # the planner's message quotes a field id
    return [
        {"id": item["id"], "action": item["action"], "key": item["key"],
         "chosen_option": item["chosen_option"] if item["widget"] in VALUE_WIDGETS else None, "reason": item["reason"]}
        for item in planned
    ]


def build_bank_index(root: Path, the_bank: bank.Bank) -> list[dict]:
    """The bank listing without values. Key, question and labels get the checks `jf local-data`'s audit puts on the bank listing: the comp
    figure (any spelling the draft scan knows) in one of them refuses the whole request, as `jf local-data` exits 2 on it, with a fixed sentence
    that names no text; money in a question or label becomes `[amount]` (the audit would abort there; a plan request masks instead). A key is
    never rewritten, so money in one refuses."""
    has_comp = localdata.comp_literal_matcher(root, the_bank)

    def clean(text: str) -> str:
        if has_comp(text):
            raise _refuse("bank_text")  # judged on the text as written: masking money first would hide a figure written as `$<figure>`
        masked = export.redact_amounts(text)
        if guard.money_amounts(unicodedata.normalize("NFKC", masked)):
            raise _refuse("bank_text")  # a spelling the mask does not know
        return masked

    rows = []
    for row in localdata.bank_rows(the_bank):
        if row["comp"]:
            continue
        if clean(row["key"]) != row["key"]:
            raise _refuse("bank_text")
        rows.append({"key": row["key"], "question": clean(row["question"]), "labels": [clean(label) for label in row["labels"]],
                     "policy": row["policy"], "has_value": row["has_value"]})
    return rows


# ---- minting ---------------------------------------------------------------------------------------------------------------

def _dump(data) -> str:
    return json.dumps(data, indent=2, ensure_ascii=False) + "\n"


def read_live_options(folder: Path) -> dict[str, list[str]] | None:
    """`options.json` as `{field id: [live option text]}`; None when the file is absent (a plan minted before it existed). Anything else that is not
    that shape (a link, too big, not JSON) is a fixed-sentence error."""
    path = folder / OPTIONS_FILE
    if not os.path.lexists(path):
        return None
    try:
        if path.is_symlink() or not path.is_file() or path.stat().st_size > MAX_BODY_BYTES:
            raise _refuse("live_options")
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise _refuse("live_options") from None
    if not isinstance(data, dict) or not all(isinstance(k, str) and isinstance(v, list) and all(isinstance(t, str) for t in v) for k, v in data.items()):
        raise _refuse("live_options")
    return data


def _all_used() -> store.TrackerError:
    return store.TrackerError(f"all {MAX_NUMBER} plan numbers of this job are used")


def _require_free_number(root: Path, job: str) -> None:
    """Refuse when every plan number holds a request. A number is free when its `request.json` is absent (the same test the minting loop makes)."""
    if not any(not os.path.lexists(plan_dir(root, job, n) / REQUEST_FILE) for n in range(1, MAX_NUMBER + 1)):
        raise _all_used()


def make_request(root: Path, job: str, inventory: dict) -> int:
    """Write the next free `form-plans/<n>/` (request, hint and bank index) and return n. `inventory` is the parsed stdin body (`parse_inventory`).
    Refuses a job that is not `tailored`. A number is free when its `request.json` is absent; files an earlier plan of that number left are
    cleared before the new request appears."""
    folder = job_dir(root, job)
    check_job_status(folder)
    _require_free_number(root, job)  # BEFORE the mask: this refusal must say nothing about the form, or a caller could burn the numbers and then test guesses at the figure
    masked, live_options = _masked(root, inventory)
    the_bank = _load_bank(root)
    hint, index = build_hint(masked["fields"], masked["ats"], the_bank), build_bank_index(root, the_bank)
    parent = plans_folder(folder, create=True)
    temp = parent / f".request.{os.getpid()}.{secrets.token_hex(4)}.tmp"
    try:
        temp.write_text(_dump(masked), encoding="utf-8")
        for n in range(1, MAX_NUMBER + 1):
            target = plan_dir(root, job, n)
            if os.path.lexists(target / REQUEST_FILE):
                continue
            target = plan_dir(root, job, n, create=True)
            for stale in target.iterdir():
                if not stale.is_dir() or stale.is_symlink():
                    stale.unlink()  # belongs to no request now; cleared BEFORE the new request appears, so a poll never pairs it
            try:
                os.link(temp, target / REQUEST_FILE)  # never replaces a request another call just took
            except FileExistsError:
                continue
            try:
                write_whole(target / HINT_FILE, _dump(hint))
                write_whole(target / BANK_INDEX_FILE, _dump(index))
                write_whole(target / OPTIONS_FILE, _dump(live_options))
            except BaseException:
                for name in (REQUEST_FILE, HINT_FILE, BANK_INDEX_FILE, OPTIONS_FILE):
                    (target / name).unlink(missing_ok=True)  # a half-written plan is no plan
                raise
            return n
        raise _all_used()
    finally:
        temp.unlink(missing_ok=True)


def cmd_request(root: Path, args) -> int:
    body = sys.stdin.read(MAX_BODY_BYTES + 1)
    print(make_request(root, args.job, parse_inventory(body)))
    return EXIT_OK


def add_commands(inner) -> None:
    """Register `jf form-plan request` on the `form-plan` sub-parser."""
    p = inner.add_parser("request", help="mint form-plans/<n>/ (masked request, value-free hint, bank index) for one tailored job from a form inventory on stdin; prints n")
    p.add_argument("job", help="a job id such as 2026-10-01-company-title (not a path)")
    p.set_defaults(func=cmd_request)
