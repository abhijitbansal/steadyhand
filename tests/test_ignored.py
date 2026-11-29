"""The ignore list: tracker/ignored.yaml, `jf ignore`, and the skip in upsert and fetch-ats."""
import io
import json
from datetime import date

import pytest
import yaml

from jobfinder import cli, export, ignored, init_workspace, localdata, store
from jobfinder.sources import ats
from jobfinder.store import Posting

TODAY = date(2026, 10, 26)
MONEY_REASON = "they offered $180,000 and asked for 1,000,000"


def posting(**overrides):
    base = dict(company="Acme AI", title="VP Engineering", url="https://x.example/1", source="ats",
                source_id="greenhouse:acme:1", location="Remote - US")
    return Posting(**{**base, **overrides})


def add(root, **overrides):
    args = dict(scope="posting", company="Acme AI", title="VP Engineering", url="https://x.example/1",
                source_id="greenhouse:acme:1", reason="not senior enough", found_via="ats", today=TODAY)
    return ignored.add_entry(root, **{**args, **overrides})


def test_add_entry_numbers_entries_and_undo_removes_one(tmp_path):
    first = add(tmp_path)
    second = add(tmp_path, scope="company", company="Globex", title=None, url=None, source_id=None)
    assert (first["id"], second["id"]) == ("i1", "i2")
    assert [e["id"] for e in ignored.load(tmp_path)] == ["i1", "i2"]
    assert ignored.undo(tmp_path, "i1")["company"] == "Acme AI"
    assert [e["id"] for e in ignored.load(tmp_path)] == ["i2"]
    assert add(tmp_path, source_id="greenhouse:acme:2")["id"] == "i3"
    with pytest.raises(ValueError, match="no ignore entry"):
        ignored.undo(tmp_path, "i1")
    doc = yaml.safe_load((tmp_path / "tracker" / "ignored.yaml").read_text())
    assert doc["version"] == 1 and set(doc["entries"][0]) <= set(ignored.ENTRY_KEYS)
    assert doc["entries"][0]["date"] == TODAY


def test_is_ignored_by_source_id_and_by_company_name_with_legal_suffixes(tmp_path):
    assert not ignored.is_ignored(tmp_path, posting())  # a missing file ignores nothing
    add(tmp_path)
    assert ignored.is_ignored(tmp_path, posting(title="Anything Else"))  # same source_id
    assert not ignored.is_ignored(tmp_path, posting(source_id="greenhouse:acme:2", title="CTO"))  # posting scope is one posting
    add(tmp_path, scope="company", company="Globex Corp.", title=None, url=None, source_id=None)
    assert ignored.is_ignored(tmp_path, posting(company="Globex, Inc", source_id="x:1"))
    assert ignored.is_ignored(tmp_path, posting(company="GLOBEX", source_id="x:2"))
    assert not ignored.is_ignored(tmp_path, posting(company="Globex Labs", source_id="x:3"))


def test_a_company_with_no_latin_letters_does_not_match_every_other_such_company(tmp_path):
    add(tmp_path, scope="company", company="株式会社テスト", title=None, url=None, source_id=None)
    assert ignored.is_ignored(tmp_path, posting(company="株式会社テスト"))
    assert not ignored.is_ignored(tmp_path, posting(company="株式会社別"))
    assert not ignored.is_ignored(tmp_path, posting(company="!!!"))


def test_upsert_skips_an_ignored_posting_unless_forced(tmp_path):
    add(tmp_path)
    assert store.upsert_job(tmp_path, posting(), TODAY) == (None, "ignored")
    assert not (tmp_path / "tracker" / "jobs").exists() or not list((tmp_path / "tracker" / "jobs").iterdir())
    path, outcome = store.upsert_job(tmp_path, posting(), TODAY, force=True)
    assert outcome == "new" and path.name.startswith("2026-10-26-acme-ai")


