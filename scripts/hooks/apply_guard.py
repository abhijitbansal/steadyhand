#!/usr/bin/env python3
"""PreToolUse hook: enforce the apply-session hard rules on the Chrome tools.

Registered in .claude/settings.json for mcp__claude-in-chrome__* and for any other MCP
tool whose name contains chrome, browser, playwright or puppeteer. Reads the hook JSON
from stdin and either
prints nothing (allow, exit 0) or prints
{"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision":
"deny", "permissionDecisionReason": "..."}} (block, exit 0).

Rules (ids appear in every deny reason as "apply_guard[<id>]: ..."):
  missing-summary          clicks and key presses must carry a non-empty action_summary
  other-browser-unjudged   a tool of a browser other than claude-in-chrome that is not a
                           known read-only call (mouse down/up, tap, keyboard press, upload)
  other-browser-activation every click-named call and key press of a browser other than
                           claude-in-chrome, with or without an action_summary (mouse
                           down/up, tap and drag are not on the read-only list, so
                           other-browser-unjudged denies them, with or without one)
  other-browser-script     every script (evaluate, evaluate_script, run_code) of a browser
                           other than claude-in-chrome, even one that only reads
  other-browser-type-submit a typing call of a browser other than claude-in-chrome with
                           any submit flag (submit, submitKey; any true spelling) or a
                           checkbox, radio or dropdown choice (fill_form field types)
  linkedin-blocked-action  click/key on Easy Apply, Connect, Connections, Follow, Message,
                           Messaging, InMail
  linkedin-apply-internal  click/key on LinkedIn Apply unless the summary says "external"
  final-submit             click/key on final-button language (submit, send, finish,
                           complete, confirm, submission...), or Next/Continue on the
                           final review
  key-needs-target         Enter/Return/Space (any modifier) unless the summary names a
                           selection or text target and has no submit language
  type-newline             keystroke tools (computer type/key, type_text, press_key) whose
                           text contains a newline or carriage return
  js-submit                javascript_tool / evaluate_script code that mentions submit,
                           KeyboardEvent, dispatchEvent or .click(
  javascript-url           navigate / new tab to a javascript: URL
  shortcut-workflow        shortcuts_execute (runs an arbitrary saved workflow)
  dialog-accept            chrome-devtools handle_dialog with anything but dismiss
  password-input           typing into anything that mentions a password
  malformed-input          unparseable stdin or unexpected shape (fail-closed)
  internal-error           a bug inside the guard itself (fail-closed)

Honest limit: the hook sees the call input only, never the page. A coordinate
click with no ref and no action_summary cannot be judged, so every click and
key press must describe itself in action_summary, and the guard is only as good
as that description. It is a backstop for the prose rules in AGENTS.md, not a
sandbox: a summary that lies, a click whose summary says only "Click Next" on a
step that is really the final one, or a bare "Click Apply" all pass. It cannot
tell which site a click lands on, so the LinkedIn rules key off the words in the
summary. It cannot see focus, so typing into a focused password field with a
neutral summary passes. Matching is on normalized text (Unicode NFKC, format and
zero-width characters stripped, whitespace collapsed, lowercased); look-alike
letters from other scripts are not folded.

Boundary decisions (each is pinned by a test):
  - Any whole-word "submit" (also submits, submitted, submission) in a click or key
    summary is denied, even "Submit Feedback". Fail-closed; reword the summary if it
    is a different control. Bare "send", "finish", "complete" and "confirm" are denied
    too, except the near-misses "send code/link", "finish later". "incomplete" and
    "autocomplete" are not whole-word matches and pass.
  - A bare "Apply" on a non-LinkedIn ATS is allowed: starting an application uses
    that label and the hook cannot see which Apply it is.
  - Next/Continue is denied only when the summary mentions the final review or the
    review page.
  - Clicks and Enter/Return/Space key presses are judged for submit and LinkedIn
    language. Tab, arrows and typing never activate a button. Enter/Return/Space
    (with or without cmd/ctrl) are additionally denied unless the summary names a
    selection or text target (select, option, dropdown, combobox, typeahead, suggest,
    autocomplete, search, filter, field, listbox, choose, checkbox, radio), because a
    focused Submit button activates on those keys. react-select needs Enter after
    typing, so a described Enter stays allowed.
  - "message", "messaging", "inmail", "connect", "connections" and "follow" are denied
    as click targets anywhere ("Follow-up", "Following", "Connected" are allowed). A
    message textarea needs no click: fill it with form_input.
  - LinkedIn Apply is allowed only when the summary says "external" and not
    "not external" / "non-external" (the one exception to the LinkedIn rule).
  - A newline or carriage return in a keystroke-dispatching call is denied (it presses
    Enter): computer action=type, computer key text, chrome-devtools type_text and
    press_key, also nested in browser_batch. Value-setting tools (form_input, fill,
    fill_form) set the DOM value with no keypress, so multi-line values pass; that is how
    multi-paragraph answers go into textareas.
  - The word "password" anywhere in a typing call's input (summary, ref, label or
    value) denies it, so a free-text answer containing that word is denied too.
  - JavaScript is for read-only inspection (reading text, counting elements). Any code
    containing submit, KeyboardEvent, dispatchEvent or .click( is denied, case
    insensitive and inside strings too. Clicks go through computer actions with a
    described action_summary. Typed `text` elsewhere is data, not code.
  - Browser tools other than claude-in-chrome (chrome-devtools, Playwright, Puppeteer, a
    built-in browser pane: any MCP tool whose name says chrome, browser, playwright or
    puppeteer) are judged too. Every click, mouse, tap, drag and key-press call of theirs is
    denied outright (click and key by other-browser-activation, or an earlier rule that also
    fires; mouse down/up, tap and drag by other-browser-unjudged), whatever
    the input carries: an injected action_summary does not help, because the summary is free
    text and those servers' schemas do not define it. That covers click and mouse_click_xy
    style tools (any tool whose short name contains "click"), press_key, a computer click or
    key action, also nested in browser_batch. Every script of theirs is denied too
    (other-browser-script), and so is a typing call with a submit flag or a checkbox, radio
    or dropdown choice (other-browser-type-submit). Typing text into a field with no
    newline, navigation, a dialog dismiss and the read-only list below stay allowed; a
    chrome-devtools fill carries no field type, so a dropdown it sets is not caught. Any other tool of theirs that is not a click, key,
    type, script, navigation or dialog call is allowed only when its name is on a short
    read-only list (screenshot, snapshot, get_/list_/read_ calls, wait, scroll, resize,
    hover, tab selection); otherwise it is denied by other-browser-unjudged, so a mouse
    down or up, a tap, a keyboard press or a file upload cannot slip through. They are not
    supported for apply work: use claude-in-chrome. A browser_ or puppeteer_ prefix is
    stripped from their tool name before it is classified, also inside browser_batch; a
    Playwright type call with submit=true presses Enter, so it is denied like a newline.
    Honest limit: the read-only list is by name, so a tool that clicks under a read-only
    name would pass.

Escape hatch: JF_APPLY_GUARD_OFF=1 (exactly "1") allows everything, for
non-apply browsing. Do not set it during apply work.

Stdlib only; runs under any python3 >= 3.9.
"""
from __future__ import annotations

