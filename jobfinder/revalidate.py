"""Does a tracked job still exist, and does it still fit the filters? Free: no model. It reads and reports; it changes nothing.

A posting is `gone` only on clear evidence (404, 410, or a board's own error redirect). Anything else that fails is `unknown`, and a
page that answers is only `reachable`: many boards answer 200 for a closed role, so that does not prove it is open. LinkedIn is never
fetched (`not-checked`; `/jf-revalidate` reads those in Chrome under the page cap), and neither is a local or private address, because
the addresses came from the web: every hop of a redirect is checked before it is followed, and a name must resolve only to public
addresses. Checking a name and then connecting are two lookups, so a host that changes its answer between them is not fully excluded;
a response body is never read and only a state word comes back. Pay stays out of the output: the pay check is `jf score`'s.
"""
from __future__ import annotations

import ipaddress
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
import threading
from pathlib import Path
from queue import Empty, Queue

from . import platforms, store
from .candidates_schema import _private_host
from . import filters
from .filters import is_target

OPEN_STATUSES = frozenset({"found", "scored", "pursue", "tailored", "applied"})
USER_AGENT = "job-finder-revalidate"
TIMEOUT_SECONDS = 10
MAX_REDIRECTS = 5
MAX_URLS_PER_JOB = 3
WORKERS = 8
DEADLINE_SECONDS = 40  # the manager waits a little longer than this, so a slow sweep still answers
GONE_CODES = frozenset({404, 410})
REDIRECT_CODES = frozenset({301, 302, 303, 307, 308})
FINDINGS = {"posting": {"gone"}, "filters": {"outside-filters"}}
_NAT64 = ipaddress.ip_network("64:ff9b::/96")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None  # a redirect comes back as an HTTPError, so `check_url` can check where it goes first


_default_opener = urllib.request.build_opener(_NoRedirect).open


def _public_address(text: str) -> bool:
    address = ipaddress.ip_address(text.split("%")[0])
    return address.is_global and address not in _NAT64


def _resolve(host: str) -> list[str]:
    return [info[4][0] for info in socket.getaddrinfo(host, None)]


def _plainly_allowed(url: str) -> bool:
    """What can be said without a lookup: a public-looking http(s) address that is not LinkedIn. A malformed address is simply not fetched."""
    try:
        parsed = urllib.parse.urlparse(url)
        host = parsed.hostname or ""
        if parsed.scheme not in ("http", "https") or not host or _private_host(host) or platforms.is_linkedin_host(host):
            return False
        try:
            return _public_address(host)
        except ValueError:
            return True  # a name, not an address
    except ValueError:
        return False


def _may_fetch(url: str) -> bool:
    """`_plainly_allowed`, and a name must resolve only to public addresses."""
    if not _plainly_allowed(url):
        return False
    host = urllib.parse.urlparse(url).hostname or ""
    try:
        _public_address(host)
        return True
    except ValueError:
        pass
    try:
        addresses = _resolve(host)
        return bool(addresses) and all(_public_address(address) for address in addresses)
    except (ValueError, OSError):
        return False


def _error_redirect(url: str) -> bool:
    try:
        return urllib.parse.parse_qs(urllib.parse.urlparse(url).query).get("error") == ["true"]
    except ValueError:
        return False


def check_url(url: str, opener=None, deadline: float | None = None) -> str:
    """`gone`, `reachable`, `unknown` or `not-checked` for one address. Each redirect is checked before it is followed."""
    current = url
    for _hop in range(MAX_REDIRECTS + 1):
        if deadline is not None and time.monotonic() > deadline:
            return "unknown"
        if _error_redirect(current) and current != url:
            return "gone"
        if not _may_fetch(current):
            return "not-checked" if current == url else "unknown"
        request = urllib.request.Request(current, headers={"User-Agent": USER_AGENT})
        try:
            with (opener or _default_opener)(request, timeout=TIMEOUT_SECONDS) as response:
                final = response.geturl()
        except urllib.error.HTTPError as exc:
            if exc.code in GONE_CODES:
                return "gone"
            target = exc.headers.get("Location") if exc.code in REDIRECT_CODES and exc.headers else None
            if not target:
                return "unknown"
            current = urllib.parse.urljoin(current, target)
            continue
        except Exception:  # network, TLS, timeouts: none of them says the posting went away
            return "unknown"
        return "gone" if _error_redirect(final) else "reachable"
    return "unknown"


def _posting_state(meta: dict, opener, deadline: float) -> str:
    """Any address that answers makes the job `reachable`; `gone` needs every address it tried gone; with none, `not-checked`."""
    urls = [u for u in dict.fromkeys(u for u in (meta.get("apply_url"), *(meta.get("urls") or [])) if isinstance(u, str)) if _plainly_allowed(u)]
    states = []
    for url in urls[:MAX_URLS_PER_JOB]:
        state = check_url(url, opener, deadline)
        if state == "reachable":
            return state
        if state != "not-checked":
            states.append(state)
    if not states:
        return "not-checked"
    return "gone" if all(state == "gone" for state in states) else "unknown"


def _open_jobs(root: Path, job: str | None) -> list[tuple[str, dict]]:
    """Every open job, or the one job named, whatever its status. A name that is no job is refused: it must never read as a clean check."""
    rows = [(meta.get("id") or path.name, meta) for path, meta in ((p, doc.meta) for p, doc in store.load_jobs(root))]
    if job is None:
        return [(name, meta) for name, meta in rows if meta.get("status") in OPEN_STATUSES]
    named = [(name, meta) for name, meta in rows if name == job]
    if not named:
        raise ValueError(f"no job with the id {job[:80]}; give a whole job id")
    return named


def _sweep(jobs: list[tuple[str, dict]], opener, deadline_seconds: float) -> dict[str, str]:
    """Each job's state, from a few daemon threads. They stop nothing at the deadline, but a stuck one (DNS has no timeout) dies with the
    process instead of holding its exit, so the answer goes out on time. A job the deadline catches stays `unknown`."""
    deadline = time.monotonic() + deadline_seconds
    states = {name: "unknown" for name, _meta in jobs}
    work: Queue = Queue()
    for row in jobs:
        work.put(row)

    def worker() -> None:
        while time.monotonic() <= deadline:
            try:
                name, meta = work.get_nowait()
            except Empty:
                return
            try:
                states[name] = _posting_state(meta, opener, deadline)
            except Exception:  # one job's surprise must not take the sweep down; it stays `unknown`
                pass

    threads = [threading.Thread(target=worker, daemon=True) for _ in range(min(WORKERS, len(jobs)))]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(max(0.0, deadline - time.monotonic()))
    return dict(states)


def check(root: Path, *, job: str | None = None, fetch: bool = True, opener=None, deadline_seconds: float = DEADLINE_SECONDS) -> list[dict]:
    """One row per job: its id, `posting` and `filters`. `fetch` False leaves every posting `not-checked`."""
    jobs = _open_jobs(Path(root), job)
    states = _sweep(jobs, opener, deadline_seconds) if fetch and jobs else {name: "not-checked" for name, _meta in jobs}
    rules = filters.load_rules(Path(root))
    return [
        {"id": name, "posting": states[name], "filters": "fits" if is_target(str(meta.get("title") or ""), str(meta.get("location") or ""), rules) else "outside-filters"}
        for name, meta in jobs
    ]


def has_findings(rows: list[dict]) -> bool:
    return any(row[key] in words for row in rows for key, words in FINDINGS.items())
