"""`jf` command line: thin wrappers over the library, used by the Claude Code commands."""
from __future__ import annotations

import argparse
import dataclasses
import json
import os
import re
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import yaml

from . import answers, apply_record, applyrun, bank, candidates, candidates_cli, case, comp, companies_cmd, criteria, dossier, draft_preview, email_seeds, employer_cmd, export, extension_cmd, fetch_posting, fillplan, floors_cmd, formplan, forms, gitops, guard, help_page, history, ignored, index, init_workspace, leak, links, linktokens, local, localdata, model, onboard, owner, private_answers, render, replay, repo_cmd, revalidate, score, session, setup_cmd, site_status, skills_index, state, store, tailor_finalize, tailor_guard, template_export, upstream, validate
from . import filters, version
from .filters import is_target
from .sources import ats, gmail

EXIT_OK, EXIT_FINDINGS, EXIT_USAGE = 0, 1, 2
STATE_KEYS = {"alerts": "last_gmail_alerts", "replies": "last_check_email", "recruiters": "last_gmail_recruiters"}
REPLAY_STOPWORDS = frozenset({"with", "company", "and", "the", "group", "labs", "inc", "corp", "partners", "technologies", "systems", "deployment"})
LOCATION_STOPWORDS = frozenset({"remote", "office", "area", "united", "states", "hybrid", "onsite", "on", "site", "county", "metro", "greater"})
QUERIES = {"alerts": gmail.ALERT_QUERY, "replies": gmail.REPLY_QUERY_TEMPLATE, "recruiters": gmail.RECRUITER_QUERY_TEMPLATE}


def _today() -> date:
    override = os.environ.get("JF_TODAY")
    return date.fromisoformat(override) if override else date.today()


INT_FIELDS = frozenset({"score", "base_min", "base_max"})
DATE_FIELDS = frozenset({"next_action_due", "applied_on"})
LIST_FIELDS = frozenset({"contacts", "score_reasons", "urls"})
TEXT_FIELDS = frozenset({"location"})  # cleared to "" (as for new jobs), never null
POSTING_FIELDS = frozenset(f.name for f in dataclasses.fields(store.Posting))
POSTING_REQUIRED = ("company", "title", "url", "source", "source_id")


def _typed_value(key: str, raw: str):
    """Plain string unless the key has a known non-text type; an empty value clears the field."""
    if not raw.strip():
        return [] if key in LIST_FIELDS else "" if key in TEXT_FIELDS else None
    if key in INT_FIELDS:
        return int(raw)
    if key in DATE_FIELDS:
        return date.fromisoformat(raw.strip())
    if key in LIST_FIELDS:
        value = yaml.safe_load(raw)
        if not isinstance(value, list):
            raise ValueError(f"--field {key} expects a YAML list (got {raw!r})")
        return value
    return raw


def _fields(pairs: list[str] | None) -> dict:
    parsed = {}
    for pair in pairs or []:
        key, sep, value = pair.partition("=")
        if not sep or not key.strip():
            raise ValueError(f"--field expects key=value (got {pair!r})")
        parsed[key.strip()] = _typed_value(key.strip(), value)
    return parsed


def _updates(args) -> dict:
    updates = _fields(args.field)
    if args.next_action is not None:
        updates["next_action"] = args.next_action
    if args.due is not None:
        updates["next_action_due"] = date.fromisoformat(args.due)
    return updates


def _read_input(source: str | None) -> str:
    return sys.stdin.read() if source in (None, "-") else Path(source).read_text(encoding="utf-8")


def cmd_revalidate(root, args):
    rows = revalidate.check(root, job=args.job, fetch=not args.no_fetch)
    if args.json:
        print(json.dumps(rows))
    else:
        for row in rows:
            print(f"{row['id']}\t{row['posting']}\t{row['filters']}")
    return EXIT_FINDINGS if revalidate.has_findings(rows) else EXIT_OK


def validate_errors(root) -> list[str]:
    """Every error `jf validate` reports (warnings aside). `jf onboard status` reads it too."""
    errors = validate.validate_tree(root) + links.validate_links(root) + case.validate_cases(root) + dossier.validate_dossiers(root)
    errors += bank.validate_errors(root)
    errors += criteria.validate_errors(root)
    errors += owner.validate_errors(root)
    errors += employer_cmd.validate_errors(root)
    return errors


def cmd_validate(root, args):
    with validate.ps_cache():  # one `ps` per pid for the whole run, not one per job
        errors = validate_errors(root)
        warnings = validate.validate_warnings(root)
    summary = f"{len(errors)} problem(s), {len(warnings)} warning(s)"  # stays the last line: the local manager shows it
    print("\n".join(errors + [f"warning: {w}" for w in warnings] + [summary]))
    return EXIT_FINDINGS if errors else EXIT_OK


