"""The find-jobs half of the runner hook: what a headless find-jobs run may run, search, fetch, read and write, per mode.

Loaded by `scripts/hooks/runner_bash_guard.py` (the one script `.claude/runner-settings.json` wires) from its own folder; a hook that cannot load this module
crashes, and the settings command's `|| exit 2` then blocks the call. Standard library only. Code-owner file, like the hook that loads it; the model may not read it.

The manager gives a find run `JF_RUN_KIND=find-jobs`, `JF_RUN_JOB` (the run id, `<date>-find-<8 hex>`), `JF_RUN_MODE` (alerts, boards, free, score, link or links; `page`
is the manager's own and never a run), for alerts `JF_RUN_QUERY` (what `jf gmail-query alerts` printed) and for score `JF_RUN_TARGET` (the run whose items are
scored). A missing or malformed one denies every call of the run. The lists below repeat local/lib/runner-config.ts; local/lib/runner-find-hook.test.ts runs
this module over what those rules allow, mode by mode, so a change to one that is not made to the other fails there.

Bash: only the mode's commands (`jf fetch-ats --candidates`, `jf candidates add|score` with one of 25 numbered posting files of this run, `jf linkedin-ids` with one
of 10 mail files, `jf candidates suggest-link --run`, `jf candidates suggest-links --run`, `jf gmail-query alerts`). A file on the command line must resolve, symbolic links followed, to exactly the path
named, so a URL or a posting never rides argv.

Gmail search (alerts mode only, judged by the Bash hook against `JF_RUN_QUERY`): `JF_RUN_QUERY` itself must be the LinkedIn alert query with the lookback or a real
cutoff date, so the hook does not take the manager's word for what the query is.

`WebFetch` and `WebSearch` (free, link and links modes only; a links run reads only its own request and links.json, and writes only links.json): a fetch carries `url`, `prompt` (at most 2000 characters) and optionally the integer paging `offset` (the fields
of this CLI's schema, checked on 2026-10-26); the `url` is http or https on port 80 or 443, printable ASCII, at most 2048 characters, without credentials, with a
public-looking host name (never an IP address in any spelling, `localhost`, a single label, `.local`, `.internal` and the like, a wildcard-loopback domain such as
nip.io, or LinkedIn) and a query plus fragment of at most 512 characters. A search carries `query` (at most 300 printable characters), `mode` (required, and only
`standard`: extended costs several times as much) and optionally `allowed_domains` and `blocked_domains` (at most 20 plain host names each). This NARROWS the
channel to the outside; it does not close it (a URL or query can carry up to its cap of what the model has read, once per call), and a name that resolves to a
private address cannot be told from here (no DNS lookup). The real line is what the run may read: see the file rule below.

`Read` (`file_path`, `offset`, `limit`, `pages`, `allow_large`), `Write` (`file_path`, `content`) and `Edit`: the `file_path` must be absolute and already in normal form
(no `~`, no `..` or `.` part, no repeated or trailing slash), because the hook must judge the path the CLI opens and a CLI may expand `~` or resolve a relative path
against its own working directory. It is then resolved with symbolic links followed and must equal exactly one of the mode's files (reads: its command file, its
`request.json`, the public search criteria where the mode judges, its own scratch files, and for score the target run's `candidates.json`; writes: its scratch files).
A case or Unicode variant is no allowed path (NFKC and case folding only name the reason). `Edit` is never allowed; `request.json` and `candidates.json` are never writable.
That judgement is `exact_file_problem`, which the doctor run's one-file Read (runner_bash_guard.py) shares.
"""
from __future__ import annotations

import datetime
import importlib.util
import os
import re
import unicodedata
from pathlib import Path
from typing import NamedTuple

PREFIX = "runner_bash_guard: "  # the one script the settings wire; its name leads every reason


