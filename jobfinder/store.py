"""All tracker reads and writes. Every write is validated before it reaches disk."""
from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

from . import frontmatter, history, ignored
from . import comp
from .comp import comp_flag, parse_base_range
from .filters import is_us_or_remote
from .frontmatter import SKIPPABLE, Doc, one_line
from .model import REMOTE_VALUES, TERMINAL, allowed_next, can_transition
from .normalize import match_key, slugify
from .validate import validate_contact, validate_job, validate_message

FOLLOW_UP_DAYS = 7
_ONSITE = re.compile(r"\b(on[- ]?site|in-office|in office)\b")
_UNSET = (None, "", "unknown")
# Single source of truth for the job schema: every key a new job.md carries, with its default.
NEW_JOB_DEFAULTS: dict = {
    "id": None, "company": None, "title": None, "urls": [], "source_ids": [], "sources": [],
    "location": "", "remote": "unknown", "comp_posted": None, "base_min": None, "base_max": None,
    "found": None, "status": "found", "score": None, "score_band": None, "comp_flag": "unknown",
    "score_reasons": [], "applied_on": None, "apply_method": None, "resume_version": None,
    "contacts": [], "next_action": "score", "next_action_due": None, "updated": None, "apply_url": None,
    "apply_url_source": None, "apply_url_suggested": None, "history": [],
}
JOB_KEYS = frozenset(NEW_JOB_DEFAULTS)
TRACKING_PARAMS = frozenset({"trackingid", "refid", "trk", "src", "source", "gh_src", "lever-source", "ref"})
PLATFORM_DOMAINS = frozenset({
    "linkedin", "google", "gmail", "zoom", "microsoft", "outlook", "calendly", "greenhouse",
    "greenhousemail", "lever", "ashbyhq", "workday", "myworkday",
})
PROTECTED_KEYS = frozenset({"id", "found", "source_ids", "history"})


class TrackerError(ValueError):
    """Raised when a tracker write would break the schema or the status rules."""


class ContactExists(TrackerError):
    """`add_contact(new_only=True)` met a contact file that is already there; nothing was written."""


@dataclass(frozen=True)
class Posting:
    company: str
    title: str
    url: str
    source: str
    source_id: str
    location: str = ""
    comp_posted: str | None = None
    description: str = ""
    remote: str | None = None


def infer_remote(location: str, explicit: str | None = None) -> str:
    if explicit in REMOTE_VALUES:
        return explicit
    text = location.lower()
    if "hybrid" in text:
        return "hybrid"
    if "remote" in text:
        return "remote-us" if is_us_or_remote(text) else "unknown"
    if _ONSITE.search(text):
        return "onsite"
    return "unknown"


def jobs_dir(root: Path) -> Path:
    return root / "tracker" / "jobs"


def contacts_dir(root: Path) -> Path:
    return root / "tracker" / "contacts"


def load_jobs(root: Path) -> list[tuple[Path, Doc]]:
    loaded = []
    for job_md in sorted(jobs_dir(root).glob("*/job.md")):
        try:
            loaded.append((job_md.parent, frontmatter.read(job_md)))
        except SKIPPABLE:
            continue
    return loaded


def read_job(job_dir: Path) -> Doc:
    """Read a job's job.md; any read or parse failure names the file."""
    try:
        return frontmatter.read(job_dir / "job.md")
    except SKIPPABLE as exc:
        raise TrackerError(f"{job_dir.name}/job.md: {one_line(exc)}") from exc


def find_job(root: Path, posting: Posting) -> Path | None:
    key = match_key(posting.company, posting.title)
    jobs = load_jobs(root)
    for path, doc in jobs:
        if posting.source_id in (doc.meta.get("source_ids") or []):
            return path
    for path, doc in jobs:
        if match_key(doc.meta.get("company") or "", doc.meta.get("title") or "") == key:
            return path
    return None


def _save_job(job_dir: Path, meta: dict, body: str) -> None:
    errors = validate_job(meta)
    if errors:
        raise TrackerError(f"{job_dir.name}: " + "; ".join(errors))
    frontmatter.write(job_dir / "job.md", Doc(meta, body))


