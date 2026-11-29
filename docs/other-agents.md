# Using another coding agent

Steadyhand is written for Claude Code. Most of it works with any coding agent that can run commands and read skills; a few
safety parts exist only in Claude Code. This page says which is which, and what to change for Codex, Cursor or Gemini.

## Works with any agent

- **The `jf` command** (`uv run jf ...`): every tracker write, the guards, the export checks and the onboarding checklist.
  It is plain Python and checks every write itself.
- **The skills** in `.agents/skills/`: each is a Markdown file with frontmatter. Any agent can read one and follow it; its
  `compatibility:` line names the tools it needs (a browser tool, a Gmail connector, subagents).
- **The local manager** (`local/`) and the **Chrome extension** (`extension/`): they run on your machine whatever agent you use.
- **`AGENTS.md`**: the rules every agent session follows. Point your agent at it first.

## Claude Code only

These are safety rails that other agents do not get. Without them, the rule still binds the agent, but nothing enforces it:

- **The four headless commands** the manager runs, with pinned tool lists and a hook that checks every call:
  `.claude/commands/jf-tailor-headless.md`, `.claude/commands/jf-check-email-job.md`,
  `.claude/commands/jf-find-jobs-headless.md` and `.claude/commands/jf-doctor.md`. They start only through
  `local/lib/runner.ts` (with `local/lib/runner-config.ts` and `.claude/runner-settings.json`), which runs `claude -p`.
  The manager's Generate, Check email, Find jobs and Doctor buttons need Claude Code for that reason.
- **The deny rules** in `.claude/settings.json`: Gmail send, reply and forward, `gh pr merge`, force-push, pushes to `main`,
  and reads of your private notes and private answers file. Another agent has no such list.
- **The Submit guard**, `scripts/hooks/apply_guard.py`, wired as a Claude Code hook: it blocks clicks on Submit, Easy
  Apply, Connect and similar buttons. In another agent, stopping before Submit rests on you.
- **`AskUserQuestion`** in `/jf-start` and other skills: another agent asks the same questions in plain text.

## Setting up another agent

- **Codex** reads `AGENTS.md` at the repository root as it is. Point it at `.agents/skills/` for the skills.
- **Cursor** reads rules and skills from `.cursor/`; `.cursor/skills/` already links every skill. Add a rule that says
  "Follow AGENTS.md".
- **Gemini CLI** reads `GEMINI.md`: create one containing a single line that points at `AGENTS.md`.

In every case: never let the agent send email, click Submit, or read `profile/private-comp.md` or the private answers
file. Type your salary figure and pay floors yourself, in your own terminal, with `uv run jf bank set-comp` and
`uv run jf floors set`.
