"""`jf site status` (phase 4 Task 6, spec 6.11): the case-study site setup as a resumable checklist. Read-only; secret values never
appear (names only); a missing tool is `unknown`, never a traceback."""
import json
import subprocess

import pytest

from jobfinder import cli, site_status

WRANGLER = """{
  // comment lines are allowed (jsonc)
  "name": "jf-site",
  "workers_dev": false,
  "routes": [{ "pattern": "build.example.com", "custom_domain": true }],
  "d1_databases": [{ "binding": "DB", "database_name": "jf-site", "database_id": "11111111-2222-3333-4444-555555555555" }],
  "r2_buckets": [{ "binding": "DOCS", "bucket_name": "jf-site-docs" }]
}
"""
STEP_IDS = ["site-url", "story", "wrangler-login", "d1", "r2", "wrangler-config", "github-secrets", "deploy-switch", "worker-secrets", "access", "smoke"]


def workspace(tmp_path, site_url="https://build.example.com", wrangler=WRANGLER):
    (tmp_path / "profile").mkdir()
    (tmp_path / "profile" / "owner.yaml").write_text(f"display_name: Pat Doe\nfile_stem: Pat-Doe\nsite_url: {site_url or 'null'}\n")
    (tmp_path / "site").mkdir()
    (tmp_path / "site" / "wrangler.jsonc").write_text(wrangler)
    (tmp_path / "site" / "content").mkdir()
    (tmp_path / "site" / "content" / "story.json").write_text('{"headline": "Pat Doe builds platforms.", "now": "Staff engineer."}')
    (tmp_path / "site" / "content" / "chrome.json").write_text('{"footer": "Built by Pat Doe"}')
    return tmp_path


def runner(answers: dict[str, tuple[int, str]]):
    """Fake commands: the first key that the joined argv contains decides the answer; anything else fails (tool missing)."""
    seen = []

    def run(argv, **kwargs):
        line = " ".join(argv)
        seen.append(line)
        for key, (code, out) in answers.items():
            if key in line:
                return subprocess.CompletedProcess(argv, code, out, "")
        raise FileNotFoundError(argv[0])

    run.seen = seen
    return run


ALL_GOOD = {
    "remote get-url origin": (0, "git@github.com:me/my-search.git\n"),
    "whoami": (0, "You are logged in"),
    "d1 list": (0, json.dumps([{"name": "jf-site"}])),
    "r2 bucket list": (0, "name: jf-site-docs\ncreation_date: x\n"),
    "wrangler secret list --json": (0, json.dumps([{"name": "ACCESS_TEAM_DOMAIN"}, {"name": "ACCESS_AUD"}, {"name": "OWNER_EMAIL"}])),
    "gh secret list": (0, json.dumps([{"name": "CLOUDFLARE_API_TOKEN"}, {"name": "CLOUDFLARE_ACCOUNT_ID"}])),
    "gh variable list": (0, json.dumps([{"name": "SITE_DEPLOY_ENABLED", "value": "true"}])),
    "/mc": (0, "HTTP/2 302\nlocation: https://team.cloudflareaccess.com/cdn-cgi/access/login\n"),
    "curl": (0, "HTTP/2 200\n"),
}


def test_steps_in_order_all_done(tmp_path):
    steps = site_status.status(workspace(tmp_path), run=runner(ALL_GOOD))
    assert [s.id for s in steps] == STEP_IDS
    assert {s.id: s.state for s in steps} == {**{i: "done" for i in STEP_IDS}, "smoke": "optional"}  # no link minted yet


def test_site_off_is_the_first_todo_and_nothing_is_probed(tmp_path):
    run = runner(ALL_GOOD)
    steps = site_status.status(workspace(tmp_path, site_url=None), run=run)
    assert steps[0].state == "todo" and steps[0].id == "site-url"
    assert run.seen == []  # nothing to check against until the site is chosen
    assert all(s.state == "todo" for s in steps[1:])


def test_missing_tools_are_unknown_not_a_crash(tmp_path):
    steps = site_status.status(workspace(tmp_path), run=runner({}))
    states = {s.id: s.state for s in steps}
    assert states["wrangler-login"] == "unknown" and states["github-secrets"] == "unknown" and states["access"] == "unknown"


def test_placeholder_config_is_todo(tmp_path):
    placeholder = WRANGLER.replace('"11111111-2222-3333-4444-555555555555"', '"<your D1 database id>"').replace("build.example.com", "<your domain>")
    steps = site_status.status(workspace(tmp_path, wrangler=placeholder), run=runner(ALL_GOOD))
    assert {s.id: s.state for s in steps}["wrangler-config"] == "todo"


