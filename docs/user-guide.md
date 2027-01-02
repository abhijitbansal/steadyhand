# Steadyhand user guide

This guide covers the daily use of the job search workspace through its three doors: the local manager in the browser, the Chrome extension side panel, and the command line (the `jf` CLI plus Claude slash commands).

New here? Start with [getting-started.md](getting-started.md): it takes you from a private copy to a first scored search with `/jf-start`. This guide is the everyday reference after that.

Also as a one-page visual explainer, `docs/user-guide/user-guide.html` (open it in any browser), a narrated video tour of about 100 seconds, `docs/user-guide/steadyhand-tour.mp4`, and two interactive diagrams: `docs/user-guide/tailor-pipeline.html` and `docs/user-guide/site-architecture.html`.

Deeper docs, by path:

- `AGENTS.md`: the rules every agent follows. The authority when this guide and a rule differ.
- `docs/getting-started.md`: the first session, protecting your copy, updates, platforms and cost.
- `docs/privacy.md`: what stays on your machine and what each outside service sees.
- `docs/local/README.md`: the local manager (start, security model, runner containment, troubleshooting).
- `docs/local/form-plan-run.md`, `docs/local/answer-run.md` and `docs/local/apply-run.md`: Plan with Claude, Draft answer and Apply with Claude in depth.
- `extension/README.md`: the Chrome extension (install, pairing, gates, limits).
- `docs/site/runbook.md`: Cloudflare setup, the deploy gate, minting and revoking case-study links.

Billing figures in this guide are the configured limits (caps), not measured spend.

---

## 1. What this is, and the three doors

- A tracker of jobs in `tracker/jobs/<job>/` with a generated `tracker/INDEX.md`. Every write goes through `uv run jf ...`, which validates it.
- Discovery lands **candidates** for you to review. A candidate becomes a job only when you press Add.
- Tailoring drafts a resume and cover letter per job. If you turned on the optional case-study site, it also mints a private case-study link for that company.
- The case-study site is optional and ships switched off (`site_url: null` in `profile/owner.yaml`). When you turn it on, a link points at a small site you host on Cloudflare at your own address (for example `build.example.com`). The link is unique and unguessable, stays valid until you revoke it (it is not one-time), and shows you when it was opened. Section 2 explains the hosting, the links and the one-time Cloudflare setup; everywhere below that mentions a link assumes the site is on.
- Applying is assisted, never automatic. You submit every application yourself.
- Outbound text goes through a leak guard. Every claim traces to `profile/fact-sheet.md`.

Where to read next:

- Section 2, How it works: what each step does (find, score, tailor, apply, record, follow up), the hosted site, case-study links and the Cloudflare setup.
- Sections 3 and 4: one-time setup and the everyday button-by-button workflows.
- Sections 5 to 10: reference, guardrails and troubleshooting.

| Door | What it is | Pick it when |
|---|---|---|
| Local manager | Browser app at `http://127.0.0.1:4827` (`uv run jf local`). Pages: Dashboard, Queue, Find jobs, Contacts, Answer bank, Doctor, Pair, plus a job page and a Commit page. | Daily review, stage changes, reminders, finding jobs, generating and approving documents, the answer bank, drafting an answer to one question, recording an application, committing. The default door. |
| Chrome extension | The Steadyhand side panel (Chrome lists it as "Steadyhand Apply Panel"; paired to the manager). | You are on an application page: match the job, fill, attach, record, look up an answer (Answers tab), draft an answer to a free-text question. Also quick searches and Add this page as a job. |
| CLI and slash commands | `uv run jf ...` in a terminal, and `/jf-status`, `/jf-tailor` and the rest in a Claude Code session. | Scripting, one-off fixes, the interactive versions of find, tailor, apply, outreach and email sweeps. |

Cost rule of thumb:

- Every `jf` command is local and free.
- Only Claude runs bill your Claude usage: the interactive slash commands, and the manager's or panel's headless runs. Section 8 lists them.

---

## 2. How it works

This part explains what each step does, what it reads and writes, where you decide, and what is billed. Task-by-task buttons are in section 4. The rules behind it are in `AGENTS.md`.

Cross-cutting rules:

- You decide at every gate: find (Add or Ignore), score (pursue or skip), tailor (Approve documents), apply (you click Submit), follow-up (you read and send every draft).
- `profile/private-comp.md` is never read by an agent. The salary answer is a `comp: true` bank entry whose value lives only in `<config>/jf-local/private-answers.yaml` (outside the repository; `uv run jf bank privatize-comp` moves it there). It never reaches outbound text, resumes, the export or the guard. Only `jf tailor-finalize` scans drafts for it (`jobfinder/comp_scan.py`).
- Status machine (`jobfinder/model.py`): 14 statuses, grouped into five stages by `jobfinder/stages.py` (table in section 4).
- Billed means Claude usage only: headless `claude -p` runs (tailor $5 and 40 turns, check email $3 and 30, find $4 and 60, plan a form $1.50 and 20, doctor $0.50 and 8, answer $1 and 12, defaults in `local/lib/runner-config.ts`) and interactive Claude sessions. Those figures are caps, not measured spend.
- Free means local: every `uv run jf` command, the Chrome PDF render, the extension fill, and `jf fetch-ats` (public Greenhouse, Lever and Ashby board APIs, `jobfinder/sources/ats.py`).
- Cloudflare: the runbook says the R2 free tier (10 GB, 1M class-A operations a month) is expected to cover this use, and that enabling R2 may ask for a payment method (`docs/site/runbook.md` section 3b). The repo states no plan limits or prices for Workers, D1 or Access, and no Cloudflare cost was measured.

### 2.1 The pipeline at a glance

| Step | Input | What runs | Output | Who decides |
|---|---|---|---|---|
| Find | Comp-free criteria copy (`profile/search-criteria.public.md`), `research/companies.yaml`, Gmail alert mail, the web | `jf fetch-ats` (free) or a headless find run (billed) | Candidates in `tracker/candidates/<run>/candidates.json` | You: Add or Ignore |
| Score | Job folder (`job.md`, `jd.md`), criteria, fact sheet | `/jf-score` (billed session) plus deterministic `jf score` | Score, band, reasons; status `scored` | You: pursue or skip |
| Tailor | Fact sheet, archetype and master resumes, `jd.md`, `job.md` | Headless draft run (billed), then `jf tailor-finalize` (free) | Six draft files (four with the site off), then link (none with the site off), PDF, cover `.txt`; status `tailored` | You: read drafts, press Approve documents |
| Publish | `tracker/links.yaml` and job folder on `main` | Deploy workflow on GitHub Actions | Case-study page and PDF live on Cloudflare | You: merge the PR |
| Apply | Tailored job, answer bank, live link | Extension fill (free) or interactive `/jf-apply` (billed) | Filled form, files attached, nothing submitted | You: click Submit |
| Record | The submitted form | `jf apply-record` | `fields.yaml`, logged message, status `applied` | You: confirm it was submitted |
| Follow up | Gmail, the job's contacts | Headless Check email (billed), `jf followed-up` and friends | Filed messages, Gmail drafts, reminders | You: read, send, set final statuses |

### 2.2 Find

