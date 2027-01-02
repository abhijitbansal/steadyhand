"""`jf fill-plan`: an exact-only autofill plan for the local manager extension.

Every form field gets exactly one plan item. Only an exact bank match with policy `fill`, no comp flag and a
plain text-like widget is `fill` (and only then carries a value). Anything matched but not fillable (consent
checkboxes, comp, always-ask, never-fill, fill-if-preauthorised, custom widgets) is `copy`: the applicant
copies the answer from the bank by key, and the plan never contains the value. Fuzzy is `suggest`, and a fuzzy
hit on a comp entry or on any entry whose policy is not `fill` (always-ask, never-fill, fill-if-preauthorised)
carries no key, so nothing offers to copy it: a fuzzy match never releases a value. No or ambiguous match is
`manual`. Label matching is `bank.resolve`; nothing here re-matches labels.

Contract for the extension: `widget` is one of the exact lowercase names text, textarea, select, radio, react-select,
typeahead (fillable) or any other exact string such as checkbox (copy only); "Text", " text" and "TEXT" are not
normalised and never fill. Field ids must be unique. Labels over MAX_LABEL_CHARS are `manual`. For select and radio
fields use `chosen_option`, not `value`: they can differ (ats_options maps the banked value to the form's option text).
A react-select or typeahead lists its options only once it opens (owner ruling 2026-11-28): with no scanned options,
a `fill` item carries `option_texts`, the texts the banked value may appear as in preference order, and the page
commits an option whose text equals one of them exactly, never a nearest one. `option_texts` is null on every
other item.
"""
from __future__ import annotations

import json
import sys

from . import bank, private_answers

COMBO_WIDGETS = frozenset({"react-select", "typeahead"})
FILLABLE_WIDGETS = frozenset({"text", "textarea", "select", "radio"}) | COMBO_WIDGETS
OPTION_WIDGETS = frozenset({"select", "radio"})


def picks_option(field: dict) -> bool:
    """Whether an answer to this field is one of its own scanned options: a select or radio, or a dropdown whose list the panel opened and read."""
    options = field.get("options")
    return field.get("widget") in OPTION_WIDGETS or (field.get("widget") in COMBO_WIDGETS and isinstance(options, list) and bool(options))


def choose(field: dict, entry: bank.Entry, ats: str | None) -> str | None:
    """The scanned option a banked value means, or None. A dropdown takes exact texts only: the page presses what this names."""
    return bank._choose_option(entry, ats, field.get("options") or [], nearest=field.get("widget") not in COMBO_WIDGETS)


FIELD_KEYS = ("id", "label", "widget", "options")
MAX_LABEL_CHARS = 1000
EXIT_OK, EXIT_BAD_INPUT = 0, 2
COMP_REASON = "compensation entry: copy only, never autofilled"
COMP_MISSING_REASON = f"{COMP_REASON}; no value on this machine (none in {private_answers.SYMBOLIC_PATH}, or none recorded by choice)"
PROTECTED_SUGGEST_REASON = "this may be a protected question: answer it yourself"


def _validate_field(index: int, item, seen_ids: set) -> None:
    where = f"fields[{index}]"
    if not isinstance(item, dict):
        raise bank.BankError(f"{where}: must be an object with keys: {', '.join(FIELD_KEYS)}")
    unknown = [key for key in item if key not in FIELD_KEYS]
    if unknown:
        raise bank.BankError(f"{where}: unknown key '{unknown[0]}'; accepted: {', '.join(FIELD_KEYS)}")
    for key in ("id", "label", "widget"):
        if not isinstance(item.get(key), str):
            raise bank.BankError(f"{where}: {key} must be a string")
    if item["id"] in seen_ids:
        raise bank.BankError(f"{where}: duplicate field id '{item['id']}'; ids must be unique")
    seen_ids.add(item["id"])
    options = item.get("options")
    if options is not None and not (isinstance(options, list) and all(isinstance(text, str) for text in options)):
        raise bank.BankError(f"{where}: options must be null or a list of strings")


def _item(field: dict, action: str, key=None, value=None, chosen=None, reason="", texts=None) -> dict:
    return {
        "id": field["id"], "label": field["label"], "widget": field["widget"], "action": action,
        "key": key, "value": value, "chosen_option": chosen, "option_texts": texts, "reason": reason,
    }


