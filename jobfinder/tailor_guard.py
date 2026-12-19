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
SITE_ONLY_FILES = ("case.yaml", "link-intro.txt")  # they feed the case-study page alone: with the site off they are optional (checked when present)
DRAFT_FILES = (*REQUIRED_FILES, *OPTIONAL_FILES)
OUTBOUND_FILES = ("resume.html", "resume.md", "cover.md", "link-intro.txt")  # the guard runs on these as written
_RULE = re.compile(r"^(line \d+): (dollar amount not in fact sheet|comp term|grievance term|confidential term)")


def rule_only(finding: str) -> str:
    """`line 3: dollar amount not in fact sheet: $250K` becomes `line 3: dollar amount not in fact sheet`."""
    match = _RULE.match(finding)
    return f"{match.group(1)}: {match.group(2)}" if match else "guard finding (details withheld)"


def required_files(site_on: bool = True) -> tuple[str, ...]:
    """The draft files a job must hold: all of `REQUIRED_FILES` with the case-study site on, and without `case.yaml` with it off."""
    return REQUIRED_FILES if site_on else tuple(name for name in REQUIRED_FILES if name not in SITE_ONLY_FILES)


def read_draft(job_dir: Path, name: str, site_on: bool = True) -> tuple[str | None, str | None]:
    """(text, problem) for one draft file. A symbolic link is not followed; a missing optional file is neither."""
    path = job_dir / name
    if path.is_symlink():
        return None, f"{name}: is a symbolic link, which is not read"
    if not path.is_file():
        return None, None if name not in required_files(site_on) else f"{name}: is missing"
    try:
        return path.read_text(encoding="utf-8"), None
    except UnicodeDecodeError:
        return None, f"{name}: is not valid UTF-8 text"


_TAG = re.compile(r"<[^<>]+>")  # no `<` inside a tag: a run of stray `<` fails fast instead of being rescanned from each one
# A separator is a literal `·`, `|`, `•` or `,`, or the entity for one of the first three (`&middot;`, `&#183;`, `&#xB7;`, `&bull;`, `&#8226;`, `&#x2022;`,
# `&vert;`, `&verbar;`, `&VerticalLine;`, `&#124;`, `&#x7C;`; a comma entity is not one), with spaces or `&nbsp;` around it.
_ENTITY_SEP = r"&(?:middot|bull|vert|verbar|VerticalLine|#0*183|#[xX]0*[bB]7|#0*8226|#[xX]0*2022|#0*124|#[xX]0*7[cC]);"
_PAD_UNIT = r"(?:[ \t]|&nbsp;|&#0*160;|&#[xX]0*[aA]0;)"
_PAD = _PAD_UNIT + "*"
_SEP = rf"(?:·|\||•|,|{_ENTITY_SEP})"
_SEP_AFTER = re.compile(rf"{_PAD}{_SEP}{_PAD}")
_SEP_TAIL = re.compile(rf"{_SEP}$")
_PAD_RUN = re.compile(rf"{_PAD_UNIT}+$")
_BLOCK_NAMES = r"(?:p|div|li|ul|ol|h[1-6]|section|header|footer|body|table|tr|td|th)"
_BLOCK_TAG = re.compile(rf"</?{_BLOCK_NAMES}\b[^<>]*>", re.I)
_BR_END = re.compile(r"<br\s*/?>[ \t]*$", re.I)
_EMPTY_ELEMENT = re.compile(r"<(?P<name>[a-z][a-z0-9]*)\b[^<>]*>\s*</(?P=name)\s*>", re.I)
# The link, matched with the exact placeholder (only the tag and attribute names ignore case): an anchor whose FIRST `href` attribute has the placeholder as its
# whole value and that closes on this line with no other anchor and no block tag inside, a markdown link or autolink, or the bare placeholder. The open tag is
# read attribute by attribute (a name, then an optional `=` and a double-quoted, single-quoted or bare value), so an `href=` inside a quoted value is not an
# attribute, `data-href` is not `href`, and a second `href` is ignored as a browser ignores it. An anchor that does not match whole, or that starts inside
# another tag, has only the placeholder removed. The scans stop at `<`, `[` or a bound, so a long run of stray `<`, `<a ` or `[` is scanned once.
_WS = r"[\t\n\f\r ]"  # HTML whitespace; Python's `\s` also takes U+00A0 and the like, which a browser reads as part of a name or a value
_NAME_END = r"\t\n\f\r =<>\"'/"  # the characters that end an attribute name
_NAME = rf"[^{_NAME_END}]+"
_VALUE = rf"(?:{_WS}*={_WS}*(?:\"[^\"\n<]*\"|'[^'\n<]*'|[^\t\n\f\r \"'<>]+))?"  # a bare value is never empty, so the whitespace around `=` splits one way only
_ATTRIBUTE = rf"{_WS}+{_NAME}{_VALUE}"
_ATTRIBUTE_BEFORE_HREF = rf"{_WS}+(?!(?i:href)(?![^{_NAME_END}])){_NAME}{_VALUE}"  # any attribute except one named `href`
_PLACEHOLDER = re.escape(PLACEHOLDER)
_PLACEHOLDER_VALUE = rf"(?:\"{_PLACEHOLDER}\"|'{_PLACEHOLDER}'|{_PLACEHOLDER}(?![^\t\n\f\r >]))"  # a bare value runs to whitespace or `>`, a `/` after it is part of it
_MAX_ATTRIBUTES = 40  # attributes read before and after the `href`; an anchor with more is not matched whole, so only the placeholder goes and the line is reported
_ANCHOR_OPEN = (rf"(?i:<a)(?:{_ATTRIBUTE_BEFORE_HREF}){{0,{_MAX_ATTRIBUTES}}}{_WS}+(?i:href){_WS}*={_WS}*{_PLACEHOLDER_VALUE}"
                rf"(?:{_ATTRIBUTE}){{0,{_MAX_ATTRIBUTES}}}{_WS}*/?>")
