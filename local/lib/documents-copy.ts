/** Fixed texts for the Documents section (owner rulings 2026-10-25). Shared so a test pins the exact wording. */
import type { PostingState } from "./batch-jobs";

export const GENERATE_CONFIRM = "Runs Claude on this job to draft the resume and cover letter. Uses your Claude usage. Takes a few minutes. Nothing is sent or published.";

export const approveConfirm = (company: string): string =>
  `This creates the public case-study link for ${company} and renders the PDF. The link goes live only after you merge this branch and it deploys.`;
/** The same confirmation with the case-study site off: nothing is minted, merged or deployed. */
export const approveConfirmSiteOff = (company: string): string =>
  `This checks the drafts and renders the resume and cover letter PDFs for ${company}. Nothing is published.`;

/** The confirmation before Generate again on a tailored job (owner decision 2026-11-27). */
export const GENERATE_AGAIN_CONFIRM = "Runs Claude on this job to draft the resume and cover letter again. The current drafts are replaced and the documents must be approved again. Uses your Claude usage. Takes a few minutes. Nothing is sent or published.";
/** Shown beside Generate again. */
export const REDRAFT_NOTE = "The current drafts will be replaced, and the new documents must be approved again.";
/** Approve on a tailored job re-renders from the current drafts and keeps the job's one case-study link. */
export const approveAgainConfirm = (company: string): string =>
  `This renders the resume PDF for ${company} again from the current drafts. The existing case-study link is kept and no second link is made. The new page goes live only after you merge this branch and it deploys.`;
export const APPROVE_AGAIN_NOTE = "Approving again renders the final PDF from the current drafts and keeps the case-study link. Review the documents first.";
export const approveAgainConfirmSiteOff = (company: string): string =>
  `This renders the resume and cover letter PDFs for ${company} again from the current drafts. Nothing is published.`;
/** The hints under Approve documents (first time, and again), site on and off. */
export const APPROVE_NOTE = "Approving creates the case-study link and the final PDF. Review the documents first.";
export const APPROVE_NOTE_SITE_OFF = "Approving renders the final resume and cover letter PDFs. Review the documents first.";
export const APPROVE_AGAIN_NOTE_SITE_OFF = "Approving again renders the final PDFs from the current drafts. Review the documents first.";

/** Said beside Generate and in its confirm for a scored job: the runner moves it to pursue when the run starts (owner ruling 2026-12-01). */
export const MOVES_TO_PURSUING_NOTE = "This job moves to Pursuing when Generate starts.";

/** Said beside Generate for a job with no posting text (`postingState`): before the press, so the refusal is no surprise. */
export const POSTING_NOTES: Readonly<Record<PostingState, string>> = {
  fetch: "This job has no posting text yet: Generate reads it from the job board first.",
  missing: "This job has no posting text yet. Paste the posting into its jd.md (or run /jf-find-jobs linkedin) before you press Generate.",
};

export const generateConfirmFor = (status: string): string => {
  if (status === "tailored") return GENERATE_AGAIN_CONFIRM;
  return status === "scored" ? `${GENERATE_CONFIRM} ${MOVES_TO_PURSUING_NOTE}` : GENERATE_CONFIRM;
};
/** The confirmation before Approve documents; `siteOn` false (site_url unset) drops the link, merge and deploy words. Absent means on. */
export const approveConfirmFor = (status: string, company: string, siteOn = true): string => {
  if (!siteOn) return status === "tailored" ? approveAgainConfirmSiteOff(company) : approveConfirmSiteOff(company);
  return status === "tailored" ? approveAgainConfirm(company) : approveConfirm(company);
};
export const approveNoteFor = (status: string, siteOn = true): string => {
  if (!siteOn) return status === "tailored" ? APPROVE_AGAIN_NOTE_SITE_OFF : APPROVE_NOTE_SITE_OFF;
  return status === "tailored" ? APPROVE_AGAIN_NOTE : APPROVE_NOTE;
};

/** What the runner answers (422) when a job has no company website and no known contact to build a Gmail search from. */
export const NO_SEEDS_MESSAGE = "There is no company website, and no contact known for this job, so there is nothing safe to search Gmail for. Add the posting link on the company's own site or a contact, then try again.";
/** The same refusal in one line, for a Needs action row. */
export const NO_SEEDS_ROW_MESSAGE = "No address to search for this job yet: add a contact or a posting link.";

/** The confirmation before Check email runs (owner ruling 2026-10-25). */
export const CHECK_EMAIL_CONFIRM = "Claude reads your Gmail for messages about this company and files them here. It never sends anything. Uses your Claude usage.";

