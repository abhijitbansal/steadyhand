"""Inventory the fillable fields of a saved application-form page (html.parser, stdlib only).

`jf form-inventory <file.html>` prints the fields as JSON so an agent can feed the labels to
`jf bank resolve --fields`. Label lookup order, per widget kind, is in `_label_candidates`.
"""
from __future__ import annotations

import json
import re
import sys
from dataclasses import dataclass, field
from html.parser import HTMLParser
from pathlib import Path

EXIT_OK, EXIT_FINDINGS, EXIT_USAGE = 0, 1, 2

VOID_TAGS = frozenset({"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"})
SUPPRESS_TAGS = frozenset({"script", "style", "title", "select", "option", "textarea", "noscript"})
NO_PRELUDE_TAGS = frozenset({"label", "legend", "button"})
GROUP_ROLES = frozenset({"group", "radiogroup"})
POPUP_VALUES = frozenset({"listbox", "menu", "true", "dialog", "grid", "tree"})
BUTTON_INPUT_TYPES = frozenset({"button", "reset"})
SUBMIT_INPUT_TYPES = frozenset({"submit", "image"})
DATE_INPUT_TYPES = frozenset({"date", "month", "datetime-local", "week"})
SUBMIT_TEXT_RE = re.compile(r"\bsubmit\b|^apply\b|^send application|^(save (and|&) )?(continue|next)\b|^review\b", re.I)
GENERIC_PLACEHOLDER_RE = re.compile(r"^(type|start typing|enter|select|search|choose|please)\b", re.I)
DATE_PART_RE = re.compile(r"^(mm|dd|yyyy|yy|m|d)$", re.I)
DATE_FULL_RE = re.compile(r"^(mm|dd|yyyy)([/.-](mm|dd|yyyy))+$", re.I)
REQUIRED_MARK_RE = re.compile(r"\s*(\(required\)|\*|✱)\s*$", re.I)
MIN_BUTTON_GROUP = 2
# Words of a label that names the button which opens a file chooser ("Attach", "Choose file", "Drag and drop or click to upload"),
# not the field. Mirror UPLOAD_ACTION_WORDS in extension/src/labels.js; extension/test/labels.test.js compares the two on a fixture.
UPLOAD_ACTION_WORDS = frozenset(
    "attach upload browse choose select add drop drag click file files document a and or here to".split())
# The question printed in a field's own block when the page ties nothing to the control (Ashby and Lever forms). The same rule as
# extension/src/question.js; the golden files in extension/test/golden hold both to the same labels.
QUESTION_CLASS_RE = re.compile(r"(?:^|[\s_-])(?:label|question|prompt)(?:$|[\s_-])", re.I)
REQUIRED_CLASS_RE = re.compile(r"(?:^|[\s_-])required(?:$|[\s_-])", re.I)
NOT_REQUIRED_CLASS_RE = re.compile(r"(?:not|non)[_-]?required", re.I)
NOTE_CLASS_RE = re.compile(r"(?:^|[\s_-])(?:description|desc|help|helper|hint|error|note|counter|optional)(?:$|[\s_-])", re.I)
# A class that names a part of the form, not a question ("section-label"): plain text nearer to the control is believed over it.
PART_CLASS_RE = re.compile(r"(?:^|[\s_-])(?:section|group|category|block|page|step|header|heading)(?:$|[\s_-])", re.I)
HAS_WORD_RE = re.compile(r"[^\W\d_]{2}")
MAX_QUESTION_CLIMB = 8
# What a button that acts on the form says, whole (ACTION_TEXT in labels.js): no answer option, in any group.
ACTION_TEXT_RE = re.compile(
    r"^(?:send|finish|done|save|save draft|save changes|cancel|close|back|go back|previous|delete|remove|reset|clear|add another|upload|attach|edit"
    r"|senden|absenden|weiter|zurück|speichern|abbrechen|envoyer|suivant|précédent|annuler|enregistrer|enviar|siguiente|anterior|cancelar|guardar"
    r"|invia|avanti|indietro|verzenden|volgende|terug)[.!…>›»→\s]*$", re.I)
