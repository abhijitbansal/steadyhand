"""`jf site status [--json]`: the case-study site setup (spec 6.11, docs/site/runbook.md sections 1-8) as a resumable checklist.

Read-only and free: it reads profile/owner.yaml and site/wrangler.jsonc and asks `wrangler`, `gh` and `curl` read-only questions.
Secrets are checked by name only; a value never appears. Each step is `done`, `todo`, `optional` or `unknown` (the tool is
missing, signed out or did not answer) with the command or page that does it. `/jf-site-setup` works from it. Exit 0.
"""
from __future__ import annotations

import json
import re
import subprocess
from dataclasses import asdict, dataclass
from pathlib import Path

from . import linktokens, repo_cmd

TIMEOUT = 30
WORKER_SECRETS = ("ACCESS_TEAM_DOMAIN", "ACCESS_AUD", "OWNER_EMAIL")
GITHUB_SECRETS = ("CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID")
DEPLOY_SWITCH = "SITE_DEPLOY_ENABLED"
_PLACEHOLDER = re.compile(r"[<>]|your[ _-]", re.I)
_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
WRANGLER = ["npx", "--no-install", "wrangler"]
STORY_FILES = ("story.json", "chrome.json")
TEMPLATE_STORY_MARKERS = ("Jordan Example", "Example Co")  # the deploy workflow refuses the same two phrases


@dataclass(frozen=True)
class Step:
    id: str
    title: str
    state: str
    detail: str
    command: str | None


def _run(argv, **kwargs):
    return subprocess.run(argv, capture_output=True, text=True, timeout=TIMEOUT, check=False, **kwargs)


DEFAULT_RUN = _run


def strip_jsonc(text: str) -> str:
    """JSON with `//` and `/* */` comments removed outside strings (wrangler.jsonc)."""
    out, i, in_string = [], 0, False
    while i < len(text):
        ch = text[i]
        if in_string:
            out.append(ch)
            if ch == "\\" and i + 1 < len(text):
                out.append(text[i + 1])
                i += 1
            elif ch == '"':
                in_string = False
        elif ch == '"':
            in_string = True
            out.append(ch)
        elif text.startswith("//", i):
            while i < len(text) and text[i] != "\n":
                i += 1
            continue
        elif text.startswith("/*", i):
            end = text.find("*/", i + 2)
            i = len(text) if end < 0 else end + 2
            continue
        else:
            out.append(ch)
        i += 1
    return re.sub(r",(\s*[}\]])", r"\1", "".join(out))


def _ask(run, argv, cwd: Path):
    try:
        return run(argv, cwd=cwd)
    except (OSError, subprocess.SubprocessError):
        return None


def _names(stdout: str) -> set[str]:
    try:
        rows = json.loads(stdout)
    except ValueError:
        return set()
    return {str(row.get("name")) for row in rows if isinstance(row, dict)} if isinstance(rows, list) else set()


def _story_step(site_dir: Path) -> Step:
    """The template ships a fictional story (Jordan Example, Example Co); the page must carry the owner's own words before it deploys."""
    texts = {name: _read(site_dir / "content" / name) for name in STORY_FILES}
    missing = [name for name, text in texts.items() if not text.strip()]  # absent, unreadable or empty: never "done"
    stale = [name for name, text in texts.items() if any(marker in text for marker in TEMPLATE_STORY_MARKERS)]
    how = "replace them with your own words (/jf-site-setup walks it); every line is outbound text, so it traces to your fact sheet"
    if missing:
        return Step("story", "Your story on the page", "todo", f"site/content/{' and site/content/'.join(missing)} is missing or empty", how)
    if stale:
        return Step("story", "Your story on the page", "todo", f"site/content/{' and site/content/'.join(stale)} still hold the template's fictional text", how)
    return Step("story", "Your story on the page", "done", "site/content/story.json and chrome.json no longer hold the template's text", None)