/** The confirmation before a find run starts (polish wave, W5.7). Nothing reaches the tracker until you press Add. */
export const FIND_CONFIRM = "Runs Claude to look for postings. It adds nothing to your tracker: you choose Add or Ignore for each result. Uses your Claude usage. Results are scored when the search ends, which uses your Claude usage too and holds saves until it finishes.";
/** Added for the web search only, the one mode of the three that opens pages. */
export const FIND_WEB_WARNING = "It may search and open web pages.";
/** Added for the LinkedIn alerts search: its chain ends with a link lookup that opens web pages, and from the panel the chain takes up to three of the day's slots (search, scoring, lookup). */
export const FIND_ALERTS_LOOKUP = "After the search, a link lookup may open web pages to find each LinkedIn result's own application page, and it uses your Claude usage too. From the Chrome panel, one search can take up to 3 of the day's runs: the search, its scoring and the lookup.";
/** The confirmation before "Find application link" (a link run searches the web for one job). */
export const LINK_LOOKING = "Claude is looking for the application page. Watch the run panel; a link it finds waits here for you to confirm.";
export const LINK_READING = "Finished. Reading the result.";
export const LINK_WITHHELD = "Finished. A link was withheld; see the job's page.";
export const NO_LINK_FOUND = "No application link found.";
export const LINKEDIN_APPLY_HINT = "To find it yourself: open the LinkedIn posting, press Apply, and copy the address of the company page that opens. Paste it into Application link on the job's page. An Easy Apply posting may have no company page.";
export const FIND_LINK_CONFIRM = "Runs Claude to look for this job's application page on the company's own site. It only suggests a link: you confirm it on the job page. It may search and open web pages. Uses your Claude usage.";

/** The confirmation before the Doctor's billed check (polish wave, W6.3). */
export const DOCTOR_CONFIRM = "Runs a short Claude check: it signs in and makes one harmless Gmail search. It keeps no message content. Uses your Claude usage.";

/**
 * What the Doctor page says when the billed check ran but Gmail did not answer. The check cannot tell a connector that is missing from one a
 * headless run could not use, so it names both. The explainer (local/content/explainers.json) says the same sentence; a test compares them.
 */
export const DOCTOR_GMAIL_UNAVAILABLE = "Unavailable: the Gmail connector did not answer, or a headless run could not reach it (see the manual checklist).";

/** `<N>` stays literal: the manager does not know the pull request number. */
export const MERGE_REMINDER = "Merge your branch (`gh pr merge <N> --squash --repo <owner>/<repo>`, or the Merge button on GitHub), wait for the deploy, then press Check again.";

/** Plain text per structured error word; the UI never parses free text from the run. */
export const ERROR_TEXT: Readonly<Record<string, string>> = {
  timeout: "Claude took longer than 20 minutes and was stopped.",
  budget: "Claude reached its spending cap for this run and stopped.",
  "claude-error": "Claude stopped with an error. Nothing was published.",
  "reported-failure": "Claude could not finish the draft (the guard or the checks did not pass).",
  "no-result": "Claude finished but did not report a result that could be read. What reached the tracker is counted below; check Gmail before you trust it.",
  "could-not-start": "Claude could not be started.",
};

/**
 * The Doctor page's words for a finished billed check that failed. A health check drafts nothing and files nothing, so the words that talk about
 * drafts, publishing or Gmail filing (the ones above) are replaced or left out: an error word with no entry here reads "The check did not finish."
 */
export const DOCTOR_ERROR_TEXT: Readonly<Record<string, string>> = {
  timeout: "Claude took longer than 3 minutes and was stopped.", // DOCTOR_TIMEOUT_MS in runner-config.ts (a test compares them)
  budget: ERROR_TEXT.budget,
  "claude-error": "Claude stopped with an error before the check finished. Nothing was saved.",
  "no-result": "Claude answered, but not with the one line the check expects; nothing was saved.",
  "could-not-start": ERROR_TEXT["could-not-start"],
};

export const DRAFT_COMPLETE = ["resume.html", "resume.md", "cover.md", "claims.md", "case.yaml", "link-intro.txt"] as const;

/** The two drafts that only feed the case-study page: with the site off a run does not write them and a draft is complete without them. */
export const SITE_ONLY_DRAFTS: ReadonlySet<string> = new Set(["case.yaml", "link-intro.txt"]);

