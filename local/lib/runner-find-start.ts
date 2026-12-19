/**
 * Starting and closing a find-jobs run: what the runner does before `claude` exists (check the request, work out the Gmail query,
 * mint the run with `jf candidates new-run`) and when the run is over (`jf candidates finish`). The runner (runner.ts) owns the
 * state and the process; this module owns the `jf` conversation, so it takes the few fields of the active run it needs.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { JOB_REF, NOT_SINGLE_LINE } from "./actions";
import type { LocalConfig } from "./config";
import { runJf, safeStderr, type JfVia } from "./jf";
import type { RunVia } from "./runner";
import { FIND_RUN_ID, HEADLESS_FIND_MODES, isHeadlessFindMode, type FindMode, type RunKind } from "./runner-config";
import { cleanFindScratch, countScored, countSuggested, parseGmailQuery, parseNewRunId } from "./runner-find";

const MAX_REQUEST_TEXT = 500;
/** Run ids in a garbled `new-run` answer that are closed anyway (jf may have made a folder for each). */
const MAX_STRAY_IDS = 3;
const STRAY_RUN_ID = /\d{4}-\d{2}-\d{2}-find-[0-9a-f]{8}/g;
const SETUP_FAILED = "Claude could not be started: the search could not be set up.";
const ALERT_QUERY_FAILED = "Claude could not be started: the Gmail search for job alerts could not be built.";

/**
 * What a start asks for, as the routes pass it on (untrusted until checked). A find-jobs start takes mode, text, job and target (`findRequest`); an answer start takes the
 * question and the most characters of its answer (`startRun` checks them; the question goes to `jf answer-request` on stdin and nowhere else); a form-plan start takes the
 * scanned form as one JSON text (`startRun` checks it is text of at most 512 KB; it goes to `jf form-plan request` on stdin and nowhere else).
 */
export interface StartOptions { mode?: unknown; text?: unknown; job?: unknown; target?: unknown; question?: unknown; maxChars?: unknown; inventory?: unknown }

/** A find-jobs request after the checks. The text and the ids never reach `claude`'s argv: the text goes to `jf candidates new-run`, which writes `request.json`. */
export interface FindRequest { mode: FindMode; text?: string; job?: string; target?: string }

/** The fields of the runner's active run the find helpers read and set. */
export interface FindRunFields {
  kind: RunKind;
  /** The run id once minted (a find run's "job"); empty before. */
  job: string;
  via: RunVia;
  /** alerts: the Gmail query the hook compares the model's search with. */
  query: string | null;
  /** score: how many items of the target run carried scores when the run started. */
  scoredBefore: number | null;
  /** links: how many results of the target run carried a suggested link when the run started (the summary counts what changed). */
  suggestedBefore: number | null;
}

/** The request as a value, or the 400 answer as a string. A mode is a headless one (`page` is the manager's own); text is one plain line of at most 500 characters, required for the web search (free) and refused for every other mode; a job goes with link, a target run with score and links. */
export function findRequest(raw: StartOptions): FindRequest | string {
  const { mode, text, job, target } = raw;
  if (mode === "page") return "page is not a run: the manager adds a page itself";
  if (!isHeadlessFindMode(mode)) return `mode must be one of ${HEADLESS_FIND_MODES.join(", ")}`;
  const request: FindRequest = { mode };
  if (text !== undefined && text !== null && text !== "") {
    if (typeof text !== "string") return "text must be text";
    if (NOT_SINGLE_LINE.test(text)) return "text must be a single line of plain text";
    const trimmed = text.trim();
    if (trimmed.length > MAX_REQUEST_TEXT) return `text is longer than ${MAX_REQUEST_TEXT} characters`;
    if (trimmed !== "") request.text = trimmed;
  }
  if (mode === "free" && request.text === undefined) return "the web search needs a text to search for";
  if (mode !== "free" && request.text !== undefined) return "a text goes with the web search only";
  if (mode === "link") {
    if (typeof job !== "string" || !JOB_REF.test(job)) return "job is not a valid job reference";
    request.job = job;
  } else if (job !== undefined) return "a job goes with the link mode only";
  if (mode === "score" || mode === "links") {
    if (typeof target !== "string" || !FIND_RUN_ID.test(target)) return "target is not a valid run id";
    request.target = target;
  } else if (target !== undefined) return "a target run goes with the score and links modes only";
  return request;
}

/** The door a `jf` write came through: the manager's own page, or the panel (the extension's routes). */
export const jfVia = (run: Pick<FindRunFields, "via">): JfVia => (run.via === "extension" ? "panel" : "manager");

