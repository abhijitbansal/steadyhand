"""Per-company case-study links: unguessable tokens with a guarded intro."""
from __future__ import annotations

import hashlib
import os
import secrets
import tempfile
from datetime import date
from pathlib import Path

import yaml

from . import blocks, case, guard, owner, store
from .linktokens import TOKEN_RE, active_company_tokens, all_tokens, entry_kind, links_file, load_links  # noqa: F401  (re-exported)
from .store import TrackerError

TOKEN_BYTES = 16  # 128 bits; token_urlsafe(16) is 22 characters



def pdf_glob(root: Path) -> str:
    """The owner's resume PDF name pattern (profile/owner.yaml file_stem)."""
    return owner.resume_glob(owner.load(root))


def cover_pdf_glob(root: Path) -> str:
    return owner.cover_glob(owner.load(root))


def master_resume_dir(root: Path) -> Path:
    """The master resume folder, relative to root (profile/owner.yaml master_resume_dir)."""
    return owner.load(root).master_resume_dir
DOCUMENT_TWINS = ("resume.md", "cover.md", "claims.md")


def pdf_key(token: str) -> str:
    """R2 object key: the token's SHA-256 hex, so the bucket never holds a raw token."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def cover_pdf_key(token: str) -> str:
    """R2 object key of a link's cover letter PDF: a hash of its own, so it never collides with the resume and never holds the token."""
    return hashlib.sha256(f"{token}:cover".encode("utf-8")).hexdigest()


def cover_pdf(root: Path, job_dir: Path) -> Path | None:
    """The job's cover letter PDF, or None when it has none (the case page then offers no cover download); two is an error."""
    glob = cover_pdf_glob(root)
    pdfs = sorted(job_dir.glob(glob))
    if len(pdfs) > 1:
        raise TrackerError(f"{job_dir.name}: expected at most one cover letter PDF ({glob}), found {len(pdfs)}")
    return pdfs[0] if pdfs else None


def cover_pdf_path(root: Path, entry: dict) -> Path | None:
    """The cover PDF a company link serves, or None; general links serve none. Errors name the alias, never the token."""
    if entry_kind(entry) == "general":
        return None
    try:
        return cover_pdf(root, store.jobs_dir(root) / str(entry.get("job") or ""))
    except TrackerError as exc:
        raise TrackerError(f"link {str(entry.get('alias') or '')!r}: {exc}") from exc


def resume_pdf(root: Path, job_dir: Path) -> Path:
    """The one submitted resume PDF in a job folder; zero or several is an error, never a guess."""
    glob = pdf_glob(root)
    pdfs = sorted(job_dir.glob(glob))
    if len(pdfs) != 1:
        raise TrackerError(f"{job_dir.name}: expected exactly one {glob}, found {len(pdfs)}")
    return pdfs[0]


def prerequisite_errors(root: Path, job_dir: Path, check_case: bool = True) -> list[str]:
    """Why a company link cannot be created from this folder yet; empty means ready. The PDF is a deploy-time requirement, not checked here."""
    errors = [f"{job_dir.name}: {name} missing" for name in DOCUMENT_TWINS if not (job_dir / name).exists()]
    if not case.case_path(job_dir).exists():
        errors.append(f"{job_dir.name}: {case.FILE} missing")
    elif check_case:
        errors += case.case_errors(root, job_dir)
    return errors


def general_prerequisite_errors(root: Path) -> list[str]:
    folder = master_resume_dir(root)
    return [] if (root / folder / "resume.md").exists() else [f"{folder.as_posix()}/resume.md missing"]


def master_placeholder_errors(root: Path) -> list[str]:
    """The master resume files (`resume.md`, `resume.html`) that still hold the archetype's `{{TARGET_ROLE}}`: a general link serves them, so the
    placeholder would reach the public page and the master PDF as the Highlights heading. Names the file only."""
    from .highlights import TARGET_ROLE_PLACEHOLDER

    folder = master_resume_dir(root)
    found = []
    for name in ("resume.md", "resume.html"):
        try:
            text = (root / folder / name).read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue  # a missing file is no leftover (general_prerequisite_errors names a missing resume.md)
        if TARGET_ROLE_PLACEHOLDER in text:
            found.append(f"{folder.as_posix()}/{name}: still holds {TARGET_ROLE_PLACEHOLDER}; write the real Highlights heading there before a general link serves it")
    return found