import json
import os
import re
import sys
import unicodedata
from dataclasses import dataclass
from typing import Callable, Iterator, Optional

CHROME_PREFIX = "mcp__claude-in-chrome__"
# Any other MCP tool whose name says it drives a browser is judged too, and fails closed (see _is_other_browser).
BROWSER_WORDS = ("chrome", "browser", "playwright", "puppeteer")
BROWSER_NAME_PREFIXES = ("browser_", "puppeteer_")  # stripped from a short tool name before it is classified
ESCAPE_ENV = "JF_APPLY_GUARD_OFF"
MAX_BATCH_DEPTH = 3

JS_NAMES = frozenset({"javascript_tool", "evaluate_script", "evaluate", "run_code"})
TYPE_NAMES = frozenset({"form_input", "type_text", "fill", "fill_form", "type"})
CLICK_NAMES = frozenset({"click"})
KEY_NAMES = frozenset({"press_key"})
NAV_NAMES = frozenset({"navigate", "navigate_page", "new_page", "tabs_create_mcp"})
SHORTCUT_NAMES = frozenset({"shortcuts_execute"})
DIALOG_NAMES = frozenset({"handle_dialog"})
EXTRA_CLICK_ACTIONS = frozenset({"left_mouse_down", "left_mouse_up"})
ACTIVATING_KEYS = frozenset({"enter", "return", "kp_enter", "numpadenter", "space", "spacebar"})
SUMMARY_FIELD = "action_summary"