def cmd_index(root, args):
    print(index.write_index(root, _today()))
    return EXIT_OK


def cmd_status(root, args):
    entries, warnings = index.load_entries(root)
    print(index.summarize(entries, _today()))
    for warning in warnings:
        print(f"warning: {warning}")
    return EXIT_OK


def _check_posting(index: int, item) -> store.Posting:
    def fail(message: str):
        raise ValueError(f"upsert item {index}: {message}")

    if not isinstance(item, dict):
        fail(f"expected an object, got {type(item).__name__}")
    unknown = sorted(set(item) - POSTING_FIELDS)
    if unknown:
        fail(f"unknown field(s): {', '.join(unknown)}")
    for key in POSTING_REQUIRED:
        if not isinstance(item.get(key), str) or not item[key].strip():
            fail(f"{key} must be a non-empty string")
    for key in ("location", "description"):
        if item.get(key) is None:
            item = {**item, key: ""}  # null means "unknown"; stored as an empty string
        elif not isinstance(item[key], str):
            fail(f"{key} must be a string or null")
    if item.get("comp_posted") is not None and not isinstance(item["comp_posted"], str):
        fail("comp_posted must be a string or null")
    if item.get("remote") is not None and item["remote"] not in model.REMOTE_VALUES:
        fail(f"remote must be one of {', '.join(model.REMOTE_VALUES)}")
    if item["source"] not in model.SOURCES:
        fail(f"source must be one of {', '.join(model.SOURCES)}")
    return store.Posting(**item)


def cmd_upsert(root, args):
    ignored.load(root)  # a malformed ignore file stops the run before the first posting is written
    data = json.loads(_read_input(args.json))
    items = data if isinstance(data, list) else [data]
    postings = [_check_posting(i, item) for i, item in enumerate(items)]
    results = []
    for index, posting in enumerate(postings):
        try:
            path, outcome = store.upsert_job(root, posting, _today())
        except Exception as exc:  # report what was already written so the caller can recover
            print(json.dumps([*results, {"error": str(exc), "at": index}], indent=2))
            return _fail(f"upsert item {index}: {exc}")
        results.append({"id": path.name if path else None, "result": outcome})
    print(json.dumps(results, indent=2))
    return EXIT_OK


def cmd_set_status(root, args):
    print(store.set_status(root, args.job, args.status, _today(), _updates(args), note=args.note, via=args.via).name)
    return EXIT_OK


def _iso_date(flag: str, raw: str) -> date:
    try:
        return date.fromisoformat(raw.strip())
    except ValueError:
        raise ValueError(f"{flag} must be a date written YYYY-MM-DD (got {raw!r})") from None


def _print_new_entry(job_path) -> int:
    print(f"{job_path.name} #{len(store.read_job(job_path).meta['history']) - 1}")
    return EXIT_OK


def cmd_dismiss(root, args):
    return _print_new_entry(store.dismiss_action(root, args.job, args.reason, _today()))


def cmd_snooze(root, args):
    to = _iso_date("--to", args.to)
    return _print_new_entry(store.snooze_action(root, args.job, to, _today(), args.reason))


def cmd_followed_up(root, args):
    next_due = _iso_date("--next-due", args.next_due) if args.next_due else None
    return _print_new_entry(store.mark_followed_up(root, args.job, _today(), args.note, next_due))


def cmd_undo(root, args):
    try:
        ref = int(args.entry)
    except ValueError:
        raise ValueError(f"entry must be a whole number, the index of a history entry (got {args.entry!r})") from None
    return _print_new_entry(store.undo_history(root, args.job, ref, _today()))


def cmd_comment(root, args):
    note = args.note if args.note is not None else _read_input(args.note_file)
    return _print_new_entry(store.add_comment(root, args.job, note, _today()))


def cmd_history_backfill(root, args):
    print(f"backfilled {store.backfill_history(root, _today())} job(s)")
    return EXIT_OK


def cmd_update(root, args):
    print(store.update_fields(root, args.job, _updates(args), _today()).name)
    return EXIT_OK


def cmd_score(root, args):
    job_dir = store.resolve_job(root, args.job)
    flag = store.current_comp_flag(store.read_job(job_dir).meta)
    result = score.combine(
        function=args.function, company=args.company, title=args.title,
        location=args.location, team=args.team, comp_flag=flag,
    )
    reasons = list(result.gates)
    if args.reasons_file:
        lines = (line.strip().removeprefix("- ").strip() for line in _read_input(args.reasons_file).splitlines())
        reasons += [line for line in lines if line]
    store.record_score(root, job_dir.name, result.score, result.band, reasons, _today(), comp_flag_now=flag)
    print(json.dumps({"id": job_dir.name, "score": result.score, "band": result.band, "gates": list(result.gates)}))
    return EXIT_OK


