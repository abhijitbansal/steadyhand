# Local manager and Chrome extension: the contracts

Read this before you change `local/`, `extension/`, `jf local-data`, `jf fill-plan` or anything that serves or types a bank
value. `AGENTS.md` keeps the short rules; this file holds the per-route detail. Every rule here still binds you.
Operating notes for the manager are in `docs/local/README.md`, and for the panel in `extension/README.md`.

## Starting and stopping the manager

- `uv run jf init <dir>` scaffolds the fictional example workspace.
- `uv run jf local` runs the local manager on 127.0.0.1 and prints the extension pairing token. `JF_ROOT=<dir>` points it at a
  workspace. When the workspace's own checkout is on main, master or a detached HEAD it first runs a read-only
  `git fetch origin` and switches to a new `jobs/<yyyy-mm-dd>-local` branch, from `origin/main` when the working tree is
  clean and otherwise from local HEAD with a warning. It never commits, pushes or opens a PR. `--no-branch` skips this.
- `uv run jf local --agent` is the only form an agent may run. It prints neither the token nor the sign-in link, opens the
  browser itself, and refuses `--no-open` and `--ui-token` (`tests/test_local_launcher.py` pins that).
- `uv run jf local --agent --stop` stops the manager on that port once the user has chosen it (`/jf-local` asks: use the
  running one or stop it). It stops only the one listener that proves the health id its launcher recorded, refuses while a
  headless run of that server is active (a tracker write in progress is not detected), and prints neither link nor token.
- `uv run jf local-data` prints owner data as JSON for the local UI with comp masked (exit 2 on any problem).
- `uv run jf fill-plan --fields F [--ats V]` returns fill / copy / suggest / manual per form field and never contains an
  answer value for copy-only fields.
- Tests: `(cd extension && npm test)` and `(cd local && npm run typecheck && npm test && npm run build)`.

## `jf local-data`, the one bulk reader

`jf local-data` is the only bulk reader of owner data for the local UI pages. Its `search_scope` carries only the comp-free
`profile/search-criteria.public.md`, never `profile/search-criteria.md`, and the company list from `research/companies.yaml`,
text masked. It masks comp and withheld-policy values: `comp_flag`, `base_*`, salary rows, and `always-ask` and `never-fill`
bank values. Fill-policy answers such as name, email and phone can appear in recorded `fields` rows because they are what was
submitted. A literal in a recorded body or field is masked, not fatal; so is one in a history note, a candidate's text or
posted pay, or an ignore-list entry, where money in a note or candidate text becomes `[amount]` and posted pay keeps its
amounts but never the comp figure or a bank literal. A candidate's description never enters it. `fields.yaml` is never served.

## Routes that may carry a bank value

Four routes may carry a bank value. Nothing else (no page, no `local-data`, no file route) may, no route returns the bank in
bulk, and nothing may add another bulk reader.

- `/api/ext/fillplan` (pair-gated): only an exact `fill`-policy match, which the extension types on click.
- `/api/ext/value` (pair-gated): one answer for the key it is given. That only copy-only entries get a Copy button is
  enforced upstream, by `fill-plan`, not by this route.
- `/api/ext/form-plan-values` (pair-gated, `confirm: true`, through the upload gate): the executable rows of one `ready`
  Claude form plan, which `jf form-plan resolve` builds. It reads each value itself from a non-comp `fill` entry and never one
  that holds the comp figure. It carries one value per planned field, at most 150 fields, text fields included. A select or
  radio row carries the value beside its chosen option: `fill.js` tries the option first and then the value, so when the
  chosen option is not offered it may pick the option whose text equals the banked value. The key is any non-comp
  `fill`-policy entry the run chose for that field, not an exact label match as `/api/ext/fillplan` has. The 30-row cap below
  is `values.json`'s only and is not this route's cap. Each row is shown in the panel before the one Fill press, except that
  a type-ahead's proposed wordings are typed too and are not shown. A copy-only entry, the comp entry and a value holding the
  comp figure are never in it. **This is a partial bound:** a forged form plus a steered run can receive every non-comp
  `fill` value in one approved press, as `/api/ext/fillplan` already can for labels that match exactly; it is kept as built,
  with no code cap, and `docs/local/form-plan-run.md` lists it among the residuals.
