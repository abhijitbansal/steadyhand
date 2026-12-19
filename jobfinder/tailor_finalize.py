"""`jf tailor-finalize`: the deterministic second half of /jf-tailor, with no model in it.

The headless drafting step leaves resume.html, resume.md, cover.md, claims.md, case.yaml and link-intro.txt in the
job folder, with `{{CASE_LINK}}` wherever the case-study URL belongs. This command mints the company link, puts the
URL in place, renders the PDF with the URL in it, writes the plain-text cover letter and moves the job to `tailored`.
It never commits or pushes, and nothing it writes is uploaded or published by itself: the link goes live only when the
branch is merged and deployed (AGENTS.md link lifecycle).
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import tempfile
from datetime import date
from pathlib import Path

from . import apply_record, bank, case, comp_scan, dossier, highlights, index, links, owner, render, store, tailor_guard, validate
from .html_safety import html_problems
from .linktokens import active_company_tokens, site_url

EXIT_OK, EXIT_FINDINGS = 0, 1
PLACEHOLDER = tailor_guard.PLACEHOLDER
LINK_FILES = ("resume.html", "resume.md", "cover.md")  # the files that carry the URL
DRAFT_FILES = tailor_guard.DRAFT_FILES
LINKS_FILE = "tracker/links.yaml"
MAX_RESUME_PAGES = 2
OPEN_STATUSES = ("pursue", "tailored")
NEXT_ACTION = "review materials, then /jf-apply"
GIT_TIMEOUT_SECONDS = 5


def _today() -> date:
    override = os.environ.get("JF_TODAY")
    return date.fromisoformat(override) if override else date.today()


def _short_sha(root: Path) -> str | None:
    """Short commit of the checkout, or None when there is no git or no commit. Read-only."""
    try:
        done = subprocess.run(["git", "-C", str(root), "rev-parse", "--short", "HEAD"], capture_output=True, text=True,
                              timeout=GIT_TIMEOUT_SECONDS, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return done.stdout.strip() or None if done.returncode == 0 else None


def file_company(alias: str) -> str:
    """The `<Company>` part of the PDF and cover names: letters and digits of the alias (`Acme AI` -> `AcmeAI`)."""
    company = re.sub(r"[^A-Za-z0-9]", "", alias)
    if not company:
        raise store.TrackerError("alias needs at least one letter or digit (it names the PDF)")
    return company


def tree_problems(root: Path) -> list[str]:
    """Everything `jf validate` reports."""
    with validate.ps_cache():
        return (validate.validate_tree(root) + links.validate_links(root) + case.validate_cases(root)
                + dossier.validate_dossiers(root) + bank.validate_errors(root))


def _write(path: Path, text: str) -> None:
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=path.name + ".")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def _own_missing_pdf_problems(root: Path, job_dir: Path) -> set[str]:
    """The exact `jf validate` messages for this job's active link while its resume PDF is not there yet: this run renders it."""
    if any(job_dir.glob(links.pdf_glob(root))):
        return set()
    problems = set()
    for position, entry in enumerate(links.load_links(root)):
        if entry.get("job") == job_dir.name and entry.get("revoked") is None and (message := links.pdf_problem(root, entry)):
            problems.add(f"tracker/links.yaml[{position}]: {message}")
    return problems


def _tracker_findings(root: Path, job_dir: Path) -> list[str]:
    """Tracker problems that block finalizing. A link whose PDF this very run is about to render is not one."""
    excused = _own_missing_pdf_problems(root, job_dir)
    own = f"tracker/jobs/{job_dir.name}/"
    # Another job's leftover `{{TARGET_ROLE}}` is that job's business (validate reports it); this job's own drafts were judged by `_precheck`.
    # This job's own leftover `{{CASE_LINK}}` is not a block either: this run fills it in or removes it. Another job's (an applied job's) stays one.
    problems = [p for p in tree_problems(root) if p not in excused and not (p.startswith(own) and f"still holds {PLACEHOLDER}" in p)
                and not (p.startswith("tracker/jobs/") and not p.startswith(own) and f"still holds {highlights.TARGET_ROLE_PLACEHOLDER}" in p)]
    return [f"tracker has {len(problems)} problem(s); run jf validate", *problems] if problems else []


def _present(job_dir: Path) -> list[str]:
    """The draft files that exist: an optional one that is not there is skipped, never an error."""
    return [name for name in DRAFT_FILES if (job_dir / name).is_file()]