def _load_platforms():
    """jobfinder/platforms.py holds the host lists the hook shares with `jf` (LinkedIn, wildcard-DNS loopback). Standard library only, loaded by path like the
    bash hook does; a hook that cannot load it crashes, which blocks the call (the settings command's `|| exit 2`)."""
    spec = importlib.util.spec_from_file_location("jf_platforms_find", Path(__file__).resolve().parents[2] / "jobfinder" / "platforms.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


platforms = _load_platforms()

# The runner repeats these (local/lib/runner-config.ts and runner-find.ts, with drift tests).
FIND_RUN_ID = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}-find-[0-9a-f]{8}")  # jobfinder/candidates_schema.py RUN_ID; also a JOB_REF
FIND_MODES = ("alerts", "boards", "free", "score", "link", "links")  # `page` is the manager's own and never a run
FIND_WEB_MODES = ("free", "link", "links")
FIND_CRITERIA_MODES = ("alerts", "free", "score")  # the modes that judge a posting against the public criteria
FIND_POSTING_SLOTS, FIND_MAIL_SLOTS = 25, 10  # posting-1.json .. posting-25.json, mail-1.txt .. mail-10.txt (jobfinder/candidates_schema.py)
FIND_COMMAND_FILE = ".claude/commands/jf-find-jobs-headless.md"
FIND_CRITERIA_FILE = "profile/search-criteria.public.md"
ALERT_QUERY = "from:(jobalerts-noreply@linkedin.com OR jobs-listings@linkedin.com OR jobs-noreply@linkedin.com)"  # jobfinder/sources/gmail.py (drift test)
ALERT_QUERY_RE = re.compile(re.escape(ALERT_QUERY) + r" (?:newer_than:30d|after:([0-9]{4})/([0-9]{2})/([0-9]{2}))")
MAX_PATH_CHARS = 4096
MAX_FETCH_URL, MAX_FETCH_QUERY, MAX_FETCH_PROMPT = 2048, 512, 2000  # URL length; query plus fragment; prompt
MAX_SEARCH_QUERY, MAX_SEARCH_DOMAINS = 300, 20
MAX_FETCH_OFFSET = 10_000_000  # WebFetch's optional paging offset (characters into the page text)
MAX_SAFE_INT = 2**53 - 1  # the integer maximum of the Read schema
MAX_PAGES_CHARS = 64
SEARCH_MODE = "standard"  # WebSearch's `mode` is standard or extended; extended costs several times as much and is never allowed
FETCH_PORTS = ("80", "443")
# Host names a headless run never opens. Suffixes: the host itself or any name under it. `.example` and `.test` stay legal (they cannot resolve outside a test).
LOCAL_SUFFIXES = ("localhost", "local", "localdomain", "internal", "intranet", "lan", "home", "corp", "private", "arpa", "onion")
WILDCARD_LOOPBACK_SUFFIXES = platforms.WILDCARD_LOOPBACK_DOMAINS  # jobfinder/platforms.py: one list for the hook and the candidate URL checks
HOST_LABEL_RE = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
HOST_TLD_RE = re.compile(r"[a-z]{2,63}|xn--[a-z0-9-]{1,59}")  # a real top-level label is letters: this refuses 127.1, 0x7f000001, 2130706433 and 0177.0.0.1
EMBEDDED_ADDRESS_RE = re.compile(r"(?:^|[.-])(?:[0-9]{1,3}[.-]){3}[0-9]{1,3}(?:[.-]|$)")  # 127.0.0.1.example, 10-0-0-1.example, a.b.c.d forms of a wildcard-DNS name
URL_RE = re.compile(r"(?i:https?)://([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#(.*))?")
NON_SPACE_ASCII = re.compile(r"[!-~]+")


def project_dir(env) -> str:
    """The project folder the CLI names. Never the working directory: the hook refuses a run without a usable CLAUDE_PROJECT_DIR."""
    return os.path.realpath(env["CLAUDE_PROJECT_DIR"])


def plain_text(value, limit: int, *, allow_newlines: bool) -> bool:
    if not isinstance(value, str) or value.strip() == "" or len(value) > limit:
        return False
    return all(ch.isprintable() or (allow_newlines and ch in "\n\r\t") for ch in value)


class FindContext(NamedTuple):
    """What the manager fixed for a find-jobs run: its id, its mode, the run scored (score mode) and the Gmail query (alerts mode)."""

    run: str
    mode: str
    target: str | None
    query: str | None


def alert_query_ok(query) -> bool:
    """The LinkedIn alert query `jf gmail-query alerts` prints: the fixed sender list, then a 30-day lookback or a real cutoff date."""
    match = ALERT_QUERY_RE.fullmatch(query) if isinstance(query, str) else None
    if match is None:
        return False
    if match.group(1) is None:
        return True
    try:
        datetime.date(int(match.group(1)), int(match.group(2)), int(match.group(3)))
    except ValueError:
        return False
    return True


