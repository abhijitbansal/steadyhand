---
name: jf-setup
description: Check that this machine can run the Steadyhand local manager (uv, Node, git, gh, Chrome, Claude Code, dependencies, port) and install what is missing. Use on a fresh checkout, after a pull that changed lockfiles, or when jf local will not start.
---

1. Run `uv run jf setup check`. Add `--json` if you need to parse it. Exit 0 means nothing required is missing; `warn` lines are optional. The GitHub CLI (`gh`) is required: without it the check fails. It also warns when `gh` is not signed in (`gh auth login`), which breaks `jf repo visibility` and every pull-request step.
2. For each `fail` or `warn` line, say in one sentence what it breaks, using the fix printed under it. Chrome missing breaks PDF rendering and the extension. `claude` missing breaks Generate, Check email, Find jobs and the billed Doctor check; the rest works. An old Node breaks only the extension tests.
3. If `local dependencies` failed, or warns that the lockfile is newer than the install (a pull changed it), run `uv run jf setup install`. Add `--with-tests` only when the user wants to run the extension or site tests. It runs `uv sync` and `npm ci`; never run `npm install` here. It refuses while the local manager is running: stop the manager first.
4. Anything else missing (uv, Node, git, gh, Chrome) is the user's to install: give the command or link from the fix line and stop. Never install system software yourself.
5. Run `uv run jf setup check` again and report the result.
6. If port 4827 says the manager is already running, say so and do not start a second one.
