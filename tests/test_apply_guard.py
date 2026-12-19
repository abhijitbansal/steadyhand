"""Tests for the apply submit-guard PreToolUse hook (scripts/hooks/apply_guard.py).

Every block rule has bad inputs that must be denied (with the right rule id)
and near-misses that must be allowed. Rule ids in the table make a removed rule
fail loudly: the input is allowed or another rule fires, so the id mismatches.
"""

import importlib.util
import json
import os
import re
import shlex
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
SCRIPT = REPO / "scripts" / "hooks" / "apply_guard.py"
SETTINGS = REPO / ".claude" / "settings.json"

_spec = importlib.util.spec_from_file_location("apply_guard", SCRIPT)
guard = importlib.util.module_from_spec(_spec)
sys.modules["apply_guard"] = guard
_spec.loader.exec_module(guard)

CHROME = "mcp__claude-in-chrome__"
DEVTOOLS = "mcp__chrome-devtools__"


def click(summary, tool=CHROME + "computer", **extra):
    base = {"action": "left_click", "ref": "ref_1"} if tool.endswith("computer") else {"uid": "1_2"}
    if summary is not None:
        base["action_summary"] = summary
    return tool, {**base, **extra}


def dt_click(summary):
    return click(summary, tool=DEVTOOLS + "click")


def key(name, summary, tool=CHROME + "computer"):
    base = {"action": "key", "text": name} if tool.endswith("computer") else {"key": name}
    if summary is not None:
        base["action_summary"] = summary
    return tool, base


def dt_key(name, summary):
    return key(name, summary, tool=DEVTOOLS + "press_key")


def js(code, field="text", tool=CHROME + "javascript_tool"):
    payload = {field: code}
    if tool.endswith("javascript_tool"):
        payload["action"] = "javascript_exec"
    return tool, payload


def batch(*actions):
    return CHROME + "browser_batch", {"actions": [{"name": n, "input": i} for n, i in actions]}


def sub(case):
    """Turn a (tool, input) case into a batch sub-action (name without prefix)."""
    return case[0].split("__")[-1], case[1]


