"""`jf apply-run` ask, wait, answer and status: the run's questions reach the panel, and the applicant's answers reach the run."""
import json
import threading
import time

import pytest

from jobfinder import applyrun, applyrun_ask
from tests.test_applyrun_form import CRIMINAL, FIGURE, JOB, field, folder, form, jf, page, request, root, runs, started, state  # noqa: F401  (fixtures)

PAGE = page(field("Full name"), field("Which project are you proud of?", "f2", "textarea"), field("How did you hear about us?", "f3", "select", options=["Job board", "LinkedIn"]),
            field(CRIMINAL, "f4", "radio", options=["Yes", "No"]), field("Salary expectations", "f5"))
TEXT_Q = {"id": "f2", "text": "Which project should I name?", "kind": "text"}
CHOICE_Q = {"id": "f3", "text": "Where did you find the job?", "kind": "choice", "options": ["A friend"]}


@pytest.fixture
def scanned(started, runs, monkeypatch, capsys):  # noqa: F811
    """Page 1 is sorted and the run has read it; waits are short."""
    monkeypatch.setattr(applyrun, "POLL_S", 0.01)
    monkeypatch.setattr(applyrun_ask, "SLICE_S", 0.05)
    monkeypatch.setenv("JF_RUN_APPLY_STATE", str(applyrun.state_path(runs, JOB, 1)))
    assert request(started, runs, monkeypatch, 1, PAGE) == 0
    assert jf(started, monkeypatch, "form", JOB, "1") == 0
    capsys.readouterr()
    return started


def write_ask(root, *questions, k=1):  # noqa: F811
    (folder(root) / "apply-runs" / "1" / f"ask-{k}.json").write_text(json.dumps({"questions": list(questions)}), encoding="utf-8")


def said(root, monkeypatch, capsys, command="ask"):  # noqa: F811
    capsys.readouterr()
    code = jf(root, monkeypatch, command, JOB, "1")
    out = capsys.readouterr()
    return code, out.out.strip(), out.err


def answer(root, runs, monkeypatch, *answers, k=1):  # noqa: F811
    return jf(root, monkeypatch, "answer", JOB, "1", "--state-dir", str(runs), body={"k": k, "answers": list(answers)})


def set_state(root, runs, monkeypatch, to, *more):  # noqa: F811
    return jf(root, monkeypatch, "set-state", JOB, "1", to, "--state-dir", str(runs), *more)


def status(root, runs, monkeypatch, capsys):  # noqa: F811
    capsys.readouterr()
    assert jf(root, monkeypatch, "status", JOB, "1", "--state-dir", str(runs)) == 0
    return json.loads(capsys.readouterr().out)


def later(action, after=0.1):
    """Runs `action` while the command under test waits; the result says whether it went through."""
    done = {}

    def work():
        time.sleep(after)
        done["result"] = action()

    thread = threading.Thread(target=work)
    thread.start()
    return thread, done


# ---- ask ----

def test_ask_returns_the_answer_given_while_it_waits(scanned, runs, monkeypatch, capsys):  # noqa: F811
    monkeypatch.setattr(applyrun_ask, "SLICE_S", 10)
    write_ask(scanned, TEXT_Q, CHOICE_Q)
    path = applyrun.state_path(runs, JOB, 1)
    given = json.dumps({"k": 1, "answers": [{"id": "f2", "text": "The search tool"}, {"id": "f3", "option": "Job board"}]})
    thread, done = later(lambda: applyrun_ask.take_answer(scanned, path, folder(scanned) / "apply-runs" / "1", given) or "ok")
    code, out, err = said(scanned, monkeypatch, capsys)
    thread.join()
    assert done["result"] == "ok" and code == 0, err
    assert json.loads(out) == {"k": 1, "answers": [{"id": "f2", "text": "The search tool"}, {"id": "f3", "option": "Job board"}]}
    assert state(runs)["pending"] is None and 0 < state(runs)["waited_s"] < 5  # an answered wait counts too