CHECK_ROLES = frozenset({"checkbox", "switch"})
OPTION_ROLES = frozenset({"", "button", "radio", "option"})
NOTE_RE = re.compile(r"\([^)]*\)|\[[^\]]*\]")


@dataclass
class _Frame:
    """One open element: its text so far plus the bits finalisation needs."""
    tag: str
    attrs: dict
    parts: list = field(default_factory=list)
    legend: "_Frame | None" = None
    entry: dict | None = None
    buttons: int = 0
    files: int = 0
    entry_of_buttons: dict | None = None
    prelude: str = ""
    controls: list = field(default_factory=list)  # the fields with a control inside
    questions: list = field(default_factory=list)  # question elements opened inside before the first control
    inside: list = field(default_factory=list)  # the question elements around this one
    opened_at: int = 0
    closed_at: int = 0

    @property
    def is_question(self) -> bool:
        classes = self.attrs.get("class", "")
        return self.tag in ("label", "legend") or bool(QUESTION_CLASS_RE.search(classes) and not NOTE_CLASS_RE.search(classes))

    @property
    def is_group(self) -> bool:
        return self.tag == "fieldset" or self.attrs.get("role", "").lower() in GROUP_ROLES

    @property
    def has_file(self) -> bool:
        return self.files > 0

    def text(self) -> str:
        return _collapse("".join(self.parts))


def _collapse(text: str) -> str:
    return " ".join(text.split())


def _is_popup(attrs: dict) -> bool:
    return attrs.get("aria-haspopup", "").lower() in POPUP_VALUES or attrs.get("role", "").lower() == "combobox"


def _is_true(attrs: dict, key: str) -> bool:
    return attrs.get(key, "").lower() == "true"