# (id, (tool, input), expected rule id or None for allow)
CASES = [
    # --- missing-summary: clicks and key presses must say what they do ---
    ("deny-coordinate-click-no-summary", (CHROME + "computer", {"action": "left_click", "coordinate": [10, 20]}), "missing-summary"),
    ("deny-devtools-click-no-summary", click(None, tool=DEVTOOLS + "click"), "missing-summary"),
    ("deny-key-no-summary", key("Return", None), "missing-summary"),
    ("deny-devtools-key-no-summary", dt_key("Enter", None), "missing-summary"),
    ("deny-whitespace-summary", click("   "), "missing-summary"),
    ("deny-non-string-summary", click(None, action_summary=["Click Next"]), "missing-summary"),
    ("allow-click-with-summary", click("Click the Upload resume button"), None),
    ("allow-tab-key-with-summary", key("Tab", "Tab to the next field"), None),
    ("allow-screenshot-no-summary", (CHROME + "computer", {"action": "screenshot"}), None),
    ("allow-scroll-no-summary", (CHROME + "computer", {"action": "scroll", "coordinate": [1, 2]}), None),
    ("allow-form-input-no-summary", (CHROME + "form_input", {"ref": "ref_2", "value": "Ada Example"}), None),
    ("allow-navigate", (CHROME + "navigate", {"url": "https://example.com/jobs/1"}), None),
    ("allow-tabs-context", (CHROME + "tabs_context_mcp", {}), None),
    # --- final-submit: submit language on a click or Enter key ---
    ("deny-submit-application", click("Click Submit Application"), "final-submit"),
    ("deny-bare-submit", click("Click submit"), "final-submit"),
    # Boundary: any whole-word "submit" is denied (fail-closed), even a feedback link.
    ("deny-submit-feedback-boundary", click("Click the Submit Feedback link"), "final-submit"),
    ("deny-send-application", click("Click Send application"), "final-submit"),
    ("deny-send-my-application", click("Click Send my application"), "final-submit"),
    ("deny-finish-application", click("Click Finish application"), "final-submit"),
    ("deny-confirm-and-submit", click("Click Confirm and submit"), "final-submit"),
    ("deny-next-on-final-review", click("Click Next on the final review step"), "final-submit"),
    ("deny-continue-review-page", click("Click Continue to the review page"), "final-submit"),
    ("deny-devtools-submit", dt_click("Click Submit application"), "final-submit"),
    ("deny-enter-submits", key("Return", "Press Return to submit the application"), "final-submit"),
    ("deny-devtools-enter-submits", dt_key("Enter", "Press Enter to send application"), "final-submit"),
    ("deny-ctrl-enter-submits", key("ctrl+Return", "Press ctrl+Return to submit"), "final-submit"),
    ("allow-next-step-2", click("Click Next on step 2 of 6"), None),
    ("allow-save-and-continue", click("Click Save and Continue"), None),
    ("allow-continue-my-experience", click("Click Continue on the My Experience step"), None),
    ("allow-send-code", click("Click Send code to my phone"), None),
    ("allow-finish-later", click("Click Finish later"), None),
    ("allow-enter-picks-option", key("Return", "Press Enter to pick the highlighted option"), None),
    # Boundary: only clicks and Enter are judged; Tab does not activate anything.
    ("allow-tab-past-submit", key("Tab", "Tab past the Submit Application button"), None),
    # --- linkedin-blocked-action: Easy Apply, Connect, Follow, Message ---
    ("deny-easy-apply", click("Click Easy Apply"), "linkedin-blocked-action"),
    ("deny-easy-hyphen-apply", click("Click the Easy-Apply button"), "linkedin-blocked-action"),
    ("deny-easy-apply-even-if-external-word", click("Click Easy Apply on LinkedIn (external)"), "linkedin-blocked-action"),
    ("deny-connect", click("Click Connect"), "linkedin-blocked-action"),
    ("deny-follow", click("Click Follow"), "linkedin-blocked-action"),
    ("deny-send-message", click("Click Send message"), "linkedin-blocked-action"),
    ("deny-message", click("Click Message"), "linkedin-blocked-action"),
    ("deny-enter-on-connect", key("Return", "Press Enter on the Connect button"), "linkedin-blocked-action"),
    ("allow-follow-up-field", click("Click the Follow-up date field"), None),
    ("allow-following-tab", click("Click the Following tab"), None),
    ("allow-connected-apps", click("Click Connected apps"), None),
    ("allow-applications-tab", click("Click the Applications tab"), None),
    # --- linkedin-apply-internal: Apply only when it leaves LinkedIn ---
    ("deny-linkedin-apply", click("Click Apply on LinkedIn"), "linkedin-apply-internal"),
    ("deny-linkedin-apply-page", click("Click the Apply button on the LinkedIn job page"), "linkedin-apply-internal"),
    ("deny-linkedin-apply-not-external", click("Click Apply (not external) on LinkedIn"), "linkedin-apply-internal"),
    ("allow-linkedin-apply-external", click("Click Apply (external site) on LinkedIn"), None),
    ("allow-linkedin-external-apply", click("Click the external Apply button on LinkedIn"), None),
    ("allow-apply-on-company-ats", click("Click Apply on the company careers page"), None),
    # --- js-submit: programmatic submission through javascript_tool / evaluate_script ---
    ("deny-js-form-submit", js("document.querySelector('form').submit()"), "js-submit"),
    ("deny-js-jquery-submit", js("$('form').submit ()"), "js-submit"),
    ("deny-js-request-submit", js("document.forms[0].requestSubmit()"), "js-submit"),
    ("deny-js-dispatch-submit-event", js("f.dispatchEvent(new Event('submit', {bubbles: true}))"), "js-submit"),
    ("deny-js-submit-event-class", js('f.dispatchEvent(new SubmitEvent("submit"))'), "js-submit"),
    ("deny-js-click-type-submit", js("document.querySelector('[type=submit]').click()"), "js-submit"),
    ("deny-js-click-type-submit-quoted", js("document.querySelector('button[type=\"submit\"]').click()"), "js-submit"),
    ("deny-js-expression-field", js("form.submit()", field="expression"), "js-submit"),
    ("deny-js-script-field", js("form.submit()", field="script"), "js-submit"),
    ("deny-js-code-field", js("form.submit()", field="code"), "js-submit"),
    ("deny-devtools-evaluate-script", js("() => document.forms[0].submit()", field="function", tool=DEVTOOLS + "evaluate_script"), "js-submit"),
    ("allow-js-read-title", js("document.title"), None),
    ("allow-js-count-inputs", js("document.querySelectorAll('input').length"), None),
    # JS is read-only inspection: any submit/click/KeyboardEvent/dispatchEvent text is denied.
    ("deny-js-read-submit-label", js("document.querySelector('[type=submit]').textContent"), "js-submit"),
    ("deny-js-click-next", js("document.querySelector('button.next').click()"), "js-submit"),
    ("deny-devtools-evaluate-read", js("() => document.title", field="function", tool=DEVTOOLS + "evaluate_script"), "other-browser-script"),
    # Typed text is data, not code: only javascript_tool/evaluate_script `text` is scanned.
    ("allow-typing-text-that-mentions-submit-call", (CHROME + "computer", {"action": "type", "text": "I wrote form.submit() once", "action_summary": "Type into the cover note box"}), None),
    # --- password-input: never type into a password field ---
    ("deny-form-input-password-summary", (CHROME + "form_input", {"ref": "ref_9", "value": "x", "action_summary": "Fill the Password field"}), "password-input"),
    ("deny-form-input-password-ref", (CHROME + "form_input", {"ref": "password_field", "value": "x"}), "password-input"),
    ("deny-form-input-password-value", (CHROME + "form_input", {"ref": "ref_9", "value": "my password"}), "password-input"),
    ("deny-devtools-fill-password", (DEVTOOLS + "fill", {"uid": "3_1", "value": "x", "action_summary": "Fill Confirm password"}), "password-input"),
    ("deny-devtools-fill-form-password", (DEVTOOLS + "fill_form", {"elements": [{"uid": "1", "value": "x", "label": "Password"}]}), "password-input"),
    ("deny-type-text-password", (DEVTOOLS + "type_text", {"text": "abc", "action_summary": "type into password input"}), "password-input"),
    ("deny-computer-type-password", (CHROME + "computer", {"action": "type", "text": "abc", "action_summary": "Type password"}), "password-input"),
    ("deny-js-set-password-value", js("document.querySelector('input[type=password]').value = 'x'"), "password-input"),
    ("allow-form-input-name", (CHROME + "form_input", {"ref": "ref_2", "value": "Ada Example", "action_summary": "Fill Full name"}), None),
    ("allow-fill-form-email", (DEVTOOLS + "fill_form", {"elements": [{"uid": "1", "value": "ada@example.com", "label": "Email"}]}), None),
    ("allow-computer-type-name", (CHROME + "computer", {"action": "type", "text": "Ada", "action_summary": "Type first name"}), None),
    ("allow-js-set-email-value", js("document.querySelector('input[name=email]').value = 'ada@example.com'"), None),
    # --- key-needs-target: Enter/Return/Space activate whatever has focus ---
    ("deny-space-key-neutral", key("space", "Press space on the focused button"), "key-needs-target"),
    ("deny-space-char-key", key(" ", "Press the space bar"), "key-needs-target"),
    ("deny-bare-enter", key("Enter", "Press Enter"), "key-needs-target"),
    ("deny-enter-neutral-go", key("Return", "go"), "key-needs-target"),
    ("deny-devtools-enter-neutral", dt_key("Enter", "x"), "key-needs-target"),
    ("deny-cmd-enter-neutral", key("cmd+Return", "Press cmd+Return"), "key-needs-target"),
    ("deny-ctrl-enter-neutral", key("ctrl+Enter", "Press ctrl+Enter"), "key-needs-target"),
    ("deny-batch-enter-neutral", batch(sub(key("Return", "go"))), "key-needs-target"),
    ("deny-space-with-submit-language", key("space", "Press space to submit the form"), "final-submit"),
    ("deny-enter-select-and-submit", key("Enter", "Press Enter to select and submit"), "final-submit"),
    ("deny-enter-finish", key("Return", "Press Enter to finish"), "final-submit"),
    ("allow-enter-country-combobox", key("Return", "Press Enter to select the highlighted option in the Country combobox"), None),
    ("allow-space-checkbox", key("space", "Press space to toggle the Relocation checkbox"), None),
    ("allow-enter-city-search-field", key("Enter", "Press Enter after typing in the City search field"), None),
    # A browser other than claude-in-chrome never gets a described Enter: see other-browser-activation below.
    ("deny-devtools-enter-listbox-even-described", dt_key("Enter", "Press Enter to choose an item in the listbox"), "other-browser-activation"),
    ("allow-arrow-key-neutral", key("Down", "Arrow down"), None),
    # --- type-newline: keystroke tools only; a newline keystroke presses Enter ---
    ("deny-type-trailing-newline", (CHROME + "computer", {"action": "type", "text": "hello\n", "action_summary": "Type into the name field"}), "type-newline"),
    ("deny-type-crlf", (CHROME + "computer", {"action": "type", "text": "a\r\nb", "action_summary": "Type"}), "type-newline"),
    ("deny-type-lone-cr", (CHROME + "computer", {"action": "type", "text": "a\rb", "action_summary": "Type"}), "type-newline"),
    ("deny-devtools-type-text-newline", (DEVTOOLS + "type_text", {"text": "x\n"}), "type-newline"),
    ("deny-key-text-newline", key("Tab\nTab", "Tab twice"), "type-newline"),
    ("deny-devtools-press-key-newline", dt_key("Tab\nTab", "Tab twice"), "type-newline"),
    ("deny-batch-computer-type-newline", batch(("computer", {"action": "type", "text": "hi\n", "action_summary": "Type"})), "type-newline"),
    ("deny-batch-type-text-newline", batch(("type_text", {"text": "hi\r", "action_summary": "Type"})), "type-newline"),
    # Value-setting tools set the DOM value with no keypress: multi-line answers are fine.
    ("allow-form-input-multiline", (CHROME + "form_input", {"ref": "r1", "value": "Para one.\n\nPara two.\r\nPara three."}), None),
    ("allow-devtools-fill-multiline", (DEVTOOLS + "fill", {"uid": "3_1", "value": "line1\nline2\n"}), None),
    ("allow-fill-form-multiline", (DEVTOOLS + "fill_form", {"elements": [{"uid": "1", "value": "x\ny"}]}), None),
    ("allow-batch-form-input-multiline", batch(("form_input", {"ref": "r1", "value": "a\nb"})), None),
    ("allow-form-input-long-multiline-cover-letter", (CHROME + "form_input", {"ref": "r1", "value": ("Dear team,\n" + "word " * 200 + "\n\n") * 4, "action_summary": "Fill the cover letter textarea"}), None),
    ("allow-type-single-line", (CHROME + "computer", {"action": "type", "text": "Ada Example", "action_summary": "Type the name"}), None),
    # --- final-submit: widened final-button language ---
    ("deny-click-send", click("Click Send"), "final-submit"),
    ("deny-click-finish", click("Click Finish"), "final-submit"),
    ("deny-click-complete", click("Click Complete"), "final-submit"),
    ("deny-click-confirm", click("Click Confirm"), "final-submit"),
    ("deny-complete-submission", click("Complete submission"), "final-submit"),
    ("deny-submissions-plural", click("Open the submissions list"), "final-submit"),
    ("deny-submits-form", click("Click Submits form"), "final-submit"),
    ("deny-submitted", click("Click Submitted"), "final-submit"),
    ("deny-resubmit", click("Click Resubmit"), "final-submit"),
    ("deny-zero-width-submit", click("Click Sub​mit"), "final-submit"),
    ("deny-soft-hyphen-submit", click("Click Su­bmit"), "final-submit"),
    ("deny-fullwidth-submit", click("Click Ｓｕｂｍｉｔ"), "final-submit"),
    ("deny-uppercase-submit-extra-space", click("CLICK   SUBMIT"), "final-submit"),
    ("deny-zero-width-final-review", click("Click Next on the fi​nal review step"), "final-submit"),
    ("allow-send-verification-code", click("Click Send verification code"), None),
    ("allow-click-incomplete", click("Click Incomplete"), None),
    ("allow-autocomplete-suggestion", click("Click the autocomplete suggestion"), None),
    # Documented limit: a bare "Apply" off LinkedIn is how an application starts, so it is allowed.
    ("allow-bare-apply-company-ats", click("Click Apply button at the top of the posting"), None),
    # --- linkedin-blocked-action: wider words ---
    ("deny-messaging", click("Open Messaging"), "linkedin-blocked-action"),
    ("deny-inmail", click("Click InMail"), "linkedin-blocked-action"),
    ("deny-connections", click("Open My Connections"), "linkedin-blocked-action"),
    ("deny-zero-width-easy-apply", click("Click Easy​ Apply"), "linkedin-blocked-action"),
    ("allow-connected-badge", click("Click the Connected badge"), None),
    ("allow-follow-up-reminder", click("Click Follow-up reminder"), None),
    # --- js-submit: bypasses from review ---
    ("deny-js-bracket-submit", js("document.forms[0]['submit']()"), "js-submit"),
    ("deny-js-prototype-submit", js("HTMLFormElement.prototype.submit.call(f)"), "js-submit"),
    ("deny-js-keyboard-event", js("el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}))"), "js-submit"),
    ("deny-js-keyboard-event-only", js("new KeyboardEvent('keydown',{key:'Enter'})"), "js-submit"),
    ("deny-js-split-string-click", js("[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Sub'+'mit')).click()"), "js-submit"),
    ("deny-js-uppercase-submit", js("F.SUBMIT()"), "js-submit"),
    ("deny-js-bracket-click", js("btn['click']()"), "js-submit"),
    ("deny-js-click-call", js("b.click.call(b)"), "js-submit"),
    ("deny-js-zero-width-submit", js("form.sub​mit()"), "js-submit"),
    ("deny-js-submit-in-arguments-field", (CHROME + "javascript_tool", {"action": "javascript_exec", "text": "1", "args": ["submit"]}), "js-submit"),
    ("allow-js-class-named-click-me", js("document.querySelector('.click-me').className"), None),
    # --- password-input: wider ---
    ("deny-zero-width-password", (CHROME + "form_input", {"ref": "r1", "value": "x", "action_summary": "Fill pass​word"}), "password-input"),
    ("deny-js-set-attribute-password", js("document.querySelector('input[type=password]').setAttribute('value','x')"), "password-input"),
    # --- javascript-url: navigation that runs code ---
    ("deny-navigate-javascript-url", (CHROME + "navigate", {"url": "javascript:document.forms[0].submit()"}), "javascript-url"),
    ("deny-navigate-javascript-url-upper", (CHROME + "navigate", {"url": "JavaScript:alert(1)"}), "javascript-url"),
    ("deny-navigate-javascript-url-leading-space", (CHROME + "navigate", {"url": "  javascript:alert(1)"}), "javascript-url"),
    ("deny-navigate-javascript-url-tab-inside", (CHROME + "navigate", {"url": "java\tscript:alert(1)"}), "javascript-url"),
    ("deny-navigate-javascript-url-zero-width", (CHROME + "navigate", {"url": "java​script:alert(1)"}), "javascript-url"),
    ("deny-devtools-navigate-page-javascript", (DEVTOOLS + "navigate_page", {"type": "url", "url": "javascript:void(0)"}), "javascript-url"),
    ("deny-devtools-new-page-javascript", (DEVTOOLS + "new_page", {"url": "javascript:void(0)"}), "javascript-url"),
    ("deny-tabs-create-javascript", (CHROME + "tabs_create_mcp", {"url": "javascript:void(0)"}), "javascript-url"),
    ("allow-devtools-navigate-https", (DEVTOOLS + "navigate_page", {"type": "url", "url": "https://example.com/a"}), None),
    ("allow-navigate-back", (CHROME + "navigate", {"url": "back"}), None),
    ("allow-navigate-url-mentions-javascript-in-query", (CHROME + "navigate", {"url": "https://example.com/?q=javascript:"}), None),
    # --- shortcut-workflow / dialog-accept ---
    ("deny-shortcuts-execute", (CHROME + "shortcuts_execute", {"command": "apply"}), "shortcut-workflow"),
    ("allow-shortcuts-list", (CHROME + "shortcuts_list", {}), None),
    ("deny-handle-dialog-accept", (DEVTOOLS + "handle_dialog", {"action": "accept"}), "dialog-accept"),
    ("deny-handle-dialog-accept-upper", (DEVTOOLS + "handle_dialog", {"action": " Accept "}), "dialog-accept"),
    ("deny-handle-dialog-no-action", (DEVTOOLS + "handle_dialog", {}), "dialog-accept"),
    ("allow-handle-dialog-dismiss", (DEVTOOLS + "handle_dialog", {"action": "dismiss"}), None),
    # --- browser_batch: every nested action is judged ---
    ("deny-batch-with-submit-click", batch(("form_input", {"ref": "r1", "value": "Ada Example"}), sub(click("Click Submit Application"))), "final-submit"),
    ("deny-batch-click-no-summary", batch(sub(click(None))), "missing-summary"),
    ("deny-batch-password-fill", batch(("form_input", {"ref": "r1", "value": "x", "action_summary": "Fill password"})), "password-input"),
    ("deny-batch-js-submit", batch(sub(js("form.submit()"))), "js-submit"),
    ("deny-nested-batch", batch(("browser_batch", {"actions": [{"name": "computer", "input": click("Click Easy Apply")[1]}]})), "linkedin-blocked-action"),
    ("deny-batch-bad-action-shape", (CHROME + "browser_batch", {"actions": ["click it"]}), "malformed-input"),
    ("deny-batch-actions-not-list", (CHROME + "browser_batch", {"actions": "click"}), "malformed-input"),
    ("deny-batch-action-input-not-dict", (CHROME + "browser_batch", {"actions": [{"name": "computer", "input": "x"}]}), "malformed-input"),
    ("deny-batch-missing-name", (CHROME + "browser_batch", {"actions": [{"input": {}}]}), "malformed-input"),
    ("allow-batch-plain-fills", batch(("form_input", {"ref": "r1", "value": "Ada Example"}), ("form_input", {"ref": "r2", "value": "555-0100"})), None),
    # --- malformed-input on a browser tool ---
    ("deny-tool-input-not-dict", (CHROME + "computer", "left_click"), "malformed-input"),
    ("deny-tool-input-missing", (CHROME + "computer", None), "malformed-input"),
    # --- any other browser tool (Playwright, Puppeteer, the built-in browser pane) is judged too, and fails closed ---
    ("deny-playwright-click-no-summary", ("mcp__playwright__browser_click", {"element": "Submit", "ref": "e5"}), "missing-summary"),
    ("deny-puppeteer-click-no-summary", ("mcp__puppeteer__puppeteer_click", {"selector": "#go"}), "missing-summary"),
    ("deny-builtin-browser-click-no-summary", ("mcp__Claude_Browser__click", {"ref": "e5"}), "missing-summary"),
    ("deny-remote-builtin-browser-press-key-no-summary", ("mcp__remote-devices__Claude_Browser__press_key", {"key": "Enter"}), "missing-summary"),
    ("deny-playwright-evaluate-click", ("mcp__playwright__browser_evaluate", {"function": "() => document.querySelector('button').click()"}), "js-submit"),
    ("deny-playwright-type-with-submit-flag", ("mcp__playwright__browser_type", {"ref": "e1", "text": "hello", "submit": True}), "type-newline"),
    ("deny-playwright-type-newline", ("mcp__playwright__browser_type", {"ref": "e1", "text": "a\nb"}), "type-newline"),
    ("deny-playwright-password", ("mcp__playwright__browser_type", {"ref": "e1", "text": "x", "element": "Password"}), "password-input"),
    ("deny-playwright-dialog-accept", ("mcp__playwright__browser_handle_dialog", {"accept": True}), "dialog-accept"),
    ("deny-playwright-navigate-javascript-url", ("mcp__playwright__browser_navigate", {"url": "javascript:void(0)"}), "javascript-url"),
    ("allow-playwright-snapshot", ("mcp__playwright__browser_snapshot", {}), None),
    ("allow-playwright-type-plain", ("mcp__playwright__browser_type", {"ref": "e1", "text": "Ada Example"}), None),
    # A script on a browser other than claude-in-chrome is denied even when it only reads: a script can press keys or click
    # through an API the text check never names (page.keyboard.press, Reflect.apply, a computed property name).
    ("deny-playwright-evaluate-read-only", ("mcp__playwright__browser_evaluate", {"function": "() => document.title"}), "other-browser-script"),
    ("allow-builtin-browser-screenshot", ("mcp__Claude_Browser__screenshot", {}), None),
    # --- other browsers: a tool the guard cannot classify as read-only is denied, not allowed ---
    ("deny-other-browser-mouse-down", ("mcp__playwright__browser_mouse_down", {}), "other-browser-unjudged"),
    ("deny-other-browser-mouse-up", ("mcp__playwright__browser_mouse_up", {}), "other-browser-unjudged"),
    ("deny-other-browser-puppeteer-tap", ("mcp__puppeteer__puppeteer_tap", {"selector": "#go"}), "other-browser-unjudged"),
    ("deny-other-browser-keyboard-press", ("mcp__Claude_Browser__keyboard_press", {"key": "Enter"}), "other-browser-unjudged"),
    ("deny-other-browser-file-upload", ("mcp__playwright__browser_file_upload", {"paths": ["a.pdf"]}), "other-browser-unjudged"),
    ("deny-other-browser-computer-triple-click", ("mcp__Claude_Browser__computer", {"action": "triple_click"}), "missing-summary"),
    ("deny-other-browser-computer-unknown-action", ("mcp__Claude_Browser__computer", {"action": "hold_key", "text": "Enter"}), "other-browser-unjudged"),
    ("deny-other-browser-batched-click", ("mcp__playwright__browser_batch", {"actions": [{"name": "browser_click", "input": {"ref": "e1"}}]}), "missing-summary"),
    # --- other-browser-activation: no click, mouse, tap, drag or key press on a non-Chrome browser, whatever the summary says ---
    ("deny-playwright-click-with-summary", ("mcp__playwright__browser_click", {"element": "Next", "ref": "e5", "action_summary": "Click Next to go on"}), "other-browser-activation"),
    ("deny-playwright-mouse-click-xy-with-summary", ("mcp__playwright__browser_mouse_click_xy", {"x": 10, "y": 20, "action_summary": "Click the blue button"}), "other-browser-activation"),
    ("deny-playwright-press-key-enter-with-summary", ("mcp__playwright__browser_press_key", {"key": "Enter", "action_summary": "Press Enter to choose the option in the dropdown field"}), "other-browser-activation"),
    ("deny-playwright-press-key-tab-with-summary", ("mcp__playwright__browser_press_key", {"key": "Tab", "action_summary": "Tab to the next field"}), "other-browser-activation"),
    ("deny-devtools-click-neutral-summary", dt_click("Click the Upload resume button"), "other-browser-activation"),
    ("deny-builtin-browser-computer-click-with-summary", ("mcp__Claude_Browser__computer", {"action": "left_click", "coordinate": [1, 2], "action_summary": "Click the Upload resume button"}), "other-browser-activation"),
    ("deny-builtin-browser-computer-key-with-summary", ("mcp__Claude_Browser__computer", {"action": "key", "text": "Tab", "action_summary": "Tab to the next field"}), "other-browser-activation"),
    ("deny-other-browser-batched-click-with-summary", ("mcp__playwright__browser_batch", {"actions": [{"name": "browser_click", "input": {"ref": "e1", "action_summary": "Click the Upload resume button"}}]}), "other-browser-activation"),
    ("deny-other-browser-nested-batch-press-key-with-summary", ("mcp__playwright__browser_batch", {"actions": [{"name": "browser_batch", "input": {"actions": [{"name": "browser_press_key", "input": {"key": "Enter", "action_summary": "Press Enter to select the option in the dropdown"}}]}}]}), "other-browser-activation"),
    ("deny-playwright-drag-with-summary", ("mcp__playwright__browser_drag", {"startRef": "e1", "endRef": "e2", "action_summary": "Drag the file to the upload box"}), "other-browser-unjudged"),
    ("deny-playwright-mouse-down-with-summary", ("mcp__playwright__browser_mouse_down", {"action_summary": "Hold the mouse on the slider"}), "other-browser-unjudged"),
    # --- other-browser-script: no script of a non-Chrome browser runs, read-only or not ---
    ("deny-playwright-run-code-keyboard-press", ("mcp__playwright__browser_run_code", {"code": "async (page) => { await page.keyboard.press('Enter') }"}), "other-browser-script"),
    ("deny-playwright-run-code-dblclick", ("mcp__playwright__browser_run_code", {"code": "async (page) => { await page.locator('#go').dblclick() }"}), "other-browser-script"),
    ("deny-playwright-run-code-mouse", ("mcp__playwright__browser_run_code", {"code": "async (page) => { await page.mouse.down(); await page.mouse.up() }"}), "other-browser-script"),
    ("deny-devtools-evaluate-reflect-apply-click", js("(el) => Reflect.apply(HTMLElement.prototype.click, el, [])", field="function", tool=DEVTOOLS + "evaluate_script"), "other-browser-script"),
    ("deny-devtools-evaluate-computed-click", js("(el) => el['cli' + 'ck']()", field="function", tool=DEVTOOLS + "evaluate_script"), "other-browser-script"),
    ("deny-batched-other-browser-script", ("mcp__playwright__browser_batch", {"actions": [{"name": "browser_evaluate", "input": {"function": "() => 1"}}]}), "other-browser-script"),
    # --- other-browser-type-submit: a submit flag on a non-Chrome typing call presses Enter, whatever its spelling ---
    ("deny-devtools-type-text-submit-key", (DEVTOOLS + "type_text", {"text": "hello", "submitKey": "Enter"}), "other-browser-type-submit"),
    ("deny-playwright-type-submit-string", ("mcp__playwright__browser_type", {"ref": "e1", "text": "hello", "submit": "true"}), "other-browser-type-submit"),
    ("deny-playwright-fill-form-checkbox", ("mcp__playwright__browser_fill_form", {"fields": [{"name": "I certify", "type": "checkbox", "ref": "e3", "value": "true"}]}), "other-browser-type-submit"),
    ("deny-playwright-fill-form-radio", ("mcp__playwright__browser_fill_form", {"fields": [{"name": "Yes", "type": "radio", "ref": "e4", "value": "true"}]}), "other-browser-type-submit"),
    ("deny-playwright-fill-form-combobox", ("mcp__playwright__browser_fill_form", {"fields": [{"name": "Have you ever been convicted?", "type": "combobox", "ref": "e5", "value": "No"}]}), "other-browser-type-submit"),
    ("allow-playwright-type-submit-false", ("mcp__playwright__browser_type", {"ref": "e1", "text": "Ada Example", "submit": False}), None),
    ("allow-playwright-fill-form-textbox", ("mcp__playwright__browser_fill_form", {"fields": [{"name": "First name", "type": "textbox", "ref": "e2", "value": "Ada"}]}), None),
    ("allow-playwright-hover-read-only",("mcp__playwright__browser_hover", {"ref": "e5"}), None),
    ("allow-other-browser-computer-screenshot",("mcp__Claude_Browser__computer", {"action": "screenshot"}), None),
    ("allow-other-browser-list-pages", (DEVTOOLS + "list_pages", {}), None),
    ("allow-other-browser-wait-for", (DEVTOOLS + "wait_for", {"text": "Done"}), None),
    ("allow-chrome-unlisted-tool-unaffected", (CHROME + "read_page", {}), None),
    # --- non-browser tools are never inspected ---
    ("allow-bash-mentions-submit", ("Bash", {"command": "echo Submit Application"}), None),
    ("allow-gmail-tool", ("mcp__claude_ai_Gmail__create_draft", {"subject": "password submit"}), None),
    ("allow-non-browser-garbage-input", ("Read", "not a dict"), None),
]


