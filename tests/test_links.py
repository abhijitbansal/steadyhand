import re
import shutil
import sqlite3
from datetime import date
from pathlib import Path

import pytest

from jobfinder import cli, links, store
from tests import owner_data

FIXTURE = Path(__file__).parent / "fixtures" / "site_tracker"
SITE = "https://cases.example.com"  # tests/fixtures/site_tracker/profile/owner.yaml site_url
JOB = "2026-10-01-acme-ai-vp-engineering"
TODAY = date(2026, 10, 13)
MIGRATION = Path(__file__).parent.parent / "site" / "migrations" / "0001_init.sql"
INTRO = "Acme AI builds agents for enterprises. This is how I run one with guardrails: a team grown from zero to 12."


@pytest.fixture
def root(tmp_path):
    shutil.copytree(FIXTURE, tmp_path / "t")
    return tmp_path / "t"


def test_create_link_mints_128_bit_token(root):
    token, findings = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    assert findings == [] and links.TOKEN_RE.fullmatch(token) and len(token) >= 22
    saved = links.load_links(root)
    assert saved == [{"token": token, "kind": "company", "job": JOB, "alias": "Acme AI", "intro": INTRO, "created": TODAY, "revoked": None}]


def test_tokens_are_unique(root):
    first, _ = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    second, _ = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    assert first != second


def test_intro_failing_guard_is_rejected_and_not_saved(root):
    token, findings = links.create_link(root, JOB, "Acme AI", "I saved $9M and want a bigger bonus.", TODAY)
    assert token is None and any("not in fact sheet" in f for f in findings) and any("bonus" in f for f in findings)
    assert links.load_links(root) == []


def test_unknown_job_raises(root):
    with pytest.raises(store.TrackerError):
        links.create_link(root, "no-such-job", "X", INTRO, TODAY)


def test_revoke(root):
    token, _ = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    links.revoke_link(root, token, TODAY)
    assert links.load_links(root)[0]["revoked"] == TODAY
    with pytest.raises(store.TrackerError, match="unknown token"):
        links.revoke_link(root, "nope", TODAY)


def test_validate_links_catches_bad_entries(root):
    (root / "tracker" / "links.yaml").write_text(
        "links:\n"
        "- {token: short, job: missing-job, alias: '', intro: 'I want a bonus', created: 2026-10-13, revoked: null}\n"
        "- {token: short, job: missing-job, alias: x, intro: ok, created: 2026-10-13, revoked: null}\n"
    )
    errors = links.validate_links(root)
    assert any("token format" in e for e in errors)
    assert any("duplicate token" in e for e in errors)
    assert any("unknown job missing-job" in e for e in errors)
    assert any("alias must not be empty" in e for e in errors)
    assert any("comp term: bonus" in e for e in errors)


def test_to_sql_escapes_and_upserts():
    sql = links.to_sql([{"token": "t" * 22, "alias": "O'Brien", "intro": "hi", "created": TODAY, "revoked": None}])
    assert "VALUES ('tttttttttttttttttttttt', 'O''Brien', 'hi', NULL)" in sql
    assert "ON CONFLICT(token) DO UPDATE SET" in sql


def test_cli_link_flow(root, tmp_path, capsys):
    intro = tmp_path / "intro.txt"
    intro.write_text(INTRO)
    assert cli.main(["--root", str(root), "link", "create", JOB, "--alias", "Acme AI", "--intro-file", str(intro)]) == 0
    out = capsys.readouterr().out
    assert f"{SITE}/c/" in out
    token = out.strip().rsplit("/", 1)[1]
    assert cli.main(["--root", str(root), "link", "list"]) == 0
    assert token in capsys.readouterr().out
    assert cli.main(["--root", str(root), "link", "sql"]) == 0
    assert "INSERT INTO links" in capsys.readouterr().out
    assert cli.main(["--root", str(root), "validate"]) == 0
    bad = tmp_path / "bad.txt"
    bad.write_text("I want a bonus")
    assert cli.main(["--root", str(root), "link", "create", JOB, "--alias", "A", "--intro-file", str(bad)]) == 1


