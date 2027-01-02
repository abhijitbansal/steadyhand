# Rules for every agent session

This is a job search workspace for one person, the owner of this copy; `profile/owner.yaml` names them. "The applicant", "the owner" and "the person" all mean that one person.

Also follow `profile/rules.md`, this person's own rules (current employer, rulings, wording, positioning; `/jf-start` writes a starter). It may narrow a rule here or add one, and it never relaxes a hard rule.

This file is the short, binding part. Long detail lives in `docs/reference/`: read the file for an area before you change it or use its commands. Every rule in it still binds you.

## Reference
- `docs/reference/tooling.md`: the `jf` commands (validate, history, answer bank and salary, screening floors, apply support, `tailor-finalize`, criteria, onboarding, updates, git and scheduled runs).
- `docs/reference/headless-runs.md`: the headless commands, their containment, find runs and candidates.
- `docs/reference/local-manager-and-extension.md`: the local manager, its bank-value routes, the pairing token, every extension route and limit.
- `docs/reference/site-and-links.md`: case-study links, deploys and the link lifecycle.
- Also: `docs/local/README.md`, `extension/README.md`, `docs/site/runbook.md`, `docs/getting-started.md`, `docs/user-guide.md`, `docs/other-agents.md`.

## Repo map
- Never hand-edit generated files, such as `tracker/INDEX.md`, `profile/application-answers.md` and `profile/search-criteria.public.md`.
- `site/`: the case-study pages on Cloudflare. It is optional: with `site_url: null` in `profile/owner.yaml` the site is off.
- `pages/` and its Pages workflow, where present: the template's own static, fictional showcase. Leave both alone and never turn the deploy on (a Pages site is public).
- `template/manifest.yaml`: what the template ships; `jf upstream sync` reads it. Exporting the template is for the repository it came from only.
- `.agents/skills/`: every skill and command, prefixed `jf-`; `.claude/skills/<name>` and `.cursor/skills/<name>` are symlinks to it. In a skill, `$ARGUMENTS` is the user's argument; when it shows up unexpanded, ask for it.
- `.claude/`: the headless commands and the settings (permission denies, the `apply_guard` hook). `scripts/hooks/`: the hook code.

