# Headless runs: containment, lanes and find runs

Read this before you change `local/lib/runner*.ts`, `scripts/hooks/runner_*.py`, `.claude/runner-settings.json`, a command in
`.claude/commands/`, or `jf candidates`, `jf answer-*`, `jf form-plan`, `jf email-seeds`. `AGENTS.md` keeps the short rules;
this file holds the detail. Operating notes and the full security model are in `docs/local/README.md`; the answer lane is in
`docs/local/answer-run.md`, the form-plan lane in `docs/local/form-plan-run.md` and the apply run in `docs/local/apply-run.md`.

## The seven headless commands

The local manager runs seven headless `claude -p` commands. Each carries `disable-model-invocation: true` in its frontmatter, so a
model in an interactive session cannot start one; only the runner, or a command a person types, does.

- `/jf-tailor-headless <job>`: the manager's Generate and the panel's Generate.
- `/jf-check-email-job <job>`: the Check email button. It is the per-job, contained version of `/jf-check-email`.
- `/jf-find-jobs-headless <run>`: Find jobs (one mode per run: `alerts`, `boards`, `free`, `score`, `link` or `links`).
- `/jf-doctor <run>`: the Doctor's Claude and Gmail check.
- `/jf-answer-headless <job> <n>`: the Answer a question box and the panel's Draft answer.
- `/jf-form-plan-headless <job> <n>`: the panel's Plan with Claude.
- `/jf-apply-headless <job> <n>`: the panel's Apply with Claude, the only run with a browser.

They start only through `local/lib/runner.ts`, with the pinned argv, tool lists and preconditions in `docs/local/README.md`.
The prompt is exactly `/<command> <args>`, so the project command expands. They never commit, push or send. The runner's
child loads project settings only (`--setting-sources project`). Interactive sessions never load `.claude/runner-settings.json`
or the runner hook. The command stays runnable by the runner: one billed run of `/jf-doctor`, with the runner's exact arguments,
confirmed that `claude -p` still expands such a command (December 2026); the other six use the same mechanism. If a
Claude Code update changes that, every billed run fails with a command that does not expand: run the Doctor's Claude check
after an update. A Bash deny on `claude -p` and `claude --print` in `.claude/settings.json` keeps an interactive agent from
starting an uncontained run by hand; like every deny it is a best-effort backstop.

