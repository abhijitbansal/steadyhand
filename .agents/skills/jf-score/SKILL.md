---
name: jf-score
description: Score jobs 0-100 against the search criteria and suggest pursue/review/skip. Use when the user wants new or unscored jobs ranked, or one job re-scored.
argument-hint: <job-id | new>
---

Target: $ARGUMENTS (`new` = every job with status `found`).
Read `profile/search-criteria.md` and `profile/fact-sheet.md`. Do not read `profile/private-comp.md` — comp is handled by `jf` from the posted range.

For each job: read `job.md` and `jd.md`. If `jd.md` has no description, fetch the first URL with WebFetch and rewrite `jd.md`. A LinkedIn URL is the exception: follow the LinkedIn rules in `AGENTS.md` (Claude in Chrome, read-only, the user's own session), never WebFetch.
Assign subscores (0, 0.25, 0.5, 0.75, 1) from the `Score:` line of each section of `profile/search-criteria.md`:
- function: the Functions section's Score line
- company: the Company preference section's Score line (use `research/companies.yaml` tier when the company is listed)
- title: the Titles section's Score line
- location: the Location section's Score line
- team: the `Team score:` line when the criteria have one; else growing org with room to hire = 1; unclear = 0.5; shrinking/no hiring = 0
A section with no Score line: 1 when the posting clearly matches the section, 0.5 when it is unclear, 0 when it clearly does not.
Comp check (mandatory when `comp_flag` is `below-floor` or `review`): the regex parser can under-read multi-tier / multi-location / line-per-level postings. Read `jd.md` yourself, find the highest posted BASE pay top across all tiers, levels and locations (ignore bonus, equity, OTE, total comp). If it differs from `base_max`, correct it before scoring: `uv run jf comp "<the corrected range as posted>"` prints the parsed range; then `uv run jf update <job> --field base_max=<int> --field base_min=<int>` (`jf score` recomputes `comp_flag` from the stored range and the owner's private floors itself; never write a figure for the floors yourself) and add a reason line `comp corrected from JD: <quote>`.
Write reasons to a scratch file, one per line: 2–3 "why" lines, then `match: <requirement> ← <fact-sheet line>` lines, then `gap: <requirement> → <angle>` lines.
Run `uv run jf score <job> --function … --company … --title … --location … --team … --reasons-file <file>`.

After all jobs: `uv run jf validate; uv run jf index`. Report a ranked table: score, band, company, title, top reason, gates. Ask the user which to `pursue` and which to `skip`; apply with `uv run jf set-status <job> pursue|skip`.
Calibration: until `research/learnings.md` has an entry titled "Scoring calibration complete", ask the user for agree/disagree on each score, and log disagreements and any weight changes there (create `research/learnings.md` if it is missing, newest entry first).
Commit: `git add tracker research && git commit -m "chore: score jobs <date>"` and push.
