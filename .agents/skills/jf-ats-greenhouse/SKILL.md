---
name: jf-ats-greenhouse
description: "A job-boards.greenhouse.io posting shows the job text with an inline single-page form below it (First Name, Last Name, Email, a Country flyout beside Phone, Resume/CV and Cover Letter attach buttons, react-select questions reading 'Select...', a privacy checkbox or dropdown, 'Submit application'), and form_input says 'Set text value' on a dropdown that did not commit. Use when filling a Greenhouse application through claude-in-chrome."
summary: "Greenhouse application recipe (job-boards.greenhouse.io forms), including react-select dropdowns that do not commit."
compatibility: "Needs a browser tool (written against claude-in-chrome). The Submit guard, scripts/hooks/apply_guard.py, is a Claude Code hook; in any other agent, stopping before Submit rests on you."
---

# Greenhouse applications (claude-in-chrome)

Fill every field that is safe to fill. Stop before the final Submit and hand over: never click `Submit application`. Never see, type or store a password. Never tick or choose truthfulness, terms, employment-agreement or other legal attestation fields: the applicant does (`jf-apply-core` rule 3 lists four it may select after the applicant says yes to this form's wording). A plain privacy-notice acknowledgment may be ticked only under the `jf-apply-core` exception. Free text traces to the fact sheet and passes the outbound-text guard before it is typed. Read values back before hand-over and log only read-back or applicant-reported values. Hard rules live in `jf-apply-core`; widget recipes live in `jf-chrome-form-widgets`. This file adds Greenhouse facts only.

## When

Host `job-boards.greenhouse.io/<org>/jobs/<id>`, observed on three boards (2026-10-10). Not observed: `boards.greenhouse.io`, company pages embedding the form, login, account creation or captcha. On those, use `jf-ats-new-or-custom`.

## 1. Open and discover

1. Preflight and files first (`jf-apply-core`). The Cover Letter control is an attach button, not a textarea: save a plain-text copy of the approved cover letter in the job folder and run the outbound-text guard on it before opening the browser (one run made it mid-form, after the form was open).
2. `tabs_context_mcp` with `createIfEmpty: true`, then `navigate` to the posting. The form is inline under the job text; do not click the `Apply` button.
3. `find` with a descriptive query: "every application form field: text inputs, comboboxes/selects, file inputs, textareas, checkboxes, and the submit button, include each question's label". It returns refs without scrolling. The cap is real: `Found 27 matching elements (showing first 19, use a more specific query to narrow results)`. Run a second query for the rest (for example "all other form questions after LinkedIn Profile").
4. `read_page filter=interactive` returned only `button "Apply"` and a link before scrolling, on two boards. After `scroll_to` the first field (one board) it listed the fields. `get_page_text` returned about 25 KB of job text: skip it.
5. Build a field table: ref, label, widget, planned value, source (answer bank, fact sheet, applicant). Any label not covered by the bank goes in one batch of questions to the applicant before typing.

## 2. Fill by widget

| Field | Do |
|---|---|
| First, Last, Preferred name, Email, Phone, Website, LinkedIn, city-and-state textbox | `form_input` by ref, all in one parallel batch. Echo `Set text value to "X" (previous: "")`. A `tel` value comes back as digits only: a dashed number was echoed with the dashes removed. |
| Resume/CV, Cover Letter | `file_upload` with an absolute path on the ref whose entry ends in `(file)`. Labelled by field (`button "Resume/CV" (file)`, `button "Cover Letter" (file)`) on two boards, `button "Attach" (file)` on the third (two of them, resume first, cover second). Works inside a parallel batch. Result: `Uploaded 1 file(s) to file input: <name> (<size> total)`. |
| Every `combobox` (Country flyout, residence, sponsorship, authorization, relocation, EEO) | Never `form_input`. Recipe and read-back are in `jf-chrome-form-widgets`. |
| Location (City) | Click the field, type `City` or `City, State`, wait 2 s, screenshot, click the suggestion row (`City, State, Country`). Typing alone is not a commit. Seen on two boards. |
| Accessibility-accommodations textarea | Leave blank unless the applicant supplies text. |

Phone-country flyout: a separate `combobox "Country"` sits before Phone. Its sibling is `textbox "Country search"` on one board and `button "Toggle flyout"` on another. It is not the residence-country question (`What is your current country of residence?`). Inventory both up front. After `form_input` on the `Country` combobox the run never read it back; on another board the final sweep found it empty (find text: `currently appears empty/unselected`).

## 3. Option wording differs per employer

If no option matches the answer-bank wording exactly, list the options and ask the applicant; never invent one. Log the exact option text that was selected. Seen across the three boards:

- Work authorization: a Yes/No `Are you legally authorized to work...` plus a separate sponsorship Yes/No; elsewhere a sponsorship-only question; elsewhere a single list of several statements (valid work permit without sponsorship, authorization by nationality, needs sponsorship, not authorized). The applicant's real status may not match any statement exactly: ask which to pick, do not map silently.
- Relocation: Yes/No with an `N/A` option on one board; "open to relocating to named office cities" on another.
- Self-ID (EEO): Gender, `Are you Hispanic/Latino?` (separate from race) and `Veteran Status`. Option text reported after screenshot, not read from the DOM: `Decline To Self Identify` for gender and Hispanic/Latino, `I don't wish to answer` for veteran status. Re-read the answer bank's EEO row at the start of every run, then match its wording to what the screenshot shows.
- Presence differs: one board had no self-ID block in any `find` result.

## 4. Consent and legal

- Privacy acknowledgment seen as `checkbox "Acknowledge/Confirm"` (CCPA) on one board and as `combobox "GDPR Disclosure"` on another. Tick or choose it only under the `jf-apply-core` privacy-notice exception (`jf bank resolve` exact); otherwise leave it.
- To learn the options: click the control, screenshot, press Escape, never click an option. Verified once; the GDPR list had the single option `Acknowledge/Confirm`.
- Employment-agreements and post-employment-restriction questions are a legal attestation: show the question and options, leave it untouched, and do not recommend an answer unless the applicant asks (then follow `jf-apply-handoff-record` step 7). One hand-over said "Yes is the safer choice"; do not do that.

## 5. Final sweep and hand-over

1. `scroll_to` the top, then `find` "any required field still showing Select... or empty, plus the Country select next to Phone and its current value". This caught an empty phone country and an unanswered legal question.
2. Read back every combobox (`jf-chrome-form-widgets` recipe) and compare with the field table. Full-scale screenshot for any visual check.
3. Final screenshot with `save_to_disk`. Scrolling to a field near the Submit button is fine; never click it. Deliver the image where the applicant can open it (`jf-apply-handoff-record`), not only an OS temp path.
4. Hand-over: list entered values with their source, inferred choices flagged with the fact-sheet line, and the exact tasks left (consent, attestation, Submit, reply 'submitted'). Do not write the record yet.

## Pitfalls

- `form_input` on a combobox prints success and does not commit (`Set text value to "Yes" (previous: "")`). On one board three of the four dropdowns it was applied to had to be re-selected by click (one visibly lost its value, two had no clear icon); the fourth, a Country box, was never read back. See `jf-chrome-form-widgets`.
- Click by ref on a react-select combobox did not open the menu on one board; clicking its coordinates did. Never type behind an unconfirmed open: keystrokes go to unknown focus.
- Chained clicks (option, then next control) without a screenshot between them used coordinates from a scaled screenshot; option rows sat 36 px below the control on one board and 68 px on another.
- Questions the bank lacked (days on site, relocation, work-authorization statement) were answered by inference and flagged afterwards. Ask first; inference from the fact sheet needs the cited line.
- Do not click the `Create alert` link (opens a sign-in page), `Autofill my application` (never clicked, behaviour unknown) or `Locate me` (never clicked, hypothesis: asks for location permission).

## Evidence

- Greenhouse, 2026-10-10, `Found 18 matching elements` then `Found 12 matching elements` on one board; `Found 27 matching elements (showing first 19, use a more specific query to narrow results)` on another.
- Greenhouse, 2026-10-10, `Uploaded 1 file(s) to file input: <resume>.pdf (107 KB total)` and `Uploaded 1 file(s) to file input: <cover>.txt (1 KB total)`.
- Greenhouse, 2026-10-10, `Set text value to "Yes" (previous: "")` on a combobox, followed by the agent finding the dropdowns lacking the clear icon and re-selecting by click.
- Greenhouse, 2026-10-10, `Set tel value to "<digits only>" (previous: "")` after a dashed number was sent.
- Greenhouse, 2026-10-10, sweep result `combobox "Country" ... currently appears empty/unselected` and `Required field showing "Select..." placeholder text`.
- Field list seen (from `find` and `read_page` results). All three boards: first and last name, email, phone-country flyout, phone, resume, cover letter, LinkedIn, a sponsorship question. Two boards (one board's list was capped at 19 of 27 fields, so 8 were never listed): city typeahead, self-ID block, a relocation question, a preferred-name textbox (labelled differently on each). One board each: website, residence textbox, prior-employment, employment-agreements, accessibility textarea, CCPA checkbox, GDPR dropdown.

## Related

`jf-apply-core`, `jf-chrome-form-widgets`, `jf-apply-handoff-record`, `jf-ats-new-or-custom`, `.agents/skills/jf-apply/SKILL.md`, AGENTS.md (Hard rules, Application record).