def _union(existing: list, extra: str) -> tuple[list, bool]:
    return (existing, False) if extra in existing else ([*existing, extra], True)


def _is_tracking(param: str) -> bool:
    key = param.split("=", 1)[0].lower()
    return key in TRACKING_PARAMS or key.startswith("utm_")


def _clean_url(url: str) -> str:
    """Drop tracking params only; job-identifying params (gh_jid, ...) and the fragment stay."""
    parts = urlsplit(url)
    kept = [q for q in parts.query.split("&") if q and not _is_tracking(q)]
    return urlunsplit((parts.scheme, parts.netloc, parts.path, "&".join(kept), parts.fragment))


def _jd_text(posting: Posting, today: date) -> str:
    return (
        f"# {posting.title} — {posting.company}\n\nSource: {posting.url}\n"
        f"Captured: {today.isoformat()}\n\n{posting.description.strip()}\n"
    )


def _jd_is_empty(path: Path) -> bool:
    """True only for a missing/blank file or a generated one with no description yet."""
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return True
    except (OSError, UnicodeDecodeError):
        return False
    if not text.strip():
        return True
    match = re.search(r"^Captured:.*$", text, re.M)
    return match is not None and not text[match.end():].strip()


def fill_posting_text(job_dir: Path, url: str, text: str, today: date) -> None:
    """Write `text` as the job's `jd.md` in the shape a found posting has, under the tracker's own company and title, and stamp `updated`.
    The caller has checked that no posting text is there."""
    doc = read_job(job_dir)
    posting = Posting(company=str(doc.meta.get("company")), title=str(doc.meta.get("title")), url=url, source="", source_id="", description=text)
    body = _jd_text(posting, today)
    body.encode("utf-8")  # before any write: text that cannot be written changes nothing, and neither does a job that does not validate
    _save_job(job_dir, {**doc.meta, "updated": today}, doc.body)
    frontmatter.write_whole(job_dir / "jd.md", body)  # half a posting would count as one, and never be fetched again


jd_is_empty = _jd_is_empty  # public name for `jf local-data`: the one definition of "no posting text"


def _fill_empty(meta: dict, posting: Posting) -> bool:
    """Fill empty job fields from a duplicate posting. Returns True when anything changed."""
    before = dict(meta)
    if meta.get("comp_posted") in _UNSET and posting.comp_posted:
        lo, hi = parse_base_range(posting.comp_posted)
        meta.update(comp_posted=posting.comp_posted, base_min=lo, base_max=hi, comp_flag=comp_flag(lo, hi))
    if not meta.get("location") and posting.location:
        meta["location"] = posting.location
    if meta.get("remote") in _UNSET:
        meta["remote"] = infer_remote(meta.get("location") or "", posting.remote)
    return meta != before


def _merge(path: Path, posting: Posting, today: date) -> str:
    doc = frontmatter.read(path / "job.md")
    meta = dict(doc.meta)
    changed = False
    for key, value in (("urls", _clean_url(posting.url)), ("source_ids", posting.source_id), ("sources", posting.source)):
        meta[key], did_change = _union(list(meta.get(key) or []), value)
        changed = changed or did_change
    changed = _fill_empty(meta, posting) or changed
    jd_path = path / "jd.md"
    fill_jd = bool(posting.description.strip()) and _jd_is_empty(jd_path)
    if not changed and not fill_jd:
        return "unchanged"
    meta["updated"] = today
    _save_job(path, meta, doc.body)
    if fill_jd:
        jd_path.write_text(_jd_text(posting, today), encoding="utf-8")
    return "merged"


def _unique_dir(base: Path) -> Path:
    candidate, n = base, 2
    while candidate.exists():
        candidate, n = base.with_name(f"{base.name}-{n}"), n + 1
    return candidate


