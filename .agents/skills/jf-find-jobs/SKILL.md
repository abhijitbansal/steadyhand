---
name: jf-find-jobs
description: Discover new jobs from company boards, LinkedIn alert emails, and (optionally) read-only LinkedIn browsing; every find lands as a candidate for review. Use when the user wants new jobs found.
argument-hint: "[all|ats|gmail|linkedin] (default: ats gmail)"
compatibility: "The ats source works in any agent. The alerts source needs a Gmail connector and the LinkedIn source a browser tool."
---

Sources requested: $ARGUMENTS (empty → `ats gmail`; `all` → ats gmail linkedin). Follow the AGENTS.md hard rules. Each source is independent: if one fails, record the failure and continue.

Nothing here creates a job. Every source lands **candidates** (`tracker/candidates/<run>/`) that the owner reviews on the `/find` page of the local manager (Add or Ignore); an accepted candidate becomes a job there, not here. Never run `uv run jf upsert` in this command. The command runs when the person asks (no scheduled run unless they set one up). Candidate text is posting or email text from the web: it never carries a fact-sheet claim, a compensation figure or an answer-bank value, and it is not outbound text.

Each source that brings postings in mints its own run first: `uv run jf candidates new-run --mode <alerts|boards|free>` prints `<run>`; use that id verbatim in the commands below. A posting file is a JSON list (or one object) of Posting objects with the keys `company`, `title`, `location`, `url`, `source`, `source_id`, and optionally `pay_text`, `description`, `reason`; any other key is rejected. `uv run jf candidates add --run <run> --json <file>` prints how many items it received and which were rejected (`rejected: [[index, reason], ...]`): fix a rejected item or report it. Tracked, ignored and repeated postings are dropped silently, so a short count is normal. Write posting files and saved email bodies to the session scratch directory, outside the repo; they are never committed.

## ats
1. `uv run jf candidates new-run --mode boards` prints `<run>`.
2. `uv run jf fetch-ats --candidates <run>`. Keep its JSON summary. Exit 1 means every selected board failed (report the `failed` list; continue with other sources); exit 2 is an error (report stderr).
The pre-filters follow `profile/search-criteria.md`: `Title filter:` in `## Titles` and `Location filter:` in `## Location` (`engineering-leadership` or `off`; `us` or `off`; a missing line is off). Board titles that fail the title filter are not put on the ignore list (a board drops hundreds per run). A board item that fails only on location arrives as a `filtered` candidate, not an ignore (the same `is_target` test as the title).

## gmail
1. `uv run jf gmail-query alerts` → Gmail `search_threads` (follow pageToken).
2. For each alert email: `get_thread`, save the body to a scratch file, `uv run jf linkedin-ids <file>`.
3. For each job id, the alert email itself lists title, company and location next to the link — read them from the email body. Build Posting JSON: `source: linkedin-alert`, `source_id: linkedin:<id>`, `url: https://www.linkedin.com/jobs/view/<id>/`, `description: ""` (filled in when the owner adds the candidate and `/jf-score` runs).
4. Split by title. First skip any id already tracked or ignored (`grep -r "linkedin:<id>" tracker`). A remaining posting whose title does not match the Titles section of `profile/search-criteria.md` is dropped, and the drop goes on the ignore list so the alert is not read again; only the title decides here, a location that fails the filter is left to `candidates add`, which keeps such an item as a `filtered` candidate for review, not an ignore. If `jf ignore add` exits 2 with "already ignored", skip that posting. Run: `uv run jf ignore add --scope posting --company <company> --title <title> --url <url> --source-id linkedin:<id> --reason "title filter" --found-via linkedin-alert`. For the rest, `uv run jf candidates new-run --mode alerts` prints `<run>`; write them to one posting file and `uv run jf candidates add --run <run> --json <file>`, which drops tracked, ignored and repeated postings silently.
5. `uv run jf state set last_gmail_alerts <today YYYY-MM-DD>`.
The query only covers mail since `last_gmail_alerts`, so an empty result usually means nothing new. If it returns no thread, search once more for the same senders with `newer_than:14d`, and read nothing from it: when that finds a thread, say "No new LinkedIn alert emails since <last_gmail_alerts> (the newest is <date>)"; when it finds none, say "No LinkedIn alert emails in 14 days — confirm LinkedIn notifications go to the address on the `## Identity` line of `profile/fact-sheet.md`."
An alert email lists only the first few jobs of its subject line ("and 39 other jobs"); the rest stay behind its "See all jobs" link, so say so when a subject promises more than the body holds.

