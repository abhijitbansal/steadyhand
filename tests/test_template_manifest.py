"""template/manifest.yaml: one list of what ships in Steadyhand and what never leaves this repository (phase 3 Task 1)."""
import subprocess
from pathlib import Path

import pytest

from jobfinder import template_manifest
from tests import owner_scan
from tests import owner_data

REPO = Path(__file__).resolve().parent.parent


@pytest.fixture(scope="module")
def manifest():
    return template_manifest.load(REPO)


@pytest.mark.parametrize("path", ["profile/fact-sheet.md", "tracker/INDEX.md", "research/companies.yaml", "docs/handoff/x.md",
                                  "docs/superpowers/specs/a.md", "site/content/replay.json", ".github/CODEOWNERS", "README.md",
                                  "template/overlay/README.md", ".agents/skills/jf-template-export/SKILL.md"])
def test_manifest_never_ships_owner_data(manifest, path):
    assert not manifest.ships(path) and manifest.never_ships(path)


@pytest.mark.parametrize("path", ["jobfinder/cli.py", "AGENTS.md", ".agents/skills/jf-start/SKILL.md", ".claude/skills/jf-start",
                                  "examples/starter/profile/owner.yaml", "local/package.json", "tests/test_onboard.py",
                                  "template/manifest.yaml", ".github/workflows/ci.yml"])
def test_manifest_ships_the_engine(manifest, path):
    assert manifest.ships(path)


def test_globs_stay_in_their_folder():
    m = template_manifest.Manifest(include=("docs/*.md",), exclude=())
    assert m.ships("docs/user-guide.md") and not m.ships("docs/site/runbook.md")
    deep = template_manifest.Manifest(include=("docs/**",), exclude=("docs/handoff/**",))
    assert deep.ships("docs/a/b/c.md") and not deep.ships("docs/handoff/x.md")


@owner_data.private_repo_only
def test_every_tracked_file_is_decided(manifest):
    tracked = subprocess.run(["git", "ls-files"], cwd=REPO, capture_output=True, text=True, check=True).stdout.splitlines()
    undecided = [path for path in tracked if not manifest.ships(path) and not manifest.never_ships(path)]
    assert undecided == [], f"add these to template/manifest.yaml (include or exclude): {undecided[:20]}"


def test_exported_files_are_tracked_and_shipped(manifest):
    files = template_manifest.exported_files(REPO)
    assert "jobfinder/cli.py" in files and "profile/owner.yaml" not in files
    assert all(manifest.ships(path) for path in files)


def test_owner_scan_covers_what_ships_plus_the_overlay():
    assert owner_scan.in_scope("jobfinder/cli.py") and owner_scan.in_scope("template/overlay/README.md")
    assert not owner_scan.in_scope("docs/handoff/x.md") and not owner_scan.in_scope("profile/owner.yaml")
