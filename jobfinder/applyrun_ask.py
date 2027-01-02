"""`jf apply-run` ask, wait, answer and status: the run asks the applicant in the panel, and waits.

The run writes `ask-<k>.json` (k 1 to 20), `{"questions": [{id, text, kind}]}`, and calls `ask`. The questions are checked against the page as it was
sorted, shown through `pending.json`, and the command waits nine minutes at most: a headless shell call may take ten. It prints one of

- the answers, `{"k", "answers": [{id, text | option | skip | yours}]}`;
- `WAITING`: call it again. The question stays the one that was shown, whatever the file says now;
- `CHANGED`: the page's questions are not the ones the run read; run `form` again, then ask with a new file;
- `STOPPED`: the run is over. A question that holds the pay figure ends it at once, and every question that may not be asked is refused with one
  sentence, before anything looks for the figure: a run that could try again would find it, a set of numbers at a time.

`wait` is the same for the applicant's page turn and prints `PAGE <n>`. Both give their answer only once the state is `working`.

An id is a field of the page that is `fill` or `ask`, or `note-1` to `note-5` for a `go-on` or `sign-in` note, which takes no text. A field with options
shows the page's own options, never the run's. `answer` is the manager's: it takes the applicant's answers on stdin. One that holds the pay figure is
not written anywhere: the question becomes the applicant's own (`yours`), and the page needs a new hold report.
"""
from __future__ import annotations

import json
import re
import time
import unicodedata
from pathlib import Path

from . import applyrun, applyrun_form, consent_labels, localdata, store
from .applyrun import STOPPED, WAITING, form_path, hold_path, managers_state, read_form, read_state, refuse, run_dir, runs_state, update_state, wait_until, write_json
from .formplan import EXIT_OK
from .formplan_request import _load_bank

SLICE_S = 540
TOTAL_WAIT_S = 3600
CHANGED = "CHANGED"
PENDING_FILE = "pending.json"
MAX_ASKS, MAX_QUESTIONS, MAX_TEXT, MAX_ANSWER, MAX_ASK_BYTES = 20, 10, 500, 5000, 64 * 1024
GO_ON = ("Go on", "Stop")
NOTE_KINDS = ("go-on", "sign-in")
_NOTE = re.compile(r"note-[1-5]")
_ASK_FILE = re.compile(r"ask-([1-9]|1[0-9]|20)\.json")
SENTENCES = {
    "no_ask": f"write ask-<k>.json (k 1 to {MAX_ASKS}, one more than the last) in the run folder first",
    "ask": f"the question file is not JSON of the expected shape: questions, 1 to {MAX_QUESTIONS}, each {{id, text, kind}} with kind choice, text, go-on or sign-in",
    "ask_refused": "a question names a field that is not on this page or that is the applicant's own, or it asks for a password, a code, an identity number or pay",
    "page_turn": "the run is waiting for the applicant to turn the page",
    "question": "the applicant has an open question",
    "answer": "the answer does not fit the question that is open",
}


def _refuse(kind: str) -> store.TrackerError:
    return store.TrackerError(SENTENCES[kind])


def _comp_matcher(root: Path):
    return localdata.comp_literal_matcher(root, _load_bank(root))


# ---- the run's question file -----------------------------------------------------------------------------------------------

def _newest_ask(folder: Path) -> int:
    numbers = [int(match.group(1)) for path in folder.iterdir() for match in (_ASK_FILE.fullmatch(path.name),) if match]
    if not numbers:
        raise _refuse("no_ask")
    return max(numbers)


def _read_ask(folder: Path, k: int) -> list[dict]:
    path = folder / f"ask-{k}.json"
    try:
        if path.is_symlink() or not path.is_file() or path.stat().st_size > MAX_ASK_BYTES:
            raise _refuse("ask")
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise _refuse("ask") from None
    questions = data.get("questions") if isinstance(data, dict) and set(data) == {"questions"} else None
    if not isinstance(questions, list) or not 1 <= len(questions) <= MAX_QUESTIONS:
        raise _refuse("ask")
    for one in questions:
        if not isinstance(one, dict) or not {"id", "text", "kind"} <= set(one) <= {"id", "text", "kind", "options"}:
            raise _refuse("ask")
        if not all(isinstance(one[key], str) for key in ("id", "text", "kind")) or not one["text"].strip() or len(one["text"]) > MAX_TEXT:
            raise _refuse("ask")
    if len({one["id"] for one in questions}) < len(questions):
        raise _refuse("ask")
    return questions


def _shown(question: dict, rows: dict[str, dict]) -> dict:
    """The question as the panel shows it: the page's own label and options beside the run's sentence."""
    kind, text = question["kind"], " ".join(question["text"].split())
    if kind in NOTE_KINDS or _NOTE.fullmatch(question["id"]):
        if kind not in NOTE_KINDS or not _NOTE.fullmatch(question["id"]):
            raise _refuse("ask")
        return {"id": question["id"], "kind": kind, "label": None, "text": text, "options": list(GO_ON)}
    if kind not in ("choice", "text"):
        raise _refuse("ask")
    row = rows.get(question["id"])
    if row is None or row["kind"] not in ("fill", "ask"):
        raise _refuse("ask_refused")
    return {"id": row["id"], "kind": "choice" if row["options"] else "text", "label": row["label"], "text": text, "options": row["options"] or None}