def pdf_path(root: Path, entry: dict) -> Path:
    """The PDF a link serves. Errors name the alias (owner-facing), never the token: this text reaches CI logs."""
    alias = str(entry.get("alias") or "")
    try:
        if entry_kind(entry) == "general":
            folder = master_resume_dir(root)
            path = root / folder / "resume.pdf"
            if not path.exists():
                raise TrackerError(f"{folder.as_posix()}/resume.pdf missing")
            return path
        return resume_pdf(root, store.jobs_dir(root) / str(entry.get("job") or ""))
    except TrackerError as exc:
        raise TrackerError(f"link {alias!r}: {exc}") from exc


def pdf_problem(root: Path, entry: dict) -> str | None:
    """The pdf_path error message for one link, or None when its PDF is in place."""
    try:
        pdf_path(root, entry)
        cover_pdf_path(root, entry)
    except TrackerError as exc:
        return str(exc)
    return None


def pdf_pairs(root: Path, entries: list[dict]) -> list[tuple[str, Path]]:
    """(R2 key, absolute path) per active link, in links.yaml order: the resume, then the cover PDF when the job has one.

    Revoked links upload nothing and are not checked.
    """
    pairs: list[tuple[str, Path]] = []
    for e in entries:
        if e.get("revoked") is not None:
            continue
        pairs.append((pdf_key(e["token"]), pdf_path(root, e).resolve()))
        cover = cover_pdf_path(root, e)
        if cover is not None:
            pairs.append((cover_pdf_key(e["token"]), cover.resolve()))
    return pairs


def _save(root: Path, entries: list[dict]) -> None:
    text = yaml.safe_dump({"links": entries}, sort_keys=False, allow_unicode=True, width=4096)
    target = links_file(root)
    fd, tmp = tempfile.mkstemp(dir=target.parent, prefix=target.name + ".")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
        os.replace(tmp, target)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def _guard(root: Path, text: str) -> list[str]:
    fact_sheet = (root / "profile" / "fact-sheet.md").read_text(encoding="utf-8")
    terms = guard.load_terms(root / "profile" / "confidential-terms.txt")
    return guard.check_outbound(text, fact_sheet, terms, config=guard.load_config(root))


def _city_findings(root: Path, intro: str, alias: str) -> list[str]:
    """The intro and alias are served verbatim, so the identity city word is a finding there too (named by field, never echoed)."""
    fact_sheet = (root / "profile" / "fact-sheet.md").read_text(encoding="utf-8")
    return blocks.city_findings(fact_sheet, [("intro", intro), ("alias", alias)])


KINDS = ("general", "company")


def create_link(root: Path, job_ref: str | None, alias: str, intro: str | None, today: date) -> tuple[str | None, list[str]]:
    """Mint a link. job_ref=None mints a general link (no job, intro optional). Findings mean nothing was written."""
    job_dir = store.resolve_job(root, job_ref) if job_ref else None
    kind = "company" if job_dir else "general"
    if not alias.strip():
        raise TrackerError("alias must not be empty")
    intro = (intro or "").strip()
    if kind == "company" and not intro:
        raise TrackerError("intro must not be empty")
    findings = [f"intro: {f}" for f in _guard(root, intro)] + [f"alias: {f}" for f in _guard(root, alias)]
    findings += _city_findings(root, intro, alias)
    problems = prerequisite_errors(root, job_dir) if job_dir else general_prerequisite_errors(root)
    findings += [f"prerequisite: {p}" for p in problems]
    if findings:
        return None, findings
    entries = load_links(root)
    taken = {e.get("token") for e in entries}
    token = secrets.token_urlsafe(TOKEN_BYTES)
    while token in taken or token.startswith("-"):  # a leading dash would parse as a CLI option
        token = secrets.token_urlsafe(TOKEN_BYTES)
    entries.append({
        "token": token, "kind": kind, "job": job_dir.name if job_dir else None, "alias": alias.strip(),
        "intro": intro, "created": today, "revoked": None,
    })
    _save(root, entries)
    return token, []


def revoke_link(root: Path, token: str, today: date) -> None:
    entries = load_links(root)
    match = next((e for e in entries if e.get("token") == token), None)
    if match is None:
        raise TrackerError(f"unknown token {token}")
    if match.get("revoked") is not None:
        raise TrackerError("token already revoked")
    match["revoked"] = today
    _save(root, entries)