def _write_entry(root, **over):
    entry = {"token": "A" * 22, "kind": "company", "job": JOB, "alias": "Acme AI", "intro": INTRO,
             "created": "2026-10-13", "revoked": "null"}
    entry.update(over)
    bare = ("created", "revoked")
    body = ", ".join(f"{k}: {v}" if k in bare or v == "null" else f"{k}: {v!r}" for k, v in entry.items())
    (root / "tracker" / "links.yaml").write_text("links:\n- {" + body + "}\n")


def test_token_never_starts_with_dash(root, monkeypatch):
    minted = iter(["-" + "a" * 21, "b" * 22])
    monkeypatch.setattr(links.secrets, "token_urlsafe", lambda n: next(minted))
    token, _ = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    assert token == "b" * 22 and links.load_links(root)[0]["token"] == token


def test_alias_failing_guard_is_rejected(root):
    token, findings = links.create_link(root, JOB, "Acme bonus", INTRO, TODAY)
    assert token is None and any("bonus" in f for f in findings)
    assert links.load_links(root) == []


CITY_FINDING = "names the home city; the web copy never carries it"


def test_city_word_in_intro_or_alias_is_rejected_and_not_saved(root):
    token, findings = links.create_link(root, JOB, "Acme AI Springfield", INTRO + " Built in springfield.", TODAY)
    assert token is None and f"intro: {CITY_FINDING}" in findings and f"alias: {CITY_FINDING}" in findings
    assert not any("springfield" in f.lower() for f in findings)
    assert links.load_links(root) == []


def test_validate_flags_a_city_word_in_intro_and_alias(root):
    _write_entry(root, alias="Acme SPRINGFIELD", intro=INTRO + " Based in Springfield.")
    errors = links.validate_links(root)
    assert f"tracker/links.yaml[0]: intro: {CITY_FINDING}" in errors
    assert f"tracker/links.yaml[0]: alias: {CITY_FINDING}" in errors


def test_validate_flags_guarded_alias(root):
    _write_entry(root, alias="Acme bonus")
    assert any("comp term: bonus" in e for e in links.validate_links(root))


def test_validate_output_never_contains_token(root):
    secret = "Zz9-secretTokenValue_xyz"
    _write_entry(root, token=secret, job="missing", alias="")
    errors = links.validate_links(root)
    assert errors and all(secret not in e for e in errors)
    assert errors[0].startswith("tracker/links.yaml[0]: ")


def test_to_sql_empty_refuses_to_prune():
    with pytest.raises(store.TrackerError, match="links.yaml has no entries; refusing to prune D1 \\(use --allow-empty\\)"):
        links.to_sql([])


def test_to_sql_empty_with_allow_empty_deletes_all():
    assert links.to_sql([], allow_empty=True) == "DELETE FROM links;\nDELETE FROM opens;\n"


def test_cli_link_sql_empty_exits_2_unless_allowed(root, capsys):
    assert cli.main(["--root", str(root), "link", "sql"]) == 2
    assert "refusing to prune D1" in capsys.readouterr().err
    assert cli.main(["--root", str(root), "link", "sql", "--allow-empty"]) == 0
    assert capsys.readouterr().out == "DELETE FROM dossiers;\nDELETE FROM links;\nDELETE FROM opens;\n"


def test_to_sql_upsert_never_clears_a_revocation_text():
    sql = links.to_sql([{"token": "t" * 22, "alias": "A", "intro": "x", "created": TODAY, "revoked": None}])
    assert "revoked = COALESCE(links.revoked, excluded.revoked)" in sql
    assert "revoked = excluded.revoked" not in sql