def _precheck(root: Path, job_dir: Path, status: str, url: str | None, site_on: bool = True) -> list[str]:
    """Shape of the draft. `url` is the existing active link, if any: a re-draft must then carry it or the placeholder."""
    findings = []
    if status not in OPEN_STATUSES:
        findings.append(f"status is {status}; finalize works on pursue or tailored jobs only")
    # With the site off the case-study files are optional: finalize needs only what the resume and the cover letter are made from.
    needed = (*tailor_guard.required_files(site_on), *(tailor_guard.OPTIONAL_FILES if site_on else ()))
    findings += [f"{name} is missing" for name in needed if not (job_dir / name).is_file()]
    if findings:
        return findings
    texts = {}
    for name in _present(job_dir):
        try:
            texts[name] = (job_dir / name).read_text(encoding="utf-8")
        except UnicodeDecodeError:
            findings.append(f"{name} is not valid UTF-8 text")
    if findings:
        return findings
    findings += [f"{name} still holds {highlights.TARGET_ROLE_PLACEHOLDER}; put the job title there" for name in texts if highlights.TARGET_ROLE_PLACEHOLDER in texts[name]]
    if findings:
        return findings
    for name in LINK_FILES if site_on else ():  # with the site off there is no link to place
        text = texts[name]
        if PLACEHOLDER in text or (url is not None and url in text):
            continue
        findings.append(f"{name} has no {PLACEHOLDER} for the case-study link" + (" and does not carry the existing link" if url else ""))
    findings += [f"resume.html: {problem}" for problem in html_problems(texts["resume.html"])]
    return findings


def _comp_findings(root: Path, job_dir: Path, url: str) -> list[str]:
    """Every draft file is scanned for the `comp: true` bank value (the guard cannot know it), as written and as a reader
    sees it. A missing or unreadable bank stops finalize. The value is never echoed. Only finalize does this: the headless
    run's `jf tailor-guard` says nothing about compensation."""
    texts = {name: (job_dir / name).read_text(encoding="utf-8").replace(url, "").replace(PLACEHOLDER, "") for name in _present(job_dir)}
    return comp_scan.comp_findings(root, texts)


def _draft_guard(root: Path, job_dir: Path, url: str) -> list[str]:
    """The outbound guard on the files that carry the link (the placeholder filled in), then the comp scan on all of them."""
    texts = {name: (job_dir / name).read_text(encoding="utf-8") for name in tailor_guard.OUTBOUND_FILES if (job_dir / name).is_file()}
    return tailor_guard.outbound_findings(root, texts, url) + _comp_findings(root, job_dir, url)


def _stale_pdf_names(job_dir: Path, keep: str, glob: str) -> list[str]:
    return [p.name for p in job_dir.glob(glob) if p.name != keep]