def test_ask_prints_waiting_after_a_slice_and_the_next_call_gets_the_same_question(scanned, runs, monkeypatch, capsys):  # noqa: F811
    write_ask(scanned, TEXT_Q)
    assert said(scanned, monkeypatch, capsys)[1] == "WAITING"
    first = status(scanned, runs, monkeypatch, capsys)["pending"]
    write_ask(scanned, {**TEXT_Q, "text": "Something else?"})  # rewritten after it was shown: what was shown counts
    assert said(scanned, monkeypatch, capsys)[1] == "WAITING"
    write_ask(scanned, {**TEXT_Q, "text": "A second one?"}, k=2)  # a newer question waits its turn
    assert said(scanned, monkeypatch, capsys)[1] == "WAITING"
    assert status(scanned, runs, monkeypatch, capsys)["pending"] == first
    assert answer(scanned, runs, monkeypatch, {"id": "f2", "text": "x"}) == 0


def test_an_answer_given_between_two_calls_is_returned_at_once(scanned, runs, monkeypatch, capsys):  # noqa: F811
    write_ask(scanned, TEXT_Q)
    said(scanned, monkeypatch, capsys)
    assert answer(scanned, runs, monkeypatch, {"id": "f2", "skip": True}) == 0
    assert json.loads(said(scanned, monkeypatch, capsys)[1]) == {"k": 1, "answers": [{"id": "f2", "skip": True}]}
    assert json.loads(said(scanned, monkeypatch, capsys)[1])["k"] == 1  # and again, if the run lost it


def test_an_answer_waits_until_claude_may_act(scanned, runs, monkeypatch, capsys):  # noqa: F811
    write_ask(scanned, TEXT_Q)
    said(scanned, monkeypatch, capsys)
    set_state(scanned, runs, monkeypatch, "paused")
    answer(scanned, runs, monkeypatch, {"id": "f2", "text": "x"})
    assert said(scanned, monkeypatch, capsys)[1] == "WAITING"
    set_state(scanned, runs, monkeypatch, "working")
    assert json.loads(said(scanned, monkeypatch, capsys)[1])["k"] == 1


def test_total_wait_ends_as_stopped(scanned, runs, monkeypatch, capsys):  # noqa: F811
    monkeypatch.setattr(applyrun_ask, "TOTAL_WAIT_S", 0.12)
    write_ask(scanned, TEXT_Q)
    heard = [said(scanned, monkeypatch, capsys)[1] for _ in range(4)]
    assert heard[0] == "WAITING" and heard[-1] == "STOPPED"
    assert (state(runs)["state"], state(runs)["reason"]) == ("ended", "stopped waiting")


def test_ended_state_ends_a_wait_within_two_seconds(scanned, runs, monkeypatch, capsys):  # noqa: F811
    monkeypatch.setattr(applyrun, "POLL_S", 1.0)
    monkeypatch.setattr(applyrun_ask, "SLICE_S", 20)
    write_ask(scanned, TEXT_Q)
    thread, _ = later(lambda: applyrun.update_state(applyrun.state_path(runs, JOB, 1), lambda now: {**now, "state": "ended"}))
    began = time.monotonic()
    assert said(scanned, monkeypatch, capsys)[1] == "STOPPED"
    thread.join()
    assert time.monotonic() - began < 2


@pytest.mark.parametrize("question", [
    {"id": "f4", "text": "Were you?", "kind": "choice"}, {"id": "f5", "text": "How much?", "kind": "text"}, {"id": "f9", "text": "What?", "kind": "text"}])
def test_question_about_a_yours_or_confirm_field_is_refused(scanned, runs, monkeypatch, capsys, question):  # noqa: F811
    write_ask(scanned, question)
    assert said(scanned, monkeypatch, capsys)[0] == 2
    assert state(runs)["pending"] is None


@pytest.mark.parametrize("text", ["What is your password?", "Your Social Security number?", "Passport number?", "The code from your e-mail: the verification code?"])
def test_question_text_asking_for_a_password_or_id_number_is_refused(scanned, runs, monkeypatch, capsys, text):  # noqa: F811
    write_ask(scanned, {**TEXT_Q, "text": text})
    assert said(scanned, monkeypatch, capsys)[0] == 2 and state(runs)["pending"] is None