@owner_data.requires_site
def test_to_sql_upsert_keeps_revoked_row_revoked_in_sqlite():
    db = sqlite3.connect(":memory:")
    db.executescript(MIGRATION.read_text(encoding="utf-8"))
    db.execute("INSERT INTO links (token, alias, intro, revoked) VALUES (?, 'A', 'x', '2026-10-12')", ("t" * 22,))
    db.executescript(links.to_sql([{"token": "t" * 22, "alias": "B", "intro": "y", "created": TODAY, "revoked": None}]))
    assert db.execute("SELECT alias, revoked FROM links").fetchall() == [("B", "2026-10-12")]


def test_validate_skips_guard_for_revoked_entry_but_checks_shape(root):
    _write_entry(root, intro="I want a bonus", revoked="2026-10-13")
    assert links.validate_links(root) == []
    _write_entry(root, intro="I want a bonus", revoked="2026-10-13", token="short")
    assert [e for e in links.validate_links(root) if "token format" in e]
    _write_entry(root, intro="I want a bonus")
    assert any("comp term: bonus" in e for e in links.validate_links(root))


def test_to_sql_prunes_rows_not_in_yaml_and_renders_dates():
    entries = [
        {"token": "a'b" + "t" * 20, "alias": "A", "intro": "x", "created": TODAY, "revoked": TODAY},
        {"token": "c" * 22, "alias": "B", "intro": "y", "created": TODAY, "revoked": None},
    ]
    lines = links.to_sql(entries).splitlines()
    assert lines[0] == "DELETE FROM links WHERE token NOT IN ('a''btttttttttttttttttttt', 'cccccccccccccccccccccc');"
    assert "'2026-10-13')" in lines[1] and len(lines) == 4
    assert lines[-1] == "DELETE FROM opens WHERE token NOT IN ('a''btttttttttttttttttttt', 'cccccccccccccccccccccc');"


def test_revoke_twice_raises_and_keeps_date(root):
    token, _ = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    links.revoke_link(root, token, TODAY)
    with pytest.raises(store.TrackerError, match="token already revoked"):
        links.revoke_link(root, token, date(2026, 11, 1))
    assert links.load_links(root)[0]["revoked"] == TODAY


@pytest.mark.parametrize("intro", ["", "   \n"])
def test_empty_intro_rejected(root, intro):
    with pytest.raises(store.TrackerError, match="intro must not be empty"):
        links.create_link(root, JOB, "Acme AI", intro, TODAY)


def test_validate_flags_empty_intro(root):
    _write_entry(root, intro="")
    assert any("intro must not be empty" in e for e in links.validate_links(root))


@pytest.mark.parametrize("job", ["..", "", "a/b", "2026-10-01"])
def test_validate_rejects_bad_job(root, job):
    _write_entry(root, job=job)
    assert any("unknown job" in e for e in links.validate_links(root))


def test_validate_flags_bad_created(root):
    _write_entry(root, created="not-a-date")
    assert any("created must be a date" in e for e in links.validate_links(root))


def test_load_links_malformed_yaml_raises_tracker_error(root):
    path = root / "tracker" / "links.yaml"
    path.write_text("- a\n- b\n")
    with pytest.raises(store.TrackerError):
        links.load_links(root)
    path.write_text("links: nope\n")
    with pytest.raises(store.TrackerError):
        links.load_links(root)


def test_create_link_empty_alias_raises(root):
    with pytest.raises(store.TrackerError):
        links.create_link(root, JOB, "  ", INTRO, TODAY)


def test_save_is_atomic_via_replace(root, monkeypatch):
    calls = []
    real = links.os.replace

    def spy(src, dst):
        calls.append((Path(src).parent, Path(dst)))
        real(src, dst)

    monkeypatch.setattr(links.os, "replace", spy)
    links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    assert calls and calls[0][0] == calls[0][1].parent
    assert list((root / "tracker").glob("links.yaml.*")) == []


def test_create_general_link_has_no_job_and_no_intro(root):
    token, findings = links.create_link(root, None, "LinkedIn profile", None, TODAY)
    assert findings == [] and token
    assert links.load_links(root) == [{
        "token": token, "kind": "general", "job": None, "alias": "LinkedIn profile", "intro": "",
        "created": TODAY, "revoked": None,
    }]


