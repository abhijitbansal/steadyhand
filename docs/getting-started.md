# Getting started

This walks through the first session with Steadyhand: from a copy of the template to a first scored list of jobs. The guided
command `/jf-start` does every step with you; this page explains what it does and what to do when something stops it.

Steadyhand is beta software, designed and tested with Claude Code, so expect rough edges. With another coding agent, start
from [other-agents.md](other-agents.md).

## 1. Make your own private copy

Your copy will hold your resume, your search and your applications, so it must be private. A GitHub fork of a public
repository cannot be private, so do not fork. Instead:

1. `git clone https://github.com/abhijitbansal/steadyhand.git my-search`, then open that folder.
2. `git remote rename origin upstream`. The template stays reachable as `upstream`, so `/jf-update` can bring you new versions.
3. `gh repo create my-search --private --source . --push`. This creates your private repository and pushes your copy to it.
4. `gh repo set-default <you>/my-search` (your own GitHub handle). Your copy now has two remotes, `upstream` (the public
   template) and `origin` (your repository), and `gh` without a repository picks `upstream`. Without this step a bare
   `gh pr create`, `gh secret set` or `gh variable set` asks the public template, or refuses with "multiple remotes". The
   `jf` commands and the local manager name your `origin` repository themselves when `origin` is a github.com address
   (an ssh host alias such as `git@github.com-personal:you/my-search.git` counts); when they cannot read `origin` they
   skip `gh`, say so, and print commands with a `--repo <owner>/<repo>` placeholder. This step is for the `gh` commands you
   or an agent type.

Check it any time with `uv run jf repo visibility`: it answers `private`, `public`, `no-remote` or `unknown`. `/jf-start`
refuses to write anything personal while the answer is not `private`.

## 2. Protect your copy

Your private copy starts with no protection on its `main` branch. The tool never pushes to `main` and never merges for you,
but a protected `main` makes that a rule that GitHub enforces too. Do this once, in your repository's GitHub settings
(Settings, then Branches):

1. Protect `main`. Require a pull request before merging.
2. Require the status checks to pass: `test`, `site`, `local` and `extension` (the four jobs in `.github/workflows/ci.yml`).
   A check only shows up in the list after it has run once, so open one pull request first. The setup pull request from
   section 4 is a good one: finish these settings right after its checks have run, then merge it.
3. Put your own GitHub handle in `.github/CODEOWNERS`. The file ships with comments only. Add one line, for example
   `* @your-handle`.
4. Require review from the code owner. On your own repository you cannot approve your own pull request, so merge it as an
   administrator: `gh pr merge <N> --squash --admin --repo <you>/my-search`, or GitHub's bypass option on the pull request page. The pull request
   and the checks still apply; only the second reviewer is skipped.
5. Allow merge commits (Settings, then General, then Pull Requests). Template updates need them: see "Updating the template" below.

**GitHub Free and private repositories.** Branch protection and rulesets are not available for a private repository on a
free GitHub plan (they need GitHub Pro or Team). If the settings page will not let you turn them on, do not worry:
you lose the guard rail, not the tool. Work the same way by hand. Do every piece of work on its own branch (`/jf-session`
or `uv run jf session start --prefix jobs` makes one), push it, open a pull request, read the changes, and only then merge.
Never commit straight to `main`.

**Dependabot.** The copy ships `.github/dependabot.yml`, which opens a pull request each week for package updates. Read each
one and merge it yourself. Nothing merges on its own.

### Updating the template

`/jf-update` (it runs `uv run jf upstream sync`) merges new Steadyhand versions into your copy on a branch and opens a pull
request. **Merge that pull request with a merge commit, not "Squash and merge".** A squash hides the fact that your copy
already has those template changes. The next update then clashes with them and `/jf-update` stops with a conflict. Use
squash or rebase for every other pull request if you like.

## 3. Get the machine ready

