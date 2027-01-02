# Using another coding agent

Steadyhand is designed and tested with Claude Code, and it is beta software. Any other coding agent can work with some small
changes: point your agent at this page and let it make them for you (see "Hand this page to your agent" below). Most of
Steadyhand works with any coding agent that can run commands and read skills; a few safety parts exist only in Claude Code.
This page says which is which, and what to change for Codex, Cursor or Gemini.

## Works with any agent

- **The `jf` command** (`uv run jf ...`): every tracker write, the guards, the export checks and the onboarding checklist.
  It is plain Python and checks every write itself.
- **The skills** in `.agents/skills/`: each is a Markdown file with frontmatter. Any agent can read one and follow it; its
  `compatibility:` line names the tools it needs (a browser tool, a Gmail connector, subagents).
- **The local manager** (`local/`) and the **Chrome extension** (`extension/`): they run on your machine whatever agent you use.
- **`AGENTS.md`**: the rules every agent session follows. It stays under 32 KiB, the default project-doc size Codex reads,
  and points at `docs/reference/` for the long detail. Point your agent at it first.

## Claude Code only

These are safety rails that other agents do not get. Without them, the rule still binds the agent, but nothing enforces it:

- **The seven headless commands** the manager runs, with pinned tool lists and a hook that checks shell calls and some file calls:
  `.claude/commands/jf-tailor-headless.md`, `.claude/commands/jf-check-email-job.md`,
  `.claude/commands/jf-find-jobs-headless.md`, `.claude/commands/jf-doctor.md`,
  `.claude/commands/jf-answer-headless.md`, `.claude/commands/jf-form-plan-headless.md` and
  `.claude/commands/jf-apply-headless.md` (the one with a browser). They start only through
  `local/lib/runner.ts` (with `local/lib/runner-config.ts` and `.claude/runner-settings.json`), which runs `claude -p`.
  The manager's Generate, Check email, Find jobs and Doctor buttons, and the panel's Draft answer and Plan with Claude,
  need Claude Code for that reason. Each command carries `disable-model-invocation: true`, so a model in an interactive
  session cannot start one by itself (without the runner's hook and tool lists it would run uncontained).
- **The deny rules** in `.claude/settings.json`: Gmail send, reply and forward, `gh pr merge`, force-push, pushes to `main`,
  reads of your private notes, your private answers file and the extension pairing token (`<config>/jf-local/pair-token`),
  edits of the private answers file and the pairing token, `jf bank show` (it prints stored answers, the salary figure included), and
  `claude -p` or `claude --print` from Bash (so an agent cannot start an uncontained headless run). They are a best-effort
  backstop, not a boundary: a Python or Node subprocess or an odd spelling gets past them. Another agent has no such list.
- **The Submit guard**, `scripts/hooks/apply_guard.py`, wired as a Claude Code hook for Claude in Chrome and for any other
  browser tool whose name says chrome, browser, playwright or puppeteer: it blocks clicks on Submit, Easy Apply, Connect and
  similar buttons. Use Claude in Chrome for apply work. For every other browser tool it denies every click, mouse, tap, drag
  and key press, whatever the call carries, every script, and every typing call with a submit flag or a checkbox, radio
  or dropdown choice in a form fill that names its field type, and allows read-only calls. It is a backstop judged by tool
  name. It does not catch a browser driver whose name lacks those words (computer use, Selenium, WebDriver), a scripted
  fetch POST, spaces typed while a button has focus, a dropdown set by a chrome-devtools fill (it names no field type), or
  a ticked certification checkbox. In another agent, stopping before Submit rests on you.
- **`AskUserQuestion`** in `/jf-start` and other skills: another agent asks the same questions in plain text.

## Setting up another agent

- **Codex** reads `AGENTS.md` at the repository root as it is. Point it at `.agents/skills/` for the skills.
- **Cursor** reads rules and skills from `.cursor/`; `.cursor/skills/` already links every skill. Recent Cursor versions
  also read `AGENTS.md` at the root; if yours does not, add a rule (for example `.cursor/rules/agents.mdc`) that says
  "Follow AGENTS.md".
- **Gemini CLI** reads `GEMINI.md`: create one containing a single line that points at `AGENTS.md`.
- **Windows:** not supported (see [getting-started.md](getting-started.md)). If you try it under WSL anyway, note that the
  skill folders in `.claude/skills/` and `.cursor/skills/` are symbolic links. Git for Windows turns a link into a plain text
  file unless `core.symlinks` is on; point the agent at `.agents/skills/` instead.

## Hand this page to your agent

Tell your agent: "Read `docs/other-agents.md` and follow the section Hand this page to your agent." Then it works through this
list on your copy. It changes only the files your own agent reads, and it never touches `.claude/` (Claude Code still uses
it, and `tests/test_project_settings.py` pins it).

1. Read `AGENTS.md` in full. Its rules bind you even where nothing enforces them. Before you change an area, read its file in
   `docs/reference/` (the list is at the top of `AGENTS.md`).
2. Give your agent an entry file that points at `AGENTS.md`: nothing for Codex (it reads `AGENTS.md`), a rule saying "Follow
   AGENTS.md" under `.cursor/rules/` for Cursor if it does not read `AGENTS.md` itself, a `GEMINI.md` holding one line that points at `AGENTS.md` for Gemini CLI. For any
   other agent, use whichever file it reads and put that one line in it. (`CLAUDE.md` imports `AGENTS.md` for Claude Code only.)
3. Point your agent at the skills. They live in `.agents/skills/`; `.claude/skills/` and `.cursor/skills/` hold one link per skill into it. If
   your agent reads a different folder, link or copy that folder from `.agents/skills/`. On Windows under WSL, point at
   `.agents/skills/` directly (see the note above on symbolic links).
4. For each skill you mean to use, read its `compatibility:` line. Map every tool it names (a browser tool, a Gmail connector,
   subagents) to your agent's own tool. If your agent has none, do not use that skill. Where a skill says `AskUserQuestion`,
   ask the same question in plain text.
5. Leave the seven headless commands to Claude Code. The manager's Generate, Check email, Find jobs and Doctor buttons, and the
   panel's Draft answer, Plan with Claude and Apply with Claude, need `claude -p`, so they will not run without it. Do the same work with the
   interactive skills (`jf-tailor`, `jf-check-email`, `jf-find-jobs`). There is no replacement for the Doctor check, Draft
   answer, Plan with Claude or Apply with Claude: answer free-text questions yourself.
6. Replace the deny rules. `.claude/settings.json` lists what Claude Code refuses. In your agent's own permission settings,
   deny the same actions: Gmail send, reply and forward; iMessage reply; `gh pr merge`; force-push and pushes to `main`;
   reading `profile/private-comp.md`, the private answers file and the pairing token; editing the private answers file and
   the pairing token; `jf bank show`; and `claude -p` or `claude --print` from Bash. Ask before any Calendar or Drive write.
   If your agent has no such setting, keep those actions out of what it may call. They are a backstop, so the rule still
   binds the agent either way.
7. Apply work. The Submit guard is a Claude Code hook, so in your agent nothing blocks a click on Submit, whatever the
   browser tool is called. Claude in Chrome is available only to Claude Code. Prefer the Steadyhand side panel's Fill and
   attach (it needs no agent and never clicks), or do the apply work in Claude Code. If your agent drives a browser, map the
   tool as the apply skills' "Tool mapping" says. Stopping before Submit then rests on you and the agent: it never clicks
   Submit, Easy Apply, Connect or Message.
8. Check the result: `uv run jf setup check`, then `uv run jf validate`, then `uv run pytest -q`. Report any test that still
   fails and why.
9. Tell the owner what you changed and what you could not replace. Never type, read or store the salary figure: the owner
   types it in their own terminal (see below).

In every case: never let the agent send email, click Submit, or read `profile/private-comp.md`, the private answers file or
the pairing token. Type your salary figure and pay floors yourself, in your own terminal, with `uv run jf bank set-comp` and
`uv run jf floors set`. If you have no figure, type `uv run jf bank set-comp --none` there instead and enter the word `none`.
