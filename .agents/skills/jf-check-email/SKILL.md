---
name: jf-check-email
description: Sweep Gmail for job replies and recruiter emails, file them in the tracker, draft replies (never send). Use when the user wants to catch up on job email or asks whether anyone has replied.
compatibility: "Needs a Gmail connector with create_draft. The send denies in .claude/settings.json exist only in Claude Code; in any other agent, never sending rests on you."
---

Follow the AGENTS.md hard rules. Never send, reply, or forward email — `create_draft` only. Do not read `profile/private-comp.md`.

1. Get queries:
   - `uv run jf gmail-query replies`
   - `uv run jf gmail-query recruiters`
2. For each query, call Gmail `search_threads` (pageSize 50, follow pageToken until done). Skip threads whose only messages are from the applicant's own address (the `## Identity` line of `profile/fact-sheet.md`).
3. For each message, call `get_thread` if the snippet is not enough to classify. Classify into exactly one:
   `confirmation` (application received) · `rejection` · `screen-request` · `interview-request` · `offer` · `recruiter-outreach` · `other-job-related` · `not-job-related` (ignore).
4. Match to a job: `uv run jf match "<sender> <subject> <first 300 chars of body>"`.
   - One hit → that job. Several → pick by role title in the email; if still ambiguous, list in the report as "needs your call".
   - No hit and `recruiter-outreach` naming a concrete role → create the job: write a JSON Posting (`source: recruiter-email`, `source_id: email:<gmail message id>`, url = careers link if present else the Gmail `viewUrl`) and run `uv run jf upsert --json -`.
   - No hit otherwise → report only.
5. Record: save the body to a temp file in the session scratchpad, then
   `uv run jf add-message <job> --direction in --channel email --date <YYYY-MM-DD> --counterpart "<sender>" --subject "<subject>" --body-file <tmp> --gmail-id <messageId> --thread-id <threadId>`.
   "exists" means already filed — skip the remaining steps for that message.
6. Status (only when the current status allows it — read job.md first; on a transition error report it, do not force):
   - confirmation → no status change; `uv run jf update <job> --next-action "wait for response" --due <applied+7d if not set>`
   - rejection → `set-status <job> rejected`
   - screen-request → `set-status <job> screen --next-action "reply with availability" --due <today>`
   - interview-request → `set-status <job> interview --next-action "confirm interview slot" --due <today>`
   - offer → `set-status <job> offer --next-action "review offer; see negotiation notes" --due <today>`
7. Recruiters: for recruiter-outreach or any human recruiter sender, `uv run jf add-contact --name "<name>" --kind recruiter|search-firm --company "<firm>" --email <addr> --job <job> --notes "<one-line summary>"`.
8. Drafts: for screen-request, interview-request, and recruiter-outreach for roles that look relevant, create a Gmail draft reply in the same thread (`create_draft` with threadId). Tone: warm, brief, humble; offer two or three availability windows as `[fill in times]`; facts only from `profile/fact-sheet.md`. Before creating the draft, write the text to a scratch file and run `uv run jf guard <file>`; fix until clean.
9. Finish: `uv run jf state set last_check_email <today YYYY-MM-DD>`, `uv run jf state set last_gmail_recruiters <today>`, `uv run jf validate`, `uv run jf index`.
10. Report (terse): per message — company/role → classification → status change → draft ready?; then "needs your call" items; then `uv run jf status` output.
11. Commit tracker changes: `git add tracker && git commit -m "chore: check-email <date>"` and push.
