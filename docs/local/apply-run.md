# The apply run

Claude fills one application form in Chrome while the applicant watches in the extension's panel. It starts one headless `claude -p` run of `/jf-apply-headless <job> <n>` through the manager's runner (`local/lib/runner.ts`). Where a rule is the same for every kind, see "Documents and headless runs" in `docs/local/README.md`; it is not repeated here.

## What holds the run

It fills one application form in Chrome, asks the applicant in the panel and stops before Submit. `POST /api/run` refuses the kind.
Its limits are `local/lib/runner-config-apply.ts` (the outer one) and two hooks on every browser call, and a run whose settings
files miss either hook entry, or wire one that lets a crash pass, is refused before anything is made (`checkRunnerApplyHooks`).

- It is the only kind with `--chrome` and with the Claude extension's tools: ten of them by name, and every other tool of that
  extension denied by name. The other six kinds keep the deny on the whole server, and `--chrome` stays a flag they never get.
- `scripts/hooks/runner_apply_guard.py` allows a browser call only while the run's state says Claude may act, in the one tab the
  run opened, on the form's own site; `scripts/hooks/apply_guard.py` (wired by the project settings) judges the words of a click.
- A call is judged once, when it begins, and the panel opens the page five seconds after a pause, so no call may take long: a batch has at most eight calls, fills before it looks, and holds at
  most three looks, no wait and no `find`; a wait takes at most 3 seconds, a typed text 300 characters, a single call 20 key presses. The form is opened only until its first page was sorted, and a page that was just opened is looked at only after the
  panel has sorted it or 15 seconds have gone by (the panel takes back a page that opens with a pay answer on it).
- It runs only `uv run jf apply-run form|ask|wait <job> <n>`. `form` prints `OPEN <address>` until the run has opened its tab,
  which is the only way the run learns the address. The hook notes the tab the form is opened in, and until the first page is sorted Claude may look at that tab only; the manager's own `jf apply-run` commands are denied by name.
- It reads its command file, five form skills, the job's `jd.md`, its run folder `tracker/jobs/<job>/apply-runs/<n>/` and the one or
  two released files it uploads. It writes only `ask-1.json` to `ask-20.json` there. It never reads the fact sheet, the answer bank or
  the state file, and it is given a value only for a question `jf` sorted as `fill`: never pay, never a legal answer. What the applicant confirmed or typed on a page that Claude works on later, it can see there; a pay answer keeps it out.
- Its system prompt also carries the consent, LinkedIn, password and upload rules of `AGENTS.md`, word for word.
- It has no web and no Gmail, costs at most $5 and 120 turns (`JF_RUN_BUDGET_USD` and `JF_RUN_MAX_TURNS` can only lower them) and ends
  after 90 minutes. Both Bash limits of its environment are ten minutes, because one wait for the applicant is nine.
- The steps shown for it say "Working on the form" for every browser call and never what the call held.

## Its life

One application at a time, with no waiting list (`local/lib/runner-apply.ts`). Like an answer or a form-plan run it is in no run list, busy message or write gate; unlike them it has a status and a Stop.

- **A start** is refused while another apply run is there, while that job's documents are being drafted, and while a tracker change is being saved. While it is active, Generate and Approve of that job are refused. Every check comes before `jf apply-run new` gives it a number; a start that fails after that clears the number again.
- **Status** (`applyRunStatus`): `starting`, `working`, `waiting` (a question or a page turn is open), `paused` (the applicant has the page) or `ended`, with a fixed reason word. A run that is being stopped stays `working` with its reason, because `paused` means the page is the applicant's. `ended` comes only when nothing of its process group is left.
- **The hold report** (`noteHold`): the panel says which scan it holds the page for. A good report is written to the `.hold` file, which names that scan; the hook acts on it for seven seconds and only for the questions as they are sorted now. Any other report removes the file at once.
- **Stop** (`stopApplyRun`): the hold report goes, the state file says `ended`, then the process group is stopped. When `jf` cannot write the state, the group is stopped all the same.
- **It is stopped by itself** when the page was not held for two minutes while Claude was at work and nothing was asked, when the applicant did not come back in 60 minutes of waiting, after 90 minutes in all, when the job leaves `tailored`, when a question it wrote held the pay figure (`pay-asked`), and when one page changed its questions more than 30 times or the run's pages held more than 200 different sums outside the masked amounts, years not counted (`page-changes`). A question may wait with the panel closed.
- **A manager that goes down** takes the run with it. One that was killed hard leaves the process behind: the next manager stops it before it says that no run is active, and only when the pid file names it as an apply run with the same start time.

## Its routes

Six pair-gated routes for the panel and one for the manager's page (`local/lib/ext-apply-run.ts`, bodies in `apply-run-input.ts`). An answer is built from named keys: labels, kinds, states and, for a saved answer Claude fills, its marks (32-bit numbers the panel compares; a short answer could be guessed from one), never a saved value, a path or log text.

