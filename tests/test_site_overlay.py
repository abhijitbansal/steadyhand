"""The hosted site ships in the Steadyhand template with fictional content (phase 4 Task 2).

The owner's own copy (site/content, site/wrangler.jsonc) never ships: the manifest excludes it and template/overlay/site/ carries
the fictional Jordan Example twin, which the export copies to the same path. These tests check that the twins exist for every
file that holds an owner term, parse, keep the owner's shapes, pass the story and diagram checks (tests/test_story.py and
tests/test_diagram.py run on both sets), that the generated diagram files really derive from them, and that the exported
wrangler.jsonc names no route, account or database id.
"""
import filecmp
import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest
import yaml

from jobfinder import template_export, template_gate, template_manifest
from tests import owner_data

REPO = Path(__file__).resolve().parent.parent
OVERLAY_SITE = REPO / "template" / "overlay" / "site"
OVERLAY_CONTENT = OVERLAY_SITE / "content"
OWNER_CONTENT = REPO / "site" / "content"
REQUIRED = ("chrome.json", "story.json", "replay.json", "claims.md", "diagram/diagram.json", "diagram/how-it-works.diagram.json",
            "diagram/how-it-works.html", "diagram/how-it-works-page.ts")
NODE = ["node", "--no-warnings", "--experimental-strip-types"]
pytestmark = [owner_data.private_repo_only, owner_data.requires_site]


def _tracked(prefix: str) -> list[str]:
    done = subprocess.run(["git", "ls-files", prefix], cwd=REPO, capture_output=True, text=True, check=True)
    return done.stdout.splitlines()


def _jsonc(path: Path) -> dict:
    """Parses wrangler.jsonc: whole-line comments only (the file keeps its comments on lines of their own)."""
    lines = [line for line in path.read_text(encoding="utf-8").splitlines() if not line.strip().startswith("//")]
    return json.loads("\n".join(lines))


def _paths(value, prefix="") -> set[str]:
    """Every key path of a JSON value; list items merge into one `[]` level, so optional keys on some items still count once."""
    if isinstance(value, dict):
        found = set()
        for key, child in value.items():
            found |= {f"{prefix}.{key}"} | _paths(child, f"{prefix}.{key}")
        return found
    if isinstance(value, list):
        found = set()
        for child in value:
            found |= _paths(child, f"{prefix}[]")
        return found
    return set()


def test_every_required_overlay_file_exists():
    missing = [name for name in REQUIRED if not (OVERLAY_CONTENT / name).is_file()]
    assert missing == [], f"add these under template/overlay/site/content/: {missing}"
    assert (OVERLAY_SITE / "wrangler.jsonc").is_file()


@owner_data.requires("profile/owner.yaml")
def test_every_site_file_that_holds_an_owner_term_has_an_overlay_twin(tmp_path):
    found = template_gate.terms(REPO)
    allow = template_gate.read_allow(REPO / template_gate.ALLOW_FILE)
    for rel in [*_tracked("site/content"), "site/wrangler.jsonc"]:
        target = tmp_path / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(REPO / rel, target)
    findings = template_gate.scan(tmp_path, found, allow, company_scope=lambda _path: True)
    holders = sorted({line.split(":", 1)[0] for line in findings})
    without_twin = [rel for rel in holders if not (OVERLAY_SITE / rel.removeprefix("site/")).is_file()]
    assert without_twin == [], f"these site files hold an owner term and need a fictional twin in template/overlay/site/: {without_twin}"


def test_the_manifest_excludes_each_owner_twin_so_the_overlay_replaces_it():
    manifest = template_manifest.load(REPO)
    twins = []
    for path in sorted(OVERLAY_SITE.rglob("*")):
        if path.is_file():
            owner_twin = "site/" + path.relative_to(OVERLAY_SITE).as_posix()
            if (REPO / owner_twin).is_file():
                twins.append(owner_twin)
    assert twins, "no overlay twin found"
    still_shipped = [twin for twin in twins if manifest.ships(twin) or not manifest.never_ships(twin)]
    assert still_shipped == [], f"exclude these owner files in template/manifest.yaml (the overlay twin ships): {still_shipped}"
    assert not manifest.never_ships("site/content/explainers.json") and manifest.ships("site/lib/contact.ts")