@pytest.mark.parametrize("text", [FIGURE, "about $7,391,846 a year", "7.391.846"])
def test_answer_holding_the_comp_figure_becomes_yours_and_is_not_written(scanned, runs, monkeypatch, capsys, text):  # noqa: F811
    write_ask(scanned, TEXT_Q)
    said(scanned, monkeypatch, capsys)
    before, hold = state(runs), applyrun.hold_path(applyrun.state_path(runs, JOB, 1))
    hold.touch()
    assert answer(scanned, runs, monkeypatch, {"id": "f2", "text": text}) == 0
    _, out, err = said(scanned, monkeypatch, capsys)
    assert json.loads(out)["answers"] == [{"id": "f2", "yours": True}]
    row = next(one for one in form(scanned)["rows"] if one["id"] == "f2")
    assert row["kind"] == "yours" and state(runs)["scan"] == form(scanned)["scan"] != before["scan"]
    assert not hold.exists()  # the panel has to hold this field before Claude goes on
    for path in [p for p in (*runs.iterdir(), *(folder(scanned) / "apply-runs").rglob("*")) if p.is_file()]:
        assert text not in path.read_text(encoding="utf-8") and FIGURE not in path.read_text(encoding="utf-8")
    assert text not in out + err
    write_ask(scanned, TEXT_Q, k=2)
    jf(scanned, monkeypatch, "form", JOB, "1")
    assert said(scanned, monkeypatch, capsys)[0] == 2  # and it is not asked again
    assert request(scanned, runs, monkeypatch, 1, PAGE) == 0
    assert next(one for one in form(scanned)["rows"] if one["id"] == "f2")["kind"] == "yours"


def test_a_question_that_holds_the_comp_figure_ends_the_run(scanned, runs, monkeypatch, capsys):  # noqa: F811
    """A run that could go on after such a question could look for the figure, a set of numbers at a time."""
    write_ask(scanned, {**TEXT_Q, "text": f"Is {FIGURE} right?"})
    code, out, err = said(scanned, monkeypatch, capsys)
    now = state(runs)
    assert (code, out, err) == (0, "STOPPED", "")
    assert (now["state"], now["reason"], now["pending"]) == ("ended", "pay asked", None)
    assert not (folder(scanned) / "apply-runs" / "1" / "pending.json").exists()
    write_ask(scanned, TEXT_Q, k=2)
    assert said(scanned, monkeypatch, capsys)[:2] == (0, "STOPPED")


@pytest.mark.parametrize("question", [
    {"id": "f9", "text": "Is {} right?", "kind": "text"}, {"id": "f5", "text": "Is {} right?", "kind": "text"}, {"id": "note-9", "text": "Is {} right?", "kind": "go-on"},
    {"id": "f2", "text": "Is {} your salary?", "kind": "text"}, {"id": "f2", "text": "Password {}?", "kind": "text"}])
def test_a_refused_question_says_the_same_whether_it_holds_the_figure_or_not(scanned, runs, monkeypatch, capsys, question):  # noqa: F811
    answers = []
    for number in ("1111111", FIGURE):
        write_ask(scanned, {**question, "text": question["text"].format(number)})
        answers.append(said(scanned, monkeypatch, capsys))
    assert answers[0] == answers[1] and answers[0][0] == 2
    assert state(runs)["pending"] is None and state(runs)["state"] == "working"


def test_every_refused_question_gets_one_sentence(scanned, monkeypatch, capsys):  # noqa: F811
    said_to = set()
    for question in ({**TEXT_Q, "id": "f9"}, {**TEXT_Q, "text": "What is your salary?"}, {**TEXT_Q, "text": "Your password?"}):
        write_ask(scanned, question)
        said_to.add(said(scanned, monkeypatch, capsys)[2])
    assert len(said_to) == 1