- `POST /api/bank/value` (UI session, for the manager's own `/bank` page): `no-store` on every answer, one key per request,
  every answer except the `comp: true` entry, which is also never shown or edited on the page (`jf bank set` and
  `jf bank remove` refuse it). The page holds a shown value only until Hide, a save or leaving it.

What the plan run itself sees of the bank: a value only per field and only for option fields, in `values.json` from
`jf form-plan values`. A field with options gets one only after `jf`'s own option match failed (a match gives the option text and
no value). On the confirmed Plan press the panel opens each react-select or typeahead once, reads its options and closes it, holding any submit meanwhile and naming an answer the page changed by itself, so it
counts as a field with options; one whose list cannot be read gets the value, and the run proposes up to five wordings
(`combo.js` still commits only a live option of exactly that text). A text field never gets one. At most 30 rows a
plan, and a field keeps its first key for good. `hint.json`, which `jf form-plan request` writes from `jf`'s own exact label
matches, also tells the run the chosen option text and key of every field with options that exact plan fills, with no cap, so the
30-row cap bounds `values.json` only and not what the run learns.

Other bank routes and rules:

- The panel's Answers tab lists the bank through the pair-gated `POST /api/ext/bank` (body `{}`): key, question, labels,
  policy and whether a value is stored, never a value, and the `comp: true` entry left out. Its Copy button fetches one value
  at a time through `/api/ext/value` for any non-comp entry, puts it on the clipboard and drops it, and the panel keeps no
  value in its state.
- The bank listing carries key, question and labels as written. Key, question and labels are exempt from the withheld-literal
  scan; the comp and money scans still apply.
- The comp figure cannot live in any non-comp entry: `jf bank` refuses it, and an entry found holding it is treated as comp,
  with no value shown. The comp value must be plain digits with no leading zero.
- `POST /api/ext/bank-add {label, value, confirm: true}` is the one pair-gated route that writes the bank from the panel (the
  Review step's **Save to bank** under a question no entry matches). It adds one `fill` entry through `jf bank add` (key
  `panel-<words of the label>` made by the manager, never by the panel; the label as its question and its one plain label
  text). It refuses before `jf` is asked a pay question, a sensitive identifier, or an answer that stays the applicant's
  (consents, attestations, terms, legal agreements, criminal history and background checks, self-identification, SMS opt-ins,
  signatures; `local/lib/bank-add-labels.ts`, a best-effort word list, not a guarantee, at least as wide as the panel's own
  check in `extension/src/bank-save-actions.js`; both fold labels as `jf` matches them, which also skips an ambiguous match;
  both are tested against one table, `tests/fixtures/bank-add-labels.json`). It keeps `jf bank add`'s refusal of a value equal
  to the comp figure, takes one slot of `JF_EXT_BANK_ADDS_PER_DAY` (default 30, at most 200, 0 or a bad value turns it off;
  ledger `ext-bank-adds.log`, given back when nothing was stored) and answers `{ok, key}` or a fixed sentence, never the value
  or a `jf` line.
- `POST /api/ext/file-path` is the only route that returns a filesystem path: the absolute path of one resume or cover letter
  file of one job (`<file stem>-Resume-*.pdf`, `<file stem>-Cover-Letter-*.{pdf,txt}`), only through the upload gate (a
  `tailored` job, clear readiness, a live case-study link when the site is on, a plain file), which the panel puts on the
  clipboard (Copy path) and never renders.