def _subject_and_body(args) -> tuple[str, str]:
    """`--subject-first-line` takes the subject from the first line of the body file (the rest is the body), so a subject with
    spaces or quotes never has to ride on a command line."""
    body = _read_input(args.body_file) if args.body_file else ""
    if not args.subject_first_line:
        return args.subject, body
    if args.subject != "":
        raise ValueError("use --subject or --subject-first-line, not both")
    if not args.body_file:
        raise ValueError("--subject-first-line needs --body-file")
    first, _, rest = body.lstrip("\n").partition("\n")
    if not first.strip():
        raise ValueError("--subject-first-line: the body file has no first line")
    return first.strip(), rest.lstrip("\n")


EARLIEST_MESSAGE_DATE = date(2000, 1, 1)


def _message_date(text: str) -> date:
    """The date of a message: a real calendar date from 2000-01-01 through tomorrow (a mail sent late in another time zone)."""
    on = date.fromisoformat(text)
    if not EARLIEST_MESSAGE_DATE <= on <= _today() + timedelta(days=1):
        raise ValueError(f"--date {text} is outside {EARLIEST_MESSAGE_DATE.isoformat()} through tomorrow")
    return on


def cmd_add_message(root, args):
    subject, body = _subject_and_body(args)
    path, created = store.add_message(
        root, args.job, direction=args.direction, channel=args.channel, on=_message_date(args.date),
        counterpart=args.counterpart, subject=subject, body=body,
        gmail_message_id=args.gmail_id, gmail_thread_id=args.thread_id,
    )
    print(f"{'created' if created else 'exists'}: {path.relative_to(root)}")
    return EXIT_OK


def cmd_add_contact(root, args):
    job_dirs = [store.resolve_job(root, ref) for ref in args.job or []]
    for job_dir in job_dirs:
        store.read_job(job_dir)
    jobs = [job_dir.name for job_dir in job_dirs]
    try:
        path = store.add_contact(
            root, name=" ".join(args.name), kind=args.kind, today=_today(), company=" ".join(args.company) if args.company else None, channel=args.channel,
            email=args.email, linkedin_url=args.linkedin_url, jobs=jobs, notes=args.notes, new_only=args.new_only,
        )
    except store.ContactExists as exc:
        print(f"error: {exc}", file=sys.stderr)
        return EXIT_FINDINGS
    print(path.relative_to(root))
    return EXIT_OK


def cmd_match(root, args):
    hits = store.match_jobs(root, args.text)
    print("\n".join(hits))
    return EXIT_OK if hits else EXIT_FINDINGS


def cmd_contacts(root, args):
    hits = store.contacts_at(root, args.company)
    print("\n".join(str(p.relative_to(root)) for p in hits))
    return EXIT_OK


def cmd_comp(root, args):
    low, high = comp.parse_base_range(args.text)
    print(json.dumps({"base_min": low, "base_max": high, "comp_flag": comp.comp_flag(low, high)}))
    return EXIT_OK


def _rule_only(finding: str) -> str:
    """`line 3: confidential term: x` -> `line 3: confidential term`. A finding is `line N: <rule>: <matched text>`; run mode keeps the rule only."""
    line, _, rest = finding.partition(": ")
    return f"{line}: {rest.partition(': ')[0]}"


def cmd_guard(root, args):
    # No fact sheet yet (a fresh template copy) means nothing is citable: every dollar amount is a finding, so this only tightens.
    sheet_path = root / "profile" / "fact-sheet.md"
    fact_sheet = sheet_path.read_text(encoding="utf-8") if sheet_path.is_file() else ""
    terms = guard.load_terms(root / "profile" / "confidential-terms.txt")
    config = guard.load_config(root)
    total = 0
    for name in args.files:
        for finding in guard.check_outbound(Path(name).read_text(encoding="utf-8"), fact_sheet, terms, config=config):
            print(f"{name}: {_rule_only(finding) if args.quiet_terms else finding}")
            total += 1
    print("guard: clean" if total == 0 else f"guard: {total} finding(s)")
    return EXIT_FINDINGS if total else EXIT_OK


def cmd_export(root, args):
    generated_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
    for path in export.write_bundles(root, Path(args.out), generated_at):
        print(path)
    return EXIT_OK


