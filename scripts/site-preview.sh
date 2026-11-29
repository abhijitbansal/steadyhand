#!/bin/zsh
# Local preview of the real company and generic site pages. Run from the repo root: scripts/site-preview.sh
# Serves your real tracker export on localhost:8787; nothing leaves the machine. /mc answers 403 locally by design.
set -e
mkdir -p .scratch
uv run jf export --out site/data
uv run jf link sql > .scratch/links.sql
(cd site && npm run build:worker && npx wrangler d1 migrations apply jf-site --local)
(cd site && npx wrangler d1 execute jf-site --local --file ../.scratch/links.sql)
uv run python - <<'PY' | while IFS=$'\t' read k f a t; do (cd site && npx wrangler r2 object put "jf-site-docs/$k" --file "../$f" --local); echo "$a  http://localhost:8787/c/$t?preview=1"; done
from pathlib import Path
from jobfinder import links
root = Path(".")
for entry in links.load_links(root):
    if entry.get("revoked"): continue
    print(links.pdf_key(entry["token"]), links.pdf_path(root, entry), entry["alias"].replace(" ", "_"), entry["token"], sep="\t")
PY
cd site && npm run preview -- --port 8787 --var ACCESS_TEAM_DOMAIN:local.cloudflareaccess.com --var ACCESS_AUD:local-aud --var OWNER_EMAIL:owner@example.com
