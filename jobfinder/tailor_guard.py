"""`jf tailor-guard <job>`: the guard for a headless draft, with one fixed set of files and no excerpts.

`jf guard <path>...` opens any path and prints the offending excerpt, so allowing it to a headless run would let the run
read `profile/private-comp.md` through it and see the comp figures in the excerpt. This command takes one job id (validated;
no path), reads exactly the draft files in that job's folder, and prints `file: rule` (or `file: line N: rule`) and nothing
from the text itself. Exit codes: 0 clean, 1 findings, 2 error.

It checks the same things `jf tailor-finalize` and `jf validate` check: the outbound guard on `resume.html`, `resume.md`,
`cover.md` and `link-intro.txt` (with the link placeholder filled in); the static HTML check on `resume.html`; `case.yaml` as
`jf validate` reads it (budgets, the guard on `why`, `need`, `evidence` and each page-only `highlights` `text`, verbatim `source` quotes, never the guard on the
quotes themselves); `claims.md` only for having at least one row that cites a fact-sheet quote; and the top section of
`resume.md` and `resume.html` (`highlights-heading`: it must read `Highlights for <job title>`; `highlights-repeat`: a Highlights
bullet that mostly restates one Experience bullet; see `jobfinder/highlights.py`). It never touches the
compensation scan or the answer bank: a guard that said where the comp value is would let the run recover it
(`jobfinder/comp_scan.py`, used by finalize alone).
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

import yaml

from . import case, guard, highlights, replay, store
from .html_safety import html_problems
from .linktokens import site_url

EXIT_OK, EXIT_FINDINGS = 0, 1
JOB_REF = re.compile(r"\d{4}-\d{2}-\d{2}-[a-z0-9-]{1,120}")  # the same shape the local manager accepts; matched in full
PLACEHOLDER = "{{CASE_LINK}}"
STAND_IN_TOKEN = "x" * 22  # stands in for the real token while a draft is guarded, before anything is minted
STAND_IN_HOST = "https://site.invalid"  # stands in for the site address while the case-study site is off
REQUIRED_FILES = ("resume.html", "resume.md", "cover.md", "case.yaml", "claims.md")
OPTIONAL_FILES = ("link-intro.txt",)
DRAFT_FILES = (*REQUIRED_FILES, *OPTIONAL_FILES)
OUTBOUND_FILES = ("resume.html", "resume.md", "cover.md", "link-intro.txt")  # the guard runs on these as written
_RULE = re.compile(r"^(line \d+): (dollar amount not in fact sheet|comp term|grievance term|confidential term)")


def rule_only(finding: str) -> str:
    """`line 3: dollar amount not in fact sheet: $250K` becomes `line 3: dollar amount not in fact sheet`."""
    match = _RULE.match(finding)
    return f"{match.group(1)}: {match.group(2)}" if match else "guard finding (details withheld)"


def read_draft(job_dir: Path, name: str) -> tuple[str | None, str | None]:
    """(text, problem) for one draft file. A symbolic link is not followed; a missing optional file is neither."""
    path = job_dir / name
    if path.is_symlink():
        return None, f"{name}: is a symbolic link, which is not read"
    if not path.is_file():
        return None, None if name in OPTIONAL_FILES else f"{name}: is missing"
    try:
        return path.read_text(encoding="utf-8"), None
    except UnicodeDecodeError:
        return None, f"{name}: is not valid UTF-8 text"


_TAG = re.compile(r"<[^>]+>")
_SEP = r"(?:·|\||•|,)"
# What the placeholder can sit in: an anchor whose href is the placeholder, a markdown link to it, or bare.
_LINK = (r"(?:<a\b[^>]*\bhref\s*=\s*[\"']?" + re.escape(PLACEHOLDER) + r"[\"']?[^>]*>.*?</a>"
         r"|\[[^\]]*\]\(\s*" + re.escape(PLACEHOLDER) + r"\s*\)|" + re.escape(PLACEHOLDER) + ")")
_AT_START = re.compile(rf"^(?P<pre>(?:[ \t]|<[^>]+>)*)(?P<link>{_LINK})(?P<tail>[ \t]*{_SEP}[ \t]*)?", re.I | re.S)
_ANYWHERE = re.compile(rf"(?P<lead>[ \t]*(?P<sep>{_SEP})?[ \t]*)(?P<link>{_LINK})", re.I | re.S)


def _strip_line(line: str) -> tuple[str, bool]:
    """(the line with no case-study link, whether the link sat inside a sentence). The link goes with its markup (an anchor or a
    markdown link) and one separator: the one before it, or the one after it when it opens the line. Inside a sentence only the
    link itself is removed, so no word of the sentence is edited."""
    inside = False
    start = _AT_START.match(line)
    if start:
        rest = line[start.end():]
        inside = start.group("tail") is None and rest.lstrip()[:1].isalnum()
        line = start.group("pre") + rest
    while found := _ANYWHERE.search(line):
        left = _TAG.sub("", line[:found.start()]).rstrip()
        if not found.group("sep") and left and not left.endswith(":") and left[-1].isalnum():
            inside = True
            line = line[:found.start("link")] + line[found.end("link"):]
        else:
            line = line[:found.start()] + line[found.end():]
    return line, inside


def strip_case_link_checked(text: str) -> tuple[str, list[int]]:
    """The draft with no case-study link (the site is off), and the 1-based numbers of the lines where the placeholder sat inside
    a sentence (the caller tells the owner to read them). A line left empty, or holding only a label such as `Case study:`, goes
    too, so a header contact line keeps the rest."""
    kept: list[str] = []
    inside: list[int] = []
    for number, line in enumerate(text.splitlines(keepends=True), start=1):
        if PLACEHOLDER not in line:
            kept.append(line)
            continue
        line, mid_sentence = _strip_line(line)
        if mid_sentence:
            inside.append(number)
        visible = _TAG.sub("", line).strip()
        if visible and not visible.endswith(":"):
            kept.append(line)
    return "".join(kept), inside


def strip_case_link(text: str) -> str:
    return strip_case_link_checked(text)[0]


def stand_in_url(root: Path) -> str:
    """The URL that stands in for the case-study link while a draft is guarded: the owner's site, or a reserved host."""
    return f"{site_url(root) or STAND_IN_HOST}/c/{STAND_IN_TOKEN}"


