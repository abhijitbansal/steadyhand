import os
import threading
from datetime import date
from pathlib import Path

import pytest

from jobfinder import index, store
from jobfinder.store import Posting

TODAY = date(2026, 10, 10)


def add(tmp_path, company, title, n):
    p = Posting(company=company, title=title, url=f"u{n}", source="ats", source_id=f"gh:{n}", location="Remote - US")
    return store.upsert_job(tmp_path, p, TODAY)[0]


def test_index_groups_and_sorts(tmp_path):
    a = add(tmp_path, "Acme", "VP Engineering", 1)
    b = add(tmp_path, "Globex", "Director | AI", 2)
    c = add(tmp_path, "Initech", "Head of Platform", 3)
    store.record_score(tmp_path, a.name, 80, "pursue", [], TODAY)
    store.update_fields(tmp_path, a.name, {"next_action_due": date(2026, 10, 8)}, TODAY)
    store.set_status(tmp_path, c.name, "skip", TODAY)
    entries, warnings = index.load_entries(tmp_path)
    text = index.render_index(entries, warnings, TODAY)
    assert text.index("## Needs action") < text.index("Acme") < text.index("## Pipeline") < text.index("Globex")
    assert text.index("## Closed") < text.index("Initech")
    assert "overdue" in text
    assert "Director \\| AI" in text


def test_index_skips_unparseable_job_with_warning(tmp_path):
    add(tmp_path, "Acme", "VP Engineering", 1)
    bad = tmp_path / "tracker" / "jobs" / "broken"
    bad.mkdir(parents=True)
    (bad / "job.md").write_text("---\n: [\n---\n")
    entries, warnings = index.load_entries(tmp_path)
    assert len(entries) == 1
    assert warnings and "broken" in warnings[0]
    assert "broken" in index.render_index(entries, warnings, TODAY)


def test_index_skips_undecodable_job_with_warning(tmp_path):
    add(tmp_path, "Acme", "VP Engineering", 1)
    bad = tmp_path / "tracker" / "jobs" / "garbled"
    bad.mkdir(parents=True)
    (bad / "job.md").write_bytes(b"\xff\xfe---")
    entries, warnings = index.load_entries(tmp_path)
    assert len(entries) == 1
    assert warnings and "garbled" in warnings[0]
    text = index.render_index(entries, warnings, TODAY)
    assert "garbled" in text and "Acme" in text


def test_summarize_lists_overdue_and_waiting(tmp_path):
    a = add(tmp_path, "Acme", "VP Engineering", 1)
    add(tmp_path, "Globex", "Director AI", 2)
    store.update_fields(tmp_path, a.name, {"next_action": "follow up", "next_action_due": date(2026, 10, 1)}, TODAY)
    entries, _ = index.load_entries(tmp_path)
    text = index.summarize(entries, TODAY)
    assert "Overdue (1)" in text and "Acme" in text
    assert "Waiting on you (2)" in text


def test_write_index_creates_file(tmp_path):
    add(tmp_path, "Acme", "VP Engineering", 1)
    path = index.write_index(tmp_path, TODAY)
    assert path == tmp_path / "tracker" / "INDEX.md"
    assert "Generated 2026-10-10" in path.read_text()


def test_write_index_replaces_the_file_atomically(tmp_path, monkeypatch):
    add(tmp_path, "Acme", "VP Engineering", 1)
    path = tmp_path / "tracker" / "INDEX.md"
    path.write_text("OLD INDEX\n", encoding="utf-8")
    replaced = []
    real_replace = os.replace
    monkeypatch.setattr(index.os, "replace", lambda src, dst: (replaced.append((Path(src).parent, Path(dst))), real_replace(src, dst))[1])
    index.write_index(tmp_path, TODAY)
    assert replaced == [(path.parent, path)]  # the new text was written beside the file and renamed over it
    assert "Generated 2026-10-10" in path.read_text()
    assert sorted(p.name for p in path.parent.iterdir() if p.is_file()) == ["INDEX.md"]  # no temp file is left

    def broken(src, dst):
        raise OSError("disk full")

    path.write_text("OLD INDEX\n", encoding="utf-8")
    monkeypatch.setattr(index.os, "replace", broken)
    with pytest.raises(OSError):
        index.write_index(tmp_path, TODAY)
    assert path.read_text() == "OLD INDEX\n"  # a failure mid-write leaves the old file whole
    assert sorted(p.name for p in path.parent.iterdir() if p.is_file()) == ["INDEX.md"]


