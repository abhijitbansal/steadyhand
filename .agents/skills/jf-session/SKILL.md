---
name: jf-session
description: Start a working session on a clean branch off fresh origin/main. Use at the start of every session, before any edit.
argument-hint: "<jobs|feat|docs> [topic]"
---

Argument: $ARGUMENTS (if it shows up unexpanded, ask for the prefix: `jobs` for tracker work, `feat` or `docs` for code, site and docs).

1. Run `uv run jf session start --prefix <prefix> [--topic <topic>]`.
2. Exit 0: report the branch name. Done.
3. Exit 1 with `refused: the tree has uncommitted changes`: show `git status --short` and ask what to do. Never discard changes.
4. Exit 1 with `pending:` lines: this happens only if you run a scheduled job that pushes `bot/run-*` branches, and one of them is not landed. Do not branch yet. For each pending branch open the PR (`gh pr create --repo <owner>/<name>`, naming `origin`'s repository, not the template), confirm CI is green, and tell the person the PR is ready for them to merge (never merge it yourself). Then run the command again. A `(closed)` branch is a PR closed without merging: do not open another PR, ask the person whether to land it, drop it or pass `--ignore-bot`. Pass `--ignore-bot` only if the person says to. `(state unknown ...)` means `gh` could not answer: tell the person, and offer to check the PR on GitHub.
5. Exit 2: print the error. Offline? Offer `--no-fetch` and say the branch will start from the last fetch. "no origin remote" (a fresh copy): run `uv run jf repo visibility`; offer the private-repository command the error names, and never push profile data to a public repository.

The command never commits, pushes, merges or deletes a branch.