def outbound_findings(root: Path, texts: dict[str, str], url: str | None = None) -> list[str]:
    """`file: line N: rule` for the outbound guard over each outbound draft file, the link placeholder replaced by `url`."""
    url = url or stand_in_url(root)
    fact_sheet = (root / "profile" / "fact-sheet.md").read_text(encoding="utf-8")
    terms = guard.load_terms(root / "profile" / "confidential-terms.txt")
    config = guard.load_config(root)
    findings: list[str] = []
    for name in OUTBOUND_FILES:
        if name in texts:
            text = texts[name].replace(PLACEHOLDER, url)
            findings += [f"{name}: {rule_only(f)}" for f in guard.check_outbound(text, fact_sheet, terms, config=config)]
    return findings


def case_findings(root: Path, text: str) -> list[str]:
    """What `jf validate` says about this case.yaml, as `case.yaml: ...` lines with no excerpt."""
    try:
        data = yaml.safe_load(text)
    except yaml.YAMLError:
        return ["case.yaml: is not valid YAML"]
    if not isinstance(data, dict):
        return ["case.yaml: top level must be a mapping"]
    fact_sheet = (root / "profile" / "fact-sheet.md").read_text(encoding="utf-8")
    terms = guard.load_terms(root / "profile" / "confidential-terms.txt")
    return [f"case.yaml: {e}" for e in case.data_errors(data, fact_sheet, terms, guard.load_config(root), describe=rule_only)]


def claims_findings(root: Path, job_dir: Path) -> list[str]:
    """claims.md quotes the fact sheet verbatim, so the outbound guard does not run on it; it must cite at least one line."""
    fact_sheet = (root / "profile" / "fact-sheet.md").read_text(encoding="utf-8")
    try:
        rows = replay.traced_claims(job_dir / "claims.md", fact_sheet)
    except (replay.ReplayError, OSError):
        return ["claims.md: could not be read as a claims map"]
    return [] if rows else ["claims.md: no claim row cites a fact-sheet quote"]


def title_is_flagged(root: Path, title: str) -> bool:
    """True when the outbound guard would flag the job title as written (a pay amount, a confidential, comp or grievance term): the Highlights heading then
    may leave words of it out, since it cannot repeat it and pass the guard too. Nothing but the yes or no leaves this function."""
    fact_sheet = (root / "profile" / "fact-sheet.md").read_text(encoding="utf-8")
    terms = guard.load_terms(root / "profile" / "confidential-terms.txt")
    return bool(guard.check_outbound(title, fact_sheet, terms, config=guard.load_config(root)))


def highlights_findings(root: Path, job_dir: Path, texts: dict[str, str]) -> list[str]:
    """`file: line N: highlights-heading` and `highlights-repeat` for the resume twins; a rule name and a line, never a quote."""
    title = str(store.read_job(job_dir).meta.get("title") or "")
    flagged = title_is_flagged(root, title)
    checks = (("resume.md", highlights.markdown_findings), ("resume.html", highlights.html_findings))
    return [f"{name}: line {line}: {rule}" for name, check in checks if name in texts for line, rule in check(texts[name], title, title_flagged=flagged)]


def tailor_guard(root: Path, job: str) -> list[str]:
    """Findings for the draft files of one job, as `file: rule` lines (no excerpts). Raises TrackerError on a bad job id."""
    if not JOB_REF.fullmatch(job):
        raise store.TrackerError("job is not a valid job reference (an id like 2026-10-01-company-title, not a path)")
    job_dir = store.jobs_dir(root) / job
    if not (job_dir / "job.md").is_file():
        raise store.TrackerError("no such job")
    findings: list[str] = []
    texts: dict[str, str] = {}
    for name in DRAFT_FILES:
        text, problem = read_draft(job_dir, name)
        if problem:
            findings.append(problem)
        if text is not None:
            texts[name] = text
    findings += outbound_findings(root, texts)
    if "resume.html" in texts:
        findings += [f"resume.html: {problem}" for problem in html_problems(texts["resume.html"])]
    findings += highlights_findings(root, job_dir, texts)
    if "case.yaml" in texts:
        findings += case_findings(root, texts["case.yaml"])
    if "claims.md" in texts:
        findings += claims_findings(root, job_dir)
    return findings


def cmd_tailor_guard(root: Path, args) -> int:
    findings = tailor_guard(root, args.job)
    print("\n".join(findings) if findings else "guard: clean")
    if findings:
        print(f"guard: {len(findings)} finding(s)")
    return EXIT_FINDINGS if findings else EXIT_OK


def add_commands(sub) -> None:
    """Register `jf tailor-guard <job>`."""
    p = sub.add_parser("tailor-guard", help="guard the draft files of one job (fixed file set, no excerpts); for headless runs")
    p.add_argument("job", help="a job id such as 2026-10-01-company-title (not a path)")
    p.set_defaults(func=cmd_tailor_guard)