def upsert_job(
    root: Path, posting: Posting, today: date, *, force: bool = False, ignore_entries: list[dict] | None = None,
) -> tuple[Path | None, str]:
    """Write or merge one posting.

    A job already tracked keeps merging updates even when its company is ignored later. A new posting that
    `tracker/ignored.yaml` ignores is skipped as `(None, "ignored")` unless `force`; `ignore_entries` (from
    `ignored.load`) saves a re-read of the file per posting.
    """
    existing = find_job(root, posting)
    if existing is not None:
        return existing, _merge(existing, posting, today)
    if not force and ignored.is_ignored(root, posting, ignore_entries):
        return None, "ignored"
    job_dir = _unique_dir(jobs_dir(root) / f"{today.isoformat()}-{slugify(posting.company, 30)}-{slugify(posting.title, 40)}")
    base_min, base_max = parse_base_range(posting.comp_posted)
    meta = {
        **NEW_JOB_DEFAULTS,
        "id": job_dir.name,
        "company": posting.company,
        "title": posting.title,
        "urls": [_clean_url(posting.url)],
        "source_ids": [posting.source_id],
        "sources": [posting.source],
        "location": posting.location,
        "remote": infer_remote(posting.location, posting.remote),
        "comp_posted": posting.comp_posted,
        "base_min": base_min,
        "base_max": base_max,
        "found": today,
        "comp_flag": comp_flag(base_min, base_max),
        "updated": today,
        "history": [history.entry("status", today, history.current_via(), **{"from": None, "to": "found"})],
    }
    _save_job(job_dir, meta, "## Notes\n")
    (job_dir / "jd.md").write_text(_jd_text(posting, today), encoding="utf-8")
    return job_dir, "new"


def add_sources(root: Path, job_ref: str, sources: list[tuple[str, str]], today: date) -> None:
    """Record more (source, source id) pairs on a job. Its posting addresses are left as they are."""
    if not sources:
        return
    meta = read_job(resolve_job(root, job_ref)).meta
    words, ids = list(meta.get("sources") or []), list(meta.get("source_ids") or [])
    for source, source_id in sources:
        words, _ = _union(words, source)
        ids, _ = _union(ids, source_id)
    _apply(root, job_ref, {"sources": words, "source_ids": ids}, today)


def resolve_job(root: Path, job_ref: str) -> Path:
    if not job_ref or "/" in job_ref or ".." in job_ref:
        raise TrackerError(f"invalid job reference {job_ref!r}")
    exact = jobs_dir(root) / job_ref
    if (exact / "job.md").exists():
        return exact
    hits = [p for p in sorted(jobs_dir(root).glob("*/job.md")) if job_ref.lower() in p.parent.name]
    if not hits:
        raise TrackerError(f"no job matches {job_ref!r}")
    if len(hits) > 1:
        raise TrackerError(f"{job_ref!r} matches several jobs: {', '.join(h.parent.name for h in hits)}")
    return hits[0].parent


def _apply(root: Path, job_ref: str, updates: dict, today: date) -> Path:
    job_dir = resolve_job(root, job_ref)
    doc = read_job(job_dir)
    _save_job(job_dir, {**doc.meta, **updates, "updated": today}, doc.body)
    return job_dir


def _check_update_keys(updates: dict) -> None:
    bad = sorted(k for k in updates if k in PROTECTED_KEYS or k not in JOB_KEYS)
    if bad:
        raise TrackerError(f"cannot update field(s): {', '.join(bad)}")


def _checked_entry(
    kind: str, today: date, note: str | None, via: str | None, earlier: list | None = None, **fields,
) -> dict:
    """A validated history entry; a blank note is dropped, a bad entry raises.

    `earlier` is the history it will follow: an `undone` entry is only valid next to the entry it points at.
    Only the new entry's own problems count, so a damaged older entry never blocks a new one.
    """
    kept = note.strip() if note is not None and note.strip() else None
    logged = history.entry(kind, today, via or history.current_via(), kept, **fields)
    earlier = earlier or []
    mine = f"history[{len(earlier)}]"
    problems = [p for p in history.validate_history([*earlier, logged]) if p.startswith(mine)]
    if problems:
        raise TrackerError(f"cannot record the {kind} entry: {'; '.join(problems)}")
    return logged


def _status_entry(old: str | None, new: str, today: date, note: str | None = None, via: str | None = None) -> dict:
    """A validated `status` history entry; a blank note is dropped, a bad one raises."""
    return _checked_entry("status", today, note, via, **{"from": old or None, "to": new})