def cmd_local_data(root, args):
    generated_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
    try:
        bundle = localdata.build(root, generated_at)
        localdata.assert_clean(bundle, root)
        text = json.dumps(bundle)
    except private_answers.PrivateAnswersError as exc:
        return _fail(str(exc))  # names the file and the bank key, never a value: the audit cannot run without it
    except bank.BankError:
        # Parser messages quote the offending line, which may be a comp value: never forward them.
        return _fail("answer bank invalid; run jf bank check")
    except yaml.YAMLError:
        return _fail("workspace config YAML invalid; run jf validate")
    except Exception as exc:  # fail closed: owner data reaches stdout only after the audit passed
        if os.environ.get("JF_DEBUG"):
            raise
        return _fail(str(exc))
    print(text)
    return EXIT_OK


def cmd_export_replay(root, args):
    meta = store.read_job(store.resolve_job(root, args.job)).meta
    company = meta.get("company") or ""
    words = [w for w in re.split(r"\W+", company) if len(w) > 3 and w.lower() not in REPLAY_STOPWORDS]
    report = replay.build_replay_report(root, args.job, args.alias, args.redact or [])
    data = report.data
    for reason, claim in report.dropped:
        print(f"replay: dropped ({reason}) {claim[:40]}", file=sys.stderr)
    place = [w for w in re.split(r"\W+", meta.get("location") or "") if len(w) > 3 and w.lower() not in LOCATION_STOPWORDS | REPLAY_STOPWORDS]
    names = sorted({company, meta.get("title") or "", *(args.redact or []), *place} - {""})
    findings = report.trace_findings + replay.check_replay(root, data, names, sorted(set(words)))
    if findings:
        print("\n".join(f"replay: {f}" for f in findings), file=sys.stderr)
        return EXIT_FINDINGS
    Path(args.out).write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(args.out)
    return EXIT_OK


def cmd_leak_check(root, args):
    data = Path(args.data)
    bundles = {name: json.loads((data / f"{name}.json").read_text(encoding="utf-8")) for name in ("owner", "shared", "public")}
    needles = leak.private_needles(bundles["owner"], bundles["shared"], bundles["public"])
    if not needles and bundles["owner"].get("jobs"):
        raise ValueError("leak-check: no needles derived from a non-empty owner bundle; refusing a vacuous pass")
    needles.update(leak.dossier_needles(root))
    allowed = sorted(set(args.allow_name or []))
    needles = leak.allow_names(needles, allowed)
    dossier_count = sum(1 for tier, _ in needles.values() if tier == leak.DOSSIER_TIER)
    findings = [f for directory in args.dir for f in leak.scan(Path(directory), needles)]
    summary = f"leak-check: {len(findings)} finding(s), {len(needles)} needle(s), dossier needles: {dossier_count}"
    summary += f", allowed: {', '.join(allowed)}" if allowed else ""
    print("\n".join(findings + [summary]))
    return EXIT_FINDINGS if findings else EXIT_OK


def cmd_render(root, args):
    html = Path(args.html)
    pdf = Path(args.pdf) if args.pdf else html.with_suffix(".pdf")
    render.html_to_pdf(html, pdf, locked_down=not args.trusted)
    pages = render.page_count(pdf)
    print(f"{pdf} ({pages} page(s))")
    return EXIT_FINDINGS if args.max_pages is not None and pages > args.max_pages else EXIT_OK


def _ingest_posting(root, company, posting, summary, ignore_entries, rules) -> None:
    try:
        if not is_target(posting.title, posting.location, rules):
            summary["filtered_out"] += 1
            return
        path, outcome = store.upsert_job(root, posting, _today(), ignore_entries=ignore_entries)
    except Exception as exc:  # one bad posting must never abort the run
        summary["failed"].append(f"{company.name}: {posting.title}: {exc}")
        return
    if outcome == "new":
        summary["new"].append(path.name)
    else:
        summary[outcome] += 1


def _collect_candidate(posting, found: list, summary: dict, rules) -> None:
    """Candidates mode: a posting the criteria filters keep becomes an item for `candidates.add`; no job is written."""
    if is_target(posting.title, posting.location, rules):
        found.append(candidates.item_from_posting(posting))
    else:
        summary["filtered_out"] += 1


