"""Application record tooling: ATS detection, fields.yaml intake, `apply-record` and `cover-pdf`."""
from __future__ import annotations

import html
import ipaddress
import os
import re
import shutil
import sys
import tempfile
from datetime import date
from pathlib import Path
from typing import NamedTuple
from urllib.parse import parse_qs, unquote, urlsplit

import yaml

from . import bank, frontmatter, platforms, render, store, validate
from .frontmatter import Doc
from .model import APPLY_METHODS

EXIT_OK, EXIT_FINDINGS = 0, 1
RECORD_SUBJECT = "Application submitted"
RECORD_CHANNEL = "ats-form"
RECORD_SUPPORT_FILES = validate.RECORD_FILES
# What stands in place of a pay figure in fields.yaml and in the logged body. Mirrored by COMP_WITHHELD_PLACEHOLDER in
# local/lib/ext-input.ts (extension/test/safety.test.js pins the two together).
COMP_WITHHELD = "[withheld: comp]"
# A record the extension made from the answers it read back before the applicant pressed Submit (the one-tap record of the
# "Looks submitted" banner) says so in its body. `basis` is optional in fields.yaml; without it the body is unchanged.
PRE_SUBMIT_BASIS = "pre-submit"
PRE_SUBMIT_LINE = "Answers were read back from the page before Submit, at the last Fill and attach."
# Defense in depth for the logged message body: a pay-like answer is not repeated there (wide on purpose; a false hit only
# hides a value). fields.yaml is narrower: it keeps what was submitted except the owner's comp figure (withhold_comp).
# Pay words always count, on the label as written. "base", "requirement(s)", "expected" and "expectation(s)" count too,
# except inside a few phrases that are plainly about something else ("Expected start date", "Preferred base location",
# "Visa requirements", "meet the minimum requirements"); those phrases are removed before only the ambiguous words are
# looked for, so a pay word never disappears with them. A false hit only hides a value, a miss would print a pay answer.
_PAY_WORDS = re.compile(
    r"\b(?:salary|salaries|compensation|comp|remuneration|pay|desired pay|ote|target cash|income|ctc|wages?|earnings?"
    r"|(?:hourly|daily|day|bill(?:ing)?|pay) rates?|(?:compensation|salary|total|benefits?|relocation) package)\b"
)
_AMBIGUOUS_PAY_WORDS = re.compile(r"\b(?:base|requirements?|expected|expectations?)\b")
_NOT_PAY_PHRASE = re.compile(
    r"\bexpected\s+(?:(?:start(?:ing)?|graduation|completion|joining|end)\s+)?date\b"
    r"|\bexpected\s+to\s+(?:learn|travel|relocate|start|join|work|commute|graduate)\b"
    r"|\bbase\s+locations?\b|\bbased\s+(?:(?:in|at)\s+)?(?:location|city|country|office)\b"
    r"|\b(?:visa|degree|education(?:al)?|eligibility|travel|language|security|clearance|experience|skills?)\s+requirements?\b"
    r"|\bmeet\b(?:(?!\b(?:base|expected|expectations?)\b)[^?.]){0,80}?\brequirements?\b"
)


class _PayLabel:
    """`COMP_LABEL.search(text)`: is this (lowercased) label and bank key pay-like? A match object or None, like a regex."""

    def search(self, text: str):
        return _PAY_WORDS.search(text) or _AMBIGUOUS_PAY_WORDS.search(_NOT_PAY_PHRASE.sub(" ", text))


COMP_LABEL = _PayLabel()
_RESUME_NAME = re.compile(r"^(?P<prefix>.+)-Resume-(?P<company>.+)\.pdf$")
LINKEDIN = "linkedin"
CUSTOM = "custom"
GREENHOUSE_PARAM = "gh_jid"
AVATURE_PATH = "/careersmarketplace"

# (vendor, host suffixes). A host matches when it equals a suffix or ends with "." + suffix.
HOST_TABLE: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("greenhouse", ("greenhouse.io",)),
    ("ashby", ("ashbyhq.com",)),
    ("lever", ("lever.co",)),
    ("workday", ("myworkdayjobs.com", "myworkdaysite.com", "myworkday.com")),
    ("smartrecruiters", ("smartrecruiters.com",)),
    ("icims", ("icims.com",)),
    ("taleo", ("taleo.net",)),
    ("oracle", ("oraclecloud.com",)),
    ("successfactors", ("successfactors.com", "successfactors.eu")),
    ("avature", ("avature.net",)),
    (LINKEDIN, ("linkedin.com",)),
)

