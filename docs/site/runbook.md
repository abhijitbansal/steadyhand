# Site runbook: your case-study site (example address: build.example.com)

The case-study site is optional and ships switched off. This runbook sets it up. Wherever it says `<your domain>` or `build.example.com`, use the address you choose; the address is `site_url` in `profile/owner.yaml` (a template copy keeps `site_url: null` until the site is on). `uv run jf owner show --json` prints it. Steps marked **(you)** need you: logins, your registrar, Cloudflare dashboard clicks. Agents prepare them, then stop and ask.

The guided way: `/jf-site-setup` walks these steps one at a time from `uv run jf site status` (read-only: each step `done`, `todo`, `optional` or `unknown`, secrets by name only), so you can stop and pick up again at any point. This runbook is the reference it works from. A tickable version of the same steps is `docs/site/setup-checklist.html` (open it in any browser; ticks are saved in that browser).

Deploys are gated. `.github/workflows/deploy-site.yml` runs its `deploy` job only when repo variable `SITE_DEPLOY_ENABLED` is `true` AND the ref is `refs/heads/main`. Until the variable is set, every deploy run shows **skipped**. That is expected, not a failure. The Cloudflare API token is scoped to the individual wrangler steps, not the whole job.

The pages show your name and contact links from `profile/owner.yaml` (`display_name`, `contact_email`, `website`, `linkedin`, `file_stem`) through `uv run jf export`; a link left `null` is left out, and `contact_email` must be one plain address (`name@example.com`: `uv run jf validate` refuses a list, a query, a space or a colon, and the page makes a `mailto:` link only for one such address). The story, the "How it works" text and the example run in `site/content/` start as the template's fictional ones (Jordan Example): replace them with your own (see "Replay" and "The How it works diagram").

**Porting to another host.** The site is built and tested only on Cloudflare's free tier. A port to Vercel, Netlify or similar means replacing: the Worker runtime (the app is built for Cloudflare Workers with OpenNext, `site/open-next.config.ts` and `site/wrangler.jsonc`); the D1 database (`jf link sql` emits D1 SQL); the R2 bucket for the PDFs (`jf link pdfs` lists the R2 keys); Cloudflare Access, which guards the private `/mc` dashboard and whose login the Worker verifies itself (section 4 and the `ACCESS_*` Worker secrets); and the deploy workflow `.github/workflows/deploy-site.yml`. None of this is covered by tests on another host.

## Records to recreate (only when you move a domain's DNS to Cloudflare)

Skip this section for a domain whose DNS is already on Cloudflare, and for a `*.workers.dev` address. Before moving a domain, capture what it serves now, read-only, and compare with what Cloudflare imports:

```bash
dig +short <your domain> A
dig +short <your domain> AAAA
dig +short <your domain> MX
dig +short <your domain> TXT
dig +short www.<your domain> CNAME
dig +short <selector>._domainkey.<your domain> TXT   # your mail provider's DKIM selector, if you use one
dig +short NS <your domain>
```

Write the answers in a table (name, type, value, proxy status) and keep it until the move is verified. Notes that hold for any domain:

- `dig` prints a long TXT value (a DKIM key) as several quoted chunks; it is one value, so join the chunks with no spaces.
- Not every name has every record type; empty is a legitimate answer for AAAA, CAA or `_dmarc`. Record what is absent too.
- The Worker's custom-domain route creates the record for the site's own host (for example `build`); nothing exists for it before the first deploy.
- Re-run the `dig` commands just before the cutover, in case the zone changed.

## 1. Prerequisites (you)

Create a Cloudflare account (free plan), then:

```bash
(cd site && npx wrangler login)
```

`wrangler login` is also needed for "Revoke immediately" below.

## 2. DNS migration (you; custom domain only)

1. Add `<your domain>` as a site on the Free plan in the Cloudflare dashboard.
2. Compare the imported records with the table you captured. Cloudflare imports web rows as **Proxied** (orange cloud). A record that must stay as it is (for example an A or CNAME to GitHub Pages, whose certificate GitHub renews itself) should be **DNS only** (grey cloud). MX and TXT are always DNS only and must be identical. Ignore the "not fully protected" prompt (it nudges you to proxy).
   Prove the copy before switching: for each type you captured, compare `dig +short <TYPE> <name> @<your current nameserver>` with the same query against your assigned Cloudflare nameserver. Require the output to be non-empty as well as equal (empty equals empty is a false match).