def test_a_company_entry_stops_a_new_posting_of_that_company(tmp_path):
    add(tmp_path, scope="company", company="Acme AI", title=None, url=None, source_id=None)
    assert store.upsert_job(tmp_path, posting(source_id="greenhouse:acme:9", title="CTO"), TODAY) == (None, "ignored")
    assert store.upsert_job(tmp_path, posting(company="Other Co", source_id="o:1"), TODAY)[1] == "new"


def test_a_malformed_ignore_file_stops_upsert_instead_of_letting_postings_through(tmp_path):
    (tmp_path / "tracker").mkdir()
    (tmp_path / "tracker" / "ignored.yaml").write_text("version: 1\nentries: nope\n")
    with pytest.raises(ValueError, match="jf validate"):
        store.upsert_job(tmp_path, posting(), TODAY)


def test_fetch_ats_counts_ignored_postings(tmp_path, monkeypatch, capsys):
    (tmp_path / "research").mkdir()
    (tmp_path / "research" / "companies.yaml").write_text("- {name: Acme AI, slug: acme, tier: 1, ats: greenhouse, token: acme}\n")
    monkeypatch.setattr(ats, "fetch_company", lambda company: [posting(), posting(source_id="greenhouse:acme:2", url="https://x.example/2", title="Chief Technology Officer")])
    monkeypatch.setenv("JF_TODAY", "2026-10-26")
    add(tmp_path)
    assert cli.main(["--root", str(tmp_path), "fetch-ats"]) == 0
    summary = json.loads(capsys.readouterr().out)
    assert summary["ignored"] == 1 and len(summary["new"]) == 1 and summary["failed"] == []


def test_upsert_command_reports_ignored(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("JF_TODAY", "2026-10-26")
    add(tmp_path)
    item = {"company": "Acme AI", "title": "VP Engineering", "url": "https://x.example/1", "source": "ats",
            "source_id": "greenhouse:acme:1"}
    monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps(item)))
    code = cli.main(["--root", str(tmp_path), "upsert", "--json", "-"])
    assert code == 0 and json.loads(capsys.readouterr().out) == [{"id": None, "result": "ignored"}]


def test_validate_flags_a_malformed_ignore_file_and_accepts_a_missing_one(tmp_path):
    assert ignored.validate_errors(tmp_path) == []
    good = add(tmp_path)
    assert ignored.validate_errors(tmp_path) == []
    path = tmp_path / "tracker" / "ignored.yaml"

    def broken(**changes):
        path.write_text(yaml.safe_dump({"version": 1, "entries": [{**good, **changes}]}))
        return ignored.validate_errors(tmp_path)

    assert any("unknown key" in e for e in broken(color="red"))
    assert any("scope" in e for e in broken(scope="everything"))
    assert any("one line" in e for e in broken(reason="a\nb"))
    assert any("longer than 300" in e for e in broken(reason="x" * 301))
    assert any("http(s)" in e for e in broken(url="javascript:alert(1)"))
    assert any("found_via" in e for e in broken(found_via="telepathy"))
    assert any("date" in e for e in broken(date="soon"))
    assert any("source_id" in e for e in broken(source_id=None))
    assert any("duplicate id" in e for e in _duplicate_ids(path, good, tmp_path))
    path.write_text("version: 2\nentries: []\n")
    assert any("version" in e for e in ignored.validate_errors(tmp_path))
    path.write_text("- just\n- a list\n")
    assert ignored.validate_errors(tmp_path)
    path.write_text("version: [1\n")
    assert ignored.validate_errors(tmp_path) == ["tracker/ignored.yaml is not valid YAML"]


def _duplicate_ids(path, entry, root):
    path.write_text(yaml.safe_dump({"version": 1, "entries": [entry, entry]}))
    return ignored.validate_errors(root)


def test_validate_errors_never_quote_the_entry_text(tmp_path):
    good = add(tmp_path)
    path = tmp_path / "tracker" / "ignored.yaml"
    path.write_text(yaml.safe_dump({"version": 1, "entries": [{**good, "reason": MONEY_REASON + "\nsecond line", "url": "ftp://secret.example"}]}))
    text = "\n".join(ignored.validate_errors(tmp_path))
    assert text and "180" not in text and "secret.example" not in text