COVER_CSS = (
    "@page { size: letter; margin: 0.9in 1in; }"
    " body { font-family: Georgia, 'Times New Roman', serif; font-size: 11pt; line-height: 1.45; color: #111; }"
    " p { margin: 0 0 1em; }"
)


def _today() -> date:
    override = os.environ.get("JF_TODAY")
    return date.fromisoformat(override) if override else date.today()


def detect_vendor(url: str) -> str:
    """ATS vendor for a posting URL, or "custom" when no host or path rule matches."""
    try:
        parts = urlsplit(url.strip())
        host = (parts.hostname or "").lower()
        query = parse_qs(parts.query)
    except ValueError:
        return CUSTOM
    for vendor, suffixes in HOST_TABLE:
        if any(host == s or host.endswith("." + s) for s in suffixes):
            return vendor
    if AVATURE_PATH in parts.path.lower():
        return "avature"
    # A company-hosted careers page that embeds a Greenhouse form carries the job id as gh_jid.
    return "greenhouse" if GREENHOUSE_PARAM in query else CUSTOM


def pick_url(urls: list[str]) -> str | None:
    """First non-LinkedIn URL, else the first URL, else None."""
    if not urls:
        return None
    return next((u for u in urls if detect_vendor(u) != LINKEDIN), urls[0])


# Application-form URLs: a posting page on these vendors has a separate form page. (host suffix, posting path,
# suffix to add). Pinned for Ashby and Lever only; every other vendor opens the posting. The same two rules live in
# local/lib/apply-url.ts and extension/src/apply-url.js, and tests/fixtures/apply-url/cases.json drives all three.
_POSTING_PATH = re.compile(r"/[^/]+/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/?")
FORM_URL_RULES: tuple[tuple[str, re.Pattern, str], ...] = (
    ("ashbyhq.com", _POSTING_PATH, "/application"),
    ("lever.co", _POSTING_PATH, "/apply"),
)
_DEFAULT_PORTS = {"http": 80, "https": 443}
_SCHEME = re.compile(r"([A-Za-z][A-Za-z0-9+.\-]*):")
_STRIP = "".join(chr(i) for i in range(0x21))  # WHATWG trims C0 controls and space around the input
_FORBIDDEN_HOST = frozenset(" #/:<>?@[\\]^|%") | frozenset(chr(i) for i in range(0x20)) | {"\x7f"}
# Characters WHATWG percent-encodes (besides controls and non-ASCII) in each part of a special-scheme URL.
_ENCODE_PATH, _ENCODE_QUERY, _ENCODE_FRAGMENT = frozenset(' "#<>?`{}^'), frozenset(' "#<>\''), frozenset(' "<>`')


class _Http(NamedTuple):
    """A parsed http(s) URL. `query` and `fragment` are None when absent ("" means a bare "?" or "#", which href keeps)."""

    scheme: str
    host: str
    port: int | None
    path: str
    query: str | None
    fragment: str | None

    @property
    def href(self) -> str:
        port = f":{self.port}" if self.port is not None and self.port != _DEFAULT_PORTS[self.scheme] else ""
        query = "" if self.query is None else f"?{self.query}"
        fragment = "" if self.fragment is None else f"#{self.fragment}"
        return f"{self.scheme}://{self.host}{port}{self.path}{query}{fragment}"


def _encode(text: str, unsafe: frozenset[str]) -> str:
    out = []
    for ch in text:
        if ch in unsafe or ord(ch) < 0x20 or ord(ch) > 0x7E:
            out.append("".join(f"%{b:02X}" for b in ("�" if "\ud800" <= ch <= "\udfff" else ch).encode("utf-8")))
        else:
            out.append(ch)
    return "".join(out)


def _dot_segments(path: str) -> str:
    out: list[str] = []
    segments = path.split("/")[1:]
    for i, segment in enumerate(segments):
        last = i == len(segments) - 1
        lowered = segment.lower()
        if lowered in ("..", ".%2e", "%2e.", "%2e%2e"):
            if out:
                out.pop()
            if last:
                out.append("")
        elif lowered in (".", "%2e"):
            if last:
                out.append("")
        else:
            out.append(segment)
    return "/" + "/".join(out)