_INLINE_TEXT = rf"(?:(?!(?i:<a\b|</?{_BLOCK_NAMES}\b))[^\n])*?"  # the anchor's text: it runs to the first `</a>` and stops at another anchor, a block tag or the line end
_LINK_RE = re.compile(_ANCHOR_OPEN + _INLINE_TEXT + r"(?i:</a\s*>)"
                      r"|\[[^\[\]\n]*\]\(\s*" + re.escape(PLACEHOLDER) + r"\s*\)"
                      r"|<" + re.escape(PLACEHOLDER) + r">|" + re.escape(PLACEHOLDER))
_IN_ATTRIBUTE = re.compile(r"=\s*[\"']?$")
# A whole tag, found from its `<`: `>` ends it only outside a quoted value, so a `>` inside `title="a>b"` does not close the tag.
_CLOSED_TAG = re.compile(r"<[A-Za-z/!?][^<>\"']*(?:(?:\"[^\"]*\"|'[^']*')[^<>\"']*)*>")
# The labels the tailor prompts and drafts use before the link; matched whole and case-insensitively, never by length or shape.
_LABELS = ("How this application was put together", "Case study", "Case-study")
_INLINE_WRAP = rf"(?:<(?!/?(?:br|{_BLOCK_NAMES})\b)[^<>]+>|\*\*|__)"  # an inline tag or markdown emphasis around a label
_WRAP_RUN = re.compile(rf"(?:{_INLINE_WRAP}|[ \t])+$", re.I)
_LABEL_END = re.compile(rf"{_INLINE_WRAP}*\b(?:{'|'.join(re.escape(label) for label in _LABELS)})\b(?:{_INLINE_WRAP}|[ \t])*:(?:{_INLINE_WRAP}|[ \t])*$", re.I)
_EDGE_END = re.compile(rf"(?:{_BLOCK_TAG.pattern}|<br\s*/?>|{_PAD}{_SEP}{_PAD})$", re.I)
STRIP_NOTE = "the case-study link was removed here and the text around it may need editing; read the line"
_WINDOW = 300  # an end-anchored pattern looks at this many trailing characters, so a long run of spaces or tags is never rescanned from each position
_EDGE_SLACK = 12  # a pad entity (`&nbsp;`, `&#160;`) cut by a window edge still counts as part of the run; a longer one is left, and the line is reported


def _visible(text: str) -> str:
    return _TAG.sub("", text)


def _block_text(text: str, last: bool) -> str:
    """The visible text of the last (or first) paragraph-level piece of `text`: what shares a block with the link."""
    pieces = _BLOCK_TAG.split(text)
    return _visible(pieces[-1] if last else pieces[0])


def _tail_match(pattern: re.Pattern, text: str) -> re.Match | None:
    """The match of an end-anchored `pattern` among the last _WINDOW characters of `text` (its indexes are in `text`), or None."""
    return pattern.search(text, max(0, len(text) - _WINDOW))


def _trim_end(text: str, run: re.Pattern) -> str:
    """`text` without the run that the end-anchored `run` pattern matches at its end, found a window at a time (a long run is cut in one pass)."""
    end = len(text)
    while end:
        start = max(0, end - _WINDOW)
        found = run.search(text, start, end)
        if not found:
            break
        end = found.start()
        if end > start + _EDGE_SLACK:
            break
    return text[:end]


def _without_separator(left: str) -> str | None:
    """`left` with the separator that ends it (and the spaces around it) taken off, or None when no separator ends it."""
    trimmed = _trim_end(left, _PAD_RUN)
    found = _tail_match(_SEP_TAIL, trimmed)
    return _trim_end(trimmed[:found.start()], _PAD_RUN) if found else None


