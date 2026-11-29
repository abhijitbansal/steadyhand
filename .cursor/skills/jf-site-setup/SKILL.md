---
name: jf-site-setup
description: Guided setup of the optional case-study site on Cloudflare, step by step from jf site status, resumable at any point. Use when the user wants case-study links on their resume, or asks how to turn the site on.
compatibility: "Needs wrangler (npx, in site/) and the GitHub CLI; the dashboard steps (account, DNS, Zero Trust Access, the API token) are done by the user in a browser."
---

The site is optional and ships switched off (`site_url: null` in `profile/owner.yaml`); tailoring works without it. Work only from `uv run jf site status --json`: run the first step whose state is `todo` (or `unknown`, after saying why), then check again. The full reference is `docs/site/runbook.md`.

Rules:
- A secret never passes through chat. The user types every secret value themselves: `! npx wrangler secret put <NAME>` (in `site/`) and `! gh secret set <NAME>`. The status shows secret names only.
- Ask before creating anything on Cloudflare. The free tiers cover this use, but R2 may ask for a payment method on file: anything that could bill needs the user's yes first.
- Never push to `main` or merge; the site deploys after the user merges.

Steps:
1. **site-url**: ask how the site should be reached. A free `*.workers.dev` address needs no domain and no DNS move; a custom domain (for example `build.<your domain>`) needs the domain on Cloudflare. Write the chosen `https://` address as `site_url` in `profile/owner.yaml`.
2. **wrangler-login**: the user runs `! npx wrangler login` in `site/` (it opens a browser).
3. **d1** and **r2**: after a yes, `npx wrangler d1 create <database name>` and `npx wrangler r2 bucket create <bucket name>` with the names in `site/wrangler.jsonc`; apply the migrations as the runbook says.
4. **wrangler-config**: fill `site/wrangler.jsonc` from `profile/owner.yaml`: the route for a custom domain (or `"workers_dev": true` for a workers.dev address) and the D1 database id that step 3 printed.
5. **github-secrets**: the user creates a Cloudflare API token in the dashboard (the runbook lists its permissions), then types `! gh secret set CLOUDFLARE_API_TOKEN` and `! gh secret set CLOUDFLARE_ACCOUNT_ID`.
6. **deploy-switch**: `gh variable set SITE_DEPLOY_ENABLED --body true` after a yes; from then on a merge to `main` that touches the site deploys it.
7. **worker-secrets**: the user sets up the Zero Trust Access application for `/mc` in the dashboard, then types the three Worker secrets the status names.
8. **access** and **smoke**: after the first deploy, `/mc` must redirect to the Access login, and a case page (after the first `/jf-tailor`) must answer 200. The status checks both.
