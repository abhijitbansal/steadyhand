---
name: jf-ats-workday
description: "A *.myworkdayjobs.com posting or /apply page shows 'Start Your Application' (Autofill with Resume, Apply Manually, Use My Last Application), a sign-in or Create Account wall, 'current step N of 6', an 'Errors Found' banner after Save and Continue, buttons that reject form_input, or autofilled work history with merged titles. Use when filling a Workday application through claude-in-chrome."
summary: "Workday application recipe (myworkdayjobs.com): sign-in wall, autofill repair, buttons that reject form_input."
compatibility: "Needs a browser tool (written against claude-in-chrome). The Submit guard, scripts/hooks/apply_guard.py, is a Claude Code hook; in any other agent, stopping before Submit rests on you."
---

# Workday applications (claude-in-chrome)

Fill every field that is safe to fill. Stop before the final Submit on the Review step and hand over. Hard rules live in `jf-apply-core` and widget recipes in `jf-chrome-form-widgets`; this file adds Workday facts only. Never see, type or store a password. Never tick Terms, privacy, truthfulness, conflict-of-interest or AI-use boxes: the applicant does (`jf-apply-core` rule 3 lists four it may select after the applicant says yes to this form's wording). Free text traces to the fact sheet and passes the outbound-text guard before it is typed. Read values back before hand-over and log only read-back or applicant-reported values.

## When

Host `<tenant>.wd<N>.myworkdayjobs.com` (observed on wd5 only; other `wd<N>` hosts hypothesis). Observed on two tenants, one per route: autofill (tenant A) and manual (tenant B).

## 1. Entry

1. Preflight first (`jf-apply-core`). The posting body can say "Applications for this job will be accepted at least until <date>"; compare with today. Capture the requisition id: the posting URL tail after the last underscore (observed `JR...` on tenant A, `R...-1` on tenant B) and compare it with the job record.
2. Navigate to `<posting URL>/apply` (the posting's Apply button is `button "Apply"` with an href ending `/apply`). Wait 3 s, then `get_page_text`. Without the wait the text was only the shell (`Skip to main content ... Sign In ...`).
3. The entry page lists three buttons with hrefs ending `/apply/autofillWithResume`, `/apply/applyManually`, `/apply/useMyLastApplication`. Recommendation (judgment from two runs, not a controlled test): Apply Manually, or Autofill plus the full audit in section 4. Use My Last Application was never clicked: hypothesis.

## 2. Account wall (agent never sees credentials)

- Signed out, Autofill with Resume leads to `button "Sign in with Google"`, `button "Sign in with LinkedIn"`, `button "Sign in with email"`. The manual route led to a tab titled "Create Account". Click none of them. Tell the applicant: "Sign in or create the account in this tab, then reply 'signed in'. I will not see or type credentials." Then wait.
- Do not screenshot a credential page: on the "Create Account" tab a screenshot returned `Permission denied for this action on this domain`. Whether read tools work there, or screenshots after sign-in, was not tested.
- On "signed in": `tabs_context_mcp` (add `createIfEmpty: true` only if the group is gone; tabs the applicant opened can be invisible), then `get_page_text` on the same tab. Expect `current step 1 of 6`. Ask everything already visible up front (jf-apply-core preflight 6), then once more at each step boundary for questions a new step reveals.
- Cookie banner (tenant B): `Decline` / `Accept Cookies`. Click `Decline`. It can still be on screen after later clicks.

## 3. The six-step wizard

Step names observed. Tenant A: Autofill with Resume, My Information, My Experience, Application Questions, Voluntary Disclosures, Review. Tenant B: My Information, My Experience, Application Questions 1 of 2, Application Questions 2 of 2, Voluntary Disclosures, Review. Read the names from `get_page_text` (`current step 3 of 6`); never assume them.

At the start of each step:
1. `get_page_text`: labels, `*` required markers, `Errors Found` blocks, dates as `current value is MM/YYYY`.
2. `read_page filter=all ref_id=<main ref>` for refs and input types.
3. Write a checklist: every starred label plus every section header, optional ones included (Work Experience, Education, Certifications, Languages, Resume/CV, Websites, Social Network URLs). Mark each fill, skip or ask. The Websites section was skipped on tenant B and the applicant caught it.

`get_page_text` does not show typed text-box values (Job Title* read empty while filled). `read_page` shows a text input's value as its name, but a textarea only as its label: its old value appeared only in the `form_input` echo `(previous: ...)`. Hypothesis, not tried: `javascript_tool` reads values.

| Control | Workday fact |
|---|---|
| text, textarea | `form_input`; echo `(previous: "")` is fine here. Multi-line text with `\n` was accepted. |
| file | Interactive filter shows `button [ref] type="button"` ("Select file"), a decoy: `file_upload` returned `Element is not a file input. Found: <button type="button">`. The real one is `button [ref] type="file"`, listed only by `read_page filter=all ref_id=<container>`. Success: `Uploaded 1 file(s) to file input`, then page text `Successfully Uploaded!`. |
| date | Click the Month spinbutton, `type` `082023` without a slash; page text then reads `current value is 8/2023`. Year-only: click Year, type `2010`. |
| checkbox, radio | Real `computer` click. `form_input` printed `Checkbox checked (previous: false)` and `ok` but a radio stayed unset and a checkbox left `The field To is required and must have a value.` After the real click, the To date field disappeared. |
| dropdown button | `form_input` fails with `Element type "BUTTON" is not a supported form input`. Use the recipe in `jf-chrome-form-widgets`; the label changes (`Select One Required` to `No Required`), confirm with `find`. |
| repeating blocks | `Add` / `Add Another` / `Delete` shift every ref. Re-run `read_page` after each. |

Dropdown facts: option wording differs per question (see section 5), so open and read the options before choosing a type-ahead string. After a second opener click, `read_page` showed the same `listbox` with the first dropdown's options (likely stale), one option had no label text, and `find` saw no open list; keyboard `n` then Return worked and `find` read back `No Required`. "How Did You Hear About Us?" opened a category list first (one tenant), then accepted a typed source plus Enter; that was checked by screenshot only.

Save and Continue and Continue:
- The same ref (`ref_10`) was the primary button on every step on both tenants. After a click, wait 4 to 5 s, `get_page_text`, confirm `current step N of 6` moved and no `Errors Found` appeared.
- Never re-click on unchanged text. Take a fresh `read_page filter=interactive` and read the heading first; a screenshot also works. Observed: a second click on the shared ref landed on the next step before any entry and produced `Errors Found` for every required field. Cause not proven.
- Observed once: text still said `current step 3 of 6` after two clicks and waits of 4 s and 5 s; a screenshot then showed the next step.

## 4. Autofill repair audit (autofill route only)

Autofill filled My Experience wrongly on tenant A. For every "Work Experience N" block read Job Title, Company, From/To and Role Description, and compare with the resume file (the source of truth). Observed defects:
- Job Title held "<employer> - <title>" and Company was empty.
- A title cut in two, its tail landing in Company.
- A Role Description held another job's text, or the resume's header block including a link line.
- A fourth phantom entry whose Company held a resume section heading (removed with its `Delete` button).
- Empty Website rows (`URL*` required) and an Education row with school and field filled but Degree, GPA and years empty.

Repair with `form_input`, delete phantom blocks, re-read. Role Descriptions use the tailored resume's bullets. Degree: click, `type` `Master`, Return gave `Masters` in page text. Manual route: expect `Add Another` per job and one typed date pair each.

School typeahead (manual route, tenant B): the page says to type the name and press Enter, or type "Other". All of the full name, a shorter name and "Other" returned `No Items.`. Stop after three tries. Education had no star and Save and Continue passed after the empty entry was deleted. If a school is starred, hand it to the applicant.

## 5. Questions, disclosures, terms

- Free-text question ("Why are you interested"): write to a file, guard, show the applicant, then `form_input`.
- Eligibility and sponsorship dropdowns: fill only from the applicant's answers file. Conflict of Interest and the AI-use acknowledgment dropdowns: applicant only (observed: listed, not touched).
- Voluntary Disclosures (ethnicity, gender, veteran status dropdowns): use the applicant's answer bank. If a row is missing, ask the applicant once and, with their approval, add it to the bank with `uv run jf bank add --key <key> --label-text "<the question>" --value "<their answer>" --policy <their choice>` (see `jf-bank`; `profile/application-answers.md` is generated from the bank, so never edit it by hand); never default to "decline". Observed: "decline" came from a stale file and the applicant redid the answer on this form and one other. Wording differs per question ("Decline to State" versus "I do not wish to self-identify"); the type-ahead string `I do not` matched nothing for ethnicity.
- Phone Device Type was not in the answers file and an assumed value was entered: ask instead.
- The Terms checkbox is `checkbox "on"` with its sentence in a neighbouring node ("By selecting the checkbox, you agree to our Terms and Conditions and Applicant Privacy Policy."). Leave it.
- The agent never reached the Review step. Hypothesis, not observed: its last button is Submit. Do not click it; go to `jf-apply-handoff-record`.

## Pitfalls

Trusting a `form_input` success line on any non-text control; clicking a ref twice; screenshot-only verification (two dropdowns were wrong); skipping optional sections; entering EEO or phone type from assumption; leaving the requisition id out of the record.

## Evidence

- Workday tenant A, 2026-10-19: `Element is not a file input. Found: <button type="button">`; `Successfully Uploaded!`; `Errors Found` with `The field Phone Device Type is required and must have a value.`; autofill defects read from the `(previous: ...)` echoes and `read_page`.
- Workday tenant B, 2026-10-19: `Element type "BUTTON" is not a supported form input`; `Checkbox checked (previous: false)` then `The field To is required and must have a value.`; `No Items.`; `Permission denied for this action on this domain`; `Select One Required` to `No Required` via `find`.
- Not exercised: Use My Last Application, the Review step, disability and other tenant-specific questions.

## Related

`jf-apply-core`, `jf-chrome-form-widgets`, `jf-apply-handoff-record`, `jf-ats-new-or-custom` (for a tenant that behaves differently).