def _parse_host(authority: str) -> tuple[str, int | None] | None:
    host, port_text = authority, ""
    if authority.startswith("["):
        inner, bracket, rest = authority[1:].partition("]")
        if not bracket or (rest and not rest.startswith(":")):
            return None
        try:
            host = f"[{ipaddress.IPv6Address(inner).compressed}]"
        except ValueError:
            return None
        port_text = rest[1:]
    else:
        host, _, port_text = authority.partition(":")
        host = unquote(host).lower()
        try:
            host = host if host.isascii() else host.encode("idna").decode("ascii")
        except UnicodeError:
            return None
        if not host or any(ch in _FORBIDDEN_HOST for ch in host):
            return None
    if port_text and not (port_text.isascii() and port_text.isdigit() and int(port_text) <= 65535):
        return None
    return host, int(port_text) if port_text else None


def _parse_http(raw) -> _Http | None:
    """Parse an http(s) URL the way the TS and JS copies do with `new URL`, or None when that would throw or the URL is not
    http(s), has no host or carries credentials. Normalised like URL.href: scheme and host lowercase, backslashes as slashes,
    dot segments resolved, default port dropped, unsafe characters percent-encoded, an empty path becomes "/"."""
    if not isinstance(raw, str):
        return None
    text = raw.strip(_STRIP).translate({9: None, 10: None, 13: None})
    match = _SCHEME.match(text)
    if not match or match.group(1).lower() not in _DEFAULT_PORTS:
        return None
    scheme = match.group(1).lower()
    rest = text[match.end():].lstrip("/\\")  # a special scheme tolerates any number of slashes after the colon
    rest, hash_sep, fragment = rest.partition("#")
    rest, query_sep, query = rest.partition("?")
    cut = next((i for i, ch in enumerate(rest) if ch in "/\\"), len(rest))
    authority, path = rest[:cut], rest[cut:].replace("\\", "/")
    userinfo, at_sep, authority = authority.rpartition("@")
    if at_sep and userinfo not in ("", ":"):
        return None
    parsed_host = _parse_host(authority)
    if parsed_host is None:
        return None
    host, port = parsed_host
    return _Http(
        scheme, host, port, _encode(_dot_segments(path), _ENCODE_PATH) if path else "/",
        _encode(query, _ENCODE_QUERY) if query_sep else None, _encode(fragment, _ENCODE_FRAGMENT) if hash_sep else None,
    )


def form_url(url: str) -> str:
    """The application-form URL for a posting URL on Ashby or Lever; every other URL comes back unchanged.

    Behaves like the TS/JS copies, which parse with the URL class (see `_parse_http`): only a clean http(s) URL is a
    candidate, a rewritten URL comes back normalised like URL.href, and only its path changes, so query and fragment are
    kept. A URL already on the form page matches no rule, so the function is idempotent.
    """
    parsed = _parse_http(url)
    if parsed is None:
        return url
    for host_suffix, pattern, suffix in FORM_URL_RULES:
        if (parsed.host == host_suffix or parsed.host.endswith("." + host_suffix)) and pattern.fullmatch(parsed.path):
            return parsed._replace(path=parsed.path.rstrip("/") + suffix).href
    return url


def usable_apply_url(meta: dict) -> str | None:
    """The URL the Apply button opens, or None when there is none: `apply_url` when it is a clean http(s) URL (even on LinkedIn),
    else the first clean `urls` entry that is not on LinkedIn, opened on its application form (`form_url`). A pending
    `apply_url_suggested` is not a link until the owner confirms it. Python twin of `applicationUrl` in local/lib/apply-url.ts;
    tests/fixtures/apply-url/cases.json drives both."""
    explicit = _parse_http(meta.get("apply_url"))
    if explicit:
        return explicit.href
    urls = meta.get("urls")
    for raw in urls if isinstance(urls, list) else []:
        parsed = _parse_http(raw)
        if parsed and not platforms.is_linkedin_host(parsed.host):
            return form_url(parsed.href)
    return None


def _write_job(job_dir: Path, meta: dict, body: str) -> None:
    errors = validate.validate_job(meta)
    if errors:
        raise store.TrackerError(f"{job_dir.name}: " + "; ".join(errors))
    frontmatter.write(job_dir / "job.md", Doc(meta, body))