class _Collector(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.stack: list[_Frame] = []
        self.entries: list[dict] = []
        self.id_text: dict[str, str] = {}
        self.label_for: dict[str, str] = {}
        self.prelude = ""
        self.prelude_at = 0
        self.clock = 0  # counts parser events, so "before" and "between" can be asked afterwards
        self.ids: dict[str, _Frame | None] = {}  # every id on the page; None for an element that holds nothing (an input)
        self.option_buttons: list[int] = []  # when each plain button closed
        self.suppress = 0
        self.radios: dict[str, dict] = {}
        self.date_groups: dict[int, dict] = {}

    # parser callbacks

    def handle_starttag(self, tag, attrs):
        a = {k: (v or "") for k, v in attrs}
        self.clock += 1
        if tag in VOID_TAGS:
            if a.get("id"):
                self.ids.setdefault(a["id"], None)
            if tag == "input":
                self._on_input(a)
            return
        frame = _Frame(tag, a, prelude=self.prelude, opened_at=self.clock, inside=[f for f in self.stack if f.is_question])
        if a.get("id"):
            self.ids.setdefault(a["id"], frame)
        self._on_open(frame)
        if frame.is_question and not any(f.tag in ("button", "a") for f in self.stack):
            for outer in self.stack:
                if not outer.controls:
                    outer.questions.append(frame)
        self.stack.append(frame)
        if tag in SUPPRESS_TAGS:
            self.suppress += 1

    def handle_endtag(self, tag):
        if tag in VOID_TAGS or not any(f.tag == tag for f in self.stack):
            return
        self.clock += 1
        while self.stack:
            frame = self.stack.pop()
            frame.closed_at = self.clock
            self._on_close(frame)
            if frame.tag == tag:
                return

    def handle_data(self, data):
        if self.suppress or not data:
            return
        self.clock += 1
        for frame in self.stack:
            frame.parts.append(data)
        text = _collapse(data)
        if text and not any(self._no_prelude(f) for f in self.stack):
            self.prelude, self.prelude_at = text, self.clock

    # open/close

    @staticmethod
    def _no_prelude(frame: _Frame) -> bool:
        return frame.tag in NO_PRELUDE_TAGS or frame.entry is not None or frame.attrs.get("role", "").lower() == "checkbox"

    def _on_open(self, frame: _Frame) -> None:
        tag, role = frame.tag, frame.attrs.get("role", "").lower()
        if tag == "legend":
            group = self._group()
            if group is not None:
                group.legend = frame
        elif tag in ("select", "textarea"):
            self._add(tag, frame.attrs)
        elif tag != "button" and role == "combobox":
            frame.entry = self._add("combobox", frame.attrs)
        elif role in CHECK_ROLES:
            self._add("checkbox", frame.attrs, wrap=frame)

    def _on_close(self, frame: _Frame) -> None:
        if frame.tag in SUPPRESS_TAGS:
            self.suppress -= 1
        elem_id = frame.attrs.get("id")
        if elem_id:
            self.id_text[elem_id] = frame.text()
        if frame.tag == "label" and frame.attrs.get("for"):
            self.label_for.setdefault(frame.attrs["for"], frame.text())
        if frame.tag == "button":
            self._on_button(frame)
        elif self._is_unlisted_control(frame):
            for outer in self.stack:
                outer.controls.append({"widget": "unlisted"})

    def _is_unlisted_control(self, frame: _Frame) -> bool:
        """A control the inventory does not list (an editable box, a custom radio): its question is still its own."""
        editable = frame.attrs.get("contenteditable", "false").lower() != "false"
        return (editable or frame.attrs.get("role", "").lower() in ("textbox", "radio")) and frame.tag != "textarea" and not frame.controls \
            and not any(f.entry is not None for f in self.stack)

    def _group(self) -> "_Frame | None":
        return next((f for f in reversed(self.stack) if f.is_group), None)

    def _wrap(self) -> "_Frame | None":
        return next((f for f in reversed(self.stack) if f.tag == "label"), None)

    def _add(self, widget: str, attrs: dict, **extra) -> dict:
        entry = {"widget": widget, "attrs": attrs, "extra": {}, "ids": [attrs["id"]] if attrs.get("id") else [],
                 "wrap": self._wrap(), "group": self._group(), "prelude": self.prelude, "prelude_at": self.prelude_at, "at": self.clock,
                 "required": "required" in attrs or _is_true(attrs, "aria-required"), "own_text": "", "frames": list(self.stack), **extra}
        self.prelude = ""
        self.entries.append(entry)
        if widget != "submit" and "button_group" not in entry:
            self._holds(entry)
        return entry

    def _holds(self, entry: dict) -> None:
        """Note the field on every open element, and keep only the blocks that are around all of its controls."""
        for frame in self.stack:
            if not any(known is entry for known in frame.controls):
                frame.controls.append(entry)
        entry["frames"] = [frame for frame in entry["frames"] if any(frame is open_frame for open_frame in self.stack)]

    # controls

    def _on_input(self, a: dict) -> None:
        typ = a.get("type", "text").lower()
        if typ == "hidden" or (_is_true(a, "aria-hidden") and typ != "file"):
            return
        if typ in SUBMIT_INPUT_TYPES:
            self._add("submit", a, own_text=a.get("value", "") or a.get("alt", ""))
        elif typ in BUTTON_INPUT_TYPES:
            self._on_button_like(a, a.get("value", ""), self._group())
        elif typ == "file":
            self._on_file(a)
        elif typ == "checkbox":
            self._add("checkbox", a)
        elif typ == "radio":
            self._on_radio(a)
        elif typ in DATE_INPUT_TYPES:
            self._add("date", a)
        else:
            self._on_text(a)

    def _on_file(self, a: dict) -> None:
        for frame in self.stack:
            if frame.is_group:
                frame.files += 1
        self._add("file", a)

    def _on_radio(self, a: dict) -> None:
        key = a.get("name") or a.get("id") or f"radio-{len(self.entries)}"
        known = self.radios.get(key)
        if known is not None:
            known["required"] = known["required"] or "required" in a
            known["ids"].extend(i for i in (a.get("id"),) if i)
            self._holds(known)
            return
        self.radios[key] = self._add("radio", a)

    def _on_text(self, a: dict) -> None:
        combo = next((f.entry for f in reversed(self.stack) if f.entry is not None), None)
        role = a.get("role", "").lower()
        if combo is not None and role != "combobox":
            combo["extra"] = a
            combo["ids"].extend(i for i in (a.get("id"),) if i)
            combo["required"] = combo["required"] or "required" in a
        elif role == "combobox":
            self._add("combobox", a)
        elif self._is_date_text(a):
            self._on_date_text(a)
        else:
            self._add("text", a)

    @staticmethod
    def _is_date_text(a: dict) -> bool:
        hint = a.get("placeholder", "").strip()
        return bool(DATE_PART_RE.match(hint) or DATE_FULL_RE.match(hint))

    def _on_date_text(self, a: dict) -> None:
        group = self._group()
        if group is None or not DATE_PART_RE.match(a.get("placeholder", "").strip()):
            self._add("date", a)
            return
        known = self.date_groups.get(id(group))
        if known is not None:
            known["required"] = known["required"] or "required" in a
            self._holds(known)
            return
        self.date_groups[id(group)] = self._add("date", a)

    def _on_button(self, frame: _Frame) -> None:
        a, text = frame.attrs, frame.text()
        if a.get("role", "").lower() in CHECK_ROLES:
            return  # listed when it opened
        if _is_popup(a):
            entry = self._add("button-dropdown", a, own_text=text)
            entry["prelude"] = frame.prelude
            return
        says = (text, _collapse(a.get("aria-label", "")))
        if a.get("type", "").lower() == "submit" or any(map(SUBMIT_TEXT_RE.search, says)):
            self._add("submit", a, own_text=text or a.get("aria-label", "") or a.get("value", ""))
            return
        if a.get("role", "").lower() not in OPTION_ROLES or any(map(ACTION_TEXT_RE.search, says)):
            return
        self._on_button_like(a, text, self._group())
        self.option_buttons.append(self.clock)

    def _on_button_like(self, attrs: dict, text: str, group: "_Frame | None") -> None:
        if SUBMIT_TEXT_RE.search(text):
            self._add("submit", attrs, own_text=text)
        elif group is not None:
            self._count_group_button(group)

    def _count_group_button(self, group: _Frame) -> None:
        group.buttons += 1
        if group.buttons == 1:
            group.entry_of_buttons = self._add("radio", group.attrs, group=group, button_group=group)
        elif group.buttons == MIN_BUTTON_GROUP:
            self._holds(group.entry_of_buttons)


def _clean(label: str) -> tuple[str, bool]:
    """Collapse whitespace and strip trailing required markers; report whether any were present."""
    label, marked = _collapse(label), False
    while REQUIRED_MARK_RE.search(label):
        label, marked = REQUIRED_MARK_RE.sub("", label).strip(), True
    return label, marked


def _attr(entry: dict, key: str) -> str:
    return entry["attrs"].get(key, "") or entry["extra"].get(key, "")


def _labelledby(entry: dict, id_text: dict) -> str:
    refs = _attr(entry, "aria-labelledby").split()
    return " ".join(t for t in (id_text.get(r, "") for r in refs) if t)


def _for_label(entry: dict, label_for: dict) -> str:
    return next((label_for[i] for i in entry["ids"] if label_for.get(i)), "")


def _group_label(entry: dict, id_text: dict) -> str:
    group = entry["group"]
    if group is None:
        return ""
    own = {"attrs": group.attrs, "extra": {}}
    return group.attrs.get("aria-label", "") or _labelledby(own, id_text) or (group.legend.text() if group.legend else "")


def _is_dropped(entry: dict, collector: _Collector) -> bool:
    """A lone button or upload buttons are no option group, and a checkbox with no label of its own inside a group of option buttons
    is where that group keeps its answer (Ashby)."""
    group = entry.get("button_group")
    if group is not None:
        others = (other["widget"] for other in group.controls if "button_group" not in other)
        return group.buttons < MIN_BUTTON_GROUP or group.has_file or any(widget not in ("checkbox", "unlisted") for widget in others)
    return _state_of(entry, collector) is not None


def _state_of(entry: dict, collector: _Collector) -> dict | None:
    group = entry.get("group")  # an unlisted control has none
    if entry["widget"] != "checkbox" or group is None or group.entry_of_buttons is None or _is_dropped(group.entry_of_buttons, collector):
        return None
    wrap = entry["wrap"].text() if entry["wrap"] else ""
    named = _attr(entry, "aria-label") or _labelledby(entry, collector.id_text) or _for_label(entry, collector.label_for) or wrap
    return None if named else group.entry_of_buttons


def _holds_only(frame: _Frame, entry: dict, collector: _Collector) -> bool:
    return all(other is entry or _is_dropped(other, collector) for other in frame.controls)


def _names_another(question: _Frame, entry: dict, collector: _Collector) -> bool:
    """A label for one option of the field, or for a control that exists elsewhere."""
    target = question.attrs.get("for", "") if question.tag == "label" else ""
    if not target or target not in collector.ids:
        return bool(target) and target in entry["ids"]
    return not any(frame is collector.ids[target] for frame in entry["frames"])


def _nearest_question(frame: _Frame, entry: dict, collector: _Collector) -> _Frame | None:
    best = None
    for question in frame.questions:
        if question.opened_at >= entry["at"] or any(outer is best for outer in question.inside):
            continue
        if not question.controls and not _names_another(question, entry, collector) and _clean(question.text())[0]:
            best = question
    return best


def _question(entry: dict, collector: _Collector) -> str:
    """The nearest question element before the control, in the lowest block that has one and holds no other field's control (question.js says why each stop is there)."""
    for frame in list(reversed(entry["frames"]))[:MAX_QUESTION_CLIMB]:
        if frame.tag in ("body", "html") or not _holds_only(frame, entry, collector):
            return ""
        question = _nearest_question(frame, entry, collector)
        if question is not None:
            if sum(question.closed_at < at < entry["at"] for at in collector.option_buttons) > 1:
                return ""  # an unmarked Yes / No stands between: the question is theirs
            classes = question.attrs.get("class", "")
            names_part = question.tag not in ("label", "legend") and PART_CLASS_RE.search(classes)
            if names_part and HAS_WORD_RE.search(entry["prelude"]) and entry["prelude_at"] > question.closed_at:
                return entry["prelude"]
            marked = REQUIRED_CLASS_RE.search(classes) and not NOT_REQUIRED_CLASS_RE.search(classes)
            return question.text() + (" *" if marked else "")  # Ashby draws the mark with CSS
        if frame.tag == "label" and _clean(frame.text())[0] and not (entry["widget"] == "file" and _is_upload_action(frame.text())):
            return ""
    return ""


def _own_group_label(entry: dict, collector: _Collector) -> str:
    group = entry["group"]
    return _group_label(entry, collector.id_text) if group is not None and _holds_only(group, entry, collector) else ""


def _placeholder(entry: dict) -> str:
    hint = _attr(entry, "placeholder").strip()
    return "" if GENERIC_PLACEHOLDER_RE.match(hint) or DATE_PART_RE.match(hint) else hint


def _is_upload_action(text: str) -> bool:
    """True for a label that is only an upload action ("Attach", "Choose file", "Attach a file (optional)")."""
    words = re.split(r"[^a-z]+", NOTE_RE.sub(" ", text).lower())
    words = [w for w in words if w]
    return bool(words) and all(w in UPLOAD_ACTION_WORDS for w in words)


def _upload_candidates(entry: dict, own: dict) -> dict:
    """A file input is often named by its button ("Attach"), with the real name on the group around it. Skip action-word
    labels, and use the group's heading only when the group holds that one upload (a group around several names none)."""
    group = entry["group"]
    if group is None or group.files != 1:
        own = {**own, "group": ""}
    return {k: ("" if _is_upload_action(v) else v) for k, v in own.items()}


def _label_candidates(entry: dict, collector: _Collector) -> list[str]:
    """The label sources in order of trust; labels.js has the same order."""
    single = entry["widget"] not in ("radio", "date")
    own = {
        "aria": _attr(entry, "aria-label"),
        "by": _labelledby(entry, collector.id_text),
        "for": _for_label(entry, collector.label_for),
        "wrap": entry["wrap"].text() if entry["wrap"] else "",
        "group": _group_label(entry, collector.id_text),
        "own-group": _own_group_label(entry, collector),
        "question": "" if single and _clean(_attr(entry, "aria-label"))[0] else _question(entry, collector),
        "hint": _placeholder(entry),
        "before": entry["prelude"],
        "text": entry["own_text"],
    }
    if entry["widget"] == "file":
        own = _upload_candidates(entry, own)
    if entry["widget"] in ("radio", "date"):
        order = ("own-group", "question", "group", "by", "aria", "before", "for", "wrap")
    elif entry["widget"] == "submit":
        order = ("text", "aria")
    elif entry["widget"] == "checkbox":
        order = ("by", "aria", "for", "wrap", "text", "question", "before")
    else:
        order = ("by", "for", "question", "wrap", "aria", "group", "hint", "before", "text")
    return [own[k] for k in order]


def _name_or_id(entry: dict) -> str:
    a = entry["attrs"]
    group = entry.get("button_group")
    if group is not None:
        return a.get("id") or a.get("aria-labelledby", "").split(" ")[0]
    if entry["widget"] == "radio":
        return a.get("name") or a.get("id", "")
    first_id = entry["ids"][0] if entry["ids"] else ""
    return first_id or a.get("name") or entry["extra"].get("name", "") or a.get("data-automation-id", "")


def _finalize(entry: dict, collector: _Collector) -> dict | None:
    if _is_dropped(entry, collector):
        return None
    name = _name_or_id(entry)
    label, marked = next(((c, m) for c, m in map(_clean, _label_candidates(entry, collector)) if c), ("", False))
    required = entry["required"] or marked or _group_required(entry, collector)
    return {"label": label or name, "widget": entry["widget"], "required": bool(required), "name_or_id": name}


def _group_required(entry: dict, collector: _Collector) -> bool:
    group = entry["group"]
    if entry["widget"] not in ("radio", "date") or group is None:
        return False
    return _is_true(group.attrs, "aria-required") or _clean(_group_label(entry, collector.id_text))[1]


def inventory(html: str) -> list[dict]:
    """Return the form fields in document order: label, widget, required, name_or_id."""
    collector = _Collector()
    collector.feed(html)
    collector.close()
    fields = (_finalize(entry, collector) for entry in collector.entries)
    return [f for f in fields if f is not None]


def _labels(fields: list[dict]) -> list[str]:
    seen: dict[str, None] = {}
    for item in fields:
        if item["label"]:
            seen.setdefault(item["label"], None)
    return list(seen)


def _fail(message: str) -> int:
    print(f"error: {message}", file=sys.stderr)
    return EXIT_USAGE


def cmd_form_inventory(root, args):
    """Print the fields of a saved form page. Exit 2 unreadable file, 1 no fields found."""
    path = Path(args.file)
    try:
        html = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        return _fail(f"cannot read {path}: {exc}")
    fields = inventory(html)
    if not fields:
        print(f"no form fields found in {path}", file=sys.stderr)
        return EXIT_FINDINGS
    labels = _labels(fields)
    print(json.dumps(labels if args.labels_only else {"fields": fields, "labels": labels}, indent=2))
    return EXIT_OK


def add_commands(sub) -> None:
    """Register this module's `jf` subcommands on the top-level subparsers."""
    p = sub.add_parser("form-inventory", help="list the fields of a saved application-form HTML page as JSON")
    p.add_argument("file", help="saved form page (.html)")
    p.add_argument("--labels-only", action="store_true", help="print only the label strings, as a JSON array for `jf bank resolve --fields`")
    p.set_defaults(func=cmd_form_inventory)
