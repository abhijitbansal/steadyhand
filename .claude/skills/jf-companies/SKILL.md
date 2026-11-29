---
name: jf-companies
description: Add, prune or retier the target companies in research/companies.yaml, then check that each company's job board answers. Use when the user wants to change who they are targeting, or when a board search reports failed boards.
compatibility: "Any agent that can run jf; proposing new companies works best with web search."
---

`research/companies.yaml` is a list of rows: `name`, `slug`, `tier` (1 most wanted to 3), `ats` (`greenhouse`, `lever`, `ashby` or null), `token` (the board's id) and a one-line `why`.

1. Ask what to change: add companies, drop some, or move tiers. To propose new ones, read `profile/search-criteria.md` and suggest companies that fit it, each with a tier and a why. The user picks.
2. For a new row, find its board: the careers page usually links to `boards.greenhouse.io/<token>`, `jobs.lever.co/<token>` or `jobs.ashbyhq.com/<token>`. Use `ats: null` and `token: null` when the board is something else; the row then stays tracked-only.
3. Edit the file, keeping the other rows as they are.
4. Run `uv run jf companies check`. For each `invalid` row (a 404 or a board it cannot read), fix the token or set `ats` and `token` to null. `unknown` means no board or the network did not answer; check again later.
5. Commit `research/companies.yaml` on the session branch.