| Route | Body | What it does |
|---|---|---|
| `/api/ext/apply-run` | `{job, confirm: true}` | Starts the run: `{job, n}` |
| `/api/ext/apply-run-status` | `{}` | `run`: its state, reason, and `form` (page, scan, tab, open question, rows, file slots). `null` only when it is sure that none is active |
| `/api/ext/apply-run-scan` | `{job, n, page, url, ats, fields, slots}` | Has `jf` sort a page; `url` is the address of the run's tab. Answers with the run |
| `/api/ext/apply-run-answer` | `{job, n, k, answers}` | The answers to question file `k`, each `{id}` with `text`, `option` or `skip: true`. Answers with the run |
| `/api/ext/apply-run-state` | `{job, n, state?, tab?, hold?}` | `working` or `paused` (with the run's tab), and the hold report: a scan's name, or `null`. `held` says whether it counts |
| `/api/ext/apply-run-cancel` | `{job, n, reason?}` | Stop: `stopped`, `finished`, `tab-closed` or `pay-shown` |
| `/api/apply-run` | GET, or `{job, stop: true}` | Progress (page, questions, how many wait in the panel, steps) and Stop, also while it is starting |

- **A start** checks, before it costs anything: the job's application link (not LinkedIn's, and https), that no other run is there, the upload gate, and the files themselves. Only then it takes its slot of the day.
- **The addresses it may open** are the application form and, on Workday, the entry page for filling by hand that is made from it.
- **Another site**: a scanned page must be https and on the very host the run was given. A link that redirects to another host cannot be filled by a run; save the address it ends at.
- **The pay figure**: a page with an answer in a pay field, and a later page that shows what was typed there, stay the applicant's: Claude is paused and goes on by itself with the next page. The panel looks for both at every look, also while Claude has the page, in every frame it may read, in boxes nobody can change and in text that is folded away (`extension/src/apply-run-pay.js`: digests only, kept for that job while the panel is open). A turned page without questions ends the run as `finished` when it says the application was sent or has a button that only submits it; any other one is waited out, until the applicant presses I'm done twice. A page the manager refuses to sort is opened again with the reason, and is tried again only on I'm done. The manager's own check, for the saved figure in a question or an option, ends the run (`pay-shown`), and a hit costs a start. A miss costs nothing, which is why a page that keeps changing its questions ends the run too. A question of Claude's that holds the figure ends the run, and every other refused question gets one and the same sentence, so Claude cannot look for it. A typed answer that holds it makes the question the applicant's own, which the status shows; each typed text therefore takes one answer check of the day.

## The job page's button

**Apply with Claude** on the job page (`local/components/ApplyRunStatus.tsx`) sends the extension the job id and nothing else. The job then waits in the panel of that Chrome window, for at most 10 minutes, until the applicant presses **Start** there: Chrome gives access to a site only on a press in the panel. If Chrome does not open the panel, the toolbar icon shows "!". The button is off, with its reason, while the documents are not approved, without an https link to the company's own form, and while Claude fills another application. During a run the page shows where it stands, how many questions wait in the panel, the last steps and **Stop**.

## Legal answers and the record

- A saved legal answer is never given to the run. The panel selects it only after the applicant presses Confirm under that form's exact wording.
- The panel keeps each page's answers, as the page showed them, with their source: `bank` for a question Claude fills from the bank while the page holds that answer (the log says "not your saved answer: check it" when it does not; the panel compares marks that `jf apply-run status` gives for each saved answer, never for pay or a legal one), or a confirmed legal answer, `generated` while the page holds the checked draft word for word, `user` for everything else. Pay (bonus and equity too) and `never-fill` answers are kept as `[withheld]`, also on a page the manager never sorted.
- What the applicant signs in with is not kept, and no page Claude was not given is read under the questions of an earlier one.
- After the run the extension watches the form's tab for the confirmation page. One press records all pages; nothing is recorded by itself. An edit in the last 5 seconds before the applicant submits may be missing from the record.
- The state file of a run holds the answers given in the panel. The manager removes the files of a job when the job leaves `tailored` (recorded, dropped or moved). Until then they stay in the manager's private folder, readable by the applicant's account only.

## Known limits

- The hold does not see into a frame smaller than 300 px, a frame inside a shadow root, or a control that sends the form by script with none of the words it knows ("Save", "OK", another language). `apply_guard.py` still judges the words of Claude's click.
- A pay figure under 100 without a unit (an hourly rate), and one typed in the three seconds before the page is turned, is not recognised on a later page that shows it. Neither is one in words ("four hundred thousand"), in a picture, a placeholder or a closed shadow root, or in a frame of a site the run may not read.
- A pay question is known by its words: English, and the common ones in German, French, Spanish, Italian and Dutch. One in other words is not recognised as pay: press I need the page and keep it until the next page.
- A pay box that the page keeps folded away stops Claude only when it holds a figure typed in this run.
- Not tried on a Workday form. Long runs with a covered panel are not tried either.
- One form can collect every saved answer with the policy `fill`, one per question it asks, without a limit on their number. Never the pay figure or a legal answer.
- A question for pay in words the lists do not know is asked like any other, and what you type there reaches Claude. Skip it and type it on the page after **I need the page**.
- The first tab that opens on the form's site after the start counts as the run's. If you open one yourself in that moment, the run ends.
- What appears on a page between two looks can be seen by Claude for up to three seconds.
- A figure under 1000 on a later page counts as pay only beside a currency or shortly after a word for pay ("Salary: 250"), so that "at most 500 characters" does not keep Claude out.
- A pay answer typed on an earlier page is not recognised on a later one when the panel was closed in between. The manager's own check covers the questions and options of a page, not its other text.
- With the panel open in two windows, both follow the run. Each asks again before it opens the page or reports it as held. When one selects a legal answer, the other can take the pause for a wish for the page and open it: press I'm done to go on.
- A page with a search box or another question beside the posting counts as the form's first page. Claude then does not open the form's own address: press I need the page and press the posting's Apply button.
- The 30 changes and 200 sums limit what a page can try, and do not rule out a lucky guess of the pay figure. A page learns from it only that Claude stopped.
- After the panel was closed and opened, a dropdown option with an amount in it shows as `[amount]` and is not taken: answer it on the page.