def test_cli_validate_includes_the_ignore_file(tmp_path, capsys):
    (tmp_path / "tracker").mkdir()
    (tmp_path / "tracker" / "ignored.yaml").write_text("version: 1\nentries: [{id: i1}]\n")
    assert cli.main(["--root", str(tmp_path), "validate"]) == 1
    assert "tracker/ignored.yaml[0]" in capsys.readouterr().out


def test_cli_ignore_add_list_undo(tmp_path, capsys, monkeypatch):
    monkeypatch.setenv("JF_TODAY", "2026-10-26")
    monkeypatch.delenv("JF_VIA", raising=False)
    monkeypatch.delenv("JF_RUN_KIND", raising=False)

    def run(*args):
        code = cli.main(["--root", str(tmp_path), "ignore", *args])
        captured = capsys.readouterr()
        return code, captured.out, captured.err

    assert run("list") == (0, "", "")
    code, out, _ = run("add", "--scope", "posting", "--company", "Acme", "AI", "--title", "VP", "Engineering",
                       "--url", "https://x.example/1", "--source-id", "greenhouse:acme:1", "--reason", "too junior", "--found-via", "ats")
    assert (code, out) == (0, "i1\n")
    code, out, _ = run("add", "--scope", "company", "--company", "Globex", "--reason", "", "--found-via", "manual")
    assert (code, out) == (0, "i2\n")
    code, out, _ = run("list")
    assert code == 0 and "i1\tposting\tAcme AI\tVP Engineering" in out and "i2\tcompany\tGlobex" in out
    code, out, _ = run("list", "--json")
    rows = json.loads(out)
    assert [r["id"] for r in rows] == ["i1", "i2"] and rows[0]["title"] == "VP Engineering"
    assert rows[0]["date"] == "2026-10-26" and rows[0]["via"] == "cli" and rows[0]["reason"] == "too junior"
    assert run("undo", "i1") == (0, "i1\n", "")
    assert [r["id"] for r in json.loads(run("list", "--json")[1])] == ["i2"]
    code, _, err = run("undo", "i9")
    assert code == 2 and err.startswith("error: no ignore entry")


def test_cli_ignore_add_refuses_bad_input_with_exit_2(tmp_path, capsys):
    def run(*args):
        code = cli.main(["--root", str(tmp_path), "ignore", "add", "--found-via", "ats", "--reason", "r", *args])
        return code, capsys.readouterr().err

    assert run("--scope", "posting", "--company", "Acme")[0] == 2  # no source id
    assert run("--scope", "company", "--company", "Acme", "--source-id", "x:1")[0] == 2
    assert run("--scope", "company", "--company", "Acme", "--url", "file:///etc/passwd")[0] == 2
    assert run("--scope", "company", "--company", "Acme", "--reason", "x" * 301)[0] == 2
    with pytest.raises(SystemExit) as refused:  # argparse lists the accepted scopes
        run("--scope", "everything", "--company", "Acme")
    assert refused.value.code == 2
    assert not (tmp_path / "tracker" / "ignored.yaml").exists()
    assert run("--scope", "company", "--company", "Acme")[0] == 0
    code, err = run("--scope", "company", "--company", "Acme, Inc.")
    assert code == 2 and "already ignored as i1" in err


def test_a_reason_with_a_newline_is_refused_not_silently_joined(tmp_path):
    with pytest.raises(ValueError, match="reason must be one line"):
        add(tmp_path, reason="line one\nline two")
    assert not (tmp_path / "tracker" / "ignored.yaml").exists()


def test_a_url_with_query_and_fragment_is_stored_verbatim(tmp_path):
    url = "https://boards.example/job?gh_jid=123&utm_source=x&ref=a#apply"
    add(tmp_path, url=url)
    assert ignored.load(tmp_path)[0]["url"] == url