- `POST /api/ext/reveal` and the UI-session `POST /api/reveal` (Show in Finder) resolve the same two file patterns inside
  `tracker/jobs/<job>/` (the job's own materials, no symbolic link) and run `open -R <path>` through `execFile` with no shell,
  macOS only. They answer no path.

## The extension pairing token

The pairing token appears only in `jf local`'s own output and on the authenticated `/pair` card.

- `jf local --agent` prints neither the token nor the sign-in link. Nothing forces the flag. Project denies cover the file
  `<config>/jf-local/pair-token` wherever the config folder is: the Read tool, the usual Bash readers (anchored on the
  `jf-local` folder name, plus any command that ends on the bare file name), and edits of it
  (`tests/test_project_settings.py` pins them). They
  are a best-effort backstop like every deny: a Python or Node subprocess or an odd spelling is not covered. An agent that
  does not pass `--agent`, or reads that file another way, is stopped only by the rule in `AGENTS.md`. A holder of the token can read answers through the pair-gated routes above, one key at a time, and can
  start runs up to the daily caps below.
- `/pair` is hidden in the rendered page until Show. The page payload carries the token, to the same session that can press
  Show. The card component and the `PairButton` inside its subtree are the only components that carry it, and `PairButton`
  keeps it in its click handler, never in what it renders. `/pair` is sent `no-store`.
- On a press of **Pair the extension**, the token travels once, in one `chrome.runtime.sendMessage` to the pinned extension id.
  The extension accepts that message only from the exact `/pair` page of the local server address the message names
  (`http://127.0.0.1:<port>`, and the sender's origin must equal it). It then waits in the extension's
  `chrome.storage.session` (memory only) for at most 10 minutes (the last message wins, and a second one from the same origin
  within 5 seconds is refused) until the person presses Pair in the panel, which pings the manager with it before saving
  anything, or Not now, which drops it.
- No other page, JSON route, `jf local-data`, log or error message returns it. The hosted site never gains a pairing route, a
  pairing-token string or `/api/ext/*` (`tests/test_hosted_no_pairing.py`).

## What the extension may and may not do

The extension never submits an application, and never fills checkboxes, consents, comp or preauthorised-only answers (copy-only).

**Presses.** `extension/src/press.js` is the only code that presses anything on the page. It presses an enabled, visible answer of the planned
field (a radio, a button of its Yes / No group, an option in its own open list) or the dropdown that lists them, after checking that
the field still asks the planned question. It refuses, whatever the plan says: everything on LinkedIn; anything inside a link; a submit, reset or
image button, and a `<button>` with no type inside a form; a checkbox; text that says submit, apply, next or review. While a fill runs,
any submit event of the page is cancelled and the panel says so; a page that sends its form by script with no submit event is not caught
by that, which is why the refusals come first. `extension/test/press.test.js` tests each refusal and `extension/test/safety.test.js`
pins every press to that file.

**Dropdowns.** A react-select or typeahead dropdown with an exact `fill` match is filled on Fill, Overwrite or Fill and attach
by `extension/src/combo.js`. It opens the list and presses the option whose text equals one of the plan's `option_texts` (from
`jf fill-plan`: the entry's `ats_options` texts, then its value) exactly, never a nearest or substring match (`fillplan.choose` also takes only an exact option for a dropdown; a plain select may still take the nearest); a dial code after a country
("United States +1") is not part of the name. When the open list does not show it, each text is typed into the dropdown's own text box, for a
list that loads or filters as you type. Then the committed value is read back. A list that takes several answers gets one while it is
empty. The only key it sends is Escape, to close a list. Lever's "Current location" keeps only a place picked from its own unmarked list, so the
panel reports it as not kept and the applicant picks it.

**What is left alone.** An option inside the label of another control is not pressed, because the browser would press that control too. A list is
used only for the dropdown that opened it. When a dropdown shows text in its own block that is not its question, help, error or placeholder, keeps a
value in a hidden box, or one button of a Yes / No group stands out in a way the script does not know, the field is left as it is and listed for the
applicant ("it may already hold an answer"). The option's words and the question are compared with the plan again just before the click. A page that tried to send the form is not pressed again by the automatic second try. Only one fill runs
on a page at a time, and submits stay held for a second after the last press or write.

**Questions.** A field takes the nearest question before it in the smallest block that holds no other field. A `<label>` around the field wins over
anything farther out, a label that names another control is never borrowed, and plain text is believed over a class that names a section. Every
other name of the field (group names, `aria-label`, the texts just before it) goes into its `context`, because a pay, consent or self-identification
question may be called "Amount" or "Choose one": the checks read the label and the context. A label that says nothing by itself ("Amount", "Min",
"Choose one") also takes the field before it in the same block, any sentence before it, and a heading outside the form. A field with a name of its own
("Email") takes none of these, so the job ad above the form does not count for it. Consent
and gender words that stand only in the answers of a bare label count too, and an answer that is itself a consent ("I agree") is never pressed. In the record, a
field with a pay word in another of its own names gets "(pay)" after its label, so its value is withheld like any pay answer. Under a heading or help
text that names pay, a bare label is withheld whatever it holds, and a field with a name of its own only when its value looks like a sum. `extension/src/question.js` and `jobfinder/forms.py` must agree:
`tests/fixtures/forms/question_traps.html` holds both to the same answers.

**Uploads.** It uploads files only on the applicant's "Fill and attach" or "Fill with plan" click, only the job's resume PDF
and cover letter from its folder, only when the job is `tailored`, its readiness is clear and, when the site is on, its
case-study link is live. With `site_url: null` in `profile/owner.yaml` the site is off, there is no link, and the link
condition is skipped: `tailored` and clear readiness still apply. `jf local-data` carries that as `site_on`, separate from its
`site_url`, which is also null when the site is on and no company link is active, and that state still refuses. With the site
off `jf local-data` sends `link_token: null` for every job, so a link left over from before is no link, and `/api/ext/jobs`
carries `site_on` and `link_live: null` and the panel's Documents step shows no link row, no stand-in hint and no Check again,
which the manager answers with "the case-study site is off". `/api/ext/jobs` names the contacts saved in the tracker at a
`tailored` job's company (`contacts`, names only: the panel shows them before an Apply run starts). It never uploads on LinkedIn: Fill, Overwrite, Fill and attach and
Add this page as a job all refuse there, and the page scripts check the host themselves. On the first Fill and attach that puts
a file on a page matched to the job by one of its posting addresses or its ATS job id, it also asks the manager to save that
page's address as the job's application link (origin `extension`); the manager keeps a link that is already set, and the panel
saves nothing on LinkedIn.

**Records.** It records a submission only after the applicant confirms it: the Mark applied press, or one tap on the "Looks
submitted" banner the panel shows when it sees a confirmation page on the tab Fill and attach ran on. Detection alone never
records, and the tap records the saved pre-submit read-back without `[withheld]` pay or copy-only answers. `[redacted]`
replaces SSN, date of birth and similar identifiers in the record.

**Tailor and approve.** The panel may start a tailor run (Generate) and run Approve documents, only on a click it confirmed
inside the panel, through four pair-gated routes (`/api/ext/run`, `run-status`, `run-cancel`, `approve`) that reuse the
manager's runner, gates and per-run budget. They take only a `pursue` job, or a `scored` one that the runner moves to `pursue`
first; the manager's own Generate and batch picker may also redraft a `tailored` job that is not applied, and these routes
refuse one. `/api/ext/approve` still needs `pursue`. They refuse without `confirm: true` (a protocol guard the panel sends
after its own two-step confirmation, not proof of a click: the real gate is the panel's UI state, and anyone holding the pair
token can start runs up to the daily cap). They cap the runs they start at 8 a day (`JF_EXT_RUNS_PER_DAY`; 0 turns them off, a
bad value turns them off, at most 100; the slot is reserved before the run starts, so an unusable counter means no run), mark
them `via: extension` and return the structured status only (no log text, no jf line, no steps). A tailor run it starts waits
in the manager's queue when three tailor runs are already going (the panel reads a queued run as running) and takes its one
slot as it is asked. Its Cancel stops, or takes out of the queue, the current tailor run of that job, whoever started it, or
the current find run (alerts, boards or free mode) of the run id it names; a scoring, link or links run belongs to the manager.

**Searches and results.** The panel also starts searches and decides their results, on the same terms, through four more
pair-gated routes:

- `/api/ext/find-run`: `confirm: true`; alerts, boards or free mode only; `via: extension`; it takes a slot of the same
  `JF_EXT_RUNS_PER_DAY` count as a tailor run and uses the manager's runner, gates and per-run budget.
- `/api/ext/candidates`: the undecided results, text masked as `jf local-data` masks it, never a description.
- `/api/ext/candidate-decide`: `confirm: true`; Add or Ignore through `jf candidates accept|ignore`.
- `/api/ext/page-candidate` (Add this page as a job): `confirm: true`; no run and nothing billed. The title, company, address
  and page text read on the applicant's click are stored by `jf` as one candidate for review, the text capped and cleaned and
  never on a command line. A LinkedIn address is refused with a 422. At most 50 a day (`JF_EXT_PAGES_PER_DAY`, where 0 turns
  it off, a bad value turns it off and the most is 500), counted in its own ledger before the add and given back if nothing
  was stored.

The packaged help page (`extension/src/help.html`, opened from the panel in a full tab) makes no network call. The panel never
starts Check email.

**Frames.** The panel also finds an application form that lives in a cross-origin iframe. On the applicant's click (Fill and
attach, Scan page and plan, Mark applied) it lists the page's visible `https` iframes of at least 300 by 300 pixels that are
not on LinkedIn. It asks Chrome for the origin of one whose host is on `EMBEDDED_ATS_HOSTS` (`jobfinder/platforms.py`,
mirrored in `extension/src/ats-hosts.js` and pinned by `extension/test/safety.test.js`), and for any other large frame only
after the applicant presses Allow <host>. There is no `webNavigation` permission (the page files are injected with
`allFrames`, and Chrome skips a frame that was not granted). LinkedIn is refused per frame by each frame's own address. The
automatic rescan on return to a tab never asks. The job match and the saved application link stay on the posting's address,
and the submission watch keeps the frame's id and origin and reads its text only where that origin was granted (detection
alone still never records).