def test_general_link_keeps_an_optional_intro_and_guards_it(root):
    token, _ = links.create_link(root, None, "Meetup", "Shared at a meetup. A team grown from zero to 12.", TODAY)
    assert links.load_links(root)[0]["intro"] == "Shared at a meetup. A team grown from zero to 12."
    bad, findings = links.create_link(root, None, "Meetup", "I want a bonus", TODAY)
    assert bad is None and any("bonus" in f for f in findings)


def test_company_link_is_kind_company(root):
    token, _ = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    assert links.load_links(root)[0]["kind"] == "company"


def test_entry_kind_defaults_to_company():
    assert links.entry_kind({}) == "company" and links.entry_kind({"kind": None}) == "company"
    assert links.entry_kind({"kind": "general"}) == "general"


def test_validate_general_entry_rules(root):
    _write_entry(root, kind="general", job="null", intro="")
    assert links.validate_links(root) == []
    _write_entry(root, kind="general", job=JOB, intro="")
    assert any("general link must have job: null" in e for e in links.validate_links(root))
    _write_entry(root, kind="bogus")
    assert any("kind must be general or company" in e for e in links.validate_links(root))
    _write_entry(root, kind="company", intro="")
    assert any("intro must not be empty" in e for e in links.validate_links(root))


def _put_in_master(root, name, text):
    path = root / links.master_resume_dir(root) / name
    path.write_text((path.read_text(encoding="utf-8") if path.exists() else "") + text, encoding="utf-8")
    return path


@pytest.mark.parametrize("name", ["resume.md", "resume.html"])
def test_an_active_general_link_needs_a_master_resume_with_no_target_role_placeholder(root, name):
    _write_entry(root, kind="general", job="null", intro="")
    _put_in_master(root, name, "\nHighlights for {{TARGET_ROLE}}\n")
    errors = links.validate_links(root)
    folder = links.master_resume_dir(root).as_posix()
    assert any(f"{folder}/{name}" in e and "{{TARGET_ROLE}}" in e for e in errors), errors
    assert not any("A" * 22 in e for e in errors)  # the token never reaches the message


def test_a_master_resume_placeholder_is_no_error_without_an_active_general_link(root):
    _put_in_master(root, "resume.md", "\nHighlights for {{TARGET_ROLE}}\n")
    _write_entry(root)  # a company link serves its own job's files
    assert not any("TARGET_ROLE" in e for e in links.validate_links(root))
    _write_entry(root, kind="general", job="null", intro="", revoked="2026-10-14")
    assert not any("TARGET_ROLE" in e for e in links.validate_links(root))


def test_cli_general_create_and_list(root, capsys):
    assert cli.main(["--root", str(root), "link", "create", "--general", "--alias", "LinkedIn profile"]) == 0
    token = capsys.readouterr().out.strip().rsplit("/", 1)[1]
    assert cli.main(["--root", str(root), "link", "list"]) == 0
    line = capsys.readouterr().out.strip()
    assert line.split("\t")[:4] == [token, "general", "LinkedIn profile", "-"]
    assert cli.main(["--root", str(root), "validate"]) == 0


def test_link_list_with_the_site_off_prints_no_url(root, capsys):
    path = root / "profile" / "owner.yaml"
    path.write_text(path.read_text().replace(f"site_url: {SITE}", "site_url: null"))
    _write_entry(root)
    assert cli.main(["--root", str(root), "link", "list"]) == 0
    columns = capsys.readouterr().out.strip().split("\t")
    assert columns[0] == "A" * 22 and columns[-1] == "-" and "site off" not in "\t".join(columns) and "/c/" not in "\t".join(columns)


