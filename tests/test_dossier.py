import json
import shutil
import sqlite3
from datetime import date
from pathlib import Path

import pytest
import yaml

from jobfinder import case, cli, dossier, links, model, replay, store
from tests import owner_data

FIXTURE = Path(__file__).parent / "fixtures" / "site_tracker"
JOB = "2026-10-01-acme-ai-vp-engineering"
TODAY = date(2026, 10, 13)
INTRO = "Acme AI builds agents for enterprises. This is how I run one with guardrails: a team grown from zero to 12."
MIGRATIONS = Path(__file__).parent.parent / "site" / "migrations"
COLUMNS = ("token", "kind", "company", "role", "applied_month", "why", "fit_json", "timeline_json", "resume_json", "cover_json", "pdf_key", "show_system", "cover_pdf_key", "highlights_json")
STALE = "s" * 22


@pytest.fixture
def root(tmp_path):
    shutil.copytree(FIXTURE, tmp_path / "t")
    return tmp_path / "t"


def _meta(**over):
    meta = {"sources": ["ats"], "found": date(2026, 10, 1), "applied_on": date(2026, 10, 3), "score_band": "pursue"}
    meta.update(over)
    return meta


def _db():
    db = sqlite3.connect(":memory:")
    db.execute("PRAGMA foreign_keys = ON")  # D1 enforces foreign keys; Python's sqlite3 does not by default
    for name in ("0001_init.sql", "0002_dossiers.sql", "0003_show_system.sql", "0005_cover_pdf.sql", "0006_highlights.sql"):
        db.executescript((MIGRATIONS / name).read_text(encoding="utf-8"))
    return db


def _sync(root, db):
    entries = links.load_links(root)
    db.executescript(links.to_sql(entries, dossiers=dossier.rows_for(root, entries)))


def test_timeline_job_board_applied():
    assert dossier.timeline(_meta(), 3, "Jordan") == [
        {"text": "Found on a public job board", "date": "2026-10-01"},
        {"text": "Scored against the rubric: pursue", "date": None},
        {"text": "Drafted from the fact sheet, 3 traced claims", "date": None},
        {"text": "Guard and second reviewer passed", "date": None},
        {"text": "Reviewed and submitted by Jordan", "date": "2026-10-03"},
    ]


def test_timeline_alert_email_and_not_applied():
    rows = dossier.timeline(_meta(sources=["linkedin-alert"], applied_on=None), 7, "Jordan")
    assert rows[0] == {"text": "Found via an alert email", "date": "2026-10-01"}
    assert len(rows) == 4 and rows[2]["text"].endswith("7 traced claims")


FOUND_LINES = {
    "ats": "Found on a public job board",
    "linkedin-alert": "Found via an alert email",
    "referral": "Came through a referral",
    "recruiter-email": "Came through a recruiter",
    "linkedin-browse": "Found by the search agent",
    "manual": "Found by the search agent",
    "web-search": "Found by the search agent",
}


def test_found_lines_cover_every_model_source():
    assert set(FOUND_LINES) == set(model.SOURCES)


@pytest.mark.parametrize("source", sorted(FOUND_LINES))
def test_found_line_matches_the_source(source):
    assert dossier.timeline(_meta(sources=[source]), 1, "Jordan")[0]["text"] == FOUND_LINES[source]


@pytest.mark.parametrize("sources,line", [
    (["linkedin-alert", "ats"], "Found on a public job board"),
    (["ats", "referral"], "Came through a referral"),
    (["linkedin-alert", "recruiter-email"], "Came through a recruiter"),
    (["linkedin-browse", "ats"], "Found on a public job board"),
    ([], "Found by the search agent"),
])
def test_found_line_for_several_sources_follows_the_priority(sources, line):
    assert dossier.timeline(_meta(sources=sources), 1, "Jordan")[0]["text"] == line


def test_month_label():
    assert dossier.month_label(date(2026, 10, 3)) == "Oct 2026"


