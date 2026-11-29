from datetime import date

import pytest

from jobfinder import history, store
from jobfinder.store import TrackerError

D = date(2026, 10, 25)


def test_entry_orders_keys_and_drops_an_empty_note():
    e = history.entry("status", D, "manager", None, **{"from": "scored", "to": "pursue"})
    assert list(e) == ["date", "kind", "via", "from", "to"]


def test_entry_keeps_a_note_after_via():
    e = history.entry("dismissed", D, "cli", "not now", action=None, due=None)
    assert list(e) == ["date", "kind", "via", "note", "action", "due"]


def test_append_returns_a_new_meta_and_leaves_the_old_one():
    old = {"history": []}
    new = history.append(old, history.entry("dismissed", D, "cli", action="follow up", due=date(2026, 10, 20)))
    assert old["history"] == [] and len(new["history"]) == 1


def test_append_starts_a_list_when_the_job_has_none():
    new = history.append({"id": "x"}, history.entry("reconstructed", D, "reconstructed", to="applied"))
    assert new["history"][0]["kind"] == "reconstructed" and new["id"] == "x"


@pytest.mark.parametrize(
    "env,expected",
    [
        ({}, "cli"),
        ({"JF_VIA": "panel"}, "panel"),
        ({"JF_VIA": "bogus"}, "cli"),
        ({"JF_VIA": "reconstructed"}, "cli"),
        ({"JF_VIA": "reconstructed", "JF_RUN_KIND": "check-email"}, "check-email"),
        ({"JF_RUN_KIND": "check-email"}, "check-email"),
        ({"JF_RUN_KIND": "find-jobs"}, "find-jobs"),
        ({"JF_RUN_KIND": "tailor"}, "cli"),
        ({"JF_VIA": "manager", "JF_RUN_KIND": "check-email"}, "manager"),
    ],
)
def test_current_via(env, expected):
    assert history.current_via(env) == expected


def test_current_via_reads_the_process_environment_by_default(monkeypatch):
    monkeypatch.delenv("JF_RUN_KIND", raising=False)
    monkeypatch.setenv("JF_VIA", "panel")
    assert history.current_via() == "panel"


@pytest.mark.parametrize(
    "bad",
    [
        "not a list",
        [{"date": "2026-10-25", "kind": "status", "via": "cli", "from": "found", "to": "scored"}],  # date must be a date
        [{"date": D, "kind": "teleported", "via": "cli"}],
        [{"date": D, "kind": "status", "via": "nobody", "from": "found", "to": "scored"}],
        [{"date": D, "kind": "status", "via": "cli", "from": "found", "to": "flying"}],
        [{"date": D, "kind": "undone", "via": "cli", "ref": 5}],  # ref must point at an earlier entry
        [{"date": D, "kind": "dismissed", "via": "cli", "action": None, "due": None, "note": "x" * 501}],
        [{"date": D, "kind": "dismissed", "via": "cli", "action": None, "due": None, "note": "two\nlines"}],
        ["not a mapping"],
        [{"date": D, "kind": "status", "via": "cli", "from": "found", "to": "scored", "extra": 1}],  # unknown key
        [{"date": D, "kind": "status", "via": "cli", "from": "found"}],  # missing to
        [{"date": D, "kind": "snoozed", "via": "cli", "action": None, "from_due": None, "to_due": None}],
        [{"date": D, "kind": "followed-up", "via": "cli", "action": None, "prev_due": None, "next_due": "soon"}],
        [{"date": D, "kind": "undone", "via": "cli", "ref": True}],  # bool is not an index
        [
            {"date": D, "kind": "status", "via": "cli", "from": None, "to": "found"},
            {"date": D, "kind": "undone", "via": "cli", "ref": 0},  # ref points at a status entry
        ],
        [{"date": D, "kind": "dismissed", "via": "cli", "action": None, "due": None, "note": 5}],
    ],
)
def test_validate_history_rejects(bad):
    assert history.validate_history(bad)


def test_validate_history_accepts_every_kind():
    good = [
        {"date": D, "kind": "status", "via": "manager", "from": None, "to": "found"},
        {"date": D, "kind": "status", "via": "panel", "from": "found", "to": "scored", "note": "ok"},
        {"date": D, "kind": "dismissed", "via": "cli", "action": "follow up", "due": date(2026, 10, 20)},
        {"date": D, "kind": "undone", "via": "cli", "ref": 2},
        {"date": D, "kind": "snoozed", "via": "check-email", "action": "follow up", "from_due": None, "to_due": date(2026, 11, 1)},
        {"date": D, "kind": "undone", "via": "cli", "ref": 4},
        {"date": D, "kind": "followed-up", "via": "find-jobs", "action": None, "prev_due": None, "next_due": date(2026, 11, 8)},
        {"date": D, "kind": "reconstructed", "via": "reconstructed", "to": "applied"},
    ]
    assert history.validate_history(good) == []