@pytest.mark.parametrize("env, expected", [({"JF_VIA": "manager"}, "manager"), ({"JF_RUN_KIND": "find-jobs"}, "find-jobs"), ({}, "cli")])
def test_via_is_stamped_from_the_environment(tmp_path, monkeypatch, env, expected):
    for name in ("JF_VIA", "JF_RUN_KIND"):
        monkeypatch.delenv(name, raising=False)
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    assert add(tmp_path)["via"] == expected


def test_a_failed_write_leaves_the_file_and_no_temp_file(tmp_path, monkeypatch):
    add(tmp_path)

    def boom(*args, **kwargs):
        raise OSError("disk")

    monkeypatch.setattr(ignored.os, "replace", boom)
    with pytest.raises(OSError):
        add(tmp_path, source_id="greenhouse:acme:2")
    monkeypatch.undo()
    assert [e["id"] for e in ignored.load(tmp_path)] == ["i1"]
    assert sorted(p.name for p in (tmp_path / "tracker").iterdir()) == ["ignored.yaml"]


def test_reason_with_money_is_stored_as_written_and_no_bundle_carries_it(tmp_path):
    """W5.1 puts no ignore field in any bundle: the planted amount and bank literal can neither abort nor leak.
    W5.7 adds the bundle and must keep this test true (redact `reason` before it enters local-data)."""
    ws = tmp_path / "ws"
    init_workspace.scaffold(ws)
    bank_path = ws / "profile" / "answer-bank.yaml"
    doc = yaml.safe_load(bank_path.read_text(encoding="utf-8"))
    doc["entries"].append({"key": "sensitive", "question": "Q", "labels": ["zzz"], "value": "424242", "policy": "never-fill"})
    bank_path.write_text(yaml.safe_dump(doc), encoding="utf-8")
    entry = add(ws, reason=f"{MONEY_REASON} and 424242", title="Role 424242 at $90,000", company="Acme AI")
    assert entry["reason"] == f"{MONEY_REASON} and 424242"  # stored as written
    bundle = localdata.build(ws, "2026-10-26T12:00:00+00:00")
    localdata.assert_clean(bundle, ws)  # the audit does not abort
    leaky = {**bundle, "ignored": [{"reason": entry["reason"]}]}
    with pytest.raises(localdata.LocalDataError):  # the planted text is the kind that would abort a bundle carrying it
        localdata.assert_clean(leaky, ws)
    text = json.dumps(bundle)
    assert all(planted not in text for planted in ("180,000", "1,000,000", "424242", "not senior"))
    bundles = export.build_bundles(ws, "2026-10-26T12:00:00+00:00")
    assert export.audit(bundles, set()) == []
    exported = json.dumps(bundles)
    assert "180,000" not in exported and "424242" not in exported and "Role 424242" not in exported
    assert cli.main(["--root", str(ws), "local-data"]) == 0


# ---- fix round 1 ----

def _fetch_setup(tmp_path, monkeypatch, postings):
    (tmp_path / "research").mkdir(exist_ok=True)
    (tmp_path / "research" / "companies.yaml").write_text("- {name: Acme AI, slug: acme, tier: 1, ats: greenhouse, token: acme}\n")
    monkeypatch.setattr(ats, "fetch_company", lambda company: postings)
    monkeypatch.setenv("JF_TODAY", "2026-10-26")


def test_fetch_ats_with_a_malformed_ignore_file_exits_2_and_writes_nothing(tmp_path, monkeypatch, capsys):
    _fetch_setup(tmp_path, monkeypatch, [posting()])
    (tmp_path / "tracker").mkdir()
    (tmp_path / "tracker" / "ignored.yaml").write_text("version: 1\nentries: nope\n")
    assert cli.main(["--root", str(tmp_path), "fetch-ats"]) == 2
    captured = capsys.readouterr()
    assert "tracker/ignored.yaml" in captured.err and captured.out == ""
    assert not (tmp_path / "tracker" / "jobs").exists()


