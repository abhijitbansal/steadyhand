"""One page of an application form, sorted for an apply run: what Claude may fill, what it asks, and what it never touches.

`sort_fields` gives every question one kind, in this order (the first that fits wins):

1. `yours`: the scan had to cut the text, or the label or its context asks for pay.
2. `confirm`: exactly one of the four legal answers (`LEGAL_KEYS`), saved as `always-ask` with a value, on a field the panel can select, and no other
   agreement in the same text. The row names the key and never the value: the applicant confirms it in the panel and the extension selects it.
3. `fill`: the plain privacy-notice acknowledgment, when the bank allows it.
4. `yours`: any other checkbox or upload, a question only the applicant answers (`consent_labels`), contact with an employer or a reference, a
   label two bank entries match, a `never-fill` entry.
5. `fill`: an exact match with a `fill` entry, and for a field with options one that the page offers. The only kind that carries a `value`.
6. `ask`: the rest. A saved `always-ask` answer gives its key, so the panel can offer it.

What is written for the run never holds the pay figure: every money amount in a label or option becomes `[amount]` (all of them, so that none stands
out), and a page that still holds the figure is refused whole with one sentence, as a form plan is.
"""
from __future__ import annotations

import hashlib
import json
import re

from . import bank, consent_labels, export, fillplan, localdata, store
from .formplan_request import _load_bank, _mask_options, parse_inventory
from .formplan_user import upload_names
from .formplan_values import releasable

LEGAL_KEYS = frozenset({"criminal-history", "truthfulness-terms", "i9-statement", "at-will-statement"})
PRIVACY_KEY = "privacy-notice-ack"
CUT_LENGTH = 500  # the scan keeps no more of a label (extension/src/labels.js): one this long may be only its beginning
CONFIRM_WIDGETS = frozenset({"radio", "select", "react-select", "typeahead", "checkbox"})  # what press.js can select
DROPDOWNS = fillplan.COMBO_WIDGETS
WITHHELD_PAGE = "the page holds text that may not be written for a run; it was not sorted"

# A certification that also says one of these asks for more than the saved answer covers.
_AGREEMENT = (r"terms|authori[sz](?:e|es|ing)|(?<!work )(?<!employment )authori[sz]ation(?! to work)|consent\w*|permission|background"
              r"|releas\w*|liabilit\w*|liable|indemni\w*|waiv\w*|arbitrat\w*|contact\w*|references?|text (?:me|messag\w*)|sms|drug|credit"
              r"|non-?compete|non-?solicit\w*|confidential\w*|agree to (?:the|be|our|your|abide|comply|receive)")
_MORE_THAN_NOTICE = re.compile(rf"\b(?:{_AGREEMENT})\b", re.IGNORECASE)
_OTHER_AGREEMENT = re.compile(rf"\b(?:privacy|polic(?:y|ies)|{_AGREEMENT})\b", re.IGNORECASE)
_ASKS_MORE = re.compile(r"\b(?:claims?|jury|disput\w*|compet(?:e|es|ing|itors?|ition)|inventions?|intellectual property|assign\w*|medical|physical exam\w*|handbook|bound by|accept\w*"
                        r"|allow\w*|covenants?|signature|relatives?|submit to|let (?:us|you|the)|mediat\w*|lawsuits?|class action|repay\w*|disclos\w*|secrets?|record (?:my|the|our|this|any)|dismissed|citizen\w*"
                        r"|conflict\w*|post-?employment|restrict\w*|(?:former|previous|prior|past) employers?|family|sued|ideas?|kept|retain\w*|private|property|owns?)\b", re.IGNORECASE)
# The saved criminal-history answer answers "have you been ...?" and nothing that turns it round.
_ASKS_HISTORY = re.compile(r"^(?!.*\b(?:never|willing|truthful\w*|free|clean|(?:have|has) no|(?:have|were|do) you not|you (?:not|remained))\b).*\b(?:have you|do you have|were you)\b", re.IGNORECASE)
_CONTACT = re.compile(r"\bcontact\w*\b.*\b(?:employers?|references?|supervisors?|managers?)\b|\b(?:employers?|references?|supervisors?)\b.*\bbe contacted\b", re.IGNORECASE)


