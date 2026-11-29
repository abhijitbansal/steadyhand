"""`jf companies check [--json]`: probe each `research/companies.yaml` board and report valid, invalid or unknown (spec 6.3).

`valid` with the posting count; `invalid` when the board answers 404 or with a shape its parser cannot read (a wrong token);
`unknown` when the row has no board (`ats` or `token` null), or the network, a timeout or a server error leaves it open. One
request per board, to the ATS endpoints `jf fetch-ats` uses and no other host. Read-only. Exit 1 when any row is invalid, 2
when the file cannot be read.
"""
from __future__ import annotations

import json
import urllib.error
import urllib.request
from pathlib import Path

from .sources import ats

EXIT_OK, EXIT_FINDINGS = 0, 1
TIMEOUT_SECONDS = 20
COMPANIES = Path("research") / "companies.yaml"


def fetch_once(url: str):
    """One GET, no retry; HTTP errors propagate with their status so a 404 can be told from an outage."""
    request = urllib.request.Request(url, headers={"User-Agent": ats.USER_AGENT})
    with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
        return json.loads(response.read().decode("utf-8"))


DEFAULT_FETCH = fetch_once


def _probe(company: ats.Company, fetch) -> tuple[str, int | None]:
    if not company.ats or not company.token or company.ats not in ats.ENDPOINTS:
        return "unknown", None
    try:
        data = fetch(ats.ENDPOINTS[company.ats].format(token=company.token))
    except urllib.error.HTTPError as exc:
        return ("invalid" if exc.code == 404 else "unknown"), None
    except (urllib.error.URLError, TimeoutError, OSError, ValueError):
        return "unknown", None
    try:
        return "valid", len(ats.PARSERS[company.ats](company, data))
    except (ats.FetchError, KeyError, TypeError, AttributeError, ValueError):
        return "invalid", None


def check(root: Path, fetch=None) -> list[dict]:
    companies = ats.load_companies(Path(root) / COMPANIES)
    fetch = fetch or DEFAULT_FETCH
    rows = []
    for company in companies:
        status, postings = _probe(company, fetch)
        rows.append({"name": company.name, "ats": company.ats, "status": status, "postings": postings})
    return rows


def cmd_check(root, args) -> int:
    try:
        rows = check(Path(root))
    except FileNotFoundError:
        raise ValueError(f"{COMPANIES} is missing; add companies with /jf-companies") from None
    if args.json:
        print(json.dumps(rows, indent=2))
    else:
        for row in rows:
            count = f" ({row['postings']} postings)" if row["postings"] is not None else ""
            print(f"{row['status']:8} {row['name']} [{row['ats'] or 'no board'}]{count}")
        print(f"{sum(r['status'] == 'valid' for r in rows)} valid, {sum(r['status'] == 'invalid' for r in rows)} invalid, "
              f"{sum(r['status'] == 'unknown' for r in rows)} unknown")
    return EXIT_FINDINGS if any(row["status"] == "invalid" for row in rows) else EXIT_OK


def add_commands(sub) -> None:
    parser = sub.add_parser("companies", help="your target companies (research/companies.yaml)")
    actions = parser.add_subparsers(dest="companies_command", required=True)
    probe = actions.add_parser("check", help="probe each company's board: valid, invalid or unknown (exit 1 on any invalid)")
    probe.add_argument("--json", action="store_true")
    probe.set_defaults(func=cmd_check)
