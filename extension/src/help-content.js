// help-content.js: the words of the packaged help page (help.html). One entry per section of the panel (the names in
// panel-app.js SECTIONS) plus `pairing` and `banner`. Each entry says what the section shows and, for each control, what it
// does, when it is off, and what it never does. These texts describe what the code does today: change a button, a gate or
// a cap in the panel and change its line here in the same commit (help.test.js ties the labels and the section list to the
// source). Plain text only: help.js puts every string in with textContent. No answer values, no pay figures, no token.

/**
 * @typedef {{ name: string, does: string, disabledWhen?: string, never?: string }} HelpControl
 * @typedef {{ id: string, title: string, shows: string, buttons: HelpControl[] }} HelpSection
 */

/** @type {HelpSection[]} */
export const HELP_SECTIONS = [
  {
    id: "connect",
    title: "Connection status",
    shows: "The line in the header, under the name. It says Connecting, Not paired, Token rejected, jf local is not running, a server error with its status number, or Connected. While it says Connected the numbered steps and the More area appear.",
    buttons: [
      {
        name: "Status line",
        does: "Reports the state of the connection each time the panel reads the manager. It has no button; fix a red line by starting the manager (type /jf-local in Claude Code) or pairing again.",
        never: "Never shows the token.",
      },
      {
        name: "Help and info links",
        does: "Help in the header opens this page in a full tab. The small info link beside each step title opens it at that step.",
        never: "Never reads the page you are on: the help page is part of the extension and makes no network call.",
      },
    ],
  },
  {
    id: "pairing",
    title: "Pairing with the manager",
    shows: "The panel talks to one program: the local manager that uv run jf local starts on this computer, at 127.0.0.1 and a port. Pairing gives the panel that manager's address and its pairing token. There are two ways: press Pair the extension on the manager's Pair the extension page, or paste the token yourself under Connect to the manager.",
    buttons: [
      {
        name: "Pair the extension",
        does: "The button on the manager's Pair the extension page (the /pair page) sends a request to the panel. The panel then asks you, in a banner, whether to pair. Nothing is saved until you press Pair in the panel.",
        never: "Never pairs on its own: a request from a page waits in memory for at most 10 minutes, and only a press of Pair in the panel saves it.",
      },
      {
        name: "Token field",
        does: "Takes the token shown on the manager's Pair the extension page (press Show), or printed by uv run jf local in your own terminal, for pairing by hand. The field is masked and is emptied as soon as you press Save and test.",
        never: "Never shows a saved token again, and never sends it anywhere except to the manager on 127.0.0.1.",
      },
    ],
  },
  {
    id: "pair",
    title: "Pair with the manager?",
    shows: "The banner that appears after you press Pair the extension on the manager's page. It names the port (Pair with 127.0.0.1:<port>?) and never shows the token. If you are already paired with another manager, it also warns that this is a different server than the one you are paired with.",
    buttons: [
      {
        name: "Pair",
        does: "Takes the waiting request, asks the manager to confirm the token, and only when the manager answers saves the address and token. A refusal or no answer saves nothing and says so.",
        disabledWhen: "A press in the first second after a new request appears is ignored, so a click aimed at an older request cannot land on a newer one.",
        never: "Never saves a token the manager did not accept, and never pairs with an address that is not 127.0.0.1.",
      },
      {
        name: "Not now",
        does: "Drops the waiting request. Nothing is sent and nothing is saved.",
        never: "Never touches your existing pairing.",
      },
    ],
  },
  {
    id: "setup",
    title: "Connect to the manager",
    shows: "The connection form, open at the top of the panel until it is connected. It has the server address (127.0.0.1 and a port) and a masked token field.",
    buttons: [
      {
        name: "Save and test",
        does: "Checks the address, saves the address and token, and asks the manager to confirm them.",
        never: "Never accepts an address that is not on this computer (127.0.0.1), so the token cannot be sent to another host.",
      },
      {
        name: "Test connection",
        does: "Reads the manager again with the saved pairing. It appears once a token is saved.",
        never: "Never changes the saved pairing.",
      },
    ],
  },
  {
    id: "banner",
    title: "Banners",
    shows: "A banner is a box near the top of the panel. The panel has three: the pairing question (Pair with 127.0.0.1 and a port?), Looks submitted, and Recorded, which says what a record wrote.",
    buttons: [
      {
        name: "Banner buttons",
        does: "The pairing question and Looks submitted each have one button that does the thing they describe and one that dismisses the banner. Recorded has only Close. Dismissing changes nothing.",
        never: "Never acts by itself: a banner records, pairs or saves only when you press its button.",
      },
    ],
  },
  {
    id: "watch",
    title: "Looks submitted",
    shows: "A banner that appears after Fill and attach, when the same tab later shows a page that looks like a confirmation (a word such as thanks or confirmation in its address or title, or a known confirmation page). It says what it saw, how many answers would be recorded, and that the record is not committed. Watching stops after 30 minutes, when the tab closes, when the tab goes to another site, or when the panel finds the tab on another job.",
    buttons: [
      {
        name: "Record as applied",
        does: "Records the application, using the answers read back when Fill and attach finished, before you submitted. They are not read from the confirmation page. You can pick the method and the cover letter mode first.",
        disabledWhen: "While it is working, when the job is already recorded, when the job is no longer in the list, or when there are no saved answers to record.",
        never: "Never records from detection alone: seeing a confirmation page only shows the banner, and nothing is recorded until you press this button. A pay or copy-only answer is recorded with its label but not its value.",
      },
      {
        name: "Not now",
        does: "Hides the banner for this page. Close does the same after a record.",
        never: "Never records anything.",
      },
    ],
  },
  {
    id: "job",
    title: "Job",
    shows: "Step 1. The job this tab belongs to, with its status and how it was matched (by apply URL, posting URL, ATS job id, company name, or your pick). When the page matches no job, a search box lists your jobs so you can pick one; a job whose title the tab shows comes first, marked, and is still yours to pick.",
    buttons: [
      {
        name: "Job name",
        does: "Pressing the company and title of the matched job opens that job's page in the manager, in a new tab. While you are picking a job, Open in manager does the same for the job you picked.",
        never: "Never changes the job or the page. Moving to the new tab can clear a pick you have not confirmed, so confirm first or pick again when you come back.",
      },
      {
        name: "Confirm",
        does: "Shown right under the job you pressed. After you pick a job for this page, remembers the pick on this browser. If the job has no apply URL yet, it also sets this page as the job's apply URL in the tracker; that is a file change you commit later.",
        never: "Never changes a job that already has an apply URL: for those it remembers the pick on this browser only.",
      },
      {
        name: "Add this page as a job",
        does: "Opens a small form for the company and the job title. Pressing Yes, add it reads this tab's text and sends it to the manager as a candidate to review. Nothing is scored or tracked until you review it in the manager. At most 50 pages a day by default.",
        disabledWhen: "Not shown at all on a page that is already a job or a candidate, on pages that are not http or https, and on LinkedIn.",
        never: "Never offered, read or sent on LinkedIn: no script runs on a LinkedIn page for this button, and the first press reads nothing.",
      },
      {
        name: "Yes, add it",
        does: "The second press that reads the page text (at most 20,000 characters) and sends it with the company and title you typed.",
        disabledWhen: "While it is sending.",
        never: "Never sends anything if the tab changed since you opened the form.",
      },
    ],
  },
  {
    id: "docs",
    title: "Documents",
    shows: "Step 2. The state of the job's documents, decided from the real files in the job folder: Not started, No documents, Incomplete, Draft, Ready, Resume only or Missing. It lists the draft files (each opens read-only in a tab) and, once approved, the resume PDF and cover letter.",
    buttons: [
      {
        name: "Generate resume and cover letter",
        does: "Asks first, in the panel (Yes, generate), then starts a Claude drafting run for this job. It uses your Claude usage and takes a few minutes. Each run counts against a daily limit of runs started from the panel (8 by default, set with JF_EXT_RUNS_PER_DAY), shared with the Find jobs searches.",
        disabledWhen: "While a confirmation is pending, while another run is going (Check email, another job, or a search), or when Claude cannot run right now.",
        never: "Never starts without your second press, and never commits, pushes or sends email.",
      },
      {
        name: "Approve documents",
        does: "Asks first (Yes, approve), then checks the drafts, creates the company's case-study link when the case-study site is on, and renders the PDF. Read each draft file before you approve.",
        disabledWhen: "While it is working, or while another run is going.",
        never: "Never makes the link live: it goes live only after you merge your branch and it deploys (with the site off there is no link). Approving never commits or pushes.",
      },
      {
        name: "Generate again",
        does: "Starts a new drafting run after the same confirmation. The new draft replaces the old one.",
        never: "Never touches approved documents.",
      },
      {
        name: "Cancel",
        does: "Stops the current drafting run of this job, whoever started it (the panel or the manager).",
        never: "Never starts a run, and never commits or sends anything.",
      },
      {
        name: "Open",
        does: "Opens one file of the job folder, read-only, in a new tab.",
        never: "Never edits the file.",
      },
      {
        name: "Download",
        does: "On the resume and cover letter files: saves the file in your browser's download folder under its own name, ready for an upload dialog. It uses the downloads permission for this one purpose.",
        disabledWhen: "The manager refuses, and says why, unless the job is tailored, its record is complete and, when the case-study site is on, its case-study link is live: the same rule as Fill and attach.",
        never: "Never asks where to save, and never offers any file but the resume and the cover letter.",
      },
      {
        name: "Show in Finder",
        does: "Asks the manager to reveal that file in the job's folder in Finder.",
        disabledWhen: "The manager says so when it is not running on a Mac, or when the file is not in the folder.",
        never: "Never receives or shows the file's location: the manager only opens Finder.",
      },
      {
        name: "Copy path",
        does: "Puts the full path of that one file on the clipboard, to paste into an upload dialog.",
        disabledWhen: "The manager refuses, and says why, under the same rule as Download.",
        never: "Never shows the path in the panel or keeps it after the copy.",
      },
      {
        name: "Check again",
        does: "Checks whether the case-study link is live yet, when the case-study site is on. Press it after you merge and the deploy finishes. With the site off the button is not shown.",
        never: "Never creates or changes a link.",
      },
      {
        name: "Open in manager",
        does: "Opens this job's Documents section in the manager, in a new tab.",
        never: "Never sends the pairing token in the address.",
      },
    ],
  },
  {
    id: "applyrun",
    title: "Apply with Claude",
    shows: "Above the numbered steps, for a job whose documents are approved. Claude opens the form in a new tab, attaches the job's files, fills your saved answers and asks you the rest here. While it works the page is held: Claude cannot press Submit, and questions that are yours stay untouched. Keep the panel open: Claude can act only while the panel reports that the page is held.",
    buttons: [
      {
        name: "Apply with Claude",
        does: "Asks Chrome for access to the form's site, then starts the run. If you know people at the company, their names are shown first. After a run that stopped early the button reads Apply again with Claude, and you choose between finishing by hand and starting again.",
        disabledWhen: "While another step of the panel is busy. The manager refuses a job that is not tailored, one over the daily limit and, when the case-study site is on, one whose case-study link is not live. The panel shows its reason.",
        never: "Never submits the application, never fills pay, terms or passwords, and never starts on LinkedIn.",
      },
      {
        name: "Use this, Use and remember, Skip",
        does: "Answers a question Claude asks. Use and remember also saves the answer for later forms. Draft answer, under a long question, asks Claude for a text; it is used only after you press Use this. All questions shown together are sent together.",
        disabledWhen: "While the answer is empty, and while another press is being handled.",
        never: "Never offers to remember pay, legal or personal questions.",
      },
      {
        name: "Confirm for this form",
        does: "Selects your saved legal answer on the page, after you have read the form's full wording in the panel. I'll do it myself leaves the question to you.",
        disabledWhen: "While another press is being handled. A question that is too long to show whole has no Confirm button.",
        never: "Never selects a legal answer without this press, and never lets Claude select one.",
      },
      {
        name: "I need the page",
        does: "Pauses Claude, waits five seconds and gives you the page: for a cookie banner, an Apply button or Save and Continue. Press I'm done when Claude may go on. A sign-in page is unlocked for you without this press.",
        disabledWhen: "Until the form's tab is open, and while another press is being handled.",
        never: "Never lets Claude act while you have the page, and never lets it go on while a pay field has an answer.",
      },
      {
        name: "Stop",
        does: "Ends the run. What Claude filled stays on the page, and the page is released five seconds later.",
        disabledWhen: "Once the run is stopping.",
      },
      {
        name: "Release the page",
        does: "Appears when the local manager does not answer. It gives you the page although Claude may still be working in that tab.",
        never: "Never appears while the manager answers.",
      },
      {
        name: "Allow <host>",
        does: "Appears when the form comes from a second site inside the page. Pressing it asks Chrome for that one site and holds the form there too.",
        never: "Never asks for all sites.",
      },
    ],
  },
  {
    id: "fill",
    title: "Fill and attach",
    shows: "Step 3. The one solid button, and the quiet scan and fill buttons below it. After a run it reports what was attached, what was filled, what was already on the page, and how many answers still need you. It always ends with: Not submitted. Review, then press Submit yourself.",
    buttons: [
      {
        name: "Fill and attach",
        does: "In one press: attaches the job's resume PDF and cover letter to the page's upload fields, fills the answers that match your answer bank exactly (without overwriting anything already there), outlines what is left, and stops. On a form with several steps, press it again on each step.",
        disabledWhen: "While a run is going, and when the job is already recorded as applied.",
        never: "Never presses Submit or anything but a planned answer option, and never fills checkboxes, consents, pay or answers marked for you to give. It uploads only the job's resume PDF and cover letter, only when the job is tailored, its record is complete and, when the case-study site is on, its case-study link is live (otherwise it attaches nothing and says why), and never on LinkedIn.",
      },
      {
        name: "Allow <host>",
        does: "Appears when the page embeds a large form frame from a site that is not on the list of known application systems (the page says: This page embeds a form from <host>). Pressing it asks Chrome to let the extension read that one site, then scans again. Known application systems (such as Comeet, Greenhouse and Lever) are asked for by Fill and attach itself, in your click.",
        disabledWhen: "While a run is going.",
        never: "Never asks for a small frame (a captcha, a video or an ad), a LinkedIn frame or an address that is not https, and never asks for all sites.",
      },
      {
        name: "Skip the cover letter (resume only)",
        does: "A checkbox: attaches the resume but not the cover letter.",
        disabledWhen: "While a run is going, and when the job is already recorded.",
        never: "Never attaches anything else in its place.",
      },
      {
        name: "Scan page and plan",
        does: "Reads the form fields on the page and asks the manager which are fill, copy only, suggested or manual. The button then reads Rescan page. After the manager's Apply opens a tab, the panel scans it once by itself. When you come back to a tab you had scanned, it scans that tab again by itself once the page has loaded (same job, same page address apart from its hash): a fresh read-only scan, never a fill, and nothing from before is reused. It does not do this on LinkedIn, where only the Scan button reads the page.",
        never: "Never changes the page except to outline fields; it types and clicks nothing.",
      },
      {
        name: "Fill N exact matches",
        does: "After a scan, fills only the fields whose label matches an answer exactly, and reads them back. It appears when there is at least one such field. A dropdown that lists its options only when opened (react-select, typeahead) is filled by opening it and pressing the option with exactly that text.",
        disabledWhen: "While a scan or fill is going.",
        never: "Never fills a fuzzy match, a copy-only answer, a checkbox or a consent, never picks a dropdown option that only resembles the answer, never presses Submit, Next, a link or a checkbox, and never writes on LinkedIn.",
      },
      {
        name: "Plan with Claude",
        does: "Under the Fill and attach buttons, for a job whose documents are approved (tailored). The first press reads the form on the page (it writes nothing) and asks; Yes, plan it opens each dropdown once to read its options (nothing is chosen), then starts a Claude run on the manager that plans every field from the job posting, your answer bank and your fact sheet: the bank's exact answers, a draft for each free-text question, a question for you where nothing fits, the resume and cover letter upload fields, and what stays yours. It uses your Claude usage, and a daily limit of plans started from the panel applies. Each row then offers what you can do with it: type your answer and press Save answer (or Save to bank to keep it), press Use this answer on a draft (or Edit it first), or switch between your bank entry and Claude's suggestion when they differ. Every change is stored by the manager on your press, never as you type. When the plan is ready, Fill with plan does the page work in one press: it fetches the plan's values from the manager, attaches the resume and cover letter the plan names through the same upload gate (first, as Fill and attach does, then waits and reads the form again), types the answers and picks the dropdown options the page still has, reads every field back, tries once more what the page did not keep, and reports each row (required fields that are still empty first): filled, not filled and why, waiting for you, or yours to give. A draft is recorded as Claude's (generated) only while you left it unchanged; an answer you typed or edited is recorded as yours. After a fill, Plan the rest asks again and plans only the fields that are still empty and not yours.",
        disabledWhen: "While a plan is being made (Cancel plan stops it), while a fill is going, and, for Fill with plan, until the plan is ready (not while it needs edits). Not offered, with a note, until the job's documents are approved; not offered for a recorded job; not offered at all on LinkedIn.",
        never: "Never types into the page except on your Fill with plan press, and never presses Submit or anything but a planned answer option, fills a checkbox, consent, pay or copy-only answer, overwrites a field that already holds a different answer, or fills a field whose question changed since the plan. It uploads only the job's resume PDF and cover letter, only through the upload gate. A plan that touched a withheld value is held and never shown, and an answer you have not approved stays waiting.",
      },
    ],
  },
  {
    id: "review",
    title: "Review",
    shows: "Step 4. What is left for you: each form field with a tag (Will fill, Copy only, Suggested match, Fill yourself), the fields that were filled or skipped, upload fields the extension left alone, and any value the page did not keep.",
    buttons: [
      {
        name: "Copy",
        does: "Puts one answer on the clipboard so you can paste it yourself. It is how copy-only answers (such as pay) reach the form.",
        never: "Never types a copy-only answer into the page.",
      },
      {
        name: "Save to bank",
        does: "Under a Fill yourself question that no answer in your bank matches: type your answer and press it to add one entry to your answer bank (fill policy, the question as its label). The page is then planned again, so the field can be filled from the new entry. At most 30 a day from the panel (JF_EXT_BANK_ADDS_PER_DAY).",
        disabledWhen: "While an answer is being saved. Not offered for pay, compensation or identifier questions (SSN, date of birth, bank or passport numbers), checkboxes or file uploads.",
        never: "Never saves without your press, never saves a pay or sensitive question, and the manager refuses an answer that equals the pay figure or a withheld answer.",
      },
      {
        name: "Overwrite",
        does: "Replaces one field that already held a different answer, only for that field and only when you press it.",
        never: "Never overwrites on its own or on LinkedIn.",
      },
      {
        name: "Rescan",
        does: "Reads the page again after it changed since the scan, so the plan matches what is on screen.",
        never: "Never fills anything.",
      },
      {
        name: "Draft answer",
        does: "Under a free-text question the answers cannot fill (a text area, or a text box with a long question as its label). The first press only asks; Yes, draft it starts a Claude run on the manager that writes the answer from the job posting and your fact sheet, checks it, and shows it here in a box you can edit. It uses your Claude usage, and a daily limit of drafts started from the panel applies (20 by default, set with JF_EXT_ANSWERS_PER_DAY), counted apart from Generate and the searches. A question the manager withholds whole is refused and still uses a draft; a full day is refused.",
        disabledWhen: "While a draft is being made, and not offered at all for a job that is not yet being pursued or is closed.",
        never: "Never types into the page: only Put in field does, on your press. A draft that touched a withheld value is held and never shown.",
      },
      {
        name: "Check my edit",
        does: "Sends the text you edited to the manager's check again. Copy and Put in field stay off until it passes. Text that really differs from Claude's is your own: the claims checks are skipped for it, and the guard, pronoun, length and pay checks still run. Undoing the edit, or a change of whitespace only, brings every check back. Each press uses one of a daily number of checks started from the panel (60 by default, set with JF_EXT_ANSWER_CHECKS_PER_DAY), taken before the check runs.",
        disabledWhen: "Until you change the text, while a check is running, and when the day's checks are used up.",
        never: "Never sends the text anywhere but the manager on this computer.",
      },
      {
        name: "Put in field",
        does: "Types the checked draft into that one text box or text area, on your press, and says to read it before you submit. If the record is made after it, the answer is recorded as generated only when the manager's last answer said the text was Claude's and the text is unchanged; any other text is recorded as yours.",
        disabledWhen: "Until the draft has passed the check and has not been edited since.",
        never: "Never presses Submit, never fills a checkbox, never writes on LinkedIn, and never writes into a field the page no longer has (it says to rescan).",
      },
    ],
  },
  {
    id: "record",
    title: "Record",
    shows: "Step 5. Records an application you already submitted yourself in the browser: the answers, the method and the cover letter mode. The Details line shows the ATS, method and cover letter choice, and the three choices and the requisition box sit under it, always on screen; the line follows each change.",
    buttons: [
      {
        name: "I already submitted this application in the browser",
        does: "A checkbox you tick after you pressed Submit yourself. Record application stays off until you tick it.",
        never: "Never ticks itself.",
      },
      {
        name: "Record without field values",
        does: "Appears under Record application when it found nothing to read back (a thank-you page with no form). You pick the resume (the job's one resume PDF), the cover letter (its file, pasted, or none), the method, and may add answers you type by hand. It records those as your own answers, not read back from the page, with the same confirmation box.",
        disabledWhen: "Until the box above is ticked, while it is working, when the job folder holds no resume PDF or more than one (it says so), and when the job is already recorded. A cover file that needs the cover letter text file the folder lacks cannot be chosen.",
        never: "Never records a pay answer (it is left out and the panel says so), never records the page address as the job's link, and never reads the page.",
      },
      {
        name: "Record the saved answers",
        does: "Appears under Record application when it found nothing to read back and Fill and attach kept a copy of the form before you submitted. It records those answers, the same record as the Looks submitted banner makes. It reads no page.",
        disabledWhen: "Until the box above is ticked, while it is working, and when the job is already recorded.",
        never: "Never records a pay or copy-only answer (the copy never holds one), and never reads the page.",
      },
      {
        name: "Add an answer",
        does: "Adds one question and answer row to Record without field values, up to 20, for answers you typed on the form yourself.",
        never: "Never fills anything on the page.",
      },
      {
        name: "Record application",
        does: "Reads the form as it is now, sends the answers to the manager, and says which lines were written. It reminds you that the repo commit is a separate step. On a page with no form fields (the confirmation page) it records nothing and says so in a note, and offers Record the saved answers and the record without field values below; once the job is recorded, only already recorded is shown.",
        disabledWhen: "Until the box above is ticked, while it is working, and when the job is already recorded. If the job is not tailored yet, it lists what is missing and records nothing.",
        never: "Never submits the application. In the logged message and on every page, a pay answer shows its label but not its value; the record file (fields.yaml) keeps what was submitted and no page shows it. Identifiers such as a social security number or a date of birth are saved as [redacted].",
      },
    ],
  },
  {
    id: "bank",
    title: "Answers",
    shows: "A switch under the header, Apply | Answers. Apply is the numbered steps. Answers lists the answers you keep for application forms: for each one its question, its key, the other labels it is asked under, and whether it fills on a click, is always asked, is never filled, or fills only if you allowed it. It never lists a value. A search box narrows the list by key, question or label.",
    buttons: [
      {
        name: "Answers",
        does: "Shows the list of answers and hides the numbered steps; Apply brings the steps back. The list is read from the manager the first time you open it.",
        never: "Never shows an answer's value, and never lists the pay answer.",
      },
      {
        name: "Try again",
        does: "Reads the list from the manager again after The answers could not be loaded.",
        never: "Never changes an answer.",
      },
    ],
  },
  {
    id: "connection",
    title: "Connection (under More)",
    shows: "Once the panel is connected, the same form as Connect to the manager moves under the closed More area, named Connection. Use it to pair again or change the server.",
    buttons: [
      {
        name: "Save and test",
        does: "Saves a new address and token and checks them with the manager.",
        never: "Never shows or keeps the token in the form after you press it.",
      },
      {
        name: "Test connection",
        does: "Reads the manager again with the saved pairing.",
        never: "Never changes the saved pairing.",
      },
    ],
  },
  {
    id: "find",
    title: "Find jobs (under More)",
    shows: "Three searches that ask first, the progress of the one running, and the results that wait for your decision, each with company, title, place and a posting host. A result is plain text from the web or from mail: it is never a link or markup in the panel, and its description never reaches the panel.",
    buttons: [
      {
        name: "Check job alert emails",
        does: "After a confirmation (Yes, run it), starts a Claude run that reads your job alert mails and lists postings to review.",
        disabledWhen: "While a search is running, another run is going, or the panel is busy.",
        never: "Never adds anything to your tracker by itself, and never sends email.",
      },
      {
        name: "Search company job boards",
        does: "After a confirmation, starts a Claude run over the company boards in your criteria. Uses your Claude usage and counts against the daily limit of panel runs (8 by default).",
        disabledWhen: "Same as above.",
        never: "Never adds anything to your tracker by itself, and never opens LinkedIn.",
      },
      {
        name: "Search the web for…",
        does: "After a confirmation that says it may search and open web pages, searches for what you typed in the field above it (at most 500 characters).",
        disabledWhen: "Same as above.",
        never: "Never runs without your second press, and never adds anything to your tracker by itself.",
      },
      {
        name: "Add",
        does: "Puts one result in your tracker as a job. You can ignore it instead.",
        disabledWhen: "While that result is being sent.",
        never: "Never applies to the job.",
      },
      {
        name: "Ignore posting",
        does: "Keeps this posting out of future searches. You can undo it in the manager. The reason field is optional.",
        never: "Never changes jobs already in your tracker.",
      },
      {
        name: "Ignore company",
        does: "Keeps every posting from this company out of future searches. You can undo it in the manager.",
        never: "Never touches jobs already in your tracker.",
      },
      {
        name: "Cancel",
        does: "Stops the current search, whoever started it. Results found so far stay listed. A scoring or link search belongs to the manager and is cancelled there.",
        never: "Never changes your tracker.",
      },
      {
        name: "Reload results",
        does: "Reads the list of results again from the manager.",
        never: "Never starts a search.",
      },
      {
        name: "Open Find jobs in manager",
        does: "Opens the manager's Find jobs page in a new tab, where the rest of the results wait.",
        never: "Never sends the pairing token in the address.",
      },
    ],
  },
  {
    id: "tabs",
    title: "Application tabs (under More)",
    shows: "Your open tabs that match a job, each with its state: not started, in progress or applied.",
    buttons: [
      {
        name: "Application tab rows",
        does: "Pressing a row brings that tab and its window to the front.",
        never: "Never reads or changes the tab's page, and never closes a tab.",
      },
      {
        name: "Manager link on a tab row",
        does: "Opens that row's job page in the manager, in a new tab.",
        never: "Never changes the job or the tab.",
      },
    ],
  },
];