def test_build_company_row(root):
    token, _ = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    row = dossier.build_row(root, links.load_links(root)[0])
    assert tuple(row) == COLUMNS
    assert row["token"] == token and row["kind"] == "company" and row["pdf_key"] == links.pdf_key(token)
    assert row["company"] == "Acme AI" and row["role"] == "VP Engineering" and row["applied_month"] == "Oct 2026"
    assert row["why"] == "Acme builds agents for enterprises. This page shows how one is run with guardrails."
    assert json.loads(row["fit_json"]) == [
        {"need": "Grow a platform team from a small core", "evidence": "Built a team from zero to 12"},
        {"need": "Ship tools instead of buying them", "evidence": "Replaced bought software with in-house tools"},
        {"need": "Put AI tooling in front of many engineers", "evidence": "Harness used by 300+ people"},
    ]
    assert json.loads(row["timeline_json"])[2]["text"] == "Drafted from the fact sheet, 3 traced claims"
    resume = json.loads(row["resume_json"])
    assert resume[1]["text"] == "fixture@example.com · example.com · linkedin.com/in/jordan-example"
    assert json.loads(row["cover_json"])[0] == {"t": "p", "text": "Dear Acme AI team,"}
    assert "source" not in row["fit_json"] and "Springfield" not in row["resume_json"]
    assert resume[5]["text"] == "2023 – present"


def test_company_row_shows_the_system_by_default(root):
    links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    assert dossier.build_row(root, links.load_links(root)[0])["show_system"] == 1


@owner_data.requires_site
def test_company_row_hides_the_system_when_the_case_says_so(root):
    links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    path = store.jobs_dir(root) / JOB / "case.yaml"
    path.write_text(path.read_text(encoding="utf-8") + "show_system: false\n", encoding="utf-8")
    db = _db()
    _sync(root, db)
    assert db.execute("SELECT show_system FROM dossiers").fetchone() == (0,)


def test_build_general_row(root):
    token, _ = links.create_link(root, None, "LinkedIn profile", None, TODAY)
    row = dossier.build_row(root, links.load_links(root)[0])
    assert row["kind"] == "general" and row["applied_month"] == "Oct 2026"
    assert all(row[k] is None for k in ("company", "role", "why", "fit_json", "timeline_json", "cover_json"))
    assert json.loads(row["resume_json"])[1]["text"] == "fixture@example.com · example.com"
    assert row["pdf_key"] == links.pdf_key(token)


def test_build_row_fails_loudly_when_the_folder_is_incomplete(root):
    links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    (root / "tracker" / "jobs" / JOB / "case.yaml").unlink()
    with pytest.raises(store.TrackerError, match="case.yaml missing"):
        dossier.build_row(root, links.load_links(root)[0])


def test_rows_for_skips_revoked(root):
    keep, _ = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    gone, _ = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    links.revoke_link(root, gone, TODAY)
    assert [r["token"] for r in dossier.rows_for(root, links.load_links(root))] == [keep]


def test_to_sql_statement_order(root):
    links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    entries = links.load_links(root)
    lines = links.to_sql(entries, dossiers=dossier.rows_for(root, entries)).splitlines()
    token = entries[0]["token"]
    assert lines[0] == f"DELETE FROM dossiers WHERE token NOT IN ('{token}');"
    assert lines[1].startswith("DELETE FROM links WHERE token NOT IN")
    assert lines[2].startswith("INSERT INTO links")
    assert lines[3].startswith("INSERT INTO dossiers (token, kind, company, role, applied_month, why, fit_json, timeline_json, resume_json, cover_json, pdf_key, show_system, cover_pdf_key, highlights_json) VALUES")
    assert "ON CONFLICT(token) DO UPDATE SET kind = excluded.kind" in lines[3]
    assert lines[4].startswith("DELETE FROM opens WHERE token NOT IN") and len(lines) == 5


def test_to_sql_refuses_a_statement_over_100kb():
    entry = {"token": "t" * 22, "alias": "A", "intro": "x", "created": TODAY, "revoked": None}
    row = {c: None for c in COLUMNS} | {"token": "t" * 22, "kind": "company", "resume_json": "[]", "pdf_key": "k", "why": "w" * 100_001}
    with pytest.raises(store.TrackerError, match="over 100000 bytes"):
        links.to_sql([entry], dossiers=[row])