3. DNSSEC: check first with `dig +short DS <your domain> @a.gtld-servers.net` (and `whois -h whois.verisign-grs.com <your domain> | grep -i dnssec`). If a DS record exists, disable DNSSEC at the registrar before the switch and re-enable it from Cloudflare afterwards.
   At the registrar, replace your current nameservers with the two Cloudflare names from the activation page; never mix providers. The registry updates within minutes (`dig NS <your domain> @a.gtld-servers.net`), public resolvers can lag for hours, and mail and any old site keep working meanwhile because both zones serve identical records. Wait for Cloudflare to show Active. To roll back, re-enter your old nameservers.
4. Verify:
   ```bash
   dig +short NS <your domain>   # expect *.ns.cloudflare.com
   curl -sI https://<your domain> | head -1   # expect HTTP/2 200 if the domain already serves a site
   ```
   Then send a test email to an address on the domain.

A `*.workers.dev` address needs no DNS move: skip this section, keep `site_url` set to that address, and read the note on `workers_dev` in section 8 first.

## 3. D1 and the address (you)

Needs `wrangler login`.

```bash
(cd site && npx wrangler d1 create jf-site)
```

Copy the printed `database_id` into the existing `DB` entry of `site/wrangler.jsonc` (the template ships a placeholder there), then commit it on a session branch and open a PR to `main`. Answer **no** if wrangler offers to add the binding itself: it reformats the file and adds a duplicate D1 entry with the binding name `jf_site`; fix with `git checkout site/wrangler.jsonc` and set only the id.

Then set the address in the same file. For a custom domain, add one `routes` entry (`{ "pattern": "<your domain>", "custom_domain": true }`) and keep `workers_dev` false; the template ships no route. Set `site_url` in `profile/owner.yaml` to `https://<your domain>` (no path).

## 3b. R2 bucket for the PDFs (you)

Needs `wrangler login`. R2 must be enabled first, at account level in the dashboard (Storage & databases, then R2 object storage, or `dash.cloudflare.com/?to=/:account/r2/overview`); until then the command fails with `code: 10042` ("Please enable R2 through the Cloudflare Dashboard"). Enabling R2 may ask for a payment method on the Cloudflare account; the free tier (10 GB, 1M class-A operations a month) is expected to cover this use (no cost has been measured).

```bash
(cd site && npx wrangler r2 bucket create jf-site-docs)
```

The Worker binds the bucket as `DOCS` (`site/wrangler.jsonc`). Objects are keyed by `sha256(token)`; no key is a token. The deploy uploads one object per active link from `uv run jf link pdfs`.

## 4. Zero Trust (you)

Zero Trust now lives under "Cloudflare One". The team name is auto-generated and can be changed under Settings; decide it before the Worker secrets, because the team domain is `<team>.cloudflareaccess.com`. One-time PIN is normally already on (Settings, Authentication). Policies are reusable and created first (Access controls, Policies, Add a policy): `owner-only` (Allow, Include Emails = your email plus any shared viewers) and `everyone-bypass` (Bypass, Include Everyone). Then create three self-hosted Access applications on `<your domain>` (Access controls, Applications) and attach the policies:

| App | Path | Policy |
|---|---|---|
| `jf-site` | (empty, whole host) | `owner-only`: **Allow**, include Emails = your email plus shared viewers. Session 24h. Copy the **Application Audience (AUD) tag** (app, Additional settings, AUD tag). |
| `jf-case` | `c` | `everyone-bypass`: **Bypass**, include Everyone |
| `jf-static` | `_next/static`, `favicon.ico` (two destinations on one app) | `everyone-bypass` |

Access applies the most specific path application, so the Bypass on `/c` wins over the whole-host Allow.