**Other panel actions.** Open in manager opens its tab with `chrome.tabs.create`, so the manager's `SameSite=Strict` sign-in
cookie is sent. The Documents step's Download saves a resume or cover letter file under its own name with `chrome.downloads`
(the `downloads` permission, for that single call) through the upload gate, never `purpose=view`.

**Draft answer.** It runs through three more pair-gated routes:

- `/api/ext/answer`: `confirm: true`; one slot of `JF_EXT_ANSWERS_PER_DAY` (default 20, at most 100, where 0 or a bad value
  turns it off), counted apart from `JF_EXT_RUNS_PER_DAY` in its own ledger `ext-answers.log`, the slot reserved before the
  run starts and given back if it never runs; marked `via: extension`; the manager's answer lane, budget $1.
- `/api/ext/answer-status` and `/api/ext/answer-check`: the applicant's edit is written by `jf answer-edit` and checked again
  before Copy or Put in field.

They return the structured status only (no log text, no path, and no text of a draft held for the comp figure), and the
manager's own page reaches the same service through `POST /api/answer`, `/api/answer/status` and `/api/answer/check` (UI
session and CSRF, no daily limit). It is asked in two clicks and typed into a field only by Put in field, on the applicant's
press, into that one text box or text area, after the manager's check passed and the text was not edited since; never a
checkbox, never on LinkedIn. Draft answer is not offered on LinkedIn, for a pay or sensitive label (SSN, date of birth and
similar) or for a field whose maxlength is under 100. A draft put in is recorded as `source: generated`, `guarded: true` only
when the manager's last answer said `own: false` and the text put in is exactly that answer's text, else `source: user`. Every
`/api/ext/answer-check` takes one slot of its own ledger `ext-answer-checks.log` (`JF_EXT_ANSWER_CHECKS_PER_DAY`, default 60,
at most 500, 0 or a bad value turns panel checks off), reserved before `jf` runs and never given back. A question the mask
withholds whole still uses a draft slot. A full day answers 429.