def payload_for(case):
    tool, tool_input = case
    return {"hook_event_name": "PreToolUse", "tool_name": tool, "tool_input": tool_input}


def rule_of(denial):
    return None if denial is None else denial.rule


@pytest.mark.parametrize("case, expected", [(c, e) for _, c, e in CASES], ids=[i for i, _, _ in CASES])
def test_rule_table(case, expected):
    assert rule_of(guard.evaluate(payload_for(case))) == expected


def test_every_rule_has_a_denying_case():
    covered = {expected for _, _, expected in CASES if expected}
    assert covered == {rule.id for rule in guard.RULES} | {"malformed-input"}


def test_every_rule_has_a_near_miss_allow_case():
    assert sum(1 for _, _, expected in CASES if expected is None) >= len(guard.RULES)


def test_denial_reason_names_the_rule():
    denial = guard.evaluate(payload_for(click("Click Submit Application")))
    assert denial.reason.startswith("apply_guard[final-submit]: ")


def test_missing_summary_reason_tells_agent_what_to_do():
    denial = guard.evaluate(payload_for(click(None)))
    assert "describe the click in action_summary so the guard can check it" in denial.reason


@pytest.mark.parametrize(
    "stdin",
    ["", "   ", "not json", "{", "[]", "null", "42", '"str"', "{}", '{"tool_name": 5}', '{"tool_input": {}}'],
)
def test_unparseable_or_wrong_shape_is_denied(stdin):
    denial = guard.evaluate_stdin(stdin)
    assert denial is not None and denial.rule == "malformed-input"