def test_validate_history_accepts_absent_and_empty():
    assert history.validate_history(None) == []
    assert history.validate_history([]) == []


def test_validate_history_names_the_entry_index():
    errors = history.validate_history([{"date": D, "kind": "teleported", "via": "cli"}])
    assert all(e.startswith("history[0]") for e in errors)


def test_history_is_in_new_job_defaults():
    assert store.NEW_JOB_DEFAULTS["history"] == []
    assert "history" in store.PROTECTED_KEYS


def test_history_is_protected_from_jf_update(tmp_path):
    path, _ = store.upsert_job(
        tmp_path,
        store.Posting(company="Acme", title="VP", url="https://example.com/1", source="ats", source_id="greenhouse:acme:1"),
        D,
    )
    with pytest.raises(TrackerError, match="history"):
        store.update_fields(tmp_path, path.name, {"history": []}, D)


# --- undo_problem / can_undo: is this entry still reversible? ---


def _meta(entries, action, due):
    return {"history": entries, "next_action": action, "next_action_due": due}


DISMISSED = history.entry("dismissed", D, "cli", "x", action="tailor resume", due=date(2026, 10, 27))
SNOOZED = history.entry("snoozed", D, "cli", action="tailor resume", from_due=date(2026, 10, 27), to_due=date(2026, 11, 3))
STATUS = history.entry("status", D, "cli", **{"from": "found", "to": "scored"})


def test_can_undo_a_dismissal_while_the_reminder_is_still_clear():
    assert history.can_undo(_meta([DISMISSED], None, None), 0) is True
    assert history.can_undo(_meta([DISMISSED], "tailor resume", None), 0) is False
    assert history.can_undo(_meta([DISMISSED], None, date(2026, 10, 30)), 0) is False


def test_can_undo_a_snooze_only_while_the_reminder_is_what_it_left():
    assert history.can_undo(_meta([SNOOZED], "tailor resume", date(2026, 11, 3)), 0) is True
    assert history.can_undo(_meta([SNOOZED], "tailor resume", date(2026, 11, 10)), 0) is False
    assert history.can_undo(_meta([SNOOZED], "other", date(2026, 11, 3)), 0) is False


def test_can_undo_is_false_for_other_kinds_missing_rows_and_undone_rows():
    undone = history.entry("undone", D, "cli", ref=0)
    meta = _meta([DISMISSED, undone], None, None)
    assert history.can_undo(meta, 0) is False  # already undone
    assert history.can_undo(meta, 1) is False  # an undone entry
    assert history.can_undo(_meta([STATUS], None, None), 0) is False
    for bad in (-1, 5, True):
        assert history.can_undo(_meta([DISMISSED], None, None), bad) is False
    assert history.can_undo({}, 0) is False


def test_undo_problem_says_why():
    assert history.undo_problem(_meta([DISMISSED], None, None), 0) is None
    assert "no history entry #3" in history.undo_problem(_meta([DISMISSED], None, None), 3)
    assert "only a dismissed, snoozed or comment entry" in history.undo_problem(_meta([STATUS], None, None), 0)
    assert "reminder has changed since entry #0" in history.undo_problem(_meta([DISMISSED], "x", None), 0)



def _legacy(**overrides):
    meta = {"found": date(2026, 10, 1), "status": "screen", "applied_on": date(2026, 10, 10), "updated": date(2026, 10, 20)}
    meta.update(overrides)
    return meta


def test_reconstruct_from_found_applied_and_status():
    got = history.reconstruct(_legacy())
    assert [(e["date"], e["kind"], e["via"], e["to"]) for e in got] == [
        (date(2026, 10, 1), "reconstructed", "reconstructed", "found"),
        (date(2026, 10, 10), "reconstructed", "reconstructed", "applied"),
        (date(2026, 10, 20), "reconstructed", "reconstructed", "screen"),
    ]
    assert history.validate_history(got) == []


def test_reconstruct_skips_the_updated_entry_when_the_status_is_found_or_applied_with_a_date():
    assert [e["to"] for e in history.reconstruct(_legacy(status="found", applied_on=None))] == ["found"]
    assert [e["to"] for e in history.reconstruct(_legacy(status="applied"))] == ["found", "applied"]
    assert [e["to"] for e in history.reconstruct(_legacy(status="applied", applied_on=None))] == ["found", "applied"]


