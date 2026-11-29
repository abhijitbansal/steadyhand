from datetime import date

import pytest

from jobfinder import frontmatter
from jobfinder.frontmatter import Doc, FrontmatterError


def test_parse_reads_meta_and_body():
    doc = frontmatter.parse("---\ncompany: Acme\nfound: 2026-10-10\n---\n## Notes\n")
    assert doc.meta == {"company": "Acme", "found": date(2026, 10, 10)}
    assert doc.body == "## Notes\n"


def test_parse_allows_horizontal_rule_in_body():
    doc = frontmatter.parse("---\na: 1\n---\nabove\n---\nbelow\n")
    assert doc.meta == {"a": 1}
    assert doc.body == "above\n---\nbelow\n"


def test_parse_handles_empty_meta_and_missing_trailing_newline():
    assert frontmatter.parse("---\n---\n").meta == {}
    assert frontmatter.parse("---\na: 1\n---").body == ""


def test_parse_normalizes_crlf():
    assert frontmatter.parse("---\r\na: 1\r\n---\r\nx\r\n").body == "x\n"


def test_parse_rejects_missing_block():
    with pytest.raises(FrontmatterError, match="---"):
        frontmatter.parse("no frontmatter here")


def test_parse_rejects_invalid_yaml():
    with pytest.raises(FrontmatterError, match="invalid YAML"):
        frontmatter.parse("---\na: [unclosed\n---\n")


def test_parse_rejects_non_mapping():
    with pytest.raises(FrontmatterError, match="mapping"):
        frontmatter.parse("---\n- a\n- b\n---\n")


def test_dump_round_trips_and_keeps_key_order(tmp_path):
    doc = Doc(meta={"z": 1, "a": date(2026, 10, 10), "urls": ["u1"]}, body="hi\n")
    path = tmp_path / "sub" / "job.md"
    frontmatter.write(path, doc)
    text = path.read_text()
    assert text.index("z:") < text.index("a:")
    assert "2026-10-10" in text
    assert frontmatter.read(path) == doc


def test_parse_wraps_invalid_date_value_error():
    with pytest.raises(FrontmatterError, match="invalid YAML"):
        frontmatter.parse("---\nnext_action_due: 2026-13-45\n---\n")


def test_dump_never_emits_yaml_anchors_or_aliases():
    shared = date(2026, 10, 10)
    text = frontmatter.dump(Doc({"a": shared, "b": shared}))
    assert "&id" not in text and "*id" not in text
    assert frontmatter.parse(text).meta == {"a": shared, "b": shared}


def test_dump_keeps_long_strings_on_one_line():
    long_text = "word " * 60
    text = frontmatter.dump(Doc({"next_action": long_text.strip()}))
    assert len(text.strip().splitlines()) == 3


def test_write_replaces_the_file_whole_through_a_temp_file_beside_it(tmp_path, monkeypatch):
    import os
    from pathlib import Path

    path = tmp_path / "job.md"
    path.write_text("---\nold: true\n---\n", encoding="utf-8")
    seen = []
    real = os.replace
    monkeypatch.setattr(frontmatter.os, "replace", lambda src, dst: (seen.append((Path(src).parent, Path(dst), Path(src).read_text(encoding="utf-8"))), real(src, dst))[1])
    frontmatter.write(path, Doc({"new": 1}, "body\n"))
    assert [(parent, dst) for parent, dst, _ in seen] == [(tmp_path, path)]  # a temp file in the same folder, renamed over the file
    assert seen[0][2] == "---\nnew: 1\n---\nbody\n"  # the temp file held the whole new text when it was renamed
    assert sorted(p.name for p in tmp_path.iterdir()) == ["job.md"]
    assert frontmatter.read(path).meta == {"new": 1}


def test_a_failed_write_leaves_the_old_file_whole_and_no_temp_file(tmp_path, monkeypatch):
    path = tmp_path / "job.md"
    path.write_text("---\nold: true\n---\n", encoding="utf-8")

    def broken(src, dst):
        raise OSError("disk full")

    monkeypatch.setattr(frontmatter.os, "replace", broken)
    with pytest.raises(OSError):
        frontmatter.write(path, Doc({"new": 1}))
    assert path.read_text(encoding="utf-8") == "---\nold: true\n---\n"
    assert sorted(p.name for p in tmp_path.iterdir()) == ["job.md"]


GONE_PID = 2**31 - 2  # no process has this id


def test_the_next_write_removes_the_temp_a_killed_write_left_but_not_a_live_writers_nor_another_files(tmp_path):
    import os

    path = tmp_path / "job.md"
    path.write_text("---\nold: true\n---\n", encoding="utf-8")
    stale = tmp_path / f".job.md.{GONE_PID}.deadbeef.tmp"
    live = tmp_path / f".job.md.{os.getpid()}.cafef00d.tmp"
    other = tmp_path / f".other.md.{GONE_PID}.deadbeef.tmp"
    for leftover in (stale, live, other):
        leftover.write_text("---\nnotes: owner-only\n---\n", encoding="utf-8")
    frontmatter.write(path, Doc({"new": 1}))
    assert not stale.exists()  # its writer is gone: a copy of the job nobody will rename
    assert live.exists() and other.exists()  # a writer that may still be running, and another file's temp
    assert frontmatter.read(path).meta == {"new": 1}


def test_leftover_temps_names_only_the_ones_whose_writer_is_gone(tmp_path):
    import os

    stale = tmp_path / f".job.md.{GONE_PID}.deadbeef.tmp"
    stale.write_text("x", encoding="utf-8")
    (tmp_path / f".job.md.{os.getpid()}.deadbeef.tmp").write_text("x", encoding="utf-8")
    (tmp_path / ".job.md.notapid.tmp").write_text("x", encoding="utf-8")
    (tmp_path / "job.md").write_text("x", encoding="utf-8")
    assert frontmatter.leftover_temps(tmp_path) == [stale]
    assert frontmatter.leftover_temps(tmp_path, "other.md") == []


def test_write_makes_the_folder_and_a_new_file(tmp_path):
    path = tmp_path / "jobs" / "x" / "job.md"
    frontmatter.write(path, Doc({"a": 1}))
    assert frontmatter.read(path).meta == {"a": 1}


def test_a_temp_file_a_crash_leaves_is_git_ignored_in_the_tracker():
    """SIGKILL skips the cleanup, so the temp names of `jf` (job.md writes and INDEX.md) must never reach the Commit page or `git add`."""
    import subprocess
    from pathlib import Path

    repo = Path(__file__).resolve().parent.parent
    for name in ("tracker/jobs/2026-10-10-a-vp/.job.md.4242.tmp", "tracker/.INDEX.md.4242.tmp", "tracker/jobs/2026-10-10-a-vp/messages/.2026-10-10-in-x.md.4242.tmp"):
        done = subprocess.run(["git", "-C", str(repo), "check-ignore", "-q", name], check=False)
        assert done.returncode == 0, name