def test_a_question_about_a_page_that_changed_meanwhile_is_not_shown(scanned, runs, monkeypatch, capsys):  # noqa: F811
    """The new scan lands between the look at the state and the lock."""
    path = applyrun.state_path(runs, JOB, 1)
    write_ask(scanned, TEXT_Q)
    plain = applyrun_ask._read_ask

    def slow(at, k):
        applyrun.update_state(path, lambda now: {**now, "scan": "another"})
        return plain(at, k)

    monkeypatch.setattr(applyrun_ask, "_read_ask", slow)
    assert said(scanned, monkeypatch, capsys)[:2] == (0, "CHANGED")
    assert state(runs)["pending"] is None


def test_a_note_takes_no_free_text(scanned, runs, monkeypatch, capsys):  # noqa: F811
    write_ask(scanned, {"id": "note-1", "text": "The posting looks closed. Go on?", "kind": "go-on"}, {"id": "note-2", "text": "Sign in on the page", "kind": "sign-in"})
    said(scanned, monkeypatch, capsys)
    shown = status(scanned, runs, monkeypatch, capsys)["pending"]["questions"]
    assert [one["options"] for one in shown] == [["Go on", "Stop"], ["Go on", "Stop"]]
    assert answer(scanned, runs, monkeypatch, {"id": "note-1", "text": "sure"}, {"id": "note-2", "option": "Go on"}) == 2
    assert answer(scanned, runs, monkeypatch, {"id": "note-1", "option": "Maybe"}, {"id": "note-2", "option": "Go on"}) == 2
    assert answer(scanned, runs, monkeypatch, {"id": "note-1", "option": "Go on"}, {"id": "note-2", "option": "Go on"}) == 0


def test_options_shown_are_the_scanned_options_not_the_models(scanned, runs, monkeypatch, capsys):  # noqa: F811
    write_ask(scanned, CHOICE_Q)
    said(scanned, monkeypatch, capsys)
    shown = status(scanned, runs, monkeypatch, capsys)["pending"]["questions"][0]
    assert (shown["label"], shown["options"], shown["kind"]) == ("How did you hear about us?", ["Job board", "LinkedIn"], "choice")
    assert answer(scanned, runs, monkeypatch, {"id": "f3", "option": "A friend"}) == 2
    assert answer(scanned, runs, monkeypatch, {"id": "f3", "text": "LinkedIn"}) == 2
    assert answer(scanned, runs, monkeypatch, {"id": "f3", "option": "LinkedIn"}) == 0


@pytest.mark.parametrize("body", [
    {"k": 2, "answers": [{"id": "f2", "text": "x"}]}, {"k": 1, "answers": []}, {"k": 1, "answers": [{"id": "f3", "text": "x"}]}, {"k": 1, "answers": [{"id": "f2"}]},
    {"k": 1, "answers": [{"id": "f2", "text": "x", "skip": True}]}, {"k": 1, "answers": [{"id": "f2", "skip": False}]}, {"k": 1, "answers": [{"id": "f2", "text": " "}]},
    {"k": 1, "answers": [{"id": "f2", "text": "x" * 5001}]}, {"k": 1, "answers": [{"id": "f2", "text": "x"}, {"id": "f2", "text": "y"}]}, {"k": 1}, [], "{"])
def test_an_answer_of_another_shape_or_question_is_refused(scanned, runs, monkeypatch, capsys, body):  # noqa: F811
    write_ask(scanned, TEXT_Q)
    said(scanned, monkeypatch, capsys)
    assert jf(scanned, monkeypatch, "answer", JOB, "1", "--state-dir", str(runs), body=body) == 2
    assert state(runs)["answers"] == {} and state(runs)["pending"] is not None


@pytest.mark.parametrize("questions", [
    [], [TEXT_Q] * 2, [{**TEXT_Q, "id": f"note-{i}", "kind": "go-on"} for i in range(1, 12)], [{**TEXT_Q, "kind": "other"}], [{**TEXT_Q, "extra": 1}],
    [{"id": "note-6", "text": "x", "kind": "go-on"}], [{"id": "note-1", "text": "x", "kind": "text"}], [{**TEXT_Q, "kind": "sign-in"}], [{**TEXT_Q, "text": "x" * 501}]])
