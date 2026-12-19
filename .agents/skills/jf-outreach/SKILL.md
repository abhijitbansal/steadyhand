---
name: jf-outreach
description: Draft outreach to a recruiter, search firm, or network contact (Gmail draft or LinkedIn text — never sent). Use when the user types /jf-outreach to write to a person about a role.
argument-hint: <contact name or new> [job-id]
disable-model-invocation: true
compatibility: "Needs a Gmail connector with create_draft. The send denies in .claude/settings.json exist only in Claude Code; in any other agent, never sending rests on you."
---

Input: $ARGUMENTS. NEVER read `profile/private-comp.md`. NEVER send.
Blocked: drafting outreach to people at the applicant's current employer (`profile/employer.json`) about joining, unless both `profile/rules.md` (`Outreach cleared: yes`) and `profile/employer.json` (`outreach_cleared: true`) record that it is cleared; anything else counts as no — say so and stop.
1. Load or create the contact (`uv run jf add-contact …`). Read any linked job's `jd.md`.
2. Draft: ≤ 120 words, humble, specific: who I am in one line (fact-sheet facts), why them/this role, one proof point with a number, a simple ask (15-minute call or consideration for the role). For search firms: ask to be considered for searches that match the Titles, Functions and Location sections of `profile/search-criteria.md`.
3. Guard: write to a scratch file, `uv run jf guard <file>` until clean.
4. Email → Gmail `create_draft` (to the contact's email). LinkedIn → show the text for the user to paste (never open Message).
5. Log: `uv run jf add-contact --name … --kind … --notes "outreach drafted <date>; follow up <date + 7 days>"`. If a job is linked, also save the draft text to a scratch file and run `uv run jf add-message <job> --direction out --channel email|linkedin --date <today> --counterpart "<name>" --subject "Outreach (draft)" --body-file <file>`. Tell the user the follow-up date.
6. Commit `git add tracker && git commit -m "chore: outreach <contact>"` and push.
