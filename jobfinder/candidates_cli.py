"""`jf candidates ...`: the command line over `candidates.py`."""
from __future__ import annotations

import json
from datetime import date

from . import candidates, history, ignored
from .candidates import MODES


def _today() -> date:
    from . import cli  # late import: cli imports this module

    return cli._today()


def _cmd_new_run(root, args):
    print(candidates.new_run(root, args.mode, history.current_via(), _today(), text=args.text, job_ref=args.job, target_run=args.target_run))
    return 0


def _cmd_add(root, args):
    print(json.dumps(candidates.add(root, args.run, candidates.read_payload(args.json, "--json file"), _today()), indent=2))
    return 0


def _cmd_list(root, args):
    rows = [{k: v for k, v in row.items() if k != "description"} for row in candidates.list_items(root, run=args.run, only_new=args.run is None)]
    if args.json:
        print(json.dumps(rows, indent=2))
        return 0
    for row in rows:
        band = f"{row['band']} {row['score']}" if row["score"] is not None else "-"
        print("\t".join([row["run"], row["id"], row["status"], band, row["company"], row["title"], row["source"]]))
    return 0


def _cmd_accept(root, args):
    print(candidates.accept(root, args.run, args.item, _today(), args.note).name)
    return 0


def _cmd_ignore(root, args):
    print(candidates.ignore(root, args.run, args.item, args.scope, args.reason or "", _today())["id"])
    return 0


def _cmd_score(root, args):
    scores = candidates.read_payload(args.json, "--json file")
    candidates.score_items(root, args.run, scores, _today())
    print(json.dumps({"received": len(scores)}))  # not how many changed: that would show which items the owner has decided
    return 0


def _cmd_merge_duplicates(root, args):
    print(f"merged: {candidates.merge_duplicates(root, _today())}")
    return 0


def _cmd_finish(root, args):
    candidates.finish(root, args.run)
    return 0


def _cmd_suggest_link(root, args):
    print(candidates.suggest_link(root, args.run, _today()).name)
    return 0


def _cmd_suggest_links(root, args):
    print(json.dumps(candidates.suggest_links(root, args.run, _today())))  # counts only: the run learns nothing about the tracker
    return 0


def add_commands(sub) -> None:
    """Register `jf candidates new-run|add|list|accept|ignore|score|suggest-link|suggest-links`."""
    p = sub.add_parser("candidates", help="postings a search run found, held until you accept or ignore them (tracker/candidates/)")
    csub = p.add_subparsers(dest="candidates_command", required=True)
    c = csub.add_parser("new-run", help="mint a run id and write its request file; prints the run id")
    c.add_argument("--mode", required=True, choices=MODES)
    c.add_argument("--text", help="the owner's request, one line, at most 500 characters")
    c.add_argument("--job", help="link mode: the job to find an application link for")
    c.add_argument("--target-run", help="score mode: the run whose items to score; links mode: the alerts run whose LinkedIn results need an application link")
    c.set_defaults(func=_cmd_new_run)
    c = csub.add_parser("add", help="add items from a JSON file (a list, or one object); prints how many it received and the structural errors")
    c.add_argument("--run", required=True)
    c.add_argument("--json", required=True, help="a file path, or '-' for stdin")
    c.set_defaults(func=_cmd_add)
    c = csub.add_parser("list", help="undecided items of every run (or every item of one run); never prints the description")
    c.add_argument("--run")
    c.add_argument("--json", action="store_true")
    c.set_defaults(func=_cmd_list)
    c = csub.add_parser("accept", help="land an item as a job (scored when it carries subscores); prints the job id")
    c.add_argument("run")
    c.add_argument("item")
    c.add_argument("--note", help="goes on the scored history entry; needs a scored item")
    c.set_defaults(func=_cmd_accept)
    c = csub.add_parser("ignore", help="put an item's posting or company on the ignore list; prints the entry id")
    c.add_argument("run")
    c.add_argument("item")
    c.add_argument("--scope", required=True, choices=ignored.SCOPES)
    c.add_argument("--reason")
    c.set_defaults(func=_cmd_ignore)
    c = csub.add_parser("score", help="fill subscores, pay text and reason by item id from a JSON file; prints how many entries it received")
    c.add_argument("--run", required=True)
    c.add_argument("--json", required=True, help="a file path, or '-' for stdin")
    c.set_defaults(func=_cmd_score)
    c = csub.add_parser("merge-duplicates", help="fold undecided rows of the same posting into one row with all its sources; prints how many")
    c.set_defaults(func=_cmd_merge_duplicates)
    c = csub.add_parser("finish", help="end a run: remove its request and scratch files (the manager calls this when a run ends)")
    c.add_argument("run")
    c.set_defaults(func=_cmd_finish)
    c = csub.add_parser("suggest-link", help="store the run's link.txt as the suggested application link of the job the run was started for; prints the job id")
    c.add_argument("--run", required=True)
    c.set_defaults(func=_cmd_suggest_link)
    c = csub.add_parser("suggest-links", help="store the run's links.json as the suggested application links of its target run's rows; prints how many entries it received and refused")
    c.add_argument("--run", required=True)
    c.set_defaults(func=_cmd_suggest_links)