def _publish(root: Path, path: Path, folder: Path, k: int) -> str | None:
    """Shows the questions in the panel. The word to print when they are not shown."""
    has_comp = _comp_matcher(root)
    questions = _read_ask(folder, k)

    def change(now: dict) -> dict:
        if now["state"] == "ended" or now["scan"] != now["seen"]:
            return now
        rows = {row["id"]: row for row in read_form(folder, now["page"])["rows"]}
        shown = [_shown(one, rows) for one in questions]
        if any(consent_labels.asks_for_secret(one["text"]) or consent_labels.is_pay_label(one["text"]) for one in questions):
            raise _refuse("ask_refused")
        if any(has_comp(one["text"]) for one in questions):
            hold_path(path).unlink(missing_ok=True)
            return applyrun.ended(now, applyrun.PAY_ASKED)
        write_json(folder / PENDING_FILE, {"kind": "ask", "k": k, "questions": shown})
        return {**now, "asked": k, "pending": {"kind": "ask", "k": k, "questions": {one["id"]: one["kind"] for one in shown}}}

    now = update_state(path, change)
    return STOPPED if now["state"] == "ended" else None if _is_open(now, "ask") else CHANGED


# ---- waiting ---------------------------------------------------------------------------------------------------------------

def _wait(path: Path, ready) -> tuple[dict, str | None]:
    """`(the state, None)` once `ready` holds and Claude may act, else `(the state, the word to print)`. Counts the time against the run's whole wait."""
    left = TOTAL_WAIT_S - read_state(path)["waited_s"]
    began = time.monotonic()
    now, done = wait_until(path, lambda s: s["state"] == "working" and ready(s), max(0, min(SLICE_S, left)))
    if now["state"] == "ended":
        return now, STOPPED

    def count(s: dict) -> dict:
        waited = round(s["waited_s"] + time.monotonic() - began, 2)
        over = not done and waited >= TOTAL_WAIT_S and s["state"] != "ended"
        counted = {**s, "waited_s": waited}
        return applyrun.ended(counted, applyrun.WAITED) if over else counted

    now = update_state(path, count)
    if now["state"] == "ended":
        return now, STOPPED
    return now, None if done else WAITING


def _is_open(now: dict, kind: str) -> bool:
    return now["pending"] is not None and now["pending"]["kind"] == kind


def cmd_ask(root: Path, args) -> int:
    path = runs_state(root, args)
    folder = run_dir(root, args.job, int(args.n))
    now = read_state(path)
    if now["state"] == "ended":
        print(STOPPED)
        return EXIT_OK
    if _is_open(now, "page"):
        raise _refuse("page_turn")
    k = now["asked"]
    if not _is_open(now, "ask"):
        newest = _newest_ask(folder)
        if now["scan"] != now["seen"] and str(newest) not in now["answers"]:
            print(CHANGED)
            return EXIT_OK
        if newest < k or (newest == k and str(k) not in now["answers"]):
            raise _refuse("no_ask")  # this file was asked about a page that has changed since
        if newest > k:
            k = newest
            word = _publish(root, path, folder, k)
            if word is not None:
                print(word)
                return EXIT_OK
    now, word = _wait(path, lambda s: not _is_open(s, "ask"))
    if word is None:
        given = now["answers"].get(str(k))
        word = CHANGED if given is None else json.dumps({"k": k, "answers": given}, indent=2, ensure_ascii=False)
    print(word)
    return EXIT_OK


def cmd_wait(root: Path, args) -> int:
    path = runs_state(root, args)

    def open_page(now: dict) -> dict:
        if _is_open(now, "ask"):
            raise _refuse("question")
        return now if now["scan"] != now["seen"] or now["state"] == "ended" else {**now, "pending": {"kind": "page"}}

    update_state(path, open_page)
    now, word = _wait(path, lambda s: s["scan"] != s["seen"] and not _is_open(s, "page"))
    print(word or f"PAGE {now['page']}")
    return EXIT_OK


# ---- the manager's side ----------------------------------------------------------------------------------------------------

def _read_answers(text: str) -> tuple[int, list[dict]]:
    try:
        data = json.loads(text)
    except ValueError:
        raise _refuse("answer") from None
    answers = data.get("answers") if isinstance(data, dict) and set(data) == {"k", "answers"} else None
    if not isinstance(answers, list) or not isinstance(data["k"], int) or isinstance(data["k"], bool):
        raise _refuse("answer")
    for one in answers:
        if not isinstance(one, dict) or len(one) != 2 or not isinstance(one.get("id"), str):
            raise _refuse("answer")
    if len({one["id"] for one in answers}) < len(answers):
        raise _refuse("answer")
    return data["k"], answers


