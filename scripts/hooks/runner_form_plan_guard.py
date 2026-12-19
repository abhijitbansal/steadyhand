"""The form-plan run's rules, loaded by `scripts/hooks/runner_bash_guard.py` from its own folder (standard library only; a hook that cannot load it crashes, which blocks
the call).

A form-plan run (a plan for one application form) has the job id as its "job" and `JF_RUN_FORM_PLAN=<n>` (1 to 99, no leading zero; a missing or malformed value denies every
call). Bash is exactly `uv run jf form-plan values <job> <n>` or `uv run jf form-plan check <job> <n>`. Read is one of 31 exact files (the command file, `profile/fact-sheet.md`,
the job's `jd.md`, `case.yaml`, `resume.md` and `cover.md`, and in `tracker/jobs/<job>/form-plans/<n>/` the five files `request.json`, `hint.json`, `bank-index.json`,
`values.json`, `plan.json` and the draft and claims files of k 1 to 10), Write is one of the 21 it produces (`plan.json` and the ten draft and claims files), judged like an answer
run's files (symbolic links followed, project-relative only from the project folder). `request.json`, `hint.json`, `bank-index.json` and `values.json` are never writable
(`values.json` freezes the keys `jf` released), `user.json` and the applicant's draft files are neither readable nor writable, Edit and every other tool are refused.
A Write is also refused while the plan folder holds no plain `request.json`: a job that left `tailored` has its `form-plans` folder cleared, and a run still going must not
write into the gap (nothing would clear what it left; a Write can recreate a missing folder).

This file holds the numbers and the file lists, which `local/lib/runner-config.ts` repeats (a drift test in `local/lib/runner-form-plan-config.test.ts` compares them).
"""
from __future__ import annotations

import os
import re

FORM_PLAN_NUMBER = re.compile(r"[1-9][0-9]?")  # JF_RUN_FORM_PLAN: 1 to 99, no leading zero
FORM_PLAN_COMMAND_FILE = ".claude/commands/jf-form-plan-headless.md"
FORM_PLAN_JOB_READS = ("jd.md", "case.yaml", "resume.md", "cover.md")  # the job's own files a form-plan run may read, beside its plan folder
FORM_PLAN_FIXED_FILES = ("request.json", "hint.json", "bank-index.json", "values.json", "plan.json")  # the plan folder's files a run may read; only plan.json is its to write
FORM_PLAN_DRAFTS = 10  # draft-1.md .. draft-10.md, each with a .claims.yaml
FORM_PLAN_SUBCOMMANDS = ("values", "check")  # the only `jf form-plan` commands a run may run


def number(env) -> str | None:
    """The run's plan number from `JF_RUN_FORM_PLAN` (1 to 99, written plainly), or None."""
    raw = env.get("JF_RUN_FORM_PLAN")
    return raw if isinstance(raw, str) and FORM_PLAN_NUMBER.fullmatch(raw) else None


def files(job: str, n: str) -> tuple[list[str], list[str]]:
    """(reads, writes) of a form-plan run, relative to the project folder. The plan folder holds page text, so only these exact names; `user.json`, `draft-<k>.user.md`,
    `.values.lock` and anything else are in neither list, and `request.json`, `hint.json`, `bank-index.json` and `values.json` are read-only."""
    job_folder, folder = f"tracker/jobs/{job}", f"tracker/jobs/{job}/form-plans/{n}"
    drafts = [f"{folder}/draft-{k}{suffix}" for k in range(1, FORM_PLAN_DRAFTS + 1) for suffix in (".md", ".claims.yaml")]
    writes = [f"{folder}/plan.json", *drafts]
    reads = [FORM_PLAN_COMMAND_FILE, "profile/fact-sheet.md", *(f"{job_folder}/{name}" for name in FORM_PLAN_JOB_READS), *(f"{folder}/{name}" for name in FORM_PLAN_FIXED_FILES), *drafts]
    return reads, writes


def file_denial(tool: str, tool_input, env, job: str, find_guard) -> str | None:
    """Read is 31 exact files, Write is 21 (links followed, as for an answer run); Edit and every other tool are refused. `tool_input` is the Read input as given, or the Write
    input with its path made absolute from the project folder (the hook does that). The reason is returned without the hook's prefix."""
    if tool not in ("Read", "Write"):
        return "a form-plan run edits no file and uses only Read, Write and its two commands"
    reads, writes = files(job, number(env))
    problem = find_guard.exact_file_problem(tool, tool_input, reads, writes, env, "a form-plan run", "its named files")
    if problem or tool != "Write":
        return problem
    request = os.path.join(find_guard.project_dir(env), f"tracker/jobs/{job}/form-plans/{number(env)}", "request.json")
    if os.path.islink(request) or not os.path.isfile(request):
        return "a form-plan run writes only into a plan folder that still holds its request.json (the plan was cleared or cancelled)"
    return None