def _plan_one(field: dict, ats: str | None, the_bank: bank.Bank) -> dict:
    widget, options = field["widget"], field.get("options")
    if len(field["label"]) > MAX_LABEL_CHARS:
        return _item(field, "manual", reason=f"label too long (over {MAX_LABEL_CHARS} characters): not matched")
    is_combo = widget in COMBO_WIDGETS
    needs_options = widget in OPTION_WIDGETS or (is_combo and options is not None)
    offered = {field["label"]: options} if needs_options and options is not None else None
    result = bank.resolve([field["label"]], ats, offered, bank=the_bank)[0]
    key, status = result["key"], result["status"]
    if key is None:
        return _item(field, "manual", reason=result["reason"] or "no bank entry matches this label")
    entry = the_bank.get(key)
    if status == "fuzzy":
        if entry is None or entry.comp or entry.policy != "fill":
            return _item(field, "suggest", reason=PROTECTED_SUGGEST_REASON)
        return _item(field, "suggest", key, reason=result["reason"])
    if entry is not None and entry.comp:
        return _item(field, "copy", key, reason=COMP_REASON if entry.value is not None else COMP_MISSING_REASON)
    if status != "exact":
        return _item(field, "copy", key, reason=result["reason"] or f"policy {result['policy']}: applicant answers")
    if entry is None or entry.policy != "fill":
        return _item(field, "copy", key, reason=f"policy {result['policy']}: copy from the bank, never autofilled")
    if widget not in FILLABLE_WIDGETS:
        return _item(field, "copy", key, reason=f"widget {widget or '(none)'} is not autofilled: copy the answer")
    if is_combo and needs_options:
        result = {**result, "chosen_option": choose(field, entry, ats)}
    if needs_options and result["chosen_option"] is None:
        return _item(field, "copy", key, reason="no offered options to choose from: copy the answer")
    if is_combo:
        texts = [result["chosen_option"]] if needs_options else bank.option_texts(entry, ats)
        if not texts:
            return _item(field, "copy", key, reason="no option text to look for: copy the answer")
        return _item(field, "fill", key, result["value"], result["chosen_option"], "exact bank match, policy fill", texts)
    return _item(field, "fill", key, result["value"], result["chosen_option"], "exact bank match, policy fill")


def plan(fields: list[dict], ats: str | None, *, bank: bank.Bank) -> list[dict]:
    """One plan item per field, in order. Raises BankError for a malformed field; never for odd label text."""
    seen_ids: set = set()
    for index, item in enumerate(fields):
        _validate_field(index, item, seen_ids)
    return [_plan_one(item, ats, bank) for item in fields]


def _load_fields(path: str) -> list[dict]:
    fields = bank._read_json(path, "fields")
    if not isinstance(fields, list):
        raise bank.BankError("fields file must be a JSON list of {id, label, widget, options} objects")
    return fields


def cmd_fill_plan(root, args) -> int:
    fields = _load_fields(args.fields)
    try:
        # a missing private file leaves the comp entry without a value: it is copy-only anyway, so name/email still fill
        the_bank = bank.load_guarded(root, missing_ok=True)
    except private_answers.PrivateAnswersError as exc:
        print(f"error: {private_answers.explain(exc)}", file=sys.stderr)
        return EXIT_BAD_INPUT
    except bank.BankError:
        # Parser messages quote the offending line, which may be a comp value: never forward them.
        print("error: answer bank invalid; run jf bank check", file=sys.stderr)
        return EXIT_BAD_INPUT
    print(json.dumps(plan(fields, args.ats, bank=the_bank), indent=2, ensure_ascii=False))
    return EXIT_OK


def add_commands(sub) -> None:
    """Register `jf fill-plan --fields FILE.json [--ats VENDOR]` on the top-level subparsers."""
    parser = sub.add_parser("fill-plan", help="autofill plan for form fields: fill / copy / suggest / manual")
    parser.add_argument("--fields", required=True, help="JSON list of {id, label, widget, options} objects")
    parser.add_argument("--ats", help="vendor name for per-ATS option mapping (e.g. greenhouse)")
    parser.set_defaults(func=cmd_fill_plan)