def test_dict_without_tool_name_string_is_denied():
    assert rule_of(guard.evaluate({"tool_input": {}})) == "malformed-input"


def test_internal_error_in_a_rule_is_denied_not_allowed(monkeypatch):
    def boom(act):
        raise RuntimeError("bug")

    monkeypatch.setattr(guard, "RULES", (guard.Rule("boom", boom),))
    stdin = json.dumps(payload_for(click("Click Next on step 2 of 6")))
    denial = guard.evaluate_stdin(stdin)
    assert denial is not None and denial.rule == "internal-error"


def test_batch_depth_is_capped_fail_closed():
    inner = {"actions": []}
    for _ in range(guard.MAX_BATCH_DEPTH + 2):
        inner = {"actions": [{"name": "browser_batch", "input": inner}]}
    assert rule_of(guard.evaluate(payload_for((CHROME + "browser_batch", inner)))) == "malformed-input"


def test_devtools_missing_summary_says_devtools_is_unsupported():
    denial = guard.evaluate(payload_for(dt_click(None)))
    assert denial.rule == "missing-summary"
    assert "not supported for apply work" in denial.reason
    assert "claude-in-chrome" in denial.reason


def test_chrome_missing_summary_does_not_mention_devtools():
    denial = guard.evaluate(payload_for(click(None)))
    assert "devtools" not in denial.reason