def find_context(env) -> FindContext | None:
    """None unless the run id, the mode and the values that mode needs are all present and well formed."""
    run, mode = env.get("JF_RUN_JOB"), env.get("JF_RUN_MODE")
    if not isinstance(run, str) or not FIND_RUN_ID.fullmatch(run) or mode not in FIND_MODES:
        return None
    target, query = env.get("JF_RUN_TARGET"), env.get("JF_RUN_QUERY")
    if mode == "score" and (not isinstance(target, str) or not FIND_RUN_ID.fullmatch(target) or target == run):
        return None
    if mode == "alerts" and not alert_query_ok(query):
        return None
    return FindContext(run, mode, target if mode == "score" else None, query if mode == "alerts" else None)


def find_files(run: str, mode: str, target: str | None) -> tuple[list[str], list[str]]:
    """(files the mode may read, files it may write), relative to the project folder. The model's own output files are numbered and fixed; `request.json`
    and `candidates.json` belong to `jf` and the manager and are never writable. Repeats findReadTools and findWriteTools in local/lib/runner-config.ts."""
    folder = f"tracker/candidates/{run}"
    postings = [f"{folder}/posting-{n}.json" for n in range(1, FIND_POSTING_SLOTS + 1)]
    mails = [f"{folder}/mail-{n}.txt" for n in range(1, FIND_MAIL_SLOTS + 1)]
    writes = {"alerts": postings + mails, "boards": [], "free": postings, "score": postings, "link": [f"{folder}/link.txt"], "links": [f"{folder}/links.json"]}[mode]
    reads = [FIND_COMMAND_FILE, f"{folder}/request.json", *writes]
    if mode in FIND_CRITERIA_MODES:
        reads.append(FIND_CRITERIA_FILE)
    if mode == "score" and target:
        reads.append(f"tracker/candidates/{target}/candidates.json")
    return reads, writes


def _slots(count: int) -> str:
    return "|".join(str(n) for n in range(count, 0, -1))


def patterns(find: FindContext) -> list[str]:
    """Exactly the commands of one mode (`.claude/commands/jf-find-jobs-headless.md`). No validate or index: a find run has neither."""
    run, folder = re.escape(find.run), re.escape(f"tracker/candidates/{find.run}")
    posting = rf"{folder}/posting-(?:{_slots(FIND_POSTING_SLOTS)})\.json"
    mail = rf"{folder}/mail-(?:{_slots(FIND_MAIL_SLOTS)})\.txt"
    return {
        "boards": [rf"uv run jf fetch-ats --candidates {run}"],
        "alerts": ["uv run jf gmail-query alerts", rf"uv run jf candidates add --run {run} --json {posting}", rf"uv run jf linkedin-ids {mail}"],
        "free": [rf"uv run jf candidates add --run {run} --json {posting}"],
        "score": [rf"uv run jf candidates score --run {run} --json {posting}"],
        "link": [rf"uv run jf candidates suggest-link --run {run}"],
        "links": [rf"uv run jf candidates suggest-links --run {run}"],
    }[find.mode]


def command_problem(command: str, find: FindContext, env) -> str | None:
    """A file named on the command line must be that exact path, not a symbolic link or inside one."""
    named = re.search(rf"(tracker/candidates/{re.escape(find.run)}/(?:posting|mail)-[0-9]+\.(?:json|txt))", command)
    wanted = os.path.join(project_dir(env), named.group(1)) if named else None
    return f"{named.group(1)} is, or sits inside, a symbolic link" if wanted and os.path.realpath(wanted) != wanted else None


# ---- the web ------------------------------------------------------------------------------------------------------------------


def _host_shape_problem(host: str) -> str | None:
    """A public-looking host name (already lower-cased): dotted labels of letters, digits and hyphens whose last label is a name, never an address in any spelling."""
    if host == "" or len(host) > 253:
        return "the host name is empty or too long"
    labels = host.split(".")
    if len(labels) < 2:
        return "the host is a single label (localhost, an intranet name), not a public name"
    if not all(HOST_LABEL_RE.fullmatch(label) for label in labels):
        return "the host is not a plain name (letters, digits and hyphens between single dots)"
    if not HOST_TLD_RE.fullmatch(labels[-1]):
        return "the host ends in something that is not a top-level name, which is how an IP address looks in every spelling"
    return None


