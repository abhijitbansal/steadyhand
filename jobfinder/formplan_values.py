"""`jf form-plan values <job> <n>`: release bank values to a form-plan run, per field, for option fields only.

This is the one narrow exception to "no bulk reader of bank values". The run's first `plan.json` maps fields to bank keys (rows
`{id, action: "bank", key}`); this command reads it with `request.json` and writes `values.json`, `{"rows": [...]}`, where a row is
`{field_id, key, option}` or `{field_id, key, value}`:

- Only a row whose action is `bank`, whose id is a field of `request.json` that `check` would not force to `yours` (`formplan.must_be_yours`: not
  `[withheld]`, not a checkbox, no protected label or context) and whose widget (from `request.json`, never from `plan.json`) is `select`, `radio`,
  `react-select` or `typeahead` is looked at. A text field never gets a value, and neither does a select or radio with no scanned options (`check`
  makes that row `copy`).
- The key must be a non-comp `fill`-policy entry that holds a value, in the bank as readers see it (`bank.load_guarded`: the comp entry, an
  entry holding the comp figure in any spelling, and a missing private answers file are all handled there). A value that equals the comp
  figure is refused again here.
- A select or radio with scanned options first gets `jf`'s own match (`bank._choose_option`, the one `fill-plan` uses): a hit is written as
  `option` with no value. A react-select or typeahead lists its options only once opened, so it always gets the value.
- At most 30 rows, `value` and `option` rows together, are ever written under one plan number: an `option` row names the option that
  equals (or is nearest to) the bank value, so it gives the value away too.
- Cumulative: `values.json` only grows. A field that has a row keeps its first key for good; a later call naming another key for it
  releases nothing. Without this a run could rewrite `plan.json` and call again to walk the bank. `released()` lists the frozen keys so
  `jf form-plan check` can report `key-changed-after-release`.

stdout is exactly `values: <k> rows` (k = rows in `values.json`), never a value. Exit codes: 0 ok, 2 error (message on stderr).
"""
from __future__ import annotations

import fcntl
import json
import os
from pathlib import Path

from . import bank, localdata, store
from .formplan import EXIT_OK, check_job_status, job_dir, must_be_yours, number, plan_dir, write_whole
from .formplan_request import MAX_BODY_BYTES, REQUEST_FILE, _load_bank

PLAN_FILE, VALUES_FILE, LOCK_FILE = "plan.json", "values.json", ".values.lock"
MAX_ROWS = 30
OPTION_WIDGETS = frozenset({"select", "radio"})
COMBO_WIDGETS = frozenset({"react-select", "typeahead"})
RELEASE_WIDGETS = OPTION_WIDGETS | COMBO_WIDGETS
SENTENCES = {
    "plan": "plan.json is missing or not JSON of the expected shape",
    "request": "request.json is missing or not readable",
    "values": "values.json is not readable; it was left as it is",
}


def _read_json(path: Path, kind: str):
    """The parsed file, or a fixed-sentence TrackerError when it is absent, a link, not a plain file, too big or not JSON."""
    try:
        if path.is_symlink() or not path.is_file() or path.stat().st_size > MAX_BODY_BYTES:
            raise store.TrackerError(SENTENCES[kind])
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise store.TrackerError(SENTENCES[kind]) from None


def _existing_rows(folder: Path) -> list[dict]:
    """The rows `values.json` holds now (none when the file is absent). A file that is not what this module writes is an error, never reset."""
    path = folder / VALUES_FILE
    if not os.path.lexists(path):
        return []
    data = _read_json(path, "values")
    rows = data.get("rows") if isinstance(data, dict) else None
    if not isinstance(rows, list):
        raise store.TrackerError(SENTENCES["values"])
    for row in rows:
        if not (isinstance(row, dict) and isinstance(row.get("field_id"), str) and isinstance(row.get("key"), str)
                and (isinstance(row.get("value"), str) != isinstance(row.get("option"), str))):
            raise store.TrackerError(SENTENCES["values"])
    return rows


def released(root: Path, job: str, n: int) -> dict[str, str]:
    """`{field_id: key}` for every field `values.json` has a row for: the keys that are frozen. Empty when there is no `values.json`."""
    return {row["field_id"]: row["key"] for row in _existing_rows(plan_dir(root, job, n))}