def test_cli_create_needs_job_xor_general(root, tmp_path, capsys):
    intro = tmp_path / "intro.txt"
    intro.write_text(INTRO)
    assert cli.main(["--root", str(root), "link", "create", "--alias", "A", "--intro-file", str(intro)]) == 2
    assert cli.main(["--root", str(root), "link", "create", JOB, "--general", "--alias", "A"]) == 2
    assert cli.main(["--root", str(root), "link", "create", JOB, "--alias", "A"]) == 2
    assert "error:" in capsys.readouterr().err


def test_cli_create_accepts_inline_intro(root, capsys):
    assert cli.main(["--root", str(root), "link", "create", "--general", "--alias", "Talk", "--intro", "Shown after a talk."]) == 0
    assert links.load_links(root)[0]["intro"] == "Shown after a talk."


JOB_DIR = Path("tracker") / "jobs" / JOB
VALID_TOKEN = "e2eValidToken_aaaaaaaaaaa"
VALID_KEY = "e91d95419ed20927baae92a4424bb991c6d33a466d4272b0253595789f2ef09d"


@pytest.mark.parametrize("missing", ["resume.md", "cover.md", "claims.md", "case.yaml"])
def test_create_refuses_when_a_prerequisite_is_missing(root, missing):
    (root / JOB_DIR / missing).unlink()
    token, findings = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    assert token is None and links.load_links(root) == []
    assert any(f.startswith("prerequisite: ") and missing in f for f in findings), findings


def test_create_does_not_need_the_pdf(root):
    (root / JOB_DIR / "Jordan-Example-Resume-AcmeAI.pdf").unlink()
    token, findings = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    assert token and findings == [] and links.load_links(root)[0]["token"] == token


def test_create_refuses_case_yaml_with_findings(root):
    (root / JOB_DIR / "case.yaml").write_text("why: I want a bonus.\nfit: []\n", encoding="utf-8")
    token, findings = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    assert token is None and any("comp term: bonus" in f for f in findings)


def test_general_create_needs_master_resume_md_but_not_the_pdf(root):
    (root / links.master_resume_dir(root) / "resume.pdf").unlink()
    token, findings = links.create_link(root, None, "LinkedIn profile", None, TODAY)
    assert token and findings == []
    (root / links.master_resume_dir(root) / "resume.md").unlink()
    token, findings = links.create_link(root, None, "Meetup", None, TODAY)
    assert token is None and any("prerequisite: " in f and "resume.md missing" in f for f in findings)


def test_pdf_pairs_refuses_two_pdfs_naming_the_alias_not_the_token(root):
    token, _ = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    (root / JOB_DIR / "Jordan-Example-Resume-AcmeAI-v2.pdf").write_bytes(b"%PDF-1.4\n")
    with pytest.raises(store.TrackerError) as info:
        links.pdf_pairs(root, links.load_links(root))
    assert "link 'Acme AI'" in str(info.value) and "found 2" in str(info.value)
    assert token not in str(info.value)


def test_pdf_key_is_sha256_hex_of_the_token():
    assert links.pdf_key(VALID_TOKEN) == VALID_KEY
    assert VALID_TOKEN not in links.pdf_key(VALID_TOKEN)


def test_pdf_pairs_lists_active_links_with_absolute_paths(root):
    company, _ = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    general, _ = links.create_link(root, None, "LinkedIn profile", None, TODAY)
    revoked, _ = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    links.revoke_link(root, revoked, TODAY)
    pairs = links.pdf_pairs(root, links.load_links(root))
    assert pairs == [
        (links.pdf_key(company), (root / JOB_DIR / "Jordan-Example-Resume-AcmeAI.pdf").resolve()),
        (links.pdf_key(general), (root / links.master_resume_dir(root) / "resume.pdf").resolve()),
    ]
    assert all(p.is_absolute() for _, p in pairs)


