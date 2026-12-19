---
name: jf-add-job
description: Add one job to the tracker from a URL or pasted job description. Use when the user gives a posting link or text and wants it tracked.
argument-hint: <url or "paste">
---

Input: $ARGUMENTS

1. If it is a LinkedIn URL: follow the LinkedIn guardrails in AGENTS.md (read-only, user's Chrome via Claude in Chrome, one page, stop on any checkpoint). Read title, company, location, posted pay, and full description. `source: manual`, `source_id: linkedin:<jobId>` (digits from `/jobs/view/<id>`).
2. If it is any other URL: fetch it with WebFetch (fallback: Claude in Chrome read-only). `source_id: manual:<sha1 of url, first 12 hex>` (compute with `python3 -c "import hashlib,sys;print(hashlib.sha1(sys.argv[1].encode()).hexdigest()[:12])" "<url>"`).
3. If "paste": ask the user to paste the job description; `url` = "pasted", `source_id: manual:<sha1 of company+title>`.
4. Write the Posting JSON (`company, title, url, source, source_id, location, comp_posted, description`) to a scratch file; run `uv run jf upsert --json <file>`.
5. Run `uv run jf validate; uv run jf index`. Report the job id and whether it was new or merged, then offer `/jf-score <id>`.
6. Commit: `git add tracker && git commit -m "chore: add job <id>"` and push.