Changes to the following need code-owner review: `local/lib/runner-config.ts` and its per-kind parts
`local/lib/runner-config-*.ts`; `local/lib/runner.ts` and the modules it was split into (`local/lib/runner-core.ts`,
`runner-lanes.ts`, `runner-state.ts`, `runner-start-rules.ts`, `runner-run-io.ts`, `runner-availability.ts`,
`runner-pidfile.ts`, `runner-apply.ts` and `runner-status.ts`); `local/lib/runner-pursuing.ts` (the move of a `scored` job to `pursue`);
`local/lib/runner-posting.ts` (reads a missing posting before that move);
`local/lib/runner-find-start.ts` (starts, hands over the links of, and closes a find run); `jobfinder/tailor_guard.py` and
`jobfinder/highlights.py` (the draft guard and the Highlights rules a headless tailor run is judged by);
`local/lib/run-steps.ts` (the fixed table of step labels: the one path from a run's stream to a page);
`scripts/hooks/runner_bash_guard.py`; `scripts/hooks/runner_find_guard.py` (the find-jobs rules the hook loads);
`scripts/hooks/runner_form_plan_guard.py` (the form-plan run's hook rules and file lists); `scripts/hooks/runner_apply_guard.py` (the apply run's browser, file and command rules); `scripts/hooks/apply_guard.py` (the words of a click); `jobfinder/applyrun*.py` (what an apply run may fill, ask and be told); `local/lib/ext-apply-run.ts` (its routes); `extension/src/press.js`, `hold.js`, `hold-control.js` and `apply-run-pay.js` (what the panel presses, and how it holds the page); `jobfinder/platforms.py` (the host
lists the hook loads by path); `jobfinder/archetypes.py` (the archetype rule the hook loads); `jobfinder/employer.py` and
`profile/employer.json` (the current-employer predicate and block the hook loads); `.claude/runner-settings.json`; the seven
files `.claude/commands/jf-tailor-headless.md`, `jf-check-email-job.md`, `jf-find-jobs-headless.md`, `jf-doctor.md`,
`jf-answer-headless.md`, `jf-form-plan-headless.md` and `jf-apply-headless.md`; `jobfinder/answers.py`; `local/lib/lane-refusals.ts` (the only words of
`jf`'s that a refused answer or plan start may carry to a page); `jobfinder/formplan*.py` (the form-plan request, value
release, check, status, edit and resolve); and `jobfinder/consent_labels.py` (the labels a plan or an apply run may never fill).

`/api/file` (UI session) and `purpose=view` serve job files ungated by design, so the upload gate is a protocol guard for the
panel, not a boundary against a paired client.

## `/jf-tailor-headless`

Containment is enforced by the tool allow and deny lists, the Bash allow-list hook in `.claude/runner-settings.json` and the
settings check, not by the prompt:

- Write and Edit: only the six draft file names of the one job.
- Bash: three exact `uv run jf` commands plus one `update` rule per archetype, and no wildcard.
- Read: an allowlist of exact files (the command, the fact sheet, the archetype and master resumes, this job's `jd.md`,
  `job.md` and drafts), with the compensation file, the answer bank and the rendered `profile/application-answers.md` also
  denied under case variants.
- No Glob or Grep. Agent only as `Agent(general-purpose)`. Project settings only.

`jf tailor-guard <job>` (one job id, fixed files, no excerpts, and nothing about compensation: the comp scan is
`tailor-finalize`'s alone) is the run's guard, never `jf guard`. The run's system prompt carries the line
`- Case-study site: off (site_url is not set)` when `jf local-data` says `site_on` is false, and the run then writes no
`{{CASE_LINK}}`, `case.yaml` or `link-intro.txt`. With no archetype folder (they are optional) it starts from the master
`resume.html`, whose heading is `Highlights for {{TARGET_ROLE}}`, and records no `resume_version`. Whether the real CLI folds
case in rules and binds a subagent to these lists is unverified (`docs/local/README.md`).

A Generate for a `scored` job is first moved to `pursue` by `local/lib/runner.ts` with `uv run jf set-status` and the history
note `auto: documents started` (door `manager`, or `panel` for the extension):

- A start refused before the move leaves the job `scored`; once moved it stays `pursue` even when the start then fails or is
  cancelled.
- A request that must wait for a run of another kind (Check email, a find run) is queued with the job still `scored` and moved
  when its entry starts. A request that waits only for tailor runs, or for link runs about other jobs, is moved at once, so a
  scored job queued behind another kind of run stays in Pipeline, with no Drafting chip, until its entry starts.
- The move holds the tracker write gate, on the queue path too, so no Check email or find run starts beside it.
- `found` is never moved, because `found` to `pursue` is not an allowed transition.

## `/jf-check-email-job`

Before it starts, the manager runs `uv run jf email-seeds <job> --json`. The seeds never include the applicant's own domains
or exact mailboxes, any domain of the current employer (`profile/employer.json`), a free-mail, ATS or generic host as a domain,
or a sender a run filed. A contact's domain is searched whole only when it is a posting host of the job or carries the
company's name; any other contact is one exact address; a contact linked to another job is not used. A job at the current
employer has no run at all. The manager hands the hook the seed domains and addresses, the exact query and the job's company.

**The hook enforces:**

- The Gmail search `query` equals that query exactly (page size at most 20, no page token, no trash).
- A filed message's `--counterpart`, a contact's `--email` and a draft's `to` are a seed address or an address on a seed domain
  (exact domain), never the current employer (its domains and subdomains, `<name_label>.<cc>`, `<name_label>.co.<cc>`, and any
  domain whose name is one of its brand words, all from `profile/employer.json`; `jf employer check`).
- `add-contact` is `--new-only` and under the job's own company.
- A draft's `body` equals one of three draft files, its `subject`, if it has one, starts with `Re: `, and the hook itself runs
  `jf guard` on a private copy of the subject and body it was given (never on the model's file; a timeout or failure to run is
  a denial).
- At most 3 contacts, 3 drafts, 1 status change and 8 `jf guard` runs per run (counted when the hook allows a call, so a call
  `jf` then refuses has still used its slot).
- A missing variable, an empty company, a seed of a class `jf email-seeds` never emits, or a missing `profile/employer.json`
  while `profile/owner.yaml` says `current_employer: true` (anything but a plain false) denies the whole run.
- `set-status` only to `screen` or `interview` along `allowed_next`. `offer`, `rejected`, `accepted`, `declined`, `withdrawn`,
  `ghosted` and `applied` are reported for you with the exact `jf set-status` line, because a forged mail could otherwise set
  a status that `jf set-status` cannot undo. Before you commit, `git restore tracker/jobs/<job>/job.md` undoes a status change,
  and also any edit of your own to that file; run `uv run jf index` afterwards.

The run writes only ten numbered body files and three draft files in the job's `messages/` folder (the hook judges each Write
path), runs only the exact shapes in its command file, has four Gmail tools (search, get thread, get message, `create_draft`),
and never runs `jf upsert`, `jf state` or `git`.

**Instruction only, not enforced:** that a draft's recipient is the actual sender of the thread it answers, that
`replyToMessageId` belongs to a matched thread, that `get_thread` and `get_message` read only matched threads, that a contact
comes from a matched thread, and that a status change or a `needs_attention` word matches a real message (one status change per
run is enforced, an unmatched claim is not). `jf guard --quiet-terms` hides the matched text but still answers yes or no for
every line, and it is a term and currency check, not fact-sheet tracing. You read every draft before sending; the run cannot
send. The manager reports counts from the tracker (a contact the run changed, by content hash, needs your review), not from the
model.

The one place the manager's runner code reads tracker files itself (`local/lib/runner-email.ts`) is the before and after diff:
it reads status, message counts and contact-file hashes only, and the summary it emits carries a status word, counts and flags,
never message, contact or `job.md` text (a test pins this). Scratch files holding mail text
(`tracker/jobs/*/messages/inbox-*.txt`, `draft-*.txt`) are gitignored, reported by `jf validate` and removed by the manager at
start and before each run. An interactive `/jf-check-email` running at the same time is not locked: never fan out Gmail work.

## `/jf-answer-headless` and the answer commands

`/jf-answer-headless` drafts one answer to one application question.

- It reads nine exact files: its command file, the fact sheet, the job's `jd.md`, `case.yaml`, `resume.md` and `cover.md`
  (each only when it exists: with the site off `case.yaml` is never written, and a missing one is normal, never a failure), and
  its own request, draft and claims files under `tracker/jobs/<job>/answers/`.
- It writes only the two draft files of its own answer number, and runs only `uv run jf answer-guard <job> <n>` (rule names and
  claim numbers only, and no compensation scan, so it cannot be used to find the figure).
- It has no web and no Gmail, costs at most $1 and 12 turns (`JF_RUN_BUDGET_USD` and `JF_RUN_MAX_TURNS` can only lower them),
  and runs in a lane of its own in the runner (two at a time, a waiting list of ten, invisible to the tracker write gate, the
  busy message, the run status and the run panel, and refused while the same job's documents are being drafted).
- The question reaches it only in `answers/request-<n>.json`, which `jf answer-request` writes from stdin, masked as candidate
  text is masked and cut to 1000 characters (a question the mask withholds whole is refused before any run), never on a command
  line, in the prompt or in the environment.
- The manager checks every run's draft once when the run ends, whatever its outcome. The manager's `jf answer-status` and
  `jf answer-edit` add the compensation scan, hold a draft that touches the figure (both draft files deleted, no text shown)
  and exit 2 with a fixed sentence, never skipping the scan, when it cannot run. A draft is never typed into a page by the run.

The commands:

- `uv run jf answer-request <job> [--max-chars N]`: question on stdin, prints the answer number n.
- `jf answer-guard <job> <n>`: the run's check; `guard: clean` or `rule: claim <i>` lines, never text from the draft, no comp
  scan.
- `jf answer-status <job> <n>`: JSON `{state, findings, text, max_chars}`, the comp scan included. A hit deletes both draft
  files and answers `held`; exit 2 and a fixed sentence when the scan cannot run.
- `jf answer-edit <job> <n>`: text on stdin, comp-scanned before anything is written, answers as `answer-status`. The
  applicant's text goes to `answers/draft-<n>.user.md`, written only by `answer-edit` and never by the run, whose hook allows
  only `draft-<n>.md` and `draft-<n>.claims.yaml`, so `draft-<n>.md` stays Claude's text. On every read, when the user file's
  text, with compatibility forms folded, every invisible character removed and whitespace collapsed, differs from Claude's
  draft, it is shown as the applicant's own (`own: true`) and skips the claims-based rules; otherwise Claude's draft is shown
  and every rule applies. The outbound guard, pronoun, length, empty and comp checks always apply. A one-character change lifts
  tracing for that text. `answer-status` and `answer-edit` return `own`. A new request clears any files left under its number.

A drafted answer is kept in `tracker/jobs/<job>/answers/` as `request-<n>.json`, `draft-<n>.md` and `draft-<n>.claims.yaml`
(every claim a verbatim fact-sheet `source`, checked with `case.source_problems`). It is allowed for a job in `pursue`,
`tailored`, `applied`, `screen` or `interview` that has a `jd.md`. Details: `docs/local/answer-run.md`.

## `/jf-form-plan-headless`

It plans one scanned application form. The panel starts it; the manager has no button, and `POST /api/run` refuses the kind.

- It reads 31 exact files: its command file, the fact sheet, the job's `jd.md`, `case.yaml`, `resume.md` and `cover.md`, and in
  `tracker/jobs/<job>/form-plans/<n>/` the five files `request.json`, `hint.json`, `bank-index.json`, `values.json` and
  `plan.json` and the draft and claims files of drafts 1 to 10.
- It writes only `plan.json` and those twenty draft files, and only while the plan folder still holds its `request.json` (the
  hook refuses a Write once a cancel or a job leaving `tailored` has cleared the folder). The request, hint, index, options and
  values files are `jf`'s, and `user.json` and the applicant's draft files are neither readable nor writable. `options.json`,
  which holds the page's raw option texts for `jf form-plan resolve`, is in no read list and is never read by the run.
- It runs only `uv run jf form-plan values <job> <n>` and `uv run jf form-plan check <job> <n>` (rule names and row ids only,
  and no compensation scan, so it cannot be used to find the figure). It has no web, no Gmail and no `Agent`, costs at most
  $1.50 and 20 turns (`JF_RUN_BUDGET_USD` and `JF_RUN_MAX_TURNS` can only lower them), and runs in a lane of its own in the
  runner (two at a time, a waiting list of five, invisible to the tracker write gate, the busy message, the run status and the
  run panel, and refused while the same job's documents are being drafted).
- The form (labels, options and context copied from a web page, so data and never instructions) reaches it only in
  `request.json`, which `jf form-plan request` writes from stdin, masked as candidate text is masked (options that read the
  same after the mask are told apart by ` (option N)`) and refused whole when any label or id holds the comp figure, a bank
  literal or a grievance term, never on a command line, in the prompt or in the environment. A job with every plan number used
  is refused before any masking, so that refusal says nothing about the form.
- Every row Fill may type is a bank value `jf` read itself, a scanned option text, the applicant's own answer, a guarded draft
  the applicant approved or, for a react-select or typeahead, one of the run's proposed wordings. `jf form-plan check` judges
  those by shape only (one to five strings of at most 200 characters); `status` leaves them out, so the panel does not show
  them; `combo.js` looks for them in the open list, then by typing them into that dropdown's own text box, and presses only an option whose text equals
  one exactly.
- An `ask` row is for a text or textarea field only (`ask-not-allowed` on any other widget). A checkbox, a consent,
  attestation, terms, signature, SMS, self-identification, criminal-history or pay label or `context` (the help text that
  holds the real question when the label is generic), a `[withheld]` label and the comp entry are `yours`: `jf form-plan check`
  enforces it, `jobfinder/consent_labels.py` holds the word list, and `jf form-plan values` releases nothing for such a field
  or for a select or radio with no scanned options.
- A job takes a plan only when it is `tailored`, and the plan folder is removed when the job leaves `tailored`
  (`jf set-status`, `jf apply-record`) and is gitignored and comp-scanned by `jf git commit`.
- The manager's `jf form-plan status` and `edit` add the compensation scan and hold a plan that touches the figure (plan, drafts
  and the applicant's files deleted, no text shown). The scan reads what the run and the applicant wrote, which is the plan,
  the drafts and claims, `user.json` and the draft edits, and not the files `jf` wrote from the form, because those carry
  numbers copied from it such as a field's `maxLength`. The manager checks every run's folder once when the run ends, whatever
  its outcome, and remembers a hold from that check (an answer's too), because the scan has just deleted the files and the next
  poll would otherwise show a failed run.
- `jf form-plan clear <job> [<n>]` removes the whole `form-plans/` folder, or with `n` only that plan's.

Details: `docs/local/form-plan-run.md`.

## `/jf-find-jobs-headless` and find runs

`/jf-find-jobs-headless` (the manager's and the panel's Find jobs, one mode per run: `alerts`, `boards`, `free`, `score`, `link`
or `links`) lands candidates and nothing else.

- It reads only its command file, the comp-free `profile/search-criteria.public.md` where it judges a posting, its own request
  and scratch files and, for `score`, the target run's candidates, plus Gmail threads in `alerts` mode (that it opens only the
  threads its search matched is instruction only). It never reads the fact sheet, the answer bank,
  `profile/search-criteria.md`, the ignore list, `jobfinder/comp.py` or `.agents/skills/jf-score/SKILL.md`.
- It writes only the numbered posting, mail or link files of its own run folder (`links.json` in `links` mode) with a URL or
  text never on a command line.
- It has WebFetch and WebSearch in `free`, `link` and `links` modes only (a per-kind exception to the fixed deny list, behind a
  hook that narrows the web and cannot close it, so what holds the line is what the run may read).
- It has no `jf upsert`, `update`, `ignore` or `set-status`, no Gmail draft, label or send, no commit or push, and opens no
  LinkedIn page (the hook refuses a LinkedIn host in a fetch). It is told not to search LinkedIn (instruction only: a web
  search query is checked for length and shape only) and in `alerts` mode stores LinkedIn posting addresses without opening
  them.
- It has a budget of $4 and 60 turns by default (`JF_RUN_BUDGET_USD` and `JF_RUN_MAX_TURNS` override), and has its request text
  masked before it is written (money becomes `[amount]`; a bank literal, the comp figure or a grievance term withholds the
  whole text). The rest of its containment is in `docs/local/README.md` (Security model).

**The `links` mode** (the manager's own, never a button) starts by itself after an alerts search that left LinkedIn results
with no company link, and a search the panel started takes a `JF_EXT_RUNS_PER_DAY` slot for it or it does not start.

- It reads only its command file and its own `request.json`, which carries the id, company, title, location and LinkedIn id of
  at most 10 such results, in candidate id order and masked as `jf local-data` masks a candidate's text (never
  `candidates.json`, no description, no search criteria), and it opens no LinkedIn page.
- It writes only `links.json` in its run folder, rewrites it after each role it confirms, and hands it over with
  `uv run jf candidates suggest-links --run <run>`. The manager runs that command itself when the run ends while the server is
  running, a Cancel included, if `links.json` exists, so a run cut short by its turn or budget limit loses nothing it saved; a
  server shutdown deletes the file without handing it over.
- It has the web, the budget of $4 and 60 turns and the hook rules of `link`. The confirmation of the alerts search says that
  this lookup may open web pages, and a panel-started alerts search can take up to three of its daily slots (search, scoring,
  lookup). Its request text came from alert mail, so a forged alert could steer which pages it searches (a residual in
  `docs/local/README.md`, Security model).

The runner hook (`scripts/hooks/runner_find_guard.py`, loaded by `scripts/hooks/runner_bash_guard.py`) is wired to Read, Write
and Edit for every kind but judges file paths only for find-jobs, a check-email run's Write (one of its thirteen scratch files,
named relative to the project folder, which counts only when the call's own `cwd` is that folder, or absolute, in normal form
and not through a link; its Edit is refused) and the Doctor's one Read. The file access of tailor, and the rest of
check-email's, is their permission lists. Find and check-email name their scratch files as exact `Edit(//...)` allow rules,
because the CLI matches a file write only against `Edit(path)` rules and never a path-scoped `Write(...)` rule
(code.claude.com/docs/en/permissions; confirmed from the docs and not yet from a real run).

Residual: a candidate the person adds becomes a job whose posting host is a Check email seed domain, by the `jf email-seeds`
rule, so a posting on a look-alike domain that the person adds widens what that job's Check email searches and may address a
draft to; read the posting host before pressing Add.

**Candidates, the CLI side.** `uv run jf candidates new-run|add|score|list|accept|ignore|suggest-link|suggest-links|finish`
and `uv run jf ignore add|list|undo`.

- The title and location pre-filters follow `profile/search-criteria.md`: `Title filter: engineering-leadership|off` in
  `## Titles` and `Location filter: us|off` in `## Location`. A missing line is off, an unknown word stops the command (exit
  2), and `jf fetch-ats`, `jf candidates add` and `jf revalidate` read them once per command.
- Every discovery path (the interactive `/jf-find-jobs`, a scheduled run if you have one, the find runs the manager and the
  panel start, the panel's Add this page as a job) lands **candidates** in `tracker/candidates/<run>/candidates.json`, never a
  job: the find runs by their tool lists (they have no `jf upsert`), the interactive `/jf-find-jobs` by the instruction in
  `.agents/skills/jf-find-jobs/SKILL.md` (`jf upsert` stays available to interactive sessions). The only mode of
  `jf fetch-ats` those paths use is `--candidates <run>`. The person reviews them on the manager's Find jobs page, one list
  across runs, sorted by score by default.
- One posting is one row: `jf candidates add` folds an item into an undecided row with the same source id, or the same company
  and title from another source, and the row records the source in `also_found` (two ids from one source stay two rows,
  because one title can be several requisitions). `accept` puts every source on the job. `jf candidates merge-duplicates` folds
  rows added before this rule (status `merged`). A row's other addresses (`also_found`) never join the job's `urls`, so they
  seed no Check email.
- Every run ends scored: `/jf-find-jobs` has a score step, and the manager starts a scoring run by itself when an alerts,
  boards or free search leaves unscored results, which uses Claude usage up to that run's budget, holds tracker writes until it
  ends like any other run, and for a search the panel started takes a slot of `JF_EXT_RUNS_PER_DAY` (no slot, no automatic
  scoring; the Score button stays). After an alerts search (and its scoring run, if one started) the manager likewise starts
  one `links` run for the search's LinkedIn results that have no company link, on the same terms (a panel-started search takes
  one more slot, or no run).
- `accept` upserts the job as `scored` with its band when the candidate carries scores (else `found`) and recomputes score and
  band itself from the subscores and the job's own pay check, and copies the row's `apply_url_suggested` onto the new job as a
  suggestion only. `ignore` adds an entry to the ignore list (the file `ignored.yaml` in `tracker/`), which `jf upsert`,
  `jf fetch-ats` and the find runs honour for postings not already tracked, and `jf ignore undo` removes one.
- `suggest-link` stores a found application link only as `apply_url_suggested`. `suggest-links --run <run>` does the same for
  up to 10 `{id, url}` entries of a `links` run's `links.json`, on its target run's rows, with the same checks (https only, not
  LinkedIn, no port or 443, no pay in the address); it is idempotent, and the manager runs it itself when a links run ends.
- `add`, `score` and `suggest-links` print how many items they received and which they refused for their shape, and nothing
  about postings dropped as tracked, ignored or repeated, so a run learns nothing about the tracker.
- Candidate text comes from the web or a mail: it is data, never outbound text and never fact-sheet tracing, and
  `jf candidates add` cleans and caps it (a description at most 20000 characters; at most 100 items a call and 500 a run; a
  run's `candidates.json` at most 6 MB written and 8 MB read).
- The run's scratch files (`posting-<n>.json`, `mail-<n>.txt`, `link.txt`, `links.json`, `request.json`) are gitignored,
  reported by `jf validate` when a crash leaves one, and removed by `jf candidates finish`.
- A find run and a session branch can both change one older run's `candidates.json` (a new source of a posting is recorded on
  the row that has it). On a conflict, take both sides' rows and rerun `uv run jf validate`.

## `/jf-doctor`

The Doctor page's **Check Gmail and Claude**, and a daily check, make Gmail `search_threads` only with the query exactly
`newer_than:1d` and `pageSize` 1 (`includeTrash` only as false; its command makes one search) and read only the command's own
file, so it reads no message, writes nothing in the repository and has no shell, draft or web. It uses your Claude usage,
costs at most $0.50 and 8 turns (`JF_RUN_BUDGET_USD` and `JF_RUN_MAX_TURNS` can only lower them), and saves its result as
`doctor-last.json` in the manager's runs folder, outside the repository.

The daily check exists only in a built server (`NODE_ENV=production`, not `next dev`). Every 15 minutes it starts the run when
the last result or start is more than 24 hours old, no run is active, no tracker write is pending, the runner is available and
the branch is not `main`, `master` or a detached HEAD, saving the start time to `doctor-started.json` first so a restart does
not bill again. `JF_DOCTOR_SCHEDULE=0` or `off` turns it off, and so does any value other than unset, `1` or `on`. A running
Doctor check holds no tracker write back. The Doctor page's free checks bill nothing and never print a token, mail text, bank
value or comp figure.

## Limits shared by the runner

- Up to three tailor runs go at once, each on its own job (`TAILOR_PARALLEL`). A `link` run (**Find application link**, one job)
  goes beside them and beside other link runs, up to four runs in all (`RUN_PARALLEL`). One job never has two of these at once.
  A link press that finds the runner full, or its job busy, is refused (it is never queued); a Generate for a job a link run is
  looking at waits, and does not hold up the entries behind it. Check email, every other find mode and the Doctor run alone.
  Inside a tailor run `jf validate` leaves out the files of a find run that the live manager lists as active; anywhere else it
  still names them.
- A Generate request that cannot start now waits in an in-memory queue of up to 20 (first
  in, first out; a tracker write in flight holds its head back), and the manager keeps up to 30 finished runs until Dismiss.
- The manager's `active.pid` marker is believed only for the process that wrote it (its recorded start time must match; a
  reused pid or a marker with no start time hides nothing).
- Run caps by kind (default dollars and turns): tailor $5 and 40, Check email $3 and 30, Find jobs $4 and 60, Doctor $0.50 and
  8, Draft answer $1 and 12, Plan with Claude $1.50 and 20.
- `JF_RUN_BUDGET_USD` and `JF_RUN_MAX_TURNS` change them: for tailor, Check email and Find jobs they can raise or lower the cap
  (up to $50 and 200 turns; a value that is not a sensible positive number is ignored), and for the Doctor, Draft answer and
  Plan with Claude they can only lower it (these start by themselves or up to a daily count from the panel).
- One press of an alerts search can start up to two more runs on the same $4 and 60-turn terms: a scoring run and a `links` run.
