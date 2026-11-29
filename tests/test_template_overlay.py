"""template/overlay/: files that ship only in Steadyhand. An overlay file that shadows a shipped path stays in step with its twin."""
from pathlib import Path

import yaml
from tests import owner_data

pytestmark = owner_data.private_repo_only

REPO = Path(__file__).resolve().parent.parent
OVERLAY = REPO / "template" / "overlay"
OWNER_ONLY_JOBS = {"template"}  # the export and clean room run against the owner's real terms
LATER_JOBS: set[str] = set()  # the hosted site ships since phase 4; nothing is held back now
SHOWCASE_JOBS = {"pages"}  # the showcase ships only in Steadyhand


def _jobs(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8"))["jobs"]


def _steps_without_site(job: dict) -> list:
    return [step for step in job["steps"] if "site/" not in str(step.get("run", ""))]


def test_overlay_ci_is_the_root_ci_less_owner_jobs_plus_the_showcase():
    root, overlay = _jobs(REPO / ".github" / "workflows" / "ci.yml"), _jobs(OVERLAY / ".github" / "workflows" / "ci.yml")
    assert set(overlay) == set(root) - OWNER_ONLY_JOBS - LATER_JOBS | SHOWCASE_JOBS
    for name in set(overlay) & set(root):
        assert _steps_without_site(overlay[name]) == _steps_without_site(root[name]), name


def test_the_showcase_and_its_deploy_live_only_in_the_overlay():
    assert (OVERLAY / "pages" / "index.html").is_file() and not (REPO / "pages" / "index.html").exists()
    assert (OVERLAY / ".github" / "workflows" / "deploy-pages.yml").is_file()
    assert not (REPO / ".github" / "workflows" / "deploy-pages.yml").exists()
    assert (OVERLAY / "tests" / "test_pages_public.py").is_file()


def test_no_dependabot_auto_merge_workflow_ships_to_newcomers():
    """A newcomer's copy has no branch protection: with auto-merge on, a Dependabot bump would reach main unreviewed and then the deploy job holding
    the Cloudflare token; with it off the workflow fails on every Dependabot PR. This repository keeps its own (it is protected); no copy gets one."""
    from jobfinder import template_manifest

    path = ".github/workflows/dependabot-auto-merge.yml"
    assert (REPO / path).is_file()  # the owner's own stays
    assert template_manifest.load(REPO).never_ships(path)
    assert path not in template_manifest.exported_files(REPO)
    assert path not in template_manifest.overlay_files(REPO)
    assert not (OVERLAY / path).exists()


START, END = "<!-- jf-skills:start -->", "<!-- jf-skills:end -->"


def test_template_readme_says_make_a_private_copy_never_fork():
    text = (OVERLAY / "README.md").read_text(encoding="utf-8")
    assert "Steadyhand" in text and "private" in text.lower() and "fork" in text.lower()
    for step in ("git clone", "git remote rename origin upstream", "gh repo create", "--private", "/jf-start"):
        assert step in text, step


def test_template_readme_carries_the_same_skills_table_as_the_root_readme():
    def block(path):
        text = path.read_text(encoding="utf-8")
        return text.split(START, 1)[1].split(END, 1)[0].strip()
    assert block(OVERLAY / "README.md") == block(REPO / "README.md")


def test_license_and_codeowners_placeholder_ship():
    assert (OVERLAY / "LICENSE").read_text(encoding="utf-8").startswith("MIT License")
    codeowners = (OVERLAY / ".github" / "CODEOWNERS").read_text(encoding="utf-8")
    assert all(line.startswith("#") or not line.strip() for line in codeowners.splitlines())


def test_getting_started_and_other_agents_guides_exist():
    start = (REPO / "docs" / "getting-started.md").read_text(encoding="utf-8")
    for words in ("/jf-start", "git remote rename origin upstream", "gh repo create", "uv run jf bank set-comp", "own terminal"):
        assert words in start, words
    agents = (REPO / "docs" / "other-agents.md").read_text(encoding="utf-8")
    for words in (".claude/commands/jf-tailor-headless.md", ".claude/commands/jf-check-email-job.md", ".claude/commands/jf-find-jobs-headless.md",
                  ".claude/commands/jf-doctor.md", "local/lib/runner.ts", ".claude/settings.json", "scripts/hooks/apply_guard.py", "AGENTS.md"):
        assert words in agents, words


def test_showcase_source_comp_check_scans_with_the_owner_root_not_the_overlay(monkeypatch):
    """F8: with the overlay folder as the root there is no answer bank, so the check skipped here; it must run in this repository."""
    import importlib.util

    spec = importlib.util.spec_from_file_location("overlay_pages_public", OVERLAY / "tests" / "test_pages_public.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    seen = []
    monkeypatch.setattr(module, "comp_findings", lambda root, texts: seen.append(root) or [])
    module.test_public_site_has_no_comp_figure()
    assert seen == [module.OWNER_ROOT] and module.OWNER_ROOT != module.REPO
