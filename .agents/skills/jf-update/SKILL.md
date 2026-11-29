---
name: jf-update
description: Pull the latest Steadyhand updates into this private copy on a session branch, run the tests, and summarise what changed. Use when the user asks to update, upgrade or sync with the template.
compatibility: "Any agent that can run jf and git; the Node suites need npm."
---

Updates come from the `upstream` remote (the public Steadyhand template). They never touch the user's data: `jf upstream sync` refuses an update that would.

1. Run `uv run jf session start --prefix feat --topic update`. It refuses a dirty tree; ask the user what to do with their changes, never discard them.
2. Run `uv run jf upstream sync`.
   - `refused: no upstream remote`: ask for the template address and run `git remote add upstream <address>` after a yes, then sync again.
   - `refused: ... conflict`: nothing changed. Tell the user which files both sides edited (`git diff --name-only HEAD...upstream/main`) and offer to merge by hand with them.
   - `refused: the update touches <path>`: stop and report it; that should never happen with the real template. The path is one of your data (`profile/`, `tracker/`, `research/`, or a file named exactly so), one that differs from a file you track only in case, or one your copy's `template/manifest.yaml` says never ships and you do not track.
   - `refused: template/manifest.yaml is missing or unreadable`: nothing merged, because the update cannot be checked. Restore that file (`git restore template/manifest.yaml`) and sync again.
   - `nothing new upstream`: say so and stop.
   - `review before you push:` lists changed files that guard the user's data (`.gitignore`, `.github/workflows/`, `.claude/`, `scripts/hooks/`). Show the user `git diff ORIG_HEAD..HEAD -- <those paths>` and ask before step 5.
3. After a merge, run the suites: `uv run pytest -q`, `npm --prefix local test`, `npm --prefix extension test`, then `uv run jf validate`. Report any failure as it is.
4. Summarise the update from `git log --oneline ORIG_HEAD..HEAD`: new commands and skills, changed behaviour, anything that needs the user (new settings, a rerun of `uv run jf setup install`).
5. Push the session branch and offer to open a pull request; the user merges it.