def _host_target_problem(host: str) -> str | None:
    """Names a run never opens: an address in a name, the local machine and network, wildcard-DNS names that point at it, and LinkedIn."""
    if EMBEDDED_ADDRESS_RE.search(host):
        return "the host name contains an IP address"
    for suffixes, why in ((LOCAL_SUFFIXES, "a local or private name"), (WILDCARD_LOOPBACK_SUFFIXES, "a wildcard-DNS name that points at the local machine")):
        if any(host == suffix or host.endswith(f".{suffix}") for suffix in suffixes):
            return f"the host is {why}"
    if platforms.is_linkedin_host(host):  # AGENTS.md: no headless run touches LinkedIn; the registrable label decides, under any top-level name
        return "the host is LinkedIn, which a headless run never opens"
    return None


def _url_problem(url) -> str | None:
    """Why this address may not be fetched, or None. Parsed here, not by a library, so the text the CLI sends is the text judged."""
    if not isinstance(url, str) or not 0 < len(url) <= MAX_FETCH_URL:
        return f"the url is missing or longer than {MAX_FETCH_URL} characters"
    if not NON_SPACE_ASCII.fullmatch(url) or "\\" in url:
        return "the url has a space, a control character, a backslash or a non-ASCII character"
    match = URL_RE.fullmatch(url)
    if match is None:
        return "the url is not an http:// or https:// address"
    authority, _path, query, fragment = match.groups()
    if "[" in authority:
        return "the url names an IPv6 address"
    if "@" in authority:
        return "the url carries credentials"
    host, colon, port = authority.lower().partition(":")
    if colon and port not in FETCH_PORTS:
        return "the url names a port other than 80 or 443"
    if problem := _host_shape_problem(host) or _host_target_problem(host):
        return problem
    if len(query or "") + len(fragment or "") > MAX_FETCH_QUERY:
        return f"the url's query and fragment together are longer than {MAX_FETCH_QUERY} characters"
    return None


def _domain_list_problem(tool_input, key: str) -> str | None:
    """`allowed_domains` or `blocked_domains` when present: at most 20 plain host names. The allowed list may not name a place a run never opens."""
    if key not in tool_input:
        return None
    names = tool_input[key]
    if not isinstance(names, list) or len(names) > MAX_SEARCH_DOMAINS:
        return f"{key} is a list of at most {MAX_SEARCH_DOMAINS} host names"
    for name in names:
        if not isinstance(name, str) or not NON_SPACE_ASCII.fullmatch(name) or _host_shape_problem(name.lower()):
            return f"{key} holds something that is not a plain host name"
        if key == "allowed_domains" and (problem := _host_target_problem(name.lower())):
            return f"{key}: {problem}"
    return None


def _web_problem(tool: str, tool_input) -> str | None:
    if not isinstance(tool_input, dict):
        return f"the {tool} call has no input object"
    if tool == "WebFetch":
        if not {"url", "prompt"} <= set(tool_input) or set(tool_input) - {"url", "prompt", "offset"}:
            return "a fetch carries url and prompt, and optionally the integer paging offset"
        offset = tool_input.get("offset", 0)
        if not isinstance(offset, int) or isinstance(offset, bool) or not 0 <= offset <= MAX_FETCH_OFFSET:
            return f"a fetch offset is an integer from 0 to {MAX_FETCH_OFFSET}"
        if not plain_text(tool_input["prompt"], MAX_FETCH_PROMPT, allow_newlines=True):
            return f"a fetch prompt is plain text of at most {MAX_FETCH_PROMPT} characters"
        return _url_problem(tool_input["url"])
    if not {"query", "mode"} <= set(tool_input) or set(tool_input) - {"query", "mode", "allowed_domains", "blocked_domains"}:
        return "a web search carries query, the mode and optionally allowed_domains and blocked_domains"
    if tool_input["mode"] != SEARCH_MODE:
        return f"a web search runs in {SEARCH_MODE} mode (the extended search costs several times as much)"
    if not plain_text(tool_input["query"], MAX_SEARCH_QUERY, allow_newlines=False):
        return f"a web search query is one line of plain text of at most {MAX_SEARCH_QUERY} characters"
    return _domain_list_problem(tool_input, "allowed_domains") or _domain_list_problem(tool_input, "blocked_domains")


def web_denial(tool: str, payload, find) -> str | None:
    """WebFetch and WebSearch: a find-jobs run in free, link or links mode, and then only the fields and the values above."""
    if find is None or find.mode not in FIND_WEB_MODES:
        return f"{PREFIX}only a find-jobs run in free, link or links mode may use the web"
    problem = _web_problem(tool, payload.get("tool_input"))
    return f"{PREFIX}{problem}" if problem else None


# ---- the files ----------------------------------------------------------------------------------------------------------------


