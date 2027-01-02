---
name: jf-ats-ashby
description: "A jobs.ashbyhq.com/<org>/<uuid>/application page shows an 'Autofill from resume' upload block above Name and Email, text boxes that all read 'Type here...' with no label, a Location combobox reading 'Start typing...', plain-text option groups for how-did-you-hear, work authorization, Yes/No and EEO, and 'Submit Application'. Use when filling an Ashby application through claude-in-chrome."
summary: "Ashby application recipe (jobs.ashbyhq.com forms) for claude-in-chrome; stops before Submit."
compatibility: "Needs a browser tool (written against claude-in-chrome). The Submit guard, scripts/hooks/apply_guard.py, is a Claude Code hook; in any other agent, stopping before Submit rests on you."
---

# Ashby applications (claude-in-chrome)

Fill every field that is safe to fill. Stop before the final Submit and hand over: never click `Submit Application`. Never see, type or store a password. Never choose consent, truthfulness, criminal-record or other legal attestation answers: the applicant does (`jf-apply-core` rule 3 lists four it may select after the applicant says yes to this form's wording). Free text traces to the fact sheet and passes the outbound-text guard before it is typed. Read values back before hand-over and log only read-back or applicant-reported values. Hard rules live in `jf-apply-core`; widget recipes live in `jf-chrome-form-widgets`. This file adds Ashby facts only.

## When

URL `jobs.ashbyhq.com/<org>/<uuid>/application`, with Overview and Application tabs at the top. Observed on two tenants (2026-10-19), one single page each. Not observed: login, account creation, captcha, a multi-step Ashby flow, or the Overview URL without `/application`.

The agent's tab group cannot see tabs the applicant opened (the group reset more than once). If `job.md` holds only a job-aggregator URL, ask the applicant to paste the Ashby form URL, then open it in an agent-owned tab. Do not click aggregator Apply buttons.

## 1. Open and discover

1. Preflight and files first (`jf-apply-core`). Load `browser_batch` in the first ToolSearch.
2. `navigate`, then `get_page_text`. In both runs it supplied every label and option in page order, including the EEO block, and showed `Submit Application`.
3. `read_page filter=interactive` gave refs but no labels: text boxes read `textbox "Type here..."`, URL boxes `textbox "https://example.com..."`. It is viewport-scoped, so it lists only what is on screen. `find` with a descriptive query was never run on Ashby; hypothesis, try it first, since on Greenhouse it returned labelled refs. Otherwise map refs to labels by page order against the `get_page_text` list, and re-read refs after each scroll. Refs differ per tenant: never reuse them.
4. Build a field table: label, widget, planned value, source (answer bank, fact sheet, applicant). Questions the bank lacks go to the applicant in one batch before typing.

## 2. Fill loop

Work in screens: one `browser_batch` that sets the visible fields, scrolls 5 to 6 ticks, runs `read_page filter=interactive`, and screenshots; then the next screen. This worked for the text fields, `file_upload` and scroll in a single call.

| Field | Do |
|---|---|
| Name, Preferred first name, Email, Phone, LinkedIn, Website, short text, textarea | `form_input` by ref. Echoes `Set text value`, `Set email value`, `Set tel value`, `Set url value`, `Set textarea value`, each `(previous: "")`. A dashed phone number kept its dashes. |
| Resume, Cover Letter | `file_upload` on the field-level ref: `button "Resume" type="file"`, `button "Cover Letter" type="file"`. Result `Uploaded 1 file(s) to file input: <name> (<size> total)`. A `.txt` and a `.pdf` cover letter were both accepted. Not every posting has a Cover Letter field. |
| Location | `combobox "Start typing..."`. Click by ref, type the city, wait 2 s, screenshot, click the suggestion row by coordinate. Typing alone is not a commit. Seen on both tenants. |
| How did you hear, work authorization, Yes/No, Gender, Race, Veteran Status | Click the option by coordinate from a screenshot. The options are not listed by `read_page filter=interactive` in the regions viewed. |
| "Why this company" textarea | Draft from the fact sheet, run the guard, show the applicant, then `form_input`. The observed run typed it first and asked afterwards. |

Resume order. Two upload inputs exist. The top one, under "Autofill from resume" (`Upload your resume here to autofill key application fields.`), shows as `button [ref] type="file"` plus `button "Upload file"`. Both runs used only the field-level `Resume` input, and one run uploaded it after the text fields: the earlier fields looked unchanged in a screenshot. Recommendation: upload to the field-level input first, so any prefill happens before typing. The top autofill input was never used: hypothesis, not observed, including whether it overwrites typed values.

Re-upload. After an upload, `read_page` shows `button "Delete file"` beside the field. One run uploaded a PDF cover letter onto the same ref that already held a `.txt` and got the success string without clicking Delete; whether it replaced or stacked was never read back. Hypothesis, not observed: click `Delete file` first, then upload, then confirm the filename on screen.

## 3. Read-back for option groups

`form_input` does not apply. A click on an option was verified only visually: a full-scale screenshot, or `computer zoom` on the group's region (used once). In one run the agent's own hand-over said a work-authorization click was not confirmed; in the other it said it had checked the selections on screen. Zoom on each group after the click and say what the zoom shows. Hypothesis, not tried: `find` or `read_page filter=all` exposing the selected state of an option group.

## 4. Self-ID (EEO) and policy answers

- The EEO block appeared on one tenant, read from the DOM text: Gender (Male, Female, Decline to self-identify); Race with the Hispanic or Latino option inside the same list (Hispanic or Latino; White; Black or African American; Native Hawaiian or Other Pacific Islander; Asian; American Indian or Alaska Native; Two or More Races, each marked `(Not Hispanic or Latino)` except the first; Decline to self-identify); Veteran Status (protected veteran; `I am not a protected veteran`; decline). The other tenant had no EEO block. Seen once.
- Re-read the answer bank's EEO row at the start of every run and match its wording to the option text above. The row changed during one batch after two forms had been filled; the applicant then edited those forms and the agent never re-read them. Re-read values after any policy change.
- Salary expectation (both tenants), start date, criminal-record and languages (one tenant each), and sponsorship questions are answer-bank items. The bank had no entry for criminal record or languages, so both stayed blank and went to the applicant. Never state current compensation, and never open the private compensation file.
- Criminal-record text on one tenant said the application consents to a record check: an attestation. Leave it to the applicant.

## 5. Final sweep and hand-over

1. Scroll to the top and check each screen against the field table for empty required fields. Typed values were not exposed by `read_page filter=interactive`: boxes already filled with `form_input` still listed only their placeholder. `get_page_text` was not tried after filling. Use the `(previous: ...)` echo plus a full-scale screenshot per screen; hypothesis, not tried: `read_page filter=all` or `javascript_tool` reading values.
2. Zoom each option group. Screenshot the final screen, scrolling to a field near `Submit Application`, never clicking it. Deliver the image where the applicant can open it (`jf-apply-handoff-record`).
3. Hand-over: values with their source, inferred choices flagged, and the exact tasks left (attestations, Submit, reply 'submitted'). Do not write the record yet.

## Pitfalls

- Unlabelled refs make a wrong-field fill easy. Check each `form_input` echo against the expected field before moving on.
- Hand over unverified clicks as unverified. Do not write "selected" for an option you did not zoom on.
- Do not fill a field only because the form accepts it: a required question missing from the bank is a question for the applicant.

## Evidence

- Ashby, 2026-10-19, `[form_input] Set text value to "<name>" (previous: "") [form_input] Set email value to "<email>" (previous: "") [form_input] Set tel value to "<phone>" (previous: "")`, then `Set url value`, `Set textarea value`.
- Ashby, 2026-10-19, `[file_upload] Uploaded 1 file(s) to file input: <resume>.pdf (103 KB total)` inside one `browser_batch`.
- Ashby, 2026-10-19, `read_page`: `button [ref_6] type="file"`, `button "Upload file" [ref_7]`, `textbox "Type here..." [ref_8] type="text"`, `button "Resume" [ref_10] type="file"`; later `button "Delete file" [ref_24]`.
- Ashby, 2026-10-19, after `form_input` set two URL boxes, `read_page` still listed `textbox "https://example.com..." [ref_17] type="url" placeholder="https://example.com..."` with no value.
- Ashby, 2026-10-19, page text: `Autofill from resume`, `Upload your resume here to autofill key application fields.`, ending `Submit Application`.
- Ashby, 2026-10-19, `computer zoom` result `Successfully captured zoomed screenshot of region (600,400) to (1240,620)`.

## Related

`jf-apply-core`, `jf-chrome-form-widgets`, `jf-apply-handoff-record`, `jf-ats-greenhouse`, `jf-ats-new-or-custom`, `.agents/skills/jf-apply/SKILL.md`, AGENTS.md (Hard rules, Application record).