@owner_data.requires_site
def test_sync_runs_on_sqlite_with_foreign_keys_and_prunes_stale_rows(root):
    db = _db()
    db.execute("INSERT INTO links (token, alias, intro, revoked) VALUES (?, 'Stale', 'x', NULL)", (STALE,))
    db.execute("INSERT INTO dossiers (token, kind, resume_json, pdf_key) VALUES (?, 'general', '[]', 'k')", (STALE,))
    db.execute("INSERT INTO opens (token, ts, class) VALUES (?, '2026-10-01T00:00:00Z', 'human')", (STALE,))
    company, _ = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    general, _ = links.create_link(root, None, "LinkedIn profile", None, TODAY)
    _sync(root, db)
    _sync(root, db)  # idempotent
    assert db.execute("SELECT COUNT(*) FROM links").fetchone()[0] == 2
    assert db.execute("SELECT COUNT(*) FROM opens").fetchone()[0] == 0
    assert dict(db.execute("SELECT token, kind FROM dossiers").fetchall()) == {company: "company", general: "general"}
    db.execute("INSERT INTO opens (token, ts, class) VALUES (?, '2026-10-02T00:00:00Z', 'human')", (company,))
    assert db.execute("SELECT event FROM opens").fetchone() == ("open",)


@owner_data.requires_site
def test_sync_keeps_revocation_sticky_and_drops_the_revoked_dossier(root):
    db = _db()
    token, _ = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    _sync(root, db)
    db.execute("UPDATE links SET revoked = '2026-10-12' WHERE token = ?", (token,))
    _sync(root, db)
    assert db.execute("SELECT revoked FROM links").fetchone() == ("2026-10-12",)
    links.revoke_link(root, token, TODAY)
    _sync(root, db)
    assert db.execute("SELECT COUNT(*) FROM dossiers").fetchone()[0] == 0
    assert db.execute("SELECT COUNT(*) FROM links").fetchone()[0] == 1


def test_cli_link_sql_emits_dossiers(root, capsys):
    links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    assert cli.main(["--root", str(root), "link", "sql"]) == 0
    out = capsys.readouterr().out
    assert out.startswith("DELETE FROM dossiers WHERE token NOT IN") and "INSERT INTO dossiers" in out


def test_cli_link_sql_fails_when_a_folder_is_incomplete(root, capsys):
    links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    (root / "tracker" / "jobs" / JOB / "cover.md").unlink()
    assert cli.main(["--root", str(root), "link", "sql"]) == 2
    assert "cover.md missing" in capsys.readouterr().err


@owner_data.requires_site
def test_prune_order_dossiers_before_links_under_foreign_keys(root):
    db = _db()
    token, _ = links.create_link(root, None, "LinkedIn profile", None, TODAY)
    _sync(root, db)
    # the reverse order is rejected by D1/SQLite: a dossier still references the link
    with pytest.raises(sqlite3.IntegrityError):
        db.execute("DELETE FROM links WHERE token = ?", (token,))
    db.executescript("DELETE FROM dossiers;\nDELETE FROM links;\nDELETE FROM opens;\n")
    assert db.execute("SELECT COUNT(*) FROM links").fetchone()[0] == 0


def test_lost_twin_after_link_creation_fails_sql_without_partial_output(root, capsys):
    links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    (root / "tracker" / "jobs" / JOB / "resume.md").unlink()
    assert cli.main(["--root", str(root), "link", "sql"]) == 2
    captured = capsys.readouterr()
    assert captured.out == "" and "resume.md missing" in captured.err


def test_lost_case_yaml_fails_sql_without_partial_output(root, capsys):
    links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    (root / "tracker" / "jobs" / JOB / "case.yaml").unlink()
    assert cli.main(["--root", str(root), "link", "sql"]) == 2
    captured = capsys.readouterr()
    assert captured.out == "" and "case.yaml missing" in captured.err


def test_identity_line_without_a_city_shape_raises(root):
    links.create_link(root, None, "LinkedIn profile", None, TODAY)
    sheet = root / "profile" / "fact-sheet.md"
    sheet.write_text(sheet.read_text(encoding="utf-8").replace("Springfield, IL", "Springfield Illinois"), encoding="utf-8")
    with pytest.raises(store.TrackerError, match="city"):
        dossier.build_row(root, links.load_links(root)[0])


def test_city_spelled_oddly_survives_strip_and_raises_naming_the_alias(root):
    links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    resume = root / "tracker" / "jobs" / JOB / "resume.md"
    resume.write_text(resume.read_text(encoding="utf-8") + "\n## Based in SPRINGFIELD IL\n", encoding="utf-8")
    with pytest.raises(store.TrackerError, match="Acme AI") as err:
        dossier.build_row(root, links.load_links(root)[0])
    assert "Springfield, IL" not in str(err.value)



def _claims_file(tmp_path, rows):
    path = tmp_path / "claims.md"
    path.write_text("| Claim | Evidence |\n|---|---|\n" + "\n".join(f"| {c} | {e} |" for c, e in rows) + "\n", encoding="utf-8")
    return path