def set_status(
    root: Path, job_ref: str, new_status: str, today: date, updates: dict | None = None,
    *, note: str | None = None, via: str | None = None,
) -> Path:
    _check_update_keys({k: v for k, v in (updates or {}).items() if k != "status"})
    job_dir = resolve_job(root, job_ref)
    current = read_job(job_dir).meta
    old = current.get("status", "")
    if not can_transition(old, new_status):
        allowed = ", ".join(allowed_next(old)) or "none (final status)"
        raise TrackerError(f"cannot move {job_dir.name} from {old} to {new_status}; allowed: {allowed}")
    # A move makes the old follow-up stale, so clear it unless the caller (or a status default) sets one.
    defaults: dict = {"next_action": None, "next_action_due": None}
    if new_status == "applied":
        defaults.update(
            applied_on=current.get("applied_on") or today,
            next_action="follow up if no response",
            next_action_due=today + timedelta(days=FOLLOW_UP_DAYS),
        )
    if new_status == "pursue":
        defaults["next_action"] = "tailor resume"
    logged = _status_entry(old, new_status, today, note, via)
    changes = {**defaults, **_link_updates(current, updates or {}), "status": new_status, "history": history.append(current, logged)["history"]}
    path = _apply(root, job_dir.name, changes, today)
    if old == "tailored" and new_status != "tailored":
        from . import applyrun, formplan_user  # late import: they pull in the form-plan checks, and import this module

        applyrun.clear_after_write(root, job_dir.name)
        formplan_user.clear_after_write(root, job_dir.name)  # the form plan belongs to a tailored job; the status move was written, so the plan is spent
    return path


DEFAULT_FOLLOW_UP_ACTION = "follow up if no response"


def _reminder_job(root: Path, job_ref: str) -> tuple[Path, dict]:
    """The job folder and its meta, refusing a closed job: it has no reminder to change."""
    job_dir = resolve_job(root, job_ref)
    meta = read_job(job_dir).meta
    if meta.get("status") in TERMINAL:
        raise TrackerError(f"{job_dir.name} is closed ({meta['status']}); it has no reminder to change")
    return job_dir, meta


def _need_a_reminder(meta: dict, verb: str) -> None:
    if not meta.get("next_action"):
        raise TrackerError(f"no reminder to {verb}")


def _not_in_the_past(label: str, due: date, today: date) -> None:
    if due < today:
        raise TrackerError(f"{label} {due.isoformat()} is in the past (today is {today.isoformat()})")


def _log_reminder(root: Path, job_dir: Path, meta: dict, logged: dict, changes: dict, today: date) -> Path:
    return _apply(root, job_dir.name, {**changes, "history": history.append(meta, logged)["history"]}, today)


def dismiss_action(root: Path, job_ref: str, reason: str, today: date) -> Path:
    """Clear the job's reminder and log what it was, so `undo_history` can bring it back."""
    job_dir, meta = _reminder_job(root, job_ref)
    _need_a_reminder(meta, "dismiss")
    logged = _checked_entry(
        "dismissed", today, reason, None, action=meta.get("next_action") or None, due=meta.get("next_action_due"),
    )
    return _log_reminder(root, job_dir, meta, logged, {"next_action": None, "next_action_due": None}, today)


def snooze_action(root: Path, job_ref: str, to: date, today: date, reason: str | None = None) -> Path:
    """Move the reminder's due date to `to` (today or later); the action text stays."""
    job_dir, meta = _reminder_job(root, job_ref)
    _need_a_reminder(meta, "snooze")
    _not_in_the_past("snooze date", to, today)
    logged = _checked_entry(
        "snoozed", today, reason, None,
        action=meta.get("next_action") or None, from_due=meta.get("next_action_due"), to_due=to,
    )
    return _log_reminder(root, job_dir, meta, logged, {"next_action_due": to}, today)