def parse_page(text: str) -> dict:
    """The scanned page on stdin: a form plan's inventory, where a field may also say `cut: true`."""
    cut = set()
    try:
        data = json.loads(text)
        for raw in data["fields"]:
            if raw.pop("cut", False) is not False:
                cut.add(raw.get("id"))
        text = json.dumps(data)
    except (ValueError, TypeError, KeyError, AttributeError):
        pass  # not the expected shape: parse_inventory says so with its own sentence
    inventory = parse_inventory(text)
    return {**inventory, "fields": [{**item, "cut": item["id"] in cut} for item in inventory["fields"]]}


def _texts(field: dict) -> tuple[str, str]:
    return consent_labels.normalise_label(field["label"]), consent_labels.normalise_label(field.get("context") or "")


def _is_other_agreement(both: str) -> bool:
    return bool(_OTHER_AGREEMENT.search(both) or _ASKS_MORE.search(both)) or consent_labels.is_ai_use(both)


def _is_confirmable(field: dict, entry: bank.Entry | None, both: str) -> bool:
    if entry is not None and entry.key == "criminal-history" and not _ASKS_HISTORY.search(both):
        return False
    return (entry is not None and entry.key in LEGAL_KEYS and entry.policy == "always-ask" and not entry.comp and bool((entry.value or "").strip())
            and field["widget"] in CONFIRM_WIDGETS and not _is_other_agreement(both))


def _fill(field: dict, entry: bank.Entry, ats: str | None, has_comp) -> dict | None:
    """The answer in the page's own words, or None when it offers no such option."""
    if fillplan.picks_option(field):
        chosen = fillplan.choose(field, entry, ats)
        return None if chosen is None or has_comp(chosen) else {"kind": "fill", "value": chosen, "why": "saved answer"}
    found = {"kind": "fill", "value": entry.value, "why": "saved answer"}
    return {**found, "texts": bank.option_texts(entry, ats)} if field["widget"] in DROPDOWNS else found


NEVER_FILL = "a saved answer the applicant types"  # the panel keeps no such answer for the record (extension/src/apply-run-record.js)


def _yours(why: str) -> dict:
    return {"kind": "yours", "why": why}


def _sort_one(field: dict, ats: str | None, the_bank: bank.Bank, has_comp) -> dict:
    label, context = _texts(field)
    both = f"{label} | {context}"
    if field.get("cut") or len(field["label"]) >= CUT_LENGTH:
        return _yours("the question is too long to read whole")
    match = bank.resolve([field["label"]], ats, bank=the_bank)[0]
    entry = the_bank.get(match["key"]) if match["key"] else None
    if consent_labels.is_pay_label(label) or consent_labels.is_pay_label(context) or (entry is not None and entry.comp):
        return _yours("pay")
    exact = entry if match["status"] != "fuzzy" else None
    if _is_confirmable(field, exact, both):
        return {"kind": "confirm", "key": exact.key, "why": "a legal answer: the applicant confirms it in the panel"}
    if exact is not None and exact.key == PRIVACY_KEY and match["status"] == "exact" and not _MORE_THAN_NOTICE.search(both) and not has_comp(match["value"]):
        found = _fill(field, exact, ats, has_comp)
        return _yours("no offered option fits") if found is None else {**found, "key": exact.key}
    if field["widget"] in ("checkbox", "file") or any(map(consent_labels.is_withheld_label, (label, context))) or _CONTACT.search(both):
        return _yours("the applicant answers this")
    if exact is not None and exact.policy == "never-fill":
        return _yours(NEVER_FILL)
    if str(match["reason"] or "").startswith("ambiguous") or (exact is not None and exact.key in LEGAL_KEYS):
        return _yours("the applicant answers this")
    if exact is not None and releasable(the_bank, exact.key, has_comp) is not None:
        found = _fill(field, exact, ats, has_comp)
        return {"kind": "ask", "why": "no offered option fits the saved answer"} if found is None else {**found, "key": exact.key}
    if exact is not None and exact.policy == "always-ask" and exact.value:
        return {"kind": "ask", "key": exact.key, "why": "the applicant picks the answer each time"}
    return {"kind": "ask", "why": "no saved answer"}