_FLAGS = re.IGNORECASE
BLOCKED_LINKEDIN = tuple(
    re.compile(p, _FLAGS)
    for p in (
        r"\beasy[\s-]*apply\b",
        r"\bconnect\b",
        r"\bconnections\b",
        r"\bfollow\b(?![\s-]*up\b)",
        r"\bmessage\b",
        r"\bmessaging\b",
        r"\bin[\s-]?mail\b",
    )
)
APPLY_WORD = re.compile(r"\bapply\b", _FLAGS)
LINKEDIN_WORD = re.compile(r"linked\s*in", _FLAGS)
EXTERNAL_WORD = re.compile(r"\bexternal\b", _FLAGS)
NOT_EXTERNAL = re.compile(r"\b(?:not|non)[\s-]+external\b", _FLAGS)
SUBMIT_LANGUAGE = tuple(
    re.compile(p, _FLAGS)
    for p in (
        r"\b(?:re)?submi(?:t(?:s|ted|ting)?|ssions?)\b",
        r"\b(?:send|finish|complete|confirm)\b",
    )
)
# Benign phrases that contain a final-button word; removed before SUBMIT_LANGUAGE runs.
FINAL_NEAR_MISS = re.compile(
    r"\bsend (?:a |the |my )?(?:verification |security |login |sms )?(?:code|otp|link)\b|\bfinish (?:this )?later\b",
    _FLAGS,
)
NEXT_WORD = re.compile(r"\b(?:next|continue)\b", _FLAGS)
FINAL_REVIEW = re.compile(r"final\s+review|review\s+page", _FLAGS)
KEY_TARGET = re.compile(
    r"\b(?:select|option|dropdown|combobox|typeahead|suggest|autocomplete|search|filter|field|listbox|choose|checkbox|radio)",
    _FLAGS,
)
NEWLINE_CHARS = re.compile("[\n\r\x0b\x0c\x85  ]")
JS_FORBIDDEN = re.compile(
    r"submit|keyboardevent|dispatchevent|\.\s*click\s*\(|\[\s*['\"`]click['\"`]\s*\]|\.\s*click\s*\.\s*(?:call|apply|bind)",
    _FLAGS,
)
PASSWORD_WORD = re.compile(r"passw(?:or)?d", _FLAGS)
JS_VALUE_ASSIGN = re.compile(r"\.\s*value\s*=(?!=)|setattribute\s*\(\s*['\"`]value", _FLAGS)