/** The files that make a draft complete (Approve is offered, the timeline says "Draft written"): all six with the site on, four with it off. */
export const draftCompleteFor = (siteOn: boolean): readonly string[] => (siteOn ? DRAFT_COMPLETE : DRAFT_COMPLETE.filter((name) => !SITE_ONLY_DRAFTS.has(name)));
export const isDraftComplete = (materials: readonly string[], siteOn: boolean): boolean => draftCompleteFor(siteOn).every((name) => materials.includes(name));
/** What `jf local-data` says about the site; absent (an older bundle) reads as on. */
export const siteIsOn = (data: { site_on?: boolean }): boolean => data.site_on !== false;

/**
 * Each draft file by the name the applicant knows it by, in reading order. The manager and the extension panel both show these
 * (the panel mirrors the file names and labels; extension/test/safety.test.js fails when they drift).
 */
export const DRAFT_FILE_LABELS: ReadonlyArray<readonly [string, string]> = [
  ["resume.md", "Resume (draft)"],
  ["cover.md", "Cover letter (draft)"],
  ["case.yaml", "Case study"],
  ["claims.md", "Claims"],
  ["link-intro.txt", "Link intro"],
  ["resume.html", "Resume layout (HTML source)"],
];

/**
 * The draft rows to show: with the site off, the two site-only drafts (Case study, Link intro) are left out unless the file is in
 * `present` (a run's written files, or the job folder's), so an old one stays reachable and nothing "waits" for a file never written.
 */
export const draftFileLabelsFor = (siteOn: boolean, present: readonly string[]): ReadonlyArray<readonly [string, string]> =>
  DRAFT_FILE_LABELS.filter(([name]) => siteOn || !SITE_ONLY_DRAFTS.has(name) || present.includes(name));

/** The same three steps in the manager and the panel (pinned by safety.test.js). */
export const HOW_TO_APPROVE: readonly string[] = [
  "Generate the resume and cover letter. Claude drafts them in a few minutes.",
  "Review the resume PDF, the cover letter PDF and the case page in the manager, and check claims.md.",
  "Press Approve documents. It creates the case-study link and renders the PDF.",
];
/** The same steps with the case-study site off (pinned against the panel's copy by safety.test.js). */
export const HOW_TO_APPROVE_SITE_OFF: readonly string[] = [
  "Generate the resume and cover letter. Claude drafts them in a few minutes.",
  "Review the resume PDF and the cover letter PDF in the manager, and check claims.md.",
  "Press Approve documents. It checks the drafts and renders the resume and cover letter PDFs.",
];
export const howToApproveFor = (siteOn: boolean): readonly string[] => (siteOn ? HOW_TO_APPROVE : HOW_TO_APPROVE_SITE_OFF);

/** The most jobs one "Generate documents for N selected" request takes (`MAX_BATCH` in run-route.ts). */
export const BATCH_MAX = 20;
/** The batch request failed or its answer could not be read: some jobs may already be running, and the run panel shows which. */
export const BATCH_FAILED = "That did not go through. Some jobs may already be running or queued: check the run panel.";

/** Dollars as a short number: whole amounts without cents, fractions to at most two places ("5", "4.5", "0.3"). */
const money = (dollars: number): string => String(Math.round(dollars * 100) / 100);

/**
 * The confirmation before the dashboard's "Generate documents for N selected": names each job and the most the batch can cost, and says
 * when a tailored job is among them that its documents are redrafted and must be approved again.
 */
export function batchConfirmText(jobs: readonly { company: string; title: string; status?: string }[], budgetUsd: number): string {
  const label = (list: readonly { company: string; title: string }[]) => list.map((job) => `${job.company} (${job.title})`).join("; ");
  const base = `Generate documents for ${jobs.length} ${jobs.length === 1 ? "job" : "jobs"}: ${label(jobs)}. Each run uses your Claude usage, up to $${money(budgetUsd)} each, at most $${money(budgetUsd * jobs.length)} in all. Three run at once; the rest wait in the queue.`;
  const redrafts = jobs.filter((job) => job.status === "tailored");
  if (redrafts.length === 0) return base;
  const one = redrafts.length === 1;
  return `${base} ${label(redrafts)} ${one ? "is" : "are"} already tailored: Claude redrafts ${one ? "its" : "their"} documents, the current drafts are replaced, and you must approve them again.`;
}

/** How long a tailor run has been going, for the running line. */
export function elapsedText(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  return minutes === 0 ? `${whole} sec` : `${minutes} min ${String(whole % 60).padStart(2, "0")} sec`;
}