def mark_followed_up(
    root: Path, job_ref: str, today: date, note: str | None = None, next_due: date | None = None,
) -> Path:
    """Log a follow-up and push the reminder out (`FOLLOW_UP_DAYS` from today unless `next_due` is given)."""
    job_dir, meta = _reminder_job(root, job_ref)
    if next_due is not None:
        _not_in_the_past("next due date", next_due, today)
    due = next_due or today + timedelta(days=FOLLOW_UP_DAYS)
    action = meta.get("next_action") or DEFAULT_FOLLOW_UP_ACTION
    logged = _checked_entry(
        "followed-up", today, note, None, action=action, prev_due=meta.get("next_action_due"), next_due=due,
    )
    return _log_reminder(root, job_dir, meta, logged, {"next_action": action, "next_action_due": due}, today)


def add_comment(root: Path, job_ref: str, note: str, today: date) -> Path:
    """Append a `comment` entry to any job's history, closed jobs included; nothing else on the job changes."""
    job_dir = resolve_job(root, job_ref)
    meta = read_job(job_dir).meta
    logged = _checked_entry("comment", today, note, None, meta.get("history") or [])
    from . import export  # export imports this module, so the import waits until it is needed

    problems = export.owner_note_problems(root, logged["note"])
    if problems:
        raise TrackerError(f"cannot record the comment: the owner export would refuse it ({', '.join(problems)}); reword it")
    return _apply(root, job_dir.name, {"history": history.append(meta, logged)["history"]}, today)


def _delete_comment(root: Path, job_dir: Path, meta: dict, ref: int, today: date) -> Path:
    problem = history.undo_problem(meta, ref)
    if problem:
        raise TrackerError(f"{job_dir.name}: {problem}")
    logged = _checked_entry("undone", today, None, None, meta["history"], ref=ref)
    return _apply(root, job_dir.name, {"history": history.append(meta, logged)["history"]}, today)


def undo_history(root: Path, job_ref: str, ref: int, today: date) -> Path:
    """Reverse one `dismissed` or `snoozed` entry, or delete a `comment` (by its index in `history`); see `history.undo_problem`."""
    job_dir = resolve_job(root, job_ref)
    meta = read_job(job_dir).meta
    entries = meta.get("history") or []
    if isinstance(ref, int) and 0 <= ref < len(entries) and isinstance(entries[ref], dict) and entries[ref].get("kind") == "comment":
        return _delete_comment(root, job_dir, meta, ref, today)
    job_dir, meta = _reminder_job(root, job_ref)
    problem = history.undo_problem(meta, ref)
    if problem:
        raise TrackerError(f"{job_dir.name}: {problem}")
    entries = meta["history"]
    target = entries[ref]
    restored_due = target.get("due") if target["kind"] == "dismissed" else target.get("from_due")
    logged = _checked_entry("undone", today, None, None, entries, ref=ref)
    changes = {"next_action": target.get("action"), "next_action_due": restored_due}
    return _log_reminder(root, job_dir, meta, logged, changes, today)


def backfill_history(root: Path, today: date) -> int:
    """Put `history.reconstruct` entries in front of every job's history; returns how many jobs changed.

    The new entries go first so the list stays in date order, and every `undone.ref` moves up by their count so it still
    points at the same entry. `updated` is left alone (this is not an edit by the owner). Every rebuilt job is checked
    before any file is written; if any fails, nothing is written and one TrackerError names the job ids (never their
    content). A job file that cannot be read is skipped; `jf validate` names it.
    """
    del today  # unused: each entry carries the date of the field it was rebuilt from
    rebuilt: list[tuple[Path, dict, str]] = []
    failed: list[str] = []
    for job_dir, doc in load_jobs(root):
        try:
            added = history.reconstruct(doc.meta)
            if not added:
                continue
            kept = history.shift_refs(doc.meta.get("history") or [], len(added), job_dir.name)
        except TrackerError:
            failed.append(job_dir.name)
            continue
        meta = {**doc.meta, "history": [*added, *kept]}
        if validate_job(meta):
            failed.append(job_dir.name)
        else:
            rebuilt.append((job_dir, meta, doc.body))
    if failed:
        raise TrackerError(f"history was not backfilled; fix {', '.join(failed)} first (jf validate says what is wrong)")
    for job_dir, meta, body in rebuilt:
        _save_job(job_dir, meta, body)
    return len(rebuilt)