def test_pdf_pairs_raises_when_a_pdf_went_missing(root):
    token, _ = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    (root / JOB_DIR / "Jordan-Example-Resume-AcmeAI.pdf").unlink()
    with pytest.raises(store.TrackerError, match="link 'Acme AI'.*expected exactly one") as info:
        links.pdf_pairs(root, links.load_links(root))
    assert token not in str(info.value)
    general, _ = links.create_link(root, None, "LinkedIn profile", None, TODAY)
    (root / links.master_resume_dir(root) / "resume.pdf").unlink()
    links.revoke_link(root, token, TODAY)
    with pytest.raises(store.TrackerError, match="link 'LinkedIn profile'.*resume.pdf missing") as info:
        links.pdf_pairs(root, links.load_links(root))
    assert general not in str(info.value)


def test_pdf_pairs_skips_a_revoked_link_whose_pdf_is_gone(root):
    token, _ = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    links.revoke_link(root, token, TODAY)
    (root / JOB_DIR / "Jordan-Example-Resume-AcmeAI.pdf").unlink()
    assert links.pdf_pairs(root, links.load_links(root)) == []


def test_cli_link_pdfs(root, capsys):
    assert cli.main(["--root", str(root), "link", "pdfs"]) == 0
    assert capsys.readouterr().out == ""
    token, _ = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    assert cli.main(["--root", str(root), "link", "pdfs"]) == 0
    key, path = capsys.readouterr().out.strip().split("\t")
    assert len(key) == 64 and path.endswith("Jordan-Example-Resume-AcmeAI.pdf")
    (root / JOB_DIR / "Jordan-Example-Resume-AcmeAI.pdf").unlink()
    assert cli.main(["--root", str(root), "link", "pdfs"]) == 2
    err = capsys.readouterr().err
    assert "link 'Acme AI'" in err and "expected exactly one" in err and token not in err


def test_validate_flags_active_link_whose_folder_lost_a_file(root):
    token, _ = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    (root / JOB_DIR / "cover.md").unlink()
    assert any("cover.md missing" in e for e in links.validate_links(root))
    links.revoke_link(root, token, TODAY)
    assert links.validate_links(root) == []


def test_validate_reports_a_missing_or_duplicated_pdf_for_active_links_only(root):
    token, _ = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    (root / JOB_DIR / "Jordan-Example-Resume-AcmeAI-v2.pdf").write_bytes(b"%PDF-1.4\n")
    errors = links.validate_links(root)
    assert any("expected exactly one Jordan-Example-Resume-*.pdf, found 2" in e for e in errors)
    (root / JOB_DIR / "Jordan-Example-Resume-AcmeAI-v2.pdf").unlink()
    (root / JOB_DIR / "Jordan-Example-Resume-AcmeAI.pdf").unlink()
    errors = links.validate_links(root)
    assert any("found 0" in e for e in errors) and all(token not in e for e in errors)
    links.revoke_link(root, token, TODAY)
    assert links.validate_links(root) == []


def _write_entries(root, entries):
    import yaml

    (root / "tracker").mkdir(exist_ok=True)
    (root / "tracker" / "links.yaml").write_text(yaml.safe_dump({"links": entries}, sort_keys=False), encoding="utf-8")


def _entry(token, **over):
    return {"token": token, "kind": "company", "job": JOB, "alias": "Acme AI", "intro": "x", "created": date(2026, 10, 1), "revoked": None, **over}


OLD = "o" * 22
NEW = "n" * 22


def test_active_company_tokens_picks_the_newest_active_company_link(root):
    _write_entries(root, [
        _entry(NEW, created=date(2026, 10, 9)),
        _entry(OLD, created=date(2026, 10, 2)),
        _entry("r" * 22, created=date(2026, 10, 12), revoked=date(2026, 10, 13)),
        _entry("g" * 22, kind="general", job=None, created=date(2026, 10, 14)),
    ])
    assert links.active_company_tokens(root) == {JOB: NEW}


def test_active_company_tokens_skips_malformed_tokens(root):
    _write_entries(root, [_entry("short"), _entry("has space in it, not ok!!"), _entry(None)])
    assert links.active_company_tokens(root) == {}


def test_active_company_tokens_is_empty_without_links_yaml(root):
    assert links.active_company_tokens(root) == {}


