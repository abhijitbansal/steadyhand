---
name: jf-apply-core
description: "Starting a job application in Chrome and the agent has not yet checked the posting, the case-study link (may return 404), the answers file (questions not covered), the tabs (user-opened tabs are invisible) or the instruction (ambiguous). Use when running /jf-apply for any job: preflight, pick the jf-ats-* skill from the URL host, fill loop, then hand over. Stops before Submit."
summary: "Orchestrates one application: preflight, pick the per-ATS skill, fill loop, hand over before Submit."
compatibility: "Needs a browser tool (written against claude-in-chrome). The Submit guard, scripts/hooks/apply_guard.py, is a Claude Code hook; in any other agent, stopping before Submit rests on you."
---

# Orchestrating one application

**Tool mapping.** Tool names in this skill are claude-in-chrome's (`form_input`, `read_page`, `get_page_text`, `computer`). Any browser tool works if it can read the page text or accessibility tree, click by reference or coordinates, type, and take a screenshot: map the names and keep every rule. Outside Claude Code no hook stops a Submit click, so you stop before it yourself.

Fill every field that is safe to fill, never click Submit, hand over a verified read-back. The applicant clicks Submit. Per-ATS skills add only ATS facts; widget recipes live in `jf-chrome-form-widgets`; hand-over and the record live in `jf-apply-handoff-record`.

## Hard rules (every jf-ats-* skill defers here)

1. Never click Submit, Send, Apply or Next on a final review step.
2. Never see, type or store a password. At sign-in or create-account, stop and hand over.
3. Truthfulness and terms certifications, SMS opt-ins, legal and attestation answers belong to the applicant. Leave them untouched, with two exceptions. First, a truthfulness certification, criminal history, the I-9 statement and the at-will statement: show the applicant this form's exact wording with the saved answer (the guidance in `profile/application-answers.md`), and select it only after they say yes for this form. Wording that mixes one of these with terms, arbitration or a restriction stays untouched. Second: a plain privacy-notice acknowledgment (CCPA, GDPR "acknowledge") may be ticked only when `jf bank resolve` returns it `exact` with policy fill-if-preauthorised; anything fuzzy or worded as authorize, accept, allow, retain or consent is left to the applicant. To learn the options: open, screenshot, Escape.
4. Every free-text answer traces to a line in the fact sheet and passes `uv run jf guard <file>` (prints `guard: clean`) before it is typed. Show it to the applicant first.
5. `profile/private-comp.md` is never read by an agent (AGENTS.md Hard rules). All other AGENTS.md hard rules apply.
6. Read values back from the page before hand-over. Log only read-back or applicant-reported values; mark the rest `assumed`.
7. LinkedIn: AGENTS.md governs: never click Easy Apply, Connect, Message or Follow; read-only browsing; stop on login wall, captcha or checkpoint. The Apply button may be clicked only when it hands off to an external company ATS; say so first and put the word "external" in that click's `action_summary` (the hook denies the click otherwise). Once the applicant has opened an Easy Apply modal themselves, the agent may fill fields inside it (see `.agents/skills/jf-apply/SKILL.md`). If the external form URL is not in `job.md` `urls`, ask the applicant to paste it or to open the page in the agent's own tab.

## Preflight (all before the first form field)

1. Work on a session branch off fresh `origin/main` (AGENTS.md). `status:` in `tracker/jobs/<job>/job.md` must be `tailored`, else stop.
2. Referral: `uv run jf contacts "<company>"`. If any contact exists, draft a Gmail `create_draft` (guard the text first, never send) and ask: wait for the referral or apply now.
3. Posting open and the right job. Open the first non-LinkedIn URL in `job.md` `urls`, read-only. Stop and ask the applicant if any of these holds:
   - the page says closed or "Not currently accepting applications";
   - the posting text states a deadline earlier than today (a "Posted N days ago" label does not clear it);
   - the requisition id in the URL or page differs from the tail of `job.md` `source_ids` (for example `workday:<tenant>:<id>`, `greenhouse:<org>:<id>`). `jf` has no field for it, so put the id in the read-back table and the record body;
   - two jobs in the batch share title and pay band (likely one role posted twice). Tell the applicant before filing both.