SHEET = "Harness used by 300+ people.\nBuilt a team from zero to 12.\n"


def test_traced_claims_keeps_exact_quotes(tmp_path):
    path = _claims_file(tmp_path, [("Team", '"Built a team from zero to 12"')])
    assert [r["claim"] for r in replay.traced_claims(path, SHEET)] == ["Team"]


def test_traced_claims_drops_a_partial_number_match(tmp_path):
    path = _claims_file(tmp_path, [("Scale", '"Harness used by 30"'), ("Team", '"Built a team from zero to 12"')])
    assert [r["claim"] for r in replay.traced_claims(path, SHEET)] == ["Team"]


def test_traced_claims_drops_a_mixed_traced_and_untraced_row(tmp_path):
    path = _claims_file(tmp_path, [("Mixed", '"Built a team from zero to 12" and "Led 900 engineers"')])
    assert replay.traced_claims(path, SHEET) == []


def test_traced_claims_drops_a_curly_quote_only_row(tmp_path):
    path = _claims_file(tmp_path, [("Curly", "“Built a team from zero to 12”")])
    assert replay.traced_claims(path, SHEET) == []


def test_traced_claims_missing_file_raises(tmp_path):
    with pytest.raises(replay.ReplayError):
        replay.traced_claims(tmp_path / "claims.md", SHEET)


def test_timeline_count_reflects_the_dropped_row(root):
    links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    claims = root / "tracker" / "jobs" / JOB / "claims.md"
    claims.write_text(claims.read_text(encoding="utf-8") + "| Bogus | \"Harness used by 50\" |\n", encoding="utf-8")
    row = dossier.build_row(root, links.load_links(root)[0])
    assert json.loads(row["timeline_json"])[2]["text"] == "Drafted from the fact sheet, 3 traced claims"


def test_resume_block_with_an_untraced_dollar_figure_raises_without_echoing_it(root):
    links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    resume = root / "tracker" / "jobs" / JOB / "resume.md"
    resume.write_text(resume.read_text(encoding="utf-8") + "\n- Saved $9,876,543 last year\n", encoding="utf-8")
    token = links.load_links(root)[0]["token"]
    with pytest.raises(store.TrackerError, match="Acme AI") as err:
        dossier.build_row(root, links.load_links(root)[0])
    assert "dollar amount" in str(err.value) and "9,876,543" not in str(err.value) and token not in str(err.value)


def test_cli_validate_is_clean_with_active_company_and_general_links(root, capsys):
    links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    links.create_link(root, None, "Recruiters", None, TODAY)
    (root / "profile" / "private-comp.md").write_text("synthetic\n", encoding="utf-8")  # present, as on the owner's machine
    assert cli.main(["--root", str(root), "history", "backfill"]) == 0  # the fixture jobs predate the history
    capsys.readouterr()
    assert cli.main(["--root", str(root), "validate"]) == 0
    assert capsys.readouterr().out.strip().endswith("0 problem(s), 0 warning(s)")


def test_cli_validate_dry_runs_the_dossier_and_names_the_alias_never_the_token(root, capsys):
    token, _ = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    resume = root / "tracker" / "jobs" / JOB / "resume.md"
    resume.write_text(resume.read_text(encoding="utf-8") + "\n- Saved $9,876,543 last year\n", encoding="utf-8")
    assert cli.main(["--root", str(root), "validate"]) == 1
    out = capsys.readouterr().out
    assert "tracker/links.yaml[0]: dossier for 'Acme AI':" in out and "dollar amount" in out
    assert token not in out and "9,876,543" not in out


def test_cli_validate_reports_a_city_surviving_in_a_twin(root, capsys):
    links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    revoked, _ = links.create_link(root, JOB, "Old Acme", INTRO, TODAY)
    links.revoke_link(root, revoked, TODAY)
    resume = root / "tracker" / "jobs" / JOB / "resume.md"
    resume.write_text(resume.read_text(encoding="utf-8") + "\n## Based in SPRINGFIELD IL\n", encoding="utf-8")
    assert cli.main(["--root", str(root), "validate"]) == 1
    out = capsys.readouterr().out
    assert "tracker/links.yaml[0]: dossier for 'Acme AI':" in out and "the city survives" in out
    assert "links.yaml[1]" not in out and "springfield" not in out.lower()  # a revoked link is never built