def _link_updates(current: dict, updates: dict) -> dict:
    """Normalise the link fields of a write: tracking params never reach a committed job.md; a changed apply_url records
    where it came from (the caller's source, else "owner"; clearing the link clears the source); any write that sets
    apply_url without naming apply_url_suggested settles the pending suggestion, so it is cleared."""
    out = dict(updates)
    for key in ("apply_url", "apply_url_suggested"):
        if isinstance(out.get(key), str):
            out[key] = _clean_url(out[key])
    if "apply_url" in out:
        if "apply_url_suggested" not in out:
            out["apply_url_suggested"] = None
        if out["apply_url"] != current.get("apply_url") and "apply_url_source" not in out:
            out["apply_url_source"] = "owner" if out["apply_url"] else None
    return out


def update_fields(root: Path, job_ref: str, updates: dict, today: date) -> Path:
    if "status" in updates:
        raise TrackerError("status changes must use set-status so the transition rules apply")
    _check_update_keys(updates)
    updates = _link_updates(read_job(resolve_job(root, job_ref)).meta, updates)
    return _apply(root, job_ref, updates, today)


def current_comp_flag(meta: dict) -> str:
    """The pay check as the floors decide it today, from the job's stored range (the stored flag can predate a floors change)."""
    return comp_flag(meta.get("base_min"), meta.get("base_max"))


def restamp_comp_flags(root: Path, today: date) -> tuple[int, int]:
    """Recompute every job's `comp_flag` from its stored range; write only the jobs whose flag changes. Returns (changed, total).

    Unusable floors raise PrivateAnswersError before any job is written. Score and band stay: the subscores behind them are
    not stored, so a changed job needs a rescore."""
    comp.floors()  # refuse before writing anything
    folders = sorted(path.parent for path in jobs_dir(root).glob("*/job.md"))
    changed = 0
    for job_dir in folders:
        meta = read_job(job_dir).meta
        flag = current_comp_flag(meta)
        if meta.get("comp_flag") != flag:
            _apply(root, job_dir.name, {"comp_flag": flag}, today)
            changed += 1
    return changed, len(folders)


def record_score(root: Path, job_ref: str, score: int, band: str, reasons: list[str], today: date, note: str | None = None,
                 comp_flag_now: str | None = None) -> Path:
    job_dir = resolve_job(root, job_ref)
    meta = read_job(job_dir).meta
    status = meta.get("status")
    updates = {"score": score, "score_band": band, "score_reasons": reasons}
    if comp_flag_now is not None:
        updates["comp_flag"] = comp_flag_now
    if status in ("found", "scored"):
        updates.update(status="scored", next_action=f"decide: pursue or skip (suggested: {band})")
    if status == "found":  # a re-score of a scored job changes no status, so it logs nothing
        updates["history"] = history.append(meta, _status_entry(status, "scored", today, note))["history"]
    return _apply(root, job_dir.name, updates, today)


def _body_hash(body: str) -> str:
    return hashlib.sha1(body.strip().encode("utf-8")).hexdigest()[:12]


def _message_matcher(gmail_message_id, direction, channel, on, counterpart, subject, body):
    if gmail_message_id:
        return lambda doc: doc.meta.get("gmail_message_id") == gmail_message_id
    key = (on, direction, channel, counterpart, subject, _body_hash(body))

    def same(doc: Doc) -> bool:
        m = doc.meta
        found = (m.get("date"), m.get("direction"), m.get("channel"), m.get("counterpart"), m.get("subject"), _body_hash(doc.body))
        return not m.get("gmail_message_id") and found == key

    return same