/** The Gmail query of an alerts run, from `jf gmail-query alerts` before anything starts; the hook compares the model's search with it exactly. */
async function alertQuery(): Promise<string | null> {
  try {
    const done = await runJf(["gmail-query", "alerts"]);
    return done.code === 0 ? parseGmailQuery(done.stdout) : null;
  } catch {
    return null;
  }
}

/**
 * Close one run's folder: `jf candidates finish <run>` removes its request and scratch files and keeps the candidates. If `jf`
 * cannot run or exits non-zero, the same files are removed here, so mail text never stays behind for a `git add`.
 */
export async function closeRunFolder(cfg: LocalConfig, id: string): Promise<void> {
  if (!FIND_RUN_ID.test(id)) return;
  let done = false;
  try {
    done = (await runJf(["candidates", "finish", id])).code === 0;
  } catch {
    // jf could not run: the fallback below removes the same files
  }
  if (done) return;
  try {
    cleanFindScratch(cfg.root, id);
  } catch {
    // an unreadable folder is reported by `jf validate`
  }
}

/**
 * A links run that saved a `links.json` (however it ended: done, failed, a turn or budget limit, cancelled) has its links stored by the runner itself,
 * with the command the run is allowed to run too: `jf candidates suggest-links` is idempotent, so a run that already ran it changes nothing here.
 * Called before the folder is closed (closing removes `links.json`). The answer is not read, and a failure to run it is not the run's.
 */
export async function handOverLinks(cfg: LocalConfig, run: Pick<FindRunFields, "kind" | "job" | "via">, mode: string | undefined): Promise<void> {
  if (run.kind !== "find-jobs" || mode !== "links" || !FIND_RUN_ID.test(run.job)) return;
  if (!existsSync(path.join(cfg.root, "tracker", "candidates", run.job, "links.json"))) return;
  try {
    await runJf(["candidates", "suggest-links", "--run", run.job], { via: jfVia(run) });
  } catch {
    // the links stay in the file for `jf validate` to report; the run ends as it would have
  }
}

/** The runner's call for every way a find run ends or is refused after its id was minted. A run of another kind, or one with no id yet, has nothing to close. */
export const closeFindRun = (cfg: LocalConfig, run: Pick<FindRunFields, "kind" | "job">): Promise<void> =>
  run.kind === "find-jobs" ? closeRunFolder(cfg, run.job) : Promise.resolve();

/**
 * Mint the run (`jf candidates new-run` writes its folder and `request.json`; the manager writes nothing under tracker/). The id, or
 * the reason it could not be. An exit 0 whose output is not exactly one run id is fatal, and any run id found in it is closed.
 */
async function mintRun(cfg: LocalConfig, run: FindRunFields, request: FindRequest): Promise<{ id: string } | string> {
  const args = [
    "candidates", "new-run", "--mode", request.mode,
    ...(request.text ? [`--text=${request.text}`] : []), // `=` keeps a text that starts with a dash from being read as an option
    ...(request.job ? ["--job", request.job] : []), ...(request.target ? ["--target-run", request.target] : []),
  ];
  try {
    const done = await runJf(args, { via: jfVia(run) });
    if (done.code !== 0) return `Claude could not be started: ${safeStderr(done.stderr).trim() || "the search could not be set up"}.`;
    const id = parseNewRunId(done.stdout);
    if (id) return { id };
    for (const stray of [...new Set(done.stdout.match(STRAY_RUN_ID) ?? [])].slice(0, MAX_STRAY_IDS)) await closeRunFolder(cfg, stray);
    return SETUP_FAILED;
  } catch {
    return SETUP_FAILED;
  }
}

/** Everything a find run needs before it launches: the alert query, the minted run id (which becomes the run's "job"), the scores the target had. A string is the reason it cannot start. */
export async function prepareFind(cfg: LocalConfig, run: FindRunFields, request: FindRequest): Promise<string | null> {
  if (request.mode === "alerts") {
    run.query = await alertQuery();
    if (run.query === null) return ALERT_QUERY_FAILED;
  }
  const minted = await mintRun(cfg, run, request);
  if (typeof minted === "string") return minted;
  run.job = minted.id;
  if (request.mode === "score" && request.target) run.scoredBefore = countScored(cfg.root, request.target);
  if (request.mode === "links" && request.target) run.suggestedBefore = countSuggested(cfg.root, request.target);
  return null;
}
