"""Pay flags follow the floors: `jf score`, `jf candidates accept` and `jf floors set` recompute `comp_flag` from the stored
range instead of trusting the flag stamped when the job was added (phase 1 live-run finding, 2026-11-27).

The session's private answers file holds the fictional floors 180000 (pass) and 160000 (review)."""
import json
import re
from datetime import date

import pytest

from jobfinder import candidates, cli, comp, hidden_input, private_answers, score, store, validate

TODAY = date(2026, 11, 27)
FIXTURE_FLOORS = {"_floor_pass": "180000", "_floor_review": "160000"}


def _job(root, slug_hint: str, pay: str, stale_flag: str) -> str:
    posting = store.Posting("Initech", f"Director {slug_hint}", f"https://boards.example/{slug_hint}", "ats",
                            slug_hint, "United States (Remote)", comp_posted=pay)
    job_dir, _ = store.upsert_job(root, posting, TODAY)
    store.update_fields(root, job_dir.name, {"comp_flag": stale_flag}, TODAY)
    return job_dir.name


def _meta(root, job: str) -> dict:
    return store.read_job(store.resolve_job(root, job)).meta


def _score(root, job: str, capsys) -> dict:
    args = ["--root", str(root), "score", job, "--function", "1", "--company", "1", "--title", "1", "--location", "1", "--team", "1"]
    assert cli.main(args) == 0
    return json.loads(capsys.readouterr().out.strip().splitlines()[-1])


def test_score_recomputes_comp_flag_from_the_stored_range(tmp_path, capsys):
    job = _job(tmp_path, "a", "$150,000 - $170,000", stale_flag="pass")
    out = _score(tmp_path, job, capsys)
    assert _meta(tmp_path, job)["comp_flag"] == "review"
    expected = score.combine(function=1, company=1, title=1, location=1, team=1, comp_flag="review")
    assert (out["score"], out["band"]) == (expected.score, expected.band)


def test_score_with_a_below_floor_range_adds_the_pay_gate(tmp_path, capsys):
    job = _job(tmp_path, "b", "$90,000 - $100,000", stale_flag="review")
    out = _score(tmp_path, job, capsys)
    assert _meta(tmp_path, job)["comp_flag"] == "below-floor"
    assert score.GATE_COMP in out["gates"] and out["band"] == "skip"


def test_floors_set_restamps_every_job_and_prints_counts_only(tmp_path, private_answers_file, monkeypatch, capsys):
    private_answers_file({"salary-expectation": "100000", **FIXTURE_FLOORS})
    flips = _job(tmp_path, "c", "$150,000 - $170,000", stale_flag="pass")
    stays = _job(tmp_path, "d", "$190,000 - $200,000", stale_flag="pass")
    answers = iter(["180000", "160000"])
    monkeypatch.setattr(hidden_input.getpass, "getpass", lambda prompt="": next(answers))
    monkeypatch.setattr(hidden_input.sys.stdin, "isatty", lambda: True, raising=False)
    assert cli.main(["--root", str(tmp_path), "floors", "set"]) == 0
    out = capsys.readouterr()
    assert "pay flags changed on 1 of 2 jobs" in out.out
    assert not re.search(r"\d{5,}", out.out + out.err)
    assert _meta(tmp_path, flips)["comp_flag"] == "review" and _meta(tmp_path, stays)["comp_flag"] == "pass"


def test_restamp_refuses_before_writing_when_floors_are_unusable(tmp_path, private_answers_file):
    job = _job(tmp_path, "e", "$150,000 - $170,000", stale_flag="pass")
    path = store.resolve_job(tmp_path, job) / "job.md"
    before = path.read_text()
    private_answers_file({"_floor_pass": "180000"})
    with pytest.raises(private_answers.PrivateAnswersError):
        store.restamp_comp_flags(tmp_path, TODAY)
    assert path.read_text() == before


def test_floor_errors_name_the_symbolic_path(private_answers_file):
    private_answers_file({"_floor_pass": "180000"})
    with pytest.raises(private_answers.PrivateAnswersError) as info:
        comp.floors()
    assert private_answers.SYMBOLIC_PATH in str(info.value)
    assert str(private_answers.path()) not in str(info.value)