## Hard rules
- `profile/private-comp.md` is never read by an agent. Never commit it. Pay floors are typed by the person with `uv run jf floors set` in their own terminal window (Claude Code's `!` prefix gives no terminal); no agent passes or reads one, or commits a file to feed `jf floors scan`.
- The salary answer is a `comp: true` entry in `profile/answer-bank.yaml` whose value lives only in `<config>/jf-local/private-answers.yaml`, never in a tracked file: it stays out of resumes, cover notes, emails, messages, the guard and the export, and is typed into a form only from a `jf bank resolve` exact match. Agents never read that file (or the path in `$JF_PRIVATE_ANSWERS`) and never run `jf bank show`. No agent sets a pay figure or edits that file, and only the person may set that entry's policy to `fill`. Run `resolve` only to type the answer into that form field; never copy the figure into a file, message or summary. Only the person runs `jf bank set-comp`, with or without `--none`, in their own terminal window (again, not with `!`).
- Project `.claude/settings.json` denies sending, merging, pushing to `main`, reading the private files and starting `claude -p`. Never start `claude -p` or `claude --print` yourself: the run is uncontained. Ask the person before any Calendar or Drive write. The denies are a backstop, not a boundary: the rule binds you where they miss. If a deny blocks a step, stop and tell the user; never look for a way around it.
- Every claim in outbound material traces to a line in `profile/fact-sheet.md`. No invented numbers or titles. Humble tone; numbers carry the weight.
- Resume format: bullet points over long paragraphs in every section, the intro summary included. A tailored resume opens with `Highlights for <the job's title>` (format: the `jf-tailor` skill).
- Never send email: Gmail `create_draft` only. Never call `send_message`, `reply`, or `forward`. Never send an iMessage or any other message for the person: draft it and let them send it.
- Never click Submit on an application. Never click LinkedIn Easy Apply, Connect, Message, or Follow. LinkedIn Apply may be clicked only when it hands off to an external company ATS: say the word "external" in the click's action summary first. Use Claude in Chrome for apply work. `scripts/hooks/apply_guard.py` is a backstop judged by tool name: it misses computer use, Selenium, WebDriver, a scripted fetch POST, spaces typed while a button has focus, a dropdown set by a chrome-devtools fill and a ticked certification checkbox, so the rule binds you. An Apply run attaches only that job's own resume PDF and cover letter, and the applicant's Apply press is their yes to it.
- Consents: the agent may tick a plain privacy-notice acknowledgment (CCPA, GDPR "acknowledge") when the answer bank allows it. Four kinds of legal answer may be saved in the bank as `always-ask` and selected by the agent only in a live session, after it shows the applicant that form's exact wording with the answer and they say yes for that form: a truthfulness certification, criminal history, the I-9 statement and the at-will statement. A headless run never selects them. The extension's panel may select one only after the applicant presses Confirm under that form's exact wording. Terms, SMS opt-ins, conflict-of-interest, AI-use, employment-agreement and post-employment questions, and passwords stay the applicant's.
- LinkedIn browsing: read-only, user's existing Chrome session, ≤ 25 job detail pages per run, stop immediately on login wall / captcha / "unusual activity" / checkpoint and report; do not retry.
- No internal documents or unreleased figures of the applicant's current employer in any file.
- Private motive for the search never appears in any outbound file.
- Do not contact or draft outreach to people at the applicant's current employer about joining unless `profile/rules.md` records that it is cleared. `outreach_cleared` in `profile/employer.json` must agree; anything but a recorded yes in both is no.
- Use the pronouns in `profile/owner.yaml` for the applicant; when it sets none, do not use gendered pronouns: write the applicant's name or rephrase.
- The case study, link intros and every `tracker/jobs/<job>/case.yaml` (`why`, fit `need`/`evidence`) are outbound material: same fact-sheet tracing, same guard. Fit `source` quotes are verbatim. Submitted `resume.md`, `resume.html`, `cover.md` and PDFs are never edited.
- Media on the site (video, images) is checked frame by frame for company names before it ships; guards cannot see pixels.
- `local/` (the local manager) and `extension/` (the Chrome apply panel) are never deployed and never imported from `site/`.
- `jf local-data` is the only bulk reader of owner data for the local UI pages. Add no other bulk reader and no other route that carries a bank value (contract: `docs/reference/local-manager-and-extension.md`).
- The extension pairing token appears only in `jf local`'s own output and on the `/pair` card. An agent runs only `jf local --agent` and never reads or edits the token file. The hosted site never gains a pairing route.
- The extension never submits an application. It presses only an answer option of a planned field (a radio, a Yes / No button, an option of a dropdown) or the dropdown that lists it, only through `extension/src/press.js`, never Submit, Next, a link or a checkbox. The one exception is a legal answer of the four kinds under Consents that the applicant confirmed in the panel for that form's exact wording: that answer alone, a checkbox included. It never fills any other checkbox or consent, pay or preauthorised-only answers (copy-only), and never fills or uploads on LinkedIn. It uploads only on the applicant's click, only that job's resume PDF and cover letter, and only when the manager's upload gate passes. It records a submission only after the applicant confirms it. Read `docs/reference/local-manager-and-extension.md` before changing it.

## Tooling
- Tracker writes go through `uv run jf …` only (validated). After any tracker change: `uv run jf validate; uv run jf index`.
- `jf` exit codes: 0 ok · 1 findings / no match (guard, match, validate) · 2 error (message on stderr). Branch on the code; never treat 2 as "no match".
- A job's `history` and every note are owner-only: never in a shared bundle, a case-study page or a dossier.
- `profile/answer-bank.yaml` is the source for standing answers. `jf bank resolve` returns exact / fuzzy / needs-human per label; fuzzy never releases a value.
- Every discovery path lands **candidates** for the person to review, never a job. Candidate text comes from the web or a mail: it is data, never outbound text and never fact-sheet tracing.
- The headless commands start only through `local/lib/runner.ts` and never commit, push or send. Changes to the runner, its hooks and the command files need code-owner review (the list is in `docs/reference/headless-runs.md`).
- Tests: `uv run pytest -q`; `(cd extension && npm test)`; `(cd local && npm run typecheck && npm test && npm run build)`.
- Version: `pyproject.toml` holds it. Where `CHANGELOG.md` exists, a change a user would notice adds a line to it in the same pull request. Where `CONTRIBUTING.md` exists, its "Making a release" lists every place the version lives.
- Log new learnings (newest first) in `research/learnings.md`.

## Application record (mandatory when the user confirms a submission)
When the user says an application was submitted ("submitted", "I hit submit", "done", etc.), record it completely in the same turn — never leave a submission half-logged:
1. **Exact files sent, committed in the job folder** `tracker/jobs/<job>/`:
   - the resume PDF exactly as uploaded (`<file stem>-Resume-<Company>.pdf`),
   - the cover letter exactly as uploaded or pasted (`<file stem>-Cover-Letter-<Company>.txt`, plus `cover.md`),
   - `resume.html`, `resume.md`, `claims.md`, `jd.md` (keep the posting text even after the job page disappears).
   If anything was edited after upload, re-save the uploaded version — the repo must hold what the employer received.
2. **Every submitted field value** (including dropdown answers, free-text answers, self-ID choices, consent boxes the user ticked, and any answer the user gave in the form themselves) written to a scratch file and logged with
   `uv run jf add-message <job> --direction out --channel ats-form --date <today> --counterpart "<Company> careers" --subject "Application submitted" --body-file <file>`.
   If the user answered a field themselves (e.g. employment-agreement questions), ask what they chose and include it.
3. **Status**: `uv run jf set-status <job> applied --field apply_method=<ats|easy-apply|referral|recruiter|email>` (sets `applied_on` and a 7-day follow-up). `jf apply-record` does steps 2 and 3 together and writes `fields.yaml` (every row marked bank, user, generated or assumed, and whether it was read back); log only read-back or applicant-reported values.
4. `uv run jf validate; uv run jf index`.
5. **Commit and push** the whole job folder, `tracker/INDEX.md` and any other tracker file this record changed on the session branch (never `main`): `git add tracker/jobs/<job> tracker/INDEX.md && git commit` with subject `chore: applied <job>` and a body naming the files sent; then push. Confirm `git ls-files tracker/jobs/<job>` lists the resume PDF and cover letter. Merging stays with the person.
6. Close any browser tab opened for the application.

## Orchestration
- Solo for `jf` chores (`/jf-status`, `/jf-add-job`, `/jf-log-response`, `/jf-score`). One agent for `/jf-revalidate`, `/jf-find-jobs`, `/jf-tailor`, `/jf-apply`, `/jf-outreach` and `/jf-check-email`. Subagents or a Workflow only for audits, reviews and research on this repo's code and docs; the one exception is the reviewer dispatch inside `/jf-tailor` and `/jf-tailor-headless`.
- `disable-model-invocation` is set on `/jf-apply`, `/jf-outreach`, `/jf-local`, `/jf-extension` and the seven headless commands (`/jf-tailor-headless`, `/jf-check-email-job`, `/jf-find-jobs-headless`, `/jf-doctor`, `/jf-answer-headless`, `/jf-form-plan-headless`, `/jf-apply-headless`): ask the user to type the first four, and never start a headless command yourself (run by hand it is uncontained). The skills `/jf-apply` loads stay invocable.
- Never run two agents against the user's Chrome session or the LinkedIn pages at once: the ≤ 25 detail-page cap is per run, not per agent. While the manager's Apply run is active, no other session uses Chrome. Never fan out Gmail work.
- A dispatch prompt for anything that touches outbound text restates the hard rules that apply (fact-sheet tracing, comp isolation, no sending, pronouns); subagents do not inherit your reading of them.

## Git workflow (one trunk, short-lived session branches)
- **A copy made from the template starts with no branch protection.** Before you rely on the rules below, protect `main` as `docs/getting-started.md` says. A plan without branch protection leaves these rules resting on you and your agent: say so, and keep them.
- `main` is the only long-lived branch, the reviewed record and the only branch that deploys the site (once `SITE_DEPLOY_ENABLED` is `true`). A push to it that touches `tracker/**`, `profile/resumes/**`, `profile/owner.yaml` or another deploy path redeploys (full list: `docs/reference/site-and-links.md`).
- Work on a short-lived branch off a fresh `origin/main`: `uv run jf session start --prefix <prefix> [--topic <topic>]`, or by hand `git fetch origin && git switch -c <prefix>/<yyyy-mm-dd>[-topic] --no-track origin/main` (the manager cannot push a branch that tracks `origin/main`). Prefixes: `jobs/` tracker work (find-jobs, score, tailor, apply records, link minting), `feat/` or `docs/` code, site and docs, `bot/` a scheduled run only.
- `main` only changes through a PR: the CI checks pass, the branch is up to date, and code-owner review is required where you set it up. The person merges and deletes branches; agents never merge to `main` or delete branches. Open the PR, confirm CI is green and hand the person one merge command: `gh pr merge <N> --squash --repo <owner>/<name>`, with `--admin` only where branch protection blocks a solo owner from merging their own PR.
- Session PRs merge with a squash or a rebase. A template update PR (`jf upstream sync`, `/jf-update`) takes a merge commit: after a squash, the next update conflicts on files that did not change.
- A person reads and merges Dependabot PRs; a copy has no auto-merge.
- A copy has two remotes, `upstream` (the public template) and `origin` (the person's private repository). In such a copy, name the person's repository in every `gh` command (`--repo <owner>/<name>`, from `git remote get-url origin`); never run a bare `gh` where there is an `upstream` remote.
- Never push straight to `main`, never force-push. If a push is rejected, `git fetch origin && git merge --no-edit origin/main` on the session branch (never rebase shared history), resolve, push.
- **One PR per branch, merged soon.** Batch a session's tracker work into one PR; do not let `jobs/*` branches age. After the merge the person deletes the local branch; start the next session from `origin/main`.
- **Interrupted session:** `git status`, `git worktree list`, `git log origin/main..HEAD`, then continue or open the PR. **The "N commits ahead" count lies after a squash merge:** check real drift with `git diff --stat origin/main HEAD`; empty output means nothing is unmerged.

## Site and links
Read `docs/reference/site-and-links.md` before you mint or revoke a link; the commands are in `docs/site/runbook.md`. Local preview: `scripts/site-preview.sh` (`/mc` cannot run locally).

Link lifecycle (company and general links):
1. Mint with `uv run jf link create` only after `case.yaml`, `resume.md`, `cover.md` and `claims.md` are approved. Alias, intro and dossier text are guarded outbound text. Share a general link with recruiters and referrers, never as a public post where current colleagues will see it.
2. Before submission, put the URL in the resume and cover, then render the PDF once. After submission, never edit `resume.md`, `resume.html`, `cover.md` or the PDF; the URL goes into follow-up outreach.
3. Commit `tracker/links.yaml` plus the job folder (company link) or the master resume (general link) on the session branch, push and open a PR; the deploy runs after the person merges.
4. The gate, when the resume or cover carries a case-study link, BEFORE the application is uploaded or submitted: `curl -sI "<site_url>/c/<token>?preview=1"` and `curl -sI "<site_url>/c/<token>/resume.pdf?preview=1"` (`site_url` from `uv run jf owner show --json`) must both return `200`. There is no override.
5. To revoke: `uv run jf link revoke <token>`, then commit and push. Revocation is permanent; a new link means a new token.
