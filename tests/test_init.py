"""`jf init` and the example workspace (fictional person; no owner identity may leak into it)."""
import re
from pathlib import Path

import pytest
import yaml

from jobfinder import cli, frontmatter, guard, init_workspace, store
from tests import owner_data

TAILORED = "2026-10-12-acme-ai-vp-engineering"
APPLIED = "2026-10-08-brightline-director-platform"
SCORED = "2026-10-14-northwind-head-of-engineering"


def run(root, *args):
    return cli.main(["--root", str(root), *args])


@pytest.fixture
def ws(tmp_path):
    dest = tmp_path / "ws"
    init_workspace.scaffold(dest)
    return dest


def test_scaffold_creates_valid_workspace(ws, tmp_path, capsys):
    assert run(ws, "validate") == 0, capsys.readouterr().out
    assert run(ws, "bank", "check") == 0
    assert run(ws, "index") == 0
    assert run(ws, "export", "--out", str(tmp_path / "out")) == 0


def test_export_never_carries_the_example_bank_salary(ws, tmp_path):
    out = tmp_path / "out"
    assert run(ws, "export", "--out", str(out)) == 0
    entries = yaml.safe_load((ws / "profile" / "answer-bank.yaml").read_text(encoding="utf-8"))["entries"]
    comp = next(e for e in entries if e.get("comp") is True)
    assert comp["value"] is None  # the tracked bank holds no comp value
    bank_value = yaml.safe_load((ws / "private-answers.example.yaml").read_text(encoding="utf-8"))[comp["key"]]
    assert bank_value == "100000"
    files = [p for p in out.rglob("*") if p.is_file()]
    assert files and not [p.name for p in files if bank_value in p.read_text(encoding="utf-8")]


def test_scaffold_without_the_private_file_validates_with_one_warning(ws, monkeypatch, tmp_path, capsys):
    monkeypatch.delenv("CI", raising=False)
    monkeypatch.setenv("JF_PRIVATE_ANSWERS", str(tmp_path / "absent.yaml"))
    assert run(ws, "validate") == 0
    out = capsys.readouterr().out
    warnings = [line for line in out.splitlines() if line.startswith("warning:") and "absent.yaml" in line]
    assert len(warnings) == 1 and "salary-expectation" in warnings[0] and "0 problem(s)" in out


def test_scaffold_validates_clean_with_the_example_private_file(ws, monkeypatch, capsys):
    monkeypatch.delenv("CI", raising=False)
    monkeypatch.setenv("JF_PRIVATE_ANSWERS", str(ws / "private-answers.example.yaml"))
    assert run(ws, "validate") == 0
    out = capsys.readouterr().out
    assert "0 problem(s)" in out and "private-answers.example.yaml" not in out and "features that check the figure" not in out


def test_scaffold_returns_created_files(tmp_path):
    created = init_workspace.scaffold(tmp_path / "ws")
    assert created and all(path.is_file() for path in created)
    assert (tmp_path / "ws" / "tracker" / "state.json") in created


def test_scaffold_refuses_non_empty_dir(tmp_path):
    dest = tmp_path / "ws"
    dest.mkdir()
    (dest / "keep.txt").write_text("mine", encoding="utf-8")
    with pytest.raises(store.TrackerError):
        init_workspace.scaffold(dest)
    assert (dest / "keep.txt").read_text(encoding="utf-8") == "mine"


def test_scaffold_accepts_existing_empty_dir(tmp_path):
    dest = tmp_path / "ws"
    dest.mkdir()
    assert init_workspace.scaffold(dest)


def _owner_identity():
    """The owner's name, stem, handle and site host (profile/owner.yaml) and the employer's words (profile/employer.json), read from
    the owner's own files so this test names none of them; None in a template copy, which has neither."""
    from tests import owner_scan, test_employer_scan, test_engine_owner_free

    terms = []
    if test_engine_owner_free.OWNER_FILE.is_file():
        terms += test_engine_owner_free.owner_terms()
    if test_employer_scan.EMPLOYER_FILE.is_file():
        terms += test_employer_scan.employer_terms()
    return owner_scan.word_pattern(terms)


@owner_data.private_repo_only  # a copy's own profile/owner.yaml is the person's, never an owner term
def test_example_workspace_has_no_owner_identity():
    owner_identity = _owner_identity()
    if owner_identity is None:
        pytest.skip("no owner files here (a template copy): nothing to look for")
    hits = []
    for path in sorted(init_workspace.EXAMPLE_DIR.rglob("*")):
        if not path.is_file():
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue  # binary (PDF)
        hits += [f"{path.relative_to(init_workspace.EXAMPLE_DIR)}: {m.group(0)}" for m in owner_identity.finditer(text)]
    assert hits == []


