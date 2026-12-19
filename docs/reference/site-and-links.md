# Case-study site and links: commands and lifecycle

Read this before you mint, revoke or change a case-study link, the dossier or the site export. The Cloudflare setup, the deploy
gate and revoking a link are in `docs/site/runbook.md`. `AGENTS.md` keeps the short rules.

## Deploys

`main` is the only branch that deploys the site, and only once `SITE_DEPLOY_ENABLED` is `true`. A push to `main` touching
`tracker/**`, `site/**`, `jobfinder/**`, `pyproject.toml`, `uv.lock`, `profile/fact-sheet.md`, `profile/confidential-terms.txt`,
`profile/resumes/**`, `profile/owner.yaml` or the deploy workflow redeploys. The deploy workflow's `paths` must not list `local/`
or `extension/`. With `site_url: null` in `profile/owner.yaml` the site is off: no company link is minted and the case-study
checks that need one are skipped.

## Commands

- `uv run jf link create|revoke|list|sql|pdfs`: case-study links.
  - `link create <job>` refuses unless the folder holds a valid `case.yaml`, `resume.md`, `cover.md` and `claims.md`.
  - `link create --general --alias "<where shared>"` mints a company-free link that serves the master resume.
  - Intros are outbound text and go through the guard.
  - Every active link needs exactly one `<file stem>-Resume-*.pdf` (master `resume.pdf` for general) by deploy time: `link pdfs`
    lists them and fails, naming the alias, when one is missing or duplicated; `jf validate` reports it.
  - A company link may also have one `<file stem>-Cover-Letter-*.pdf` in its folder: `link pdfs` lists it too (R2 key: a hash of
    the token and `:cover`), the deploy uploads it, and the case page offers **Download cover letter (PDF)** on its Cover letter
    tab (two such files fail; none means no cover download).
  - The case page saves downloads as `<file stem>-Resume-<Company>-<Role>.pdf` and
    `<file stem>-Cover-Letter-<Company>-<Role>.pdf` (plain letters, digits and hyphens; a general link keeps
    `<file stem>-Resume.pdf`); the files in the job folder keep their names.
  - `link sql` carries links and dossiers.
- `uv run jf export --out site/data`: the only path for tracker bundles to reach the site. `jf export-replay` and `jf link sql`
  carry the replay and link rows, all guarded. It is fail-closed, and `site/data/` is never committed.
- `uv run jf export-replay` regenerates `site/content/replay.json`. Procedure: regenerate, then remove rows only (never edit
  text), then the person reviews, then commit. The committed file is a reviewed subset; a bare re-run resurrects vetoed rows.
- `uv run jf leak-check` runs in CI after every site build.
- `scripts/site-preview.sh` previews your real links locally (steps in `docs/site/runbook.md`, section 11). `/mc` cannot run
  locally (signed Cloudflare Access login, no bypass by design).

## Link lifecycle

Company and general links; the commands are in the runbook, sections 9 and 10.

1. **Mint** with `uv run jf link create` only after `case.yaml` (authored by `/jf-tailor`; `show_system: false` there leaves
   the How row, the system section and the diagram route off that one link's page), `resume.md`, `cover.md` and `claims.md` are
   approved (general link: `--general --alias "<where shared>"`).
   - Alias, intro and dossier text are guarded outbound text.
   - The generic page describes the job-search system by design: share a general link with recruiters and referrers, never as a
     public post where current colleagues will see it.
   - A company page reads Why, Highlights, Fit and Documents, then two closed rows: the dated timeline ("How this application
     moved") and the system (diagram, numbers, rules). `show_system: false` removes both rows, and the general link keeps its
     Now text and shows the same two closed rows.
   - The Highlights bullets are outbound text: `jf` parses them from the job's `resume.md` (`jobfinder/highlights.py`),
     city-strips them and passes them through the outbound guard in the dossier (`highlights_json`, nullable, database migration
     `0006_highlights.sql`), and `jf draft-preview <job> --doc case` carries them as `highlights`. A row written before the
     migration, or a resume with no `Highlights for <role>` heading, renders without the row and never answers 404.
   - After a change to the page or the dossier, rebuild every active link's dossier (`uv run jf link sql`) and preview each with
     `scripts/site-preview.sh` before the deploy.
2. **Application not yet submitted:** place the printed URL in `resume.md` (also `resume.html` and the cover), then render the
   PDF once, after the URL is in place. **Application already submitted:** do not edit `resume.md`, `resume.html`, `cover.md` or
   the PDF; the job folder must keep exactly what the employer received (Application record, rule 1). The URL goes into
   follow-up outreach. General links need no job folder.
3. **Commit** on the session branch, push and open a PR to `main` (the deploy runs after the person merges):
   `tracker/links.yaml` plus the job folder (company) or the master resume (general). A missing or duplicated PDF fails
   `jf validate`; `jf link pdfs` is the backstop. `jf validate` also builds every active link's dossier in memory, so a guard
   hit or a surviving city in a twin fails locally and in CI, not first at deploy.
4. **Gate, BEFORE the application is uploaded or submitted:** `curl -sI "<site_url>/c/<token>?preview=1"` and
   `curl -sI "<site_url>/c/<token>/resume.pdf?preview=1"` (`site_url` from `uv run jf owner show --json`) must both return
   `200`. There is no override. The link goes live only after the merge and deploy; the manager's Check again re-tests both
   addresses (two HEAD requests, 200 required, cached 60 seconds).
5. **To revoke:** `uv run jf link revoke <token>`, then commit and push. Revocation is permanent; a new link means a new token.

## Media

Media on the site (video, images) is checked frame by frame for company names before it ships; guards cannot see pixels.
