"""The five-stage map for the local pages: one place, checked against the real status model."""
import pytest

from jobfinder import model, stages


# Written out here on purpose, not read from stages.STAGES: the expectation must not move when the code under test does.
RANK = {
    "found": 0, "scored": 0,
    "pursue": 1, "tailored": 1,
    "applied": 2, "ghosted": 2,
    "screen": 3, "interview": 3, "offer": 3,
    "accepted": 4, "declined": 4, "rejected": 4, "withdrawn": 4, "skip": 4,
}
# Statuses that only a procedure should set: /jf-score, jf tailor-finalize (Approve documents) and the application record.
PROCEDURE_STATUSES = {"scored", "tailored", "applied"}


def stage_of(status: str) -> int:
    return next(i for i, stage in enumerate(stages.STAGES) if status in stage.statuses)


def test_five_stages_in_order():
    assert [s.id for s in stages.STAGES] == ["found", "pursuing", "applied", "interviewing", "closed"]
    assert [s.label for s in stages.STAGES] == ["Found", "Pursuing", "Applied", "Interviewing", "Closed"]


def test_every_status_is_in_exactly_one_stage():
    listed = [status for stage in stages.STAGES for status in stage.statuses]
    assert sorted(listed) == sorted(model.STATUS_VALUES)
    assert len(listed) == len(set(listed))


def test_the_stage_members_are_the_real_statuses_the_owner_named():
    by_id = {s.id: set(s.statuses) for s in stages.STAGES}
    assert by_id["found"] == {"found", "scored"}
    assert by_id["pursuing"] == {"pursue", "tailored"}
    assert by_id["applied"] == {"applied", "ghosted"}
    assert by_id["interviewing"] == {"screen", "interview", "offer"}
    assert by_id["closed"] == {"accepted", "declined", "rejected", "withdrawn", "skip"}


def test_labels_name_only_real_statuses():
    assert stages.STATUS_LABELS == {"ghosted": "no reply", "offer": "Offer"}
    assert set(stages.STATUS_LABELS) <= set(model.STATUS_VALUES)


def test_the_independent_rank_table_covers_exactly_the_real_statuses():
    assert sorted(RANK) == sorted(model.STATUS_VALUES)


def test_every_status_sits_in_the_stage_the_owner_named():
    for status, rank in RANK.items():
        assert stage_of(status) == rank, status


def test_transitions_move_forward_or_stay_except_the_reopen():
    # A new transition that moves a job to an earlier stage must be a conscious change here.
    backwards = {(status, target) for status in RANK for target in model.allowed_next(status) if RANK[target] < RANK[status]}
    assert backwards == {("skip", "pursue")}


def test_the_quiet_menu_never_offers_a_status_a_procedure_owns():
    for stage in stages.STAGES:
        if stage.quiet is None:
            continue
        assert set(stage.quiet) <= set(model.STATUS_VALUES), stage.id
        assert not set(stage.quiet) & PROCEDURE_STATUSES, stage.id


def test_no_quiet_move_from_any_status_lands_on_a_procedure_status():
    for status in RANK:
        stage = stages.STAGES[RANK[status]]
        offered = [t for t in model.allowed_next(status) if t != status and (stage.quiet is None or t in stage.quiet)]
        assert not set(offered) & PROCEDURE_STATUSES, (status, offered)


def test_a_stage_that_limits_its_menu_says_what_the_by_hand_route_skips():
    for stage in stages.STAGES:
        assert (stage.quiet is None) == (stage.by_hand is None), stage.id


def test_pursuing_offers_only_skip_and_withdrawn_quietly():
    pursuing = next(s for s in stages.STAGES if s.id == "pursuing")
    assert pursuing.quiet == ("skip", "withdrawn")
    assert "application record is skipped" in pursuing.by_hand


def test_pursuing_blocks_a_bare_move_to_applied_and_points_to_both_record_forms():
    pursuing = next(s for s in stages.STAGES if s.id == "pursuing")
    assert pursuing.advance == {
        "kind": "blocked",
        "note": "Approve the documents first. Once the job is tailored, record the application from the panel after you submit it, or with Record application, which shows here once the job is tailored.",
    }


def test_found_cannot_be_scored_by_a_quiet_move():
    found = next(s for s in stages.STAGES if s.id == "found")
    assert found.quiet == ("pursue", "skip")
    assert "scored" not in found.quiet


def test_terminal_statuses_are_all_in_the_closed_stage():
    closed = set(stages.STAGES[-1].statuses)
    assert {s.value for s in model.TERMINAL} == closed


def test_the_primary_move_of_a_stage_is_reachable_from_it():
    for stage in stages.STAGES:
        advance = stage.advance
        if advance["kind"] != "status":
            continue
        target = advance["status"]
        assert any(target in model.allowed_next(status) for status in stage.statuses), stage.id
        assert stage_of(target) > stages.STAGES.index(stage)


def test_the_menu_stage_leads_to_closed_statuses_only():
    interviewing = next(s for s in stages.STAGES if s.id == "interviewing")
    assert interviewing.advance == {"kind": "menu", "stage": "closed"}
    for status in interviewing.statuses:
        options = [t for t in model.allowed_next(status) if t in stages.STAGES[-1].statuses]
        assert options, status


def test_enums_payload_matches_the_model():
    payload = stages.as_enums()
    assert [s["id"] for s in payload["stages"]] == [s.id for s in stages.STAGES]
    assert payload["status_labels"] == stages.STATUS_LABELS
    assert payload["transitions"] == {status: model.allowed_next(status) for status in model.STATUS_VALUES}
    for entry in payload["stages"]:
        assert set(entry) == {"id", "label", "statuses", "advance", "quiet", "by_hand"}
    pursuing = next(e for e in payload["stages"] if e["id"] == "pursuing")
    assert pursuing["quiet"] == ["skip", "withdrawn"]
    assert next(e for e in payload["stages"] if e["id"] == "applied")["quiet"] is None


def test_a_status_added_to_the_model_without_a_stage_is_caught(monkeypatch):
    monkeypatch.setattr(model, "STATUS_VALUES", (*model.STATUS_VALUES, "mystery"))
    with pytest.raises(stages.StageMapError):
        stages.check_against_model()


def test_the_check_is_a_real_error_not_an_assert(monkeypatch):
    """`python -O` strips asserts, so the check must not rely on them."""
    import inspect
    import ast
    tree = ast.parse(inspect.getsource(stages))
    assert not [node for node in ast.walk(tree) if isinstance(node, ast.Assert)]


def test_a_status_listed_twice_and_a_label_for_an_unknown_status_are_caught(monkeypatch):
    duplicate = stages.Stage("dup", "Dup", ("found",), {"kind": "end"})
    monkeypatch.setattr(stages, "STAGES", (*stages.STAGES, duplicate))
    with pytest.raises(stages.StageMapError):
        stages.check_against_model()
    monkeypatch.undo()
    monkeypatch.setattr(stages, "STATUS_LABELS", {**stages.STATUS_LABELS, "mystery": "x"})
    with pytest.raises(stages.StageMapError):
        stages.check_against_model()


def test_a_quiet_status_that_is_not_a_real_status_is_caught(monkeypatch):
    bad = stages.Stage("found", "Found", ("found", "scored"), {"kind": "end"}, quiet=("mystery",))
    monkeypatch.setattr(stages, "STAGES", (bad, *stages.STAGES[1:]))
    with pytest.raises(stages.StageMapError):
        stages.check_against_model()
