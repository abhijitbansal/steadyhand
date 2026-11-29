/**
 * The panel's four Find jobs routes (polish wave, W5.8). Same door as the run routes in ext-run.ts: the pair token and the
 * extension's Origin, POST only, strict bodies, `confirm: true` for anything that writes or spends, and answers that carry
 * structured fields only.
 *
 *   find-run          start a search (alerts, boards or the web search): the shared 8-a-day cap, `via: extension`, status only.
 *   candidates        the undecided results, text already masked by `jf local-data`; never a description, a posting key or a pay check.
 *   candidate-decide  Add (accept) or Ignore, through the same `jf candidates` commands and write queue as the manager's page.
 *   page-candidate    "Add this page as a job": no run, no billed call. The panel sends the tab's title, company, address and the
 *                     page text it read on the applicant's click; `jf candidates new-run --mode page` and `jf candidates add`
 *                     store them as ONE candidate for review. The manager writes nothing under tracker/ itself: the item travels
 *                     in a temp file outside the repo, and jf alone writes. The text is data: capped, cleaned, never on a command line.
 *                     At most 50 adds a day (JF_EXT_PAGES_PER_DAY, 0 = off, fail closed), counted in `ext-pages.log` beside the run cap's
 *                     ledger; jf holds each run's file under its byte cap (candidates_schema.MAX_DOC_WRITE_BYTES).
 */
import { createHash } from "node:crypto";
import { ActionError, NOT_SINGLE_LINE, httpUrl, invalidateTrackerCaches, runJfWrite, serialized } from "./actions";
import { isLinkedIn } from "./apply-url";
import type { LocalConfig } from "./config";
import { getData } from "./data";
import { parseDecision } from "./candidates-route";
import { actionBody, busyDone, json, serve, type Done } from "./ext";
import { ExtError, readJsonBody } from "./ext-input";
import { PAGES_ENV, PAGE_LEDGER, MAX_PAGES_PER_DAY, dayKey, pagesPerDay, releaseRun, reserveRun } from "./ext-ledger";
import { confirmRequired, methodGuard, startCapped } from "./ext-run";
import { withTempFile } from "./ext-temp";
import { runJf } from "./jf";
import { withoutTokenParams } from "./link-tokens";
import { withWriteGate, startRun } from "./runner";
import { parseNewRunId } from "./runner-find";
import { closeRunFolder, findRequest } from "./runner-find-start";
import type { CandidateItem, CandidateRun } from "./types";

/** The searches the panel may start; the other find modes start from a button in the manager. */
export const PANEL_FIND_MODES = ["alerts", "boards", "free"] as const;
/** The longest page text kept (`MAX_DESCRIPTION` in jobfinder/candidates_schema.py). */
export const PAGE_TEXT_CAP = 20_000;
const MAX_TITLE = 200;
const MAX_COMPANY = 120;
/** `MAX_URL` in jobfinder/candidates_schema.py, and the longest address read before it is judged. */
const MAX_URL = 2048;
const MAX_URL_RAW = 16_384;
const UNPROCESSABLE = 422;
const BAD_GATEWAY = 502;

const TOO_MANY = 429;

const JF_UNAVAILABLE = "jf could not be run";
const PAGES_OFF = `Adding pages from the panel is turned off (${PAGES_ENV} is 0). Add the job from the manager instead.`;
const PAGES_INVALID = `${PAGES_ENV} is not a whole number from 0 to ${MAX_PAGES_PER_DAY}, so adding pages from the panel is turned off. Fix it and restart the manager, or add the job from the manager.`;
const PAGES_FAIL_CLOSED = "The page counter could not be read, so the page was not added. Add it from the manager instead.";
const PAGE_NOT_ADDED = "This page could not be added as a candidate. Add it from the manager instead.";
const LINKEDIN_PAGE = "LinkedIn pages are never read or added from the panel. Use the manager's Find jobs page instead.";

const bad = (message: string): never => {
  throw new ExtError(400, message);
};

const LONE_SURROGATE_SOURCE = "[\\ud800-\\udbff](?![\\udc00-\\udfff])|(?<![\\ud800-\\udbff])[\\udc00-\\udfff]";
const HAS_LONE_SURROGATE = new RegExp(LONE_SURROGATE_SOURCE);
const LONE_SURROGATES = new RegExp(LONE_SURROGATE_SOURCE, "g");
const CONTROL_EXCEPT_LINE_BREAKS = /(?![\n\t])[\p{Cc}]/gu;

/** One required line of plain text: whitespace collapsed, no control or bidi character, at most `max` characters. */
function line(value: unknown, what: string, max: number): string {
  if (typeof value !== "string") return bad(`${what} must be text`);
  const collapsed = value.replace(/[\s\u0085]+/gu, " ").trim();
  if (HAS_LONE_SURROGATE.test(collapsed) || NOT_SINGLE_LINE.test(collapsed)) return bad(`${what} contains an invalid character`);
  if (collapsed === "") return bad(`${what} must not be empty`);
  if (collapsed.length > max) return bad(`${what} is too long`);
  return collapsed;
}

