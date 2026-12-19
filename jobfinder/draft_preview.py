"""`jf draft-preview`: a draft as it will look, for review before Approve documents.

`--doc resume|cover --out <file.pdf>` renders a PDF and `--doc case` prints what the case page shows, as JSON. It changes nothing in
the job folder and refuses to write anywhere in the workspace, so a preview can never be mistaken for a file an employer receives.
Where `{{CASE_LINK}}` stands it puts the stand-in URL: no link exists before Approve. The resume is a page an agent wrote, so it
renders locked down; the cover page is built here from escaped text. Like Approve, it never follows a symbolic link and scans every
draft file for the comp figure, naming no value. The case view also runs what a link needs and the outbound guard, by rule only.
"""
from __future__ import annotations

import json
import shutil
import tempfile
from datetime import date
from pathlib import Path

from . import apply_record, case, comp_scan, dossier, links, render, store, tailor_finalize, tailor_guard
from .linktokens import active_company_tokens, site_url

EXIT_OK = 0
OPEN_STATUSES = ("pursue", "tailored")
PDF_DOCS = ("resume", "cover")
DOCS = (*PDF_DOCS, "case")
PACKAGE_ROOT = Path(__file__).resolve().parent.parent
INTRO_FILE = "link-intro.txt"
SITE_OFF = "the case-study site is off (site_url is not set)"


def _read_drafts(root: Path, job_dir: Path) -> dict[str, str]:
    """Every draft file as written, after the checks Approve makes. A missing optional file is left out (with the site off that
    includes case.yaml). With the site off a job's old link URL reads as the placeholder, because Approve removes it the same way."""
    texts: dict[str, str] = {}
    problems: list[str] = []
    site_on = site_url(root) is not None
    for name in tailor_guard.DRAFT_FILES:
        text, problem = tailor_guard.read_draft(job_dir, name, site_on)
        if problem:
            problems.append(problem)
        elif text is not None:
            texts[name] = text
    if problems:
        raise store.TrackerError(f"{job_dir.name}: " + "; ".join(problems))
    findings = comp_scan.comp_findings(root, {name: text.replace(tailor_guard.PLACEHOLDER, "") for name, text in texts.items()})
    if findings:
        raise store.TrackerError(f"{job_dir.name}: " + "; ".join(findings))
    if site_on:
        return texts
    old_token = active_company_tokens(root).get(job_dir.name)
    return {name: tailor_guard.old_link_to_placeholder(text, old_token) for name, text in texts.items()}


def _preview_url(root: Path) -> str | None:
    """The stand-in link, or None when the case-study site is off (Approve will then remove the placeholder)."""
    return tailor_guard.stand_in_url(root) if site_url(root) else None


def _filled(job_dir: Path, texts: dict[str, str], name: str, url: str | None) -> str:
    if not texts[name].strip():
        raise store.TrackerError(f"{job_dir.name}: {name} is empty")
    return tailor_guard.strip_case_link(texts[name]) if url is None else texts[name].replace(tailor_guard.PLACEHOLDER, url)


def _open_job(root: Path, job_ref: str) -> tuple[Path, dict]:
    job_dir = store.resolve_job(root, job_ref)
    if job_dir.is_symlink():
        raise store.TrackerError(f"{job_dir.name}: the job folder is a symbolic link, which is not read")
    meta = store.read_job(job_dir).meta
    if meta.get("status") not in OPEN_STATUSES:
        raise store.TrackerError(f"{job_dir.name}: there is no draft to preview at status {meta.get('status')}")
    return job_dir, meta


def _inside(path: Path, folder: Path) -> bool:
    """Compared without letter case: the default macOS volume treats Tracker and tracker as one folder."""
    return path.as_posix().casefold().startswith(folder.resolve().as_posix().casefold() + "/")


def _checked_out(root: Path, raw: str) -> Path:
    out = Path(raw).resolve()
    if out.suffix.lower() != ".pdf":
        raise store.TrackerError("--out must name a .pdf file")
    if _inside(out, Path(root)) or _inside(out, PACKAGE_ROOT):
        raise store.TrackerError("--out must be outside the workspace, tracker/ included: a preview is not a file the employer receives")
    return out


def render_pdf(job_dir: Path, doc: str, texts: dict[str, str], out: Path, url: str) -> None:
    locked_down = doc == "resume"
    page = _filled(job_dir, texts, "resume.html", url) if locked_down else apply_record.cover_html(_filled(job_dir, texts, "cover.md", url))
    with tempfile.TemporaryDirectory() as tmp:
        source = Path(tmp) / f"{doc}.html"
        made = Path(tmp) / f"{doc}.pdf"  # moved into place only once it exists, so a refusal leaves `out` as it was
        source.write_text(page, encoding="utf-8")
        try:
            render.html_to_pdf(source, made, locked_down=locked_down)
        except render.RenderError as exc:
            raise store.TrackerError(f"{job_dir.name}: could not render the {doc} preview: {exc}") from exc
        shutil.move(made, out)


def case_view(root: Path, job_dir: Path, meta: dict, texts: dict[str, str], today: date) -> dict:
    url = _preview_url(root)
    if url is None:
        raise store.TrackerError(SITE_OFF)
    problems = links.prerequisite_errors(root, job_dir) + tailor_guard.outbound_findings(root, texts)
    if problems:
        raise store.TrackerError("; ".join(problems))
    data = case.load_case(job_dir)
    row = dossier.company_content(
        root, job_dir, meta, {"alias": meta.get("company")}, data,
        _filled(job_dir, texts, "resume.md", url), _filled(job_dir, texts, "cover.md", url), meta.get("applied_on") or today,
    )
    return {
        "company": row["company"], "role": row["role"], "appliedMonth": row["applied_month"], "why": row["why"],
        "fit": json.loads(row["fit_json"]), "timeline": json.loads(row["timeline_json"]),
        "resume": json.loads(row["resume_json"]), "cover": json.loads(row["cover_json"]),
        "highlights": json.loads(row["highlights_json"]) if row["highlights_json"] else [],
        "showSystem": bool(data.get("show_system", True)),  # false removes the timeline and system rows, as on the hosted page
        "intro": texts.get(INTRO_FILE, "").replace(tailor_guard.PLACEHOLDER, url or "").strip(),
    }


def cmd_draft_preview(root: Path, args) -> int:
    job_dir, meta = _open_job(root, args.job)
    if args.doc == "case":
        if args.out:
            raise store.TrackerError("--doc case prints JSON and takes no --out")
        if site_url(root) is None:  # there is no case page to preview; say so before any draft file is judged
            raise store.TrackerError(SITE_OFF)
        print(json.dumps(case_view(root, job_dir, meta, _read_drafts(root, job_dir), tailor_finalize._today())))
        return EXIT_OK
    if not args.out:
        raise store.TrackerError(f"--doc {args.doc} needs --out <file.pdf>")
    out = _checked_out(root, args.out)
    render_pdf(job_dir, args.doc, _read_drafts(root, job_dir), out, _preview_url(root))
    return EXIT_OK


def add_commands(sub) -> None:
    parser = sub.add_parser("draft-preview", help="render a draft for review before Approve: a resume or cover PDF, or the case page's content as JSON")
    parser.add_argument("job")
    parser.add_argument("--doc", required=True, choices=DOCS)
    parser.add_argument("--out", help="the PDF to write, outside the workspace (resume and cover only)")
    parser.set_defaults(func=cmd_draft_preview)