def add_message(
    root: Path,
    job_ref: str,
    *,
    direction: str,
    channel: str,
    on: date,
    counterpart: str,
    subject: str,
    body: str,
    gmail_message_id: str | None = None,
    gmail_thread_id: str | None = None,
) -> tuple[Path, bool]:
    job_dir = resolve_job(root, job_ref)
    read_job(job_dir)  # refuse to file a message under an unreadable job
    messages = job_dir / "messages"
    same = _message_matcher(gmail_message_id, direction, channel, on, counterpart, subject, body)
    for existing in sorted(messages.glob("*.md")):
        try:
            if same(frontmatter.read(existing)):
                return existing, False
        except SKIPPABLE:
            continue
    meta = {
        "direction": direction,
        "channel": channel,
        "date": on,
        "counterpart": counterpart,
        "subject": subject,
        "job": job_dir.name,
        "gmail_message_id": gmail_message_id,
        "gmail_thread_id": gmail_thread_id,
    }
    errors = validate_message(meta)
    if errors:
        raise TrackerError(f"message for {job_dir.name}: " + "; ".join(errors))
    stem = f"{on.isoformat()}-{direction}-{channel}-{slugify(subject or counterpart, 40)}"
    path, n = messages / f"{stem}.md", 2
    while path.exists():
        path, n = messages / f"{stem}-{n}.md", n + 1
    frontmatter.write(path, Doc(meta, body if body.endswith("\n") else body + "\n"))
    return path, True


def add_contact(
    root: Path,
    *,
    name: str,
    kind: str,
    today: date,
    company: str | None = None,
    channel: str | None = None,
    email: str | None = None,
    linkedin_url: str | None = None,
    jobs: list[str] | None = None,
    notes: str | None = None,
    new_only: bool = False,
) -> Path:
    """Create or merge a contact. `new_only` refuses an existing file (ContactExists) instead of replacing its kind, company and email."""
    path = contacts_dir(root) / f"{slugify(name, 60)}.md"
    if new_only and (path.exists() or path.is_symlink()):
        raise ContactExists(f"contact {path.stem} already exists; --new-only will not change it")
    existing = frontmatter.read(path) if path.exists() else Doc({}, "## Notes\n")
    meta = dict(existing.meta)
    incoming = {"name": name, "kind": kind, "company": company, "channel": channel, "email": email, "linkedin_url": linkedin_url}
    meta.update({k: v for k, v in incoming.items() if v is not None})
    meta["jobs"] = sorted(set(meta.get("jobs") or []) | set(jobs or []))
    meta["last_touch"] = today
    meta.setdefault("next_action", None)
    meta.setdefault("next_action_due", None)
    errors = validate_contact(meta)
    if errors:
        raise TrackerError(f"contact {name}: " + "; ".join(errors))
    note_line = f"- {today.isoformat()}: {notes}"
    body = existing.body + (f"\n{note_line}\n" if notes and note_line not in existing.body.splitlines() else "")
    frontmatter.write(path, Doc(meta, body))
    return path


def _squash(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", text.lower())


def _address_labels(text: str) -> set[str]:
    """Squashed domain labels of e-mail addresses in text, skipping platform domains."""
    labels: set[str] = set()
    for token in text.lower().split():
        if "@" not in token:
            continue
        parts = {_squash(label) for label in token.rsplit("@", 1)[-1].split(".")} - {""}
        if not parts & PLATFORM_DOMAINS:
            labels |= parts
    return labels


def match_jobs(root: Path, text: str) -> list[str]:
    # URLs and addresses are handled by the address branch only, never by plain name matching.
    haystack = " ".join(t for t in text.lower().split() if "@" not in t and "/" not in t)
    labels = _address_labels(text)
    hits = []
    for path, doc in load_jobs(root):
        name = (doc.meta.get("company") or "").lower().strip()
        compact = _squash(name)
        by_name = bool(name) and re.search(rf"(?<![a-z0-9]){re.escape(name)}(?![a-z0-9])", haystack) is not None
        if by_name or (len(compact) >= 4 and compact in labels):
            hits.append(path.name)
    return hits


def contacts_at(root: Path, company: str) -> list[Path]:
    wanted = re.compile(rf"(?<![a-z0-9]){re.escape(company.lower())}(?![a-z0-9])")
    hits = []
    for path in sorted(contacts_dir(root).glob("*.md")):
        try:
            meta = frontmatter.read(path).meta
        except SKIPPABLE:
            continue
        if wanted.search(str(meta.get("company") or "").lower()):
            hits.append(path)
    return hits