@pytest.mark.parametrize("name", [name for name in REQUIRED if name.endswith(".json")])
def test_overlay_json_parses_and_keeps_the_owners_shape(name):
    overlay = json.loads((OVERLAY_CONTENT / name).read_text(encoding="utf-8"))
    twin = OWNER_CONTENT / name
    if not twin.is_file():
        pytest.skip("the owner's twin is absent")
    assert _paths(overlay) == _paths(json.loads(twin.read_text(encoding="utf-8")))


def test_overlay_claims_map_is_a_table_of_story_claims():
    text = (OVERLAY_CONTENT / "claims.md").read_text(encoding="utf-8")
    assert text.startswith("# Claims map") and "| Claim in story.json | Fact-sheet line (quote) |" in text
    story = json.loads((OVERLAY_CONTENT / "story.json").read_text(encoding="utf-8"))
    assert set(story) == {"headline", "now", "rules"} and "headline:" in text and "now:" in text


def _run_in_copy(tmp_path: Path, script: str) -> Path:
    content = tmp_path / "content"
    shutil.copytree(OVERLAY_CONTENT, content)
    subprocess.run([*NODE, str(REPO / "site" / "scripts" / script), str(content)], capture_output=True, text=True, check=True, timeout=120)
    return content


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_overlay_diagram_spec_is_what_the_site_script_builds_from_the_overlay(tmp_path):
    content = _run_in_copy(tmp_path, "diagram-spec.mts")
    assert filecmp.cmp(content / "diagram" / "how-it-works.diagram.json", OVERLAY_CONTENT / "diagram" / "how-it-works.diagram.json", shallow=False)


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_overlay_page_module_is_what_the_embed_script_builds_from_the_overlay_html(tmp_path):
    content = _run_in_copy(tmp_path, "embed-diagram.mjs")
    assert filecmp.cmp(content / "diagram" / "how-it-works-page.ts", OVERLAY_CONTENT / "diagram" / "how-it-works-page.ts", shallow=False)


def test_overlay_html_and_page_carry_every_spec_label_caption_and_detail():
    """The html is rendered by make-diagram (outside this repository), so it is derived: every word the spec carries must be in it."""
    spec = json.loads((OVERLAY_CONTENT / "diagram" / "how-it-works.diagram.json").read_text(encoding="utf-8"))
    html = (OVERLAY_CONTENT / "diagram" / "how-it-works.html").read_text(encoding="utf-8")
    page = (OVERLAY_CONTENT / "diagram" / "how-it-works-page.ts").read_text(encoding="utf-8")
    texts = [spec["title"], *(n["label"] for n in spec["nodes"]), *(n["detail"] for n in spec["nodes"]),
             *(e["label"] for e in spec["edges"]), *(b["caption"] for story in spec["stories"] for b in story["beats"]),
             *(b["title"] for story in spec["stories"] for b in story["beats"])]
    missing = [text for text in texts if text.replace("&", "&amp;") not in html and text not in html]
    assert missing == []
    assert all(json.dumps(text, ensure_ascii=False)[1:-1] in page for text in texts)


def test_the_template_replay_says_fixture_so_the_deploy_refuses_it_until_you_export_your_own():
    """.github/workflows/deploy-site.yml stops while replay.json contains the word fixture: a copy must not publish the placeholder."""
    assert "fixture" in (OVERLAY_CONTENT / "replay.json").read_text(encoding="utf-8").lower()
    assert "grep -qi fixture site/content/replay.json" in (REPO / ".github" / "workflows" / "deploy-site.yml").read_text(encoding="utf-8")