def test_fetch_ats_reads_the_ignore_file_once_per_run(tmp_path, monkeypatch, capsys):
    postings = [posting(source_id=f"greenhouse:acme:{n}", url=f"https://x.example/{n}", title=f"VP Engineering {'ABCDE'[n]}") for n in range(5)]
    _fetch_setup(tmp_path, monkeypatch, postings)
    add(tmp_path, source_id="greenhouse:acme:0", title="VP Engineering A")
    reads = []
    real = ignored._read_document
    monkeypatch.setattr(ignored, "_read_document", lambda root: (reads.append(1), real(root))[1])
    assert cli.main(["--root", str(tmp_path), "fetch-ats"]) == 0
    summary = json.loads(capsys.readouterr().out)
    assert summary["ignored"] == 1 and len(summary["new"]) == 4 and len(reads) == 1


def test_a_tracked_job_keeps_merging_when_its_company_is_ignored_later(tmp_path):
    path, outcome = store.upsert_job(tmp_path, posting(), TODAY)
    assert outcome == "new"
    add(tmp_path, scope="company", company="Acme AI", title=None, url=None, source_id=None)
    again, outcome = store.upsert_job(tmp_path, posting(source="linkedin-alert", source_id="linkedin:5", url="https://x.example/5"), TODAY)
    assert again == path and outcome == "merged"  # not reported as ignored
    assert store.upsert_job(tmp_path, posting(source_id="greenhouse:acme:7", title="CTO"), TODAY) == (None, "ignored")


def test_fetch_ats_does_not_count_a_tracked_job_as_ignored(tmp_path, monkeypatch, capsys):
    _fetch_setup(tmp_path, monkeypatch, [posting()])
    store.upsert_job(tmp_path, posting(), TODAY)
    add(tmp_path, scope="company", company="Acme AI", title=None, url=None, source_id=None)
    assert cli.main(["--root", str(tmp_path), "fetch-ats"]) == 0
    summary = json.loads(capsys.readouterr().out)
    assert summary["ignored"] == 0 and summary["unchanged"] == 1


def test_a_posting_entry_with_a_title_also_matches_the_same_posting_from_another_source(tmp_path):
    add(tmp_path)  # Acme AI / VP Engineering, source_id greenhouse:acme:1
    other = posting(source_id="linkedin:99", source="linkedin-alert", company="Acme AI, Inc.", title="VP, Engineering (Remote)")
    assert ignored.is_ignored(tmp_path, other)
    assert not ignored.is_ignored(tmp_path, posting(source_id="linkedin:98", title="Chief Scientist"))
    assert not ignored.is_ignored(tmp_path, posting(source_id="linkedin:97", company="Globex"))


def test_a_posting_entry_without_a_title_matches_by_source_id_only(tmp_path):
    add(tmp_path, title=None)
    assert ignored.is_ignored(tmp_path, posting())
    assert not ignored.is_ignored(tmp_path, posting(source_id="linkedin:99"))


def test_ids_are_never_reused_after_an_undo(tmp_path):
    add(tmp_path)
    second = add(tmp_path, source_id="greenhouse:acme:2")
    ignored.undo(tmp_path, second["id"])
    assert add(tmp_path, source_id="greenhouse:acme:3")["id"] == "i3"
    ignored.undo(tmp_path, "i3")
    ignored.undo(tmp_path, "i1")
    assert ignored.load(tmp_path) == []
    assert add(tmp_path, source_id="greenhouse:acme:4")["id"] == "i4"
    assert yaml.safe_load((tmp_path / "tracker" / "ignored.yaml").read_text())["next_id"] == 5


def test_a_file_without_next_id_still_numbers_past_its_entries(tmp_path):
    good = add(tmp_path)
    path = tmp_path / "tracker" / "ignored.yaml"
    path.write_text(yaml.safe_dump({"version": 1, "entries": [{**good, "id": "i7"}]}))
    assert ignored.validate_errors(tmp_path) == []
    assert add(tmp_path, source_id="greenhouse:acme:2")["id"] == "i8"