def test_general_master_resume_is_guarded_too(root):
    links.create_link(root, None, "LinkedIn profile", None, TODAY)
    resume = root / links.master_resume_dir(root) / "resume.md"
    resume.write_text(resume.read_text(encoding="utf-8") + "\n- Saved $9,876,543 last year\n", encoding="utf-8")
    with pytest.raises(store.TrackerError, match="LinkedIn profile"):
        dossier.build_row(root, links.load_links(root)[0])


def test_score_line_shows_only_the_pursue_band():
    assert dossier.timeline(_meta(score_band="pursue"), 1, "Jordan")[1]["text"] == "Scored against the rubric: pursue"
    for band in ("review", "skip", None):
        assert dossier.timeline(_meta(score_band=band), 1, "Jordan")[1]["text"] == "Scored against the rubric"


@owner_data.requires_site
def test_company_row_carries_a_cover_pdf_key_only_when_the_folder_has_a_cover_pdf(root):
    token, _ = links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    assert dossier.build_row(root, links.load_links(root)[0])["cover_pdf_key"] is None
    (store.jobs_dir(root) / JOB / "Jordan-Example-Cover-Letter-AcmeAI.pdf").write_bytes(b"%PDF-1.4\n")
    assert dossier.build_row(root, links.load_links(root)[0])["cover_pdf_key"] == links.cover_pdf_key(token)
    db = _db()
    _sync(root, db)
    assert db.execute("SELECT cover_pdf_key FROM dossiers").fetchone() == (links.cover_pdf_key(token),)


def test_general_row_has_no_cover_pdf_key(root):
    links.create_link(root, None, "LinkedIn profile", None, TODAY)
    assert dossier.build_row(root, links.load_links(root)[0])["cover_pdf_key"] is None


BULLETS = ["Built the team from zero to 12 (Vandelay)", "AI harness used by 300+ people (Vandelay, Initech)"]


def _add_highlights(root, bullets):
    path = store.jobs_dir(root) / JOB / "resume.md"
    section = "## Highlights for VP Engineering\n\n" + "\n".join(f"- {b}" for b in bullets) + "\n\n"
    path.write_text(path.read_text(encoding="utf-8").replace("## Experience", section + "## Experience", 1), encoding="utf-8")


def test_company_row_carries_the_highlights_bullets_of_the_resume(root):
    links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    _add_highlights(root, BULLETS)
    row = dossier.build_row(root, links.load_links(root)[0])
    assert json.loads(row["highlights_json"]) == BULLETS


def test_a_wrapped_highlights_bullet_keeps_its_employer_tag_in_the_row(root):
    links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    path = store.jobs_dir(root) / JOB / "resume.md"
    section = "## Highlights for VP Engineering\n\n- Cut release cycle time by 40%\n  across three plants (Vandelay)\n\n"
    path.write_text(path.read_text(encoding="utf-8").replace("## Experience", section + "## Experience", 1), encoding="utf-8")
    row = dossier.build_row(root, links.load_links(root)[0])
    assert json.loads(row["highlights_json"]) == ["Cut release cycle time by 40% across three plants (Vandelay)"]


def test_company_row_without_a_highlights_heading_has_no_highlights(root):
    links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    assert dossier.build_row(root, links.load_links(root)[0])["highlights_json"] is None


def test_general_row_has_no_highlights(root):
    links.create_link(root, None, "LinkedIn profile", None, TODAY)
    assert dossier.build_row(root, links.load_links(root)[0])["highlights_json"] is None


def test_a_highlights_bullet_with_the_city_spelled_oddly_fails_naming_the_alias(root):
    links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    _add_highlights(root, ["Ran the SPRINGFIELD IL site (Vandelay)"])
    with pytest.raises(store.TrackerError, match="Acme AI") as err:
        dossier.build_row(root, links.load_links(root)[0])
    assert "Springfield" not in str(err.value) and "SPRINGFIELD" not in str(err.value)


def test_a_highlights_bullet_with_a_confidential_term_fails_the_guard_by_kind(root):
    links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    (root / "profile" / "confidential-terms.txt").write_text("zebrawidget\n", encoding="utf-8")
    _add_highlights(root, ["Shipped zebrawidget to every team (Vandelay)"])
    with pytest.raises(store.TrackerError, match="Acme AI") as err:
        dossier.build_row(root, links.load_links(root)[0])
    assert "confidential term" in str(err.value) and "zebrawidget" not in str(err.value)