def test_floors_are_read_once_per_file_version(private_answers_file, monkeypatch):
    path = private_answers_file({"salary-expectation": "100000", **FIXTURE_FLOORS})
    calls = []
    real = private_answers.load_or_empty
    monkeypatch.setattr(private_answers, "load_or_empty", lambda: calls.append(1) or real())
    comp.clear_floors_cache()
    for _ in range(3):
        comp.comp_flag(None, 170000)
    assert len(calls) == 1
    private_answers_file({"salary-expectation": "100000", "_floor_pass": "200000", "_floor_review": "160000"})
    assert path.exists()
    assert comp.comp_flag(None, 190000) == "review"
    assert len(calls) == 2


def test_restamped_flag_beside_an_old_band_is_valid(tmp_path, capsys):
    job = _job(tmp_path, "f", "$90,000 - $100,000", stale_flag="pass")
    store.record_score(tmp_path, job, 85, "pursue", ["why"], TODAY)
    assert store.restamp_comp_flags(tmp_path, TODAY) == (1, 1)
    assert _meta(tmp_path, job)["comp_flag"] == "below-floor" and _meta(tmp_path, job)["score_band"] == "pursue"
    assert not validate.validate_tree(tmp_path)
    assert cli.main(["--root", str(tmp_path), "index"]) == 0


def test_accept_recomputes_comp_flag(tmp_path):
    run = candidates.new_run(tmp_path, "free", "cli", TODAY, text="find director roles")
    subscores = dict(function=1.0, company=1.0, title=1.0, location=1.0, team=1.0)
    candidates.ingest(tmp_path, run, [dict(company="Initech", title="Director g", location="Remote - US",
                                           url="https://boards.example/g", source="web-search", source_id="web:g",
                                           pay_text=None, description="Lead.", subscores=subscores, reason="fit")], TODAY)
    posting = store.Posting("Initech", "Director g", "https://boards.example/g", "web-search", "web:g", "Remote - US",
                            comp_posted="$150,000 - $170,000")
    job_dir, _ = store.upsert_job(tmp_path, posting, TODAY)
    store.update_fields(tmp_path, job_dir.name, {"comp_flag": "pass"}, TODAY)
    accepted = candidates.accept(tmp_path, run, "c1", TODAY)
    meta = _meta(tmp_path, accepted.name)
    expected = score.combine(**subscores, comp_flag="review")
    assert meta["comp_flag"] == "review" and (meta["score"], meta["score_band"]) == (expected.score, expected.band)


def test_floors_restamp_prints_counts_only(tmp_path, capsys):
    """Phase 3 Task 0: restamp without typing the floors again; counts only."""
    flips = _job(tmp_path, "h", "$150,000 - $170,000", stale_flag="pass")
    _job(tmp_path, "i", "$190,000 - $200,000", stale_flag="pass")
    assert cli.main(["--root", str(tmp_path), "floors", "restamp"]) == 0
    out = capsys.readouterr()
    assert "pay flags changed on 1 of 2 jobs" in out.out and not re.search(r"\d{5,}", out.out + out.err)
    assert _meta(tmp_path, flips)["comp_flag"] == "review"


def test_floors_restamp_refuses_unusable_floors(tmp_path, private_answers_file, capsys):
    job = _job(tmp_path, "j", "$150,000 - $170,000", stale_flag="pass")
    private_answers_file({"_floor_pass": "180000"})
    comp.clear_floors_cache()
    assert cli.main(["--root", str(tmp_path), "floors", "restamp"]) == 2
    assert _meta(tmp_path, job)["comp_flag"] == "pass"


def test_floors_restamp_without_floors_changes_nothing(tmp_path, private_answers_file, capsys):
    job = _job(tmp_path, "k", "$150,000 - $170,000", stale_flag="pass")
    private_answers_file({"salary-expectation": "100000"})
    comp.clear_floors_cache()
    assert cli.main(["--root", str(tmp_path), "floors", "restamp"]) == 1
    assert "no floors are set" in capsys.readouterr().err
    assert _meta(tmp_path, job)["comp_flag"] == "pass"
