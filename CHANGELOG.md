# Changelog

All notable changes to Steadyhand are listed here, newest first. `/jf-update` merges new versions into your private copy; read this file first to see what changed. Your own data (`profile/`, `tracker/`, `research/`) is never touched by an update.

## 0.3.0 (beta), 2027-01-02: Apply with Claude

After updating, press **Reload** on the panel's card in `chrome://extensions`.

### Added

- **Apply with Claude.** From the panel or the job page, Claude fills one application form in Chrome while you watch. It attaches your files, fills your saved answers and asks you the rest in the panel. The panel holds the page while Claude works and stops it from sending the form (limits: `docs/local/apply-run.md`). Pay, terms and passwords stay yours, and you submit the form yourself. Billed, at most $5 a form and 10 forms a day (`docs/user-guide.md`, 4.4c). It needs the Claude extension in Chrome. Not tried on a Workday form.
- **Saved legal answers.** A truthfulness, criminal-history, I-9 or at-will answer can be saved as "confirm each time". It is selected only after you confirm that form's exact wording. Before, an agent never selected one.
- **Plan the rest.** After Fill with plan, the panel can plan the fields that are still empty: new questions, or the next step of a form.

### Changed

- **The panel reads and answers more of a form.** It reads the question printed above a field (Ashby, Lever). It presses the planned radio, Yes / No button or dropdown option, because many pages keep an answer only when they see a press. It still never presses Submit, Next or a link.
- **Plan with Claude picks real dropdown options.** The panel opens each dropdown once and reads what it offers before the plan is made. After a fill it tries once more what the page did not keep, and lists required fields that are still empty.
- **More questions count as yours**, such as whether a company may share or keep your details. Neither Claude nor the panel answers them.
- **The rules file every agent reads (`AGENTS.md`) is much shorter.** The detail is in `docs/reference/`. It now says outright, for every coding agent, that an agent never sends an iMessage for you, never starts its own `claude -p` run, and asks before it writes to your Calendar or Drive.

## 0.2.0 (beta), 2026-12-21: missing postings, drafts to review, parallel link searches

### Added

- **`jf fetch-posting <job>`** fills an empty `jd.md` from the job's own Greenhouse, Lever or Ashby link. It is free, uses no Claude and never replaces text that is there. **Generate** runs it by itself for a job with no posting text. This is a new network call: `docs/privacy.md` says what it sends.
- **Draft ready.** The local dashboard's Pursuing section shows which drafts are complete and wait for your review, ordered between Docs ready and Needs documents.
- **`jf --version`**, a "What's new" section in the README, and a test that keeps the version the same everywhere.

### Changed

- **Find application link** runs beside your drafts and beside other link searches, up to four runs in all and one per job. Before, one link search held up every other run.
- **The batch picker** marks jobs that have no posting text before you press. One the run can fetch says so; one it cannot is left out, with the reason. A refused job is now announced as an alert.
- **A queued draft that cannot start** says why, not only that Claude could not be started.
- **The extension panel** says when the manager is still getting a job ready, waits long enough for a posting to be read, and gives the reason when a waiting draft could not start.
- **`jf validate` is faster**: it reads the fact sheet once. On a made-up tracker of 150 jobs it went from 12.9 to 1.0 seconds.

### Fixed

- A Check email run could start while a queued job was being moved to Pursuing, and then report that move as its own finding.
- A test of the run guard could time out on a busy machine.
- The user guide now says what to do when `pytest` in your copy flags a company whose name is an ordinary word (`profile/gate-common-words.txt`).

## 0.1.0 (beta), 2026-12-20: first public release

Steadyhand is a local-first job search you run with Claude Code. You decide at every gate; it does the paperwork.