**Plan with Claude.** It is not offered on LinkedIn, and a job that is not `tailored` gets only a sentence to approve documents
first. It is asked in two clicks (the panel reads the form with no write, then asks to confirm) and runs through five more
pair-gated routes that return the structured status only (no log text, no path):

- `/api/ext/form-plan`: `confirm: true`; a LinkedIn address is a 422; the whole upload gate is checked **before** the slot. One
  slot of `JF_EXT_FORM_PLANS_PER_DAY` (default 20, at most 100, 0 or a bad value turns it off), in its own ledger
  `ext-form-plans.log`, reserved before `jf form-plan request` and given back if the plan never starts (a refusal for no free
  plan number is one: `jf` makes it before any masking, so it says nothing about the form). The slot is kept when `jf` refuses
  the form whole because a label or id is withheld, and kept when a plan still waiting is cancelled (a refund would make a
  cancel a free probe for the figure; its folder, and only its folder, is cleared with `jf form-plan clear <job> <n>`). One
  plan per job at a time. A refused start answers with a fixed sentence, never `jf`'s stderr.
- `/api/ext/form-plan-status`.
- `/api/ext/form-plan-edit`: `confirm: true`; every answer or draft edit takes one slot of `JF_EXT_ANSWER_CHECKS_PER_DAY`,
  reserved before `jf` runs and never given back, an approval or a conflict choice none.