def test_demo_documents_carry_the_owners_file_stem(ws):
    """The panel's upload gate (and Copy path, Show in Finder) accepts only `<file stem>-Resume-*.pdf` and
    `<file stem>-Cover-Letter-*.{pdf,txt}`; the demo's own files must be named that way (steady-state D16 / J8)."""
    stem = yaml.safe_load((ws / "profile" / "owner.yaml").read_text(encoding="utf-8"))["file_stem"]
    names = [p.name for p in (ws / "tracker" / "jobs").glob("*/*") if p.suffix in (".pdf", ".txt")]
    resumes = [n for n in names if "-Resume-" in n]
    covers = [n for n in names if "-Cover-Letter-" in n]
    assert resumes and covers
    assert all(n.startswith(f"{stem}-Resume-") and n.endswith(".pdf") for n in resumes), resumes
    assert all(n.startswith(f"{stem}-Cover-Letter-") for n in covers), covers


def test_tailored_job_holds_full_record(ws):
    job = ws / "tracker" / "jobs" / TAILORED
    for name in ("job.md", "jd.md", "cover.md", "resume.md", "resume.html", "claims.md", "fields.yaml", "Jordan-Example-Resume-AcmeAI.pdf"):
        assert (job / name).is_file(), name
    assert len(list(job.glob("*-Cover-Letter-*.txt"))) == 1
    channels = [frontmatter.read(p).meta["channel"] for p in (job / "messages").glob("*.md")]
    assert "ats-form" in channels
    assert frontmatter.read(job / "job.md").meta["status"] == "tailored"


def test_applied_job_carries_the_record(ws):
    job = ws / "tracker" / "jobs" / APPLIED
    meta = frontmatter.read(job / "job.md").meta
    assert meta["status"] == "applied" and meta["applied_on"] is not None
    assert (job / "fields.yaml").is_file() and len(list(job.glob("*-Resume-*.pdf"))) == 1


def test_example_has_scored_job_contact_and_state(ws):
    scored = ws / "tracker" / "jobs" / SCORED
    assert frontmatter.read(scored / "job.md").meta["status"] == "scored"
    assert not (scored / "resume.md").exists()
    assert list((ws / "tracker" / "contacts").glob("*.md"))
    assert (ws / "tracker" / "state.json").is_file()


def test_answer_bank_has_policy_entries(ws):
    entries = {e["key"]: e for e in yaml.safe_load((ws / "profile" / "answer-bank.yaml").read_text(encoding="utf-8"))["entries"]}
    assert {"full-name", "email", "phone", "salary-expectation", "privacy-notice-ack"} <= set(entries)
    assert entries["phone"]["policy"] == "fill"
    assert entries["salary-expectation"]["comp"] is True and entries["salary-expectation"]["policy"] == "always-ask"
    ack = entries["privacy-notice-ack"]
    assert ack["policy"] == "fill-if-preauthorised" and ack["preauthorised"] is True
    assert ack["labels"] == [".*privacy.*"]
    assert (ws / "profile" / "application-answers.md").is_file()


def test_init_command_prints_next_steps_and_ignores_root(tmp_path, capsys):
    dest = tmp_path / "fresh"
    elsewhere = tmp_path / "elsewhere"
    assert cli.main(["--root", str(elsewhere), "init", str(dest)]) == 0
    out = capsys.readouterr().out
    # A newcomer has no global `jf`, and `uv run` from the demo folder would not find this project: name it.
    run = f"uv run --project {init_workspace.REPO_ROOT} jf"
    assert f"{run} --root {dest} validate" in out and f"JF_ROOT={dest} {run} local" in out
    prefix = f"JF_PRIVATE_ANSWERS={dest}/private-answers.example.yaml"
    steps = [line.strip() for line in out.splitlines() if "jf " in line and line.startswith("  ")]
    assert steps and all(line.startswith(prefix + " ") for line in steps)  # a per-command prefix on each step
    assert "export JF_" not in out  # never a shell-wide variable: it would point a real-repo jf at the demo file
    assert (dest / "tracker" / "state.json").is_file() and not elsewhere.exists()


def test_init_command_refuses_non_empty_dir(tmp_path, capsys):
    (tmp_path / "x.txt").write_text("x", encoding="utf-8")
    assert cli.main(["init", str(tmp_path)]) == 2
    assert "not empty" in capsys.readouterr().err


def test_commands_ignore_package_root_config(ws, tmp_path, monkeypatch):
    fake_pkg = tmp_path / "pkg"
    (fake_pkg / "profile").mkdir(parents=True)
    (fake_pkg / "profile" / "guard-config.yaml").write_text("comp_terms_extra:\n  - SENTINEL-PKG-TERM\n", encoding="utf-8")
    monkeypatch.setattr(guard, "PACKAGE_ROOT", fake_pkg)
    monkeypatch.delenv("JF_ROOT", raising=False)
    loaded = []
    real = guard.load_config
    monkeypatch.setattr(guard, "load_config", lambda root: loaded.append(Path(root).resolve()) or real(root))
    for args in (["validate"], ["index"], ["export", "--out", str(tmp_path / "out")], ["bank", "check"], ["status"]):
        assert run(ws, *args) == 0, args
    assert fake_pkg.resolve() not in loaded
    assert ws.resolve() in loaded
