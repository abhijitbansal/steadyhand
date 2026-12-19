---
name: jf-log-response
description: Log a call, LinkedIn message, or other non-email response against a job. Use when the user reports a reply that did not come by email.
argument-hint: <job-id> <short description>
---

Input: $ARGUMENTS. Ask for anything missing: date, channel (phone|linkedin|email|ats-form), counterpart, what was said, what happens next.
1. Write the notes to a scratch file; `uv run jf add-message <job> --direction in --channel <channel> --date <date> --counterpart "<name>" --subject "<summary>" --body-file <file>`.
2. If a person is involved: `uv run jf add-contact --name … --kind recruiter|hiring-manager|network --company … --job <job> --notes "<summary>"`.
3. Status change if implied (screen, interview, offer, rejected, withdrawn) via `uv run jf set-status` with `--next-action` and `--due`. On a transition error, show the allowed list and ask.
4. `uv run jf validate; uv run jf index`; commit `git add tracker && git commit -m "chore: log response <job>"` and push.