- `/api/ext/form-plan-values`: see the bank-values section above.
- `/api/ext/form-plan-cancel`: it stops a waiting or running plan. A job that leaves `tailored` through the manager or the
  panel (a status change, a dismissal with a status change or a recorded application, or a Check email run's status change,
  stopped when that run ends, not at the move) has its waiting or running plan stopped the same way once `jf` has written the
  move; a refused move leaves the plan alone.

A draft in a plan is put in only when the applicant ticked Use this answer; an edit that changes a draft's text clears that
draft's approval, so the applicant ticks it again for the new words.

**Apply with Claude.** Six more pair-gated routes that return structured status only (no value, no path, no log text), and one
route of the manager's own; `docs/local/apply-run.md` has the bodies and refusals:

- `/api/ext/apply-run`: `confirm: true`; a LinkedIn link is a 422; the whole upload gate, files included, is checked **before**
  the slot. One slot of `JF_EXT_APPLIES_PER_DAY` (default 10, at most 50, 0 or a bad value turns it off), in its own ledger
  `ext-applies.log`, given back when nothing started. One application at a time.
- `/api/ext/apply-run-status`, `-scan`, `-answer`, `-state` and `-cancel`: about the one run that is there, by its job and
  number. A scanned page must be on the run's own host, and one that shows the pay figure ends the run. Each typed answer takes
  one slot of `JF_EXT_ANSWER_CHECKS_PER_DAY`, never given back. No route ends a run as submitted or presses anything.
- `/api/apply-run` (UI session and CSRF): progress and Stop. It takes no answer and shows no question.
- A saved legal answer is selected by the panel, never by the run, and only after the applicant presses Confirm under that
  form's exact wording (`pressConfirmed` in `page.js`, through `press.js`).
