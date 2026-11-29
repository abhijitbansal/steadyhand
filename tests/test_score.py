import pytest

from jobfinder.score import combine


def full(**overrides):
    args = dict(function=1.0, company=1.0, title=1.0, location=1.0, team=1.0, comp_flag="pass")
    args.update(overrides)
    return args


def test_perfect_score_is_100_and_pursue():
    result = combine(**full())
    assert (result.score, result.band, result.gates) == (100, "pursue", ())


def test_unknown_comp_is_neutral_half():
    assert combine(**full(comp_flag="unknown")).score == 92  # 100 - 15 * 0.5 rounded


def test_bands():
    assert combine(**full(function=0, company=0.5)).band == "review"  # 100 - 25 - 10 = 65
    assert combine(**full(function=0, company=0, title=0.5)).band == "skip"  # 100 - 25 - 20 - 10 = 45


def test_location_zero_gates_to_skip():
    result = combine(**full(location=0))
    assert result.band == "skip"
    assert result.score == 90
    assert any("location" in g for g in result.gates)


def test_below_floor_gates_to_skip():
    result = combine(**full(comp_flag="below-floor"))
    assert result.band == "skip"
    assert any("floor" in g for g in result.gates)


def test_subscore_out_of_range_rejected():
    with pytest.raises(ValueError, match="function"):
        combine(**full(function=1.5))
    with pytest.raises(ValueError, match="comp_flag"):
        combine(**full(comp_flag="great"))