def cmd_fetch_ats(root, args):
    ignore_entries = ignored.load(root)  # once per run; a malformed file stops the run (exit 2) before anything is written
    rules = filters.load_rules(root)  # once per run; an unknown filter word stops the run (exit 2)
    if args.candidates:
        candidates.require_run(root, args.candidates, mode="boards")
    companies = ats.load_companies(root / "research" / "companies.yaml")
    selected = [c for c in companies if c.ats and (args.company is None or c.slug == args.company)]
    if args.company is not None and not selected:
        raise ValueError(f"no ATS company with slug {args.company}")
    summary = {"companies": len(selected), "new": [], "merged": 0, "unchanged": 0, "ignored": 0, "filtered_out": 0, "failed": []}
    if args.candidates:
        summary = {"companies": len(selected), "candidates": None, "filtered_out": 0, "failed": []}
    found: list[dict] = []
    boards_failed = 0
    for company in selected:
        try:
            postings = ats.fetch_company(company)
        except ats.FetchError as exc:
            summary["failed"].append(str(exc))
            boards_failed += 1
            continue
        summary["failed"] += [f"{company.slug}: {error}" for error in getattr(postings, "skipped", [])]
        for posting in postings:
            if args.candidates:
                _collect_candidate(posting, found, summary, rules)
            else:
                _ingest_posting(root, company, posting, summary, ignore_entries, rules)
    if args.candidates:
        summary["candidates"] = candidates.add_many(root, args.candidates, found, _today())
    print(json.dumps(summary, indent=2))
    # A scheduled run must see total failure in the exit code.
    return EXIT_FINDINGS if selected and boards_failed == len(selected) else EXIT_OK


def cmd_linkedin_ids(root, args):
    print("\n".join(gmail.extract_linkedin_job_ids(_read_input(args.source))))
    return EXIT_OK


def cmd_gmail_query(root, args):
    print(gmail.build_query(QUERIES[args.kind], state.get(root, STATE_KEYS[args.kind])))
    return EXIT_OK


def cmd_email_seeds(root, args):
    found = email_seeds.seeds(root, args.job)
    if found.employer:
        print(email_seeds.EMPLOYER_COMPANY_MESSAGE)
        return EXIT_FINDINGS
    query = email_seeds.build_query(found)
    if not query:
        if not args.json:
            print("no domain or contact known for this job, so there is nothing to search for")
        return EXIT_FINDINGS
    if args.json:
        print(json.dumps({"company": found.company, "domains": found.domains, "addresses": found.addresses, "relays": found.relays, "query": query}))
        return EXIT_OK
    print(f"company: {found.company}")
    print(f"query: {query}")
    return EXIT_OK


def cmd_state(root, args):
    if args.action == "get":
        print(state.get(root, args.key) or "")
    else:
        if args.value is None:
            raise ValueError("state set requires a value")
        state.put(root, args.key, args.value)
    return EXIT_OK


def _add_update_flags(parser):
    parser.add_argument("--next-action")
    parser.add_argument("--due")
    parser.add_argument(
        "--field", action="append",
        help="key=value; string, typed for score/base_min/base_max/next_action_due/applied_on/contacts/score_reasons/urls",
    )


def _add_job_commands(sub) -> None:
    sub.add_parser("validate", help="check the tracker and profile files; exit 1 on a problem").set_defaults(func=cmd_validate)
    p = sub.add_parser("revalidate", help="do open jobs still exist and still fit the title and location filters; reports, changes nothing")
    p.add_argument("--job")
    p.add_argument("--json", action="store_true")
    p.add_argument("--no-fetch", action="store_true", help="check the filters only")
    p.set_defaults(func=cmd_revalidate)
    sub.add_parser("index", help="rewrite tracker/INDEX.md (generated; never edit it by hand)").set_defaults(func=cmd_index)
    sub.add_parser("status", help="what is overdue, due soon or waiting on you").set_defaults(func=cmd_status)

    p = sub.add_parser("upsert", help="add or update jobs from JSON (a posting or a list)")
    p.add_argument("--json", required=True)
    p.set_defaults(func=cmd_upsert)

    p = sub.add_parser("set-status", help="move a job to another status (only the moves jf allows)")
    p.add_argument("job")
    p.add_argument("status")
    p.add_argument("--note", help="one line kept in the job's history")
    p.add_argument("--via", choices=history.LIVE_VIAS, help="which door the change came through (default: JF_VIA, else the run kind, else cli)")
    _add_update_flags(p)
    p.set_defaults(func=cmd_set_status)

    p = sub.add_parser("dismiss", help="clear a job's reminder and log what it was")
    p.add_argument("job")
    p.add_argument("--reason", required=True, help="one line kept in the job's history")
    p.set_defaults(func=cmd_dismiss)

    p = sub.add_parser("snooze", help="move a job's reminder to a later date")
    p.add_argument("job")
    p.add_argument("--to", required=True, help="YYYY-MM-DD, today or later")
    p.add_argument("--reason", help="one line kept in the job's history")
    p.set_defaults(func=cmd_snooze)

    p = sub.add_parser("followed-up", help="log a follow-up and push the reminder out")
    p.add_argument("job")
    p.add_argument("--note", help="one line kept in the job's history")
    p.add_argument("--next-due", help="YYYY-MM-DD, today or later (default: 7 days from today)")
    p.set_defaults(func=cmd_followed_up)

    p = sub.add_parser("undo", help="reverse a dismiss or snooze, or delete a comment, by its history entry index")
    p.add_argument("job")
    p.add_argument("entry", help="index of the dismissed, snoozed or comment entry in the job's history")
    p.set_defaults(func=cmd_undo)

    p = sub.add_parser("comment", help="add a comment to a job's history (any job; nothing else changes)")
    p.add_argument("job")
    text = p.add_mutually_exclusive_group(required=True)
    text.add_argument("--note", help="the comment, at most 2000 characters")
    text.add_argument("--note-file", help="read the comment from this file ('-' for stdin); lines are kept")
    p.set_defaults(func=cmd_comment)

    p = sub.add_parser("history", help="the per-job history (status changes, dismissals, snoozes, follow-ups)")
    hsub = p.add_subparsers(dest="history_command", required=True)
    hsub.add_parser("backfill", help="add reconstructed entries to every job without them").set_defaults(func=cmd_history_backfill)

    p = sub.add_parser("update", help="change fields of a job")
    p.add_argument("job")
    _add_update_flags(p)
    p.set_defaults(func=cmd_update)

    p = sub.add_parser("score", help="record a job's score from its five subscores (function, company, title, location, team)")
    p.add_argument("job")
    for name in ("function", "company", "title", "location", "team"):
        p.add_argument(f"--{name}", type=float, required=True)
    p.add_argument("--reasons-file")
    p.set_defaults(func=cmd_score)