def _listed_label(left: str) -> int | None:
    """Where a listed label (`Case study:`, `How this application was put together:`, bare, in inline tags or in `**`) that ends `left` starts, or None.
    It counts only at an edge: the start of the line, a block tag, a line break or a separator, so words before it are never part of it."""
    found = _tail_match(_LABEL_END, left)
    if not found:
        return None
    before = _trim_end(left[:found.start()], _WRAP_RUN)
    return found.start() if not before or _tail_match(_EDGE_END, before) else None


def _in_tag(left: str) -> bool:
    """True when the text before the link ends inside a tag (an attribute value, or the `href=` of an anchor opened on an earlier line)."""
    last = left.rfind("<")
    return (last >= 0 and _CLOSED_TAG.match(left, last) is None) or _tail_match(_IN_ATTRIBUTE, left) is not None


def _beside_the_link(left: str, right: str) -> tuple[str, str, bool]:
    """(left, right, clean) with the separator or line break next to the link taken off. Clean: a separator right before it, a line break before it that
    ends the block, or a link that fills its block (a separator right after it goes too). Anything else takes nothing off and is not clean."""
    if (shorter := _without_separator(left)) is not None:
        return shorter, right, True
    if (br := _tail_match(_BR_END, left)) and not _block_text(right, last=False).strip():
        return left[:br.start()], right, True
    if not _block_text(left, last=True).strip():
        tail = _SEP_AFTER.match(right)
        if tail or not _block_text(right, last=False).strip():
            return left, right[tail.end():] if tail else right, True
    return left, right, False


def _strip_one(line: str) -> tuple[str, bool]:
    """(the line with its first case-study link removed, whether the result is one of the recognised clean shapes). The link goes with its markup and a
    listed label right before it (the label's words only: its tags stay, so the HTML stays balanced), and one neighbouring separator or line break goes
    with it (`_beside_the_link`). A result whose text before the link ends in a colon is not clean: a label or lead-in is left pointing at nothing."""
    found = _LINK_RE.search(line)
    left, right = line[:found.start()], line[found.end():]
    if _in_tag(left):  # a match that starts inside another tag (an attribute value) is not the case link: only the placeholder goes
        return left + found.group().replace(PLACEHOLDER, "", 1) + right, False
    label = _listed_label(left)
    kept = "".join(_TAG.findall(left[label:])) if label is not None else ""
    left, right, clean = _beside_the_link(left if label is None else left[:label], right)
    return left + kept + right, clean and not _visible(left).rstrip().endswith(":")


def _strip_line(line: str) -> tuple[str, bool]:
    clean = True
    while _LINK_RE.search(line):
        line, one_clean = _strip_one(line)
        clean = clean and one_clean
    return line, clean


def strip_case_link_checked(text: str) -> tuple[str, list[int]]:
    """The draft with no case-study link (the site is off), and the 1-based numbers of the lines the owner must read (`STRIP_NOTE`). This is a fallback:
    with the site off the tailor run writes no placeholder. Only the link, its markup, a listed label, one adjacent separator and a line break that
    ends the block are removed; a line goes whole only when nothing visible is left and all of that was clean. Every other shape keeps its text,
    loses the link alone and is reported, and so is a line the strip leaves with text that ends in a colon (a label or lead-in pointing at nothing).
    Only the exact, case-sensitive placeholder is removed; a line without it is never touched."""
    kept: list[str] = []
    read: list[int] = []
    for number, line in enumerate(text.splitlines(keepends=True), start=1):
        if PLACEHOLDER not in line:
            kept.append(line)
            continue
        line, clean = _strip_line(line)
        if not _visible(line).strip() and clean:
            tags = "".join(_TAG.findall(line))
            if tags and not _EMPTY_ELEMENT.fullmatch(tags):
                kept.append(tags + ("\n" if line.endswith("\n") else ""))
            if _ends_with_colon(kept):
                read.append(number)  # the label stood on the line before the link: it is left, so the owner reads it
            continue
        kept.append(line)
        if not clean:
            read.append(number)
    return "".join(kept), read


def _ends_with_colon(kept: list[str]) -> bool:
    """True when the last visible text kept so far ends in a colon (a label whose link stood on the next line)."""
    for line in reversed(kept):
        if shown := _visible(line).strip():
            return shown.endswith(":")
    return False


def old_link_to_placeholder(text: str, token: str | None) -> str:
    """With the site off, a redraft may still carry the URL of the job's old active link (`<site>/c/<token>`, with or without the scheme):
    it reads as the placeholder, so the strip removes it the same way."""
    if not token:
        return text
    return re.sub(r"(?:https?://)?[A-Za-z0-9.-]+(?::\d+)?/c/" + re.escape(token) + r"(?![A-Za-z0-9_-])", PLACEHOLDER, text)


def strip_case_link(text: str, old_token: str | None = None) -> str:
    return strip_case_link_checked(old_link_to_placeholder(text, old_token))[0]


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
    site_on = site_url(root) is not None
    for name in DRAFT_FILES:
        text, problem = read_draft(job_dir, name, site_on)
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