The bypassed paths must exactly mirror `BYPASSED` in `site/e2e/site.spec.ts`: `/c/*`, `/_next/static/*`, `/favicon.ico`. If a page starts fetching another path, add it to both the e2e list and an Access Bypass app, or the case study breaks for logged-out visitors.

## 5. API token and GitHub secrets (you create the token)

Create a custom token with: Account > Workers Scripts: Edit; Account > D1: Edit; Account > Workers R2 Storage: Edit; Zone (`<your domain>`) > Workers Routes: Edit; Zone > DNS: Edit. The account id is the 32-character string in any `dash.cloudflare.com/<id>/...` address (also in `wrangler whoami`). It is not secret; the token is, so run these yourself and never paste the token into a chat or a command line:

```bash
gh secret set CLOUDFLARE_API_TOKEN --repo <you>/<your-repo>
gh secret set CLOUDFLARE_ACCOUNT_ID --repo <you>/<your-repo>
```

Run these in your own terminal window (Claude Code's `!` prefix gives no terminal). A copy has two remotes, `upstream` (the public template) and `origin` (your repository), and `gh` without `--repo` asks the template or refuses with "multiple remotes". Naming your repository, or running `gh repo set-default <you>/<your-repo>` once, avoids that for this section and the next.

The workflow passes the token only to the wrangler steps (D1 migrations, links sync, R2 upload, deploy).

## 6. Enable and first deploy

Deploys stay **skipped** until the variable is set:

```bash
gh variable set SITE_DEPLOY_ENABLED --body true --repo <you>/<your-repo>
gh workflow run deploy-site.yml --ref main --repo <you>/<your-repo>
gh run watch --repo <you>/<your-repo>
```

The deploy job fails while `site/content/story.json` or `site/content/chrome.json` still holds the template's fictional text ("Jordan Example", "Example Co"); write your own first (`uv run jf site status` lists it as the "story" step). It also fails while `site/content/replay.json` still contains the word "fixture" (the template's placeholder replay says so in its `alias`). Export your real replay first (see "Replay"). It also fails at "Build the D1 sync SQL", before anything remote is written, while `tracker/links.yaml` is missing or empty, so mint and push at least one link (section 9) before the first deploy. That step builds every dossier (guard, city check, lost-twin check) before the D1 migration runs. It fails at `jf validate` first when a linked job folder is missing its `<file stem>-Resume-*.pdf` (or holds two); "List PDFs for R2" is the backstop, and fails before anything remote is written. A `workflow_dispatch` from any other ref is skipped by the branch lock.

## 7. Worker secrets

After the first deploy creates the Worker (non-secret config values can be piped in: `printf %s '<value>' | npx wrangler secret put <NAME>`):

```bash
(cd site && npx wrangler secret put ACCESS_TEAM_DOMAIN)   # bare host: <team>.cloudflareaccess.com
(cd site && npx wrangler secret put ACCESS_AUD)           # AUD tag from jf-site
(cd site && npx wrangler secret put OWNER_EMAIL)          # your email, the one the owner-only policy allows
```

`ACCESS_TEAM_DOMAIN` must be the bare host: no `https://`, no trailing slash. Anything else is treated as misconfigured and every `/mc` request returns 403.

## 8. Smoke

```bash
curl -sI https://<your domain>/mc | head -3          # 302 to <team>.cloudflareaccess.com
curl -sI https://<your domain>/c/notARealToken_xxxxxxxxxxxx | head -1   # 404
curl -sI https://<worker>.<account-subdomain>.workers.dev/ | head -1   # your workers.dev URL: must not serve the site (workers_dev = false)
```

With a custom domain, `workers_dev` is off on purpose: Access protects only `<your domain>`, so a workers.dev address would be a second public door the login wall does not cover. Do not use it as a workaround. If you choose a `*.workers.dev` address instead of a custom domain, `workers_dev` is true and that address is the site, with no login wall unless you add one: protect it with Access as Cloudflare documents for workers.dev, and check that `/mc` redirects to the login before you share any link.