This is a beta. It is early software, so expect rough edges, and please [open an issue](https://github.com/abhijitbansal/steadyhand/issues/new/choose) when you hit one. It is designed and tested with Claude Code. Any other coding agent can work with some small changes: point your agent at `docs/other-agents.md`, which has a checklist it can follow to adapt your copy.

### What is in it

- **Guided start.** `/jf-start` takes a fresh private copy from nothing to a first scored search, one step at a time, and picks up where you left off (`uv run jf onboard status`). It writes empty starter files, drafts your fact sheet from your resume, interviews you about the roles you want, picks companies with you and sets up your standing answers.
- **Find.** Searches land candidates for you to review, never jobs. Sources: company job boards (Greenhouse, Lever, Ashby), LinkedIn alert emails and web search. Title and location filters drop postings you would never want.
- **Score.** Five subscores, a band and an optional pay screen against floors you type yourself.
- **Tailor.** A contained Claude run drafts a resume and cover letter for one job. Every claim traces to a line of your fact sheet, a guard checks the text, and `jf tailor-finalize` renders the PDF.
- **Apply.** A Chrome side panel matches the job, fills exact answer-bank matches, attaches your files, drafts answers to free-text questions and can plan a whole form with Claude. It stops before Submit. You press it.
- **Record and follow up.** One action records exactly what you sent. Check email files replies and creates Gmail drafts. It never sends.
- **Three ways in.** The `jf` command line with Claude skills, a local manager in your browser (`jf local`, on `127.0.0.1` only) and the Chrome extension.
- **Answer bank and salary isolation.** Standing answers live in `profile/answer-bank.yaml`. Your salary figure and pay floors live in a private file outside the repository that no agent reads.
- **No salary figure? Say so.** `/jf-start` asks for your salary step before your standing answers. Type your figure with `uv run jf bank set-comp`, or record that you have none with `uv run jf bank set-comp --none` and the word `none`. Both need your own terminal window; no agent runs them. `--none` never replaces a saved figure.
- **Guards for other browsers and secret files.** For any browser tool other than Claude in Chrome, the Submit guard denies every click, key press and script, and every typing call that submits or picks a checkbox, radio or dropdown choice. The project's deny rules also cover your private answers file and the extension pairing token, including a command that ends on the bare file name, and `claude -p` or `claude --print` from Bash. These are a backstop, not a boundary: see "Known limits" below and `SECURITY.md`.
- **Optional case-study site.** A page per company, and a general page, on your own Cloudflare account, with revocable links. Off until you set it up (`/jf-site-setup`). It is the part you host and make your own: your address and contact links in `profile/owner.yaml`, your own story in `site/content/`, your D1 database id and address in `site/wrangler.jsonc`, two GitHub secrets, and a Cloudflare Access login for your private `/mc` dashboard. Built and tested on Cloudflare's free tier (Workers through OpenNext, D1, R2 and Cloudflare Access, deployed by `.github/workflows/deploy-site.yml`); another host means porting those pieces yourself, including the dashboard login and the deploy workflow.
- **Updates.** `/jf-update` merges new template versions into your copy on a branch. Merge that pull request with a merge commit, not a squash.
- **Docs.** `docs/getting-started.md`, `docs/user-guide.md`, `docs/privacy.md`, `docs/other-agents.md` and a showcase site in `pages/`.

### What it never does

- Sends email, clicks Submit, or clicks LinkedIn Connect, Message, Follow or Easy Apply.
- Puts a claim in outbound text that does not trace to your fact sheet.
- Lets an agent read your private answers file, or sends your data to anyone on its own (`docs/privacy.md` lists the network calls it makes and the two commands that can print your salary figure).

### Known limits

- macOS first. Linux should work (set `JF_CHROME` only if Chrome is in an unusual place); Windows is not supported.
- `gh` commands you type need `gh repo set-default <you>/<repo>` once, because your copy keeps the public template as `upstream` (see `docs/getting-started.md`). The `jf` commands and the local manager name your own repository themselves when `origin` is a github.com address (an ssh host alias counts); when they cannot read `origin` they run no `gh` and say so.
- The Chrome extension loads unpacked (Developer mode). It is not on the Chrome Web Store.
- Claude runs bill your own Claude plan or API account. See "Platforms and cost" in `docs/getting-started.md`.
- Hooks and deny rules are a backstop, not a security boundary. See `SECURITY.md`.