/** The page text as data: control characters and lone surrogates dropped, line ends unified, cut at the cap. It is never an argument. */
function pageText(value: unknown): string {
  if (typeof value !== "string") return bad("text must be text");
  const cut = value.slice(0, PAGE_TEXT_CAP * 2); // the cleaning below only removes, so cut first and keep the work bounded
  const cleaned = cut.replace(/\r\n?/g, "\n").replace(LONE_SURROGATES, "").replace(CONTROL_EXCEPT_LINE_BREAKS, "");
  return cleaned.slice(0, PAGE_TEXT_CAP).replace(LONE_SURROGATES, "").trimEnd();
}

/**
 * The tab's address as the panel read it from Chrome: http(s) with a host and no credentials, never LinkedIn (422), the in-page
 * fragment dropped (a hash route kept), and every token-like query item dropped, so a session or signature never reaches a file.
 */
function pageUrl(value: unknown): string {
  if (typeof value !== "string") return bad("url must be text");
  let parsed: URL;
  try {
    parsed = new URL(httpUrl(value, MAX_URL_RAW));
  } catch (error) {
    if (error instanceof ActionError) return bad("url must be an http(s) address without credentials");
    throw error;
  }
  if (isLinkedIn(parsed.hostname)) throw new ExtError(UNPROCESSABLE, LINKEDIN_PAGE);
  if (!/^#!?\//.test(parsed.hash)) parsed.hash = "";
  const clean = withoutTokenParams(parsed.href);
  return clean.length > MAX_URL ? bad("url is too long") : clean;
}

/** POST /api/ext/find-run {mode, text?, confirm: true}: start one search. */
export const handleExtFindRun = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serve(req, cfg, async () => {
    const wrong = methodGuard(req);
    if (wrong) return wrong;
    const body = actionBody(await readJsonBody(req), ["mode", "text", "confirm"]);
    const mode = (PANEL_FIND_MODES as readonly unknown[]).includes(body.mode) ? (body.mode as (typeof PANEL_FIND_MODES)[number]) : bad("mode is not an allowed value");
    const request = findRequest({ mode, text: body.text }); // the same checks the run itself makes, before a slot is taken
    if (typeof request === "string") return json({ ok: false, error: request }, 400);
    if (body.confirm !== true) return confirmRequired();
    return startCapped(cfg, () => startRun(cfg, "find-jobs", null, "extension", { mode, ...(request.text === undefined ? {} : { text: request.text }) }));
  });

/** The fields of a candidate the panel lists, and no others. `status` is "new": only undecided results are listed. */
const panelItem = (item: CandidateItem) => ({
  id: item.id, company: item.company, title: item.title, location: item.location, pay_text: item.pay_text, source: item.source, url: item.url,
  score: item.score, band: item.band, reason: item.reason, status: "new", filtered: item.filtered,
});
const panelRun = (run: CandidateRun) => ({ run: run.run, mode: run.mode, items: run.items.map(panelItem) });

/** POST /api/ext/candidates {}: the undecided results of every run, newest first. Masked at read; never a description. */
export const handleExtCandidates = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serve(req, cfg, async () => {
    const wrong = methodGuard(req);
    if (wrong) return wrong;
    actionBody(await readJsonBody(req), []);
    return json({ runs: (await getData()).candidates.map(panelRun) });
  });

/**
 * What jf said about a decision it refused, as a fixed word and a fixed sentence. jf's own line is only read to choose among these (it can
 * name a field, a run or a path); it is never sent on. Order matters: the first pattern that matches wins.
 */
const DECISION_REFUSALS: readonly [RegExp, string, string][] = [
  [/exports refuse/i, "text-refused", "This result holds text that cannot be added. Ignore it instead."],
  [/cannot be ignored by itself/i, "company-only", "This result can only be ignored by company. Use Ignore company."],
  [/already (accepted|ignored|merged)/i, "already-decided", "That result was already decided. Reload the results."],
  [/no candidate|no such run/i, "gone", "That result is no longer there. Reload the results."],
];
const DECISION_FAILED = { code: "failed", error: "That did not go through. Open the manager's Find jobs page to see why." };

function decisionRefusal(line: string): { code: string; error: string } {
  const found = DECISION_REFUSALS.find(([pattern]) => pattern.test(line));
  return found ? { code: found[1], error: found[2] } : DECISION_FAILED;
}

/** POST /api/ext/candidate-decide {run, item, decision, reason?, confirm: true}: Add or Ignore one result. */
export const handleExtCandidateDecide = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serve(req, cfg, async () => {
    const wrong = methodGuard(req);
    if (wrong) return wrong;
    const { confirm, ...decision } = actionBody(await readJsonBody(req), ["run", "item", "decision", "reason", "confirm"]);
    const args = parseDecision(decision); // the manager's own parser: shapes, the ignore reason, the argv
    if (confirm !== true) return confirmRequired();
    return withWriteGate(async (): Promise<Done> => {
      const result = await runJfWrite(args, "panel");
      if (result.indexFailed) return json({ ok: true, code: "index-failed", validate: result.validate });
      if (result.ok) return json({ ok: true, validate: result.validate });
      return json({ ok: false, ...decisionRefusal(result.lines.join(" ")) }, UNPROCESSABLE);
    }, busyDone);
  });

type AddAnswer = { received: number; rejected: number };

/** What `jf candidates add` printed: how many it received and how many it refused. Anything else is a failure. */
function parseAdd(stdout: string): AddAnswer | null {
  try {
    const out = JSON.parse(stdout) as { received?: unknown; rejected?: unknown };
    if (!Number.isInteger(out.received) || !Array.isArray(out.rejected)) return null;
    return { received: out.received as number, rejected: out.rejected.length };
  } catch {
    return null;
  }
}

/** The one item for a page. `source: "manual"`; the key is the address, so adding the same page twice is dropped by jf. */
const pageItem = (company: string, title: string, url: string, description: string) => ({
  company, title, url, source: "manual", source_id: `page:${createHash("sha1").update(url).digest("hex").slice(0, 16)}`, description,
});

/** What a page add came to: the answer, and whether jf took the page (a page that was not taken gives its slot of the day back). */
type PageOutcome = { done: Done; stored: boolean };

/** Mint a `page` run, add the item from a temp file outside the repo, close the run folder. jf writes; this writes nothing under tracker/. */
async function storePage(cfg: LocalConfig, item: ReturnType<typeof pageItem>): Promise<PageOutcome> {
  const made = await runJf(["candidates", "new-run", "--mode", "page"], { via: "panel" });
  const run = made.code === 0 ? parseNewRunId(made.stdout) : null;
  if (!run) return { done: json({ ok: false, error: PAGE_NOT_ADDED }, UNPROCESSABLE), stored: false };
  try {
    const added = await withTempFile("page.json", JSON.stringify([item]), (file) => runJf(["candidates", "add", "--run", run, "--json", file], { via: "panel" }));
    const answer = added.code === 0 ? parseAdd(added.stdout) : null;
    // A refusal is structural and names nothing; the panel says the same thing whatever jf dropped silently (tracked, ignored, repeated).
    if (!answer || answer.rejected > 0) return { done: json({ ok: false, error: PAGE_NOT_ADDED }, UNPROCESSABLE), stored: false };
    return { done: json({ ok: true, run, received: answer.received }), stored: true };
  } finally {
    await closeRunFolder(cfg, run); // removes request.json and any scratch file; keeps the candidate
  }
}

/**
 * Take one slot of the day's page cap (JF_EXT_PAGES_PER_DAY, default 50, in the ledger beside the run cap's), or the answer that says why not.
 * Reserved BEFORE jf is asked, like a run's slot, so a counter that cannot be written means no add.
 */
function takePageSlot(cfg: LocalConfig, today: string): Done | null {
  const cap = pagesPerDay();
  if (cap.invalid) return json({ ok: false, code: "pages-invalid", error: PAGES_INVALID }, UNPROCESSABLE);
  if (cap.limit === 0) return json({ ok: false, code: "pages-disabled", error: PAGES_OFF }, UNPROCESSABLE);
  const slot = reserveRun(cfg, today, cap.limit, PAGE_LEDGER);
  if (slot === "unavailable") return json({ ok: false, code: "ledger-unavailable", error: PAGES_FAIL_CLOSED }, UNPROCESSABLE);
  if (slot === "cap") {
    return json({ ok: false, code: "daily-cap", error: `Daily limit reached: ${cap.limit} pages were added from the panel today. Add more from the manager, or try again tomorrow.` }, TOO_MANY);
  }
  return null;
}

/** POST /api/ext/page-candidate {title, company, url, text, confirm: true}: add the page the applicant is on as a candidate. Starts no run. */
export const handleExtPageCandidate = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serve(req, cfg, async () => {
    const wrong = methodGuard(req);
    if (wrong) return wrong;
    const body = actionBody(await readJsonBody(req), ["title", "company", "url", "text", "confirm"]);
    const url = pageUrl(body.url);
    const item = pageItem(line(body.company, "company", MAX_COMPANY), line(body.title, "title", MAX_TITLE), url, pageText(body.text));
    if (body.confirm !== true) return confirmRequired();
    const today = dayKey(new Date());
    const refused = takePageSlot(cfg, today);
    if (refused) return refused;
    let stored = false;
    try {
      return await withWriteGate(
        () => serialized(async (): Promise<Done> => {
          try {
            const outcome = await storePage(cfg, item);
            stored = outcome.stored;
            return outcome.done;
          } catch {
            return json({ ok: false, error: JF_UNAVAILABLE }, BAD_GATEWAY);
          } finally {
            invalidateTrackerCaches(); // the candidate is in the next `jf local-data`
          }
        }),
        busyDone,
      );
    } finally {
      if (!stored) releaseRun(cfg, today, PAGE_LEDGER); // the page did not land (jf refused, jf is down, a run is active): the slot goes back
    }
  });