def test_highlights_reach_the_database_built_from_the_migrations(root):
    links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    _add_highlights(root, BULLETS)
    db = _db()
    _sync(root, db)
    (stored,) = db.execute("SELECT highlights_json FROM dossiers").fetchone()
    assert json.loads(stored) == BULLETS


CASE_HL = [
    "Grew a team from zero to 12 (Vandelay)",
    "Swapped bought software for in-house tools (Vandelay)",
    "AI harness used by 300+ people (Vandelay)",
    "Saved $2M+ with in-house tools (Vandelay)",
]
CASE_HL_SOURCES = ["started from nothing → built team to 12", "replacing bought software with in-house tools",
                   "now used by 300+ people", "$2M+ from replacing bought software"]


def _case_highlights(root, texts):
    path = store.jobs_dir(root) / JOB / "case.yaml"
    items = [{"text": t, "source": s} for t, s in zip(texts, CASE_HL_SOURCES * 2)]
    path.write_text(path.read_text(encoding="utf-8") + yaml.safe_dump({"highlights": items}, allow_unicode=True), encoding="utf-8")


def test_case_yaml_highlights_win_over_the_resume_parse(root):
    links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    _add_highlights(root, BULLETS)
    _case_highlights(root, CASE_HL)
    row = dossier.build_row(root, links.load_links(root)[0])
    assert json.loads(row["highlights_json"]) == CASE_HL


def test_case_yaml_highlights_apply_with_no_highlights_heading_in_the_resume(root):
    links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    _case_highlights(root, CASE_HL)
    assert json.loads(dossier.build_row(root, links.load_links(root)[0])["highlights_json"]) == CASE_HL


def _content(root, texts):
    """`company_content` on case data holding these highlight texts (no validation first: the strip and the guard are the dossier's own backstops)."""
    job_dir = store.jobs_dir(root) / JOB
    data = {**case.load_case(job_dir), "highlights": [{"text": t, "source": "x"} for t in texts]}
    meta = store.read_job(job_dir).meta
    return dossier.company_content(root, job_dir, meta, {"alias": "Acme AI"}, data, (job_dir / "resume.md").read_text(encoding="utf-8"),
                                   (job_dir / "cover.md").read_text(encoding="utf-8"), TODAY)


def test_a_case_yaml_highlight_has_the_city_stripped(root):
    texts = json.loads(_content(root, ["Ran a Springfield (US) site of 12 (Vandelay)", *CASE_HL[1:]])["highlights_json"])
    assert "springfield" not in texts[0].lower() and texts[0].endswith("(Vandelay)")


def test_a_case_yaml_highlight_with_the_city_spelled_oddly_fails_naming_the_alias(root):
    with pytest.raises(store.TrackerError, match="Acme AI") as err:
        _content(root, ["Ran the SPRINGFIELD IL site (Vandelay)", *CASE_HL[1:]])
    assert "SPRINGFIELD" not in str(err.value)


def test_a_case_yaml_highlight_still_runs_the_outbound_guard(root):
    (root / "profile" / "confidential-terms.txt").write_text("zebrawidget\n", encoding="utf-8")
    with pytest.raises(store.TrackerError, match="Acme AI") as err:
        _content(root, ["Shipped zebrawidget to every team (Vandelay)", *CASE_HL[1:]])
    assert "confidential term" in str(err.value) and "zebrawidget" not in str(err.value)


def test_a_bad_case_yaml_highlight_stops_the_dossier_at_validation(root):
    links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    _case_highlights(root, ["Built a team from zero to 12", *CASE_HL[1:]])
    with pytest.raises(store.TrackerError, match="highlights\\[0\\].text must end with"):
        dossier.build_row(root, links.load_links(root)[0])


def test_case_yaml_highlights_reach_the_database(root):
    links.create_link(root, JOB, "Acme AI", INTRO, TODAY)
    _case_highlights(root, CASE_HL)
    db = _db()
    _sync(root, db)
    (stored,) = db.execute("SELECT highlights_json FROM dossiers").fetchone()
    assert json.loads(stored) == CASE_HL


def test_the_highlights_migration_adds_a_nullable_column():
    db = _db()
    columns = {row[1]: row[3] for row in db.execute("PRAGMA table_info(dossiers)")}
    assert columns["highlights_json"] == 0  # notnull flag: nullable