def cmd_ats_detect(root: Path, args) -> int:
    job_dir = store.resolve_job(root, args.job)
    doc = store.read_job(job_dir)
    urls = doc.meta.get("urls")
    url = pick_url([u for u in urls if isinstance(u, str)] if isinstance(urls, list) else [])
    if url is None:
        print(f"error: {job_dir.name} has no url", file=sys.stderr)
        return EXIT_FINDINGS
    vendor = detect_vendor(url)
    changes: dict = {}
    if doc.meta.get("ats") != vendor:
        changes["ats"] = vendor
    # The apply URL is the company ATS posting: a recognised ATS vendor (not LinkedIn, not "custom": that may be an
    # aggregator or tracking link; the extension's bind flow sets a custom page), an http(s) URL, and a set value is
    # not overwritten.
    if vendor not in (LINKEDIN, CUSTOM) and url.startswith(("http://", "https://")) and not doc.meta.get("apply_url"):
        changes["apply_url"] = form_url(url)
        changes["apply_url_source"] = "posting"
        if doc.meta.get("apply_url_suggested"):
            changes["apply_url_suggested"] = None
    if changes:
        _write_job(job_dir, {**doc.meta, **changes, "updated": _today()}, doc.body)
    print(vendor)
    return EXIT_OK


# ---- apply-record ---------------------------------------------------------------

def _load_fields(path: Path) -> dict:
    try:
        doc = yaml.safe_load(path.read_text(encoding="utf-8"))
    except yaml.YAMLError as exc:
        raise store.TrackerError(f"{path.name}: not valid YAML ({' '.join(str(exc).split())})") from exc
    if not isinstance(doc, dict):
        raise store.TrackerError(f"{path.name}: must be a YAML mapping")
    return doc


def _cell(value) -> str:
    text = " ".join(str(value).split()) if not isinstance(value, bool) else str(value).lower()
    return text.replace("|", "\\|")


def _shown_value(row: dict) -> str:
    text = f"{row.get('label', '')} {row.get('canonical_key') or ''}".lower().replace("_", " ")
    if COMP_LABEL.search(text) and validate.has_value(row.get("value")):
        return COMP_WITHHELD
    value = row.get("value")
    return "" if value is None else _cell(", ".join(map(str, value)) if isinstance(value, list) else value)


def _never(_text: str) -> bool:
    return False


def _key_form(key) -> str:
    return str(key or "").strip().lower().replace("_", "-")


def _comp_screen(root: Path):
    """(comp bank keys, does-this-text-hold-the-figure, was the figure checkable). No bank means nothing to match. A bank
    that cannot be read, or a comp entry with no figure on this machine, reports the figure as not checkable, so the
    caller fails closed."""
    from . import localdata  # localdata imports a lot; this module is imported early

    if not (root / bank.BANK_PATH).is_file():
        return frozenset(), _never, True
    try:
        keys = frozenset(_key_form(e.key) for e in bank.load_bank(root).entries if e.comp)
    except bank.BankError:
        return frozenset(), _never, False
    try:
        holds_figure = localdata.comp_literal_matcher(root)
        # "No figure, by choice" (`jf bank set-comp --none`) lets the scans run with nothing to match; here it stays unchecked, so a pay
        # answer typed into a form is still withheld (nothing can tell it from the figure the person may type later).
        if any(not str(e.value or "").strip() for e in bank.load_merged(root).entries if e.comp):
            return keys, holds_figure, False
        return keys, holds_figure, True
    except bank.BankError:
        return keys, _never, False


def _texts(value) -> list[str]:
    scalars = [str(v) for v in value] if isinstance(value, list) else [] if value is None else [str(value)]
    return [*scalars, " ".join(scalars)]


def withhold_comp(root: Path, doc: dict) -> tuple[dict, int]:
    """The fields document with the owner's comp figure removed: a row whose bank key is a comp entry, or whose value holds
    the figure in any spelling the draft scan knows, gets COMP_WITHHELD as its value. When the figure cannot be checked (no
    private answers file on this machine) every pay-like row (COMP_LABEL) is withheld too. Returns the document and the
    number of rows changed; the document is the same object when nothing changed."""
    keys, holds_figure, checked = _comp_screen(root)
    rows, changed = [], 0
    for row in doc["fields"]:
        value = row.get("value")
        pay_like = COMP_LABEL.search(f"{row.get('label', '')} {row.get('canonical_key') or ''}".lower().replace("_", " "))
        hit = validate.has_value(value) and (
            _key_form(row.get("canonical_key")) in keys
            or any(holds_figure(t) for t in _texts(value))
            or (not checked and pay_like is not None)
        )
        rows.append({**row, "value": COMP_WITHHELD} if hit else row)
        changed += hit
    return ({**doc, "fields": rows} if changed else doc), changed