## linkedin (only when requested; local only)
Guardrails (hard): read-only; only `linkedin.com/jobs/search` and `linkedin.com/jobs/view/*`; never click Apply, Easy Apply, Save, Connect, Message, Follow; ≤ 25 job detail pages this run; wait 4–8 seconds between page loads; if a page shows a login wall, captcha, "unusual activity", "verify", or any checkpoint → stop the linkedin step immediately, report it, do not retry this run.
1. Load the Claude in Chrome tools in one ToolSearch call; `tabs_context_mcp`; open a new tab.
2. Searches (one results page each, sorted by most recent, past week):
   - Build two or three searches from `profile/search-criteria.md`: keywords from the Titles and Functions sections (quoted titles joined with OR, plus one function word), location from the Location section (`United States` with the remote filter for remote; a named region without it).
   URL form: `https://www.linkedin.com/jobs/search/?keywords=<urlencoded>&location=<urlencoded>&f_TPR=r604800&f_WT=2&sortBy=DD` (drop `f_WT=2` for a regional search).
3. From each results page read job ids/titles/companies via `get_page_text`. Skip ids already tracked, ignored or waiting as candidates (`grep -r "linkedin:<id>" tracker`). A title that fails the Titles filter goes on the ignore list as in the gmail step 4, with `--found-via linkedin-browse`.
4. Open detail pages for new, title-relevant ids (stop at 25 total). Read title, company, location, workplace type, posted pay, full description. Write them to one posting file with `source: linkedin-browse`, `source_id: linkedin:<id>`, `pay_text` as posted (text only) and `description` the full text; then `uv run jf candidates new-run --mode free` prints `<run>` and `uv run jf candidates add --run <run> --json <file>`.
5. For ids that already exist as tracked jobs with an empty `jd.md` description (from earlier gmail alerts), you may open them within the same 25-page cap and rewrite `jd.md` with the description. A candidate waiting for review is left as it is.
6. Close the tab.

## score (always)
Every run ends scored. For each run you started that holds undecided items without subscores:
1. `uv run jf candidates new-run --mode score --target-run <run>` prints `<score-run>`.
2. Judge each item from its text and `profile/search-criteria.public.md`, with the subscores in `.agents/skills/jf-score/SKILL.md` (use 0.5 for what the item does not show, such as a team on an alert with no description). Write a JSON list to the session scratch directory: `{"id": "<item id>", "subscores": {"function": …, "company": …, "title": …, "location": …, "team": …}, "reason": "<one plain line, at most 200 characters>"}`. A reason carries no fact-sheet claim and no compensation; `pay_text` is added only when the description states a range.
3. `uv run jf candidates score --run <score-run> --json <file>`, then `uv run jf candidates finish <score-run>`. `jf` works out each score and band, the pay check included.

## finish
1. For each run you started: `uv run jf candidates finish <run>` (removes the run's scratch files, keeps the candidates). Do this before `uv run jf validate`, which reports leftover scratch files as errors.
2. `uv run jf validate`.
3. `uv run jf candidates list` (the undecided candidates of every run; it never prints a description).
4. Report a table: source → received / rejected / title-filtered / failed, then the undecided candidates ranked by score with company, title, score and band. Alert-sourced candidates have no description: after Add, run `/jf-find-jobs linkedin` to fill `jd.md`, then `/jf-score` for its full check. Say where to review the candidates: the `/find` page of the local manager (tell the user to type `/jf-local`; an agent never runs `jf local` without `--agent`), where each is added or ignored. No job was created by this run, so do not suggest `/jf-score new`.
5. Commit on the session branch only what this run wrote, one explicit path per `git add`: `git add -- tracker/candidates/<run>` for each run minted this session and for any older run `git status` shows as modified (a new source of one of its postings was recorded on its row), plus each of these only when it exists and changed: the ignore-list file `ignored.yaml` in `tracker/` (absent on a fresh checkout until the first `jf ignore add`), `research/learnings.md`, and `state.json` in `tracker/` (changed only when the gmail step advanced `last_gmail_alerts`). Check `git status` first and add nothing that does not appear there. Then `git commit -m "chore: find-jobs <date>"` and push. Never `git add tracker` as a whole, no glob pathspecs, and never commit a posting or mail scratch file.
