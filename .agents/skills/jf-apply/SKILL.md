---
name: jf-apply
description: Prepare an application in Chrome (fill + upload), stopping before Submit. Use when the user types /jf-apply for a tailored job.
argument-hint: <job-id>
disable-model-invocation: true
compatibility: "Needs a browser tool (written against claude-in-chrome). The Submit guard, scripts/hooks/apply_guard.py, is a Claude Code hook; in any other agent, stopping before Submit rests on you."
---

Job: $ARGUMENTS. Status must be `tailored`. NEVER read `profile/private-comp.md`. NEVER click Submit / Send / Next-on-final-review — the user clicks. Never click Apply either, except a LinkedIn Apply that hands off to an external company ATS (say the word "external" in the click's action summary first; see `jf-apply-core`, rule 7).

Before step 1, load the `jf-apply-core` skill and the matching `jf-ats-*` skill (chosen from the form URL host); `jf-apply-core` covers steps 1 to 6 and the cover copy in step 8; `jf-apply-handoff-record` covers steps 7 and 9. Where a skill and this file differ, this file and AGENTS.md win. Every rule and step below still applies.

1. Referral first: `uv run jf contacts "<company>"`. If any contact exists, draft a short referral ask as a Gmail draft (`create_draft`, guard the text with `uv run jf guard` first) and ask the user whether to wait for the referral or apply now.
2. Open the first non-LinkedIn URL in `job.md` `urls` if one exists (company ATS preferred over Easy Apply). For LinkedIn Easy Apply: only open the job page; the user clicks "Easy Apply"; then you may fill fields inside the modal.
3. If a login or account creation is required, stop and ask the user to sign in; never see, type, or store passwords.
4. Case-study link gate (`<site_url>` (from `uv run jf owner show --json`)): if the resume or cover letter contains a `<site_url>/c/<token>` URL, run `curl -sI "<site_url>/c/<token>?preview=1"` before uploading anything. The first line must show `200`. Also run `curl -sI "<site_url>/c/<token>/resume.pdf?preview=1"`: it must show `200` with `content-type: application/pdf`. If either does not, stop and tell the owner the link is not live (deploy gate, DNS, or an un-pushed `tracker/links.yaml`); upload nothing.
5. Fill fields only from the answer bank (`uv run jf bank resolve`; `profile/application-answers.md` is its generated view) and the job's tailored files; only `exact` rows are filled. Any field `jf bank resolve` returns as `fuzzy` or `needs-human`, or that the bank does not cover → stop and ask the user. Upload `tracker/jobs/<job>/<file stem>-Resume-<Company>.pdf`. Paste `cover.md` into a cover-letter field when one exists.
6. Free-text screening questions: draft answers from the fact sheet, guard them (`uv run jf guard <file>`), show them to the user, then fill.
7. Take a screenshot of the final review screen; tell the user: "Ready — please review and click Submit yourself. Reply 'submitted' when done."
8. Before handing over: save the cover letter exactly as it will be uploaded to `tracker/jobs/<job>/<file stem>-Cover-Letter-<Company>.txt` (guard it) so the repo holds what the employer receives.
9. After the user confirms the submission: follow the **Application record** section of AGENTS.md in full — exact resume + cover letter committed in the job folder, every submitted field value logged via `jf add-message`, ask for any answer the user entered themselves, `jf set-status <job> applied`, validate + index, commit (`chore: applied <job>`) and push (confirm `git ls-files tracker/jobs/<job>` lists the resume PDF and the cover letter), then close the browser tab.
