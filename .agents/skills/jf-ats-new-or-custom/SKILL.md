---
name: jf-ats-new-or-custom
description: "An application page that no jf-ats-* skill covers: a firm's own careers portal (a /careersmarketplace/ path with Username, Password and a 'From Device' upload, then a Register page asking for a password and consents) or a Lever, iCIMS, SmartRecruiters, Taleo, Oracle or Avature-style host. Use when the URL matches no existing jf-ats-* skill, to run a stop-first discovery protocol and then write a new per-ATS skill."
summary: "Stop-first discovery protocol for an ATS no jf-ats skill covers, then how to write a new one."
compatibility: "Needs a browser tool (written against claude-in-chrome). The Submit guard, scripts/hooks/apply_guard.py, is a Claude Code hook; in any other agent, stopping before Submit rests on you."
---

# New or custom application portals (claude-in-chrome)

Fill only what is plainly safe, stop before the final Submit, and turn what you learn into a new `jf-ats-<vendor>` skill. Hard rules live in `jf-apply-core`; widget recipes live in `jf-chrome-form-widgets`. Never see, type or store a password. Never tick consent, privacy, SMS opt-in, truthfulness or legal boxes: the applicant does (`jf-apply-core` rule 3 lists four it may select after the applicant says yes to this form's wording). Free text traces to the fact sheet and passes the outbound-text guard before it is typed. Read values back before hand-over and log only read-back or applicant-reported values.

## Status of this file

- OBSERVED: one run, an Avature-style firm portal, 2026-10-19, stopped at registration (section 1). The vendor name was not confirmed from the page; the `/careersmarketplace/` path is the only hint.
- UNTESTED: everything in sections 2 and 3, and every vendor row in the table. They are a protocol and hypotheses, not facts. Mark what you confirm; change this file only through section 4.

## 1. Observed: Avature-style portal

1. The firm's own job page (`/JobDetail?jobId=<n>`) has an Apply button; the click starts an application, nothing is submitted. The tab went to `Login | <firm>` (`/Login?jobId=<n>`), then to `Applying to <job> | <firm>` (`/ApplicationMethods?jobId=<n>`). No agent action is recorded between the two; what caused the second hop is unknown.
2. `read_page filter=interactive` listed: `textbox "Username"`, `textbox "Password" type="password"`, `button "Log in"`, `link "Log in with a code"`, `link "Forgot your password?"`, `button "From Device"` (a decoy) and `button "From Device" type="file"`, `button "Continue"`, plus a cookie banner with `Accept all`, `Reject all`, `Advanced settings`. The login fields were never touched.
3. Click `Reject all` (by ref). `file_upload` the resume PDF onto the `type="file"` ref: `Uploaded 1 file(s) to file input`. Click `Continue`, wait 3 s.
4. Result: tab `Register | <firm>`, path `/Register?jobId=<n>`. Page text listed Personal Information (preferred and legal names, email, phone, Region, State/Province, City, Postal Code), resume-derived Skills tags, Work Experience blocks (`Is current position?` Yes/No, start and end date), Education History, Languages & Proficiencies, `Password *`, `Password confirmation *`, an SMS Opt-In Yes/No, a Candidate Privacy Policy checkbox, a truth-certification checkbox, and `Continue` / `Cancel`.
5. The agent stopped here. The registration page creates the applicant's account, so the applicant finishes it. What follows registration was not observed: hypothesis only.

## 2. Vendor hints (hypothesis, from general knowledge, never observed in a run)

| Host or path pattern | Vendor guess |
|---|---|
| `jobs.lever.co/<company>/<id>/apply` | Lever |
| `*.icims.com` | iCIMS |
| `jobs.smartrecruiters.com/<company>/<id>` | SmartRecruiters |
| `*.taleo.net/careersection/...` | Taleo |
| `*.oraclecloud.com/hcmUI/CandidateExperience/...` | Oracle recruiting |
| `*.avature.net`, or a firm domain with `/careers/` or `/careersmarketplace/` | Avature-style |

A custom domain can hide any of these. The page, not the host, decides: check the controls you actually see.

## 3. Discovery protocol (UNTESTED beyond step 3 of section 1)

1. Preflight per `jf-apply-core` (posting open, requisition id, files, answers coverage). Use an agent-owned tab; after "not in Claude's tab group" re-run `tabs_context_mcp` with `createIfEmpty: true`.
2. Reject non-essential cookies (`Reject all` / `Decline`). Never `Accept all` for the applicant.
3. For each page: `get_page_text` (step indicator, labels, `*` markers, error text), then `read_page filter=all ref_id=<main ref>` (input types, hidden `type="file"`, any `type="password"`). The interactive filter is viewport-scoped and lists decoy upload buttons.
4. Classify every control with the `jf-chrome-form-widgets` table. Keep the inventory (control, label, type, recipe, read-back result) in a scratch notes file for section 4.
5. STOP and hand off, without screenshots or typing on credential pages (a read-only `get_page_text` on a Register page is how the observed portal was understood; never read back or store what is in the password fields), when you meet: a password field, a sign-in or Register or Create Account page, a captcha or "unusual activity" notice, an SMS opt-in, a privacy or truthfulness consent, a "conflict of interest" or "AI-use" style attestation, or a final button (Submit, Send application, Finish, Apply on a Review page). `Continue` on a non-final step is allowed only when it does not create an account or accept terms.
6. Fill plain text, textarea and file inputs from the answers file; everything else by recipe. After each step transition wait 3 to 5 s and `get_page_text`; confirm the step moved and no error text appeared before another click.
7. A widget type not in the table (rich-text box, drag-drop upload, address autocomplete, chip multi-select, calendar picker): try the closest recipe once, read back, and if the value did not commit hand that field to the applicant and log it as a new quirk. Do not retry more than twice.
8. Ask the applicant for missing answers once per step boundary, not mid-field. Then go to `jf-apply-handoff-record`.

## 4. Writing the new per-ATS skill

Do this after the first run that reached at least one fill step on a vendor, before the next application on it.

1. Create `.agents/skills/jf-ats-<vendor>/SKILL.md`, plus the two symlinks `.claude/skills/jf-ats-<vendor>` and `.cursor/skills/jf-ats-<vendor>` (target `../../.agents/skills/jf-ats-<vendor>`, `tests/test_skill_layout.py` requires them), using the section layout of `jf-ats-workday`: purpose line with the stop-before-Submit rule, Symptom/When, recipe, Pitfalls, Evidence, Related. One-line symptom-first description. At most 150 lines.
2. Promote a quirk only if you can quote the tool result that showed it, with ATS and date, in Evidence. Everything else goes under "Hypothesis, not observed" or is left out.
3. Reference `jf-chrome-form-widgets` for widget recipes; add only ATS-specific facts. A quirk that holds on any site belongs in `jf-chrome-form-widgets`, not here.
4. Public-release hygiene: no names, contact details, employer or tenant names (write "a <vendor> tenant"), salary, case-study links or private motives. Refer to "the applicant".
5. Wire it in: add the host pattern to the routing table in `jf-apply-core`, and change the matching row of the table above from hypothesis to the new skill's name.
6. No silent drift. When a later run contradicts a line in any jf-ats-* skill, edit the line in the same change, add a dated Evidence line with the quoted result, and downgrade the line to hypothesis if you did not re-verify. Never delete an old observation without recording the contradiction.
7. Have a fresh-context reviewer check each claim against the notes before the skill is committed.

## Pitfalls

Treating the observed portal as a template for other vendors; clicking Continue on a Register page; screenshotting or reading a credential page; trusting `form_input` success on non-text controls; writing guessed selectors into a skill as fact.

## Evidence

- Avature-style portal, 2026-10-19: `Uploaded 1 file(s) to file input`; after `Continue` and a 3 s wait, page title `Register | <firm>` with `Password *`, `Password confirmation *`, SMS opt-in and two consent checkboxes in the text.
- Credential-page screenshot, Workday "Create Account" tab, 2026-10-19: `Permission denied for this action on this domain` (see `jf-ats-workday`).
- Not observed: any Lever, iCIMS, SmartRecruiters, Taleo or Oracle run, and anything after the Register page.

## Related

`jf-apply-core`, `jf-chrome-form-widgets`, `jf-apply-handoff-record`, `jf-ats-workday`.
