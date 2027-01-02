---
name: jf-help
description: Answer questions about Steadyhand from its docs, say what is left to set up, open the local manager's Help page, or list the jf- skills and commands. Use when the user asks what the Steadyhand skills are, how to get started, what is missing, how something works, how to start the local manager, or which command to run.
---

1. **A question about how something works** ("what does Approve documents do?", "where does my salary live?"): answer from the repository's own docs and cite the file you used: `README.md`, `docs/getting-started.md`, `docs/user-guide.md`, `docs/other-agents.md`, `docs/local/README.md`, `extension/README.md`, `docs/site/runbook.md` and `AGENTS.md`. Say so when the docs do not answer it; do not guess.
2. **What is left to set up**: run `uv run jf onboard status`. Report the steps that are not done and the command for the first one; for a new copy that is `/jf-start`, which runs them in order.
3. **The Help page**: run `uv run jf help open`. It opens the manager's Help page: what this machine is missing (the Doctor's free checks, worst first, and the setup steps left), a getting-started guide, and every command. It carries no token and bills nothing.
   - Exit 0: tell the user the page is open, and always add: if it says `forbidden`, this browser has no session for this manager, so use the tab the manager opened when it started, or type `/jf-local` and stop and restart it. The command cannot see this itself.
   - Exit 1: no manager started by `jf local` answers on that port. Tell the user to type `/jf-local` and then `/jf-help`; the model cannot start `jf-local`. If the manager is on another port, run `uv run jf help open --port <port>`. Go on to step 4.
   - Exit 2: no browser could be opened. Tell the user the address it printed. Go on to step 4.
4. When the page did not open, or the user's agent has no browser, run `uv run jf skills list` and print the list as it is.
5. If the user's question names a goal (set up, start the manager, install the extension, find or apply to a job), point at the one skill that does it.

Quick map:

- Start here: `jf-start` (the guided first session), `jf-setup` (prerequisites), `jf-local` (start the manager), `jf-extension` (install and pair the Chrome extension), `jf-session` (start a working branch). The model cannot call `jf-local`, `jf-extension`, `jf-apply` or `jf-outreach`: tell the user to type `/jf-local`, `/jf-extension`, `/jf-apply` or `/jf-outreach`.
- Daily: `jf-status`, `jf-find-jobs`, `jf-score`, `jf-tailor`, `jf-apply`, `jf-check-email`, `jf-log-response`, `jf-add-job`, `jf-outreach`.
- Keep the profile current: `jf-profile` (facts, resumes, criteria), `jf-bank` (standing answers), `jf-companies` (target companies and their boards). Template updates: `jf-update`. The optional case-study site: `jf-site-setup`.
- Recheck open jobs (still there, still fit, rescored): `/jf-revalidate`.
- Application support, loaded by `jf-apply`, not run by hand: `jf-apply-core`, `jf-apply-handoff-record`, `jf-chrome-form-widgets`, `jf-ats-greenhouse`, `jf-ats-ashby`, `jf-ats-workday`, `jf-ats-new-or-custom`.
- Run by the local manager only, never by hand (run by hand they are uncontained): `/jf-tailor-headless`, `/jf-check-email-job`, `/jf-find-jobs-headless`, `/jf-doctor`, `/jf-answer-headless`, `/jf-form-plan-headless`, `/jf-apply-headless`.