**A new hostname can be unreachable for a while.** The record for the site's host is created by the Worker's custom-domain route during the deploy. A resolver that asked before then caches "no such domain". Test meanwhile with `curl --resolve <your domain>:443:<ip from dig @8.8.8.8> ...`, or point the machine at 8.8.8.8 temporarily (`networksetup -setdnsservers Wi-Fi 8.8.8.8 9.9.9.9`; undo with `empty`).

## 9. Day-to-day

- **New per-company link:** the job folder must hold a valid `case.yaml`, `resume.md`, `cover.md` and `claims.md` (`/jf-tailor` produces them). Then:
  ```bash
  uv run jf link create <job> --alias "<Company>" --intro-file <file>
  ```
  Alias, intro, `why` and the fit rows pass the outbound guard; every fit `source` must be a verbatim fact-sheet quote. A finding exits 1 and creates nothing. The printed URL is `https://<your domain>/c/<token>`. Tokens never start with `-`. For an application not yet submitted, put the URL in the resume and cover, then render exactly one `<file stem>-Resume-<Company>.pdf` into the folder. For an application already submitted, do not edit `resume.md`, `cover.md` or the PDF: the folder keeps exactly what the employer received, the page serves those documents as they are, and the URL goes into follow-up outreach. Either way the deploy needs exactly one PDF (`jf validate` reports it as a finding and fails the deploy first; `jf link pdfs` fails before any remote write when it is missing or duplicated, naming the alias). Commit `tracker/links.yaml` and the job folder, push; the deploy syncs the link and its dossier to D1 and uploads the PDF to R2.
- **New generic link** (no company; for recruiters and referrers):
  ```bash
  uv run jf link create --general --alias "Recruiters" [--intro "<one line>"]
  ```
  It serves your master resume (`master_resume_dir` in `profile/owner.yaml`: its `resume.md` and `resume.pdf`). The intro is optional. The page describes the job-search system by design, so share the link with recruiters and referrers, never as a public post where your current colleagues will see it.