def test_key_target_reason_shows_how_to_describe_the_key_press():
    denial = guard.evaluate(payload_for(key("Enter", "Press Enter")))
    assert denial.rule == "key-needs-target"
    assert "Press Enter to select the highlighted option in the Country combobox" in denial.reason


def test_js_reason_says_js_is_read_only_and_clicks_use_computer():
    denial = guard.evaluate(payload_for(js("form.submit()")))
    assert "read-only" in denial.reason and "computer" in denial.reason


def test_normalize_strips_format_chars_and_folds_case_and_width():
    assert guard._norm("  Sub\u200bMIT\t\n now \uff21 ") == "submit now a"


def run_hook(stdin, env_extra=None):
    env = {k: v for k, v in os.environ.items() if k != "JF_APPLY_GUARD_OFF"}
    env.update(env_extra or {})
    return subprocess.run(
        [sys.executable, str(SCRIPT)], input=stdin, capture_output=True, text=True, env=env, timeout=30
    )


def test_entry_point_denies_with_exact_json_shape():
    stdin = json.dumps(payload_for(click("Click Submit Application")))
    result = run_hook(stdin)
    assert result.returncode == 0
    out = json.loads(result.stdout)
    assert set(out) == {"hookSpecificOutput"}
    inner = out["hookSpecificOutput"]
    assert set(inner) == {"hookEventName", "permissionDecision", "permissionDecisionReason"}
    assert inner["hookEventName"] == "PreToolUse"
    assert inner["permissionDecision"] == "deny"
    assert inner["permissionDecisionReason"].startswith("apply_guard[final-submit]: ")