def _add_record_commands(sub) -> None:
    p = sub.add_parser("add-message", help="log an email, call or note against a job")
    p.add_argument("job")
    p.add_argument("--direction", required=True)
    p.add_argument("--channel", required=True)
    p.add_argument("--date", required=True)
    p.add_argument("--counterpart", required=True)
    p.add_argument("--subject", default="")
    p.add_argument("--subject-first-line", action="store_true", help="take the subject from the first line of --body-file")
    p.add_argument("--body-file")
    p.add_argument("--gmail-id")
    p.add_argument("--thread-id")
    p.set_defaults(func=cmd_add_message)

    p = sub.add_parser("add-contact", help="add a person to a job's contacts")
    p.add_argument("--name", required=True, nargs="+", help="one or more words; quoting is optional")
    p.add_argument("--kind", required=True)
    p.add_argument("--company", nargs="+", help="one or more words; quoting is optional")
    for flag in ("--channel", "--email", "--linkedin-url", "--notes"):
        p.add_argument(flag)
    p.add_argument("--job", action="append")
    p.add_argument("--new-only", action="store_true", help="refuse (exit 1) when the contact already exists, instead of merging into it")
    p.set_defaults(func=cmd_add_contact)

    p = sub.add_parser("match", help="list tracked jobs that match some text (exit 1 when none)")
    p.add_argument("text")
    p.set_defaults(func=cmd_match)

    p = sub.add_parser("contacts", help="list the contact files for a company")
    p.add_argument("company")
    p.set_defaults(func=cmd_contacts)

    p = sub.add_parser("comp", help="read a base pay range out of posting text")
    p.add_argument("text")
    p.set_defaults(func=cmd_comp)


