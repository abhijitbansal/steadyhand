---
name: jf-revalidate
description: Recheck open jobs, whether their postings still exist, still fit the filters and what they score now; reports and asks before changing a status. Use when the user wants stale or gone postings found, or old jobs rechecked.
argument-hint: "[job-id]"
---

Target: $ARGUMENTS (empty = every open job: `found`, `scored`, `pursue`, `tailored` and `applied`). Follow the AGENTS.md hard rules. Solo; never fan out LinkedIn pages. Do not read `profile/private-comp.md`.

1. `uv run jf revalidate --json` (add `--job <job>` for one job). Each row has `id`, `posting` (`gone`, `reachable`, `unknown` or `not-checked`) and `filters` (`fits` or `outside-filters`). Exit 1 means a finding; exit 2 is an error: report stderr and stop. It changes nothing.
   `reachable` does not prove a role is open: many boards answer 200 for a closed one. `unknown` is a failed request, not a closed role.
2. LinkedIn (`not-checked` rows with a LinkedIn link, only when the user asks for them or the target is one job): the LinkedIn guardrails in `/jf-find-jobs` apply in full: read-only, the user's Chrome session, at most 25 job detail pages, 4 to 8 seconds between loads, and stop on any login wall, captcha or checkpoint. Note whether the page says the role no longer accepts applications. Close the tab.
3. Rescore, for each job in the target that is not already applied: read `job.md` and `jd.md`, judge the five subscores as `.agents/skills/jf-score/SKILL.md` says (its comp check included), and run `uv run jf score <job> --function … --company … --title … --location … --team … --reasons-file <file>`, with the reasons file in the session scratch directory. A rescore of a job already past `scored` changes its score and band, not its status. Do not rescore an applied job unless the user names it: its score no longer decides anything.
4. `uv run jf validate; uv run jf index`.
5. Report one table, worst first: company, title, posting, filters, old score, new score, band. Say what could not be checked and why.
6. Ask which jobs to close, with the `AskUserQuestion` tool (another agent asks in plain text), and recommend for each row that has a finding. Only on an answer run `uv run jf set-status <job> skip --note "<why>"` for a job at `found`, `scored` or `pursue`, or `withdrawn` in place of `skip` for one at `tailored`; for one already applied, give the exact line and leave it to the user. Never change a status unasked, and never treat a `gone` posting as a rejection.
7. Commit on the session branch only the job folders changed and `tracker/INDEX.md`, one explicit path per `git add`, with subject `chore: revalidate jobs <date>`, and push.
