---
name: jf-apply-handoff-record
description: "A form is filled and the agent is about to say 'ready to submit', or the applicant just said 'submitted', and the record would be built from intended values (assumed rows, 'entered by the applicant' with no value, a screenshot in an OS temp folder, no way to view the files sent). Use at the end of every application: verified read-back, hand-over checklist, then the post-submission record. Never submits."
summary: "Verified read-back and hand-over checklist at the end of an application, then the post-submission record."
compatibility: "Needs a browser tool (written against claude-in-chrome). The Submit guard, scripts/hooks/apply_guard.py, is a Claude Code hook; in any other agent, stopping before Submit rests on you."
---

# Hand-over and record

Stop before Submit. The applicant clicks it. The record holds what the form held, not what was intended. Never see or type a password, leave consent and legal fields to the applicant (except a plain privacy-notice acknowledgment under the `jf-apply-core` exception), guard every free-text answer. Full hard rules: `jf-apply-core`; widget checks: `jf-chrome-form-widgets`.

## Part A: hand-over (before the applicant acts)

1. Final sweep per `jf-chrome-form-widgets` rule 2 (required fields still empty or `Select...`, phone-country flyout, unlabeled `Country`). Never repair by eye from a down-scaled screenshot.
2. Read-back table, built from the page (`find`, `read_page`, `get_page_text` on the review step), not from memory. Columns: field label, value read, how read, source (answers file, fact sheet, `why-<company>.txt`, applicant). Add ATS, URL and requisition id. Any row not read back is marked `assumed`. Save it to a scratch file (gitignored `.scratch/apps/<job>.txt`); it becomes the record body later. Never include a password.
3. Show the files exactly as uploaded. macOS: `open <resume>.pdf && open -e <cover>.txt`, then print the cover text and every free-text answer in chat. Other OS: the equivalent opener.
4. Screenshot of the review area with `save_to_disk: true`. The result path is an OS temp folder (`/var/folders/...`) the applicant may be unable to open. Copy it under the repo's `.scratch/` and give the full absolute path; where a file-delivery tool exists, send it too (observed for PDFs; for screenshots hypothesis, not observed).
5. One compact checklist of owner-only items: exact label, step or section, options if known (opened and closed with Escape), then "Click Submit yourself, then reply 'submitted'". Name what the agent will continue on, for example "I continue on Application Questions 2 of 2 after the Websites section is done", so the applicant neither waits on nor races ahead of the agent.
6. Inferred values: list each one with its source and "change it if wrong". A factual value without an answers-file entry should have been asked earlier (`jf-apply-core` fill loop step 5).
7. Legal and attestation questions (criminal history, conflict of interest, AI-use agreement, employment agreements or post-employment restrictions, truthfulness, terms, SMS opt-in, consent beyond a plain privacy-notice acknowledgment): show the question and all options verbatim, then stop. For the four kinds in `jf-apply-core` rule 3, select the answer once the applicant says yes for this form, and record it as confirmed by them. Never recommend an answer to employment-agreement or post-employment-restriction questions. If the applicant asks for a view, label it advisory and suggest they ask a lawyer. The answer is always the applicant's.

## Part B: record (only after the applicant says submitted)

"Submitted", "I hit submit" or "done" starts it. Without that word the job stays `tailored`. AGENTS.md "Application record" is the single source for the steps and their order: exact files committed in the job folder, every field value logged with `jf add-message`, `jf set-status ... applied`, `jf validate; jf index`, commit and push on the session branch (never `main`; merging stays with the owner), close the tab. Do all of them in full. This part only adds how to run them.

- **File step first.** Do it while waiting for the delta. The resume and cover filenames follow the pattern in AGENTS.md step 1 (`jf validate` checks it). If anything was edited after upload, re-save the uploaded version.
- **Field log: ask only for the delta.** Ask what the applicant answered or changed themselves, and anything after the read-back. Do not re-ask rows read back and unchanged. For a field the applicant filled themselves, ask again before the status step and do not log it until answered. Write `assumed` only for a row the agent filled and read back, or when the applicant says they do not know, and name each such row in the commit body and PR text. Do not leave the record half-logged.
- **Closing the tab.** Use `tabs_close_mcp`. If `tabs_context_mcp` answers `No tab group exists for this session`, say "tab group gone, could not close the tab" and ask the applicant to close it. Never write "already closed" without a check.

## Pitfalls

- Logging an applicant action as "done by the applicant" with no value.
- Writing the record file before the applicant acted, then committing it unchanged.
- Choosing the nearest option when the form's wording differs from the answers file (for example no green-card option). List the options, ask, and log the exact option text chosen.
- Marking applied before the delta is known, then leaving rows silent.

## Evidence

- Open files: Greenhouse, 2026-10-10. `open <pdf> && open -e <cover.txt>` printed `opened`; the applicant had asked "Can I look at the resume and cover letter here or you can open in browser".
- Screenshot path: Greenhouse, 2026-10-10. `Screenshot saved to: /var/folders/...`.
- Compact checklist: Greenhouse, 2026-10-10. "Two things are left for you: 1. Tick ... 2. Click Submit application."
- Legal question: Greenhouse, 2026-10-10. The agent filled nothing but wrote that answering "Yes" is "the safer choice" while lawyer review was pending.
- Handoff ambiguity: Workday, 2026-10-19. After a hand-over summary the applicant wrote "... is still pending on work experience"; later "you missed adding site". Cause of the wait not confirmed.
- Delta: 2026-10-19. The agent asked for the criminal-history answer, attestations and the SMS opt-in, and wrote "I'm assuming you changed EEO ... Confirm"; the reply gave no value for the opt-in and called the EEO answer "already saved".
- Record commands: Greenhouse, 2026-10-10. `jf set-status` printed `status: applied`, `apply_method: ats`, `next_action_due:` seven days on; `git ls-files` listed the PDF and cover `.txt`; `tabs_close_mcp` printed `Closed tab ... Group is now empty (auto-removed).` The job was left `tailored` until the applicant said "submitted".
- Tab gone: Greenhouse, 2026-10-10. `No tab group exists for this session. Use createIfEmpty: true to create one.`
- Hypothesis, not observed: saving the review-step page text into the job folder; recording a confirmation URL when one is shown.

## Related

`jf-apply-core`, `jf-chrome-form-widgets`, `jf-ats-greenhouse`, `jf-ats-ashby`, `jf-ats-workday`, `jf-ats-new-or-custom`, AGENTS.md (Application record), `.agents/skills/jf-apply/SKILL.md`.