- The job page's own button sends the extension the job id (`jf-apply-run`); that starts nothing, the panel's Start does.
- The record comes from what the page showed at each look (`apply-run-record.js`), and the run's state files, which hold the
  answers given in the panel, are removed when the job leaves `tailored`.

**Fill with plan** is one press on the applicant's click. It attaches first through the same path and upload gate as Fill and
attach (then waits and rescans as that does), then types, picks and puts in only the rows of the manager's checked plan through
the existing fill and combo code. A planned field, for an answer or a file slot alike, is found again on the fresh scan by its
widget and folded label, never by its id (ids are renumbered by every scan); one whose pair is missing, or occurs more than
once in the plan or on the page, is refused as stale and nothing is typed or attached there. It never fills a checkbox,
consent, comp or copy-only answer and never runs on LinkedIn. The first attach on a page matched to the job saves the
application link as Fill and attach does. The panel holds the executable plan, which carries bank values, in one local
variable for the length of one Fill, keeping only the words of the report (the pre-submit read-back snapshot stays in session
storage until Mark applied, as after Fill and attach). Before it is saved, Fill with plan asks `/api/ext/fillplan` once on its
fresh scan and withholds every field that exact `jf fill-plan` marks copy-only, whatever Claude planned for it, and keeps no
snapshot and starts no watch when that call fails. A scanned `maxLength` above 4000 is sent as 4000. A plan's answer to a
question is stored by `jf form-plan edit` on a press, and its **Save to bank** goes through `/api/ext/bank-add` with all its
refusals. Mark applied after a planned Fill records an unchanged draft as `source: generated`, `guarded: true`, an answer to a
question, an edited draft or any value the applicant changed as `source: user`, and a bank row that reads back as planned as
`source: bank` with its `canonical_key`, even where Claude chose the option.

**Record without field values.** For a thank-you page with no readable field (and, when a pre-submit snapshot was kept, Mark
applied also offers Record the saved answers, which records that snapshot as the banner tap does, through the same
confirmation box), the panel sends the job's one resume PDF, an optional cover file, the method and up to 20 answers the
applicant typed as `source: user`, `read_back: false` rows with `save_link: false`. It leaves out any pay answer and sends
`[redacted]` for a sensitive label, through `/api/ext/record` and the same confirmation box.

## Manager pages and routes worth knowing

- **Pursuing section** (`site/components/mc/Pursuing.tsx`, so the local dashboard and the hosted `/mc` both show it): cards for
  `pursue` and `tailored` jobs with no `applied_on` (one that has `applied_on` set shows as an Applied card, not here), under
  the chips **All**, **Needs documents** (`pursue`) and **Docs ready** (`tailored`). The local dashboard adds **Draft ready** (a
  `pursue` job whose draft files are all there and that is not being drafted again), ordered between the two; the hosted page
  cannot know that, so it shows no such chip. Overdue and due reminders come before every stage. Pipeline holds `found` and `scored` only.
  Only the local dashboard can say **Drafting documents** (the ids of jobs with a tailor run running or queued arrive as a
  prop); the hosted page shows status, score, dates and next action alone, and the export is unchanged. The interactive
  `/jf-tailor` moves a `scored` job the same way (`uv run jf set-status <job> pursue --note "auto: documents started"`, door
  `cli`).
- **Commit and push** (the `/commit` page, reached from the git chip in the manager's header): see "Git" in
  `docs/reference/tooling.md`.
- **Record application** form: see "Apply support" in `docs/reference/tooling.md`; the steps are "Application record" in `AGENTS.md`.
- **Validate and recheck jobs** (Dashboard and job page, `POST /api/validate`, UI session): see `jf revalidate` in
  `docs/reference/tooling.md`.
- `/api/file` (UI session) and `purpose=view` serve job files ungated by design, so the upload gate is a protocol guard for
  the panel, not a boundary against a paired client.
