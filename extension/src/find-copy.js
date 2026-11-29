// find-copy.js: the fixed words of the Find jobs step and of "Add this page as a job". They mirror local/lib/documents-copy.ts and
// local/lib/find-client.ts (the manager's copy of the same texts); safety.test.js fails when they drift. Text only.

/** The in-panel confirmation of a search (the server also refuses a search without `confirm: true`). */
export const FIND_RUN_CONFIRM = "Runs Claude to look for postings. It adds nothing to your tracker: you choose Add or Ignore for each result. Uses your Claude usage. Results are scored when the search ends, which uses your Claude usage too and holds saves until it finishes.";
export const FIND_WEB_WARNING = "It may search and open web pages.";
export const FIND_ALERTS_LOOKUP = "After the search, a link lookup may open web pages to find each LinkedIn result's own application page, and it uses your Claude usage too. From the Chrome panel, one search can take up to 3 of the day's runs: the search, its scoring and the lookup.";
export const findConfirmText = (mode) => {
  if (mode === "free") return `${FIND_RUN_CONFIRM} ${FIND_WEB_WARNING}`;
  return mode === "alerts" ? `${FIND_RUN_CONFIRM} ${FIND_ALERTS_LOOKUP}` : FIND_RUN_CONFIRM;
};

/** The three searches the panel can start, with the labels the manager uses. */
export const FIND_STARTS = [
  ["alerts", "Check job alert emails"],
  ["boards", "Search company job boards"],
  ["free", "Search the web for…"],
];
/** The longest web search request (MAX_SEARCH_TEXT in local/lib/find-client.ts). */
export const MAX_SEARCH_TEXT = 500;
/** The longest ignore reason (MAX_IGNORE_REASON in local/lib/find-client.ts). */
export const MAX_IGNORE_REASON = 300;

/** How a run is named over its results (RUN_MODE_LABELS in local/lib/find-client.ts). */
export const RUN_MODE_LABELS = {
  alerts: "LinkedIn job alerts", boards: "Company job boards", free: "Web search", link: "Application link search", page: "Added from a page", score: "Scoring",
};

export const SAY_WHAT_TO_SEARCH = "Say what to search for first.";
export const SEARCHING = "Claude is searching. This takes a few minutes; you can keep this panel open.";
/** The modes the panel started and can cancel; a scoring or link run belongs to the manager's own page (the server refuses the cancel too). */
export const CANCELLABLE_MODES = ["alerts", "boards", "free"];
export const RUNNING_TEXT = {
  score: "Claude is scoring your results. This takes a few minutes. Cancel it from the manager.",
  link: "Claude is looking for an application link. This takes a few minutes. Cancel it from the manager.",
};
export const RUNNING_OTHER = "Claude is running a search. Cancel it from the manager.";
export const DONE_TEXT = {
  score: "Scoring finished. Review the results below.",
  link: "The link search finished. Confirm the link on the job's page in the manager.",
};
export const CANCEL_FIND_NOTE = "Cancel stops the current search, whoever started it.";
export const FIND_DONE = "Search finished. Review the results below.";
export const FIND_CANCELLED = "Cancelled. Results found so far are listed below.";
export const FIND_NO_RESULT = "Claude finished but did not report a result; check the results below.";
export const FIND_FAILED = "The search did not finish.";
export const FIND_ENDED = "That search has ended. Check the results below.";
export const NO_CANDIDATES = "No results to review. Start a search above, or open the page you want and use Add this page as a job.";
export const DECISION_HELP = "Add puts a result in your tracker. Ignore keeps it out of future searches; you can undo that in the manager.";

/** "Add this page as a job" (no run, nothing billed). */
export const PAGE_CONFIRM = "Add this page as a candidate? Nothing is scored or tracked until you review it in the manager.";
export const PAGE_ADDED = "Sent for review. Open the manager's Find jobs page to score it or add it to your tracker.";
export const PAGE_LINKEDIN = "LinkedIn pages are never read or added from the panel. Use the manager's Find jobs page instead.";
export const PAGE_NEEDS_COMPANY = "Say which company this is first.";
export const PAGE_NEEDS_TITLE = "Say what the job is called first.";
export const PAGE_TOO_LONG = "The company or the job title is too long.";
export const PAGE_NOT_READABLE = "This page cannot be read by the extension.";
export const PAGE_MOVED = "The tab changed, so nothing was sent. Try again on the page you want.";
/** The longest page text sent (PAGE_TEXT_CAP in local/lib/ext-find.ts; page.js reads at most this many). */
export const MAX_PAGE_TEXT = 20_000;
export const MAX_PAGE_TITLE = 200;
export const MAX_PAGE_COMPANY = 120;
