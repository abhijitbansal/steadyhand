import pytest

from jobfinder.model import Status, allowed_next, can_transition


@pytest.mark.parametrize(
    "old,new",
    [
        ("found", "scored"),
        ("scored", "pursue"),
        ("scored", "skip"),
        ("scored", "scored"),
        ("skip", "pursue"),
        ("pursue", "tailored"),
        ("pursue", "screen"),
        ("tailored", "applied"),
        ("applied", "screen"),
        ("applied", "interview"),
        ("applied", "ghosted"),
        ("ghosted", "screen"),
        ("ghosted", "rejected"),
        ("screen", "interview"),
        ("interview", "interview"),
        ("interview", "offer"),
        ("offer", "accepted"),
        ("offer", "declined"),
        ("tailored", "withdrawn"),
    ],
)
def test_allowed_transitions(old, new):
    assert can_transition(old, new)


@pytest.mark.parametrize(
    "old,new",
    [("found", "offer"), ("applied", "found"), ("rejected", "screen"), ("accepted", "interview"), ("found", "bogus")],
)
def test_rejected_transitions(old, new):
    assert not can_transition(old, new)


def test_allowed_next_lists_values_sorted():
    assert allowed_next("offer") == ["accepted", "declined", "withdrawn"]


def test_unknown_old_status_has_no_next():
    assert allowed_next("bogus") == []
    assert Status("found") is Status.FOUND
