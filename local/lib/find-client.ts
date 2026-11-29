/**
 * What the /find page's client components share: the request bodies they send, the confirmation text of each find mode, the labels,
 * and one `post`. No node imports, so a client component may use it. Nothing here reads a candidate.
 */
import { FIND_ALERTS_LOOKUP, FIND_CONFIRM, FIND_WEB_WARNING } from "./documents-copy";

/** Fired on `window` after a page component started a find run, so the run line (FindPanel) starts polling at once. */
export const FIND_RUN_EVENT = "jf:find-run";

/** The three searches the page starts (the other modes start from a button on a candidate or a job). */
export const SEARCH_MODES = ["alerts", "boards", "free"] as const;
export type SearchMode = (typeof SEARCH_MODES)[number];

export const SEARCH_LABELS: Readonly<Record<SearchMode, string>> = {
  alerts: "Check job alert emails",
  boards: "Search company job boards",
  free: "Search the web for…",
};

/** How a run is named over its list of results (`MODES` in jobfinder/candidates_schema.py). */
export const RUN_MODE_LABELS: Readonly<Record<string, string>> = {
  alerts: "LinkedIn job alerts",
  boards: "Company job boards",
  free: "Web search",
  link: "Application link search",
  page: "Added from a page",
  score: "Scoring",
};
export const runModeLabel = (mode: string): string => (Object.hasOwn(RUN_MODE_LABELS, mode) ? RUN_MODE_LABELS[mode] : mode);

/** The longest web search request (`MAX_TEXT` in jobfinder/candidates_schema.py). */
export const MAX_SEARCH_TEXT = 500;
/** The longest ignore reason (`MAX_REASON` in jobfinder/ignored.py). */
export const MAX_IGNORE_REASON = 300;

/** The scoring run does not open web pages: it reads the stored results and your public search criteria. */
export const SCORE_CONFIRM = "Runs Claude to score these results against your search criteria. It changes nothing in your tracker and opens no web pages. Uses your Claude usage.";

/** The text of the browser confirm for one search: the fixed sentence, plus the web warning for the web search and the link lookup note for the alerts search. */
export const findConfirmText = (mode: SearchMode): string => {
  if (mode === "free") return `${FIND_CONFIRM} ${FIND_WEB_WARNING}`;
  return mode === "alerts" ? `${FIND_CONFIRM} ${FIND_ALERTS_LOOKUP}` : FIND_CONFIRM;
};

export type PostResult = { status: number; body: Record<string, unknown> };
export type Post = (path: string, csrf: string, body: unknown) => Promise<PostResult>;

/** POST JSON with the CSRF header. A reply that is not JSON reads as an empty object. */
export const postJson: Post = async (path, csrf, body) => {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json", "x-jf-csrf": csrf }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
};

const GENERIC_FAILURE = "That did not go through.";

/** The lines of a failed write as the route sent them (jf's own masked sentences), or the route's error text. Never built from a request. */
export function failureLines(body: Record<string, unknown>): string[] {
  const lines = Array.isArray(body.lines) ? body.lines.filter((line): line is string => typeof line === "string" && line.trim() !== "") : [];
  if (lines.length > 0) return lines;
  return [typeof body.error === "string" && body.error !== "" ? body.error : GENERIC_FAILURE];
}

export interface StartInput {
  mode: SearchMode;
  /** The web search request; ignored by the other two. */
  text: string;
  csrf: string;
  /** The browser's confirm: called once with the exact confirmation text. */
  confirm: (message: string) => boolean;
  post?: Post;
}

export type StartOutcome = { started: true; status: unknown } | { started: false; error: string | null };

/**
 * Start one search after the confirm. The web search needs a request text. `error` is null when the owner declined the confirm.
 * The body names the mode (and the text for the web search) and nothing else.
 */
export async function beginFind({ mode, text, csrf, confirm, post = postJson }: StartInput): Promise<StartOutcome> {
  const request = text.trim();
  if (mode === "free" && request === "") return { started: false, error: "Say what to search for first." };
  if (!confirm(findConfirmText(mode))) return { started: false, error: null };
  let res: PostResult;
  try {
    res = await post("/api/run", csrf, { kind: "find-jobs", mode, ...(mode === "free" ? { text: request } : {}) });
  } catch {
    return { started: false, error: GENERIC_FAILURE };
  }
  if (res.status === 202 && typeof res.body.status === "object" && res.body.status !== null) return { started: true, status: res.body.status };
  return { started: false, error: failureLines(res.body)[0] };
}

/** The body of the Score button: a scoring run over one run's results. */
export const scoreBody = (run: string): Record<string, unknown> => ({ kind: "find-jobs", mode: "score", target: run });

/** The body of "Find application link" on a job: a link run for that job. */
export const linkBody = (job: string): Record<string, unknown> => ({ kind: "find-jobs", mode: "link", job });