- Every path lands candidates, never a job (`jobfinder/candidates.py`). Nothing is a job until you press Add.
- The manager mints the run first: `uv run jf candidates new-run --mode <alerts|boards|free|score|link|links|page>` prints an id like `<yyyy-mm-dd>-find-<8hex>` and writes `request.json` (`links` and `page` runs are the manager's own).
- Modes:
  - **boards**: `uv run jf fetch-ats --candidates <run>`. No model. Reads Greenhouse, Lever and Ashby APIs and keeps target titles in US or remote locations; a posting that misses either is dropped and counted as `filtered_out`. (Postings handed in through `jf candidates add`, in alerts and free mode, are kept instead and marked `filtered` for review.) Free.
  - **alerts**: Gmail search for LinkedIn alerts (headless: once, page size 20), at most 10 threads read into `mail-<n>.txt`, then `uv run jf linkedin-ids`. Posting addresses are stored without opening them. Billed.
  - **free** (web): web search and fetch (at most 20 pages, https only, never LinkedIn). Pay text is copied verbatim with no judgement. Billed.
  - **score** and **link** helpers: score unscored candidates of a run (at most 100), or find a role's own apply page, which is stored only as a suggested link. Billed.
  - **page**: the extension's Add this page as a job. No run, nothing billed.
  - **LinkedIn browse**: interactive only, read-only, at most 25 detail pages, stops at a login wall or captcha.
- Posting shape: company, title, location, url, source, source_id, plus optional pay text, description, subscores and reason. `jf candidates add` rejects other keys, caps a description at 20000 characters, 100 items a call and 500 a run, and silently drops postings that are tracked, ignored or repeated. It reports counts only.
- Ignore list: `tracker/ignored.yaml`, scope `posting` or `company`, with a reason up to 300 characters. `jf upsert`, `jf fetch-ats` and the find runs honour it for postings not already tracked.
- Review: the manager Find jobs page. **Add** runs `jf candidates accept`: a job at `scored` (band recomputed by `jf` from the subscores and the job's own pay check) when the candidate carries scores, else `found`. **Ignore** runs `jf candidates ignore`.
- Finish: `uv run jf candidates finish <run>` removes scratch files and keeps the candidates. A leftover scratch file fails `jf validate`.
- Containment of headless find runs: exact `jf` commands only, no `upsert`, `update`, `ignore` or `set-status`, no fact sheet, bank or comp read, no git, no LinkedIn. The manager counts results from `candidates.json`, not from the model's last line.
- Nothing searches on a schedule by itself. Run `/jf-find-jobs` or the manager's Find jobs when you want a search. (The only thing that runs by itself is the daily Doctor check, section 4.10.)

### 2.3 Score

- `/jf-score <job|new>` is a single interactive session. It reads `profile/search-criteria.md`, the fact sheet and the job's `job.md` and `jd.md`.
- The pay check starts deterministic: at upsert, `jf` parses the posted base range and sets a flag: `pass`, `review`, `below-floor` or `unknown`. When the flag is `below-floor` or `review`, `/jf-score` has the model re-read `jd.md` for the highest posted base top and correct `base_min`, `base_max` and `comp_flag` with `jf update` before scoring. Your pay floors are optional and are yours to set: you type them in your own terminal window with `uv run jf floors set` (hidden input), and they are stored in your private answers file, never in code, a tracked file or chat. With none set, nothing is screened. `uv run jf floors restamp` recomputes every stored flag after you change them (it prints counts only). The floors are never printed in outbound text.
- The model assigns five subscores in {0, 0.25, 0.5, 0.75, 1}: function, company, title, location, team, plus two or three reason lines.
- `jf score` combines them. Weights: function 25, company 20, title 20, comp 15, location 10, team 10. The comp subscore comes from the flag (pass 1.0, review 0.5, unknown 0.5, below-floor 0).
- Bands: 70 or more is `pursue`, 50 or more is `review`, else `skip`. Location 0 or a `below-floor` flag forces `skip`.
- Output: score, band and reasons in `job.md`, status `scored`.
- You decide pursue or skip (`uv run jf set-status <job> pursue|skip`).
- Billed: the Claude session. Free: every `jf` command in it.

### 2.4 Tailor

Precondition: status `pursue` (a `scored` job is moved to `pursue` by itself when documents start; the manager's **Generate again** also takes a `tailored` job that is not applied). Two doors produce the same files: the interactive `/jf-tailor <job>` (one agent, which also mints the link, renders with `jf render`, sets `tailored` and commits and pushes in the session, using `jf guard` and the real URL instead of the placeholder), and the manager's two buttons, described below. **Generate resume and cover letter** is the headless drafting half. **Approve documents** is the deterministic half with no model.

Diagram: docs/user-guide/tailor-pipeline.html

**Stage A: the drafting run (billed).**

- Inputs, an allowlist of exact files: `profile/fact-sheet.md`, `resume.html` and `claims.md` of each archetype under `profile/resumes/archetypes/`, `resume.html`, `resume.md` and `claims.md` of your master resume folder (`master_resume_dir` in `profile/owner.yaml`), and the job's `jd.md`, `job.md` and six draft files.
- Steps:
  1. Pick an archetype: one of the folders under `profile/resumes/archetypes/`.
  2. Write `link-intro.txt`: two or three humble lines from the fact sheet.
  3. Write `case.yaml`: a `why` (at most 3 sentences and 420 characters) and 3 to 4 fit rows. Each row has a need and evidence (12 words each at most) and a `source` that is a verbatim fact-sheet quote. Digits in evidence must appear in the source. `jf validate` is the gate.
  4. Copy the archetype `resume.html` into the job folder. Reorder, trim and reword only: no new claims or numbers. The header link text is the placeholder `{{CASE_LINK}}`, and a "Why this role" closer is added.
  5. Write `resume.md` (bullets everywhere) and `cover.md` (150 to 200 words, three short paragraphs, placeholder in the sign-off, no pay and no reasons for leaving).
  6. Write `claims.md`: every claim and number mapped to its exact fact-sheet line.
  7. Guard 1: `uv run jf tailor-guard <job>` must print `guard: clean`.
  8. Guard 2: one fresh-context reviewer agent (general-purpose, Opus, report-only) checks fact tracing, verbatim sources, budgets, tone, and any pay or grievance wording, even a figure like "250K". Findings are fixed, then validate and guard rerun.
  9. Record `resume_version=<archetype>` with `jf update`, run `jf validate` and `jf index`, and print `TAILOR_RESULT: ok` or `TAILOR_RESULT: failed <reason>`.
- Files produced, all uncommitted: `resume.html`, `resume.md`, `cover.md`, `claims.md`, `case.yaml`, `link-intro.txt`. No link and no PDF yet.
- With the case-study site off (`site_url: null` in `profile/owner.yaml`) the run is told so in its system prompt: it skips steps 2 and 3, writes no `{{CASE_LINK}}` anywhere and leaves `case.yaml` and `link-intro.txt` unwritten, so four files are produced. With no archetype folder (archetypes are optional) it starts from the master `resume.html` in step 4, whose top section is the `Highlights for {{TARGET_ROLE}}` heading, and skips step 9.
- Containment: Write and Edit only those six files of that one job; Bash only `tailor-guard <job>`, `validate`, `index` and `update <job> --field resume_version=<archetype>`; no link create, render, set-status, git, email or browser. Budget $5, 40 turns, 20 minute timeout. The runner refuses on `main`, `master` or a detached HEAD, queues the run while 3 tailor runs or a find, check-email or doctor run are active, when the workspace is not the repository folder, or when its settings or hook are missing.

**The guards in detail.**

- `jf guard` (outbound text): flags any currency amount not matching a USD value on a fact-sheet line that has no pay term, pay terms (salary, bonus, equity, RSU, OTE and similar), grievance wording, and terms from `profile/confidential-terms.txt`. It is a term and currency check, not fact tracing.
- `jf tailor-guard <job>`: one validated job id, reads the six draft files (a symlink is refused), prints `file: line N: rule` and never an excerpt. It deliberately has no comp scan, because an answer about pay would let a run narrow down the number file by file.
- `html_safety`: `resume.html` may use an allowlist of tags only. No scripts, iframes, embeds, link tags, `url()`, `@import` or odd schemes. Images only as `data:` PNG, JPEG, GIF or WebP.

**Stage B: Approve documents (free, no model).** This runs `uv run jf tailor-finalize <job> --alias "<Company>"`, in this order:

1. Precheck: status `pursue` or `tailored`, all six files present and UTF-8, the placeholder present, the HTML check passes. With the site off only `resume.html`, `resume.md`, `cover.md` and `claims.md` are needed (`case.yaml` and `link-intro.txt` are checked when present), and no placeholder is required.
2. Draft guard with a stand-in URL, plus the comp scan of all six files against the `comp: true` bank value. A hit reports only `compensation value found in <file>`, never the value. A missing or unreadable bank fails closed.
3. Tracker validation (tree, links, cases, dossiers, bank). The job's own missing-PDF error is excused because this run renders it.
4. Exactly one resume PDF allowed.
5. Mint the link if none is active (see 2.6). A rerun reuses the existing token.
6. Replace `{{CASE_LINK}}` with `https://<your site address>/c/<token>` in `resume.html`, `resume.md` and `cover.md`, then run the guard once more; a finding here is printed as a `note:` line, not a failure (the real gate was step 2). With the site off, steps 5 and 6 mint nothing: a leftover `{{CASE_LINK}}` (and a redraft's old link address) is removed with its markup, a listed label (`Case study:`, `Case-study:` or `How this application was put together:`), one separator beside it and a line break that ends the block, any other placement keeps the text around it, loses the link alone and is printed as a `note:` line naming the line to read (so is a lead-in left ending in a colon; only the exact `{{CASE_LINK}}` is removed), and the output has no `link:` line.
7. Render the PDF through the locked-down path: static HTML check, a loopback server on 127.0.0.1 with one random path and a restrictive CSP header, then headless Chrome print-to-PDF. It never uses `file://` and fails closed if Chrome did not fetch the page. Needs Chrome (`JF_CHROME` overrides the path).
8. At most 2 pages. Output `<file stem>-Resume-<Company>.pdf`.
9. Write `<file stem>-Cover-Letter-<Company>.txt`, a copy of `cover.md`.
10. From `pursue`, set `tailored` with next action "review materials, then /jf-apply", `resume_version=<archetype>@<short sha>`, and reindex. It never commits.

If any check fails (steps 1 to 5, a refused render in step 7, or more than 2 pages in step 8), the job does not move. Fix the drafts and press the button again. If Chrome fails during the render, the link is already minted and in the drafts; the job stays `pursue`, and a rerun reuses the token.

**After approval.**

- Commit and push on the session branch, open a PR, wait for the CI checks (`test`, `site`, `local` and `extension`), then you merge (section 4.9). The link goes live only after the merge and the deploy (2.5).
- Gate before any upload: `/c/<token>?preview=1` and `/c/<token>/resume.pdf?preview=1` must both return 200 (the second as `application/pdf`). **Check again** does this.
- Billed: the Generate run, including the reviewer agent. Free: Approve documents and the Chrome render.

### 2.5 The hosted site

The hosted site is optional and ships off. When you turn it on it lives at your own address (`site_url` in `profile/owner.yaml`; this guide uses `build.example.com` as the example). It is a Next.js app on Cloudflare. It exists so a recruiter or hiring manager can open a private page and download a PDF without a login, and so you can see who opened what. The guided setup is `/jf-site-setup`; the reference is `docs/site/runbook.md`. With the site off, nothing here applies: no link is minted and nothing is published.

Diagram: docs/user-guide/site-architecture.html

**Cloudflare products and why each is used.**

| Product | What it does here | Config |
|---|---|---|
| Workers (with static assets) | Runs the Next.js app, built with OpenNext. It is a Worker, not Pages. | Worker `jf-site`, `site/wrangler.jsonc` |
| Custom domain on the Worker | Serves your site address (here `build.example.com`); the deploy creates the `build` DNS record. You add one `routes` entry for it in `site/wrangler.jsonc` (the template ships none). | `workers_dev` and `preview_urls` are off, so there is no workers.dev door around Access |
| D1 (SQLite) | Links, dossiers (why, resume Highlights, fit rows, timeline, resume and cover text) and the open and download log. | Database `jf-site`, binding `DB`, migrations in `site/migrations/` |
| R2 (object storage) | One resume PDF per active link, key = `sha256(token)`. The raw token is never in the bucket. | Bucket `jf-site-docs`, binding `DOCS` |
| Access (Zero Trust) | Keeps everything private except `/c/*`, static assets and the favicon. `/mc` is owner-only. | Three apps on the host: `jf-site`, `jf-case`, `jf-static` |
| DNS | If your domain's DNS is not on Cloudflare yet, you move it there (Free plan) so the Worker can own the `build` hostname. Records that must stay as they are (for example a web host that renews its own certificate) are set to DNS only; mail records are copied unchanged. Skip this for a domain already on Cloudflare. | Runbook section 2 |

Not used: Pages, KV, Queues, Durable Objects.

**What is deployed.**

- The Next.js Worker with three bundled data files from `jf export` (public counts, shared rows, owner data), imported server-side.
- D1 rows synced from `tracker/links.yaml` and each job's `case.yaml`.
- One PDF per active link in R2.

**When a deploy happens.**

- On a push to `main` that touches `tracker/**`, `site/**`, `jobfinder/**`, `pyproject.toml`, `uv.lock`, `profile/fact-sheet.md`, `profile/confidential-terms.txt`, `profile/resumes/**` or the deploy workflow. Also by manual dispatch.
- Only when the repo variable `SITE_DEPLOY_ENABLED` is `true` and the ref is `main`. Otherwise the job shows as skipped, which is expected. `gh variable set SITE_DEPLOY_ENABLED --body false --repo <you>/<your-repo>` stops all deploys.
- Order in `.github/workflows/deploy-site.yml`: pytest, `jf validate`, `jf guard` on site content, the fixture-replay refusal, `jf export`, site tests and typecheck, build, `jf leak-check`, `jf link pdfs`, `jf link sql`. Only then the remote writes with the Cloudflare token: D1 migrations, the link sync SQL, one R2 upload per active link, then the Worker deploy.
- CI (`ci.yml`) runs on PRs with no Cloudflare secrets.

**What never leaves the Mac.**

- `local/` (the manager) and `extension/` (the panel) are never deployed or imported from `site/`. The hosted site has no pairing route and no `/api/ext/*`.
- `profile/private-comp.md`, bank values and the pairing token.
- `site/data/` is never committed. Owner history and notes never go into a shared bundle, a case page or a dossier.
- `jf leak-check` fails the build if owner or shared text, company or contact names appear in static assets. Company content reaches pages only through D1 and R2.
- Revoked and unknown tokens cannot be told apart from outside (see 2.6).

**The owner dashboard `/mc`.**

- Behind Cloudflare Access. The Worker also verifies the Access JWT itself, so there are two layers.
- Your email gets the owner view; any other Access-allowed email gets the shared view.
- Shows per-link human opens, scanner and unfurl opens, PDF downloads, last human open, first hit of any kind, and a 30 day chart.
- It cannot run locally by design (a local `/mc` answers 403).

### 2.6 Case-study links

A case-study link is a private page at `https://build.example.com/c/<token>` made for one application, plus a PDF of the resume.

**It is not a one-time link.**

- It is a unique, unguessable, per-recipient link that stays valid until revoked.
- There is no view limit and no expiry. The page checks only that the link is not revoked, and the `links` table has no expiry field.
- The token is 22 characters (128 bits from `secrets.token_urlsafe(16)`). Anyone who holds the URL sees the page; there is no login on `/c`.
- A forwarded company link therefore shows that application's resume and cover to whoever receives it.

**Two kinds.**

- **Company**: one per application. Needs a valid `case.yaml`, `resume.md`, `cover.md` and `claims.md` and an intro. Minted by Approve documents, or `uv run jf link create <job> --alias "<Company>" --intro-file <file>`.
- **General**: `uv run jf link create --general --alias "<where shared>"`. No job. Serves the master resume. For recruiters and referrers, never a public post where current colleagues will see it.
- Alias and intro are outbound text: both go through the guard plus a city check. A finding exits 1 and writes nothing.
- Other commands: `jf link list`, `jf link revoke <token>`, `jf link pdfs`, `jf link sql`.

**What the recipient sees.**

- A top bar ("For <Company>" and the month), a contact banner, the company and role, and the intro (required on a company link, optional on the general one).
- In this order: **Why**, **Highlights**, **Fit**, then **Documents**, then two closed rows. The general page shows Now instead of Why, and has no Highlights or Fit row.
- **Highlights** (company links only): the tailored resume's `Highlights for <role>` bullets, read from the job's `resume.md`. A link whose resume has no Highlights heading shows no Highlights row, and so does a link whose dossier has not been rebuilt since the row was added (see the runbook, section 9).
- **Highlights from `case.yaml`** (optional): a `highlights:` list of 4 or 5 items, each `{text, source}`, replaces the resume's bullets on that page only. `text` is one claim ending with the employer it comes from, in parentheses, as the fact sheet's role heading names it (the company, or its first word), or two employers joined with a comma, with every number in it also in its `source`; `source` is a verbatim line of `profile/fact-sheet.md`, and its tag matches that line's fact-sheet section. The employers are the company part of each role heading (`## <Company> — <Title>. <dates>, <place>`) in `profile/fact-sheet.md`; with no role headings the tag is not checked against the sheet. No item may repeat a Fit row. `jf validate` checks all of it. This is allowed for an applied job that is not withdrawn, so its page may differ from the resume that was sent. The submitted `resume.md`, `resume.html`, `cover.md` and PDFs are never edited. A tailor run does not write `highlights:`; you add it by hand.
- **Documents**: Resume and Cover letter tabs (cover letter only on company links) and **Download PDF**.
- Two rows at the end, both closed until opened: **How this application moved** (the dated timeline; on the general page, the replay steps) and **The system behind this application** (an animated pipeline diagram in a lazy-loaded frame, four public counts and three rules). A job whose `case.yaml` sets `show_system: false` shows neither row.
- A footer with the site, LinkedIn and an email link. Your city is removed from web copy. There is no numeric score and no gap rows.
- The page is `noindex`, `no-referrer` and `no-store`.

**Opens and previews.**

- Each page view writes an `opens` row (time, user agent, network, country, class). A PDF download writes a `pdf` event.
- Class is `human`, `scanner` or `unfurl`, from the user agent and network. Link-preview bots are kept apart from humans. Known trade-off: real people on some corporate networks are counted as scanners.
- Add `?preview=1` and the visit is not logged. The `/mc` link table already has **Open (not counted)** links.

**Gate before you apply.**

- `curl -sI "https://build.example.com/c/<token>?preview=1"` and the same for `/resume.pdf?preview=1` must both return 200. Do this before any upload or submit (Check again does it for you).
- A non-200 usually means the PR is not merged, the deploy has not run or is disabled, DNS is not ready, or `links.yaml` was not pushed. Stop; do not upload.

**Revocation.**

- `uv run jf link revoke <token>`, then commit and push. The next deploy syncs it to D1. Revocation is permanent: the sync keeps the date, and editing it back does nothing. Mint a new token instead.
- Removing a link from `links.yaml` also kills it and prunes its opens and dossier.
- Revoked and unknown tokens return the same 404, for the page, the PDF and the diagram. The PDF object stays in R2 but is unreachable.
- Immediate revoke without waiting for CI: `docs/site/runbook.md` section 10 (revoke locally, push the SQL to D1 with `wrangler d1 execute --remote`, then PR `links.yaml`).
- Local preview of real links: `scripts/site-preview.sh` (runbook section 11).

Lifecycle order, as in `AGENTS.md`: mint after the documents are approved; before submission the URL goes into the resume and cover and the PDF is rendered once; after submission nothing in the folder is edited; commit `tracker/links.yaml` and the job folder, PR, merge, deploy; then the gate.

### 2.7 Apply

Precondition: status `tailored`. `/jf-apply <job>` is typed by you only; in practice you use the manager's **Apply** button and the extension panel.

1. Referral check: `uv run jf contacts "<company>"`. If a contact exists, a Gmail draft only, and you choose wait or apply. Never to colleagues at your current employer unless both `profile/rules.md` (`Outreach cleared: yes`) and `profile/employer.json` (`outreach_cleared: true`) record that it is cleared.
2. ATS: `uv run jf ats-detect <job>` picks the first non-LinkedIn URL and a vendor from the host. For a recognised company ATS (not LinkedIn, not `custom`) it stores the link as `apply_url` only if none is set, and never overwrites one; for Ashby and Lever it stores the form page, for every other vendor the posting. Per-ATS skills cover Greenhouse, Ashby and Workday; others use the generic skill.
3. Preflight: session branch, posting still open, exactly one resume PDF and the cover files, the link gate passes. A login wall means you sign in; the agent never sees passwords.
4. Answers: `jf bank resolve` returns `exact`, `fuzzy` or `needs-human` per label. Only `exact` releases a value. Fuzzy gives a suggestion that is never typed.
5. Fill plan (`jf fill-plan`): each field is `fill` (exact match, `fill` policy, text, textarea, select or radio), `copy` (consents, pay, `always-ask`, `never-fill`, `fill-if-preauthorised`; the plan holds no value), `suggest` or `manual`.
6. Panel: **Scan page and plan**, **Fill and attach**. It reads each field back and skips a field already holding a different value. It attaches the resume PDF and cover letter only when the job is `tailored`, readiness is clear and, when the site is on, the case-study link is live. Never on LinkedIn. It stops at "Not submitted". It also reads a form embedded in an iframe (see 4.4).
7. Free-text screening questions are drafted from the fact sheet, guarded, shown to you, then typed. In the panel this is **Draft answer** under a free-text field (a billed answer run, section 4.4a); in the manager it is **Answer a question** on the job page.
8. A hook (`scripts/hooks/apply_guard.py`) blocks clicks and key presses on Submit, Send, Finish, Complete and Confirm wording and on Next or Continue at a final review step, on LinkedIn Easy Apply, Connect, Connections, Message, Messaging, InMail and Follow, on JS-driven submits, and on `javascript:` URLs. LinkedIn Apply passes only when the click summary says "external". For any browser tool other than Claude in Chrome the hook denies every click, mouse, tap, drag and key press, whatever the call carries, every script, and every typing call with a submit flag or a checkbox, radio or dropdown choice in a form fill that names its field type. It is a backstop judged by tool name (see section 9), not a guarantee.
9. Hand over: a final-review screenshot and "Ready - please review and click Submit yourself." You click Submit.
10. Terms, SMS, conflict-of-interest, AI-use and employment-agreement answers stay yours. A saved truthfulness certification, criminal-history, I-9 or at-will answer may be selected in a live session, only after you say yes to that form's exact wording. A plain privacy acknowledgment may be ticked only on an exact `fill-if-preauthorised` bank match.

Billed: an interactive `/jf-apply` session. Free: the extension fill.

### 2.8 Record

- After you confirm a submission, one action records it (section 4.5): the panel's Record application, the "Looks submitted" tap, **Record application** on the manager's job page (for a `tailored` job, including one the panel could not read), or `uv run jf apply-record <job> --fields-file fields.yaml --method <m>`.
- `jf apply-record` checks `fields.yaml`, exactly one resume PDF, the support files (`resume.html`, `resume.md`, `claims.md`, `jd.md`) and the cover `.txt`. It dry-runs the status change first.
- It then copies `fields.yaml`, logs an `ats-form` message ("Application submitted", pay-like answers withheld in the body; your salary figure, wherever it appears, is replaced by `[withheld: comp]` in the body and in `fields.yaml`), stores the form address as the application link when the method is `ats`, the job has none and the record does not say `save_link: false` (origin `submission`), sets `applied` with a 7 day follow-up, and runs validate and index. It is idempotent and never commits.
- Identifiers such as SSN and date of birth become `[redacted]`.
- You commit `chore: applied <job>` with the PDF, cover `.txt` and `.md`, `resume.html`, `resume.md`, `claims.md`, `jd.md` and `fields.yaml`. Never edit the resume, cover or PDF after submission: the repo must hold what the employer received.

### 2.9 Follow up

- On apply, `jf` sets the reminder: `next_action` and a due date 7 days out. `jf followed-up`, `snooze`, `dismiss`, `undo` and `set-status` each append a `history` entry (date, kind, `via`, note). History and notes are owner-only and never exported.
- **Check email** is a headless run for one job (`/jf-check-email-job`, billed, $3 and 30 turns). Before it starts, the manager runs `jf email-seeds <job> --json` and builds the one Gmail query from the posting's own hosts and the job's linked contacts. The seeds never include your own domains, any domain of your current employer (`profile/employer.json`), or free-mail and ATS hosts. A job at your current employer has no run.
- A hook enforces the limits: the query must equal the seeds query (page size at most 20, no trash), one status change, 3 contacts, 3 drafts, 8 guard runs. Draft bodies must equal one of three guarded draft files.
- The run files up to 10 matched messages, classifies each, may change status once (only to `screen` or `interview`), adds contacts and creates Gmail drafts. It never sends.
- Statuses `offer`, `rejected`, `accepted`, `declined`, `withdrawn`, `ghosted` and `applied` are reported to you with the exact `jf set-status` line, because a forged mail could otherwise set them.
- The manager reports counts from the tracker (a changed contact is flagged for your review), not from the model's claims.
- Instruction only, not enforced: that a draft goes to the actual sender of the thread it answers, and that a contact comes from a matched thread. Read every draft before you send it.
- The optional daily Doctor check (production server only) makes one Gmail search and reads no message (section 4.10).
- Interactive options: `/jf-check-email` (global sweep) and `/jf-log-response`.

### 2.10 Known gaps

- Whether the real `claude` CLI folds case in permission rules and binds subagents to the run's tool lists is unverified (see "Security model" in `docs/local/README.md`). That `claude -p` still expands a command marked `disable-model-invocation: true` was measured once in December 2026, with the Doctor's command only; the other six commands have not been run live.
- Dollar figures are caps, not measured spend. Cloudflare cost beyond the R2 free-tier note is not measured.
- The Cloudflare parts of this guide were written from the source and the runbook, not checked against a live deploy.

### 2.11 One-time Cloudflare setup

Do this once. Details and exact commands are in `docs/site/runbook.md`; section numbers below are the runbook's. Secrets are named here only; never paste a value into a note, chat or commit.

1. **Account and login** (runbook 1). Create a free Cloudflare account. Run `(cd site && npx wrangler login)`.
2. **DNS** (runbook 2, custom domain only; skip it for a domain already on Cloudflare or a `*.workers.dev` address). Add your domain on the Free plan and compare the imported records to the ones you wrote down. Set any record that must stay as it is (for example a web host that renews its own certificate) to DNS only. Prove the copy with `dig` against both name servers, check DNSSEC, then swap the registrar's name servers. Send a test email. The runbook has the rollback.
3. **D1 and the address** (runbook 3). `(cd site && npx wrangler d1 create jf-site)`. Put the printed database id into the existing `DB` entry in `site/wrangler.jsonc` and commit it by PR. Answer no if wrangler offers to add the binding itself. Then add one `routes` entry for your domain to the same file (the template ships none) and set `site_url` in `profile/owner.yaml` to `https://<your domain>`.
4. **R2** (runbook 3b). Enable R2 in the dashboard first (it may ask for a payment method; the free tier covers this use), then `(cd site && npx wrangler r2 bucket create jf-site-docs)`.
5. **Access** (runbook 4). Set a team name, turn on One-time PIN, create the policies `owner-only` (Allow) and `everyone-bypass` (Bypass), and the three apps: `jf-site` (whole host, owner-only, copy its AUD tag), `jf-case` (path `c`, bypass) and `jf-static` (`_next/static` and `favicon.ico`, bypass). The most specific path wins, so `/c` stays public. The bypass list must match `BYPASSED` in `site/e2e/site.spec.ts`.
6. **API token and GitHub secrets** (runbook 5). Create a custom token with Workers Scripts Edit, D1 Edit, Workers R2 Storage Edit, Zone Workers Routes Edit and Zone DNS Edit. Store it with `gh secret set CLOUDFLARE_API_TOKEN --repo <you>/<your-repo>` and `gh secret set CLOUDFLARE_ACCOUNT_ID --repo <you>/<your-repo>`, typing the values yourself in your own terminal window (naming your repository matters: your copy also has the public template as `upstream`). The token is passed only to the wrangler steps.
7. **Enable and first deploy** (runbook 6). First mint and push at least one link (runbook 9, or a general link with `uv run jf link create --general --alias "<where shared>"`) and export a real replay, or the deploy fails. Then `gh variable set SITE_DEPLOY_ENABLED --body true`, `gh workflow run deploy-site.yml --ref main` and `gh run watch`, each with `--repo <you>/<your-repo>`. The deploy fails if `site/content/story.json` or `chrome.json` still holds the template's fictional text, if `site/content/replay.json` still holds fixture data, if `tracker/links.yaml` is missing or empty (before any remote write), or if a linked job's resume PDF is missing or duplicated.
8. **Worker secrets** (runbook 7). After the first deploy, run `(cd site && npx wrangler secret put <NAME>)` for `ACCESS_TEAM_DOMAIN` (bare host, no `https://`, no slash, else `/mc` answers 403), `ACCESS_AUD` and `OWNER_EMAIL`.
9. **Smoke test** (runbook 8). `/mc` redirects (302) to Access, a made-up token under `/c/` returns 404, and the workers.dev address does not serve the site. A new hostname can look unreachable for a while because of DNS caching; test with `curl --resolve` or 8.8.8.8.

Day to day (runbook 9 to 11): minting and revoking links, immediate revoke, local preview. Rollback and taking the site offline: the runbook's last section.

---

## 3. One-time setup

First time here: make your own private copy and run `/jf-start` ([getting-started.md](getting-started.md)). It walks the setup below and your profile one step at a time. `uv run jf onboard status` (free, read-only) shows the steps and which are `done`, `todo`, `optional` or `unknown` (each `todo` or `unknown` step prints a `do:` line with the command that does it; `--json` carries it too); it lists 15 steps, starting with your machine, a private repository and a session branch. `/jf-start` stops and resumes from it, so you can leave at any point.

Shortcut: `uv run jf setup check` lists what is missing and the fix for each, `uv run jf setup install` runs `uv sync` and `npm ci`, `uv run jf extension info` prints the extension folder and id, and `uv run jf extension open` opens Chrome's extensions page. In an agent session the skills do this for you: `/jf-setup`, `/jf-local` (starts the manager without printing its sign-in link or pairing token) and `/jf-extension`. `/jf-help` lists every skill.

Prerequisites:

- `uv` (then `uv sync` in the repo).
- Node 24 with npm (24.15 or newer if you run the extension tests). `git` and `python3` on PATH.
- The GitHub CLI `gh`, signed in (`gh auth login`). `uv run jf setup check` fails without it, and `jf repo visibility` and every pull-request step need it.
- Google Chrome, or set `JF_CHROME` to its binary. Needed for Approve documents and `jf cover-pdf`.
- The `claude` CLI on PATH. Needed for Generate, Check email, Find searches and the billed Doctor check.

Steps:

1. In the repo root run `uv sync`, then `npm --prefix local ci` (use `ci`, not `install`).
2. Run `uv run jf local`. The first launch builds the app. Later launches reuse `local/.next` unless it is stale: the launcher rebuilds by itself when any source file under `local/` or the shared `site/components`, `site/lib` or `site/content` is newer than the build, or when `npm ci` has run since. A `git pull` or branch switch therefore needs no flag.
3. The launcher prints a URL of the form `http://127.0.0.1:4827/?t=<ui token>`. Open exactly that URL. It trades the token for a session cookie and redirects to a clean address. A page without the cookie answers a bare 403.
4. The launcher also prints the extension pairing token (also stored in `<config>/jf-local/pair-token`, where `<config>` is `$JF_CONFIG_DIR`, else `$XDG_CONFIG_HOME`, else `~/.config`). Do not paste it into notes, chats or commits.
5. If the checkout is on `main`, `master` or a detached HEAD, the launcher first runs a read-only `git fetch origin`, then switches to a new branch `jobs/<yyyy-mm-dd>-local`. It never commits, pushes or opens a PR. `--no-branch` skips this, but then the Commit page refuses until you are on a branch.
6. Load the extension: open `chrome://extensions`, turn on Developer mode, press Load unpacked, choose the `extension/` folder. There is no build step. Chrome 123 or newer is required.
7. Leave Site access on the extension's details page as it is. The extension asks for no site at install; the page lists the sites you allowed, one at a time, when the panel asked.
8. Pair, either way:
   - One click: in Chrome open `http://127.0.0.1:<port>/pair` (not `localhost`), press Show if you want to see the token, then press **Pair the extension**. The panel asks "Pair with 127.0.0.1:<port>?". Press **Pair**. **Not now** drops it. The request lasts 10 minutes, and a second press within 5 seconds is refused.
   - Manual: open the panel, More, **Connection**. Enter Server (`http://127.0.0.1:4827`) and Token, press **Save and test**.
9. Open the panel from the toolbar icon. The status line should read "Connected."

Other launcher flags:

| Flag | Effect |
|---|---|
| `--port N` | Port. Default 4827. If you change it, set the same server in the panel. |
| `--no-open` | Do not open the browser. |
| `--rebuild` | Force a rebuild even when the existing build is newer than every source file. Normally not needed: a stale build is rebuilt by itself. |
| `--rotate-token` | Replace the pairing token. Re-pair the extension afterwards. |
| `--ui-token T` | Set your own UI token (24 characters or more). Keep the random default. |
| `--no-branch` | Skip the session-branch switch. |
| `--agent` | For a coding agent: print neither the sign-in link nor the pairing token; the browser opens the link itself. Refuses `--no-open` and `--ui-token`. |

Try it on fictional data first: `uv run jf init ~/jf-demo`, then `JF_PRIVATE_ANSWERS=~/jf-demo/private-answers.example.yaml JF_ROOT=~/jf-demo uv run jf local` (the prefix points at the example's fictional salary file; keep it on that one command and never `export` it, or a `jf` in your real copy would read it; without it the manager's pages stay empty). The example workspace has no headless Claude runs (Generate, Check email, Find searches, billed Doctor check).

Stop the manager with Ctrl-C.

### 3.1 Your salary figure and pay floors

You type these yourself, in your own terminal window (not through Claude Code's `!` prefix, which gives no terminal): `uv run jf bank set-comp` for the salary answer and `uv run jf floors set` for the optional pay floors. Input is hidden. Both are saved in `<config>/jf-local/private-answers.yaml`, outside the repository. No agent reads that file, and neither number goes into chat, a tracked file or outbound text. Two `jf` commands can print the salary figure (`jf bank show`, denied to agents, and `jf bank resolve` when you set the comp entry's policy to `fill`; the starter ships it as `always-ask`): see [privacy.md](privacy.md).

No salary figure to give? Run `uv run jf bank set-comp --none` in your own terminal window and type the word `none`. It records that choice (the pay checks then run with nothing to match, and the manager and the answer bank stop waiting for a figure). It never replaces a saved figure, and you can type a figure later with `uv run jf bank set-comp`.

### 3.2 Updating Steadyhand

`/jf-update` (or `uv run jf upstream sync` on a session branch) merges the newest template version into your copy. It never touches your data (`profile/`, `tracker/`, `research/`) and never pushes. It refuses on `main`, with a dirty tree, with no `upstream` remote, or when the update would touch your data, and it stops on a conflict without changing anything. Afterwards it runs the tests and summarises what changed. Open the pull request and **merge it with a merge commit, not a squash**: a squash makes the next update conflict. Details: "Updating the template" in [getting-started.md](getting-started.md).

---

## 4. Everyday workflows

Every tracker write ends with `uv run jf validate` and `uv run jf index`. The manager does this for you. On the CLI you run them yourself.

Inputs you edit by hand: `profile/fact-sheet.md` (the source for every outbound claim), `profile/search-criteria.md` (then `uv run jf criteria render`), `profile/answer-bank.yaml` (or the Answer bank page), and the master resumes in `profile/resumes/`. Generated files (`application-answers.md`, `search-criteria.public.md`, `tracker/INDEX.md`) are never hand-edited.

CLI work starts on its own branch: `uv run jf session start --prefix jobs`, or by hand `git fetch origin && git switch -c jobs/<yyyy-mm-dd> --no-track origin/main`. Use `--no-track`: a branch that tracks `origin/main` cannot be pushed by the manager. The manager makes a branch for you when its checkout is on `main`.

Statuses: found, scored, skip, pursue, tailored, applied, screen, interview, offer, accepted, declined, rejected, ghosted, withdrawn. The manager groups them into five stages:

| Stage | Statuses |
|---|---|
| Found | found, scored |
| Pursuing | pursue, tailored |
| Applied | applied, ghosted |
| Interviewing | screen, interview, offer |
| Closed | accepted, declined, rejected, withdrawn, skip |

Allowed moves: found to scored or skip; scored to scored, skip or pursue; skip to pursue; pursue to tailored, skip, screen or withdrawn; tailored to applied, screen or withdrawn; applied to screen, interview, rejected, ghosted or withdrawn; screen to interview, rejected or withdrawn; interview to interview, offer, rejected or withdrawn; offer to accepted, declined or withdrawn; ghosted to screen, interview or rejected. accepted, declined, rejected and withdrawn are final.

### 4.1 Find jobs and review candidates

Every discovery path writes candidates to `tracker/candidates/<run>/candidates.json`. Nothing becomes a job until you Add it.

1. Start a search (see the table).
2. Wait for the run to finish. A run takes a few minutes.
3. Review each result: company, title, location, posted pay (or "No pay posted"), how it was found, score and band, a reason.
4. Press **Add** (becomes a job: `scored` if it carries scores, else `found`), **Ignore posting**, or **Ignore company**. The optional reason (300 characters) applies to both ignores.
5. Undo an ignore from the **Ignored** list (**Undo**).
6. Commit when done (4.9).

| Task | Manager | Extension | CLI |
|---|---|---|---|
| Check LinkedIn alert emails | Find jobs, **Check job alert emails** (billed) | More, Find jobs, **Check job alert emails** (billed) | `/jf-find-jobs gmail` (interactive, billed) |
| Pull company ATS boards | **Search company job boards** (billed) | **Search company job boards** (billed) | Free, three lines: `run=$(uv run jf candidates new-run --mode boards)`, `uv run jf fetch-ats --candidates "$run"`, `uv run jf candidates finish "$run"`. Or `/jf-find-jobs ats` (billed). |
| Search the web | **Search the web for...** (text box, 500 characters, billed) | **Search the web for...** (billed) | `/jf-find-jobs` |
| Score unscored results | **Score** (billed, appears when needed) | not available | not available (manager only; `/jf-score` scores tracked jobs, not candidates) |
| Add the page you are on | not applicable | **Add this page as a job** (free) | `/jf-add-job <url or "paste">` |
| List undecided results | the Find jobs page | More, Find jobs, results list | `uv run jf candidates list` |
| Add or ignore | **Add**, **Ignore posting**, **Ignore company** | same three buttons | `uv run jf candidates accept <run> <item>` or `ignore --scope posting\|company <run> <item>` |
| Ignore list | **Ignored** list, **Undo** | not available | `uv run jf ignore list`, `ignore add`, `ignore undo <id>` |

Notes:

- **Filtered by title** results can be cleared with **Ignore all**. It uses the reason "title filter" and stops at the first failure.
- Searches run only when you start them. Nothing is scheduled.
- After editing `profile/search-criteria.md`, run `uv run jf criteria render`. The web-connected runs read only the comp-free copy, and `jf validate` fails on drift.
- The panel shows at most 30 results; the rest wait in the manager.

### 4.2 Score and pursue

1. A scored job shows a band on the dashboard and queue.
2. Decide pursue or skip. Moving to **Pursuing** puts the job in the Queue.
3. In the manager, use the job page **Stage** control: **Move to next stage** or **Change stage**. It is disabled from `found` ("Score it first.").

| Task | Manager | Extension | CLI |
|---|---|---|---|
| Score a tracked job | not available (the manager scores candidates only, on Find jobs) | not available | `/jf-score <job-id>` (or `/jf-score new` for every `found` job). Records via `uv run jf score <job> --function F --company C --title T --location L --team M`. Subscores are 0, 0.25, 0.5, 0.75 or 1; `jf` computes score, band and the pay check. |
| Add a job by hand | not applicable | not applicable | `/jf-add-job <url or "paste">` (uses `jf upsert`) |
| Pursue or skip | Job page, Stage | not available | `uv run jf set-status <job> pursue` (or `skip`) |
| Find a job | Dashboard filter box | Step 1 picker | `uv run jf match "<text>"` (exit 1 when none) |
| Drop a job | Stage, **Change stage** to `skip` (from found, scored or pursue) | not available | `uv run jf set-status <job> skip --note "<why>"` |

There is no delete. A job you no longer want goes to `skip` (Closed); `skip` to `pursue` reopens it.

Pay screening uses the floors you typed with `uv run jf floors set` (section 2.3), applied by `jf` to a posted pay range. They never appear in outbound text.

### 4.3 Tailor, approve, and the case-study link

Only jobs at `pursue` (or already `tailored`) get documents.

1. **Generate.** Manager job page, Timeline step "Documents generated", **Generate resume and cover letter**. The extension has the same button in Step 2 (**Generate resume and cover letter**, then **Yes, generate**). Billed: a headless `/jf-tailor-headless <job>` run, default $5 and 40 turns, 20 minute timeout. It writes six draft files in the job folder: `resume.html`, `resume.md`, `cover.md`, `claims.md`, `case.yaml`, `link-intro.txt` (four of them, without `case.yaml` and `link-intro.txt`, when the case-study site is off, and the draft counts as complete with those four). It never commits, pushes or sends. Generating again replaces the draft. In the manager only (the extension's Generate stays `pursue`-only), a job that is already `tailored` and not applied shows **Generate again** on its job page and in the Dashboard's batch picker, so a resume can be redrafted (for example into the Highlights format): the confirm says the current drafts are replaced and the documents must be approved again, the job stays `tailored`, and **Approve documents again** reuses the job's one case-study link.
2. **Read the drafts.** Open each file (**Open** in the panel, or open the job folder). Every claim must trace to `profile/fact-sheet.md`. Edit files by hand if needed.
3. **Approve documents.** Manager job page or panel Step 2, **Approve documents** (then **Yes, approve** in the panel). Free, no model. It runs `uv run jf tailor-finalize <job> --alias "<Company>"`: guards the draft (including a scan for the comp value), mints the company link, puts the URL where `{{CASE_LINK}}` stands, renders the resume PDF and plain-text cover letter, sets `tailored`, re-indexes. It never commits. Needs Chrome. With the site off it mints no link and the confirm says "Nothing is published" in place of the link, merge and deploy words.
4. **Commit, push, open a PR, merge** (4.9). The link goes live only after you merge and the site deploys.
5. **Check again.** Manager job page or panel Step 2 **Check again**. It makes two checks and wants 200 on both: `/c/<token>?preview=1` and `/c/<token>/resume.pdf?preview=1`. There is no override. Fill and attach will not attach your resume until both pass.

With the case-study site off (`site_url: null`), steps 4 and 5 about the link do not apply: the Documents step has no Case page link, no stand-in address hint, no link line and no Check again (the manager answers it with "the case-study site is off"), and Fill and attach skips the link condition.

Reaching the files:

- Manager job page, Documents section. Before Approve it opens a draft as it will look (**Resume PDF**, **Cover letter PDF**, **Case page**). On a `tailored` job it lists **Resume PDF (approved)**, **Resume PDF (current draft)**, **Cover letter PDF (approved)**, **Cover letter PDF (current draft)** and **Case page** (no Case page with the site off: `jf draft-preview --doc case` exits 2, and `/jobs/<id>/case-preview` answers not found). An approved link opens the file on disk under its own name; there is no approved cover link when the folder has no cover PDF. Each approved file has **Show in Finder** (macOS only; it opens Finder and the page never learns the path).
- Panel, Step 2, on the approved resume and cover letter: **Download** (saves the file under its own name, no Save as dialog), **Show in Finder** and **Copy path** (copies the full path of that one file, for an upload dialog). They follow the Fill and attach gate: the job is `tailored`, its record is clear and (when the site is on) the case-study link is live, so a file saved for a manual upload is never one whose link is dead. Only the resume PDF and the cover letter PDF or text can be reached this way.

| Task | Manager | Extension | CLI |
|---|---|---|---|
| Draft documents | **Generate resume and cover letter** | **Generate resume and cover letter** | `/jf-tailor <job-id>` (interactive, billed, includes a reviewer agent and mints the link after your approval) |
| Finalize | **Approve documents** | **Approve documents** | `uv run jf tailor-finalize <job> --alias "<Company>"` |
| Verify the link | **Check again** | **Check again** | `curl -sI "https://build.example.com/c/<token>?preview=1"` and the same for `/resume.pdf?preview=1` |
| Cancel a run | **Cancel** | **Cancel** (stops the current drafting run of that job, whoever started it) | Ctrl-C in the session |

Link lifecycle rules (`AGENTS.md`):

- Mint a link only after `case.yaml`, `resume.md`, `cover.md` and `claims.md` are approved. With the site off nothing is minted, and `jf validate` reports a leftover `{{CASE_LINK}}` in a job's materials (an error for an applied job, and for a tailored job that has an applied date; a warning for a pursue job and for a tailored redraft with no applied date). It also reports an error when an active general link serves a master resume that still holds `{{TARGET_ROLE}}`.
- Before the application is submitted, the URL goes into `resume.md`, `resume.html` and the cover, and the PDF is rendered once after that.
- After submission, never edit `resume.md`, `resume.html`, `cover.md` or the PDF. The folder must keep exactly what the employer received.
- General links (recruiters and referrers): `uv run jf link create --general --alias "<where shared>"`.
- Revoke: `uv run jf link revoke <token>`, then commit and push. Revocation is permanent.
- Other commands: `uv run jf link list`, `uv run jf cover-pdf <job>`, `uv run jf link pdfs` (fails, naming the alias, when a PDF is missing or duplicated).
- Runbook: `docs/site/runbook.md` sections 9, 10 and 11. `scripts/site-preview.sh` previews your real links locally. The `/mc` dashboard cannot run locally.

### 4.4 Apply to a job

The system fills and attaches. You read the form and press Submit yourself.

1. **Get an application link.** Job page, **Application link**, **Save link**. If all posting links are on LinkedIn, press **Find application link** (billed: a headless find run in link mode, default $4 and 60 turns). It only suggests a link ("Found by search, please check"). Press **Confirm** or **Change**. It never opens LinkedIn.
2. **Open the application.** Job page **Apply** (jobs found, scored, pursue or tailored). It asks the extension to open the application tab. With no paired extension it opens a plain tab and says why. Alternative: open the company application page yourself; the panel matches it.
3. **Check the job match.** Panel Step 1 shows the company, title and how it matched. If nothing matched, search the picker, pick the job and press **Confirm**.
4. **Make sure the job is `tailored` and, when the site is on, its case-study link is live** (4.3). Otherwise nothing is attached.
5. **Fill and attach.** Panel Step 3, **Fill and attach**. It attaches the resume PDF and cover letter, waits 2 seconds, rescans, fills exact answer-bank matches, outlines the rest and stops. On a multi-step form, press it again on each step. If the application form sits in an iframe, see "Forms in an iframe" below.
6. **Review.** Step 4 lists what filled and what needs you. Use **Copy** for copy-only answers. For a free-text question, **Draft answer** (4.4a) writes one from the posting and the fact sheet. For anything else, open the **Answers** tab to look up a bank answer, or answer it yourself. Never rely on the panel to click Next or Submit; it does not.
7. **Submit by hand** on the employer's page.
8. **Record.** See 4.5.

| Task | Manager | Extension | CLI |
|---|---|---|---|
| Open the application | Job page **Apply**; Queue **Open application** | Application tabs list (More) | `/jf-apply <job-id>` (interactive; walks the whole flow in a Claude session) |
| Detect the ATS | automatic | automatic | `uv run jf ats-detect <job>` |
| Inspect a saved form | not available | **Scan page and plan** | `uv run jf form-inventory <file.html> --labels-only` |
| Resolve answers | not available | Review step | `uv run jf bank resolve --fields labels.json [--ats <vendor>]` |
| Plan fill vs copy | not available | **Scan page and plan** | `uv run jf fill-plan --fields F.json [--ats <vendor>]` |
| Draft an answer | **Answer a question** (job page) | **Draft answer** (Review) | not available (the answer run starts only from the manager's runner) |
| Plan a whole form with Claude | not available | **Plan with Claude**, then **Fill with plan** (4.4b) | not available (it starts only from the panel) |
| Have Claude fill the form while you watch | Job page **Apply with Claude**, progress and **Stop** | **Apply with Claude** (4.4c) | not available (it starts only from the panel) |
| Look up a bank answer | **Answer bank** page | **Answers** tab | use the Answer bank page (see 4.8) |
| Get the resume or cover letter | Documents section links, **Show in Finder** | **Download**, **Show in Finder**, **Copy path** (Step 2) | the job folder |

What the panel will and will not do:

- Fills plain text, textarea, select and radio fields with exact `fill`-policy matches. Never overwrites a value already on the page (use **Overwrite** on a skipped row if you want that).
- Never fills checkboxes, consents, comp, or `fill-if-preauthorised`, `never-fill` and `always-ask` answers. These are copy-only.
- A fuzzy ("Suggested match") answer is never typed for you.
- It presses only the answer it planned: a radio, a Yes / No button or a dropdown option. It never presses Submit, Next, a link or a checkbox. The one exception is a saved legal answer you confirm during an Apply run (4.4c).

Forms in an iframe:

- Many postings embed the real form in a frame (Comeet, Greenhouse, Lever and similar). On your click the panel looks for frames that are visible, at least 300 by 300 pixels, on `https`, and not on LinkedIn. Small frames (captchas, video, ads) are never listed.
- A frame on a known application-system host (the list is `extension/src/ats-hosts.js`, mirrored in `jobfinder/platforms.py`) gets Chrome's one-site access prompt in that same click.
- A large frame on any other host is never requested by itself. The Fill section says "This page embeds a form from <host>" and offers **Allow <host>**. Only that press asks Chrome, and then the panel scans again.
- The frame with the most recognised fields becomes the form frame. Scan, fill, attach, read-back and the submission watch use it until the next scan. The job match and the saved application link stay on the posting's own address.
- Limits: a frame inside a frame, or a form inside a shadow root, is not found (fill those yourself). LinkedIn frames are refused.

### 4.4a Draft an answer to a free-text question

For a question the answer bank cannot answer, Claude drafts one from the posting and `profile/fact-sheet.md`. Billed (a headless answer run, `/jf-answer-headless`: $1 and 12 turns, 5 minute timeout). Needs a job with a `jd.md` at `pursue`, `tailored`, `applied`, `screen` or `interview`.

1. **Manager:** job page, **Answer a question**. Paste the question, set the length (100 to 2000 characters, default 600), press **Draft answer**.
2. **Panel:** under a text area, or a text box whose label is 40 characters or longer, that the plan left for you, press **Draft answer**, then **Yes, draft it**. The panel sends the question and the field's own length limit when it has one (100 to 2000 characters, else 600).
3. Wait. A run takes a short while; at most two answer runs go at once and a third waits.
4. A draft that passes the check shows in an editable box. A draft that fails shows its failed rules by name (never the matched text) and keeps **Copy** and **Put in field** off. A draft that touched a withheld value is held and shown nowhere.
5. Edit if you like, then press **Check again** (manager) or **Check my edit** (panel). Copy and Put in field stay off until the edited text passes.
6. Use it: **Copy** in either door, or **Put in field** in the panel, which types the checked text into that one field on your press (never a checkbox, never on LinkedIn). Read it before you submit.

Notes:

- Claude's text always meets every check: the outbound guard, pronoun, length and compensation checks, and the claims-based ones (every claim carries a verbatim fact-sheet quote that the check verifies).
- Your edit is your own text only while it really differs from Claude's. The comparison folds compatibility forms, removes invisible characters and collapses whitespace. While it differs, the claims-based checks are skipped for it (no tracing to the fact sheet, so your own reading is the check), the guard, pronoun, length and compensation checks still run, and it is recorded as `source: user`. Undoing the edit, or a change of whitespace only, brings every check back for Claude's text. So a one-character change lifts tracing for that text.
- Files: `tracker/jobs/<job>/answers/request-<n>.json`, `draft-<n>.md` (Claude's text, never changed by your edit), `draft-<n>.claims.yaml` and, once you edit, `draft-<n>.user.md` (your text; written only by `jf answer-edit`, never by the run). They stay in the job folder and are committed with it. A draft you put in and left unchanged, when the manager last said it was Claude's text, is recorded as a `generated` row; any other text is a `user` row.
- Panel-started answers take their own daily count, `JF_EXT_ANSWERS_PER_DAY` (default 20, at most 100, `0` or a bad value turns them off), apart from `JF_EXT_RUNS_PER_DAY`. The slot is reserved before the run starts. A question the mask withholds whole is refused with no run, and still uses a draft slot. Each **Check my edit** from the panel takes one slot of a separate daily count, `JF_EXT_ANSWER_CHECKS_PER_DAY` (default 60, at most 500, `0` or a bad value turns panel checks off), reserved before `jf` runs and never given back, whatever the check answers. A full day answers 429. The manager's own box has no daily count beyond the run's budget.
- `JF_RUN_BUDGET_USD` and `JF_RUN_MAX_TURNS` can only lower the answer run's $1 and 12 turns.
- An answer run writes only its own draft files, so it does not block Mark applied, Approve documents or a link save. Press Commit after the draft has finished.
- Full detail: `docs/local/answer-run.md`.

### 4.4b Plan with Claude

Forms word the same question many ways: a resume slot may say "CV" or nothing, a dropdown may offer "Yes, I am authorized" where your bank says "Yes". For those forms Claude can plan the whole page before anything is typed. Billed (a headless form-plan run, `/jf-form-plan-headless`: $1.50 and 20 turns). Panel only, for a `tailored` job, never on LinkedIn.

1. In the panel, step 3, press **Plan with Claude**, then **Yes, plan it**. The panel reads the form, opens each dropdown once to read what it offers and closes it again (the form flickers for a few seconds; nothing is chosen), and sends every field and file slot to the manager (up to 150 fields and 20 file slots). It never opens a pay, consent or self-identification dropdown. Press **Cancel plan** to stop it.
2. Wait. The plan shows row by row: what Claude would fill from your answer bank, what it would copy, what it drafts, what it asks you, what it attaches and what stays yours (every checkbox, consent, pay and sensitive question is always yours).
3. Answer its questions and read its drafts. Approve each draft you want used; a draft you edit needs a fresh approval, and an edit is checked like a Draft answer (4.4a).
4. Press **Fill with plan**. It attaches the files first, then types, picks and puts in the rows of the checked plan, and reports each row. It presses only the planned answers, never ticks a checkbox and never submits. An answer the page dropped is tried once more by itself. Required fields that are still empty are listed first.
5. New questions, or the next step of the form? Press **Plan the rest**, then **Yes, plan it**. It plans only the fields that are still empty and not yours. It is a new billed plan and counts against the same daily limit; it never starts by itself.
6. Review the page, submit it yourself, then record it (4.5).

Notes:

- The run sees the form's labels and options, your bank's keys and questions (never a value for a text field), your fact sheet and the job's posting. It never sees your salary figure. A form with a label that holds a withheld value is refused whole.
- Plans take their own daily count, `JF_EXT_FORM_PLANS_PER_DAY` (default 20, at most 100, `0` turns them off), apart from the run and answer counts.
- A plan that fails its own check cannot be edited into shape: the panel says so and offers **Plan again**.
- Plan files live in `tracker/jobs/<job>/form-plans/<n>/` and are git-ignored. Full detail: `docs/local/form-plan-run.md`.

### 4.4c Apply with Claude

Claude fills the whole form in Chrome while you watch, and asks you in the panel what it does not know. You turn the pages and you submit. Billed (a headless apply run, `/jf-apply-headless`: $5 and 120 turns, at most 90 minutes). For a `tailored` job with the company's own https application link, never on LinkedIn, one application at a time. Chrome needs the Claude extension too, signed in.

1. Press **Apply with Claude** on the job page, then **Start** in the panel, or press it in the panel. Chrome asks for access to the form's site. That press also allows Claude to attach this job's resume and cover letter.
2. **Keep the panel open.** It holds the page while Claude works: it stops the page from sending the form and keeps the questions that are yours untouched. A few kinds of page get past the hold (`docs/local/apply-run.md`, Known limits), so watch the form. If the page is not held for two minutes, Claude is stopped.
3. Answer the questions in the panel. **Use and remember** also saves the answer for later forms. **Draft answer** writes a long one for you to check.
4. Legal questions you saved as "confirm each time" (truthfulness, criminal history, I-9, at-will) show the form's own words. Press **Confirm for this form**, or answer on the page yourself.
5. A sign-in, a new account or a code: the panel unlocks the page by itself and says so. Do it there, and Claude goes on when the form is open. A cookie banner or the next page: press **I need the page**, do it, then press **I'm done**. Pay is yours to type: answer Claude's questions on a page first, then press **I need the page**, type your pay and open the next page. Claude goes on there by itself. A page that shows your pay stays yours, and Claude goes on after it.
6. When Claude is done, read every answer, fill what is listed as yours, and submit the form yourself.
7. When the confirmation page shows, press **Record as applied** (4.5). The answers of every page are in the record.

Notes:

- Pay, terms, SMS, conflict of interest, AI use, employment agreements, permission to contact your employer, and passwords are always yours.
- Do not use another Claude session in Chrome while a run is going on.
- If Claude says it may not use the site, allow that site in the Claude extension, then start again.
- To save a legal answer as "confirm each time", add it on the **Answer bank** page (or with `/jf-bank`) with the policy `always-ask`, your answer as the value, and one of these four keys: `truthfulness-terms`, `criminal-history`, `i9-statement`, `at-will-statement`. Add each wording you meet as a label: only an exact match of a label is offered for **Confirm**, and under any other key the question stays yours.
- Runs take their own daily count, `JF_EXT_APPLIES_PER_DAY` (default 10, at most 50, `0` turns them off).
- A form on another address than the saved link is refused. Save the address the link ends at.
- Full detail: `docs/local/apply-run.md`.

### 4.5 The application record

When you tell Claude "submitted" in a session, the rule in `AGENTS.md` ("Application record") applies. In the manager and panel it is one action:

1. **From the panel:** Step 5, tick **I already submitted this application in the browser**, then **Record application**. The **Details** line (ATS, method, cover letter) and the ATS, Method, Cover letter and Requisition id choices under it are always on screen and follow each change. Or, when the panel shows the **Looks submitted** banner after a confirmation page, press **Record as applied** (one tap). Detection alone records nothing.
   - **After a thank-you page** the form has no fields left, so Record application stops with "Nothing to record yet". Step 5 then offers two more buttons under the same tick box. **Record the saved answers** (only when Fill and attach kept a copy of the form before you submitted) records those answers, read before Submit. **Record without field values** records the files you sent and the method: pick the resume (the job's one resume PDF; none or more than one disables it and says so), the cover letter (its file, pasted, or none) and the method, and add up to 20 question and answer pairs you type by hand. Those rows are marked as typed by you, not read back, a pay answer is left out and the panel says so, and the page address is not saved as the job's link.
2. **From the manager:** job page, **Application record** section, **Record application**. Shown for `tailored` jobs only (a `pursue` job gets no form, and the stage control's note says to approve the documents first). Choose the resume, the cover letter (its file, *Pasted into the form* or *No cover letter*; a cover file needs the cover `.txt` in the folder), the method and the ATS, confirm the application page address, optionally add up to 20 typed question and answer pairs, tick **I already submitted this application**, and press **Record application**. This is the way to record an application made outside the panel. A bare move to `applied` from the stage control stays blocked, so a record is never skipped.
3. **From the CLI:** `uv run jf apply-record <job> --fields-file fields.yaml --method {easy-apply,ats,referral,recruiter,email} [--date YYYY-MM-DD]`. `fields.yaml` rows are marked `bank`, `user`, `generated` or `assumed`, and whether each was read back.
4. Every door runs `jf apply-record`: it writes `fields.yaml`, logs an `ats-form` message, sets status `applied` (with a 7 day follow-up), validates and indexes. It does not commit.
5. **Commit and push** the whole job folder plus `tracker/INDEX.md`. The folder must hold: the resume PDF as uploaded, the cover letter as uploaded (`.txt` and `cover.md`), `resume.html`, `resume.md`, `claims.md`, `jd.md`, and any `answers/` drafts you used. Commit subject: `chore: applied <job>`. Confirm `git ls-files tracker/jobs/<job>` lists the PDF and cover letter.
6. Close the application browser tab.

Rules:

- Identifiers (SSN, date of birth and similar) are recorded as `[redacted]`. Pay and copy-only answers are `[withheld]`. Password inputs are never read.
- A job that is not `tailored` is refused with the list of what is missing. Run the tailor steps first. The manager's form does not appear for such a job at all.
- The manager's record is a tracker write, so it waits (409) while a headless run is active. An answer run and the Doctor check do not hold it back.
- The panel hides Record once the job is `applied` or later. A **Record as applied** tap on such a job is refused with 409 "already recorded".
- The older wording "Mark applied" in the extension README and in some error text means this same Record step. No button carries that label.
- Answers you typed yourself (for example employment-agreement questions) must be included. If the record misses them, tell Claude what you chose.

### 4.6 Check email and follow-ups

1. **Per job (manager):** job page **Check email**, or **Check email** on a Needs action row on the Dashboard. Billed: headless `/jf-check-email-job <job>`, default $3 and 30 turns. Confirm text says it reads Gmail for that company and never sends.
2. Before the run starts, the manager runs `uv run jf email-seeds <job> --json`. It refuses when the job has no company website and no known contact, and when the company is your current employer.
3. What a run may do (enforced by a hook): one fixed Gmail query (page size at most 20); file at most 10 messages; create at most 3 contacts and 3 drafts; change status at most once, only to `screen` or `interview`; run the guard at most 8 times. It never sends, labels, trashes or forwards.
4. Statuses `offer`, `rejected`, `accepted`, `declined`, `withdrawn`, `ghosted` and `applied` are never set by a run. The page prints the exact `uv run jf set-status <job> <status>` line for you.
5. Review what it filed. Drafts are in your Gmail Drafts; you send them yourself. A changed contact shows "Needs your review".
6. Undo a run's status change before you commit: `git restore tracker/jobs/<job>/job.md`, then `uv run jf index`. Contacts: run `git status tracker/contacts` first. `git restore tracker/contacts` reverts an edited contact; a new contact file is untracked, so delete it by hand (`git clean -n tracker/contacts` previews). Then `uv run jf index`.

| Task | Manager | Extension | CLI |
|---|---|---|---|
| Sweep one job | **Check email** | never available | manager only. Do not type `/jf-check-email-job` in a session: its caps are enforced only by the manager's runner hook. |
| Sweep everything | not available | not available | `/jf-check-email` (interactive; uses `uv run jf gmail-query replies` and `recruiters`) |
| Log a call or LinkedIn reply | **Add a message by hand** (job page, More) | not available | `/jf-log-response <job-id> <description>` or `uv run jf add-message <job> --direction D --channel CH --date YYYY-MM-DD --counterpart C --subject S --body-file F` |
| Add a contact | Contacts page is read-only | not available | `uv run jf add-contact --name N --kind KIND [--company C] [--email E] [--job JOB]` |
| Draft outreach | not available | not available | `/jf-outreach <contact name or new> [job-id]` (draft only; at most 120 words; never to colleagues at your current employer until both `profile/rules.md` (`Outreach cleared: yes`) and `profile/employer.json` (`outreach_cleared: true`) record that it is cleared) |

Never fan out Gmail work, and do not run an interactive `/jf-check-email` while a manager run is active.

### 4.7 Reminders: dismiss, snooze, followed-up, undo

Reminders appear in **Needs action now** on the Dashboard. Each action writes a history entry (history is owner-only and never leaves your machine in an export).

| Task | Manager | Extension | CLI |
|---|---|---|---|
| Dismiss a reminder | **Dismiss**, then **Save** | not available | `uv run jf dismiss <job> --reason "<why>"` |
| Dismiss and move the stage | **Dismiss**, press a chip, keep the box ticked, **Dismiss and mark <stage>** | not available | `jf dismiss`, then `uv run jf set-status <job> <status> --note "<why>"` |
| Snooze | **Dismiss**, choose **Snooze to**, pick a date or **+3 days** / **+1 week** / **+2 weeks** | not available | `uv run jf snooze <job> --to YYYY-MM-DD [--reason R]` |
| Log a follow-up | Job page, More, **Mark followed up** (7 days by default) | not available | `uv run jf followed-up <job> [--note N] [--next-due YYYY-MM-DD]` |
| Edit a reminder only | Job page, More, **Save reminder** | not available | `uv run jf update <job> --next-action X --due YYYY-MM-DD` |
| Undo | **Undo** in the Dismissed list on the Dashboard, or in the job page History (while the reminder is unchanged) | not available | `uv run jf undo <job> <entry>` |
| Calendar | **Add to calendar** downloads an `.ics`; nothing is sent | not available | not applicable |
| See what is due | the Dashboard | not available | `/jf-status` or `uv run jf status` |

Dismiss presets (chips under "Common situations"):

- **No response**: reason "No response", offers the stage `ghosted`.
- **Got a rejection**: reason "Got a rejection", offers `rejected`.
- **I withdrew**: reason "I withdrew", offers `withdrawn`.

Details:

- A chip fills Reason only when it is empty or still holds a chip's text. Reason is required (300 characters).
- The "Also mark as ..." box is ticked after a chip press, only when the move is allowed, and never for a snooze. A final stage adds "<Stage> is final: it cannot be changed back."
- Dismiss runs first, then the status change. If the status step fails, the reminder stays dismissed and the form says so.
- When a Check email run reports a rejection or withdrawal, the chip is picked and the reason filled, but the stage box stays unticked. Read the message before marking the job.
- Undo works only for a dismissal or snooze, and only while the reminder is still as that entry left it. A status move is not undone this way.
- Old jobs with no history: `uv run jf history backfill` (one-off; all or nothing).

### 4.8 The answer bank

`profile/answer-bank.yaml` holds standing application answers. `profile/application-answers.md` is generated from it; never hand-edit it.

| Task | Manager | Extension | CLI |
|---|---|---|---|
| List entries | **Answer bank** page (search box) | **Answers** tab (search box; question, key, labels and policy, never a value; the pay entry is not listed) | The Answer bank page. `uv run jf bank count` prints how many entries there are and how many hold no answer (numbers only). |
| See one value | **Show**, then **Hide** | **Copy** on a Review row or on an Answers tab entry (fetched at click time, one value per request, never kept) | The Answer bank page. `uv run jf bank show` also exists, but it prints every value, the pay entry included, and agents are blocked from running it. Run it only yourself, in a terminal window outside Claude Code, and never paste its output anywhere. |
| Add | **Add an answer** form | not available | `uv run jf bank add --key K --question Q --value V --policy P --label-text "<label>"` |
| Edit | **Edit**, then **Save** | not available | `uv run jf bank set <key> [--value V] [--policy P] [--label-text T]` |
| Remove | **Remove**, then **Confirm remove** | not available | `uv run jf bank remove <key>` |
| Re-render the markdown | automatic | not available | `uv run jf bank render` |
| Drift check | `jf validate` reports it | not available | `uv run jf bank check` (exit 1 on drift) |
| Match form labels | not available | Review step | `uv run jf bank resolve --fields labels.json [--ats V]` |

Policies: `fill`, `always-ask`, `never-fill`, `fill-if-preauthorised`. Only `fill` entries are typed into a form. The salary answer is a separate `comp: true` entry. Its value is kept in `<config>/jf-local/private-answers.yaml`, not in the bank file. It is never shown on the Answer bank page, never edited or removed by `jf bank set|remove`, never exported, and is typed only from an exact `jf bank resolve` match. The manager and `jf bank add|set|remove` refuse the comp entry and refuse any value equal to the comp figure. Bank files show unticked on the Commit page; tick them only when you mean to commit a bank change.

### 4.9 Commit and push

The manager commits for you through `jf git`. No diff is ever shown.

1. Click the git chip in the header (it reads "N changed · N to push · N behind"), or open the Commit page.
2. Review the ticked files. Tracker files start ticked. The two answer-bank files and a find run's scratch files start unticked. Files outside the allowlist (`tracker/`, `profile/answer-bank.yaml`, `profile/application-answers.md`, `research/learnings.md`) are listed and left alone.
3. Edit the one-line commit message if needed (5 to 120 characters).
4. Press **Commit and push (N files)**. **Push N commits** appears when commits are waiting and no file is ticked. The limit is 200 files at a time.
5. Open the PR and merge outside the manager:
   - `gh pr create --repo <you>/<repo>` (agents open the PR; they never merge). Name your own repository: your copy also has the public template as `upstream`, and a bare `gh` asks that one.
   - You merge it yourself after the CI checks (`test`, `site`, `local` and `extension`) are green, in GitHub or with `gh pr merge <N> --squash --repo <you>/<repo>`. (Merge a template update, `/jf-update`, with a merge commit instead: section 3.2.) If your repository's branch protection blocks you from merging your own pull request, GitHub offers an admin override; use it only on your own repository.
6. After the squash merge, delete the local branch and start the next session from a fresh `origin/main`. Check real drift with `git diff --stat origin/main HEAD`; the "N commits ahead" count lies after a squash.

| Task | Manager | Extension | CLI |
|---|---|---|---|
| Commit and push | Commit page | not available (the record step only prints a `git add` line) | `uv run jf git status`, `uv run jf git commit --paths-file F --message-file F`, `uv run jf git push`; or plain `git` on your session branch |

The commit and push refuse on `main`, `master` and a detached HEAD, never force, merge or open a PR, and refuse while a headless run (other than the Doctor check) is active. Session start: `uv run jf session start --prefix jobs` (it fetches `origin`, then branches off `origin/main`).

### 4.10 Doctor

Manager, **Doctor** page.

1. The **Free checks** table runs on open (**Check again** to rerun, cached 60 seconds). It covers uv, Node, git, Python, Chrome, the claude CLI, workspace and branch, GitHub login, PR and last deploy, extension pairing, case-study link checks, tracker validation, the answer bank and "Panel runs today". With the case-study site off (`site_url: null`) the last deploy, Cloudflare setup and case-study link rows each show OK with "the case-study site is off (site_url is not set); nothing to check", and nothing is asked of GitHub or the site. Status values: OK, Warning, Failing, Not checked. Nothing here uses Claude or changes a file.
2. **Check Gmail and Claude** is the billed check: one headless `/jf-doctor` run, one Gmail search for `newer_than:1d`, no message read. Default $0.50 and 8 turns, 3 minute timeout. Result saved as `doctor-last.json` outside the repo.
3. In a built server (`NODE_ENV=production`) the same check runs by itself once a day. See section 8 to turn it off.

CLI equivalents: `uv run jf validate`, `uv run jf bank check`, `uv run jf status`.

---

## 5. CLI reference

Invocation: `uv run jf [--root ROOT] <command> ...`. `--root` defaults to `$JF_ROOT`, else the current directory.

Exit codes: `0` ok. `1` findings or no match (guard, match, validate). `2` error, message on stderr. Never treat 2 as "no match". Set `JF_DEBUG=1` to see a traceback.

All `jf` commands are local and free. After any tracker change: `uv run jf validate; uv run jf index`. Never hand-edit `tracker/INDEX.md`.

### 5.1 Setup and health

| Command | What it does | Example |
|---|---|---|
| `jf onboard status [--json]` | The onboarding checklist `/jf-start` works from: the setup steps, 15 in all, each `done`, `todo`, `optional` or `unknown`; every `todo` or `unknown` step prints a `do:` line with the command that does it (`--json` has it too). Read-only and free. | `uv run jf onboard status` |
| `jf init --here --starter` | Write empty, valid starter files into this copy (never overwrites). With `jf init --starter <dir>` it writes them into another folder. | `uv run jf init --here --starter` |
| `jf init <dir>` | Scaffold a fictional example workspace. Ignores `--root`. | `uv run jf init ~/jf-demo` |
| `jf repo visibility [--json]` | Is this copy's GitHub repository `private`, `public`, `no-remote` or `unknown`? Exit 0 only for `private`. | `uv run jf repo visibility` |
| `jf upstream sync [--no-fetch]` | Merge the template's newest version into the current session branch. Never touches your data, never pushes. See 3.2. | `uv run jf upstream sync` |
| `jf help open [--port N]` | Open the manager's Help page when it is running. | `uv run jf help open` |
| `jf owner show --json` | Print the fields of `profile/owner.yaml` the manager and the site need (name, file stem, site address, contact links) as JSON. | `uv run jf owner show --json` |
| `jf employer check` | Check your current-employer block (`profile/employer.json`): exit 1 when it is invalid, or required and missing. | `uv run jf employer check` |
| `jf companies check [--json]` | Probe each company's job board in `research/companies.yaml`: `valid`, `invalid` or `unknown`; exit 1 on any `invalid`. | `uv run jf companies check` |
| `jf site status [--json]` | The case-study site's setup steps, each `done`, `todo`, `optional` or `unknown` (names only, never a secret). | `uv run jf site status` |
| `jf local [flags]` | Run the local manager and print the pairing token. | `uv run jf local --port 4827` |
| `jf setup check [--json]` | Read-only probe of uv, Node, npm, git, `gh` (and whether it is signed in), python3, Chrome, `claude`, dependencies and the port; exit 1 only when something required is missing (`gh` is required). | `uv run jf setup check` |
| `jf setup install [--with-tests]` | `uv sync` and `npm ci` (never `npm install`); `--with-tests` adds the extension and site. | `uv run jf setup install` |
| `jf extension info [--json]` | Extension folder, id (checked against the pinned one), minimum Chrome and the install steps. | `uv run jf extension info` |
| `jf extension open` | Open `chrome://extensions` in Chrome (macOS). | `uv run jf extension open` |
| `jf extension status [--json] [--no-fetch]` | After a `git fetch origin`, do the files Chrome loads match `origin/main`, and does Chrome have the extension from this folder, turned on? Exit 0 ready, 1 with next steps, 2 could not tell. | `uv run jf extension status` |
| `jf session start --prefix jobs\|feat\|docs` | Runs `git fetch`, refuses a dirty tree, then branches off `origin/main` with no upstream (so the manager can push it). | `uv run jf session start --prefix feat --topic skills` |
| `jf skills list [--markdown]` | Every `jf-` skill and command with its summary. | `uv run jf skills list` |
| `jf validate` | Check the tracker. Prints `warning:` lines that do not change the exit code. | `uv run jf validate` |
| `jf index` | Regenerate `tracker/INDEX.md`. | `uv run jf index` |
| `jf status` | Overdue, due-soon and waiting-on-you items. | `uv run jf status` |

### 5.2 Jobs and tracker

| Command | What it does | Example |
|---|---|---|
| `jf upsert --json J` | Add or merge one posting. Interactive sessions only. | used by `/jf-add-job` |
| `jf update <job> [--next-action X] [--due D] [--field k=v ...]` (see `--help` for the rest) | Edit fields (score, base_min, base_max, next_action_due, applied_on, contacts, score_reasons, urls). | `uv run jf update acme-vp --due 2026-11-07` |
| `jf set-status <job> <status> [--note N] [--via V] [--field k=v]` | Move a job along the allowed transitions. `--via` is manager, panel, check-email, cli or find-jobs. See `--help` for the rest. | `uv run jf set-status acme-vp applied --field apply_method=ats` |
| `jf score <job> --function F --company C --title T --location L --team M [--reasons-file F]` | Record subscores; `jf` computes score, band and pay check. | called by `/jf-score` |
| `jf match "<text>"` | Find jobs matching free text. Exit 1 when none. | `uv run jf match "acme vp"` |
| `jf fetch-posting <job> [--url U]` | Fill a job's empty `jd.md` from its Greenhouse, Lever or Ashby link. Free, no Claude, never replaces text that is there. Exit 1 when it could not. The manager does this by itself when you press **Generate** on such a job. | `uv run jf fetch-posting acme-vp` |
| `jf revalidate [--job J] [--json] [--no-fetch]` | For each open job: does its posting still answer, and does it still fit your title and location filters? Reports only, changes nothing, exit 1 on a finding. The manager's **Validate and recheck jobs** runs it with `jf validate`. | `uv run jf revalidate` |
| `jf contacts <company>` | List contact files at a company. | `uv run jf contacts Acme` |
| `jf add-contact --name N --kind K [--company C] [--email E] [--job JOB] [--new-only]` | Add or merge a contact. `--new-only` exits 1 on an existing one. See `--help` for the rest. | `uv run jf add-contact --name Jane Doe --kind recruiter --company Acme` |
| `jf add-message <job> --direction D --channel CH --date D --counterpart C [--subject S] [--body-file F]` | Log a message. Channels: phone, linkedin, email, ats-form. See `--help` for `--subject-first-line` and the rest. | see section 4.6 |

### 5.3 Reminders and history

| Command | What it does | Example |
|---|---|---|
| `jf dismiss <job> --reason R` | Clear a reminder and log it. | `uv run jf dismiss acme-vp --reason "No response"` |
| `jf snooze <job> --to D [--reason R]` | Move the reminder to today or later. | `uv run jf snooze acme-vp --to 2026-11-14` |
| `jf followed-up <job> [--note N] [--next-due D]` | Log a follow-up. Default next due is 7 days out. | `uv run jf followed-up acme-vp` |
| `jf comment <job> --note <text>` | Add a comment (up to 2000 characters) to any job, closed ones included. Nothing else on the job changes. The manager's job page **Comments** card does the same. | `uv run jf comment acme-vp --note "Called the recruiter"` |
| `jf undo <job> <entry>` | Reverse a dismissal or snooze, or delete a comment, by history entry index. | `uv run jf undo acme-vp 3` |
| `jf history backfill` | Add `reconstructed` history to jobs that have none. One-off. | `uv run jf history backfill` |

### 5.4 Finding jobs

| Command | What it does | Example |
|---|---|---|
| `jf candidates list [--run R] [--json]` | Undecided results. Never prints descriptions. | `uv run jf candidates list` |
| `jf candidates accept [--note N] <run> <item>` | Land an item as a job. | `uv run jf candidates accept 2026-10-31-find-ab12cd34 3` |
| `jf candidates ignore --scope posting\|company [--reason R] <run> <item>` | Put a posting or company on the ignore list. | `uv run jf candidates ignore --scope company <run> 3` |
| `jf ignore list [--json]` | Show the ignore list. | `uv run jf ignore list` |
| `jf ignore add --scope posting\|company --company W ... [--source-id ID] [--title W ...] [--url URL] (--reason R \| --reason-file F) --found-via V` | Add an entry by hand. `--source-id` is required for `posting` and refused for `company`. | `uv run jf ignore add --scope company --company Acme --reason "not a fit" --found-via manual` |
| `jf ignore undo <id>` | Remove one entry. | `uv run jf ignore undo <id>` |
| `jf fetch-ats [--company SLUG] [--candidates RUN]` | Pull ATS boards from `research/companies.yaml`. Use `--candidates` so results land as candidates. | `uv run jf fetch-ats --candidates <run>` |
| `jf criteria render` | Write the comp-free `profile/search-criteria.public.md`. | `uv run jf criteria render` |

### 5.5 Tailoring, links and rendering

| Command | What it does | Example |
|---|---|---|
| `jf tailor-finalize <job> --alias "<Company>"` | Guard, mint link, render PDF and cover text, set `tailored`. Never commits. With `site_url: null` it mints nothing, prints no `link:` line and needs no `case.yaml` or `link-intro.txt`. | `uv run jf tailor-finalize acme-vp --alias "Acme"` |
| `jf guard [--quiet-terms] <files...>` | Leak guard for outbound text. Term and currency check only. Prints `guard: clean`. | `uv run jf guard tracker/jobs/acme-vp/cover.md` |
| `jf render <html> [--pdf OUT] [--max-pages N] [--trusted]` | Render HTML to PDF in headless Chrome, locked down by default. | `uv run jf render resume.html --pdf out.pdf --max-pages 2` |
| `jf cover-pdf <job>` | Render `cover.md` to a PDF next to the resume. | `uv run jf cover-pdf acme-vp` |
| `jf link create [<job>] --alias A [--intro-file F] [--general]` | Mint a case-study link. Refuses without a valid `case.yaml`, `resume.md`, `cover.md`, `claims.md`. | `uv run jf link create acme-vp --alias "Acme" --intro-file intro.txt` |
| `jf link list` / `jf link revoke <token>` | List or permanently revoke links. With `site_url: null` the list's address column prints `-`. | `uv run jf link revoke <token>` |

### 5.6 Applying

| Command | What it does | Example |
|---|---|---|
| `jf ats-detect <job>` | Detect and store the ATS vendor. | `uv run jf ats-detect acme-vp` |
| `jf form-inventory <file.html> [--labels-only]` | Fields of a saved form as JSON. | `uv run jf form-inventory form.html --labels-only` |
| `jf apply-record <job> --fields-file F --method M [--date D]` | Record a confirmed submission. Does not commit. | see section 4.5 |
| `jf bank resolve\|add\|set\|remove\|render\|check\|count` | The answer bank (section 4.8). `jf bank show` also exists but prints every value, so agents are blocked from it; use the Answer bank page. | `uv run jf bank check` |
| `jf bank set-comp [--none]` | Type your salary figure into the private answers file (hidden input; refused without a terminal; run it yourself). With `--none` you type the word `none` instead, to record that you have no figure (also refused without a terminal; it never replaces a saved figure). | `uv run jf bank set-comp` |
| `jf bank privatize-comp` | Move a salary value that sits in the tracked bank into the private answers file and blank it. | `uv run jf bank privatize-comp` |
| `jf floors set\|restamp\|scan` | `set`: type your pay floors (hidden input, run it yourself). `restamp`: recompute every job's stored pay flag (counts only). `scan <paths>`: which tracked files hold a floor (paths only). | `uv run jf floors set` |

### 5.7 Git

| Command | What it does | Example |
|---|---|---|
| `jf git status [--json]` | Branch, upstream, ahead/behind, changed file names. | `uv run jf git status` |
| `jf git commit --paths-file F --message-file F` | Commit the listed allowlisted paths only. | normally the Commit page |
| `jf git push` | Push to `origin`, never forced. | normally the Commit page |

### 5.8 Site and export (mostly CI)

| Command | What it does | Example |
|---|---|---|
| `jf export --out site/data` | The only path for tracker bundles to reach the site. Fail-closed. `site/data/` is never committed. | `uv run jf export --out site/data` |
| `jf export-replay <job> --alias A --out FILE` | Regenerate `site/content/replay.json`. Remove rows only, never edit text, review, then commit. | see `--help` |
| `jf leak-check --data DIR --dir DIR` | Scan built site output for leaks. Runs in CI. | run by CI |

### 5.9 Internal: used by runs, rarely typed

| Command | Used by |
|---|---|
| `jf candidates new-run`, `add`, `score`, `finish`, `suggest-link` | Find runs (plumbing). `new-run` and `finish` are also typed for the free board pull in 4.1. |
| `jf tailor-guard <job>` | `/jf-tailor-headless` (its guard) |
| `jf email-seeds <job> [--json]` | The manager before Check email |
| `jf answer-request <job>`, `answer-guard <job> <n>`, `answer-status <job> <n>`, `answer-edit <job> <n>` | The answer run (4.4a): the manager writes the request and checks the draft; `answer-guard` is the only `jf` command the run itself may call |
| `jf gmail-query alerts\|recruiters\|replies` | `/jf-find-jobs`, `/jf-check-email` |
| `jf state get\|set <key> [value]` | `/jf-find-jobs`, `/jf-check-email` (cutoff times) |
| `jf linkedin-ids [source]` | `/jf-find-jobs` (alert email parsing) |
| `jf form-plan request\|values\|check\|status\|edit\|resolve\|clear` | Plan with Claude (4.4b): the manager writes the request and checks the plan; `check` and `values` are the only `jf` commands the run itself may call |
| `jf apply-run new\|form\|request\|ask\|wait\|answer\|status\|set-state\|clear` | Apply with Claude (4.4c): the manager starts a run and passes your answers on; `form`, `ask` and `wait` are the only `jf` commands the run itself may call. Not for use by hand. |
| `jf fill-plan --fields F [--ats V]` | The extension and manager |
| `jf local-data` | The manager (comp-masked JSON; do not paste its output into shared text) |
| `jf comp "<text>"` | Parses a posted pay range. For editing `jf`, never for outbound text. |
| `jf link sql`, `jf link pdfs` | Deploy |

---

## 6. Slash commands reference

Type these in a Claude Code session in this repo. Interactive commands bill your Claude usage. Headless commands start only through the manager's runner and never commit, push or send. Type `/jf-` to see them all, or ask `/jf-help`.

| Command | What it does | Mode |
|---|---|---|
| `/jf-start` | The guided first session, in the order of `uv run jf onboard status`: machine and private repository, a session branch, starter files, your facts, search criteria, companies, your salary figure (or none), standing answers, the current-employer block, validate, a commit and push of the setup branch (you open the pull request and merge it), then a first scored search. Resumes from the checklist. | interactive |
| `/jf-setup` | Check that this machine can run the manager (uv, Node, git, gh, Chrome, Claude Code, dependencies, port) and install what is missing. | interactive |
| `/jf-local` | Start the local manager without printing its sign-in link or pairing token (for your copy or the fictional demo). You invoke it yourself. | interactive |
| `/jf-extension` | Install and pair the Chrome extension (unpacked) and fix Not paired, Token rejected or "jf local is not running". You invoke it yourself. | interactive |
| `/jf-session` | Start a working session on a clean branch off fresh `origin/main`. | interactive |
| `/jf-profile` | Update your profile later: import a newer resume, add a fact, edit an archetype resume or change your search criteria. | interactive |
| `/jf-bank` | Add or edit standing answers, and learn new ones from a form you just filled. | interactive |
| `/jf-companies` | Add, prune or retier the target companies in `research/companies.yaml`, then check each board answers. | interactive |
| `/jf-revalidate` | Recheck open jobs: does the posting still exist, still fit the filters, what does it score now. Asks before changing a status. | interactive |
| `/jf-update` | Merge the latest Steadyhand version into your copy on a session branch, run the tests, summarise what changed. | interactive |
| `/jf-site-setup` | Guided, resumable setup of the optional case-study site on Cloudflare. | interactive |
| `/jf-help` | Answer questions from the docs, say what is left to set up, open the manager's Help page, or list the skills. | interactive |
| `/jf-status` | Runs validate, index, status. Prints problems first. | interactive |
| `/jf-add-job <url or "paste">` | Add one job via `jf upsert`; offers `/jf-score`. | interactive |
| `/jf-score <job-id\|new>` | Judge five subscores, check pay, record with `jf score`, ask pursue or skip. | interactive |
| `/jf-find-jobs [all\|ats\|gmail\|linkedin]` | Default `ats gmail`. Lands candidates, never jobs. | interactive |
| `/jf-tailor <job-id>` | Needs `pursue` (a `scored` job is moved to `pursue` first). Drafts, guards, reviewer agent, mints link after approval, renders PDF, sets `tailored`. | interactive |
| `/jf-apply <job-id>` | Needs `tailored`. Walks the application, fills from the bank, hands over before Submit. You invoke it yourself (it is not model-invokable). | interactive |
| `/jf-outreach <contact\|new> [job-id]` | Draft up to 120 words, guard, Gmail draft or LinkedIn text. You invoke it yourself. | interactive |
| `/jf-log-response <job-id> <description>` | Log a call or LinkedIn reply, update status if implied, validate, index, commit, push. | interactive |
| `/jf-check-email` | Sweep Gmail, classify, file, update status, draft replies. | interactive |
| `/jf-find-jobs-headless <run-id>` | One mode per run: alerts, boards, free, score, link or links. Default $4 and 60 turns. | headless |
| `/jf-tailor-headless <job-id>` | Drafting half of `/jf-tailor`; leaves `{{CASE_LINK}}` for `jf tailor-finalize`. | headless |
| `/jf-check-email-job <job-id>` | Per-job contained email sweep (limits in 2.9 and 4.6). | headless |
| `/jf-answer-headless <job-id> <n>` | Draft one answer to one application question (4.4a). Default $1 and 12 turns. Do not type it: the manager writes the request first. | headless |
| `/jf-form-plan-headless <job-id> <n>` | Plan one application form: reads a scanned form inventory, writes a plan and drafts in the job's `form-plans/<n>/` folder. Default $1.50 and 20 turns. Do not type it: the panel's Plan with Claude starts it (4.4b). | headless |
| `/jf-apply-headless <job-id> <n>` | Fill one application form in Chrome while you follow it in the panel (4.4c). Default $5 and 120 turns. Do not type it: the panel's Apply with Claude starts it. | headless |
| `/jf-doctor <run-id>` | One Gmail search, one result line. | headless |

---

## 7. Extension reference

Panel layout, top to bottom: header (the panel's title reads "Steadyhand", then the status line and **Help**), an **Apply | Answers** switch, then numbered steps, then a collapsed **More**. **Apply** is the numbered steps; **Answers** swaps them for the answer-bank list (see "Answers tab"). One solid (primary) button shows at a time.

Primary button by state:

- **Generate** or **Approve documents** while the job is at `pursue`.
- **Fill and attach** before a fill.
- **Record application** after a fill finished (a refused attach does not count), or after you tick the already-submitted box.
- **Record as applied** while the Looks submitted banner is up.
- None once the job is recorded.

### Apply with Claude

Above the numbered steps, for a `tailored` job that was not sent yet (4.4c).

| Control | What it does | When it refuses |
|---|---|---|
| **Apply with Claude** / **Apply again with Claude** / **Start** | Asks Chrome for the form's site, then starts the billed run. Names the people you know at the company first. | Job not `tailored`, link not live, a LinkedIn link, another run going on, or the day's `JF_EXT_APPLIES_PER_DAY` used up. |
| **Use this**, **Use and remember**, **Skip** | Answer a question Claude asks; all questions shown together go together. | Off while the answer is empty. **Use and remember** is not offered for pay, legal or personal questions. |
| **Confirm for this form** / **I'll do it myself** | Selects your saved legal answer after you read the form's full wording, or leaves it to you. | No Confirm for a question too long to show whole. |
| **I need the page** / **I'm done** | You take the page (after 5 seconds), then give it back. You turn each page this way. | A pay field that has an answer keeps Claude out of that page. |
| **Stop** | Ends the run. What is filled stays on the page. | none |

### Step 1: Job

| Control | What it does | When it refuses |
|---|---|---|
| (auto match) | Shows company, title, status and how it matched (apply URL, posting URL, ATS job id, company name, or your pick). | Two matches at one level means no match. |
| Picker, **Search company or title** | Lists up to 50 jobs. Pick one, then **Confirm** or **Cancel**. | A pick on a job with no apply URL also sets it in the tracker (a file change you commit later). |
| **Add this page as a job** | Opens a form (Company, Job title). **Yes, add it** stores one candidate for review; **Not now** cancels. Free. | LinkedIn pages ("LinkedIn pages are never read or added from the panel"); non-http pages; a page already a candidate; daily cap `JF_EXT_PAGES_PER_DAY`. |

### Step 2: Documents

| Control | What it does | When it refuses |
|---|---|---|
| **Generate resume and cover letter** / **Generate again** | Two-step: **Yes, generate** / **Not now**. Starts a billed tailor run. | Only for `pursue`. Joins the queue when 3 tailor runs, 4 runs in all, or a run of another kind (other than a link search for a different job) are active. Counts against `JF_EXT_RUNS_PER_DAY`. |
| **Cancel** | Stops the current drafting run of that job, whoever started it. | none |
| **Open** | Shows a draft or final file as plain text. | "That file is too large to open here." |
| **Approve documents** | Two-step: **Yes, approve** / **Not now**. Runs the free finalize. Waits up to 330 seconds. | Only shown when all six drafts exist (four with the site off: `case.yaml` and `link-intro.txt` are not needed). Busy while another run is active. |
| **Check again** | Re-checks that the case-study link is live. Not shown with the site off (the manager would answer "the case-study site is off"). | "Still not live: <reason>". |
| **Open in manager** | Opens the job's documents section in the manager, in a new tab. | none |
| **Download** (resume and cover letter files) | Saves the file in the browser's download folder under its own name, no Save as dialog. | The manager refuses, with its reason, unless the job is `tailored`, its record is clear and (when the site is on) its case-study link is live. Only `<file stem>-Resume-*.pdf` and `<file stem>-Cover-Letter-*.pdf` or `.txt`. |
| **Show in Finder** | Asks the manager to reveal that file in the job folder (macOS only). The panel never sees the path. | Not on macOS ("unsupported"), or the file is missing. |
| **Copy path** | Copies the full path of that one file to the clipboard, for an upload dialog. Never shown, never kept. | Same gate as Download. |

Every manager link in the panel (the matched job's name, **Open in manager** beside a pick, the **Manager** link on a tab row, this one) opens with `chrome.tabs.create`, and only to an address under the paired server. A plain link from the side panel would not carry the manager's session cookie and would land on Forbidden. You must be signed in to the manager in this browser. Moving to the new tab can clear a job pick you have not confirmed.

### Step 3: Fill and attach

| Control | What it does | When it refuses |
|---|---|---|
| **Fill and attach** | Attaches resume and cover letter, rescans, fills exact matches, stops. | Files attach only when the job is `tailored`, readiness is clear, and (when the site is on) the link is live; otherwise the rest still runs and the panel says why. Refused on LinkedIn. |
| **Allow <host>** | Shown when the page embeds a large form frame from a host that is not a known application system ("This page embeds a form from <host>"). Asks Chrome for access to that one site, then scans again. | Never offered for a small frame, a LinkedIn frame or a non-`https` address; never asks for all sites. Known application systems are asked for by Fill and attach itself. |
| **Plan with Claude** | Two-step: **Yes, plan it**. Starts a billed form-plan run (4.4b) that plans every field and file slot; shows the plan row by row. **Cancel plan** stops it, **Plan again** redoes a plan that failed its check. | Only for a `tailored` job whose upload gate is clear. Never on LinkedIn. A form of more than 150 fields or 20 file slots is refused. Counts against `JF_EXT_FORM_PLANS_PER_DAY`. A form with a label that holds a withheld value is refused whole. |
| **Fill with plan** | Attaches the files the plan names, then types, picks and puts in the rows of the checked plan, and reports each row. Presses only the planned answers, ticks nothing, submits nothing. | Enabled only for a plan whose state is `ready` (questions answered, drafts approved). A field the page no longer has is skipped as stale and nothing is typed there. |
| **Plan the rest** | Shown after Fill with plan. The same two steps as Plan with Claude, for the fields that are still empty and not yours: new questions, or the next step of a form. | Says so and starts nothing when no such field is left. Counts against `JF_EXT_FORM_PLANS_PER_DAY`. |
| **Skip the cover letter (resume only)** | Attaches only the resume. | none |
| **Scan page and plan** / **Rescan page** | Read-only scan of fields. Does not touch file inputs. | Works on LinkedIn (read-only). |
| **Fill N exact match(es)** | Fills exact matches without attaching files. | Refused on LinkedIn. Not offered at zero matches. |
| **Check again** (link refusal) | Skips the 60 second cache and rechecks. | There is no override. |

Attach limits: only `<file stem>-Resume-*.pdf` and `<file stem>-Cover-Letter-*.pdf` or `.txt` already in the job folder; regular files only; 10 MB maximum; a PDF must start with `%PDF-`; a field that already holds a file is never replaced; a file input that is not clearly a resume or cover-letter slot is listed under "Attach these yourself".

### Step 4: Review

| Control | What it does | When it refuses |
|---|---|---|
| Tags: **Will fill**, **Copy only**, **Suggested match**, **Fill yourself** | Shows how each field is handled. | n/a |
| **Copy** | Fetches the answer at click time, copies it, shows "Copied". The clipboard is not auto-cleared. | No Copy on comp or non-`fill` suggested matches. |
| **Overwrite** (Skipped section) | Replaces a differing value on the page. | Refused on LinkedIn. |
| **Rescan** (Skipped section) | Use when "the page changed since the scan". | none |
| **Draft answer** (under a free-text question the bank cannot answer) | Two-step: **Yes, draft it**. Starts a billed answer run (4.4a) and shows the draft in an editable box. | Only for a job at `pursue` or later and not closed. Counts against `JF_EXT_ANSWERS_PER_DAY`. A draft that touched a withheld value is held and never shown. |
| **Check my edit** | Re-checks the text you edited. Text that really differs from Claude's is your own: the claims checks are skipped, the rest still run. | Off until you change the text. Takes a slot of `JF_EXT_ANSWER_CHECKS_PER_DAY` before it runs (a full day is a 429). |
| **Put in field** | Types the checked draft into that one text box or text area on your press. | Off until the draft passes the check and is unedited since. Never a checkbox, never on LinkedIn; a field the page no longer has says to rescan. |

### Step 5: Record

| Control | What it does | When it refuses |
|---|---|---|
| Checkbox **I already submitted this application in the browser** | Enables the record button. | none |
| **Details** line, with ATS, Method, Cover letter and Requisition id | Overrides for the record. The line and the three selects are always on screen and follow each change. Cover letter `file` needs the cover `.txt` in the folder. | 409 when the cover file is missing. |
| **Record application** | Posts the answers to the manager (`jf apply-record`). Does not commit; shows the `git add` line. | Job not tailored ("This job is not tailored yet. Missing:"); already recorded; a second click while running does nothing. "Nothing to record yet" when the page holds no field value. |
| **Record the saved answers** | After "Nothing to record yet", when Fill and attach kept a copy of the form: records those answers, read before Submit (the same record as the Looks submitted tap). | Same tick box and refusals as Record application. Pay and copy-only answers are never in the copy. |
| **Record without field values** (with **Add an answer**) | After "Nothing to record yet" (a thank-you page): records the resume and cover letter you pick, the method, and up to 20 answers you type, as your own rows, not read back. | Off until the box is ticked, and while the folder has no resume PDF or more than one. A pay answer is left out and the panel says so. The page address is not saved as the job's link. |

### Answers tab

- The **Answers** side of the switch lists the answer bank: each entry's question, key, the other labels it is asked under, its policy and whether a value is stored. A search box narrows the list by key, question or label. **Try again** reloads it after an error.
- It never lists a value, and the pay entry is not in it.
- **Copy** on an entry with a stored value fetches that one value at the click, writes it to the clipboard and drops it. Nothing is kept in the panel.

### Looks submitted banner

- Starts only after a **Fill and attach** run saved a snapshot. Watches that tab for 30 minutes on the same site.
- **Record as applied** records the saved pre-submit read-back. **Not now** snoozes the banner for that address. **Close** after success.
- Detection alone records nothing. It can miss a confirmation (new tab, other site) and can fire on a lookalike page. Fall back to Step 5.

### More

| Control | What it does |
|---|---|
| **Connection** | Server and Token fields; **Save and test**; **Test connection**. |
| **Find jobs** | **Check job alert emails**, **Search company job boards**, **Search the web for...** (each billed; confirm with **Yes, run it** or **Not now**), **Cancel**, **Reload results**, per result **Add**, **Ignore posting**, **Ignore company**, and **Open Find jobs in manager**. |
| **Application tabs** | Open tabs matched to a job with their state (not started, in progress, applied). Click to focus. |

### Opening from the manager

The job page **Apply** button asks the extension to open the application in a new tab. It works only from the exact paired `http://127.0.0.1:<port>` page. If Chrome refuses to open the panel, the toolbar icon shows a "!" badge; click it to open the panel, then press **Scan page and plan** and Fill yourself.

### Never in the extension

- No Submit, no presses on the page beyond the planned answer options, no checkboxes or consents, no comp answers.
- Never starts Check email or the Doctor.
- Never commits or pushes.
- Talks only to the paired `http://127.0.0.1:<port>`.
- Does not read a frame it was not allowed into: a large form frame on an unknown host waits for your **Allow <host>** press, and a frame inside a frame is not found.
- Never types a drafted answer without your **Put in field** press.

### On LinkedIn

**Fill N exact matches**, **Overwrite**, **Fill and attach** and **Add this page as a job** all refuse. **Scan page and plan** works read-only. Use the job's company application page instead (find it with **Find application link**).

### Help

**Help** in the header, and the small "i" beside each step, open the packaged help page in a full tab. It makes no network call.

---

## 8. Settings and limits

Environment variables you may set:

| Variable | Default | Effect |
|---|---|---|
| `JF_ROOT` | current directory | Workspace folder for `jf`. |
| `JF_CHROME` | auto-detected Chrome | Chrome binary for rendering. |
| `JF_CONFIG_DIR`, else `XDG_CONFIG_HOME`, else `~/.config` | `~/.config` | Holds `jf-local/pair-token` and `jf-local/runs/` (logs: 10 newest plus 2 newest Doctor logs). |
| `JF_RUN_BUDGET_USD` | per kind (below) | Per-run budget override. Valid: greater than 0, at most 50; otherwise ignored. Raises or lowers the tailor, Check email and Find jobs caps; can only lower the Doctor's, the answer run's and the form-plan run's. |
| `JF_RUN_MAX_TURNS` | per kind (below) | Per-run turn cap. Valid: integer 1 to 200; otherwise ignored. Raises or lowers the tailor, Check email and Find jobs caps; can only lower the Doctor's, the answer run's and the form-plan run's. |
| `JF_EXT_RUNS_PER_DAY` | 8 | Panel-started billed runs a day (tailor and find share it). Maximum 100. `0` or a bad value turns them off. |
| `JF_EXT_ANSWERS_PER_DAY` | 20 | Panel **Draft answer** runs a day (billed, counted apart from `JF_EXT_RUNS_PER_DAY`). Maximum 100. `0` or a bad value turns them off. The slot is reserved before the run starts; a question withheld whole is refused and still uses one; a full day is a 429. The manager's own **Answer a question** has no daily count. |
| `JF_EXT_ANSWER_CHECKS_PER_DAY` | 60 | Panel **Check my edit** presses a day (each takes a slot before the check runs, none is given back; counted apart from the drafts). Maximum 500. `0` or a bad value turns panel checks off. The manager's own **Check again** has no daily count. |
| `JF_EXT_APPLIES_PER_DAY` | 10 | Panel **Apply with Claude** runs a day (billed, at most $5 each, counted apart from the others). Maximum 50. `0` or a bad value turns them off. |
| `JF_EXT_FORM_PLANS_PER_DAY` | 20 | Panel **Plan with Claude** runs a day (billed, counted apart from the run and answer counts). Maximum 100. `0` or a bad value turns them off. |
| `JF_EXT_PAGES_PER_DAY` | 50 | Panel "Add this page as a job" a day (not billed). Maximum 500. `0` or a bad value turns it off. |
| `JF_DOCTOR_SCHEDULE` | on | Daily billed Doctor check. Unset, `1` or `on` keeps it; `0`, `off` or any other value turns it off. Production build only. |
| `JF_DEBUG` | off | `1` prints the traceback instead of exit 2. |

The launcher and runner set other `JF_*` variables themselves (ports, tokens, run nonces). Do not set them.

Per-run budgets (defaults from `local/lib/runner-config.ts`; whether the real `claude` CLI enforces them is unverified, see `docs/local/README.md`):

| Run | Budget | Turns | Timeout |
|---|---|---|---|
| Tailor (Generate) | $5 | 40 | 20 minutes |
| Check email (per job) | $3 | 30 | 20 minutes |
| Find (alerts, boards, free, score, link) | $4 each run (an alerts search can start a scoring run and a link lookup after it, each with its own $4 cap) | 60 | 20 minutes |
| Plan with Claude (one form) | $1.50 | 20 | 8 minutes |
| Apply with Claude (one form) | $5 | 120 | 90 minutes |
| Doctor (billed check) | $0.50 | 8 | 3 minutes |
| Answer (one drafted answer) | $1 | 12 | 5 minutes |

What is billed (uses Claude usage):

- Generate resume and cover letter.
- Check email.
- Find application link.
- Draft answer (panel) and Answer a question (manager).
- Plan with Claude (panel).
- Apply with Claude (panel or job page).
- Find jobs: Check job alert emails, Search company job boards, Search the web for..., Score.
- Check Gmail and Claude (Doctor), including the automatic daily run.
- Every interactive slash command.

What is free:

- Approve documents, Check again, Doctor free checks, Add this page as a job, Add and Ignore, all tracker edits (stage, dismiss, snooze, follow-up, undo, messages), the answer bank and the panel's Answers tab, Download, Show in Finder and Copy path, Commit and push, Apply, Fill and attach, Fill with plan (the planning is billed, the fill is not), Record (in the panel and in the manager), `jf upstream sync` and every other `jf` command.

Other limits:

- Up to 3 tailor runs at once, each on a different job; more wait in a queue (held in the manager's memory, lost on restart). **Find application link** goes beside them, up to 4 runs in all, one per job; when there is no place it says so and you press again. Searches, Check email and the Doctor check run alone: one starts only when no run is active, and a tailor request made meanwhile waits in the queue. The run activity panel lists every run with its steps and cost until you dismiss it.
- Answer runs go beside the others: up to 2 at once (a third waits), none of them holds a tracker write back, and they are not in the run activity panel.
- Tracker writes in the manager answer 409 "Claude is working on <job>; wait or cancel." while a run is active (an answer run or the Doctor check does not count). Wait or cancel.
- The panel's daily run cap counts Generate and the Find searches. Approve documents does not take a slot, and Draft answer has its own count.
- The panel's `confirm: true` flag is a protocol guard, not proof of a click. Anyone with the pairing token can start runs up to the cap.
- Find runs open at most 10 pages in link mode, 20 in web search. A description stays at most 20000 characters; at most 100 items a call and 500 a run.
- LinkedIn browsing: read-only, your existing Chrome session, at most 25 detail pages per run, stop on any login wall, captcha or checkpoint.

---

## 9. Guardrails: what the system never does

- Never sends email. Gmail `create_draft` only. No send, reply or forward.
- Never clicks Submit on an application. Never clicks LinkedIn Easy Apply, Connect, Message or Follow. LinkedIn Apply only when it hands off to an external company ATS.
- Never reads `profile/private-comp.md` or your private answers file (`<config>/jf-local/private-answers.yaml`), which hold your pay notes, salary figure and floors. Both are git-ignored and never committed. The salary answer goes in only from an exact bank match, and only `jf` reads the file. Two `jf` commands can print the figure: `jf bank show` and, when you set the comp entry's policy to `fill` (the starter ships `always-ask`), `jf bank resolve` ([privacy.md](privacy.md)).
- Agents are blocked from `jf bank show`, which prints every bank value (a best-effort deny). Use the Answer bank page.
- Never ticks terms, SMS opt-ins, conflict-of-interest, AI-use, employment-agreement or post-employment questions, and never sees passwords. A saved truthfulness certification, criminal-history, I-9 or at-will answer may be selected in a live session, only after you say yes to that form's exact wording. A plain privacy-notice acknowledgment may be ticked when the bank allows it.
- Never invents numbers or titles. Every outbound claim traces to `profile/fact-sheet.md`.
- Never puts the private motive for the search, your current employer's internal documents or unreleased figures in any file.
- Never contacts colleagues at your current employer about joining until both `profile/rules.md` (`Outreach cleared: yes`) and `profile/employer.json` (`outreach_cleared: true`) record that it is cleared. `jf validate` reports a problem when they disagree, and a mismatch also stops Check email.
- Agents never merge to `main`, push to `main`, force-push or delete branches. You merge your own pull requests (section 4.9).
- Headless runs never commit, push or send. The extension never commits or pushes.
- `jf export` is fail-closed. `site/data/` is never committed. `local/` and `extension/` are never deployed.
- Project settings deny Gmail send/reply/forward, iMessage reply, `gh pr merge`, force-push, `jf bank show`, reads of `private-comp.md`, the private answers file and the pairing token, edits of the private answers file and the pairing token, and `claude -p` or `claude --print` from Bash (so an agent cannot start an uncontained headless run). These are best-effort backstops, not a security boundary: a Python or Node subprocess, an odd spelling or a `$JF_PRIVATE_ANSWERS` path outside a `jf-local` folder gets past them. If a deny blocks a step, stop and tell the user.
- The Submit guard (`scripts/hooks/apply_guard.py`) is a backstop too. For any browser tool other than Claude in Chrome it denies every click, mouse, tap, drag and key press, every script, and every typing call with a submit flag or a checkbox, radio or dropdown choice in a form fill that names its field type, and allows read-only calls. It judges by tool name, so it does not catch a driver such as computer use, Selenium or WebDriver, a scripted fetch POST, spaces typed while a button has focus, a dropdown set by a chrome-devtools fill (it names no field type) or a ticked certification checkbox. Use Claude in Chrome for apply work and watch the form yourself.

---

## 10. Troubleshooting

| Symptom | Fix |
|---|---|
| Manager does not start: "port 4827 on 127.0.0.1 is already in use" | Stop the other process, or pass `--port` and set the same server in the panel. After a hard kill: `lsof -nP -iTCP:4827 -sTCP:LISTEN`. |
| "nothing ... proved to be the local manager within 60s" | Re-run `uv run jf local --rebuild`. |
| Pages answer a bare 403 | Use the exact URL the launcher printed (with `?t=`). A tab from an earlier launch has a dead token. Open on `127.0.0.1`, not a different host. |
| Pair page does nothing | It must be open on `http://127.0.0.1:<port>/pair`, not `localhost`. The extension must be installed and enabled. |
| Panel says "Not paired" | Pair (section 3, step 8). |
| Panel says "Token rejected: re-pair" | The token changed (often `--rotate-token`). Re-pair from the Pair page or paste the current token into More, Connection. If it happens right after install with a restricted Site access setting, report it. |
| Panel says "jf local is not running: start it with `uv run jf local`" | Start the manager. Check the server address matches. |
| Extension behaves like old code after a `git pull` | Reload it on `chrome://extensions`. The files load as they are; there is no build. |
| Panel run button says Claude is busy, or the manager gives 409 | Another headless run is active. Wait or press **Cancel**. Check Doctor if nothing seems to be running ("check `ps -p <pid>` first" appears after a hard kill). |
| Generate says the job has no posting text | Jobs found through a LinkedIn alert arrive with a link and no text. When one of the job's links is a Greenhouse, Lever or Ashby posting, Generate reads it first. Otherwise paste the posting into the job's `jd.md` (or run `/jf-find-jobs linkedin`) and press Generate again. |
| Generate or Check email unavailable | The `claude` CLI is not on PATH, or a command or settings file is missing. The Doctor page names what is missing. |
| Check email refuses: "no company website" | Add the posting link on the company's own site, or a contact, then retry. Jobs at your current employer have no run at all. |
| Approve documents fails | Chrome missing (set `JF_CHROME`), or the guard found a problem in a draft. Fix the draft and retry. A second run changes nothing if it already succeeded. |
| Fill and attach does not attach files | The job must be `tailored`, readiness clear, and the case-study link live. Merge, wait for the deploy, then **Check again**. With the case-study site off there is no link and that condition is skipped, so a refusal means `tailored` or readiness. |
| Fill and attach, Overwrite or Add this page refuses | You are on LinkedIn. Use the company's own application page. |
| Panel finds few or no fields | The form may be in an iframe. Press Scan page and plan, or Fill and attach, again: a known application system is asked for in that click. If the Fill section says "This page embeds a form from <host>", press **Allow <host>**. A frame inside a frame is not found: fill it yourself. |
| Open in manager lands on Forbidden | Sign in to the manager in this browser (use the exact link `jf local` printed). Reload the extension after a pull: the panel now opens manager links with `chrome.tabs.create`, so an old copy still shows the plain-link behaviour. |
| Record application says "Nothing to record yet" | The page has no fields (a thank-you page). Use **Record the saved answers** if it shows, else **Record without field values**, or **Record application** on the manager's job page. |
| Download, Show in Finder or Copy path refused | The job must be `tailored`, its record clear and its case-study link live (with the site off, no link condition): merge, wait for the deploy, then **Check again**. Show in Finder works on macOS only. |
| Record application refused | The job is not tailored (list shown) or already recorded. On the manager's job page the form is absent for a `pursue` job: approve its documents first. |
| Draft answer or Check my edit answers 429 | The day's panel count is used up (`JF_EXT_ANSWERS_PER_DAY` for drafts, `JF_EXT_ANSWER_CHECKS_PER_DAY` for checks). Use the manager's **Answer a question** box, or wait for the next day. |
| An edited answer seems unchecked | Text that really differs from Claude's is your own: the claims checks are skipped, the other checks still run. Undo the edit to bring every check back. |
| `uv run pytest` fails in `test_site_overlay.py` naming one of your companies | The company's name is an ordinary word that the shipped pages also use. Add the name, in lower case and on its own line, to `profile/gate-common-words.txt` in your copy. |
| The manager looks like old code after a `git pull` | Nothing to do: `uv run jf local` rebuilds a stale build by itself. `--rebuild` forces one. |
| Application link did not save | "The application link was not saved while Claude is working": set it on the job page later. |
| Commit page refuses | You are on `main`, `master` or a detached HEAD. Restart `jf local` without `--no-branch`, or branch first. It also refuses while a headless run is active. |
| `jf` exit 1 | Findings or no match (guard hits, validate errors, `match` found nothing). Read the output. |
| `jf` exit 2 | Real error; message on stderr. Rerun with `JF_DEBUG=1` for a traceback. |
| `jf validate` warns about no apply link | A `pursue` or `tailored` job has no `apply_url` and no non-LinkedIn posting link. Save or confirm a link. A search-suggested link does not count until you confirm. |
| `jf validate` warns about no history | Run `uv run jf history backfill` once. |
| `jf validate` reports a leftover find-jobs scratch file (`posting-<n>.json`, `mail-<n>.txt`, `link.txt`, `request.json`) | A run crashed. `uv run jf candidates finish <run>` removes them, or delete the named file. |
| `jf validate` reports Check email scratch files (`messages/inbox-*.txt`, `draft-*.txt`) | Delete them, or start the manager: it sweeps them at start. |
| `jf validate` reports bank or criteria drift | `uv run jf bank render` or `uv run jf criteria render`. |
| `jf validate` reports a missing or duplicated resume PDF | `uv run jf link pdfs` names the alias. Re-render so exactly one `<file stem>-Resume-*.pdf` exists. |
| Push rejected | `git fetch origin && git merge --no-edit origin/main` on the session branch, resolve, push. Never rebase shared history. |
| Two sessions or branches conflict on discovered jobs | Merge the earlier branch's pull request first, then branch from fresh `origin/main` (`uv run jf session start`). |
| `/jf-update` stops with a conflict | The last update was probably squash-merged. Merge update pull requests with a merge commit (section 3.2); for the conflict now, merge by hand with the agent's help. |
| `jf validate` or Check email says `profile/rules.md` and `profile/employer.json` disagree about outreach | Make them agree: `profile/rules.md` is the authority and must carry `Outreach cleared: yes` (or `no`; only the words yes and no count, anything else reads as no) whenever `employer.json` says `outreach_cleared: true`. Run `uv run jf employer check`. |
| `jf onboard status` shows a step `unknown` | `unknown` means `jf` could not tell (for example `gh` is signed out). Fix that and run it again. |
| `jf local-data` or a manager page fails with exit 2 about the private answers file | Type your salary figure once in your own terminal window: `uv run jf bank set-comp`, or `uv run jf bank set-comp --none` if you have no figure (section 3.1). |

Tests, when you change code:

- `uv run pytest -q`
- `(cd extension && npm test)`
- `(cd local && npm run typecheck && npm test && npm run build)`

What automated tests cannot cover is a real Chrome, a real application form and a live Cloudflare deploy. If something there behaves differently from this guide, believe the screen and report it (see `CONTRIBUTING.md`).
