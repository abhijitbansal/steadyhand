# Steadyhand

A local-first job search you run with Claude Code: it finds jobs on company boards, scores them against your own criteria,
tailors a resume and cover note from your own facts, helps fill application forms, records what you sent and follows up.
It does the preparation and stops where only you decide: it never sends an email, never clicks Submit and never invents a fact.

Your search lives in plain files in **your own private copy** of this repository. The `jf` command checks every write.

> **Make a private copy. Never fork.** A GitHub fork of a public repository cannot be private, and your copy will hold your
> resume, your search and your applications. Clone it and push it to a new private repository instead (below).

## Quick start

First install what the steps use (git, `gh` signed in with `gh auth login`, uv, Node, Chrome and Claude Code; see
"What you need" below). Then:

1. `git clone https://github.com/abhijitbansal/steadyhand.git my-search` and `cd my-search`
2. `git remote rename origin upstream` (the template stays reachable for updates)
3. `gh repo create my-search --private --source . --push` (your own private repository)
4. `claude` (Claude Code, in that folder)
5. Type `/jf-start`. It follows the steps of `uv run jf onboard status` in order: it checks your machine and that your
   repository is private, starts a setup branch, writes empty starter files, imports your resume (every fact comes from what
   you give it), interviews you about the roles you want, picks companies with you, asks you to record your salary figure (or
   that you have none) in your own terminal window, sets up your standing answers, checks the workspace, commits and pushes
   the setup branch, and runs a first scored search. You open a pull request for the setup branch and merge it into `main`
   (a squash is fine for this one), so your next session starts with your profile. You can stop at any point; `/jf-start`
   picks up where you left off.

Your salary figure and pay floors are never typed into chat: you type them yourself in your own terminal window with
`uv run jf bank set-comp` and `uv run jf floors set`. With no figure, type `uv run jf bank set-comp --none` there instead.

If you never want template updates, GitHub's **Use this template** button also makes a private copy, with no link back
to Steadyhand. Never fork.

Protect `main` in your new repository and put your handle in `.github/CODEOWNERS`: see "Protect your copy" in
[docs/getting-started.md](docs/getting-started.md). GitHub lists a check as required only after it has run once, so do the
settings in two parts: open the setup pull request first, then require the checks.

## What you need

- macOS (best supported) or Linux, git, [uv](https://docs.astral.sh/uv/), Node 24 (24.15 or newer to run the extension
  tests), Google Chrome, the GitHub CLI (`gh`) and Claude Code. Windows is not supported.
- `uv run jf setup check` says what is missing; `/jf-setup` installs the project's own dependencies.
- Optional: a Gmail connector in Claude Code (job alerts, replies), the Chrome extension (`/jf-extension`), and later a
  Cloudflare account for case-study links (`/jf-site-setup`).
- Claude usage: skills and the manager's runs bill your own Claude plan or API account, each run with a spending cap.
  The tool itself is free and sends nothing on its own. See [docs/privacy.md](docs/privacy.md) and
  "Platforms and cost" in [docs/getting-started.md](docs/getting-started.md).

## What it never does

- Never sends email (drafts only), never clicks Submit, never clicks LinkedIn Easy Apply, Connect or Message.
- Never puts a claim in outbound text that does not trace to a line of your fact sheet.
- Never reads your private answers file; your salary figure stays out of chat, tracked files and outbound text. (Two commands can print it: see [docs/privacy.md](docs/privacy.md).)
- Never pushes to `main` or merges for you: you review and merge every change.

## Learn more

- [docs/getting-started.md](docs/getting-started.md): the first session in depth, and answers to the usual first problems.
- [docs/user-guide.md](docs/user-guide.md): everyday use, every command and every button.
- [docs/other-agents.md](docs/other-agents.md): using another coding agent (what works anywhere, what is Claude-only).
- [docs/privacy.md](docs/privacy.md): what stays on your machine, and what Claude, Gmail, LinkedIn, GitHub and Cloudflare see.
- `AGENTS.md`: the rules every agent session follows here.
- [CHANGELOG.md](CHANGELOG.md): what changed in each version.
- [CONTRIBUTING.md](CONTRIBUTING.md): reporting a problem or sending a fix. [SECURITY.md](SECURITY.md): how to report a vulnerability privately, and the security model.
- Updates: `/jf-update` merges new Steadyhand versions into your copy on a branch; your data is never touched. Merge that pull request with a merge commit, not a squash.

## The showcase site in `pages/`

`pages/` is Steadyhand's own showcase website (the public page with the films and the guide), published by
`.github/workflows/deploy-pages.yml`. It is not part of your job search. The deploy is off by default: it runs only when
you set the repository variable `PAGES_DEPLOY_ENABLED` to `true`, and only from `main`. (A GitHub Pages site is public,
even for a private repository, and GitHub Pages on a private repository needs a paid plan.)

**What to do with it: leave it alone.** Never set `PAGES_DEPLOY_ENABLED`, and the files cost you nothing except the
`pages` check that runs on each pull request. Do not delete `pages/` by hand. The template's own tests expect it (for
example the Dependabot test lists `/pages`), and a later `/jf-update` that changes a file you deleted stops with a merge
conflict. If you still want it gone, delete it in one pull request together with the files that name it (`.github/workflows/deploy-pages.yml`,
the `pages` job in `.github/workflows/ci.yml`, the `/pages` line in `.github/dependabot.yml`, `PRODUCT.md`,
`tests/test_pages_public.py`) and update the tests that fail, and expect to resolve a conflict in those files at every update.

## Commands

Every skill and command is named `jf-...`: type `/jf-` in Claude Code, or ask any agent for a skill by name.

