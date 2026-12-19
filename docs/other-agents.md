# Using another coding agent

Steadyhand is written for Claude Code. Most of it works with any coding agent that can run commands and read skills; a few
safety parts exist only in Claude Code. This page says which is which, and what to change for Codex, Cursor or Gemini.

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

- **The six headless commands** the manager runs, with pinned tool lists and a hook that checks shell calls and some file calls:
  `.claude/commands/jf-tailor-headless.md`, `.claude/commands/jf-check-email-job.md`,
  `.claude/commands/jf-find-jobs-headless.md`, `.claude/commands/jf-doctor.md`,
  `.claude/commands/jf-answer-headless.md` and `.claude/commands/jf-form-plan-headless.md`. They start only through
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
- **Cursor** reads rules and skills from `.cursor/`; `.cursor/skills/` already links every skill. Add a rule that says
  "Follow AGENTS.md".
- **Gemini CLI** reads `GEMINI.md`: create one containing a single line that points at `AGENTS.md`.
- **Windows:** not supported (see [getting-started.md](getting-started.md)). If you try it under WSL anyway, note that the
  skill folders in `.claude/skills/` and `.cursor/skills/` are symbolic links. Git for Windows turns a link into a plain text
  file unless `core.symlinks` is on; point the agent at `.agents/skills/` instead.

In every case: never let the agent send email, click Submit, or read `profile/private-comp.md`, the private answers file or
the pairing token. Type your salary figure and pay floors yourself, in your own terminal, with `uv run jf bank set-comp` and
`uv run jf floors set`. If you have no figure, type `uv run jf bank set-comp --none` there instead and enter the word `none`.
