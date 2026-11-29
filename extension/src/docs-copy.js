// docs-copy.js: the fixed words of the Documents step. They mirror local/lib/documents-copy.ts (the manager's copy of the same
// texts) and safety.test.js fails when a file name, a label or a step drifts. Text only; nothing here touches the page.

/** The six draft files a tailor run writes, with the name the applicant knows each by, in reading order. */
export const DRAFT_FILES = [
  ["resume.md", "Resume (draft)"],
  ["cover.md", "Cover letter (draft)"],
  ["case.yaml", "Case study"],
  ["claims.md", "Claims"],
  ["link-intro.txt", "Link intro"],
  ["resume.html", "Resume layout (HTML source)"],
];
export const DRAFT_NAMES = DRAFT_FILES.map(([name]) => name);
export const DRAFT_LABELS = new Map(DRAFT_FILES);

export const HOW_TO_APPROVE = [
  "Generate the resume and cover letter. Claude drafts them in a few minutes.",
  "Review the resume PDF, the cover letter PDF and the case page in the manager, and check claims.md.",
  "Press Approve documents. It creates the case-study link and renders the PDF.",
];

/** The two in-panel confirmations (owner override 2026-10-25). The server also refuses a run or an approval without `confirm: true`. */
export const GENERATE_CONFIRM = "Runs /jf-tailor with Claude on your account. Uses your Claude usage. Takes a few minutes.";
export const approveConfirm = (company) =>
  `This creates the public case-study link for ${company} and renders the PDF. The link goes live only after you merge this branch and it deploys.`;

export const LINK_LIVE_LATER = "The case-study link goes live only after you merge your branch and it deploys. Then press Check again.";
export const APPROVED_NOTICE = `Approved. ${LINK_LIVE_LATER}`;
export const APPROVING = "Approving\u2026 this can take a few minutes.";
export const TOO_LARGE_TO_OPEN = "That file is too large to open here.";
export const RUN_ENDED = "That run has ended. Check the files below.";
export const CANCEL_NOTE = "Cancel stops the current drafting run of this job, whoever started it.";
export const MERGE_REMINDER = "Merge your branch (gh pr merge <N> --squash --admin), wait for the deploy, then press Check again.";

/** Plain words per structured error word the status carries (the panel never shows text from the run). */
export const ERROR_TEXT = {
  timeout: "Claude took longer than 20 minutes and was stopped.",
  budget: "Claude reached its spending cap for this run and stopped.",
  "claude-error": "Claude stopped with an error. Nothing was published.",
  "reported-failure": "Claude could not finish the draft (the guard or the checks did not pass).",
  "no-result": "Claude finished but did not report a result that could be read.",
  "could-not-start": "Claude could not be started.",
};