def _render_cover_pdf(job_dir: Path, stem: str, company: str, text: str) -> Path:
    """The cover letter as a PDF beside the resume: the case page offers it as a download. Built from escaped text, rendered locked down."""
    pdf = job_dir / f"{stem}-Cover-Letter-{company}.pdf"
    pdf.unlink(missing_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        page = Path(tmp) / "cover.html"
        page.write_text(apply_record.cover_html(text), encoding="utf-8")
        render.html_to_pdf(page, pdf, locked_down=True)
    return pdf


def finalize(root: Path, job_ref: str, alias: str, today: date) -> tuple[list[str], list[str]]:
    """(findings, output lines). Findings mean the job was not moved; an earlier mint or replace may remain and is
    reused by the next run. Everything that can refuse is checked before the mint (the guard runs with a stand-in URL);
    a problem seen only afterwards is an output line starting `note:`, not a failure."""
    job_dir = store.resolve_job(root, job_ref)
    meta = store.read_job(job_dir).meta
    company = file_company(alias)
    stem = owner.load(root).file_stem
    site = site_url(root)  # None: the case-study site is off; no link is minted
    old_token = active_company_tokens(root).get(job_dir.name)
    existing = old_token if site else None
    existing_url = f"{site}/c/{existing}" if existing else None
    findings = _precheck(root, job_dir, str(meta.get("status")), existing_url, site_on=site is not None)
    if not findings:
        findings = _draft_guard(root, job_dir, existing_url or tailor_guard.stand_in_url(root))
    if not findings:
        findings = _tracker_findings(root, job_dir)
    if not findings and (stale := _stale_pdf_names(job_dir, f"{stem}-Resume-{company}.pdf", links.pdf_glob(root))):
        findings = [f"found {', '.join(stale)}; a job keeps exactly one resume PDF"]
    if not findings and (stale := _stale_pdf_names(job_dir, f"{stem}-Cover-Letter-{company}.pdf", links.cover_pdf_glob(root))):
        findings = [f"found {', '.join(stale)}; a job keeps at most one cover letter PDF"]
    if findings:
        return findings, []

    if site is None:
        url = None
        strip_notes = []
        for name in LINK_FILES:
            text = tailor_guard.old_link_to_placeholder((job_dir / name).read_text(encoding="utf-8"), old_token)  # a redraft may keep the old URL
            if PLACEHOLDER in text:
                stripped, inside = tailor_guard.strip_case_link_checked(text)
                _write(job_dir / name, stripped)
                strip_notes += [f"note: {name} line {n}: {tailor_guard.STRIP_NOTE}" for n in inside]
        notes = [*strip_notes,
                 *(f"note: after the link placeholder was removed, {finding}" for finding in _draft_guard(root, job_dir, tailor_guard.stand_in_url(root)))]
    else:
        token = existing
        if token is None:
            token, mint_findings = links.create_link(root, job_dir.name, alias, (job_dir / "link-intro.txt").read_text(encoding="utf-8"), today)
            if mint_findings:
                return mint_findings, []
        url = f"{site}/c/{token}"
        for name in LINK_FILES:
            text = (job_dir / name).read_text(encoding="utf-8")
            if PLACEHOLDER in text:
                _write(job_dir / name, text.replace(PLACEHOLDER, url))
        notes = [f"note: after the link was added, {finding}" for finding in _draft_guard(root, job_dir, url)]

    pdf = job_dir / f"{stem}-Resume-{company}.pdf"
    html = job_dir / "resume.html"
    # Always render, never trust a PDF that is already there: the headless run can write files of its own, and after a failed
    # render an earlier run's PDF (or one the next run wrote) would otherwise be kept.
    pdf.unlink(missing_ok=True)  # removes a symbolic link itself, not what it points to
    try:
        render.html_to_pdf(html, pdf, locked_down=True)
    except render.RenderRefused as exc:  # fail closed: say why; the next run reuses the link
        return [str(exc)], []
    except render.RenderError as exc:
        pdf.unlink(missing_ok=True)
        where = f"The link {url} is minted and is in the draft files" if url else "No link was minted (the site is off)"
        raise store.TrackerError(f"{exc}\n{where}; the job is still {meta.get('status')}. "
                                 "Fix the cause and run jf tailor-finalize again: it reuses any link and renders again.") from exc
    pages = render.page_count(pdf)
    if pages > MAX_RESUME_PAGES:
        return [f"{pdf.name}: {pages} pages; the resume must fit {MAX_RESUME_PAGES}"], []
    cover = job_dir / f"{stem}-Cover-Letter-{company}.txt"
    cover_text = (job_dir / "cover.md").read_text(encoding="utf-8")
    _write(cover, cover_text)
    cover_pdf = _render_cover_pdf(job_dir, stem, company, cover_text)

    if meta.get("status") == "pursue":
        updates = {"next_action": NEXT_ACTION, "next_action_due": today}
        version = meta.get("resume_version")
        sha = _short_sha(root)
        if isinstance(version, str) and version and "@" not in version and sha:
            updates["resume_version"] = f"{version}@{sha}"
        store.set_status(root, job_dir.name, "tailored", today, updates)
    link_line = [f"link: {url}"] if url else []  # with the site off there is no link, and no line about one
    return [], [f"tailored: {job_dir.name}", *link_line, f"pdf: {pdf.name}", f"cover: {cover.name}", f"cover-pdf: {cover_pdf.name}", *notes]


def cmd_tailor_finalize(root: Path, args) -> int:
    findings, lines = finalize(root, args.job, args.alias, _today())
    if findings:
        print("\n".join(findings), file=sys.stderr)
        return EXIT_FINDINGS
    problems = tree_problems(root)
    index.write_index(root, _today())
    notes = [line for line in lines if line.startswith("note:")]
    if problems:  # the job already moved: say so, but the command did what it was asked
        notes += [f"note: jf validate reports {len(problems)} problem(s) after finalize; fix them before committing", *problems]
    done = [line for line in lines if not line.startswith("note:")]
    # Notes go first, on stdout: the local manager shows stdout lines when a command succeeds and reads stderr only on failure.
    minted = any(line.startswith("link: ") for line in done)
    paths = [f"tracker/jobs/{store.resolve_job(root, args.job).name}", *([LINKS_FILE] if minted or (root / LINKS_FILE).exists() else []), "tracker/INDEX.md"]
    print("\n".join([*notes, *done, f"git add {' '.join(paths)}"]))
    print(f"{len(problems)} problem(s)")
    return EXIT_OK


def add_commands(sub) -> None:
    """Register `jf tailor-finalize <job> --alias <Company>`."""
    p = sub.add_parser("tailor-finalize", help="after the headless draft: mint the company link, put the URL in place, "
                       "render the PDF and cover text, set the job to tailored (never commits)")
    p.add_argument("job")
    p.add_argument("--alias", required=True, help="the company name: the link alias and the PDF name")
    p.set_defaults(func=cmd_tailor_finalize)