def _add_tool_commands(sub) -> None:
    p = sub.add_parser("guard", help="check outbound text for pay figures and confidential terms (exit 1 on a finding)")
    p.add_argument("files", nargs="+")
    p.add_argument("--quiet-terms", action="store_true", help="hide the text each finding matched and name only its rule (headless runs). It still answers yes or no for every line, so it narrows the oracle but does not remove it; the guard is a term and currency check, not fact-sheet tracing")
    p.set_defaults(func=cmd_guard)

    p = sub.add_parser("export", help="write the checked tracker bundles the optional site reads")
    p.add_argument("--out", required=True)
    p.set_defaults(func=cmd_export)

    p = sub.add_parser("local-data", help="print owner data as JSON for the local manager (comp masked; exit 2 on any problem)")
    p.set_defaults(func=cmd_local_data)

    p = sub.add_parser("export-replay")
    p.add_argument("job")
    p.add_argument("--alias", required=True)
    p.add_argument("--redact", action="append")
    p.add_argument("--out", required=True)
    p.set_defaults(func=cmd_export_replay)

    p = sub.add_parser("leak-check")
    p.add_argument("--data", required=True)
    p.add_argument("--dir", required=True, action="append", help="repeatable")
    p.add_argument("--allow-name", action="append", help="repeatable; exact, case-sensitive identity name to skip")
    p.set_defaults(func=cmd_leak_check)

    p = sub.add_parser("render", help="render a resume or cover HTML file to PDF with Chrome")
    p.add_argument("html")
    p.add_argument("--pdf")
    p.add_argument("--max-pages", type=int)
    p.add_argument("--trusted", action="store_true",
                   help="only for a page jf built itself from escaped text: render it from file:// with no check and no policy. "
                        "Without it (the default) the page is checked, then rendered from loopback HTTP under a Content-Security-Policy header")
    p.set_defaults(func=cmd_render)

    p = sub.add_parser("fetch-ats", help="read the job boards of the companies in research/companies.yaml that name an ATS")
    p.add_argument("--company")
    p.add_argument("--candidates", metavar="RUN", help="write the target-title postings to this candidate run (jf candidates new-run) instead of the tracker")
    p.set_defaults(func=cmd_fetch_ats)

    p = sub.add_parser("linkedin-ids")
    p.add_argument("source", nargs="?", default="-")
    p.set_defaults(func=cmd_linkedin_ids)

    p = sub.add_parser("email-seeds", help="the Gmail search for one job's company and contacts (used by the headless check-email run)")
    p.add_argument("job")
    p.add_argument("--json", action="store_true", help="one JSON object (company, domains, addresses, relays, query); the local manager reads this before a run")
    p.set_defaults(func=cmd_email_seeds)

    p = sub.add_parser("gmail-query")
    p.add_argument("kind", choices=sorted(QUERIES))
    p.set_defaults(func=cmd_gmail_query)

    p = sub.add_parser("state")
    p.add_argument("action", choices=["get", "set"])
    p.add_argument("key")
    p.add_argument("value", nargs="?")
    p.set_defaults(func=cmd_state)


def cmd_link_create(root, args):
    if args.general == bool(args.job):
        raise ValueError("link create needs exactly one of <job> or --general")
    if args.intro is not None and args.intro_file is not None:
        raise ValueError("use --intro or --intro-file, not both")
    intro = args.intro if args.intro is not None else _read_input(args.intro_file) if args.intro_file else None
    if not args.general and intro is None:
        raise ValueError("link create <job> needs --intro-file or --intro")
    site = linktokens.require_site_url(root)  # before minting: a link with no site to serve it is never created
    token, findings = links.create_link(root, args.job, args.alias, intro, _today())
    if findings:
        print("\n".join(findings), file=sys.stderr)
        return EXIT_FINDINGS
    print(f"{site}/c/{token}")
    return EXIT_OK


def cmd_link_revoke(root, args):
    links.revoke_link(root, args.token, _today())
    print(f"revoked {args.token}")
    return EXIT_OK


def cmd_link_list(root, args):
    site = linktokens.site_url(root)  # None: the site is off, so there is no address to print
    for e in links.load_links(root):
        state = f"revoked {e['revoked']}" if e.get("revoked") else "active"
        address = f"{site}/c/{e['token']}" if site else "-"
        print(f"{e['token']}\t{links.entry_kind(e)}\t{e['alias']}\t{e.get('job') or '-'}\t{state}\t{address}")
    return EXIT_OK


def cmd_link_sql(root, args):
    entries = links.load_links(root)
    rows = dossier.rows_for(root, entries)
    sys.stdout.write(links.to_sql(entries, allow_empty=args.allow_empty, dossiers=rows))
    return EXIT_OK


def cmd_link_pdfs(root, args):
    """One `<pdf_key>\\t<absolute path>` line per active link; the deploy uploads each to R2.
    A missing or duplicated PDF raises TrackerError (exit 2) naming the alias, never the token."""
    for key, path in links.pdf_pairs(root, links.load_links(root)):
        print(f"{key}\t{path}")
    return EXIT_OK


def cmd_ignore_list(root, args):
    entries = ignored.load(root)
    if args.json:
        print(json.dumps([{**e, "date": e["date"].isoformat()} for e in entries], indent=2))
        return EXIT_OK
    for e in entries:
        print("\t".join([e["id"], e["scope"], e["company"], e.get("title") or "-", e["date"].isoformat(), e["found_via"], e["via"], e["reason"]]))
    return EXIT_OK


def cmd_ignore_add(root, args):
    entry = ignored.add_entry(
        root, scope=args.scope, company=" ".join(args.company), title=" ".join(args.title) if args.title else None,
        url=args.url, source_id=args.source_id, reason=args.reason if args.reason_file is None else _read_input(args.reason_file), found_via=args.found_via, today=_today(),
    )
    print(entry["id"])
    return EXIT_OK