- **PDFs:** `uv run jf link pdfs` prints `<pdf_key>\t<path>` per active link, plus a second line keyed by `sha256(token + ":cover")` when a company link's folder holds one `<file stem>-Cover-Letter-*.pdf` (`jf tailor-finalize` renders it; `jf cover-pdf <job>` makes one for an older link). The deploy runs it before any remote write and uploads every line. `/c/<token>/cover.pdf` serves the cover PDF; downloads are named `<file stem>-Resume-<Company>-<Role>.pdf` and `<file stem>-Cover-Letter-<Company>-<Role>.pdf`. Migration `0005_cover_pdf.sql` adds `dossiers.cover_pdf_key`.
- **Highlights row:** a company page shows the tailored resume's `Highlights for <role>` bullets (parsed by `jobfinder/highlights.py` from the job's `resume.md`, city-stripped and passed through the outbound guard like the resume blocks) between Why and Fit; they travel in `dossiers.highlights_json`. Migration `0006_highlights.sql` adds that nullable column, and the deploy applies it before the Worker. A row written before the migration, or a resume with no Highlights heading, renders without the row (a malformed value is logged as `dossier highlights malformed` and also leaves the row out; it never answers 404). The page then shows Documents, and two closed rows after them: the dated timeline and the system (diagram, numbers, rules); `show_system: false` removes both. An optional `highlights:` list in the job's `case.yaml` (4 or 5 items of `{text, source}`: `text` one claim ending with the employer it comes from in parentheses, `source` a verbatim fact-sheet quote, every number in `text` also in `source`; `jf validate` checks all of it) replaces the resume parse for that page only, so an applied job's page may differ from the resume it sent (the sent `resume.md`, `resume.html`, `cover.md` and PDFs are never edited).
- **After the merge, rebuild and preview every active link before the deploy:** the dossiers of existing links have no Highlights yet. Run `uv run jf link sql` (it rebuilds every active link's dossier, the guard and the city check included), then `scripts/site-preview.sh` and open each printed URL, checking Why, Highlights, Fit, Documents and the two closed rows. The diagram iframe sits inside the closed system row.
- **List:** `uv run jf link list` (columns `token\tkind\talias\tjob-or-dash\tstate\turl`). With `site_url: null` there is no address, so the `url` column prints `-`.
- **Site off:** with `site_url: null` in `profile/owner.yaml` nothing here applies. Tailoring writes no `case.yaml`, `link-intro.txt` or `{{CASE_LINK}}`; `jf tailor-guard` and `jf tailor-finalize` need neither file (they are still checked when present), and finalize mints no link and prints no `link:` line. `jf validate` reports a leftover `{{CASE_LINK}}` in a job's materials: an error for an applied job, and for a tailored job that has an applied date; a warning for a pursue job and for a tailored redraft with no applied date. With an active general link, `jf validate` also fails while the master `resume.md` or `resume.html` it serves still holds `{{TARGET_ROLE}}`. `jf draft-preview --doc case` exits 2 with `error: the case-study site is off (site_url is not set)`.
- **Revoke via CI:** `uv run jf link revoke <token>` (errors if already revoked), commit `tracker/links.yaml`, push. Removing an entry from `links.yaml` also kills the link and deletes its open history, because `jf link sql` emits a prune `DELETE` of links and of opens for tokens not in the file. The sync also prunes the revoked link's dossier row; its PDF object stays in R2 but cannot be reached, because the route checks the link before the object.
- **No un-revoke:** the sync never clears a revocation (`revoked = COALESCE(links.revoked, excluded.revoked)`), so setting `revoked: null` in `links.yaml` does nothing once D1 has the date. To bring a link back, mint a new token with `jf link create`.
- **Empty file:** `jf link sql` refuses to run when `links.yaml` is missing or has no entries (exit 2, `refusing to prune D1`), so a lost file fails the deploy instead of wiping D1. To delete every link on purpose, run `uv run jf link sql --allow-empty` by hand (section 10 pattern).
- Revoked entries keep their shape checks in `jf validate` but skip the outbound guard: their text is never served again.
- **Preview a case study without logging an open:** append `?preview=1` to the URL. The owner dashboard (`/mc`, Case-study links) shows an Open page and a PDF link per active link, both already with `?preview=1`, so your own visits never count as opens or downloads. Revoked links show a dash.
- **Preview real links locally:** `scripts/site-preview.sh` from the repo root seeds local D1 and R2 from `tracker/links.yaml` and prints one `localhost:8787` URL per active link (needs the links in your working tree). `/mc` cannot be previewed locally; it needs a signed Access login (section 11).
- **Inspect the sync SQL:** `uv run jf link sql`.

## 10. Revoke immediately without waiting for CI

Needs `wrangler login` (section 1) on this machine. First bring `links.yaml` up to date, or the sync prunes links minted elsewhere:

```bash
git switch main && git pull
uv run jf link revoke <token>
f=$(mktemp) && uv run jf link sql > "$f" && (cd site && npx wrangler d1 execute jf-site --remote --file "$f"); rm -f "$f"
```

Then commit `tracker/links.yaml` on a session branch and open a PR to `main`. A deploy already running with the old file cannot un-revoke the link: the sync keeps the revocation date D1 already has (COALESCE).

## 11. Local preview

Run from the repo root. It serves your real export, which never leaves the machine (`site/data/` and `site/.open-next/` are gitignored):
1. `uv run jf export --out site/data`
2. `(cd site && npm run build:worker && npx wrangler d1 migrations apply jf-site --local)`
3. Seed the e2e links and dossiers: `(cd site && npx wrangler d1 execute jf-site --local --file e2e/seed.sql)`. Then put the fixture PDF into local R2 under each seeded key (sha256 of the token, as `site/e2e/global-setup.ts` does): `for t in e2eValidToken_aaaaaaaaaaa e2eGeneralToken_ddddddddd; do k=$(printf %s "$t" | shasum -a 256 | cut -d' ' -f1); (cd site && npx wrangler r2 object put "jf-site-docs/$k" --file e2e/fixtures/resume.pdf --local); done`
4. `(cd site && npm run preview -- --port 8787 --var ACCESS_TEAM_DOMAIN:local.cloudflareaccess.com --var ACCESS_AUD:local-aud --var OWNER_EMAIL:owner@example.com)`
5. Open `http://localhost:8787/c/e2eValidToken_aaaaaaaaaaa?preview=1` (company page) or `http://localhost:8787/c/e2eGeneralToken_ddddddddd?preview=1` (general page). `/mc` answers 403 locally by design: it needs a signed Cloudflare Access login and has no local bypass.
- **Real links instead of the e2e fixtures:** `scripts/site-preview.sh` (from the repo root) does steps 1 to 4 against your real `tracker/links.yaml` (`jf link sql` into local D1, each link's PDF into local R2) and prints one URL per active link. It needs the links and dossiers in your working tree, so use it from a session branch cut from current `origin/main`, or after minting. Run it outside any sandbox that blocks local ports, and stop it before `npm run e2e` (the e2e server needs port 8787 and re-seeds local D1; run the script again afterwards).
- **Owner view (`/mc`) cannot run locally** because the Access JWT is verified against Cloudflare's keys, and there is no bypass by design. To judge its look, render the `site/components/mc/*` components from your export into a static HTML file under `.scratch/`; that is a re-render, not the page. On the live `/mc`, the Case-study links table has Open page and PDF links per active link (with `?preview=1`, so they are not counted).

## R2 objects and cleanup

Objects for revoked or pruned links stay in the bucket; the route refuses them because it checks the token first. To clean up by hand: list the keys that should exist: run `k=$(mktemp) && uv run jf link pdfs > "$k"` and stop if it exits non-zero (it prints nothing then, and an empty list would mark every object for deletion), then `cut -f1 "$k"` and `rm -f "$k"`. Never act on an empty list. Open the bucket's object browser in the Cloudflare dashboard (R2 > jf-site-docs), and delete every object whose name is not in that list:

```bash
(cd site && npx wrangler r2 object delete "jf-site-docs/<key>" --remote)
```

Never delete a key that `jf link pdfs` lists. Local e2e runs seed a local copy of the bucket under `site/.wrangler/state` (`npx wrangler r2 object put jf-site-docs/<key> --file <pdf> --local`), which `npm run preview` reads.

## Replay

```bash
uv run jf export-replay <job> --alias "<description>" [--redact A --redact B ...] --out site/content/replay.json
```

- Prints dropped claim rows on stderr (`replay: dropped (<reason>) ...`). Dropped reasons are `jd`, `identity`, `no-quote` and `malformed` for claim rows, plus `comp` for requirement rows whose reasoning touches comp; a `comp` line names only the row kind (`gap requirement` / `match requirement`), never the text. Internal annotations (`USER NOTE ...`, `(USER ...)`), leading labels and absolute dates are stripped from the evidence column.
- Blocks company and location words, plus every `--redact` word (repeat the flag per word). Exit 1 prints the findings; adjust `--redact` or the alias. Never edit the guard.
- Procedure, in this order: (1) regenerate with `jf export-replay`; (2) trim by **removing rows only, never editing text**; (3) you review; (4) commit. The committed file is a reviewed subset, so a bare re-run resurrects vetoed rows. Redo the trim after any regeneration.
- `site/content/replay.json` is checked by `jf guard` in CI and in the deploy job.

## The "How it works" diagram

The case pages frame a make-diagram page, served from `/c/<token>/diagram` (active links only, so revoking a link takes the diagram with it). Source of truth for its copy is `site/content/diagram/diagram.json`, which CI guards. To change the diagram:

1. Edit `site/content/diagram/diagram.json` (nodes, edges, beats). The example-run story comes from `site/content/replay.json` through `lib/replay.ts`.
2. From `site/`: `MAKE_DIAGRAM_DIR=<path to the make-diagram skill> npm run diagram`. It writes `how-it-works.diagram.json` (the spec, also guarded), builds `how-it-works.html`, and wraps it as `how-it-works-page.ts`.
3. Commit all four generated files with the source edit. `uv run jf guard site/content/story.json site/content/replay.json site/content/diagram/diagram.json site/content/diagram/how-it-works.diagram.json site/content/chrome.json` must print `guard: clean`.

Playback tuning lives in `site/scripts/embed-diagram.mjs`, not in the skill: it patches the built player (default speed 1.5x, shorter glide, dot and hold times) and makes a plain wheel turn over the frame scroll the page instead of pausing it. Only a click, key press or the scrubber pauses; the story loops. Each patch must match the player source exactly once, so a make-diagram update that changes that code fails `npm run diagram` loudly; update the strings there. `diagram-spec.mts` and `embed-diagram.mjs` also take a content folder as their first argument, for a copy of the content elsewhere.

## Regenerating Worker types

`npm run cf-typegen` rewrites `site/cloudflare-env.d.ts` from `wrangler.jsonc` plus `site/.dev.vars`. The three Access values are Worker secrets, so without a `.dev.vars` the regenerated types drop them and `npm run typecheck` breaks. Create a dummy file first (it is gitignored):

```bash
printf 'ACCESS_TEAM_DOMAIN=dev.cloudflareaccess.com\nACCESS_AUD=dev-aud\nOWNER_EMAIL=owner@example.com\n' > site/.dev.vars
(cd site && npm run cf-typegen)
```

## Media

Hard rule: never ship any video or image on the site without a frame-by-frame check for company names, scores and application events. `jf leak-check` and `jf guard` read text only; they cannot see pixels. Adding media also means a new Access Bypass path, mirrored in `BYPASSED`.

## Leak check

CI and the deploy job run `uv run jf leak-check --data site/data --dir site/.open-next/assets [--dir site/.open-next/cache]`. It fails when a built asset contains owner- or shared-tier text or a company / contact name.

A company name can also be an ordinary word in a framework chunk under `_next/static` (a short common word in minified code). Large companies' names are the usual case: they occur inside Next's `_next/static` framework code. CI is not immune: once such a company has a `case.yaml`, its name becomes a needle and leak-check fires in both CI and the deploy job.

Procedure when that happens:

1. Open the flagged file and verify the hit is framework code, never tracker text.
2. Add `--allow-name <Name>` (repeatable, exact and case-sensitive, scoped to that one name) to the leak-check step in `.github/workflows/deploy-site.yml` whenever it fires there. The deploy derives name needles from every tracked company plus every `case.yaml`.
3. Add it to `.github/workflows/ci.yml` only when that company has a `case.yaml`. CI derives name needles from the fixture bundle plus the real `case.yaml` companies, so a tracked company without a `case.yaml` is not a needle in CI.
4. Why the split: `--allow-name` exits 2 unless the name is a live needle in that run, so a flag where the name is not a needle turns the run red. Removal mirrors this: drop the flag from `deploy-site.yml` when the company leaves the tracker, and from `ci.yml` when its `case.yaml` goes.
5. The summary line prints each allowed name (`allowed: <Name>`).

## Migrations

Keep D1 migrations additive (expand/contract). The deploy applies migrations before the Worker deploys, so the old Worker briefly runs against the new schema, and a failed deploy leaves the new schema live. Drop or rename columns only in a later release, after no deployed Worker reads them. Migration 0004 adds `opens.ip`, `opens.net` (IPv4 whole, IPv6 /64), `opens.owner` and the `owner_nets` table: each page open and PDF download stores the visitor IP from `cf-connecting-ip`, IPs older than 90 days are cleared on the next write (the owner flag stays), and visits from a network marked on `/mc` (Visits block, **Mark as me**, which posts to `/mc/owner-ip`, owner tier and same origin only) are left out of every count. Migration 0002 adds `dossiers` (one row per active link, synced by `jf link sql`) and `opens.event` (`open` or `pdf`). D1 enforces the `dossiers.token` foreign key, so the sync prunes dossiers before links. Migration 0006 adds the nullable `dossiers.highlights_json` (the resume's Highlights bullets as a JSON list); NULL means no Highlights row.

## Rollback and offline

- Roll back the Worker: `(cd site && npx wrangler rollback)`.
- Stop all deploys: `gh variable set SITE_DEPLOY_ENABLED --body false --repo <you>/<your-repo>`.
- Take the site offline for logged-out visitors: delete the `jf-case` Access app. Every page then requires login; only the static framework files that `jf-static` bypasses (`/_next/static/*`, `/favicon.ico`) stay public.