def test_the_runbook_and_preview_script_name_no_fixed_address():
    """Phase 4 Task 3: the runbook uses <your domain> and the example address; the preview script reads everything from the workspace."""
    runbook = (REPO / "docs" / "site" / "runbook.md").read_text(encoding="utf-8")
    assert "<your domain>" in runbook and "build.example.com" in runbook and "site_url" in runbook
    assert "owner.yaml" in runbook


def test_the_template_ci_guards_the_site_content_and_builds_the_site():
    """The export replaces .github/workflows/ci.yml with the overlay's: once the site ships, that file must carry what tests/test_ci_config.py
    and tests/test_diagram.py pin (one guard line over the site content) and a site job, or the template's own suite fails."""
    ci = yaml.safe_load((REPO / "template" / "overlay" / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8"))
    guards = [s["run"] for s in ci["jobs"]["test"]["steps"] if s.get("run", "").startswith("uv run jf guard")]
    assert len(guards) == 1
    for name in ("story.json", "replay.json", "diagram/diagram.json", "diagram/how-it-works.diagram.json", "chrome.json", "explainers.json"):
        assert f"site/content/{name}" in guards[0].split()
    site_runs = [s.get("run", "") for s in ci["jobs"]["site"]["steps"]]
    for command in ("npm ci", "npm run typecheck", "npm test", "npm run build:worker"):
        assert command in site_runs
    assert any("jf --root tests/fixtures/site_tracker export --out site/data" in run for run in site_runs)


def test_overlay_wrangler_names_no_route_account_or_database_id():
    config = _jsonc(OVERLAY_SITE / "wrangler.jsonc")
    assert "routes" not in config and "route" not in config and "account_id" not in config
    assert isinstance(config["workers_dev"], bool)  # a switch, never an address
    database = config["d1_databases"][0]
    assert database["binding"] == "DB" and database["database_name"] == "jf-site" and database["migrations_dir"] == "migrations"
    assert not re.search(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", database["database_id"], re.I)
    assert config["r2_buckets"][0]["binding"] == "DOCS"
    assert "pattern" not in (OVERLAY_SITE / "wrangler.jsonc").read_text(encoding="utf-8")  # no custom-domain route, commented or not


@pytest.fixture(scope="module")
def exported(tmp_path_factory):
    out = tmp_path_factory.mktemp("export") / "steadyhand"
    try:
        result = template_export.export(REPO, out)
    except ValueError as error:
        pytest.skip(f"the export refuses a tree with uncommitted shipped changes ({error})")
    assert result.findings == [], f"the leak gate found owner terms: {result.findings}"
    return out


def test_the_export_holds_the_overlay_files_and_never_the_owners(exported):
    for path in sorted(OVERLAY_SITE.rglob("*")):
        if path.is_file():
            rel = path.relative_to(OVERLAY_SITE).as_posix()
            shipped = exported / "site" / rel
            assert shipped.is_file() and filecmp.cmp(shipped, path, shallow=False), f"site/{rel} is not the overlay's bytes"
            twin = REPO / "site" / rel
            if twin.is_file():
                assert not filecmp.cmp(shipped, twin, shallow=False), f"site/{rel} is the owner's file"


def test_the_exported_site_config_has_no_route_account_or_database_id(exported):
    config = _jsonc(exported / "site" / "wrangler.jsonc")
    assert "routes" not in config and "route" not in config and "account_id" not in config
    assert not re.search(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", json.dumps(config), re.I)


def test_the_export_ships_the_site_code_docs_preview_script_and_deploy_workflow(exported):
    for rel in ("site/package.json", "site/lib/contact.ts", "site/lib/identity.ts", "site/content/explainers.json", "site/migrations/0001_init.sql",
                "docs/site/runbook.md", "scripts/site-preview.sh", ".github/workflows/deploy-site.yml"):
        assert (exported / rel).is_file(), rel