SUMMARY_HINT = "describe the click in action_summary so the guard can check it"
DEVTOOLS_HINT = (
    "this browser tool's click and press_key carry no action_summary, so the guard cannot judge them; "
    "browser tools other than claude-in-chrome (chrome-devtools, Playwright, Puppeteer, a built-in browser pane) "
    "are not supported for apply work, use claude-in-chrome"
)
# Tools of a browser other than claude-in-chrome that are known to only read or look (after the browser_/puppeteer_ prefix is
# stripped). Anything else of such a browser that is not a click, key, type, script, navigation or dialog call is denied.
READ_ONLY_OTHER_BROWSER = re.compile(
    r"screenshot|snapshot|take_screenshot|take_snapshot|get_[a-z_]+|list_[a-z_]+|read_[a-z_]+|find|wait|wait_for|scroll"
    r"|resize|resize_page|select_page|close_page|tabs|console_messages|network_requests|hover|navigate_back|navigate_forward",
    _FLAGS,
)
READ_ONLY_COMPUTER_ACTIONS = frozenset({"screenshot", "scroll", "scroll_to", "mouse_move", "wait", "zoom", "cursor_position"})
OTHER_BROWSER_HINT = (
    "this browser tool is not claude-in-chrome and is not a known read-only call, so the guard cannot tell whether it "
    "presses, taps, uploads or drags; it is not supported for apply work, use claude-in-chrome"
)
OTHER_BROWSER_ACTIVATION_HINT = (
    "clicks, mouse, tap, drag and key-press calls of a browser other than claude-in-chrome are always denied, "
    "whatever action_summary says, because the guard cannot trust a description it was never designed to read there; "
    "use claude-in-chrome for apply work"
)
OTHER_BROWSER_SCRIPT_HINT = (
    "scripts of a browser other than claude-in-chrome are always denied, even ones that only read, because a script can "
    "press keys or click through calls the text check never names (page.keyboard.press, Reflect.apply, a computed name); "
    "use claude-in-chrome for apply work"
)
OTHER_BROWSER_TYPE_PRESS_HINT = (
    "this typing call of a browser other than claude-in-chrome carries a submit flag or picks a checkbox, radio or dropdown "
    "choice, which presses Enter or makes a choice that may be the applicant's; type the text alone, and use claude-in-chrome "
    "for choices"
)
FALSE_FLAG_WORDS = frozenset({"", "false", "0", "no", "none", "null"})
# Field types that pick a choice rather than type text (a certification or criminal-history Yes/No can be a dropdown as
# easily as a checkbox): Playwright's fill_form names checkbox, radio and combobox; select, listbox and option cover other
# servers that name the field's role.
TICK_TYPES = frozenset({"checkbox", "radio", "combobox", "select", "listbox", "option"})
KEY_EXAMPLE ="Press Enter to select the highlighted option in the Country combobox"
_INVISIBLE = {"͏"}  # combining grapheme joiner: category Mn, renders as nothing


def _strip_invisible(text: str) -> str:
    folded = unicodedata.normalize("NFKC", text)
    return "".join(ch for ch in folded if unicodedata.category(ch) != "Cf" and ch not in _INVISIBLE)


def _norm(text: str) -> str:
    """NFKC, drop format/zero-width characters, collapse whitespace, lowercase."""
    return re.sub(r"\s+", " ", _strip_invisible(text)).strip().lower()


@dataclass(frozen=True)
class Denial:
    rule: str
    message: str

    @property
    def reason(self) -> str:
        return f"apply_guard[{self.rule}]: {self.message}"


@dataclass(frozen=True)
class Act:
    kind: str  # click | key | type | js | nav | shortcut | dialog | other
    name: str
    inp: dict
    summary: str  # normalized
    devtools: bool = False

    @property
    def is_activating_key(self) -> bool:
        if self.kind != "key":
            return False
        raw = self.inp.get("key") if isinstance(self.inp.get("key"), str) else self.inp.get("text")
        if not isinstance(raw, str):
            return False
        cleaned = _strip_invisible(raw)
        if raw and not cleaned.strip():
            return True  # " " or a bare newline: the space bar / Enter
        return any(token in ACTIVATING_KEYS for token in re.split(r"[\s+]+", cleaned.lower()))

    @property
    def activates(self) -> bool:
        return self.kind == "click" or self.is_activating_key


def _strip_browser_prefix(name: str) -> str:
    for prefix in BROWSER_NAME_PREFIXES:
        if name.startswith(prefix):
            return name[len(prefix):]
    return name


def _classify(name: str, inp: dict, other_browser: bool = False) -> str:
    if other_browser:
        name = _strip_browser_prefix(name)
        # Fail closed: a click-like tool of a browser we know no schema for is judged as a click (and has no action_summary).
        if "click" in name and name not in CLICK_NAMES:
            return "click"
    for kind, names in (
        ("js", JS_NAMES),
        ("type", TYPE_NAMES),
        ("click", CLICK_NAMES),
        ("key", KEY_NAMES),
        ("nav", NAV_NAMES),
        ("shortcut", SHORTCUT_NAMES),
        ("dialog", DIALOG_NAMES),
    ):
        if name in names:
            return kind
    action = inp.get("action")
    if name != "computer" or not isinstance(action, str):
        return "other"
    if "click" in action or action in EXTRA_CLICK_ACTIONS:
        return "click"
    return {"key": "key", "type": "type"}.get(action, "other")