def test_entry_point_allows_silently():
    result = run_hook(json.dumps(payload_for(click("Click Next on step 2 of 6"))))
    assert result.returncode == 0
    assert result.stdout == ""


def test_entry_point_allows_non_browser_tool_silently():
    result = run_hook(json.dumps({"tool_name": "Bash", "tool_input": {"command": "ls"}}))
    assert (result.returncode, result.stdout) == (0, "")


@pytest.mark.parametrize("stdin", ["", "garbage", "[]", '{"tool_name": "mcp__claude-in-chrome__computer", "tool_input": "x"}'])
def test_entry_point_fails_closed_on_garbage(stdin):
    result = run_hook(stdin)
    assert result.returncode == 0
    out = json.loads(result.stdout)["hookSpecificOutput"]
    assert out["permissionDecision"] == "deny"
    assert out["permissionDecisionReason"].startswith("apply_guard[malformed-input]: ")


def test_entry_point_reads_real_deny_through_batch():
    stdin = json.dumps(payload_for(batch(sub(click("Click Easy Apply")))))
    out = json.loads(run_hook(stdin).stdout)["hookSpecificOutput"]
    assert out["permissionDecision"] == "deny"
    assert "linkedin-blocked-action" in out["permissionDecisionReason"]


def test_escape_hatch_allows_a_submit_click():
    stdin = json.dumps(payload_for(click("Click Submit Application")))
    result = run_hook(stdin, {"JF_APPLY_GUARD_OFF": "1"})
    assert (result.returncode, result.stdout) == (0, "")