def _fold(text: str) -> str:
    """Compatibility-normalised, case-folded: names the reason for a refusal (a different case or Unicode spelling of an allowed path). Never what is allowed: that is an exact match."""
    return unicodedata.normalize("NFKC", text).casefold()


def _resolved_path(raw) -> str | None:
    """The real path of a `file_path`, or None when the hook cannot be sure it is the path the CLI opens: it must be a printable absolute path already in normal form
    (so no `~` for the CLI to expand, no relative path for the CLI to resolve against its own working directory, no `..` or `.` or repeated or trailing slash).
    A relative path reaches here only from a check-email Write, which `runner_bash_guard._against_project` has already joined to the project folder, and only when
    the payload's `cwd` was that folder."""
    if not isinstance(raw, str) or raw == "" or len(raw) > MAX_PATH_CHARS or not raw.isprintable():
        return None
    if not os.path.isabs(raw) or raw != os.path.normpath(raw) or raw.startswith("//"):  # POSIX leaves a leading // to the implementation, and normpath keeps it
        return None
    try:
        return os.path.realpath(raw)
    except (OSError, ValueError, RuntimeError):
        return None


def _is_int(value, low: int) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and low <= value <= MAX_SAFE_INT


def _read_field_problem(tool_input) -> str | None:
    """The optional fields of the Read schema, each with its type: offset (integer from 0), limit (integer from 1), pages (a short string), allow_large (a boolean)."""
    if "offset" in tool_input and not _is_int(tool_input["offset"], 0):
        return "offset is an integer from 0"
    if "limit" in tool_input and not _is_int(tool_input["limit"], 1):
        return "limit is an integer from 1"
    pages = tool_input.get("pages", "1")
    if not isinstance(pages, str) or not 0 < len(pages) <= MAX_PAGES_CHARS or not pages.isprintable():
        return f"pages is a short printable string (at most {MAX_PAGES_CHARS} characters)"
    if "allow_large" in tool_input and not isinstance(tool_input["allow_large"], bool):
        return "allow_large is true or false"
    return None


def exact_file_problem(tool: str, tool_input, reads: list[str], writes: list[str], env, who: str, scope: str) -> str | None:
    """Why this Read or Write call is refused, or None. The one judgement every kind with exact files shares: the call's fields, then a `file_path` that is absolute and in
    normal form, resolved with symbolic links followed, equal to one of `reads` (Read) or `writes` (Write), which are relative to the project folder. `who` and `scope`
    only word the refusal ("a find run in free mode", "its own mode's files"). The doctor run (runner_bash_guard.py) calls this with its one command file and no writes."""
    fields = {"file_path", "offset", "limit", "pages", "allow_large"} if tool == "Read" else {"file_path", "content"}
    if not isinstance(tool_input, dict) or "file_path" not in tool_input or set(tool_input) - fields:
        return f"a {tool} call carries a file_path and only these fields: {', '.join(sorted(fields))}"
    if tool == "Read":
        problem = _read_field_problem(tool_input)
    else:
        problem = None if isinstance(tool_input.get("content"), str) else "a Write call carries file_path and a content string"
    if problem:
        return problem
    resolved = _resolved_path(tool_input["file_path"])
    if resolved is None:
        return "the file_path is not a usable path: it must be an absolute path in normal form (no ~, .., ., repeated or trailing slash)"
    base = project_dir(env)
    allowed = [os.path.join(base, relative) for relative in (reads if tool == "Read" else writes)]
    if resolved in allowed:
        return None
    spelling = " (a different spelling of one of them is no allowed path either)" if _fold(resolved) in {_fold(path) for path in allowed} else ""
    return f"{who} {'reads' if tool == 'Read' else 'writes'} only {scope}, and this path is not one of them{spelling}"


def _file_problem(tool: str, tool_input, find: FindContext, env) -> str | None:
    if tool == "Edit":
        return "a find run edits no file; it writes whole scratch files"
    reads, writes = find_files(find.run, find.mode, find.target)
    return exact_file_problem(tool, tool_input, reads, writes, env, f"a find run in {find.mode} mode", "its own mode's files")


def file_denial(tool: str, payload, find: FindContext, env) -> str | None:
    """Read, Write and Edit of a find-jobs run. The resolved path must equal one of the mode's files in this exact spelling; everything else is refused."""
    problem = _file_problem(tool, payload.get("tool_input"), find, env)
    return f"{PREFIX}{problem}" if problem else None