def _fits(one: dict, kind: str, offered: list[str] | None) -> bool:
    """Whether the answer is of the question's kind. `offered` holds digests of the live options of a `choice`."""
    if "skip" in one:
        return one["skip"] is True
    if kind == "text":
        text = one.get("text")
        return isinstance(text, str) and 0 < len(text.strip()) and len(text) <= MAX_ANSWER and all(c.isprintable() or c in "\n\r\t" for c in text)
    option = one.get("option")
    if not isinstance(option, str):
        return False
    return option in GO_ON if kind in NOTE_KINDS else applyrun_form.digest(option) in (offered or [])


def _give_back(now: dict, path: Path, folder: Path, ids: set[str]) -> dict:
    """The questions in `ids` become the applicant's own: on the page's list, for every later scan, and for the hold."""
    document = read_form(folder, now["page"])
    names = [applyrun_form.question_key(row) for row in document["rows"] if row["id"] in ids]
    rows = [applyrun_form.as_yours(row) if row["id"] in ids else row for row in document["rows"]]
    scan = applyrun_form.scan_digest(now["page"], rows, now["options"], document["slots"])
    write_json(form_path(folder, now["page"]), {**document, "scan": scan, "rows": rows})
    hold_path(path).unlink(missing_ok=True)
    return {**now, "scan": scan, "rev": now["rev"] + 1, "yours": [*now["yours"], *names]}


def take_answer(root: Path, path: Path, folder: Path, text: str) -> None:
    k, answers = _read_answers(text)
    has_comp = _comp_matcher(root)
    private = {one["id"] for one in answers if any(has_comp(str(one.get(key, ""))) for key in ("text", "option"))}

    def change(now: dict) -> dict:
        if now["state"] == "ended":
            raise refuse("ended")
        if not _is_open(now, "ask") or now["pending"]["k"] != k:
            raise _refuse("answer")
        kinds = now["pending"]["questions"]
        if {one["id"] for one in answers} != set(kinds) or not all(_fits(one, kinds[one["id"]], now["options"].get(one["id"])) for one in answers):
            raise _refuse("answer")
        given = [{"id": one["id"], "yours": True} if one["id"] in private else one for one in answers]
        after = _give_back(now, path, folder, private) if private else now
        (folder / PENDING_FILE).unlink(missing_ok=True)
        return {**after, "pending": None, "answers": {**now["answers"], str(k): given}}

    update_state(path, change)


def cmd_answer(root: Path, args) -> int:
    path = managers_state(root, args)
    take_answer(root, path, run_dir(root, args.job, int(args.n)), applyrun.read_body())
    return EXIT_OK


def answer_mark(text: str) -> int:
    """A number for an answer without its spacing, case, last slash or a phone number's country code (FNV-1a; answerMark in
    extension/src/apply-run-flow.js). The panel compares it with what the page shows. It hides nothing: no pay or legal answer gets one."""
    plain = re.sub(r"\s+", " ", unicodedata.normalize("NFKC", text)).strip().lower().removesuffix("/")
    digits = re.sub(r"[^0-9]", "", plain)
    mark = 0x811C9DC5
    for byte in (digits[-10:] if len(digits) >= 10 and not re.search("[a-z]", plain) else plain).encode("utf-8"):
        mark = (mark ^ byte) * 0x01000193 & 0xFFFFFFFF
    return mark


def _panel_row(row: dict) -> dict:
    kept = {key: value for key, value in row.items() if key not in ("value", "texts")}
    return {**kept, "marks": sorted({answer_mark(text) for text in (row["value"], *row.get("texts", []))})} if row["kind"] == "fill" else kept


def run_status(root: Path, job: str, n: int, path: Path) -> dict:
    """What the panel shows: labels, kinds and states, and the marks of the saved answers. Never a value, an answer or a path."""
    now = read_state(path)
    folder = run_dir(root, job, n)
    document = read_form(folder, now["page"]) if now["page"] else {"rows": [], "slots": []}
    pending = now["pending"]
    if _is_open(now, "ask"):
        try:
            pending = json.loads((folder / PENDING_FILE).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            raise _refuse("question") from None
    return {
        **{key: now[key] for key in ("n", "state", "reason", "page", "rev", "scan", "tab")}, "pending": pending,
        "rows": [_panel_row(row) for row in document["rows"]],
        "slots": [{**slot, "file": slot["file"] and Path(slot["file"]).name} for slot in document["slots"]],
    }


def cmd_status(root: Path, args) -> int:
    path = managers_state(root, args)
    print(json.dumps(run_status(root, args.job, int(args.n), path), ensure_ascii=False))
    return EXIT_OK


def add_commands(inner, command) -> None:
    command(inner, "ask", cmd_ask, "for the run: show the newest ask-<k>.json to the applicant and wait for the answers", manager=False)
    command(inner, "wait", cmd_wait, "for the run: wait for the applicant to turn the page", manager=False)
    command(inner, "answer", cmd_answer, "the applicant's answers ({k, answers} on stdin)", manager=True)
    command(inner, "status", cmd_status, "the run's state, page and open question as JSON, without a value or an answer", manager=True)
