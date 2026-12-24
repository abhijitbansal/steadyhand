# The `jf` tools: detail behind the short rules

Read the section you need before you touch that command. `AGENTS.md` keeps the short rules; every rule here still binds you.
Case-study links and the site are in `docs/reference/site-and-links.md`; headless runs and find runs are in
`docs/reference/headless-runs.md`; the manager and extension routes are in `docs/reference/local-manager-and-extension.md`.

## Exit codes and validate

- `jf` exit codes: 0 ok, 1 findings or no match (guard, match, validate), 2 error (message on stderr). Branch on the code; never
  treat 2 as "no match".
- All tracker writes go through `uv run jf ...` (validated). Never hand-edit `tracker/INDEX.md`. After any tracker change:
  `uv run jf validate; uv run jf index`.
- `uv run jf validate` also prints `warning:` lines, which leave its exit code alone so CI stays green: today, a `pursue` or
  `tailored` job with no `apply_url` and no non-LinkedIn posting link (a link a search suggested does not count until the person
  confirms it), a job with no history (run `jf history backfill`), and a missing private answers file (see Answer bank; skipped
  in CI). Errors still exit 1; a tracked `comp: true` value in `profile/answer-bank.yaml` is an error, in CI too.
- Up to three tailor runs go at once. Inside one, `jf validate` skips the `case.yaml` tracing, the `{{TARGET_ROLE}}`
  placeholder check and the dossier build of another job whose own tailor run the manager lists as active (a `tailored` job
  with an active link too, because Generate can redraft it; its link, intro and PDF checks still run, and its own run still
  judges it). `jf index` writes `tracker/INDEX.md` under a lock through a temp file and a rename, and the manager runs `jf index`
  itself once when the last run ends. A tailor run's `jf validate` also leaves out the scratch files of a find run that the live
  manager lists as active, because link runs go beside tailor runs.
