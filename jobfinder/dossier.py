"""One D1 dossier row per active link: documents as blocks, the derived timeline, the fit rows and the PDF key."""
from __future__ import annotations

import json
from datetime import date
from pathlib import Path

from . import blocks, case, guard, highlights, links, owner, replay, store
from .store import TrackerError
from .validate import other_runs_draft

FOUND_BOARD = "Found on a public job board"
FOUND_ALERT = "Found via an alert email"
FOUND_AGENT = "Found by the search agent"  # any other model.SOURCES value (linkedin-browse, manual) or none recorded
# The found line by job.md source (values from model.SOURCES). A job seen through several sources takes the first
# match in this order; every line is true for any job holding that source. Mirrored in site/lib/replay.ts.
FOUND_BY_SOURCE = (
    ("referral", "Came through a referral"),
    ("recruiter-email", "Came through a recruiter"),
    ("ats", FOUND_BOARD),
    ("linkedin-alert", FOUND_ALERT),
)
SCORED = "Scored against the rubric"
SCORED_PURSUE = SCORED + ": pursue"  # any other band stays private
DRAFTED = "Drafted from the fact sheet, {claims} traced claims"
GUARDED = "Guard and second reviewer passed"
SUBMITTED = "Reviewed and submitted by {name}"


def _iso(value) -> str | None:
    if value is None:
        return None
    return value.isoformat() if isinstance(value, date) else str(value)


def _json(value) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def month_label(day: date) -> str:
    return day.strftime("%b %Y")


def found_line(sources) -> str:
    """The first line of the timeline, mapped from the job's sources (FOUND_BY_SOURCE order); never a board claim it cannot back."""
    present = set(sources or [])
    return next((line for source, line in FOUND_BY_SOURCE if source in present), FOUND_AGENT)


def submitter(root: Path) -> str:
    """The name on the timeline's submit line: the first word of profile/owner.yaml display_name, as the page has always shown it."""
    return owner.load(root).display_name.split()[0]


def timeline(meta: dict, claims: int, submitter: str) -> list[dict]:
    """The five fixed lines of §3.3; the submit line is omitted until the job is applied."""
    found = found_line(meta.get("sources"))
    rows = [
        {"text": found, "date": _iso(meta.get("found"))},
        {"text": SCORED_PURSUE if meta.get("score_band") == "pursue" else SCORED, "date": None},
        {"text": DRAFTED.format(claims=claims), "date": None},
        {"text": GUARDED, "date": None},
    ]
    if meta.get("applied_on"):
        rows.append({"text": SUBMITTED.format(name=submitter), "date": _iso(meta["applied_on"])})
    return rows


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def _city(fact_sheet: str) -> str:
    """The identity city token. An identity line with no 'City, ST' segment would let the city through unstripped, so it fails."""
    city = blocks.city_token(fact_sheet)
    if not city and replay.identity_line(fact_sheet):
        raise TrackerError("fact-sheet identity line has no 'City, ST' segment; the city cannot be stripped from the dossier")
    return city


def _check_city_gone(entry: dict, city: str, *documents: list[dict] | None) -> None:
    """Backstop for spellings strip_city misses ('SPRINGFIELD IL', 'Springfield IL'). Names the alias, never the city."""
    word = blocks.city_word(city)
    if word is None:
        return
    for document in documents:
        if any(word.search(block["text"]) for block in document or []):
            raise TrackerError(f"link '{entry.get('alias')}': the city survives in the resume or cover blocks; fix the spelling or the twin")


def _guard_documents(entry: dict, root: Path, fact_sheet: str, *documents: list[dict] | None) -> None:
    """Spec section 6: the resume and cover blocks pass the outbound guard. Findings are reported by kind only, never by the offending text."""
    terms = guard.load_terms(root / "profile" / "confidential-terms.txt")
    config = guard.load_config(root)
    kinds: set[str] = set()
    for document in documents:
        text = "\n".join(block["text"] for block in document or [])
        for finding in guard.check_outbound(text, fact_sheet, terms, config=config):
            kinds.add(finding.split(": ", 1)[1].split(":")[0] if ": " in finding else "finding")
    if kinds:
        raise TrackerError(f"link '{entry.get('alias')}': guard findings in resume or cover ({', '.join(sorted(kinds))})")


def _general_row(root: Path, entry: dict, city: str, fact_sheet: str) -> dict:
    problems = links.general_prerequisite_errors(root)
    if problems:
        raise TrackerError("; ".join(problems))
    resume = blocks.strip_city(blocks.md_to_blocks(_read(root / links.master_resume_dir(root) / "resume.md")), city)
    _check_city_gone(entry, city, resume)
    _guard_documents(entry, root, fact_sheet, resume)
    return {
        "token": entry["token"], "kind": "general", "company": None, "role": None,
        "applied_month": month_label(entry["created"]), "why": None, "fit_json": None, "timeline_json": None,
        "resume_json": _json(resume), "cover_json": None, "pdf_key": links.pdf_key(entry["token"]), "show_system": 1,
        "cover_pdf_key": None, "highlights_json": None,
    }