4. Files exist in `tracker/jobs/<job>/`: exactly one `*-Resume-<Company>.pdf`, `cover.md`, and a `*-Cover-Letter-<Company>.txt` copy (`cp cover.md ...`, then `jf guard` it) because most forms offer a file attach, not a textarea. Write any "why us" answer to `why-<company>.txt` and guard it. Some forms have no cover field; record "no cover-letter field".
5. Case-study link gate, before the batch starts, not per upload. If resume or cover carries a case-study link `<link>`: `curl -sI "<link>?preview=1"` first line must show `200`; `curl -sI "<link>/resume.pdf?preview=1"` must show `200` and `content-type: application/pdf`. Otherwise stop and tell the applicant the link is not live (unmerged PR, deploy gate, DNS, un-pushed `tracker/links.yaml`).  No override exists. If the applicant asks to upload anyway, say that this skill grants none and stop.
6. Answer coverage. Read `profile/answer-bank.yaml` through `uv run jf bank resolve --fields labels.json --ats <vendor>` (list the form's labels first with `jf form-inventory <saved.html> --labels-only` or by hand; EEO and disability rows verbatim; re-run at the start of every job, because the bank can change mid-batch; `application-answers.md` is a generated view, never edit it). Only `exact` rows are filled; `fuzzy` and `needs-human` go to the applicant. The salary entry ships as `always-ask`, so `resolve` withholds it and the applicant answers a pay question. If the person changed it to `fill`, `resolve` prints the figure into this session: type it into that one field and never copy it into a file, message or summary. List every question the form asks that the file does not cover, plus every owner-only item (consent, criminal history, conflict of interest, AI-use or employment-agreement attestation, SMS opt-in). Ask all of them in one structured question (AskUserQuestion when available) before filling. Workday reveals later steps only after sign-in: ask again at each step boundary, once per step.
7. Echo the interpreted instruction in one line before acting, for example "Skip job X; open the other four. OK?". Filling forms (and minting a link, when the site is on) comes after the echo.
8. Tabs and tools. Load the Chrome tools once, including `browser_batch`. Call `tabs_context_mcp` with `createIfEmpty: true`. The agent can drive only tabs in its own group; tabs the applicant opened are invisible. Create tabs one at a time and navigate each to the URL from `job.md`. After "not in Claude's tab group" or "tab group no longer exists", call `tabs_context_mcp` with `createIfEmpty: true` again and re-navigate; form state in lost tabs is gone.

## ATS routing (URL host to skill)

| Host pattern | Skill | Status |
|---|---|---|
| `job-boards.greenhouse.io/<org>/jobs/<id>` | `jf-ats-greenhouse` | observed |
| `jobs.ashbyhq.com/<org>/<uuid>/application` | `jf-ats-ashby` | observed |
| `<tenant>.wd<N>.myworkdayjobs.com/...` | `jf-ats-workday` | observed (wd5) |
| `jobs.<firm>.com/<locale>/careersmarketplace/` | `jf-ats-new-or-custom` | observed, stopped at Register |
| company site URL with `gh_jid=` | `jf-ats-greenhouse` | hypothesis: `job.md` held such a URL with a `greenhouse:` source id; whether the page embeds the Greenhouse form was not observed |
| Lever, iCIMS, SmartRecruiters, Taleo, Oracle, Big-4 portals | `jf-ats-new-or-custom` | hypothesis, no run |
| `linkedin.com` | none | not an ATS; rule 7 |

If the matched skill file is missing, use `jf-chrome-form-widgets` plus the discovery steps in `jf-ats-new-or-custom`.

## Fill loop

1. Open the form in the agent's tab. Confirm title and requisition id match preflight step 3.
2. Account wall: stop, say exactly what the applicant must do, wait. On "signed in", call `tabs_context_mcp`, then `get_page_text` to find the current step, and continue. Screenshots can be refused on credential pages; say so and wait.
3. Dump the page sections and build a checklist of every section, including optional-looking "Add" sections (Websites, Work Experience). Tick an item only after read-back.
4. Run the `jf-ats-*` recipe. Use `jf-chrome-form-widgets` for every non-text widget; a `form_input` success line is not evidence.
5. Question not in the answers file: stop and ask. Do not infer eligibility, legal or personal answers. If the options lack the answer's wording, list the options and ask; log the exact option text chosen.
6. Click Save and Continue only with the step confirmed; after it, wait 4 to 5 s and `get_page_text`. Never retry a primary-button click until the step indicator is confirmed.
7. At the final review step stop. Go to `jf-apply-handoff-record`.

## Pitfalls

- Handing the applicant fields the agent can fill (address, state, phone type, dropdowns) wastes owner time; the dropdown recipe is in `jf-chrome-form-widgets`.
- Guessing a value and flagging it afterwards (observed: a phone device type, an on-site-days answer). Ask first.
- Starting the batch before the link PR is merged and deployed, when the materials carry a case-study link (with the site off they carry none, and there is nothing to wait for).
- Reading a screenshot instead of the page to confirm a value.

## Tools in this repo

- `uv run jf ats-detect <job>` stores the vendor in `job.md`; `jf form-inventory`, `jf bank resolve`, `jf apply-record` and `jf cover-pdf` are described in `docs/reference/tooling.md` (Answer bank, Apply support).
- The submit-guard hook (`scripts/hooks/apply_guard.py`) inspects every claude-in-chrome call. Describe every click and key press in `action_summary` (what it selects or opens); a bare Enter or Space is denied unless the summary names the field or option it selects. JavaScript is for read-only inspection: code containing submit, dispatchEvent, KeyboardEvent or `.click(` is denied. For every browser tool other than claude-in-chrome (Playwright, Puppeteer, other browser MCPs whose tool name says chrome, browser, playwright or puppeteer) the hook denies every click, mouse, tap, drag and key press whatever the call carries, every script, and every typing call with a submit flag or a checkbox, radio or dropdown choice in a form fill that names its field type, and allows read-only calls, so use claude-in-chrome for application work. The hook is a backstop judged by tool name: it does not catch a driver whose name lacks those words (computer use, Selenium, WebDriver), a scripted fetch POST, spaces typed while a button has focus, a dropdown set by a chrome-devtools fill (it names no field type) or a ticked certification checkbox, so the rules above bind you.

## Evidence

- Link gate: Ashby, 2026-10-19. `curl` printed `page 404` and `HTTP/2 404` while the PR was `{"mergedAt":null,"state":"OPEN"}`; the link was not live, and the applicant chose to upload anyway. That was the applicant's own call; this skill grants no override.
- Posting deadline: Workday, 2026-10-19. The posting text said applications were accepted "at least until October 15"; the agent flagged it, later reported "Posted 8 days ago" from the live page.
- Tabs: 2026-10-19. Five parallel `tabs_create_mcp` calls, then `Tab ... is not in Claude's tab group for this session` and `This session's tab group no longer exists`. A second reset came later without parallel creation, so parallel creation is a precaution, not a proven cause.
- Ambiguous instruction: 2026-10-19. A sentence about LinkedIn clicks was read as a request to fill a different form; two more rounds followed. The click was denied by the permission classifier. A verbal permission in a session does not change a rule: ask the applicant to state the instruction in one line (see "Echo the interpreted instruction" above).
- Credential page: Workday, 2026-10-19. A screenshot of a tab titled "Create Account" returned `Permission denied for this action on this domain`.
- Gaps found mid-flow: criminal history and languages (Ashby), street address, ZIP, state, phone type, conflict of interest, AI-use acknowledgment (Workday), SMS opt-in (custom portal).
- Missed section: Workday, 2026-10-19. The Websites "Add" section was skipped; the applicant noticed ("you missed adding site").
- Hypothesis, not observed: one up-front question removing all mid-flow asks; the Workday step-by-step asks are observed.

## Related

`jf-chrome-form-widgets`, `jf-apply-handoff-record`, `jf-ats-greenhouse`, `jf-ats-ashby`, `jf-ats-workday`, `jf-ats-new-or-custom`, `.agents/skills/jf-apply/SKILL.md`, AGENTS.md (Hard rules, Application record).