def _read(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except OSError:
        return ""


def status(root: Path, run=None) -> list[Step]:
    root, run = Path(root), run or DEFAULT_RUN
    site = linktokens.site_url(root)
    site_dir = root / "site"
    plan: list[Step] = []
    if not site:
        titles = [("site-url", "Site address"), ("story", "Your story on the page"), ("wrangler-login", "Cloudflare login"), ("d1", "D1 database"), ("r2", "R2 bucket"),
                  ("wrangler-config", "wrangler.jsonc filled in"), ("github-secrets", "GitHub secrets"), ("deploy-switch", "Deploy switch"),
                  ("worker-secrets", "Worker secrets"), ("access", "/mc behind Cloudflare Access"), ("smoke", "Smoke check")]
        first = Step("site-url", "Site address", "todo", "site_url is null in profile/owner.yaml: the case-study site is off",
                     "/jf-site-setup (choose a custom domain or a workers.dev address)")
        return [first] + [Step(i, t, "todo", "waits for the site address", None) for i, t in titles[1:]]
    plan.append(Step("site-url", "Site address", "done", site, None))
    plan.append(_story_step(site_dir))
    try:
        config = json.loads(strip_jsonc((site_dir / "wrangler.jsonc").read_text(encoding="utf-8")))
    except (OSError, ValueError):
        config = {}
    d1 = (config.get("d1_databases") or [{}])[0]
    bucket = (config.get("r2_buckets") or [{}])[0].get("bucket_name", "")

    who = _ask(run, [*WRANGLER, "whoami"], site_dir)
    logged = who is not None and who.returncode == 0 and "not authenticated" not in (who.stdout or "").lower()
    plan.append(Step("wrangler-login", "Cloudflare login", "done" if logged else ("unknown" if who is None else "todo"),
                     "wrangler answers" if logged else "wrangler is missing or signed out", None if logged else "in your own terminal window, from the site/ folder: npx wrangler login"))
    dbs = _ask(run, [*WRANGLER, "d1", "list", "--json"], site_dir)
    have_db = dbs is not None and dbs.returncode == 0 and d1.get("database_name") in _names(dbs.stdout)
    plan.append(Step("d1", "D1 database", "done" if have_db else ("unknown" if dbs is None else "todo"),
                     f"{d1.get('database_name') or '(none named)'}", None if have_db else f"npx wrangler d1 create {d1.get('database_name') or 'jf-site'}"))
    buckets = _ask(run, [*WRANGLER, "r2", "bucket", "list"], site_dir)
    have_bucket = buckets is not None and buckets.returncode == 0 and bool(bucket) and bucket in (buckets.stdout or "")
    plan.append(Step("r2", "R2 bucket", "done" if have_bucket else ("unknown" if buckets is None else "todo"), bucket or "(none named)",
                     None if have_bucket else f"npx wrangler r2 bucket create {bucket or 'jf-site-docs'} (R2 may ask for a payment method: ask first)"))
    host = (site.split("//", 1)[-1]).split("/", 1)[0]
    routes = [str(r.get("pattern", "")) for r in config.get("routes") or [] if isinstance(r, dict)]
    route_ok = (config.get("workers_dev") is True and host.endswith(".workers.dev")) or host in routes
    db_ok = bool(_UUID.fullmatch(str(d1.get("database_id", "")))) and not _PLACEHOLDER.search(str(d1.get("database_id", "")))
    plan.append(Step("wrangler-config", "wrangler.jsonc filled in", "done" if route_ok and db_ok else "todo",
                     "route and database id set" if route_ok and db_ok else "the route (or workers_dev) and the D1 database id need filling from profile/owner.yaml",
                     None if route_ok and db_ok else "/jf-site-setup fills site/wrangler.jsonc"))
    # gh without --repo asks `upstream` (the public template) when a copy has both remotes, so every gh call names origin's repository
    # When origin cannot be named no gh runs and no bare gh line is printed: the two steps are unknown and their lines carry a placeholder.
    repo_args = repo_cmd.origin_repo_args(root, run=lambda argv, cwd=None, **_: run(argv, cwd=cwd))
    repo_flag = "".join(f" {part}" for part in repo_args) if repo_args is not None else " --repo <owner>/<your-repo>"
    secrets = _ask(run, ["gh", "secret", "list", "--json", "name", *repo_args], root) if repo_args is not None else None
    missing = [n for n in GITHUB_SECRETS if secrets is None or n not in _names(secrets.stdout)]
    secrets_state = "unknown" if secrets is None or secrets.returncode != 0 else ("todo" if missing else "done")
    secrets_detail = repo_cmd.NAME_YOUR_REPOSITORY if repo_args is None else (f"missing: {', '.join(missing)}" if missing else "present (names only)")
    plan.append(Step("github-secrets", "GitHub secrets", secrets_state, secrets_detail,
                     f"in your own terminal window (the ! prefix gives no terminal): gh secret set {missing[0]}{repo_flag}" if missing else None))
    variables = _ask(run, ["gh", "variable", "list", "--json", "name,value", *repo_args], root) if repo_args is not None else None
    switch = None
    if variables is not None and variables.returncode == 0:
        try:
            switch = next((str(v.get("value")) for v in json.loads(variables.stdout) if v.get("name") == DEPLOY_SWITCH), None)
        except (ValueError, AttributeError):
            switch = None
    switch_detail = repo_cmd.NAME_YOUR_REPOSITORY if repo_args is None else (f"{DEPLOY_SWITCH} is {switch!r}" if switch is not None else f"{DEPLOY_SWITCH} is not set")
    plan.append(Step("deploy-switch", "Deploy switch", "unknown" if variables is None or variables.returncode != 0 else ("done" if switch == "true" else "todo"),
                     switch_detail, None if switch == "true" else f"gh variable set {DEPLOY_SWITCH} --body true{repo_flag}"))
    worker = _ask(run, [*WRANGLER, "secret", "list", "--json"], site_dir)
    absent = [n for n in WORKER_SECRETS if worker is None or n not in _names(worker.stdout)]
    plan.append(Step("worker-secrets", "Worker secrets", "unknown" if worker is None or worker.returncode != 0 else ("todo" if absent else "done"),
                     f"missing: {', '.join(absent)}" if absent else "present (names only)",
                     f"in your own terminal window (the ! prefix gives no terminal), from the site/ folder: npx wrangler secret put {absent[0]}" if absent else None))
    access = _ask(run, ["curl", "-sI", "--max-time", "15", f"{site}/mc"], root)
    head = (access.stdout or "").lower() if access is not None else ""
    guarded = bool(re.search(r"^http/\S+ 30[12378]", head, re.M)) and "cloudflareaccess.com" in head
    plan.append(Step("access", "/mc behind Cloudflare Access", "unknown" if access is None or access.returncode != 0 else ("done" if guarded else "todo"),
                     "redirects to the Access login" if guarded else "/mc does not redirect to Cloudflare Access", None if guarded else "Zero Trust > Access: add the application (runbook section 7)"))
    tokens = sorted(linktokens.active_company_tokens(root).values()) if (root / "tracker" / "links.yaml").is_file() else []
    if not tokens:
        plan.append(Step("smoke", "Smoke check", "optional", "no link minted yet; it runs after the first /jf-tailor", None))
    else:
        smoke = _ask(run, ["curl", "-sI", "--max-time", "15", f"{site}/c/{tokens[0]}?preview=1"], root)
        ok = smoke is not None and bool(re.search(r"^http/\S+ 200", (smoke.stdout or "").lower(), re.M))
        plan.append(Step("smoke", "Smoke check", "unknown" if smoke is None else ("done" if ok else "todo"),
                         "a case page answers 200" if ok else "a case page does not answer 200 (deployed and merged?)", None if ok else "runbook section 9"))
    return plan


def next_step(steps: list[Step]) -> Step | None:
    return next((s for s in steps if s.state == "todo"), None)


def cmd_status(root, args) -> int:
    steps = status(Path(root))
    upcoming = next_step(steps)
    if args.json:
        print(json.dumps({"steps": [asdict(s) for s in steps], "next": upcoming.id if upcoming else None}, indent=2))
        return 0
    marks = {"done": "[x]", "todo": "[ ]", "optional": "[-]", "unknown": "[?]"}
    for step in steps:
        print(f"{marks[step.state]} {step.title}: {step.detail}")
    print(f"next: {upcoming.command}" if upcoming and upcoming.command else "next: nothing left")
    return 0


def add_commands(sub) -> None:
    parser = sub.add_parser("site", help="the optional case-study site")
    actions = parser.add_subparsers(dest="site_command", required=True)
    show = actions.add_parser("status", help="each setup step: done, todo, optional or unknown (names only, never a secret)")
    show.add_argument("--json", action="store_true")
    show.set_defaults(func=cmd_status)