Install git, uv, Node 24, Google Chrome, the GitHub CLI (`gh`, signed in with `gh auth login`) and Claude Code. Then run
`uv run jf setup check` (it lists what is missing; it fails without `gh`) and `uv run jf setup install` (the project's own dependencies). In Claude Code, `/jf-setup` does both. Steadyhand
is built for macOS first; see [platforms and cost](#platforms-and-cost) below.

## 4. Run `/jf-start`

Start Claude Code in your copy and type `/jf-start`. It reads `uv run jf onboard status`, a checklist of 15 steps, and
runs the first one that is not done. The list below groups them in the checklist's order; the checklist is the truth. You
can stop whenever you like; the next `/jf-start` picks up from the checklist, not from memory.

1. **Machine and private repository.** `uv run jf setup check` finds anything missing, and `uv run jf repo visibility`
   confirms your repository is private (see section 1).
2. **Session branch.** `uv run jf session start --prefix jobs --topic setup` makes a branch for the setup work. Setup is
   committed on that branch, never straight on `main`.
3. **Starter files.** `uv run jf init --here --starter` writes empty, valid files: `profile/owner.yaml`, your fact sheet,
   your search criteria, an answer bank, a master resume, a company list and an empty tracker. It never overwrites a file.
4. **Your facts.** Give it your resume (a PDF reads directly; for a DOCX the agent converts it first, for example
   `textutil -convert txt file.docx` on macOS, or export a PDF yourself) and, if you like, the text of your LinkedIn profile. It drafts your
   fact sheet from them and shows you every line. Nothing is invented: every claim a resume or cover note ever makes must
   trace to a line of that fact sheet.
5. **Your search.** A short interview about titles and seniority, the work you want, where you will work and the companies
   you prefer. It writes `profile/search-criteria.md`, including two filter lines (`Title filter:` and `Location filter:`)
   that drop postings you would never want before they reach you.
6. **Companies.** It proposes companies that fit, you keep the ones you want, and `uv run jf companies check` tests that
   each company's job board answers.
7. **Your salary figure, or none.** Type it yourself, in your own terminal window: `uv run jf bank set-comp`. It is hidden
   as you type and saved in a private file outside the repository; it never goes into chat or into a tracked file. Claude
   Code's `!` prefix does not give the command a terminal, so run it in a separate terminal window. Optional pay floors work
   the same way: `uv run jf floors set`. No figure to give? In the same kind of window, run `uv run jf bank set-comp --none`
   and type the word `none`. Either choice must come before the standing answers, because adding an answer to the bank and
   opening the local manager both wait for one of them. The private file is one per machine (under your user config
   folder), shared by every copy you make on it: a second copy starts with this step already marked done.
8. **Standing answers.** Name, email, phone, LinkedIn, work authorisation, sponsorship and relocation go into the answer
   bank, so the Chrome extension can fill forms for you.
9. **Your current employer (optional).** A block in `profile/employer.json` keeps searches, contacts and drafts away from
   your current employer. If you set `outreach_cleared: true` there, `profile/rules.md` must say `Outreach cleared: yes`
   too, or `jf validate` reports a problem.
10. **Check, commit and push.** `uv run jf validate` must be clean. Then `/jf-start` commits what it wrote on the session
    branch (after showing you the list of files), checks again that the repository is private, and pushes the branch with
    `uv run jf git push`. This step does not wait for the first search.
11. **First search.** A board search (free, no Gmail needed), then a scoring run. Then type `/jf-local` to review the
    results in the local manager and add the ones you want as jobs. Commit and push what the search wrote the same way,
    on the same branch.
12. **Open one pull request and merge it.** Open a pull request for the setup branch (`gh pr create --fill --repo <you>/my-search`) and merge it
    into `main`. A squash is fine for this one. It carries both the setup and the first search. Until you merge it, the
    next `/jf-session` starts from `origin/main` and does not have your profile. (If you stop before the first search,
    open the pull request then, and run the search on a new branch after you merge.)

## 5. Every day after that

`/jf-status` lists what is due, `/jf-find-jobs` searches again, `/jf-tailor` prepares documents for a job you pursue and
`/jf-apply` helps you fill its application form. The manager (`/jf-local`) does the same with buttons. The full guide is
[user-guide.md](user-guide.md).

## When something stops you

- **`jf repo visibility` says `public`.** Your `origin` is public: either you cloned the template and have not yet pushed
  to your own private repository (do steps 2 and 3 of section 1), or your own repository is public (make it private in
  its GitHub settings).
- **It says `unknown`.** `gh` is missing or signed out, or `origin` is not a github.com address. Run `gh auth login`, check
  `git remote -v`, and check again.
- **`jf init --here --starter` refuses.** One of the files it would write already exists. It never overwrites; move your
  file aside or finish that step by hand.
- **`jf bank set-comp` says it reads from a terminal only.** You ran it through Claude Code's `!` prefix or a script. Open
  a terminal window in your copy and run it there. The same holds for `uv run jf bank set-comp --none` (the "no figure"
  choice).
- **`jf bank set` or `jf local-data` refuses because the private answers file is missing.** You have made neither salary
  choice yet. Run `uv run jf bank set-comp` (or `--none`) in a terminal window.
- **A search returns hundreds of unrelated jobs.** Your `Title filter:` and `Location filter:` lines are `off`. Set them in
  `profile/search-criteria.md` (`engineering-leadership` or `off`; `us` or `off`) and run `uv run jf criteria render`.
- **`jf validate` reports problems.** Each line names the file and what is wrong; fix them before committing.
- **`/jf-update` stops with a conflict.** The last update was probably squash-merged. See "Updating the template" in section 2.

## Platforms and cost

**Platforms.** Steadyhand is built and tested on macOS first.

- **macOS:** everything works.
- **Linux:** the `jf` command, the local manager, the Chrome extension and the tests are plain Python, Node and Chrome, so they
  should work. They get less testing. If `jf` cannot find Chrome (it looks in the usual macOS and Linux places, then on your
  `PATH`), set `JF_CHROME` to the path of your Chrome or Chromium program. Two small features are macOS only: **Show in Finder** and `uv run jf extension open`
  (open `chrome://extensions` yourself instead).
- **Windows:** not supported. It may work under WSL (Windows Subsystem for Linux), but nobody checks that.

**Cost.** Steadyhand itself is free. These parts bill your Claude plan or your Claude API account (see `docs/privacy.md` for what
each one reads):

- Every interactive skill you type in Claude Code (`/jf-start`, `/jf-find-jobs`, `/jf-tailor` and the rest).
- The runs the local manager and the Chrome panel start for you ("headless" runs). Each has a default cap, and a run that
  reaches it stops:

  | Run | Most it can spend | Most turns |
  |---|---|---|
  | Tailor (Generate resume and cover letter) | $5 | 40 |
  | Apply with Claude (one form) | $5 | 120 |
  | Check email (one job) | $3 | 30 |
  | Find jobs (one search, one scoring run, or one link lookup) | $4 each | 60 each |
  | Plan with Claude (one form) | $1.50 | 20 |
  | Draft answer (one question) | $1 | 12 |
  | Doctor (Claude and Gmail check) | $0.50 | 8 |

  These are caps, not what a run usually costs. An alerts search can start up to two more runs by itself (a scoring run and a
  link lookup), each with its own $4 cap. Set `JF_RUN_BUDGET_USD` or `JF_RUN_MAX_TURNS` before `uv run jf local` to change
  a cap. For Tailor, Check email and Find jobs the variable can raise or lower it (up to $50 and 200 turns). For the others it
  can only lower it.
- **The daily Doctor check.** In a built manager (the normal `uv run jf local`), the manager runs the Doctor's Claude and Gmail
  check once a day, at most. Set `JF_DOCTOR_SCHEDULE=0` before `uv run jf local` to turn it off. The Doctor page's other checks
  are free.

Everything else is free: every `jf` command, rendering a PDF, filling a form in the panel, the tests, and the board search
(`jf fetch-ats`). The case-study site (optional) uses Cloudflare's free tiers; turning on R2 may ask for a payment card.
GitHub Actions minutes in a private repository are limited on a free GitHub plan. The shipped CI runs five jobs on every pull
request, including `pages`, which builds the template's own showcase website (you do not use it and it is never published
unless you turn that on; see the README). Leave the jobs as they are: the template's tests expect them, and a deleted file
can make a later `/jf-update` stop with a conflict. If the Actions minutes run out, GitHub stops the checks, so merge only after you
have run the tests yourself (`uv run pytest -q`).