def test_all_tokens_includes_revoked_and_general(root):
    _write_entries(root, [_entry(OLD, revoked=date(2026, 10, 3)), _entry("g" * 22, kind="general", job=None)])
    assert links.all_tokens(root) == {OLD, "g" * 22}


def test_site_url_is_https_without_userinfo():
    assert SITE.startswith("https://") and "@" not in SITE


@pytest.mark.parametrize("module", ["export", "localdata", "links", "linktokens", "replay", "blocks", "guard", "store"])
def test_every_module_imports_first_in_a_fresh_interpreter(module):
    """A circular import hides behind the CLI and the tests, which import cli first; a fresh -I interpreter does not."""
    import subprocess
    import sys

    result = subprocess.run([sys.executable, "-I", "-c", f"import jobfinder.{module}"], capture_output=True, text=True, cwd=Path(__file__).parent.parent)
    assert result.returncode == 0, result.stderr[-600:]


def test_all_tokens_ignores_a_malformed_token(root):
    _write_entries(root, [_entry("applied"), _entry(OLD)])
    assert links.all_tokens(root) == {OLD}


def test_a_yaml_parse_error_in_links_yaml_raises_a_fixed_message_without_the_text(root):
    secret = "Q" * 22
    (root / "tracker").mkdir(exist_ok=True)
    (root / "tracker" / "links.yaml").write_text(f"links:\n- token: {secret}\n  alias: [unclosed {secret}\n", encoding="utf-8")
    with pytest.raises(store.TrackerError) as raised:
        links.load_links(root)
    message = str(raised.value)
    assert secret not in message and "not valid YAML" in message
    assert "jf validate" not in message  # validate is the command that raises it: the advice would loop
    assert re.search(r"line \d+, column \d+", message)
    assert "unclosed" not in message  # a location only, never a source snippet


def test_validate_reports_a_malformed_links_yaml_as_a_finding(root, capsys):
    secret = "Q" * 22
    (root / "tracker").mkdir(exist_ok=True)
    (root / "tracker" / "links.yaml").write_text(f"links:\n- token: {secret}\n  alias: [unclosed {secret}\n", encoding="utf-8")
    code = cli.main(["--root", str(root), "validate"])
    out = capsys.readouterr()
    assert code == 1  # a finding, not the exit 2 of a tool error
    assert "tracker/links.yaml is not valid YAML" in out.out and re.search(r"line \d+, column \d+", out.out)
    assert secret not in out.out + out.err and "unclosed" not in out.out + out.err
    assert "Traceback" not in out.err


COVER = "Jordan-Example-Cover-Letter-AcmeAI.pdf"


def test_cover_pdf_key_is_its_own_hash_and_never_the_token():
    key = links.cover_pdf_key(VALID_TOKEN)
    assert len(key) == 64 and key != links.pdf_key(VALID_TOKEN) and VALID_TOKEN not in key


def test_pdf_pairs_adds_the_cover_pdf_after_the_resume_when_the_job_has_one(root):
    token, _ = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    (root / JOB_DIR / COVER).write_bytes(b"%PDF-1.4\n")
    assert links.pdf_pairs(root, links.load_links(root)) == [
        (links.pdf_key(token), (root / JOB_DIR / "Jordan-Example-Resume-AcmeAI.pdf").resolve()),
        (links.cover_pdf_key(token), (root / JOB_DIR / COVER).resolve()),
    ]


def test_pdf_pairs_refuses_two_cover_pdfs_naming_the_alias_not_the_token(root):
    token, _ = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    (root / JOB_DIR / COVER).write_bytes(b"%PDF-1.4\n")
    (root / JOB_DIR / "Jordan-Example-Cover-Letter-AcmeAI-v2.pdf").write_bytes(b"%PDF-1.4\n")
    with pytest.raises(store.TrackerError) as info:
        links.pdf_pairs(root, links.load_links(root))
    assert "link 'Acme AI'" in str(info.value) and "cover" in str(info.value).lower() and token not in str(info.value)