def test_reconstruct_is_idempotent():
    once = history.reconstruct(_legacy())
    assert history.reconstruct({**_legacy(), "history": once}) == []


def test_reconstruct_does_not_repeat_a_status_a_live_entry_already_records():
    live = history.entry("status", date(2026, 10, 1), "cli", **{"from": None, "to": "found"})
    got = history.reconstruct({**_legacy(status="found", applied_on=None), "history": [live]})
    assert got == []


def test_reconstruct_dates_no_later_than_the_first_live_entry_so_the_list_stays_chronological():
    live = history.entry("dismissed", date(2026, 10, 25), "panel", None, action="follow up", due=date(2026, 10, 27))
    meta = {**_legacy(status="pursue", applied_on=None, updated=date(2026, 10, 28)), "history": [live]}
    got = history.reconstruct(meta)
    assert [e["to"] for e in got] == ["found", "pursue"]
    assert all(e["date"] <= date(2026, 10, 25) for e in got)
    dates = [e["date"] for e in [*got, live]]
    assert dates == sorted(dates)


def test_reconstruct_skips_only_the_statuses_a_live_entry_records():
    live = history.entry("status", date(2026, 10, 10), "cli", **{"from": "pursue", "to": "applied"})
    got = history.reconstruct({**_legacy(status="applied"), "history": [live]})
    assert [e["to"] for e in got] == ["found"]


def test_reconstruct_and_shift_refs_refuse_a_history_that_is_not_a_list():
    with pytest.raises(TrackerError, match="2026-10-01-a"):
        history.reconstruct({**_legacy(), "id": "2026-10-01-a", "history": "not a list"})
    with pytest.raises(TrackerError, match="2026-10-01-a"):
        history.shift_refs("not a list", 1, "2026-10-01-a")


LATER_STATUS = history.entry("status", date(2026, 10, 26), "manager", **{"from": "applied", "to": "ghosted"})


def test_undo_problem_refuses_when_the_stage_moved_after_the_entry():
    # dismiss, then set-status (which clears the reminder): the reminder still looks "as left", but restoring it would be stale
    meta = {**_meta([DISMISSED, LATER_STATUS], None, None), "status": "ghosted"}
    assert history.can_undo(meta, 0) is False
    assert "the stage moved after entry #0" in history.undo_problem(meta, 0)


def test_undo_problem_allows_a_status_entry_before_the_target():
    meta = {**_meta([STATUS, DISMISSED], None, None), "status": "applied"}
    assert history.undo_problem(meta, 1) is None


def test_undo_problem_refuses_a_closed_job():
    meta = {**_meta([DISMISSED], None, None), "status": "rejected"}
    assert history.can_undo(meta, 0) is False
    assert "closed (rejected)" in history.undo_problem(meta, 0)


# --- comments (docs/superpowers/plans/2026-11-17-job-comments.md, task 1) ---

_DAY = date(2026, 11, 17)


def test_comment_entry_is_valid_with_multiline_note():
    e = history.entry("comment", _DAY, "manager", "Called recruiter.\nNext: send deck.")
    assert history.validate_history([e]) == []


def test_comment_accepts_crlf_line_endings():
    assert history.validate_history([history.entry("comment", _DAY, "cli", "a\r\nb")]) == []


def test_comment_needs_a_note():
    assert any("comment" in p for p in history.validate_history([{"date": _DAY, "kind": "comment", "via": "cli"}]))
    assert history.validate_history([history.entry("comment", _DAY, "cli", "  \n ")]) != []


def test_comment_note_capped_at_2000():
    assert history.validate_history([history.entry("comment", _DAY, "cli", "x" * 2000)]) == []
    assert history.validate_history([history.entry("comment", _DAY, "cli", "x" * 2001)]) != []


def test_other_kinds_still_refuse_newlines():
    e = history.entry("followed-up", _DAY, "cli", "a\nb", action=None, prev_due=None, next_due=date(2026, 11, 24))
    assert history.validate_history([e]) != []


def test_undone_may_point_at_comment():
    c = history.entry("comment", _DAY, "cli", "hi")
    u = history.entry("undone", _DAY, "cli", None, ref=0)
    assert history.validate_history([c, u]) == []


def test_comment_undo_allowed_on_closed_job_and_only_once():
    c = history.entry("comment", _DAY, "cli", "hi")
    assert history.undo_problem({"status": "withdrawn", "history": [c]}, 0) is None
    done = {"status": "withdrawn", "history": [c, history.entry("undone", _DAY, "cli", None, ref=0)]}
    assert "already undone" in history.undo_problem(done, 0)