def test_workers_dev_counts_as_a_route(tmp_path):
    wd = WRANGLER.replace('"workers_dev": false', '"workers_dev": true').replace('"routes": [{ "pattern": "build.example.com", "custom_domain": true }],', "")
    steps = site_status.status(workspace(tmp_path, site_url="https://jf-site.someone.workers.dev", wrangler=wd), run=runner(ALL_GOOD))
    assert {s.id: s.state for s in steps}["wrangler-config"] == "done"


def test_missing_secret_names_are_listed_never_values(tmp_path):
    answers = {**ALL_GOOD, "wrangler secret list --json": (0, json.dumps([{"name": "ACCESS_AUD", "value": "s3cret-value"}]))}
    step = next(s for s in site_status.status(workspace(tmp_path), run=runner(answers)) if s.id == "worker-secrets")
    assert step.state == "todo" and "ACCESS_TEAM_DOMAIN" in step.detail and "OWNER_EMAIL" in step.detail
    assert "s3cret" not in step.detail


def test_the_template_story_is_a_todo_until_replaced(tmp_path):
    root = workspace(tmp_path)
    (root / "site" / "content" / "chrome.json").write_text('{"footer": "Built by Jordan Example"}')
    step = next(s for s in site_status.status(root, run=runner(ALL_GOOD)) if s.id == "story")
    assert step.state == "todo" and "chrome.json" in step.detail and "story.json" not in step.detail
    (root / "site" / "content" / "story.json").write_text('{"now": "Director of Engineering at Example Co"}')
    step = next(s for s in site_status.status(root, run=runner(ALL_GOOD)) if s.id == "story")
    assert step.state == "todo" and "story.json" in step.detail


def test_every_gh_call_names_the_origin_repo_not_the_template(tmp_path):
    run = runner(ALL_GOOD)
    site_status.status(workspace(tmp_path), run=run)
    gh_lines = [line for line in run.seen if line.startswith("gh ")]
    assert len(gh_lines) == 2 and all(line.endswith("--repo github.com/me/my-search") for line in gh_lines)


@pytest.mark.parametrize("origin", [{}, {"remote get-url origin": (0, "git@gitlab.com:me/my-search.git\n")}])
def test_an_origin_that_is_not_read_runs_no_gh_and_prints_only_placeholder_lines(tmp_path, origin):
    """A bare gh asks the public template (`upstream`); the template's owner could store a Cloudflare token there."""
    answers = {**{k: v for k, v in ALL_GOOD.items() if k != "remote get-url origin"}, **origin, "gh secret list": (0, "[]"), "gh variable list": (0, "[]")}
    run = runner(answers)
    steps = {s.id: s for s in site_status.status(workspace(tmp_path), run=run)}
    assert not [line for line in run.seen if line.startswith("gh ")]
    for step in (steps["github-secrets"], steps["deploy-switch"]):
        assert step.state == "unknown" and "gh repo set-default <owner>/<repo>" in step.detail
        assert step.command is not None and "--repo <owner>/<your-repo>" in step.command


def test_a_missing_story_file_is_a_todo_not_done(tmp_path):
    root = workspace(tmp_path)
    (root / "site" / "content" / "chrome.json").unlink()
    step = next(s for s in site_status.status(root, run=runner(ALL_GOOD)) if s.id == "story")
    assert step.state == "todo" and "chrome.json" in step.detail and "missing" in step.detail


def test_the_fix_lines_for_secrets_say_a_terminal_and_name_the_repo(tmp_path):
    answers = {**ALL_GOOD, "gh secret list": (0, "[]"), "gh variable list": (0, "[]"), "wrangler secret list --json": (0, "[]")}
    steps = {s.id: s for s in site_status.status(workspace(tmp_path), run=runner(answers))}
    for step in (steps["github-secrets"], steps["worker-secrets"]):
        assert "! gh" not in step.command and "! npx" not in step.command and "own terminal window" in step.command  # the `!` prefix gives no terminal
    assert "--repo github.com/me/my-search" in steps["github-secrets"].command and "--repo github.com/me/my-search" in steps["deploy-switch"].command


def test_cli_json_and_exit_0(tmp_path, monkeypatch, capsys):
    root = workspace(tmp_path)
    monkeypatch.setattr(site_status, "DEFAULT_RUN", runner(ALL_GOOD))
    assert cli.main(["--root", str(root), "site", "status", "--json"]) == 0
    data = json.loads(capsys.readouterr().out)
    assert data["next"] is None and [s["id"] for s in data["steps"]] == STEP_IDS