def _build_act(name: str, inp: dict, devtools: bool) -> Act:
    raw = inp.get(SUMMARY_FIELD)
    summary = _norm(raw) if isinstance(raw, str) else ""
    return Act(_classify(name, inp, devtools), _strip_browser_prefix(name) if devtools else name, inp, summary, devtools)


def _first_match(patterns, text: str) -> bool:
    return any(p.search(text) for p in patterns)


def _strings(value, skip_summary: bool = True) -> Iterator[str]:
    """Every string nested in a tool input, except the action_summary field."""
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for key, item in value.items():
            if skip_summary and key == SUMMARY_FIELD:
                continue
            yield from _strings(item, skip_summary)
    elif isinstance(value, (list, tuple)):
        for item in value:
            yield from _strings(item, skip_summary)


def _js_code(act: Act) -> str:
    return _norm("\n".join(_strings(act.inp)))


def check_missing_summary(act: Act) -> Optional[str]:
    if act.kind not in ("click", "key") or act.summary:
        return None
    if act.devtools:
        return DEVTOOLS_HINT
    return f"{SUMMARY_HINT} (the hook sees only the call, not the page)"


def check_other_browser(act: Act) -> Optional[str]:
    """A browser tool other than claude-in-chrome that is not a known read-only call is denied: its schema is unknown, so
    a call that could press, tap, upload or drag cannot be told from one that only looks."""
    if not act.devtools or act.kind != "other":
        return None
    if act.name == "computer":
        action = act.inp.get("action")
        if isinstance(action, str) and _norm(action) in READ_ONLY_COMPUTER_ACTIONS:
            return None
    elif READ_ONLY_OTHER_BROWSER.fullmatch(act.name):
        return None
    return OTHER_BROWSER_HINT


def check_other_browser_activation(act: Act) -> Optional[str]:
    """Every click, mouse, tap, drag and key press of a browser other than claude-in-chrome is denied, whatever the input
    carries: an action_summary is free text the model writes and the other servers' schemas do not define it, so it proves
    nothing about what the call presses."""
    if not act.devtools or act.kind not in ("click", "key"):
        return None
    return OTHER_BROWSER_ACTIVATION_HINT


def check_other_browser_script(act: Act) -> Optional[str]:
    """Every script of a browser other than claude-in-chrome is denied, read-only or not: Playwright's run_code takes page
    API calls (page.keyboard.press, locator.dblclick, mouse.down) and page JS can click through Reflect.apply or a computed
    property name, none of which the js-submit text check can see."""
    if not act.devtools or act.kind != "js":
        return None
    return OTHER_BROWSER_SCRIPT_HINT


def _is_set_flag(value) -> bool:
    if isinstance(value, str):
        return _norm(value) not in FALSE_FLAG_WORDS
    return value not in (None, False, 0)


def _has_submit_flag(value) -> bool:
    if isinstance(value, dict):
        return any(
            (isinstance(key, str) and key.lower().startswith("submit") and _is_set_flag(item)) or _has_submit_flag(item)
            for key, item in value.items()
        )
    if isinstance(value, (list, tuple)):
        return any(_has_submit_flag(item) for item in value)
    return False


def _ticks_a_choice(value) -> bool:
    if isinstance(value, dict):
        kind = value.get("type")
        if isinstance(kind, str) and _norm(kind) in TICK_TYPES:
            return True
        return any(_ticks_a_choice(item) for item in value.values())
    if isinstance(value, (list, tuple)):
        return any(_ticks_a_choice(item) for item in value)
    return False


def check_other_browser_type_press(act: Act) -> Optional[str]:
    """A typing call of a browser other than claude-in-chrome that carries any submit flag (submit, submitKey, in any
    spelling of true) or picks a checkbox, radio or dropdown choice (a field `type` in TICK_TYPES, as Playwright's fill_form
    names it) is denied: each presses or chooses something."""
    if not act.devtools or act.kind != "type":
        return None
    if _has_submit_flag(act.inp) or _ticks_a_choice(act.inp):
        return OTHER_BROWSER_TYPE_PRESS_HINT
    return None