<!-- jf-skills:start -->
| Name | Kind | Agents | What it does |
|---|---|---|---|
| `jf-add-job` | skill | any agent | Add one job to the tracker from a URL or pasted job description. |
| `jf-apply` | skill | any agent with the tools in its compatibility line | Prepare an application in Chrome (fill + upload), stopping before Submit. |
| `jf-apply-core` | skill | any agent with the tools in its compatibility line | Orchestrates one application: preflight, pick the per-ATS skill, fill loop, hand over before Submit. |
| `jf-apply-handoff-record` | skill | any agent with the tools in its compatibility line | Verified read-back and hand-over checklist at the end of an application, then the post-submission record. |
| `jf-ats-ashby` | skill | any agent with the tools in its compatibility line | Ashby application recipe (jobs.ashbyhq.com forms) for claude-in-chrome; stops before Submit. |
| `jf-ats-greenhouse` | skill | any agent with the tools in its compatibility line | Greenhouse application recipe (job-boards.greenhouse.io forms), including react-select dropdowns that do not commit. |
| `jf-ats-new-or-custom` | skill | any agent with the tools in its compatibility line | Stop-first discovery protocol for an ATS no jf-ats skill covers, then how to write a new one. |
| `jf-ats-workday` | skill | any agent with the tools in its compatibility line | Workday application recipe (myworkdayjobs.com): sign-in wall, autofill repair, buttons that reject form_input. |
| `jf-bank` | skill | any agent with the tools in its compatibility line | Add or edit standing answers for application forms, and learn new ones from a form the user just filled. |
| `jf-check-email` | skill | any agent with the tools in its compatibility line | Sweep Gmail for job replies and recruiter emails, file them in the tracker, draft replies (never send). |
| `jf-chrome-form-widgets` | skill | any agent with the tools in its compatibility line | Recipes for widgets that form_input reports as set but did not commit: react-select, Workday dropdowns, checkboxes, radios. |
| `jf-companies` | skill | any agent with the tools in its compatibility line | Add, prune or retier the target companies in research/companies.yaml, then check that each company's job board answers. |
| `jf-extension` | skill | any agent | Install and pair the Job Finder Apply Panel Chrome extension (unpacked, Developer mode), and fix Not paired, Token rejected or jf local is not runnin… |
| `jf-find-jobs` | skill | any agent with the tools in its compatibility line | Discover new jobs from company boards, LinkedIn alert emails, and (optionally) read-only LinkedIn browsing; every find lands as a candidate for revie… |
| `jf-help` | skill | any agent | Answer questions about job-finder from its docs, say what is left to set up, open the local manager's Help page, or list the jf- skills and commands. |
| `jf-local` | skill | any agent | Start the job-finder local manager (the browser UI on 127.0.0.1) for the real tracker or the fictional example workspace, without ever printing its s… |
| `jf-log-response` | skill | any agent | Log a call, LinkedIn message, or other non-email response against a job. |
| `jf-outreach` | skill | any agent with the tools in its compatibility line | Draft outreach to a recruiter, search firm, or network contact (Gmail draft or LinkedIn text — never sent). |
| `jf-profile` | skill | any agent with the tools in its compatibility line | Update the profile after the first session. |
| `jf-revalidate` | skill | any agent | Recheck open jobs, whether their postings still exist, still fit the filters and what they score now; reports and asks before changing a status. |
| `jf-score` | skill | any agent | Score jobs 0-100 against the search criteria and suggest pursue/review/skip. |
| `jf-session` | skill | any agent | Start a working session on a clean branch off fresh origin/main. |
| `jf-setup` | skill | any agent | Check that this machine can run the job-finder local manager (uv, Node, git, gh, Chrome, Claude Code, dependencies, port) and install what is missing. |
| `jf-site-setup` | skill | any agent with the tools in its compatibility line | Guided setup of the optional case-study site on Cloudflare, step by step from jf site status, resumable at any point. |
| `jf-start` | skill | any agent with the tools in its compatibility line | The guided first session. |
| `jf-status` | skill | any agent | Show overdue, due-soon and waiting-on-you items from the job tracker. |
| `jf-tailor` | skill | any agent with the tools in its compatibility line | Tailor resume and cover note for one pursued job, with leak guard, dossier and fact verification. |
| `jf-update` | skill | any agent with the tools in its compatibility line | Pull the latest Steadyhand updates into this private copy on a session branch, run the tests, and summarise what changed. |
| `jf-answer-headless` | headless command (run by the local manager) | Claude Code only (the manager runs it) | Headless draft of one answer to one application question for a job (run by the local manager; writes two draft files in the job's answers folder; no… |
| `jf-check-email-job` | headless command (run by the local manager) | Claude Code only (the manager runs it) | Headless Gmail check for one job's company (run by the local manager): files messages, may draft replies, move the status and add contacts for that j… |
| `jf-doctor` | headless command (run by the local manager) | Claude Code only (the manager runs it) | Headless check that Claude and the Gmail connector answer (run by the local manager, once a day or on a click): one Gmail search, one line back; read… |
| `jf-find-jobs-headless` | headless command (run by the local manager) | Claude Code only (the manager runs it) | Headless job search for the local manager (one mode per run: alerts, boards, free, score, link or links); every find lands as a candidate for review,… |
| `jf-form-plan-headless` | headless command (run by the local manager) | Claude Code only (the manager runs it) | Headless plan for one application form (run by the local manager: reads a scanned form inventory, writes a plan and drafts in the job's form-plans fo… |
| `jf-tailor-headless` | headless command (run by the local manager) | Claude Code only (the manager runs it) | Headless draft of the tailored resume, cover note and case-study dossier for one pursued job (run by the local manager; no link, render, status chang… |
<!-- jf-skills:end -->

## License

MIT (see `LICENSE`).