def test_a_question_file_of_another_shape_is_refused(scanned, runs, monkeypatch, capsys, questions):  # noqa: F811
    write_ask(scanned, *questions)
    assert said(scanned, monkeypatch, capsys)[0] == 2 and state(runs)["pending"] is None


def test_ask_without_a_file_or_with_a_link_is_refused(scanned, monkeypatch, capsys, tmp_path):  # noqa: F811
    assert said(scanned, monkeypatch, capsys)[0] == 2
    (tmp_path / "q.json").write_text(json.dumps({"questions": [TEXT_Q]}), encoding="utf-8")
    (folder(scanned) / "apply-runs" / "1" / "ask-1.json").symlink_to(tmp_path / "q.json")
    assert said(scanned, monkeypatch, capsys)[0] == 2


def test_a_page_that_changed_drops_the_question_and_says_so(scanned, runs, monkeypatch, capsys):  # noqa: F811
    write_ask(scanned, TEXT_Q)
    said(scanned, monkeypatch, capsys)
    request(scanned, runs, monkeypatch, 1, page(field("New"), *PAGE["fields"][1:]))  # the ids may mean other questions now
    assert said(scanned, monkeypatch, capsys)[1] == "CHANGED"
    assert answer(scanned, runs, monkeypatch, {"id": "f2", "text": "x"}) == 2
    jf(scanned, monkeypatch, "form", JOB, "1")
    assert said(scanned, monkeypatch, capsys)[0] == 2  # the old file is not asked again: its ids are of the old page
    write_ask(scanned, TEXT_Q, k=2)
    assert said(scanned, monkeypatch, capsys)[1] == "WAITING"


# ---- wait, set-state, status, clear ----

def test_wait_returns_when_the_page_number_moves(scanned, runs, monkeypatch, capsys):  # noqa: F811
    assert said(scanned, monkeypatch, capsys, "wait")[1] == "WAITING"
    assert status(scanned, runs, monkeypatch, capsys)["pending"] == {"kind": "page"}
    request(scanned, runs, monkeypatch, 2, page(field("City")))
    assert state(runs)["pending"] is None
    assert said(scanned, monkeypatch, capsys, "wait")[1] == "PAGE 2"
    assert said(scanned, monkeypatch, capsys, "wait")[1] == "PAGE 2"  # until the run has read it
    jf(scanned, monkeypatch, "form", JOB, "1")
    assert said(scanned, monkeypatch, capsys, "wait")[1] == "WAITING"


def test_wait_waits_for_working(scanned, runs, monkeypatch, capsys):  # noqa: F811
    set_state(scanned, runs, monkeypatch, "paused")
    request(scanned, runs, monkeypatch, 2, page(field("City")))
    assert said(scanned, monkeypatch, capsys, "wait")[1] == "WAITING"


def test_ended_is_for_good_and_pausing_drops_the_hold_report(scanned, runs, monkeypatch):  # noqa: F811
    hold = applyrun.hold_path(applyrun.state_path(runs, JOB, 1))
    hold.touch()
    assert set_state(scanned, runs, monkeypatch, "working", "--tab", "41") == 0 and hold.exists() and state(runs)["tab"] == 41
    assert set_state(scanned, runs, monkeypatch, "working", "--tab", "42") == 2
    assert set_state(scanned, runs, monkeypatch, "paused") == 0 and not hold.exists()
    assert set_state(scanned, runs, monkeypatch, "ended") == 0
    assert set_state(scanned, runs, monkeypatch, "working") == 2 and state(runs)["state"] == "ended"
    assert request(scanned, runs, monkeypatch, 1, PAGE) == 2


def test_the_answers_go_when_the_run_ends(scanned, runs, monkeypatch, capsys):  # noqa: F811
    write_ask(scanned, TEXT_Q)
    said(scanned, monkeypatch, capsys)
    assert answer(scanned, runs, monkeypatch, {"id": "f2", "text": "The search tool"}) == 0
    assert "The search tool" in applyrun.state_path(runs, JOB, 1).read_text(encoding="utf-8")
    assert set_state(scanned, runs, monkeypatch, "ended") == 0
    assert "The search tool" not in applyrun.state_path(runs, JOB, 1).read_text(encoding="utf-8")