def _sorted(root, inventory: dict) -> tuple[list[dict], dict[str, list[str]], list[dict]]:
    """`(rows, live options by field id, slots)`. Raises the one sentence when a text still holds the figure after the amounts are out."""
    the_bank = _load_bank(root)
    has_comp = localdata.comp_literal_matcher(root, the_bank)
    rows, live = [], {}
    for field in inventory["fields"]:
        options = None
        if field["options"] is not None:
            options, live[field["id"]] = _mask_options(field["options"], export.redact_amounts)
        shown = {"id": field["id"], "label": export.redact_amounts(field["label"]), "widget": field["widget"], "required": field["required"], "options": options}
        if any(has_comp(text) for text in (shown["id"], shown["label"], shown["widget"], *(options or []))):
            raise store.TrackerError(WITHHELD_PAGE)
        rows.append({**shown, **_sort_one(field, inventory["ats"], the_bank, has_comp)})
    slots = [{"id": slot["id"], "label": export.redact_amounts(slot["label"])} for slot in inventory["slots"]]
    if any(has_comp(text) for slot in slots for text in slot.values()):
        raise store.TrackerError(WITHHELD_PAGE)
    return rows, live, slots


def sort_fields(root, inventory: dict) -> list[dict]:
    """One row per question: `{id, label, widget, required, options, kind, why, value?, texts?, key?}`; `value` only for `fill`."""
    return _sorted(root, inventory)[0]


def _slot_file(root, label: str, files: list[str]) -> str | None:
    """The released file a slot takes: the cover letter for one that says so, the resume for one that says that, else none."""
    resume, cover = upload_names(root)
    wanted = cover if re.search(r"\bcover\b", label, re.IGNORECASE) else resume if re.search(r"\b(?:resume|résumé|cv|curriculum vitae)\b", label, re.IGNORECASE) else None
    return next((path for path in files if wanted is not None and wanted.fullmatch(path.rsplit("/", 1)[-1])), None)


def digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def question_key(row: dict) -> str:
    """Names a question across scans: field ids count from the top of the page, so a new field moves them."""
    return digest(json.dumps([row["label"], row["widget"]]))


_FIGURE = re.compile(r"(?<!\d)0*([1-9]\d{0,2}(?:[.,'’]\d{3})+|[1-9]\d{0,2}\s\d{3}|[1-9]\d{3,8})(?!\d)|(?<!\d)(\d{2,3})\s?k\b", re.IGNORECASE | re.ASCII)


def _all_texts(inventory: dict) -> list[str]:
    """The texts `_sorted` looks for the figure in, as it looks at them: the amounts are out, so none of them is ever the figure."""
    fields = [text for one in inventory["fields"] for text in (one["label"], *(one["options"] or []))]
    return [export.redact_amounts(text) for text in (*fields, *(slot["label"] for slot in inventory["slots"]))]


def shown_digest(inventory: dict) -> str:
    """Names the texts of a scan: a page that tries a figure in any of them has changed."""
    return digest(json.dumps(_all_texts(inventory)))


def figures(inventory: dict) -> set[int]:
    """The sums of four to nine digits in a scan's texts (`250k` is one), read as the check for the saved figure reads them. A year is none."""
    plain = [re.sub(r"(?<=\d)_(?=\d)", "", localdata.comp_fold(text)) for text in _all_texts(inventory)]
    found = [one for text in plain for form in (text, localdata.comp_letter_o_form(text)) for one in _FIGURE.findall(form)]
    sums = {int(re.sub(r"[^0-9]", "", whole)) if whole else int(thousands) * 1000 for whole, thousands in found}
    return {one for one in sums if not 1900 <= one <= 2100}


def scan_digest(page: int, rows: list[dict], options: dict[str, list[str]], slots: list[dict]) -> str:
    """What the hold report must name. It covers the kinds too: a question that becomes `yours` has to be held before Claude goes on."""
    return digest(json.dumps([page, [[row["id"], row["label"], row["widget"], row["kind"], options.get(row["id"])] for row in rows], [slot["id"] for slot in slots]]))


def build_page(root, inventory: dict, page: int, files: list[str], yours: list[str]) -> tuple[dict, dict[str, list[str]]]:
    """`(the document for form-<page>.json, digests of the live options by field id)`. `yours` holds the `question_key`s that became the applicant's."""
    rows, live, slots = _sorted(root, inventory)
    rows = [as_yours(row) if question_key(row) in yours else row for row in rows]
    options = {field_id: [digest(text) for text in texts] for field_id, texts in live.items()}
    slots = [{**slot, "file": _slot_file(root, slot["label"], files)} for slot in slots]
    return {"page": page, "scan": scan_digest(page, rows, options, slots), "rows": rows, "slots": slots}, options


def as_yours(row: dict) -> dict:
    kept = {key: value for key, value in row.items() if key not in ("value", "texts", "key")}
    return {**kept, **_yours("the applicant answers this")}