def test_validate_checks_next_id(tmp_path):
    good = add(tmp_path)
    path = tmp_path / "tracker" / "ignored.yaml"
    for bad in ("soon", 0, True, 1):  # 1 is not past the entry i1
        path.write_text(yaml.safe_dump({"version": 1, "next_id": bad, "entries": [good]}))
        assert any("next_id" in e for e in ignored.validate_errors(tmp_path)), bad


def test_add_and_undo_each_take_the_exclusive_lock(tmp_path, monkeypatch):
    calls = []
    real = ignored.fcntl.flock
    monkeypatch.setattr(ignored.fcntl, "flock", lambda fd, op: (calls.append(op), real(fd, op))[1])
    add(tmp_path)
    ignored.undo(tmp_path, "i1")
    assert calls.count(ignored.fcntl.LOCK_EX) == 2


def test_concurrent_adds_neither_lose_an_entry_nor_share_an_id(tmp_path):
    import threading

    errors = []

    def worker(n):
        try:
            add(tmp_path, scope="company", company=f"Company{n}", title=None, url=None, source_id=None)
        except Exception as exc:  # reported by the assertion below
            errors.append(exc)

    threads = [threading.Thread(target=worker, args=(n,)) for n in range(12)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    entries = ignored.load(tmp_path)
    assert errors == [] and len(entries) == 12 and len({e["id"] for e in entries}) == 12


@pytest.mark.parametrize("bad_id", [["i1"], {"a": 1}, 5, None, True])
def test_a_non_string_id_is_a_validate_error_with_the_index_not_a_crash(tmp_path, bad_id):
    good = add(tmp_path)
    path = tmp_path / "tracker" / "ignored.yaml"
    path.write_text(yaml.safe_dump({"version": 1, "entries": [good, {**good, "id": bad_id}, {**good, "id": bad_id}]}))
    errors = ignored.validate_errors(tmp_path)
    assert any("tracker/ignored.yaml[1]" in e and "id" in e for e in errors)
    with pytest.raises(ValueError):
        ignored.load(tmp_path)


@pytest.mark.parametrize("company", ["Acme Corporation", "Acme Incorporated", "Acme Company", "Acme GmbH", "Acme plc", "Acme Co.", "Acme, Inc."])
def test_more_legal_suffixes_do_not_matter(tmp_path, company):
    add(tmp_path, scope="company", company="Acme", title=None, url=None, source_id=None)
    assert ignored.is_ignored(tmp_path, posting(company=company, source_id="z:1"))


def test_the_extra_suffixes_do_not_change_tracked_job_matching():
    from jobfinder import normalize
    assert normalize.match_key("Acme GmbH", "") != normalize.match_key("Acme", "")


def test_cli_ignore_add_reads_the_reason_from_a_file(tmp_path, capsys):
    reason = tmp_path / "reason.txt"
    reason.write_text("wants relocation to a place with a ? & # in the note\n")
    code = cli.main(["--root", str(tmp_path), "ignore", "add", "--scope", "company", "--company", "Acme",
                     "--reason-file", str(reason), "--found-via", "manual"])
    assert code == 0 and capsys.readouterr().out == "i1\n"
    assert ignored.load(tmp_path)[0]["reason"] == "wants relocation to a place with a ? & # in the note"


def test_cli_ignore_add_reason_and_reason_file_are_exclusive_and_one_is_needed(tmp_path, capsys):
    reason = tmp_path / "reason.txt"
    reason.write_text("x")
    base = ["--root", str(tmp_path), "ignore", "add", "--scope", "company", "--company", "Acme", "--found-via", "manual"]
    for extra in (["--reason", "a", "--reason-file", str(reason)], []):
        with pytest.raises(SystemExit) as refused:
            cli.main([*base, *extra])
        assert refused.value.code == 2
    capsys.readouterr()
    multi = tmp_path / "multi.txt"
    multi.write_text("line one\nline two\n")
    assert cli.main([*base, "--reason-file", str(multi)]) == 2  # still one line only
    assert cli.main([*base, "--reason-file", str(tmp_path / "missing.txt")]) == 2
    assert not (tmp_path / "tracker" / "ignored.yaml").exists()