def test_status_holds_labels_kinds_and_states_and_no_answer_value_or_path(scanned, runs, monkeypatch, capsys):  # noqa: F811
    write_ask(scanned, TEXT_Q)
    said(scanned, monkeypatch, capsys)
    answer(scanned, runs, monkeypatch, {"id": "f2", "text": "The search tool"})
    shown = status(scanned, runs, monkeypatch, capsys)
    text = json.dumps(shown)
    assert "Ada Example" not in text and "The search tool" not in text and str(runs) not in text and "/tracker/" not in text
    assert [row["kind"] for row in shown["rows"]] == ["fill", "ask", "ask", "confirm", "yours"]
    assert [row.get("marks") for row in shown["rows"]] == [[applyrun_ask.answer_mark("Ada Example")], None, None, None, None]
    assert (shown["state"], shown["page"], shown["scan"]) == ("working", 1, state(runs)["scan"])


def test_an_answers_mark_ignores_what_a_page_does_to_it():
    """extension/src/apply-run-flow.js answerMark makes the same numbers (its test names the same ones)."""
    mark = applyrun_ask.answer_mark
    assert mark("Zoë Example") == 3814439402
    assert mark(" jordan ") == mark("Jordan") and mark("+1 (555) 010-0199") == mark("555-010-0199") and mark("https://jordan.example.com/") == mark("https://jordan.example.com")
    assert mark("Two") != mark("Two weeks") and mark("555-010-0198") != mark("555-010-0199")


def test_clear_removes_folder_and_state_files(scanned, runs, monkeypatch):  # noqa: F811
    for suffix in (".hold", ".tab"):
        applyrun.state_path(runs, JOB, 1).with_suffix(suffix).touch()
    assert jf(scanned, monkeypatch, "clear", JOB, "1", "--state-dir", str(runs)) == 0
    assert list(runs.iterdir()) == [] and not (folder(scanned) / "apply-runs" / "1").exists()
    assert jf(scanned, monkeypatch, "clear", JOB, "1", "--state-dir", str(runs)) == 0  # nothing left: still fine


def test_the_hook_reads_what_the_commands_write(scanned, runs, monkeypatch, capsys):  # noqa: F811
    """One run through both halves: jf writes the state, the hook judges browser calls by it."""
    from tests.test_runner_apply_guard import CHROME, FILL, TAB, hook

    path = applyrun.state_path(runs, JOB, 1)
    env = {"JF_RUN_KIND": "apply", "JF_RUN_JOB": JOB, "JF_RUN_APPLY": "1", "JF_RUN_APPLY_STATE": str(path), "CLAUDE_PROJECT_DIR": str(scanned)}

    def refusal(name, tool_input):
        return hook.denial({"tool_name": CHROME + name, "tool_input": tool_input}, env)

    assert refusal(*FILL) is not None  # no tab yet
    set_state(scanned, runs, monkeypatch, "working", "--tab", str(TAB))
    assert refusal(*FILL) is not None  # no hold report yet
    applyrun.hold_path(path).touch()
    assert refusal(*FILL) is not None  # a report that names no scan
    applyrun.hold_path(path).write_text(state(runs)["scan"], encoding="utf-8")  # as the manager writes it (noteHold)
    assert refusal(*FILL) is None
    upload = {"paths": [state(runs)["files"][0]], "ref": "ref_1", "tabId": TAB}
    assert refusal("file_upload", upload) is None
    write_ask(scanned, TEXT_Q)
    said(scanned, monkeypatch, capsys)
    assert refusal(*FILL) is not None
    answer(scanned, runs, monkeypatch, {"id": "f2", "text": "x"})
    assert refusal(*FILL) is None
    set_state(scanned, runs, monkeypatch, "paused")
    assert refusal("read_page", {"tabId": TAB}) is not None