def entry_errors(root: Path, entry: dict) -> list[str]:
    errors = []
    token = str(entry.get("token") or "")
    if not TOKEN_RE.fullmatch(token):
        errors.append("token format must be 22-64 url-safe characters")
    kind = entry_kind(entry)
    if kind not in KINDS:
        errors.append("kind must be general or company")
        kind = "company"
    job = entry.get("job")
    if kind == "general":
        if job is not None:
            errors.append("a general link must have job: null")
    else:
        job = str(job or "")
        if not job or "/" in job or ".." in job or not (store.jobs_dir(root) / job / "job.md").exists():
            errors.append(f"unknown job {job}")
    if not str(entry.get("alias") or "").strip():
        errors.append("alias must not be empty")
    if entry.get("revoked") is not None and not isinstance(entry.get("revoked"), date):
        errors.append("revoked must be a date or null")
    if not isinstance(entry.get("created"), date):
        errors.append("created must be a date")
    intro = str(entry.get("intro") or "")
    if kind == "company" and not intro.strip():
        errors.append("intro must not be empty")
    if entry.get("revoked") is None:  # a revoked link's text is never served again, so only its shape matters
        errors += _guard(root, intro) + _guard(root, str(entry.get("alias") or ""))
        errors += _city_findings(root, intro, str(entry.get("alias") or ""))
        if kind == "general":
            errors += general_prerequisite_errors(root) + master_placeholder_errors(root)
        elif not any(e.startswith("unknown job") for e in errors):
            errors += prerequisite_errors(root, store.jobs_dir(root) / job, check_case=False)
        if not any(e.startswith("unknown job") for e in errors):
            problem = pdf_problem(root, entry)  # the PDF is a deploy requirement: validate reports it as a finding
            if problem:
                errors.append(problem)
    return errors


def validate_links(root: Path) -> list[str]:
    try:
        entries = load_links(root)
    except TrackerError as exc:
        return [str(exc)]  # an unreadable file is a finding (exit 1), not a tool error
    errors, seen = [], set()
    for i, entry in enumerate(entries):
        token = entry.get("token")
        where = f"tracker/links.yaml[{i}]"  # index only: CI logs must never carry a token
        if token in seen:
            errors.append(f"{where}: duplicate token")
        seen.add(token)
        errors += [f"{where}: {e}" for e in entry_errors(root, entry)]
    return errors


def _q(value) -> str:
    if value is None:
        return "NULL"
    text = value.isoformat() if isinstance(value, date) else str(value)
    return "'" + text.replace("'", "''") + "'"


DOSSIER_COLUMNS = ("token", "kind", "company", "role", "applied_month", "why", "fit_json", "timeline_json", "resume_json", "cover_json", "pdf_key", "show_system", "cover_pdf_key", "highlights_json")
MAX_STATEMENT_BYTES = 100_000  # D1 rejects a single statement over 100 KB


def _dossier_upsert(row: dict) -> str:
    values = ", ".join(_q(row[column]) for column in DOSSIER_COLUMNS)
    updates = ", ".join(f"{column} = excluded.{column}" for column in DOSSIER_COLUMNS[1:])
    return f"INSERT INTO dossiers ({', '.join(DOSSIER_COLUMNS)}) VALUES ({values}) ON CONFLICT(token) DO UPDATE SET {updates};"


def to_sql(entries: list[dict], allow_empty: bool = False, dossiers: list[dict] | None = None) -> str:
    """D1 sync: prune rows missing from links.yaml, then upsert. A revocation is never cleared (COALESCE):
    an un-revoke means minting a new token. An empty file would wipe D1, so it needs allow_empty.
    With dossiers, the dossier prune comes first (D1 enforces the dossiers -> links foreign key) and
    the dossier upserts follow the link upserts. Every statement must fit D1's 100 KB cap."""
    if not entries and not allow_empty:
        raise TrackerError("links.yaml has no entries; refusing to prune D1 (use --allow-empty)")
    tokens = ", ".join(_q(e["token"]) for e in entries)
    statements = []
    if dossiers is not None:
        active = ", ".join(_q(d["token"]) for d in dossiers)
        statements.append(f"DELETE FROM dossiers WHERE token NOT IN ({active});" if dossiers else "DELETE FROM dossiers;")
    statements.append(f"DELETE FROM links WHERE token NOT IN ({tokens});" if entries else "DELETE FROM links;")
    statements += [
        f"INSERT INTO links (token, alias, intro, revoked) VALUES ({_q(e['token'])}, {_q(e['alias'])}, "
        f"{_q(e['intro'])}, {_q(e.get('revoked'))}) ON CONFLICT(token) DO UPDATE SET "
        "alias = excluded.alias, intro = excluded.intro, revoked = COALESCE(links.revoked, excluded.revoked);"
        for e in entries
    ]
    statements += [_dossier_upsert(row) for row in dossiers or []]
    statements.append(f"DELETE FROM opens WHERE token NOT IN ({tokens});" if entries else "DELETE FROM opens;")
    for statement in statements:
        size = len(statement.encode("utf-8"))
        if size > MAX_STATEMENT_BYTES:
            raise TrackerError(f"D1 statement over {MAX_STATEMENT_BYTES} bytes ({size}); shorten the document")
    return "\n".join(statements) + "\n"
