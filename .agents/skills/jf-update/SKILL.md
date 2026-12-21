---
name: jf-update
description: Pull the latest Steadyhand updates into this private copy on a session branch, run the tests, and summarise what changed. Use when the user asks to update, upgrade or sync with the template.
compatibility: "Any agent that can run jf and git; the Node suites need npm."
---

Updates come from the `upstream` remote (the public Steadyhand template). They never touch the user's data: `jf upstream sync` refuses an update that would.

1. Run `uv run jf session start --prefix feat --topic update`. It refuses a dirty tree; ask the user what to do with their changes, never discard them.
2. Run `uv run jf upstream sync`.
   - `refused: no upstream remote`: offer `git remote add upstream https://github.com/abhijitbansal/steadyhand.git` (the public template; a copy made with "Use this template" has none) and run it after a yes, then sync again.
   - `refused: ... conflict`: nothing changed. Tell the user which files both sides edited, and offer to merge by hand with them. Find them with a trial merge: `git merge --no-commit --no-ff upstream/main`, then `git diff --name-only --diff-filter=U` (the files in conflict), then `git merge --abort` to leave the branch as it was.
   - `refused: the update touches <path>`: stop and report it; that should never happen with the real template. The path is one of your data (`profile/`, `tracker/`, `research/`, or a file named exactly so), one that differs from a file you track only in case, or one your copy's `template/manifest.yaml` says never ships and you do not track.
   - `refused: template/manifest.yaml is missing or unreadable`: nothing merged, because the update cannot be checked. Restore that file (`git restore template/manifest.yaml`) and sync again.
   - `nothing new upstream`: say so and stop.
   - `review before you push:` lists changed files that guard the user's data (`.gitignore`, `.github/workflows/`, `.claude/`, `scripts/hooks/`). Show the user `git diff ORIG_HEAD..HEAD -- <those paths>` and ask before step 5.
3. After a merge, run the suites: `uv run pytest -q`, `npm --prefix local test`, `npm --prefix extension test`, then `uv run jf validate`. Report any failure as it is.
4. Summarise the update, starting from the entries that are new in `CHANGELOG.md` (`git diff ORIG_HEAD..HEAD -- CHANGELOG.md`) and naming the version now installed (`uv run jf --version`), then from `git log --oneline ORIG_HEAD..HEAD`: new commands and skills, changed behaviour, anything that needs the user (new settings, a rerun of `uv run jf setup install`).
5. Push the session branch and offer to open a pull request (`gh pr create --repo <owner>/<name>`, naming the user's own repository from `origin`: this is the flow where an `upstream` remote, the public template, is certainly present, and a bare `gh pr create` would ask it); the user merges it. **Tell the user to merge this one with a merge commit, never a squash** (`gh pr merge <number> --merge --repo <owner>/<name>`, or the Merge pull request button), and keep squash for every other pull request. A squash drops the template's commits from the copy's history; the next update then replays this one's changes against the old base and conflicts on every file both updates touched. If merge commits are switched off in the repository (Settings, General, Pull Requests), the user turns them on first. `uv run jf upstream sync` prints the same reminder.
6. If a sync refused with a conflict and the user squash-merged an earlier update, that is the cause: say so, merge by hand with them, and tell them to use a merge commit from now on.