- `jf validate` also reports:
  - a draft that still holds `{{TARGET_ROLE}}` (an error for a tailored job, which shipped; a warning naming the job for a
    pursue job; `jf tailor-finalize <job>` refuses only for its own job's drafts);
  - a draft that still holds `{{CASE_LINK}}` in `resume.html`, `resume.md`, `cover.md` or the plain-text cover letter: an error
    for an `applied` job, whose files are what the employer received, and for a `tailored` job that has an `applied_on` date
    while the site is off; a warning for a `pursue` job, and for a `tailored` job with no `applied_on` (a redraft in progress,
    so an error would fail every other headless run's validate step), while the site is off. With the site on, a redraft of a
    `tailored` job holds the placeholder by design until Approve documents puts the link in again. `jf tailor-finalize` excuses
    this finding only for its own job, since it fills the placeholder in or removes it. Each finding names the file only;
  - an error when an active general link serves a master resume (`resume.md` or `resume.html` in `master_resume_dir`) that
    still holds `{{TARGET_ROLE}}` (it would reach the public page and the master PDF as the Highlights heading; the file is
    named, never a line);
  - as a warning only, a temp file a killed `jf` write left in a job folder once its writer is gone (the next write of that file
    removes it);
  - a problem when `profile/employer.json` says `outreach_cleared: true` and `profile/rules.md` does not carry
    `Outreach cleared: yes`. Markdown emphasis, list markers and fenced blocks in `rules.md` are ignored when `jf` looks for
    that line, and only the words yes and no count: anything else reads as no. A mismatch either way (also `rules.md` says
    yes while `employer.json` says false) also makes `jf email-seeds` refuse, so Check email does not run for any job until
    the two agree. `rules.md` is the authority, because it records why. `uv run jf employer check` runs the same test.

## History and comments

`uv run jf set-status` (with `--note` and `--via`), `jf dismiss <job> --reason`, `jf snooze <job> --to <date> [--reason]`,
`jf followed-up <job> [--note] [--next-due <date>]`, `jf comment <job> --note <text>|--note-file <f|->` and
`jf undo <job> <entry>` each append an entry to the job's `history` list in `job.md` (date, kind, `via`, optional note).

- A comment is up to 2000 characters, several lines allowed, on any job, closed ones included; nothing else on the job changes
  (the manager's job page **Comments** card).
- `via` is `manager`, `panel`, `check-email`, `cli`, `find-jobs` or `reconstructed`. It comes from `JF_VIA` (the manager and the
  panel set it per door), else from the headless run kind, else `cli`, and only a backfill writes `reconstructed`.
- `undo` reverses a dismissal or a snooze only while the reminder is still as that entry left it, and deletes a comment once,
  on any job (the entry stays in `job.md`; the owner export leaves a deleted comment's text out, and the manager and `/mc` hide
  it). `/mc` lists each job's live comments in its details, after the merge to `main` and the deploy.
- `history` and every note are owner-only (`OWNER_ONLY_KEYS` in `jobfinder/export.py`): never in a shared bundle, a case-study
  page or a dossier, and `jf export` redacts money amounts in them.
- `uv run jf history backfill` puts `reconstructed` entries (from the found date, `applied_on`, the status and `updated`, none
  dated after the first live entry) in front of every job that has none. It checks every rebuilt job before writing any, so one
  bad job means nothing is written, and a second run changes nothing.

## Fetching a posting

- `uv run jf fetch-posting <job> [--url U]`: fills an empty `jd.md` from the job's own Greenhouse, Lever or Ashby link (its
  `apply_url`, then its `urls`; `--url` names one address instead). It is deterministic, with no agent and nothing billed. Every
  request goes to one of three fixed API hosts with a board name and a job id that passed a strict pattern, so a link that came
  from the web never decides where a request goes; no redirect is followed. A careers page that carries only a Greenhouse id
  (`gh_jid`) names no board: the board comes from the job's `source_ids` or `research/companies.yaml`, else it is guessed, and a
  guess counts only when the answer names the same company or sits on the same site. Characters that cannot be seen are dropped
  and the text is cut at 20,000 characters, as for a found posting. The European boards (`job-boards.eu.greenhouse.io`,
  `jobs.eu.lever.co`) are not read. It never replaces posting text that is there. Exit 0 written, 1 not fetched (the reason on stderr), 2 error. `jf local-data` says per job whether it is worth trying
  (`jd_fetchable`, no network), and the manager runs it before Generate for such a job.

## Export, previews and revalidate

- `uv run jf export --out site/data`: the only path for tracker bundles to reach the site (`jf export-replay` and `jf link sql`
  carry the replay and link rows, all guarded). It is fail-closed, and `site/data/` is never committed.
- `uv run jf draft-preview <job> --doc resume|cover --out <file.pdf>` or `--doc case` (JSON): a draft as it will look, for
  review before Approve. It writes only where it is told, refuses an `--out` inside the workspace, never follows a symbolic
  link, scans every draft file for the comp figure as Approve does (no value is named), puts the stand-in URL where
  `{{CASE_LINK}}` stands, renders the resume locked down, and runs a link's checks and the outbound guard on the case view.
  With `site_url: null` in `profile/owner.yaml` there is no case page: `--doc case` exits 2 with
  `error: the case-study site is off (site_url is not set)` before any draft file is judged, while the resume and cover
  previews work without `case.yaml`, `link-intro.txt` or a link, and a job's old link URL reads as the placeholder, as Approve
  treats it. These one-job pages show draft text that the file route already serves; they are not bulk readers. The manager's
  `GET /api/draft-pdf` (UI session only) and `/jobs/<id>/case-preview` are its only callers, and neither exists on the hosted
  site.
- `uv run jf revalidate [--job J] [--json] [--no-fetch]`: for each open job, whether its posting still answers (`gone` only on
  404, 410 or a board's error redirect; else `reachable`, `unknown` or `not-checked`) and whether it fits the title and
  location filters. It reports and writes nothing, exit 1 on a finding. It never fetches LinkedIn or a local or private address,
  redirects included (each hop is checked, and a name must resolve only to public addresses; a host that changes its answer
  between the check and the connection is the residual), reads no response body, and carries no pay. The process ends at a 40
  second deadline and calls what is left `unknown`. `--job` names one job whatever its status, and an id that is no job exits 2.
  The manager's **Validate and recheck jobs** (Dashboard and job page, `POST /api/validate`, UI session) runs it with
  `jf validate`, free; `/jf-revalidate` also reads LinkedIn under the page cap and rescores.
- `uv run jf leak-check` runs in CI after every site build.

## Answer bank and the salary figure

`profile/answer-bank.yaml` is the source for standing application answers; `profile/application-answers.md` is generated from it
(`uv run jf bank render`, never hand-edit; `jf validate` reports drift). `uv run jf bank resolve --fields labels.json
[--ats <vendor>]` returns exact / fuzzy / needs-human per form label; fuzzy never releases a value.

- The salary number is a `comp: true` entry and stays out of the guard, the export and outbound text. Its value is never in a
  tracked file: the tracked bank holds `value: null` for it, the render shows
  `(kept private: <config>/jf-local/private-answers.yaml)` (the same text on every machine, so `jf bank check` never needs the
  file), and the figure sits in that file, a YAML mapping of bank key to value. `<config>` is `$JF_CONFIG_DIR`, else
  `$XDG_CONFIG_HOME`, else `~/.config`; the folder is mode 0700, the file 0600, beside the extension pairing token.
  `$JF_PRIVATE_ANSWERS` names another file for tests and odd setups, and a path outside `<config>/jf-local/` loses the headless
  runs' `Read(<config>/jf-local/**)` deny.
- `uv run jf bank privatize-comp` moves a tracked value there (private file first, then the tracked value is blanked and the
  answers re-rendered; it refuses a value that is not plain digits or that differs from one already in the file, and a second
  run changes nothing; output names keys and paths only).
- `uv run jf bank set-comp` puts a new figure there directly: the person types it twice in their own terminal window (hidden
  input, refused without a terminal, never echoed). It refuses while the tracked comp entry still holds a value or when a
  non-comp entry holds the same figure, and prints the key and `<config>/jf-local/private-answers.yaml` only.
- `uv run jf bank set-comp --none` records that the person has no figure. It needs the person's own terminal window and the
  typed word `none`, and refuses without a terminal, as `set-comp` does. No agent runs it: `/jf-start` asks the person to type
  it. It never replaces a saved figure. After it, the pay checks run with nothing to match, and `jf apply-record` withholds
  every pay-like row. The person can type a figure later with `uv run jf bank set-comp`. The fail-closed rule below still
  holds for everyone who has made neither choice.
- `bank.with_private` is the one place the file is read; every reader of the figure goes through it (`jf bank resolve|show`,
  `jf fill-plan`, the draft comp scan, `jf bank add|set` checks, the `jf local-data` audit, the criteria check). Two of
  its readers print the figure: `jf bank show` (stored bank values, comp included; a project deny blocks it for agents, and the
  local manager's own `jf` calls, which are not agent sessions, are unaffected) and `jf bank resolve` on an exact match of the
  comp entry (`_released_value` withholds only the `always-ask` and `never-fill` policies). The starter ships the comp entry as
  `always-ask`, so a newcomer's `resolve` withholds the figure. If the person sets that entry's policy to `fill`, `resolve`
  prints the figure for an exact label match: this is how it reaches a form field when `/jf-apply` resolves a pay question,
  and it then lands in that agent session (and so goes to Claude; see `docs/privacy.md`). An agent copies it nowhere else. The
  scans and `fill-plan` print no figure.
- With the file missing (and no recorded "no figure" choice), `resolve`, `fill-plan` and `show` treat the comp entry as having
  no value (copy-only anyway), while `tailor-finalize` (comp scan), `jf bank add|set` (their pre-write checks) and
  `jf local-data` (exit 2, naming the path) refuse, because a scan that silently scans nothing is not allowed. `jf validate`
  warns, by existence of the file and the key (or the recorded "no figure" choice) only.
- `uv run jf bank count [--json]` prints how many entries there are and how many hold no answer, numbers only, from the tracked
  file alone (the Doctor's Answer bank entries row).
- `uv run jf bank add|set|remove` (the manager's Add, Edit and Remove) re-render `profile/application-answers.md`. `add` appends
  an entry; `set` and `remove` change only the named entry's lines in `profile/answer-bank.yaml`, so every other entry, the comp
  entry and every comment outside the named entry stay byte for byte (comments inside the edited entry are not kept), and
  refuse the comp entry. `add` and `set` also refuse a value that equals the comp figure and a withheld-policy value that
  appears in tracker text the local bundle audits (a pre-write check; the message names the kind of place, never the text).

## Screening floors

The floors live in the private answers file as `_floor_pass` and `_floor_review`. The person types them with
`uv run jf floors set` in their own terminal window (Claude Code's `!` prefix gives no terminal, and the prompt refuses without
one); no agent passes or reads a value. `jf` applies them to posted pay ranges (`/jf-score`); with none set nothing is screened.

- `jf floors set` and `jf floors restamp` (no input) recompute every stored `comp_flag` from its posted range and print counts
  only.
- `jf floors scan <paths>` answers only which of the named files hold a floor (paths out, never a value), and only for a file
  git tracks with no uncommitted change (an untracked, staged, edited, linked or outside file is refused with exit 2 naming the
  path), so a file an agent writes is no yes/no oracle for the floors. An agent never commits a file to feed it either (the rule
  binds you). The stored `comp_flag` of a job or candidate you `jf upsert` or `jf candidates add` with a posted range is a
  second such oracle that stays by design.

## Apply support and tailor-finalize

- `uv run jf ats-detect <job>` (vendor into `job.md`), `uv run jf form-inventory <file.html> --labels-only` (fields of a saved
  form), `uv run jf apply-record <job> --fields-file fields.yaml --method <m>` (the record, steps 2 to 4 of Application record,
  in one command; it does not commit), `uv run jf cover-pdf <job>`. Per-ATS procedure lives in `.agents/skills/` (`jf-apply-core`
  first).
- A job's `apply_url_source` says where its application link came from (`posting`, `submission`, `owner`, `extension` or
  `search`). `ats-detect` stores the posting's link for a company ATS when none is set (an Ashby or Lever posting opens on its
  form page; every other site opens the posting), and `apply-record` stores an `ats` record's form address (origin
  `submission`) when the job has none, unless the record says `save_link: false` (the panel sends that for a page matched by
  company name alone).
- A link a search found waits in `apply_url_suggested` until the person confirms it on the job's page or with the same Confirm
  in the manager's Claude runs panel (it shows that job's waiting or saved link, from `jf local-data`, when a single-job link
  run ends, and says so when there is neither, with the LinkedIn posting to press Apply on; the manager re-reads whatever page
  is open whenever a run ends).
- `jf apply-record` writes `[withheld: comp]` in place of the comp figure in `fields.yaml` and in the logged body (a row whose
  canonical key is a `comp: true` bank key, or whose value holds the figure; with no private answers file on this machine, or
  when the person recorded that they have no figure, every pay-like row), so a ticked `fields.yaml` never carries the salary
  answer.
- The manager's **Record application** form (the job page's Stage section, behind **Submitted it? Record it and move to
  Applied**, for `tailored` jobs only, because `jf` never moves a `pursue` job to `applied`) does the same through
  `POST /api/record` (UI session, CSRF, the tracker write gate). The server builds a files-only record from the job's own resume
  and cover file names plus any answers the applicant typed (all `source: user`, `read_back: false`, `save_link: false`, and
  `jf apply-record` withholds a comp figure as in any record), runs `jf apply-record` with `via: manager`, and refuses any
  other status with a 409 before `jf` runs, re-checking it inside the write queue. A bare status change from `pursue` or
  `tailored` to `applied` stays blocked in the stage control, so the record is never skipped; the stage note points to the
  panel and to this form.

`uv run jf tailor-finalize <job> --alias "<Company>"` is the deterministic second half of `/jf-tailor` (the manager's Approve
documents).

- It guards the draft: every draft file is also scanned for the `comp: true` value, and a `resume.html` that would make Chrome
  fetch or run anything is refused. It renders only through the locked-down loopback render and always renders, never trusting
  a PDF already in the folder (`jf render` is locked down by default for the interactive `/jf-tailor`, and `--trusted` is only
  for a page `jf` built from escaped text).
- It mints the company link and puts the URL where `{{CASE_LINK}}` stands.
- With `site_url: null` in `profile/owner.yaml` it mints nothing, prints no `link:` line, and requires no `case.yaml` or
  `link-intro.txt` (`tailor_guard.required_files(site_on)`; `jf tailor-guard` asks for neither either, and both are still
  checked when present). It strips any leftover `{{CASE_LINK}}` as a fallback (the site-off run writes none): only the link and
  its markup, a listed label (`Case study:`, `Case-study:`, `How this application was put together:`, matched whole and
  case-insensitively, at the start of a block, after a line break or after a separator), one separator right beside it and a
  line break that ends the block go, and a line goes whole only when nothing visible is left. Only the exact `{{CASE_LINK}}` is
  removed (another case is left in the text). A lead-in left ending in a colon is reported. Any other shape keeps its words,
  loses the link alone and is printed as a `note:` line naming the file and line to read (the manager's Approve shows it; the
  panel's Approve, which returns a status only, and `jf draft-preview`, which shows no line numbers, do not). A redraft's old
  link URL is turned into the placeholder first so it is removed too; `jf draft-preview` strips the same way.
- It renders the PDF, the plain-text cover letter and a cover letter PDF (the case page's cover download) and sets `tailored`.
  The manager's Generate and batch picker run for a `scored` job (moved to `pursue` first, see `docs/reference/headless-runs.md`),
  a `pursue` job, or a `tailored` one with no `applied_on`, which keeps its status and its one link through the redraft and the
  next Approve.
- It never commits, and the link still goes live only after the merge and deploy (link lifecycle step 4).

## Criteria

`uv run jf criteria render` writes `profile/search-criteria.public.md` from `profile/search-criteria.md`: the comp-free copy,
and the only criteria file a web-connected find run reads.

- Only the `## ` sections on an allowlist are copied (Titles, Functions, Company preference, Location, Positioning); the pay
  sections are dropped, any other `## ` section makes the render refuse, `<!-- private -->` blocks are dropped and the
  person's `(USER ...)` annotations are stripped.
- `jf validate` fails when the copy is out of step with its source or holds a pay heading, a money amount, a screening floor,
  the comp value or a grievance term, naming the rule or heading and never the text.
- Whatever else the kept sections say still reaches the web run, so keep personal lines out of the kept sections.

## Email helpers

`uv run jf email-seeds <job> [--json]` prints `company: <name>` and the one Gmail query for that job (posting hosts that are
not job boards, mail platforms or generic hosts, and linked contacts; never the applicant's own domains, a domain of the current
employer or a free-mail host as a domain; a sender a run filed adds only a known mail-platform relay, as sender), exit 1 when
nothing is known. It is read-only and never prints a message, note or posting text.

- `jf add-message ... --subject-first-line --body-file <f>` takes the subject from the file's first line and refuses a `--date`
  earlier than the year 2000 or later than tomorrow.
- `jf add-contact --name` and `--company` accept several words, and `--new-only` refuses (exit 1) a contact that already exists
  instead of merging into it.
- `jf guard --quiet-terms <f>` hides the matched text and names only the rule of each finding (headless runs). It still answers
  yes or no for every line, so it narrows the guess-and-check oracle but does not remove it (the headless run is capped at 8
  guard commands, and the guard is a term and currency check, not fact-sheet tracing).

## Setup, onboarding and updates

- `uv run jf setup check [--json]`: read-only probe of uv, Node, npm, git, `gh` (and whether `gh` is signed in), python3,
  Chrome, `claude`, dependencies and port 4827; exit 1 only when something required is missing (uv, Node, npm, git, `gh` and the
  `local/` dependencies; a missing Chrome, `claude` or `gh` sign-in is a warning). It talks only to `127.0.0.1`, except that it
  runs `gh auth status`, which may call GitHub (no repository or file is sent). `jf setup install [--with-tests]` runs
  `uv sync` and `npm ci`, never `npm install`.
- `jf extension info [--json]` (extension folder, id derived from the manifest key and checked against
  `local/lib/extension-id.ts`, the install steps; exit 1 on a mismatch), `jf extension status [--json] [--no-fetch]` (after a
  `git fetch origin`, whether the files Chrome loads match `origin/main` and whether Chrome has the extension from this folder,
  turned on; the only reader of Chrome's profile settings, which reads the pinned id's entry and nothing else; exit 0 ready, 1
  with `next:` steps, 2 could not tell; Reload is not recorded by Chrome, so a reload hint never changes the exit code, and
  pairing is not visible to it), and `jf extension open` (one `open -a "Google Chrome" chrome://extensions` on macOS, no
  keystrokes).
- `jf session start --prefix jobs|feat|docs [--topic T] [--no-fetch] [--ignore-bot]` is the session-start routine: it refuses a
  dirty tree, fetches, refuses while a `bot/run-*` branch (a scheduled run's) is unmerged or its PR state is unknown, then
  branches off `origin/main`. It never commits, pushes, merges or deletes.
- `jf skills list [--markdown|--json]` lists every `jf-` skill and command from its frontmatter; the `README.md` table is its
  `--markdown` output, and the manager's Help page reads `--json`. `jf help open [--port N]` (`/jf-help`) opens
  `http://127.0.0.1:<port>/help` when this launcher's manager answers; no token in the address, it rides the manager's sign-in
  cookie; exit 1 when no manager answers, 2 when no browser could open. The manager's `/help` shows the Doctor's free checks
  that need something, a getting-started guide and every command; it exists only in the local manager. The skills that wrap
  these: `jf-setup`, `jf-local`, `jf-extension`, `jf-session`, `jf-help`.
- Onboarding (a new copy): `uv run jf onboard status [--json]` is read-only and free. It lists 15 steps in this order:
  machine, private repository, session branch, starter files, owner, fact sheet, master resume, criteria, companies, salary,
  core answers, current-employer block (optional), validate, setup committed and pushed, first search. Each is `done`, `todo`,
  `optional` or `unknown`, and each `todo` or `unknown` step prints a `do:` line with the command that does it (the JSON has it
  too). The session branch comes first so that setup is committed on a branch, never on `main`; the salary step comes before
  the core answers because `jf bank add|set` and `jf local-data` refuse until a figure or a recorded "no figure" exists. The
  salary step says only whether a figure (or a recorded choice of none) exists; exit 0. `uv run jf init --starter <dir>` or
  `uv run jf init --here --starter` writes empty, valid skeletons from `examples/starter/`, no fictional jobs; `--here` refuses
  when `profile/` or `tracker/jobs/` exists, or when any other starter file (for example `research/companies.yaml`) already
  exists. `uv run jf repo visibility [--json]` prints `private`, `public`, `no-remote` or `unknown` (exit 0 only for private;
  `/jf-start` writes no profile data into a public repository, and checks again right before it pushes).
  `uv run jf companies check [--json]` makes one request per `research/companies.yaml` board: `valid`, `invalid` on a 404 or an
  unreadable answer, `unknown`; exit 1 on any invalid. The skills: `jf-start` (the guided first session, from
  `jf onboard status`), `jf-profile`, `jf-bank`, `jf-companies`. The manager's Help page lists the setup steps left.
- Template updates: `uv run jf upstream sync [--no-fetch]` merges the `upstream` remote's main into the current session branch.
  It refuses on main, master or a detached HEAD, a dirty tree, no `upstream` remote, an update touching `profile/`, `tracker/`
  or `research/` (or a path named exactly so), or one adding a path `template/manifest.yaml` says never ships that the copy does
  not track (an unreadable manifest refuses too), a changed path that differs only in case from a file you track, and a failed
  `git fetch upstream`. When the update changed a site file of yours, it keeps your version of that file and lists it. It
  aborts a conflict and never pushes (`jf-update` wraps it). Merge an update
  PR with a merge commit, not a squash: a squash gives the update new commit ids, and the next `jf upstream sync` then conflicts
  on files that did not change.

## Git

`uv run jf git status|commit|push` is the only way the manager commits and pushes (Node starts no git).

- `commit` takes explicit paths from an allowlist (`tracker/`, `profile/answer-bank.yaml`, `profile/application-answers.md`,
  `research/learnings.md`; never `profile/private-comp.md`) and uses literal pathspecs, so nothing that is not named rides
  along. `push` goes to `origin` only, to the branch's upstream (else it sets one with `-u`).
- Both refuse on `main`, `master` and a detached HEAD, never force, merge or open a PR, and report a fixed sentence when git
  fails (git, hook and filter output can hold file text). They show file names and counts only: no diff or file content reaches
  a page.
- `commit` also scans every named path under `profile/`, every `tracker/**/fields.yaml`, every `tracker/**/messages/**` and
  every `tracker/**/answers/**` file for the comp figure and refuses with a sentence that names the file paths only, never the
  value (posting data, `jd.md` and `job.md`, is not scanned: an employer's range can coincide with the figure). Without the
  private file it refuses a commit that includes a `profile/answer-bank.yaml` whose comp entry still holds a value.
- The manager's **Commit and push** (the `/commit` page, reached from the git chip in its header) commits the files left ticked
  when the person presses it, with explicit pathspecs and a one-line message they may edit, and pushes the session branch to
  its upstream on `origin`. It refuses on `main`, `master` and a detached HEAD, never force-pushes, merges or opens a PR, and
  refuses while a headless run other than the Doctor check or an answer draft is active (an answer run sits outside the
  tracker write gate, so a commit pressed while one is writing can stage a half-written `answers/draft-<n>.md`; the commit's
  comp scan still covers it, the guard does not; `docs/local/answer-run.md`, Residuals). Tracker files start ticked; the answer
  bank files and a find run's scratch files start unticked; anything outside the allowlist is listed and left alone. Merging
  stays with the person.
- A scheduled run, if you set one up, works on a `bot/run-<yyyy-mm-dd>` branch off `origin/main`, runs `/jf-find-jobs`, commits
  only `tracker/` and `research/learnings.md`, pushes that branch and stops. Land its PR before a session starts
  (`jf session start` refuses while one is unmerged). A find run and a session branch can both change one older run's
  `candidates.json`: on a conflict, take both sides' rows and rerun `uv run jf validate`.