def test_escape_hatch_allows_garbage_too():
    result = run_hook("garbage", {"JF_APPLY_GUARD_OFF": "1"})
    assert (result.returncode, result.stdout) == (0, "")


@pytest.mark.parametrize("value", ["", "0", "true", "yes"])
def test_escape_hatch_only_honours_exactly_one(value):
    stdin = json.dumps(payload_for(click("Click Submit Application")))
    out = json.loads(run_hook(stdin, {"JF_APPLY_GUARD_OFF": value}).stdout)["hookSpecificOutput"]
    assert out["permissionDecision"] == "deny"


def test_escape_hatch_is_checked_in_process_too(monkeypatch):
    monkeypatch.setenv("JF_APPLY_GUARD_OFF", "1")
    assert guard.is_disabled()
    monkeypatch.setenv("JF_APPLY_GUARD_OFF", "0")
    assert not guard.is_disabled()


def _settings_hook():
    settings = json.loads(SETTINGS.read_text())
    entries = settings["hooks"]["PreToolUse"]
    assert len(entries) == 1
    return entries[0]


BROWSER_TOOL_NAMES = (
    CHROME + "computer", CHROME + "browser_batch", DEVTOOLS + "click", DEVTOOLS + "evaluate_script",
    "mcp__playwright__browser_click", "mcp__plugin_playwright_playwright__browser_navigate", "mcp__puppeteer__puppeteer_click",
    "mcp__Claude_Browser__click", "mcp__remote-devices__Claude_Browser__navigate", "mcp__chrome-devtools__click",
)
NON_BROWSER_TOOL_NAMES = ("Bash", "Read", "Write", "mcp__claude_ai_Gmail__create_draft", "mcp__claude_ai_Google_Drive__create_file", "mcp__easel__draw")