def test_the_next_index_removes_a_temp_file_a_killed_one_left(tmp_path):
    add(tmp_path, "Acme", "VP Engineering", 1)
    folder = tmp_path / "tracker"
    stale = [folder / ".INDEX.md.99991.tmp", folder / ".INDEX.md.99992.tmp"]
    for path in stale:
        path.write_text("half an index", encoding="utf-8")
    keep = folder / ".other.tmp"
    keep.write_text("not ours", encoding="utf-8")
    index.write_index(tmp_path, TODAY)
    assert not any(path.exists() for path in stale)
    assert keep.exists()  # only the index's own temp names go
    assert "Generated 2026-10-10" in (folder / "INDEX.md").read_text()


def test_two_index_writers_at_once_leave_one_complete_file(tmp_path):
    for n in range(60):
        add(tmp_path, f"Company{n}", "VP Engineering", n)
    entries, warnings = index.load_entries(tmp_path)
    expected = index.render_index(entries, warnings, TODAY) + "\n"
    path = tmp_path / "tracker" / "INDEX.md"
    index.write_index(tmp_path, TODAY)
    stop = threading.Event()
    torn: list[str] = []
    errors: list[BaseException] = []

    def write():
        try:
            for _ in range(40):
                index.write_index(tmp_path, TODAY)
        except BaseException as exc:  # a writer that raised is a finding too
            errors.append(exc)

    def read():
        while not stop.is_set():
            text = path.read_text(encoding="utf-8")
            if text != expected:
                torn.append(text[:40])

    reader = threading.Thread(target=read)
    writers = [threading.Thread(target=write) for _ in range(2)]
    reader.start()
    for writer in writers:
        writer.start()
    for writer in writers:
        writer.join()
    stop.set()
    reader.join()
    assert errors == []
    assert torn == []  # a reader never sees an empty or half-written index
    assert path.read_text(encoding="utf-8") == expected


def hand_edit(tmp_path, name, front):
    d = tmp_path / "tracker" / "jobs" / name
    d.mkdir(parents=True)
    (d / "job.md").write_text(f"---\n{front}---\n")


def test_index_skips_invalid_date_with_warning(tmp_path):
    add(tmp_path, "Acme", "VP Engineering", 1)
    hand_edit(tmp_path, "baddate", "company: X\nnext_action_due: 2026-13-45\n")
    entries, warnings = index.load_entries(tmp_path)
    assert len(entries) == 1 and "baddate" in warnings[0]
    assert "Acme" in index.render_index(entries, warnings, TODAY)


def test_hand_edited_values_never_crash(tmp_path):
    hand_edit(tmp_path, "a", "company: A\ntitle: T\nstatus: found\nscore: '80'\nnext_action_due: 2026-10-08 10:00:00\n")
    hand_edit(tmp_path, "b", "company: B\ntitle: T\nstatus: [x]\nscore: true\n")
    hand_edit(tmp_path, "c", "company: C\ntitle: T\nstatus: Applied\nnext_action_due: soon\n")
    hand_edit(tmp_path, "d", "title: T\n")
    entries, warnings = index.load_entries(tmp_path)
    text = index.render_index(entries, warnings, TODAY)
    summary = index.summarize(entries, TODAY)
    assert "overdue" in text and "Overdue (1)" in summary
    assert "other 3" in text and "other 3" in summary
    assert "c: unknown status Applied" in text
    assert "c: next_action_due is not a date (soon)" in text
    assert index._line("d", {"title": "T"}).startswith("- ? — T [?]")


def test_cell_and_link_escaping(tmp_path):
    hand_edit(tmp_path, "e", "company: 'Evil](http://x) [y'\ntitle: \"a\\r\\n\\n\\rb\"\nstatus: found\n")
    entries, warnings = index.load_entries(tmp_path)
    text = index.render_index(entries, warnings, TODAY)
    assert "[Evil\\](http://x) \\[y](jobs/e/job.md)" in text
    assert "| a b |" in text


def test_warning_text_is_one_line_even_for_multiline_yaml_errors(tmp_path):
    bad = tmp_path / "tracker" / "jobs" / "bad"
    bad.mkdir(parents=True)
    (bad / "job.md").write_text("---\na: b\n c: [\n  d\n---\n")
    _, warnings = index.load_entries(tmp_path)
    assert len(warnings) == 1 and "\n" not in warnings[0]
