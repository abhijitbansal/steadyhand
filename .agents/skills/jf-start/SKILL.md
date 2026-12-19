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

1. Run `uv run jf onboard status --json`. Take the first step whose `state` is `todo` (or `unknown`, after saying why it could not tell). If none is left, go to the first-search step of the list below if no search has run yet, else tell the user setup is complete and stop.
2. Do that step as below, then run the status again. Stop whenever the user wants; the next `/jf-start` picks up from the status.

## The steps

They follow the order of `uv run jf onboard status`. The salary choice comes before the standing answers and before the local manager on purpose: until the user has typed a figure or recorded that they have none, `uv run jf bank set` (and so every standing answer) and the manager's pages refuse.

1. **machine**: run `uv run jf setup check`. Offer `uv run jf setup install` for missing dependencies. Anything else (uv, Node, git, gh, Chrome) is the user's to install: give the fix line and stop.
2. **repo-private**: run `uv run jf repo visibility` (it asks GitHub about `origin` by name).
   - `public`: stop. Nothing personal may go into a public repository. Run `git remote -v`. If `origin` is the public template the user cloned, offer, one command at a time and each after a yes: `git remote rename origin upstream`, then `gh repo create <name> --private --source . --push`. If `origin` is the user's own repository, they make it private in its GitHub settings (or `gh repo edit <owner/name> --visibility private`, always naming the repository).
   - `no-remote`: offer `gh repo create <name> --private --source . --push`.
   - `unknown`: `gh` is missing or signed out, or origin is not on GitHub; ask the user to run `! gh auth login`, then check again.
3. **session-branch**: always before any file is written, whatever created the repository (the README quick start leaves the copy on `main`). Run `uv run jf session start --prefix jobs --topic setup`. It refuses a dirty tree. If the only changes are starter files someone already wrote on `main`, run `git switch -c jobs/<yyyy-mm-dd>-setup --no-track` instead: the files come along.
4. **starter** (no `profile/` yet): `uv run jf init --here --starter`. Always do this before writing any profile file. It refuses when any file it would write already exists; never delete anything to make it run, ask the user instead. It writes `profile/rules.md` too (step 5 fills it in).
5. **owner, fact-sheet, master-resume** (the import):
   - Ask for the resume file path (PDF or DOCX) and, optionally, pasted LinkedIn text. Read the file yourself.
   - Draft `profile/owner.yaml` (display name, file stem such as `First-Last`, contact email as one plain address such as `name@example.com` (or `null`); leave `site_url: null`), the `## Identity` line and the fact-sheet sections, using only what the source says. Show every bullet; the user corrects them; then write the file.
   - Write `resume.md` and `resume.html` in the master resume folder (`master_resume_dir` in `profile/owner.yaml`; the starter puts it under profile/resumes/master) from the starter layout with the user's content, bullets only, each line from the fact sheet.
   - Fill in `profile/rules.md` (CLAUDE.md imports it, so every later session reads it): the pronouns line from `profile/owner.yaml`, and the positioning line from what the user said in the criteria step (write it after step 6). Keep the `Outreach cleared:` line as the starter has it, `no`, unless the user tells you a lawyer has cleared outreach to their current colleagues.
6. **criteria** (the interview): rounds on target titles and seniority, functions, location and remote, company preference, positioning. Write `profile/search-criteria.md` with a `Score:` line in each section, plus the two filter lines:
   - `Title filter: engineering-leadership` only when the user wants engineering leadership roles (Director, Head of, VP, CTO-style); otherwise `Title filter: off`.
   - `Location filter: us` only when the user wants US or US-remote roles only; otherwise `Location filter: off`.
   Then run `uv run jf criteria render`. Pay never goes in this file.
7. **companies**: propose 10 to 20 companies from the criteria, with a tier and a one-line why each. The user prunes them. Write `research/companies.yaml` (with `ats` and `token` where the board is known), then run `uv run jf companies check` and fix or drop the `invalid` rows with the user.
8. **salary** (before any standing answer): ask with `AskUserQuestion` whether the user wants to keep a salary figure for application forms. The figure is private: nothing ever types it into a form on its own, and `jf` only uses it to keep it out of drafts and files.
   - Yes (recommended when they have one): ask them to type `uv run jf bank set-comp` in their own terminal window (Claude Code's `!` prefix gives no terminal, and the command refuses without one). Optional pay floors: `uv run jf floors set`, also typed by the user in their own terminal. You never see either figure.
   - No figure: only after the user has said so in this chat, ask them to type `uv run jf bank set-comp --none` in their own terminal window (Claude Code's `!` prefix gives no terminal, and the command refuses without one) and answer its prompt with the word `none`. Never run it yourself, and never pipe the word in: it switches the comp scans off, so the person types it. It records that choice in the private answers file and never replaces a saved figure. The pay checks then run with nothing to match, and the user can type a figure later with `uv run jf bank set-comp`. Never suggest `--none` because the user is silent, hesitant or busy: the choice is theirs.
   Then run the status again: this step is done only by one of the two.
9. **bank-core**: for each core entry (name, email, phone, LinkedIn, work authorisation, sponsorship, relocation) ask the answer and run `uv run jf bank set <key> --value "<answer>" --policy fill`. EEO entries stay `never-fill` unless the user says otherwise. If `uv run jf bank set` refuses because the private answers file is missing, go back to step 8; do not work around it.
10. **employer** (optional): ask whether to block their current employer. If yes, write `profile/employer.json` (name, domains, brand words; `"outreach_cleared": false`) and set `current_employer: true` in `profile/owner.yaml` (write both: with `current_employer: true` and no `profile/employer.json`, a Check email run is refused); add any confidential terms the user supplies to `profile/confidential-terms.txt`. In `profile/rules.md` name the employer under Current employer and keep `Outreach cleared: no` (the file is the authority; `employer.json` mirrors it, and `uv run jf validate` fails when they disagree).
11. **validate**: run `uv run jf validate` and `uv run jf index`, then fix what they report.
12. **committed**: this step is not optional, and it does not wait for the first search. Show the user `git status --short`, then commit what this session wrote on the session branch and push it:
    - Stage named files only, after showing the user the list from `git status --short`: `git add <file> <file> ...` with each path written out, never a folder, never `-A`. Leave out anything the user has not seen and anything that is not a file this session wrote (a stray resume PDF or DOCX, notes, a copied private file). `profile/private-comp.md` is git-ignored and must stay so, and no file holds a pay figure. Then `git commit -m "chore: set up my job search profile"`.
    - Right before the push run `uv run jf repo visibility`, and stop unless it says `private` (the repository may have changed since step 2). Then `uv run jf git push` (it pushes the session branch to `origin` and sets its upstream).
    - Tell the user to open a pull request for the setup branch and merge it into `main` (`gh pr create --fill`, then the merge; a squash is fine for this one): the next `/jf-session` starts from `origin/main` and would otherwise start without their profile.
    Run the status again; this step is done when the setup files are committed and pushed.
13. **first-search**: run the boards search (free, no Gmail) and the scoring step as `/jf-find-jobs` describes. Show the top candidates, then tell the user to type `/jf-local` to review them in the manager (that command is typed by the user only; it works only after step 8). Offer the Gmail alerts and the Chrome extension (`/jf-extension`) as next steps. The search wrote results under `tracker/`: finish the session as step 12 did, so nothing is left uncommitted: `uv run jf validate`, `uv run jf index`, show the list from `git status --short` and stage named files only (each path written out, never a folder, never `-A`), `git commit -m "chore: first job search"`, then `uv run jf repo visibility` (stop unless it says `private`) right before `uv run jf git push`.