def render_record_body(doc: dict) -> str:
    """Readable table of every submitted field with its value, source and read-back state."""
    rows = doc["fields"]
    lines = [f"Application submitted via {doc['ats']} form: {doc['form_url']}"]
    if doc.get("basis") == PRE_SUBMIT_BASIS:
        lines.append(PRE_SUBMIT_LINE)
    if doc.get("requisition_id"):
        lines.append(f"Requisition: {doc['requisition_id']}")
    lines += [f"Cover letter: {doc['cover_letter']}", "", "| Field | Type | Value | Source | Read back |", "|---|---|---|---|---|"]
    for row in rows:
        read_back = "yes" if row["read_back"] else "no"
        lines.append(f"| {_cell(row['label'])} | {row['type']} | {_shown_value(row)} | {row['source']} | {read_back} |")
    assumed = [_cell(row["label"]) for row in rows if row["source"] == "assumed"]
    if assumed:
        lines += ["", "Assumed (not read back from the form):", *[f"- {label}" for label in assumed]]
    return "\n".join(lines) + "\n"


def _submission_link(meta: dict, doc: dict, method: str) -> dict:
    """The apply_url fields for an ATS submission whose form URL is an http(s) link, when the job has no link yet.
    `save_link: false` in the fields document (the extension sends it for a page matched by company name alone) keeps the form
    URL in the record but out of the job's link."""
    form = doc.get("form_url")
    if method != "ats" or meta.get("apply_url") or not isinstance(form, str) or doc.get("save_link") is False:
        return {}
    if not form.strip().startswith(("http://", "https://")):
        return {}
    return {"apply_url": form.strip(), "apply_url_source": "submission"}


def _dry_run_status(job_dir: Path, meta: dict, method: str, on: date, extra: dict | None = None) -> None:
    """Run the real status change on a scratch copy of job.md so an illegal move or invalid job fails before any write."""
    if meta.get("status") == "applied":
        return
    with tempfile.TemporaryDirectory() as tmp:
        scratch = Path(tmp)
        copy = store.jobs_dir(scratch) / job_dir.name
        copy.mkdir(parents=True)
        shutil.copyfile(job_dir / "job.md", copy / "job.md")
        store.set_status(scratch, job_dir.name, "applied", on, {"apply_method": method, **(extra or {})})


def record_readiness(job_dir: Path, cover_letter: str = "file") -> list[str]:
    """What the application record still lacks in job_dir; an empty list means it is ready."""
    errors = validate.resume_pdf_errors(job_dir) + validate.missing_file_errors(job_dir, RECORD_SUPPORT_FILES)
    if cover_letter != "none":
        errors += validate.cover_txt_errors(job_dir)
    return errors


def _precheck(job_dir: Path, meta: dict, doc: dict, method: str, on: date) -> None:
    """Every precondition, so a failure leaves nothing behind."""
    errors = [f"fields: {e}" for e in validate.validate_fields_doc(doc, meta.get("source_ids"))]
    if errors:
        raise store.TrackerError("; ".join(errors))
    errors = record_readiness(job_dir, doc["cover_letter"])
    if errors:
        raise store.TrackerError(f"{job_dir.name}: " + "; ".join(errors))
    if not isinstance(meta.get("company"), str) or not meta["company"].strip():
        raise store.TrackerError(f"{job_dir.name}: job.md has no company")
    _dry_run_status(job_dir, meta, method, on, _submission_link(meta, doc, method))


def _record_exists(job_dir: Path, body: str) -> bool:
    for path in sorted((job_dir / "messages").glob("*.md")):
        try:
            existing = frontmatter.read(path)
        except frontmatter.SKIPPABLE:
            continue
        meta = existing.meta
        if (meta.get("channel"), meta.get("subject"), meta.get("direction")) == (RECORD_CHANNEL, RECORD_SUBJECT, "out"):
            if existing.body.strip() == body.strip():
                return True
    return False