def cmd_ignore_undo(root, args):
    print(ignored.undo(root, args.id)["id"])
    return EXIT_OK


def _add_ignore_commands(sub) -> None:
    p = sub.add_parser("ignore", help="the ignore list (tracker/ignored.yaml): postings and companies later searches skip")
    isub = p.add_subparsers(dest="ignore_command", required=True)
    c = isub.add_parser("list")
    c.add_argument("--json", action="store_true")
    c.set_defaults(func=cmd_ignore_list)
    c = isub.add_parser("add")
    c.add_argument("--scope", required=True, choices=ignored.SCOPES)
    c.add_argument("--company", nargs="+", required=True, metavar="W")
    c.add_argument("--title", nargs="+", metavar="W")
    c.add_argument("--url")
    c.add_argument("--source-id", help="required for --scope posting; not allowed for --scope company")
    reason = c.add_mutually_exclusive_group(required=True)
    reason.add_argument("--reason", help="one line, at most 300 characters (may be empty)")
    reason.add_argument("--reason-file", help="read the reason from this file ('-' for stdin); headless runs use this")
    c.add_argument("--found-via", required=True, choices=ignored.FOUND_VIA)
    c.set_defaults(func=cmd_ignore_add)
    c = isub.add_parser("undo", help="remove one entry by id")
    c.add_argument("id")
    c.set_defaults(func=cmd_ignore_undo)


def _add_link_commands(sub) -> None:
    p = sub.add_parser("link", help="case-study links: create, revoke, list (only with the optional site on)")
    lsub = p.add_subparsers(dest="link_command", required=True)
    c = lsub.add_parser("create")
    c.add_argument("job", nargs="?")
    c.add_argument("--general", action="store_true", help="a link with no job attached (shareable anywhere)")
    c.add_argument("--alias", required=True)
    c.add_argument("--intro-file")
    c.add_argument("--intro", help="inline intro text; optional for --general")
    c.set_defaults(func=cmd_link_create)
    r = lsub.add_parser("revoke")
    r.add_argument("token")
    r.set_defaults(func=cmd_link_revoke)
    lsub.add_parser("list").set_defaults(func=cmd_link_list)
    q = lsub.add_parser("sql")
    q.add_argument("--allow-empty", action="store_true", help="emit a full prune when links.yaml has no entries")
    q.set_defaults(func=cmd_link_sql)
    lsub.add_parser("pdfs", help="print <pdf_key>\\t<path> per active link for the R2 upload").set_defaults(func=cmd_link_pdfs)


class _ShowVersion(argparse.Action):
    """Reads the version only when asked: a headless run's `jf` calls open no file they do not need."""

    def __call__(self, parser, *_args, **_kwargs):
        print(f"Steadyhand {version.current()}")
        parser.exit()


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="jf", description="Steadyhand: the job search tracker and its tooling. New here? Type /jf-start in Claude Code, or run `jf help`.")
    parser.add_argument("--root", default=os.environ.get("JF_ROOT", "."))
    parser.add_argument("--version", action=_ShowVersion, nargs=0, help="print the Steadyhand version and exit")
    sub = parser.add_subparsers(dest="command", required=True)
    _add_job_commands(sub)
    _add_record_commands(sub)
    _add_tool_commands(sub)
    _add_link_commands(sub)
    _add_ignore_commands(sub)
    for module in (answers, apply_record, applyrun, bank, candidates_cli, companies_cmd, criteria, draft_preview, employer_cmd, extension_cmd, fetch_posting, fillplan, floors_cmd, formplan, forms, gitops, help_page, init_workspace, local, onboard, owner, repo_cmd, session, setup_cmd, site_status, skills_index, tailor_finalize, tailor_guard, template_export, upstream):
        module.add_commands(sub)
    return parser


def _fail(message: str) -> int:
    print(f"error: {message}", file=sys.stderr)
    return EXIT_USAGE


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    root = Path(args.root).resolve()
    try:
        return args.func(root, args)
    except KeyError as exc:
        return _fail(f"missing field {exc.args[0] if exc.args else exc}")
    except (store.TrackerError, ats.FetchError, render.RenderError, ValueError, TypeError,
            yaml.YAMLError, OSError) as exc:
        return _fail(str(exc))
    except Exception as exc:  # exit-code contract: a crash must never look like "findings" (1)
        if os.environ.get("JF_DEBUG"):
            raise
        return _fail(f"unexpected {type(exc).__name__}: {exc}")


if __name__ == "__main__":
    sys.exit(main())
