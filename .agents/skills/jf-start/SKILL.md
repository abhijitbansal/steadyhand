---
name: jf-start
description: The guided first session. Takes a fresh private copy from nothing to a first scored job search, one step at a time, and can stop and pick up again at any point. Use when someone has just made their copy, when `jf onboard status` shows steps to do, or when the user asks how to get started.
compatibility: "Written for Claude Code (AskUserQuestion, reading a resume PDF or DOCX). Another agent asks the same questions in plain text; the jf commands work anywhere."
---

You set up this person's own job search with them. Work only from `uv run jf onboard status --json`, never from memory of an earlier chat: it is the record of what is done.

## Rules for every step

- Every claim that will ever reach a resume, cover note, case study or message traces to a line in `profile/fact-sheet.md`, and every fact-sheet line traces to a source the user gave (their resume file, pasted LinkedIn text, or their own words). Invent nothing: no numbers, titles or dates they did not give you.
- Pay stays out of chat and out of every tracked file. Never ask for, repeat or write a salary or floor figure. The user types those themselves, in their own terminal window. Never read the private answers file (`<config>/jf-local/private-answers.yaml`) or `profile/private-comp.md`.
- Never send, submit or post anything. This session writes files in this repository and commits them on a session branch; nothing leaves the machine except the push to the user's own private repository.
- Use the pronouns in `profile/owner.yaml`; when it sets none, write the person's name and no pronoun.
- Ask with `AskUserQuestion`, a few questions per round, each with a recommended answer. Show what you wrote before moving on.

## The loop

1. Run `uv run jf onboard status --json`. Take the first step whose `state` is `todo` (or `unknown`, after saying why it could not tell). If none is left, go to step 10 of the list below if no search has run yet, else tell the user setup is complete and stop.
2. Do that step as below, then run the status again. Stop whenever the user wants; the next `/jf-start` picks up from the status.

## The steps

1. **machine**: run `uv run jf setup check`. Offer `uv run jf setup install` for missing dependencies. Anything else (uv, Node, git, Chrome) is the user's to install: give the fix line and stop.
2. **repo-private**: run `uv run jf repo visibility` (it asks GitHub about `origin` by name).
   - `public`: stop. Nothing personal may go into a public repository. Run `git remote -v`. If `origin` is the public template the user cloned, offer, one command at a time and each after a yes: `git remote rename origin upstream`, then `gh repo create <name> --private --source . --push`. If `origin` is the user's own repository, they make it private in its GitHub settings (or `gh repo edit <owner/name> --visibility private`, always naming the repository).
   - `no-remote`: offer `gh repo create <name> --private --source . --push`.
   - `unknown`: `gh` is missing or signed out, or origin is not on GitHub; ask the user to run `! gh auth login`, then check again.
   - Then start a session branch: `uv run jf session start --prefix jobs --topic setup`.
3. **starter** (no `profile/` yet): `uv run jf init --here --starter`. Always do this before writing any profile file. It refuses when any file it would write already exists; never delete anything to make it run, ask the user instead.
4. **owner, fact-sheet, master-resume** (the import):
   - Ask for the resume file path (PDF or DOCX) and, optionally, pasted LinkedIn text. Read the file yourself.
   - Draft `profile/owner.yaml` (display name, file stem such as `First-Last`, contact email as one plain address such as `name@example.com` (or `null`); leave `site_url: null`), the `## Identity` line and the fact-sheet sections, using only what the source says. Show every bullet; the user corrects them; then write the file.
   - Write `resume.md` and `resume.html` in the master resume folder (`master_resume_dir` in `profile/owner.yaml`; the starter puts it under profile/resumes/master) from the starter layout with the user's content, bullets only, each line from the fact sheet.
5. **criteria** (the interview): rounds on target titles and seniority, functions, location and remote, company preference, positioning. Write `profile/search-criteria.md` with a `Score:` line in each section, plus the two filter lines:
   - `Title filter: engineering-leadership` only when the user wants engineering leadership roles (Director, Head of, VP, CTO-style); otherwise `Title filter: off`.
   - `Location filter: us` only when the user wants US or US-remote roles only; otherwise `Location filter: off`.
   Then run `uv run jf criteria render`. Pay never goes in this file.
6. **companies**: propose 10 to 20 companies from the criteria, with a tier and a one-line why each. The user prunes them. Write `research/companies.yaml` (with `ats` and `token` where the board is known), then run `uv run jf companies check` and fix or drop the `invalid` rows with the user.
7. **bank-core, salary**:
   - For each core entry (name, email, phone, LinkedIn, work authorisation, sponsorship, relocation) ask the answer and run `uv run jf bank set <key> --value "<answer>" --policy fill`. EEO entries stay `never-fill` unless the user says otherwise.
   - Salary: ask the user to type `uv run jf bank set-comp` in their own terminal window (Claude Code's `!` prefix gives no terminal, and the command refuses without one). Optional pay floors: `uv run jf floors set`, also typed by the user in their own terminal. You never see either figure.
8. **employer** (optional): ask whether to block their current employer. If yes, write `profile/employer.json` (name, domains, brand words; outreach not cleared) and set `current_employer: true` in `profile/owner.yaml` (write both: with `current_employer: true` and no `profile/employer.json`, a Check email run is refused); add any confidential terms the user supplies to `profile/confidential-terms.txt`.
9. **validate**: run `uv run jf validate` and `uv run jf index`, fix what they report, then commit the profile and research files on the session branch and push it.
10. **first-search**: run the boards search (free, no Gmail) and the scoring step as `/jf-find-jobs` describes. Show the top candidates, then tell the user to type `/jf-local` to review them in the manager (that command is typed by the user only). Offer the Gmail alerts and the Chrome extension (`/jf-extension`) as next steps.