def record_application(root: Path, job_ref: str, fields_file: Path, method: str, on: date) -> list[str]:
    """Check every precondition (including a dry run of the status change), then write. Returns the status lines."""
    job_dir = store.resolve_job(root, job_ref)
    meta = store.read_job(job_dir).meta
    doc = _load_fields(fields_file)
    _precheck(job_dir, meta, doc, method, on)
    doc, withheld = withhold_comp(root, doc)  # the figure never reaches fields.yaml or the logged body
    body = render_record_body(doc)
    target = job_dir / validate.FIELDS_FILE
    if withheld:
        target.write_text(yaml.safe_dump(doc, sort_keys=False, allow_unicode=True), encoding="utf-8")
    elif fields_file.resolve() != target.resolve():
        shutil.copyfile(fields_file, target)
    if _record_exists(job_dir, body):
        lines = [f"exists: message for {job_dir.name}"]
    else:
        path, created = store.add_message(
            root, job_dir.name, direction="out", channel=RECORD_CHANNEL, on=on,
            counterpart=f"{meta['company']} careers", subject=RECORD_SUBJECT, body=body,
        )
        lines = [f"{'created' if created else 'exists'}: {path.relative_to(root)}"]
    if meta.get("status") != "applied":  # one write: the status and, for an ATS form, the link it went through
        store.set_status(root, job_dir.name, "applied", on, {"apply_method": method, **_submission_link(meta, doc, method)})
    from . import formplan_user  # late import: it pulls in the form-plan checks, which this module does not otherwise need

    formplan_user.clear_after_write(root, job_dir.name)  # the record holds what matters; a plan for the form is spent
    return [*lines, f"applied: {job_dir.name} ({method})"]


def cmd_apply_record(root: Path, args) -> int:
    from . import cli  # late import: cli imports this module

    on = date.fromisoformat(args.date) if args.date else _today()
    for line in record_application(root, args.job, Path(args.fields_file), args.method, on):
        print(line)
    job = store.resolve_job(root, args.job).name
    code = cli.cmd_validate(root, args)
    cli.cmd_index(root, args)
    print(f"git add tracker/jobs/{job} tracker/INDEX.md")
    return code


# ---- cover-pdf ------------------------------------------------------------------

def cover_html(text: str) -> str:
    """Cover text as a printable page: HTML escaped, blank lines split paragraphs, single newlines kept."""
    paragraphs = [p for p in re.split(r"\n\s*\n", text.replace("\r\n", "\n").strip()) if p.strip()]
    body = "\n".join("<p>" + "<br>\n".join(html.escape(line) for line in p.strip().splitlines()) + "</p>" for p in paragraphs)
    return f"<!doctype html><html><head><meta charset=\"utf-8\"><style>{COVER_CSS}</style></head><body>\n{body}\n</body></html>"


def _cover_pdf_name(job_dir: Path) -> str:
    errors = validate.resume_pdf_errors(job_dir)
    if errors:
        raise store.TrackerError(f"{job_dir.name}: {errors[0]} (the cover PDF takes its name from it)")
    resume = next(job_dir.glob(validate.RESUME_PDF_GLOB)).name
    match = _RESUME_NAME.match(resume)
    if not match:
        raise store.TrackerError(f"{job_dir.name}: cannot read Prefix and Company from {resume}")
    return f"{match['prefix']}-Cover-Letter-{match['company']}.pdf"


def cmd_cover_pdf(root: Path, args) -> int:
    job_dir = store.resolve_job(root, args.job)
    store.read_job(job_dir)
    name = _cover_pdf_name(job_dir)
    cover = job_dir / "cover.md"
    if not cover.is_file():
        raise store.TrackerError(f"{job_dir.name}: cover.md is missing")
    text = cover.read_text(encoding="utf-8")
    if not text.strip():
        raise store.TrackerError(f"{job_dir.name}: cover.md is empty")
    pdf = job_dir / name
    with tempfile.TemporaryDirectory() as tmp:
        page = Path(tmp) / "cover.html"
        page.write_text(cover_html(text), encoding="utf-8")
        render.html_to_pdf(page, pdf)
    print(f"{pdf.relative_to(root)} ({render.page_count(pdf)} page(s))")
    return EXIT_OK


def add_commands(sub) -> None:
    """Register this module's `jf` subcommands on the top-level subparsers."""
    p = sub.add_parser("ats-detect", help="detect the ATS vendor from the job's URLs and store it as job.md `ats`")
    p.add_argument("job")
    p.set_defaults(func=cmd_ats_detect)
    p = sub.add_parser("apply-record", help="record a confirmed submission: fields.yaml, message, status, validate, index")
    p.add_argument("job")
    p.add_argument("--fields-file", required=True, help="fields.yaml built from the form read-back")
    p.add_argument("--method", required=True, choices=APPLY_METHODS)
    p.add_argument("--date", help="submission date YYYY-MM-DD (default: today)")
    p.set_defaults(func=cmd_apply_record)
    p = sub.add_parser("cover-pdf", help="render cover.md to <Prefix>-Cover-Letter-<Company>.pdf next to the resume")
    p.add_argument("job")
    p.set_defaults(func=cmd_cover_pdf)
