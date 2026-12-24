"""CI and Dependabot config guards: a job that shells out to `uv` must set uv up; every npm package is watched."""
from tests import owner_data
from pathlib import Path

import re

import yaml

ROOT = Path(__file__).resolve().parent.parent
CI = yaml.safe_load((ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8"))
DEPENDABOT = yaml.safe_load((ROOT / ".github" / "dependabot.yml").read_text(encoding="utf-8"))


def steps_of(job):
    return CI["jobs"][job]["steps"]


def test_local_job_sets_up_uv_and_python_before_the_tests():
    steps = steps_of("local")
    uses = [s.get("uses", "") for s in steps]
    runs = [s.get("run", "") for s in steps]
    setup = next(i for i, u in enumerate(uses) if u.startswith("astral-sh/setup-uv@"))
    assert steps[setup]["with"]["python-version"] == "3.13"
    sync = next(i for i, r in enumerate(runs) if r == "uv sync --locked")
    test = next(i for i, r in enumerate(runs) if r == "npm test")
    assert setup < sync < test


def test_every_job_that_runs_uv_or_python_sets_up_uv():
    for name, job in CI["jobs"].items():
        runs = " ".join(step.get("run", "") for step in job["steps"])
        needs_uv = "uv " in runs or "jf " in runs
        has_uv = any(step.get("uses", "").startswith("astral-sh/setup-uv@") for step in job["steps"])
        if needs_uv:
            assert has_uv, f"job {name} runs uv but does not set it up"


def test_dependabot_keeps_every_npm_package_in_one_entry_so_updates_arrive_together():
    (entry,) = [e for e in DEPENDABOT["updates"] if e["package-ecosystem"] == "npm"]
    assert "directory" not in entry
    assert set(entry["directories"]) == {"/site", "/local", "/extension", "/pages"}


def test_dependabot_clubs_each_ecosystem_by_kind_of_update_never_by_package():
    for entry in DEPENDABOT["updates"]:
        where = entry["package-ecosystem"]
        groups = {name: group for name, group in entry["groups"].items() if group.get("applies-to") != "security-updates"}
        if where == "github-actions":
            assert groups == {"actions": {"patterns": ["*"]}}
            continue
        # Same-version siblings (react and react-dom, vitest and @vitest/*) share a kind, so they share a PR.
        assert groups == {"minor-and-patch": {"update-types": ["minor", "patch"]}, "majors": {"update-types": ["major"]}}, where


def _guard_files(run_line):
    return run_line.removeprefix("uv run jf guard").split()


@owner_data.requires_site
def test_ci_guards_chrome_json():
    guard_lines = [s["run"] for s in steps_of("test") if s.get("run", "").startswith("uv run jf guard")]
    assert len(guard_lines) == 1
    assert "site/content/chrome.json" in _guard_files(guard_lines[0])


@owner_data.requires_site
def test_deploy_guards_chrome_json_like_ci():
    deploy = yaml.safe_load((ROOT / ".github" / "workflows" / "deploy-site.yml").read_text(encoding="utf-8"))
    runs = [s.get("run", "") for job in deploy["jobs"].values() for s in job["steps"]]
    guard_lines = [r for r in runs if r.startswith("uv run jf guard")]
    assert len(guard_lines) == 1
    assert "site/content/chrome.json" in _guard_files(guard_lines[0])


def _story_gate(tmp_path, story, chrome):
    """Run the deploy workflow's `Refuse the template story` script in a scratch folder; story/chrome None leaves the file out."""
    import subprocess

    deploy = yaml.safe_load((ROOT / ".github" / "workflows" / "deploy-site.yml").read_text(encoding="utf-8"))
    script = next(s["run"] for job in deploy["jobs"].values() for s in job["steps"] if s.get("name") == "Refuse the template story")
    content = tmp_path / "site" / "content"
    content.mkdir(parents=True)
    for name, text in (("story.json", story), ("chrome.json", chrome)):
        if text is not None:
            (content / name).write_text(text, encoding="utf-8")
    return subprocess.run(["bash", "-c", script], cwd=tmp_path, capture_output=True, text=True).returncode


def test_deploy_refuses_the_template_story_and_a_missing_or_empty_story_file(tmp_path):
    assert _story_gate(tmp_path, '{"a": "Pat"}', '{"b": "Pat"}') == 0
    for n, (story, chrome) in enumerate([('{"a": "Jordan Example"}', '{}'), ('{}', '{"b": "Example Co"}'), (None, '{}'), ('{}', None), ('{}', "")]):
        assert _story_gate(tmp_path / str(n), story, chrome) == 1, (story, chrome)


@owner_data.requires("profile/fact-sheet.md")
def test_footer_text_passes_the_guard_against_the_real_fact_sheet():
    import json

    from jobfinder import guard

    text = (ROOT / "site" / "content" / "chrome.json").read_text(encoding="utf-8")
    display_name = yaml.safe_load((ROOT / "profile" / "owner.yaml").read_text(encoding="utf-8"))["display_name"]
    if owner_data.HAS_OVERLAY:  # this repository's own content; a template copy starts with the placeholder footer and edits it
        assert json.loads(text) == {"footer": f"Built by {display_name}"}
    else:
        assert list(json.loads(text)) == ["footer"]
    fact_sheet = (ROOT / "profile" / "fact-sheet.md").read_text(encoding="utf-8")
    terms = guard.load_terms(ROOT / "profile" / "confidential-terms.txt")
    assert guard.check_outbound(text, fact_sheet, terms) == []


@owner_data.requires_site
def test_ci_and_deploy_guard_explainers_json():
    deploy = yaml.safe_load((ROOT / ".github" / "workflows" / "deploy-site.yml").read_text(encoding="utf-8"))
    ci_lines = [s["run"] for s in steps_of("test") if s.get("run", "").startswith("uv run jf guard")]
    deploy_lines = [s.get("run", "") for job in deploy["jobs"].values() for s in job["steps"] if s.get("run", "").startswith("uv run jf guard")]
    assert "site/content/explainers.json" in _guard_files(ci_lines[0])
    assert "site/content/explainers.json" in _guard_files(deploy_lines[0])


@owner_data.requires("profile/fact-sheet.md")
def test_explainer_text_passes_the_guard_against_the_real_fact_sheet():
    import json
    import re

    from jobfinder import guard

    text = (ROOT / "site" / "content" / "explainers.json").read_text(encoding="utf-8")
    if owner_data.HAS_OVERLAY:  # this repository's own content; a template copy edits its explainers
        assert len(json.loads(text)) == 15  # 14th: visits (2026-11-15); 15th: pursuing (2026-12-01)
    fact_sheet = (ROOT / "profile" / "fact-sheet.md").read_text(encoding="utf-8")
    terms = guard.load_terms(ROOT / "profile" / "confidential-terms.txt")
    assert guard.check_outbound(text, fact_sheet, terms) == []
    assert not re.search(r"\b(he|him|his|she|her|hers)\b", text, re.IGNORECASE)


@owner_data.requires("profile/fact-sheet.md")
def test_the_guard_flags_explainer_text_that_names_pay():
    """The guard is shown firing on a planted line before it is trusted on the real file."""
    from jobfinder import guard

    fact_sheet = (ROOT / "profile" / "fact-sheet.md").read_text(encoding="utf-8")
    terms = guard.load_terms(ROOT / "profile" / "confidential-terms.txt")
    assert guard.check_outbound('{"what": "The salary you asked for is shown here."}', fact_sheet, terms) != []


def _updates(ecosystem=None):
    return [e for e in DEPENDABOT["updates"] if ecosystem is None or e["package-ecosystem"] == ecosystem]


def test_every_dependabot_entry_waits_before_proposing_a_new_release():
    for entry in _updates():
        cooldown = entry.get("cooldown") or {}
        where = entry["package-ecosystem"]
        assert cooldown.get("default-days", 0) >= 3, where
        if entry["package-ecosystem"] == "github-actions":
            # Dependabot supports only default-days for actions (no semver-specific cooldown).
            assert set(cooldown) == {"default-days"}, where
            continue
        assert cooldown.get("semver-major-days", 0) >= 14, where
        assert cooldown["semver-major-days"] >= cooldown["semver-minor-days"] >= cooldown["semver-patch-days"] >= 3, where


def test_npm_security_updates_are_grouped_so_one_pr_carries_them():
    for entry in _updates("npm"):
        security = [g for g in entry["groups"].values() if g.get("applies-to") == "security-updates"]
        assert security and security[0]["patterns"] == ["*"], entry["package-ecosystem"]


def test_types_node_never_moves_past_the_node_major_ci_runs():
    node_major = {str(s["with"]["node-version"]) for job in CI["jobs"].values() for s in job["steps"] if s.get("uses", "").startswith("actions/setup-node@")}
    assert node_major == {"24"}
    for entry in _updates("npm"):
        ignored = [i for i in entry.get("ignore", []) if i["dependency-name"] == "@types/node"]
        assert ignored and ignored[0]["update-types"] == ["version-update:semver-major"], entry["package-ecosystem"]


def test_every_dependabot_entry_caps_its_open_pull_requests():
    for entry in _updates():
        assert 1 <= entry.get("open-pull-requests-limit", 0) <= 5, entry["package-ecosystem"]


AUTO_MERGE = ROOT / ".github" / "workflows" / "dependabot-auto-merge.yml"


def _auto_merge():
    return yaml.safe_load(AUTO_MERGE.read_text(encoding="utf-8"))


# The auto-merge workflow is the owner's alone: template/manifest.yaml never ships it to a newcomer copy.
@owner_data.private_repo_only
def test_dependabot_auto_merge_runs_only_for_dependabot_and_never_checks_out_pr_code():
    workflow = _auto_merge()
    # PyYAML reads the bare key `on` as True.
    events = workflow[True]
    assert ({events} if isinstance(events, str) else set(events)) == {"pull_request_target"}
    assert workflow["permissions"] == {"contents": "write", "pull-requests": "write"}
    (job,) = workflow["jobs"].values()
    assert "github.event.pull_request.user.login == 'dependabot[bot]'" in job["if"]
    # The owner's copy also pins its own repository (never a fork); a template copy runs in whichever repository holds it.
    assert re.fullmatch(r"github\.event\.pull_request\.user\.login == 'dependabot\[bot\]'( && github\.repository == '[\w.-]+/[\w.-]+')?", job["if"])
    uses = [s.get("uses", "") for s in job["steps"]]
    assert not any(u.startswith("actions/checkout") for u in uses), "pull_request_target must never run PR code"
    meta = [u for u in uses if u.startswith("dependabot/fetch-metadata@")]
    assert len(meta) == 1 and len(meta[0].split("@")[1]) == 40, "pin fetch-metadata to a full commit SHA"


@owner_data.private_repo_only
def test_dependabot_auto_merge_waits_for_review_and_checks_and_skips_majors():
    (job,) = _auto_merge()["jobs"].values()
    merges = [s for s in job["steps"] if "gh pr merge" in s.get("run", "")]
    assert len(merges) == 1
    step = merges[0]
    # --auto: GitHub merges only once the required review and checks pass.
    assert step["run"].split() == ["gh", "pr", "merge", "--auto", "--squash", '"$PR_URL"']
    assert "version-update:semver-major" in step["if"] and "!=" in step["if"]
    assert "${{" not in step["run"], "no expression interpolation inside run"


@owner_data.requires_site
def test_site_deploy_fires_on_any_resume_folder_and_owner_config():
    """Phase 1 review L6: master_resume_dir is configurable, so the deploy paths cover every folder under profile/resumes/,
    and AGENTS.md names these two and points to the full list."""
    deploy = yaml.safe_load((ROOT / ".github" / "workflows" / "deploy-site.yml").read_text(encoding="utf-8"))
    paths = deploy[True]["push"]["paths"] if True in deploy else deploy["on"]["push"]["paths"]
    assert "profile/resumes/**" in paths and "profile/owner.yaml" in paths
    assert not any("master-exec" in path for path in paths)
    agents = (ROOT / "AGENTS.md").read_text(encoding="utf-8")
    assert "`profile/resumes/**`" in agents and "`profile/owner.yaml`" in agents
