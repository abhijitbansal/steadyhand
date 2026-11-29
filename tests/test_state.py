import pytest

from jobfinder import state


def test_state_round_trip(tmp_path):
    assert state.get(tmp_path, "last_check_email") is None
    state.put(tmp_path, "last_check_email", "2026-10-10")
    state.put(tmp_path, "other", "x")
    assert state.get(tmp_path, "last_check_email") == "2026-10-10"
    assert (tmp_path / "tracker" / "state.json").exists()


def test_corrupt_state_raises_value_error(tmp_path):
    (tmp_path / "tracker").mkdir()
    (tmp_path / "tracker" / "state.json").write_text("{not json")
    with pytest.raises(ValueError, match="state.json is not valid JSON"):
        state.get(tmp_path, "k")
    with pytest.raises(ValueError):
        state.put(tmp_path, "k", "v")


def test_write_is_atomic_and_leaves_no_temp_files(tmp_path, monkeypatch):
    state.put(tmp_path, "a", "1")
    assert sorted(p.name for p in (tmp_path / "tracker").iterdir()) == ["state.json"]

    def boom(*args, **kwargs):
        raise OSError("disk")

    monkeypatch.setattr(state.os, "replace", boom)
    with pytest.raises(OSError):
        state.put(tmp_path, "a", "2")
    monkeypatch.undo()
    assert state.get(tmp_path, "a") == "1"
    assert sorted(p.name for p in (tmp_path / "tracker").iterdir()) == ["state.json"]