def check_linkedin_blocked(act: Act) -> Optional[str]:
    if not act.activates or not _first_match(BLOCKED_LINKEDIN, act.summary):
        return None
    return "Easy Apply, Connect, Connections, Follow, Message, Messaging and InMail are never clicked; hand it to the owner"


def check_linkedin_apply(act: Act) -> Optional[str]:
    if not act.activates:
        return None
    if not (APPLY_WORD.search(act.summary) and LINKEDIN_WORD.search(act.summary)):
        return None
    if EXTERNAL_WORD.search(act.summary) and not NOT_EXTERNAL.search(act.summary):
        return None
    return "LinkedIn Apply is allowed only when it leaves LinkedIn for an external ATS; say 'external' in action_summary once verified"


def _has_submit_language(summary: str) -> bool:
    return _first_match(SUBMIT_LANGUAGE, FINAL_NEAR_MISS.sub(" ", summary))


def check_final_submit(act: Act) -> Optional[str]:
    if not act.activates:
        return None
    if _has_submit_language(act.summary):
        return "final submit is the owner's click, never the agent's (submit, send, finish, complete and confirm wording is denied)"
    if NEXT_WORD.search(act.summary) and FINAL_REVIEW.search(act.summary):
        return "Next/Continue on the final review step submits; hand it to the owner"
    return None


def check_key_target(act: Act) -> Optional[str]:
    if not act.is_activating_key or KEY_TARGET.search(act.summary):
        return None
    return (
        "Enter, Return and Space activate whatever has focus, including a Submit button; describe the key press "
        f"with the selection or text target it acts on, e.g. '{KEY_EXAMPLE}', without final-button wording"
    )


def _dispatches_keystrokes(act: Act) -> bool:
    if act.kind == "key":
        return True
    return act.kind == "type" and (act.name == "computer" or act.name in ("type_text", "type"))


def _presses_enter_after_typing(act: Act) -> bool:
    """Playwright's type tool takes `submit: true`, which presses Enter after the text."""
    return act.devtools and act.kind == "type" and act.inp.get("submit") is True


def check_type_newline(act: Act) -> Optional[str]:
    has_newline = any(NEWLINE_CHARS.search(text) for text in _strings(act.inp))
    if not _dispatches_keystrokes(act) or not (has_newline or _presses_enter_after_typing(act)):
        return None
    return (
        "keystroke text contains a newline or carriage return, which presses Enter; type one line per call, "
        "or set multi-line text with form_input/fill, which sets the value without keypresses"
    )


def check_js_submit(act: Act) -> Optional[str]:
    if act.kind != "js" or not JS_FORBIDDEN.search(_js_code(act)):
        return None
    return (
        "scripts are read-only inspection and must not mention submit, KeyboardEvent, dispatchEvent or .click(; "
        "do clicks with a computer action and a described action_summary"
    )


def check_javascript_url(act: Act) -> Optional[str]:
    url = act.inp.get("url")
    if act.kind != "nav" or not isinstance(url, str):
        return None
    folded = "".join(ch for ch in _strip_invisible(url) if not ch.isspace() and unicodedata.category(ch) != "Cc")
    if not folded.lower().startswith("javascript:"):
        return None
    return "never navigate to a javascript: URL; it runs code on the page"


def check_shortcut(act: Act) -> Optional[str]:
    if act.kind != "shortcut":
        return None
    return "shortcuts_execute runs an arbitrary saved workflow the guard cannot inspect; do the steps with plain actions"


def check_dialog(act: Act) -> Optional[str]:
    if act.kind != "dialog":
        return None
    action = act.inp.get("action")
    if isinstance(action, str) and _norm(action) == "dismiss":
        return None
    return "accepting a browser dialog can confirm a submission; only action=dismiss is allowed"


def check_password(act: Act) -> Optional[str]:
    message = "never type into a password field; account creation and sign-in are the owner's"
    if act.kind == "type" and PASSWORD_WORD.search(_norm(json.dumps(act.inp, ensure_ascii=False))):
        return message
    if act.kind == "js":
        code = _js_code(act)
        if PASSWORD_WORD.search(code) and JS_VALUE_ASSIGN.search(code):
            return message
    return None