def test_settings_matcher_covers_every_browser_tool_family():
    """The matcher names no one person's plugin: any MCP tool whose name says chrome, browser, playwright or puppeteer is judged,
    whether Claude Code anchors the regex or searches it."""
    matcher = _settings_hook()["matcher"]
    for tool in BROWSER_TOOL_NAMES:
        assert re.fullmatch(matcher, tool), tool
        assert re.search(matcher, tool), tool
    for tool in NON_BROWSER_TOOL_NAMES:
        assert not re.fullmatch(matcher, tool), tool


def test_the_matcher_and_the_script_agree_on_what_a_browser_tool_is():
    """A tool the matcher sends to the hook must not be waved through by the script's own prefix test."""
    for tool in BROWSER_TOOL_NAMES:
        assert guard.is_browser_tool(tool), tool
    for tool in NON_BROWSER_TOOL_NAMES:
        assert not guard.is_browser_tool(tool), tool


def test_the_matcher_names_no_personal_plugin():
    assert "ecc" not in _settings_hook()["matcher"]


def test_settings_command_points_at_the_existing_script():
    hooks = _settings_hook()["hooks"]
    assert len(hooks) == 1 and hooks[0]["type"] == "command"
    parts = shlex.split(hooks[0]["command"].replace("$CLAUDE_PROJECT_DIR", str(REPO)))
    assert parts[0] == "python3"
    assert Path(parts[1]) == SCRIPT
    assert Path(parts[1]).is_file()


def _hook_command():
    return _settings_hook()["hooks"][0]["command"]


def _run_settings_command(stdin, env):
    return subprocess.run(["/bin/sh", "-c", _hook_command()], input=stdin, capture_output=True, text=True, env=env, timeout=30)


def test_settings_command_blocks_with_exit_2_when_python_is_missing():
    env = {"PATH": "/nonexistent", "CLAUDE_PROJECT_DIR": str(REPO)}
    result = _run_settings_command(json.dumps(payload_for(click("Click Next on step 2 of 6"))), env)
    assert result.returncode == 2
    assert "apply_guard" in result.stderr


def test_settings_command_blocks_with_exit_2_when_project_dir_is_wrong(tmp_path):
    env = {**os.environ, "CLAUDE_PROJECT_DIR": str(tmp_path)}
    env.pop("JF_APPLY_GUARD_OFF", None)
    result = _run_settings_command(json.dumps(payload_for(click("Click Next on step 2 of 6"))), env)
    assert result.returncode == 2


def test_settings_command_passes_a_real_deny_through_with_exit_0():
    env = {**os.environ, "CLAUDE_PROJECT_DIR": str(REPO)}
    env.pop("JF_APPLY_GUARD_OFF", None)
    result = _run_settings_command(json.dumps(payload_for(click("Click Submit Application"))), env)
    assert result.returncode == 0
    assert json.loads(result.stdout)["hookSpecificOutput"]["permissionDecision"] == "deny"