def _company_row(root: Path, entry: dict, city: str, fact_sheet: str) -> dict:
    job_dir = store.jobs_dir(root) / str(entry.get("job") or "")
    problems = links.prerequisite_errors(root, job_dir)
    if problems:
        raise TrackerError("; ".join(problems))
    meta = store.read_job(job_dir).meta
    data = case.load_case(job_dir)
    content = company_content(root, job_dir, meta, entry, data, _read(job_dir / "resume.md"), _read(job_dir / "cover.md"),
                              meta.get("applied_on") or entry["created"], city=city, fact_sheet=fact_sheet)
    show_system = 1 if data.get("show_system", True) else 0
    cover_key = links.cover_pdf_key(entry["token"]) if links.cover_pdf_path(root, entry) is not None else None
    top = content.pop("highlights_json")  # last in the row, as in links.DOSSIER_COLUMNS
    return {"token": entry["token"], "kind": "company", **content, "pdf_key": links.pdf_key(entry["token"]), "show_system": show_system,
            "cover_pdf_key": cover_key, "highlights_json": top}


def _highlight_blocks(resume_text: str, city: str) -> list[dict]:
    """The Highlights bullets as list blocks, reduced to visible text and city-stripped like the resume blocks (private comments dropped first)."""
    visible = blocks.UNCLOSED_COMMENT.sub("", blocks.COMMENT.sub(" ", resume_text))
    items = [{"t": "li", "text": blocks.inline_text(bullet)} for bullet in highlights.markdown_bullets(visible)]
    return blocks.strip_city([item for item in items if item["text"]], city)


def _case_highlight_blocks(items: list, city: str) -> list[dict]:
    """The `highlights:` texts of case.yaml as list blocks, city-stripped like the resume blocks (plain text, no markdown to reduce)."""
    texts = [" ".join(item["text"].split()) for item in items if isinstance(item, dict) and isinstance(item.get("text"), str)]
    return blocks.strip_city([{"t": "li", "text": text} for text in texts if text], city)


def company_content(root: Path, job_dir: Path, meta: dict, entry: dict, data: dict, resume_text: str, cover_text: str, applied,
                    *, city: str | None = None, fact_sheet: str | None = None) -> dict:
    """What a company case page shows, with its guard and city checks (the Highlights row from case.yaml `highlights` when it has them, else from
    resume.md). The draft preview passes draft text and a stand-in link."""
    if fact_sheet is None:
        fact_sheet = _read(root / "profile" / "fact-sheet.md")
    if city is None:
        city = _city(fact_sheet)
    resume = blocks.strip_city(blocks.md_to_blocks(resume_text), city)
    cover = blocks.strip_city(blocks.md_to_blocks(cover_text), city)
    # case.yaml `highlights:` (page-only, owner ruling 2026-11-28) win over the resume.md parse, so an applied job's page can differ from what was sent.
    from_case = data.get("highlights")
    top = _case_highlight_blocks(from_case, city) if isinstance(from_case, list) and from_case else _highlight_blocks(resume_text, city)
    _check_city_gone(entry, city, resume, cover, top)
    _guard_documents(entry, root, fact_sheet, resume, cover, top)
    fit = [{"need": row["need"].strip(), "evidence": row["evidence"].strip()} for row in data["fit"]]
    claims = len(replay.traced_claims(job_dir / "claims.md", fact_sheet))
    return {
        "company": meta["company"], "role": meta["title"],
        "applied_month": month_label(applied), "why": data["why"].strip(), "fit_json": _json(fit),
        "timeline_json": _json(timeline(meta, claims, submitter(root))), "resume_json": _json(resume), "cover_json": _json(cover),
        "highlights_json": _json([block["text"] for block in top]) if top else None,
    }


def build_row(root: Path, entry: dict) -> dict:
    """The dossier row for one link. An incomplete job folder raises TrackerError: the sync must fail, never emit a partial row."""
    fact_sheet = _read(root / "profile" / "fact-sheet.md")
    city = _city(fact_sheet)
    if links.entry_kind(entry) == "general":
        return _general_row(root, entry, city, fact_sheet)
    return _company_row(root, entry, city, fact_sheet)


def rows_for(root: Path, entries: list[dict]) -> list[dict]:
    """Rows for active links only; a revoked link's row is pruned by the sync."""
    return [build_row(root, e) for e in entries if e.get("revoked") is None]


def validate_dossiers(root: Path) -> list[str]:
    """`jf validate`'s dry run of the sync: every active link's dossier is built in memory, so a guard hit, a surviving city or a
    lost twin fails locally and in CI, not first at deploy. An entry with link findings is skipped (validate_links reports it).
    Findings carry the index and the alias, never the token. A company link whose job another tailor run is redrafting right now (a live manager
    lists that run: `validate.other_runs_draft`) is not built: the dossier reads that job's half-written drafts. Its link checks above still run,
    its own run builds it, and so does every validate outside a tailor run (CI, the deploy)."""
    errors = []
    try:
        entries = links.load_links(root)
    except TrackerError:
        return []  # validate_links reports an unreadable links.yaml
    for i, entry in enumerate(entries):
        if entry.get("revoked") is not None or links.entry_errors(root, entry):
            continue
        if links.entry_kind(entry) == "company" and other_runs_draft(root, store.jobs_dir(root) / str(entry.get("job") or "")):
            continue
        try:
            build_row(root, entry)
        except TrackerError as exc:
            errors.append(f"tracker/links.yaml[{i}]: dossier for '{entry.get('alias')}': {exc}")
    return errors