def _request_fields(folder: Path) -> tuple[dict[str, dict], str | None]:
    data = _read_json(folder / REQUEST_FILE, "request")
    fields = data.get("fields") if isinstance(data, dict) else None
    if not isinstance(fields, list):
        raise store.TrackerError(SENTENCES["request"])
    ats = data.get("ats")
    return {f["id"]: f for f in fields if isinstance(f, dict) and isinstance(f.get("id"), str)}, ats if isinstance(ats, str) else None


def _plan_keys(folder: Path) -> list[tuple[str, str]]:
    """`(field id, key)` of each `bank` row of `plan.json`, in order; rows of any other shape are skipped."""
    data = _read_json(folder / PLAN_FILE, "plan")
    rows = data.get("rows") if isinstance(data, dict) else None
    if not isinstance(rows, list):
        raise store.TrackerError(SENTENCES["plan"])
    return [(row["id"], row["key"]) for row in rows
            if isinstance(row, dict) and row.get("action") == "bank" and isinstance(row.get("id"), str) and isinstance(row.get("key"), str)]


def _releasable(the_bank: bank.Bank, key: str, holds_figure) -> bank.Entry | None:
    entry = the_bank.get(key)
    if entry is None or entry.comp or entry.policy != "fill" or not isinstance(entry.value, str) or not entry.value.strip():
        return None
    return None if holds_figure(entry.value) else entry


releasable = _releasable  # public name for `jf form-plan resolve` (formplan_user.py): the one test of a bank entry's value


def _no_options_to_pick(field: dict) -> bool:
    """A select or radio with no scanned option: `jf form-plan check` answers a bank row there `option-not-offered` (the row is `copy`)."""
    options = field.get("options")
    return field.get("widget") in OPTION_WIDGETS and not (isinstance(options, list) and options)


def _new_row(field: dict, key: str, entry: bank.Entry, ats: str | None) -> dict:
    options = field.get("options")
    if field.get("widget") in OPTION_WIDGETS:  # `_no_options_to_pick` fields never get here
        chosen = bank._choose_option(entry, ats, options)  # the match `fill-plan` makes: ats_options, folded equality, then nearest unless fallback=ask
        if chosen is not None:
            return {"field_id": field["id"], "key": key, "option": chosen}
    return {"field_id": field["id"], "key": key, "value": entry.value}


def _locked(folder: Path):
    fd = os.open(folder / LOCK_FILE, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    fcntl.flock(fd, fcntl.LOCK_EX)
    return fd


def write_values(root: Path, job: str, n: int) -> dict:
    """Append the rows `plan.json` earns to `values.json` and return the whole document `{"rows": [...]}`. See the module text for the rules."""
    folder = plan_dir(root, job, n)
    check_job_status(job_dir(root, job))
    if not folder.is_dir():
        raise store.TrackerError(SENTENCES["request"])
    fields, ats = _request_fields(folder)
    wanted = _plan_keys(folder)
    the_bank = _load_bank(root)  # fixed sentence on a missing private file or an unreadable bank
    holds_figure = localdata.comp_literal_matcher(root, the_bank)
    fd = _locked(folder)
    try:
        rows = _existing_rows(folder)
        frozen = {row["field_id"] for row in rows}
        grown = False
        for field_id, key in wanted:
            field = fields.get(field_id)
            if field_id in frozen or field is None or field.get("widget") not in RELEASE_WIDGETS or must_be_yours(field, False) or _no_options_to_pick(field):
                continue  # a field `check` holds to `yours` (checkbox, withheld, protected label or context) or cannot take a bank row (a select or radio with no scanned option: `copy`) earns no release
            entry = _releasable(the_bank, key, holds_figure)
            if entry is None:
                continue
            if len(rows) >= MAX_ROWS:
                break
            rows.append(_new_row(field, key, entry, ats))
            frozen.add(field_id)
            grown = True
        document = {"rows": rows}
        if grown or not os.path.lexists(folder / VALUES_FILE):
            write_whole(folder / VALUES_FILE, json.dumps(document, indent=2, ensure_ascii=False) + "\n")
        return document
    finally:
        os.close(fd)


def cmd_values(root: Path, args) -> int:
    document = write_values(root, args.job, number(args.n))
    print(f"values: {len(document['rows'])} rows")
    return EXIT_OK


def add_commands(inner) -> None:
    """Register `jf form-plan values` on the `form-plan` sub-parser."""
    p = inner.add_parser("values", help="release bank values for the option fields of plan.json (per field, at most 30, never comp); prints `values: <k> rows`")
    p.add_argument("job", help="a job id such as 2026-10-01-company-title (not a path)")
    p.add_argument("n", help="the plan number, 1 to 99")
    p.set_defaults(func=cmd_values)