@dataclass(frozen=True)
class Rule:
    id: str
    check: Callable[[Act], Optional[str]]


RULES = (
    Rule("missing-summary", check_missing_summary),
    Rule("other-browser-unjudged", check_other_browser),
    Rule("linkedin-blocked-action", check_linkedin_blocked),
    Rule("linkedin-apply-internal", check_linkedin_apply),
    Rule("final-submit", check_final_submit),
    Rule("key-needs-target", check_key_target),
    Rule("type-newline", check_type_newline),
    Rule("js-submit", check_js_submit),
    Rule("javascript-url", check_javascript_url),
    Rule("shortcut-workflow", check_shortcut),
    Rule("dialog-accept", check_dialog),
    Rule("password-input", check_password),
    Rule("other-browser-activation", check_other_browser_activation),
    Rule("other-browser-script", check_other_browser_script),
    Rule("other-browser-type-submit", check_other_browser_type_press),
)


def _malformed(detail: str) -> Denial:
    return Denial("malformed-input", f"cannot inspect this call ({detail}); denied because a safety hook fails closed")


def _short(name: str) -> str:
    return name.rsplit("__", 1)[-1]


def _check_batch(inp: dict, depth: int, devtools: bool = False) -> Optional[Denial]:
    if depth > MAX_BATCH_DEPTH:
        return _malformed("browser_batch nested too deeply")
    actions = inp.get("actions")
    if not isinstance(actions, list):
        return _malformed("browser_batch actions is not a list")
    for item in actions:
        if not isinstance(item, dict) or not isinstance(item.get("name"), str):
            return _malformed("browser_batch action lacks a name")
        denial = _check_action(_short(item["name"]), item.get("input"), depth + 1, devtools)
        if denial:
            return denial
    return None


def _check_action(name: str, inp, depth: int, devtools: bool = False) -> Optional[Denial]:
    if not isinstance(inp, dict):
        return _malformed("tool_input is not an object")
    if name == "browser_batch":
        return _check_batch(inp, depth, devtools)
    act = _build_act(name, inp, devtools)
    for rule in RULES:
        message = rule.check(act)
        if message:
            return Denial(rule.id, message)
    return None


def is_browser_tool(tool: str) -> bool:
    """True for Claude in Chrome and for any other MCP tool whose name says it drives a browser (chrome, browser, playwright,
    puppeteer, in any case). The settings matcher in .claude/settings.json sends the same names here."""
    return tool.startswith(CHROME_PREFIX) or (tool.startswith("mcp__") and any(word in tool.lower() for word in BROWSER_WORDS))


def evaluate(payload) -> Optional[Denial]:
    """Judge one parsed hook payload. None means allow."""
    if not isinstance(payload, dict):
        return _malformed("hook input is not an object")
    tool = payload.get("tool_name")
    if not isinstance(tool, str) or not tool:
        return _malformed("tool_name missing")
    if not is_browser_tool(tool):
        return None
    return _check_action(_short(tool), payload.get("tool_input"), 0, not tool.startswith(CHROME_PREFIX))


def evaluate_stdin(text: str) -> Optional[Denial]:
    """Parse and judge raw stdin; any failure is a denial."""
    try:
        payload = json.loads(text)
    except (ValueError, RecursionError):
        return _malformed("stdin is not valid JSON")
    try:
        return evaluate(payload)
    except Exception as exc:  # a safety hook must never fall open on its own bug
        return Denial("internal-error", f"guard failed while inspecting this call ({type(exc).__name__}); denied")


def is_disabled() -> bool:
    return os.environ.get(ESCAPE_ENV) == "1"


def deny_output(denial: Denial) -> str:
    return json.dumps(
        {
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "deny",
                "permissionDecisionReason": denial.reason,
            }
        }
    )


def main() -> int:
    if is_disabled():
        return 0
    try:
        text = sys.stdin.read()
    except (OSError, UnicodeDecodeError):
        text = ""
    denial = evaluate_stdin(text)
    if denial:
        print(deny_output(denial))
    return 0


if __name__ == "__main__":
    sys.exit(main())
