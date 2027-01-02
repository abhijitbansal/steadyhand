/**
 * The panel's six apply-run routes (Apply with Claude) and the manager's own. The panel starts the one run, follows it, hands over each scanned page and the applicant's answers, reports that
 * the page is held, pauses and stops it. What each may do is decided by the runner (runner-apply.ts) and by `jf apply-run`; the doors are narrow:
 *   - the pair token and the extension's Origin (the gate of every /api/ext/* route), POST only, strict bodies, and after the start the number of the run that is there;
 *   - the start needs `confirm: true`, a form address that is not LinkedIn's and the whole upload gate, files included, BEFORE it takes a slot of its own daily limit
 *     (JF_EXT_APPLIES_PER_DAY, `ext-applies.log`), and the slot goes back when nothing started;
 *   - a scanned page must be on the run's own host. One that shows the pay figure ends the run, so looking for the figure costs a start each time;
 *   - a typed answer that holds the pay figure turns its question into the applicant's own, which the status shows, so each typed text is a guess: it takes one slot of the answer-check ledger
 *     before `jf` runs and never gives it back;
 *   - answers are built key by key from what `jf` says: labels, kinds and states. No value, no path, no log text.
 */
import path from "node:path";
import { applyAddresses } from "./apply-url";
import { parseApplyAnswer, parseApplyCancel, parseApplyScan, parseApplyStart, parseApplyState, parseApplyStop, parseNothing, type RunRef } from "./apply-run-input";
import { ActionError } from "./actions";
import { readJson } from "./action-route";
import { authorize } from "./auth";
import type { LocalConfig } from "./config";
import { getData } from "./data";
import { json, serve, uploadProblemDone, type Done } from "./ext";
import { ExtError, readJsonBody } from "./ext-input";
import { ANSWER_CHECKS_ENV, ANSWER_CHECK_LEDGER, APPLIES_ENV, APPLY_LEDGER, MAX_APPLIES_PER_DAY, answerChecksPerDay, appliesPerDay, dayKey, releaseRun, reserveRun, slotsUsed } from "./ext-ledger";
import { confirmRequired, methodGuard } from "./ext-run";
import { inventoryText } from "./form-plan-input";
import { jsonResponse } from "./http";
import { runJf } from "./jf";
import { APPLY_STEP_REFUSALS, knownRefusal, PAY_SHOWN } from "./lane-refusals";
import { finalCoverPdf, finalResume } from "./record-form";
import { APPLY_ACTIVE, type ApplyRunStatus, applyActive, applyRunStatus, applyRunSteps, applyStateMark, noteHold, onApplySite, runLogDir, startApplyRun, stopApplyRun, sweepEarlierApply } from "./runner";
import { sharedState } from "./shared-state";
import type { LocalData, LocalJob } from "./types";
import { coverUpload, uploadFileProblem, uploadRefusal } from "./upload-gate";

const ACCEPTED = 202;
const BAD_REQUEST = 400;
const NOT_FOUND = 404;
const METHOD = 405;
const CONFLICT = 409;
const UNPROCESSABLE = 422;
const TOO_MANY = 429;
const BAD_GATEWAY = 502;
const LINK_REFUSALS = {
  linkedin: { code: "linkedin", error: "This job's link is a LinkedIn page, and Claude never fills a form there. Save the company's own application link first." },
  "no-url": { code: "no-link", error: "This job has no application link yet. Save the form's address first." },
  "not-https": { code: "no-link", error: "This job's application link is not an https address, so Claude may not open it. Save the form's https address first." },
};
const OFF = `Apply with Claude is turned off (${APPLIES_ENV} is 0). Fill the form yourself, or use Fill with plan.`;
const INVALID = `${APPLIES_ENV} is not a whole number from 0 to ${MAX_APPLIES_PER_DAY}, so Apply with Claude is turned off. Fix it and restart the manager.`;
const NO_LEDGER = "The counter of today's applications could not be read, so nothing was started. Try again, or fill the form yourself.";
const EARLIER = "An apply run of an earlier manager is still there and could not be stopped. Restart the manager, or end it in Activity Monitor.";
const NO_RUN = "That apply run is not active any more.";
const OTHER_SITE = "This page is not on the site of the application form, so it was not read.";
const PAY_ON_PAGE = "This page shows your pay answer, so Claude was stopped before it could see it. Finish this form yourself.";
const NOT_TAKEN = "The manager could not pass this on. Try again, or press Stop.";
const CHECKS_OFF = `Typed answers from the panel are turned off (${ANSWER_CHECKS_ENV} is 0 or not a whole number). Type this answer on the page yourself.`;
const CHECKS_UNREAD = "The answer check counter could not be read, so the answer was not passed on. Type it on the page yourself.";

const no = (status: number, code: string, error: string): Done => json({ ok: false, code, error }, status);

// ---- what the routes say about the run ------------------------------------------------------------------------------------

type Raw = Record<string, unknown>;
interface Form { page: unknown; scan: unknown; tab: unknown; pending: Raw | null; rows: Raw[]; slots: Raw[] }
const pick = (raw: Raw, keys: readonly string[]): Raw => Object.fromEntries(keys.filter((key) => raw[key] !== undefined).map((key) => [key, raw[key]]));

/** What `jf apply-run status` printed, rebuilt from named keys: whatever else it may say one day stays here. Throws on another shape. */
function shapeForm(stdout: string): Form {
  const raw = JSON.parse(stdout) as { page: unknown; scan: unknown; tab: unknown; pending: (Raw & { questions?: Raw[] }) | null; rows: Raw[]; slots: Raw[] };
  const questions = raw.pending?.questions?.map((one) => pick(one, ["id", "kind", "label", "text", "options"]));
  return {
    page: raw.page, scan: raw.scan, tab: raw.tab,
    pending: raw.pending === null ? null : { ...pick(raw.pending, ["kind", "k"]), ...(questions === undefined ? {} : { questions }) },
    rows: raw.rows.map((row) => pick(row, ["id", "label", "widget", "required", "options", "kind", "why", "key", "marks"])),
    slots: raw.slots.map((slot) => ({ id: slot.id, label: slot.label, file: typeof slot.file === "string" ? path.basename(slot.file) : null })),
  };
}

/** The last answer of `jf`, kept while the state file stays as it was: the panel asks every three seconds. */
const seen = sharedState("ext-apply-run-form", () => ({ mark: null as string | null, form: null as Form | null }));

async function formOf(cfg: LocalConfig, run: ApplyRunStatus): Promise<Form | null> {
  const mark = applyStateMark();
  if (run.n === null || mark === null) return null;
  if (seen.mark === mark) return seen.form;
  try {
    const done = await runJf(["apply-run", "status", run.job, String(run.n), "--state-dir", runLogDir(cfg)]);
    if (done.code !== 0) return null;
    const form = shapeForm(done.stdout);
    Object.assign(seen, { mark, form });
    return form;
  } catch {
    return null; // the panel keeps what it showed; the next look asks again
  }
}

/** The run as the panel shows it; `form` is null before the first page and when `jf` cannot tell. Null when none was started since this manager came up. */
async function runNow(cfg: LocalConfig): Promise<(ApplyRunStatus & { form: Form | null }) | null> {
  const run = applyRunStatus();
  return run === null ? null : { ...run, form: await formOf(cfg, run) };
}

/** A route that is about the run that is there: the body is judged first, then its job and number. */
const isRun = ({ job, n }: RunRef): boolean => {
  const run = applyRunStatus();
  return run !== null && run.job === job && run.n === n;
};
const noRun = (ref: RunRef): Done | null => (isRun(ref) && applyActive() ? null : no(CONFLICT, "no-run", NO_RUN));

/** One manager-side `jf apply-run` command about the run: null when it worked, else the refusal (a sentence of `jf`'s that is known, or a fixed one). */
async function step(cfg: LocalConfig, name: string, ref: RunRef, more: readonly string[], stdin?: string): Promise<{ said: string | null; done: Done } | null> {
  const words = name === "set-state" ? [more[0]] : [];
  const args = ["apply-run", name, ref.job, String(ref.n), ...words, "--state-dir", runLogDir(cfg), ...more.slice(words.length)];
  const result = await runJf(args, { via: "panel", ...(stdin === undefined ? {} : { stdin }) });
  if (result.code === 0) return null;
  const said = knownRefusal(result.stderr, APPLY_STEP_REFUSALS);
  return { said, done: json({ ok: false, error: said ?? NOT_TAKEN }, said === null ? BAD_GATEWAY : CONFLICT) };
}

// ---- the start ------------------------------------------------------------------------------------------------------------

/** The job's resume PDF and its cover letter (the PDF when there is one), as absolute paths, each through the upload check. A refusal as a response. */
async function releasedFiles(cfg: LocalConfig, entry: LocalJob, data: LocalData): Promise<{ files: string[] } | { refusal: Done }> {
  const stem = data.owner?.file_stem ?? null;
  const resume = finalResume(entry.materials, stem);
  if (resume === null) return { refusal: no(CONFLICT, "not-ready", "This job has no resume PDF to attach. Approve its documents first.") };
  const cover = finalCoverPdf(entry.materials, stem) ?? (stem === null ? null : (entry.materials.find((name) => coverUpload(stem).test(name)) ?? null));
  const names = cover === null ? [resume] : [resume, cover];
  for (const name of names) {
    const problem = await uploadFileProblem(cfg.root, entry.id, name, entry.materials);
    if (problem === "missing") return { refusal: no(CONFLICT, "not-ready", "A file of this job is missing from its folder. Approve its documents again.") };
    const refusal = uploadProblemDone(problem);
    if (refusal) return { refusal };
  }
  return { files: names.map((name) => path.join(cfg.root, "tracker", "jobs", entry.id, name)) };
}

/** Everything a start needs, in order and before it costs anything: the link, no other run, the upload gate, the files. */
async function readyToStart(cfg: LocalConfig, job: string): Promise<{ urls: string[]; files: string[] } | { refusal: Done }> {
  const data = await getData();
  const entry = data.jobs.find((one) => one.id === job);
  if (!entry) return { refusal: json({ ok: false, error: "job not found" }, NOT_FOUND) };
  const addresses = applyAddresses(entry);
  if ("reason" in addresses) return { refusal: no(UNPROCESSABLE, LINK_REFUSALS[addresses.reason].code, LINK_REFUSALS[addresses.reason].error) };
  if (applyActive()) return { refusal: no(CONFLICT, "running", APPLY_ACTIVE) };
  const gate = await uploadRefusal(entry, data);
  if (gate) return { refusal: json({ ok: false, ...gate.body }, gate.status) };
  const released = await releasedFiles(cfg, entry, data);
  if ("refusal" in released) return released;
  if (!(await sweepEarlierApply(cfg))) return { refusal: no(CONFLICT, "earlier-run", EARLIER) };
  return { urls: addresses.urls, files: released.files };
}

/** POST /api/ext/apply-run {job, confirm: true}: start the one apply run under its own daily limit. */
export const handleExtApplyRun = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serve(req, cfg, async () => {
    const wrong = methodGuard(req);
    if (wrong) return wrong;
    const { job, confirmed } = parseApplyStart(await readJsonBody(req));
    if (!confirmed) return confirmRequired();
    const cap = appliesPerDay();
    if (cap.invalid) return no(UNPROCESSABLE, "applies-invalid", INVALID);
    if (cap.limit === 0) return no(UNPROCESSABLE, "applies-disabled", OFF);
    const ready = await readyToStart(cfg, job);
    if ("refusal" in ready) return ready.refusal;
    const today = dayKey(new Date());
    const slot = reserveRun(cfg, today, cap.limit, APPLY_LEDGER); // before the start: a ledger that cannot be written means no run
    if (slot === "unavailable") return no(UNPROCESSABLE, "ledger-unavailable", NO_LEDGER);
    if (slot === "cap") return no(TOO_MANY, "daily-cap", `Daily limit reached: Claude was started on ${cap.limit} applications today. Fill this form yourself, or try again tomorrow.`);
    let started = false;
    try {
      const result = await startApplyRun(cfg, job, ready, "extension");
      if (!result.ok) return json({ ok: false, error: result.error }, result.code);
      started = true;
      return json({ ok: true, job, n: result.status.apply }, ACCEPTED);
    } finally {
      if (!started) releaseRun(cfg, today, APPLY_LEDGER);
    }
  });

// ---- while it runs --------------------------------------------------------------------------------------------------------

/** POST /api/ext/apply-run-status {}: the one run, or null once it is sure that none is active. */
export const handleExtApplyRunStatus = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serve(req, cfg, async () => {
    const wrong = methodGuard(req);
    if (wrong) return wrong;
    parseNothing(await readJsonBody(req));
    const run = await runNow(cfg);
    if (run === null && !(await sweepEarlierApply(cfg))) return no(CONFLICT, "earlier-run", EARLIER); // null lets the panel take its hold off the page
    return json({ ok: true, run });
  });

/** POST /api/ext/apply-run-scan {job, n, page, url, ats, fields, slots}: a page as the panel scanned it; `url` is the address of the run's tab. Answers with the run, its questions sorted. */
export const handleExtApplyRunScan = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serve(req, cfg, async () => {
    const wrong = methodGuard(req);
    if (wrong) return wrong;
    const { page, inventory, ...ref } = parseApplyScan(await readJsonBody(req));
    const gone = noRun(ref);
    if (gone) return gone;
    if (!onApplySite(inventory.url)) return no(CONFLICT, "other-site", OTHER_SITE);
    const refused = await step(cfg, "request", ref, ["--page", String(page)], inventoryText(inventory));
    if (refused === null) return json({ ok: true, run: await runNow(cfg) });
    if (refused.said !== PAY_SHOWN) return refused.done;
    if (isRun(ref)) await stopApplyRun("pay-shown");
    return no(CONFLICT, "pay-shown", PAY_ON_PAGE);
  });

/** One answer-check slot for each typed text, all or none; the refusal, or null. */
function takeChecks(cfg: LocalConfig, count: number): Done | null {
  if (count === 0) return null;
  const { limit } = answerChecksPerDay();
  if (limit === 0) return no(UNPROCESSABLE, "answer-checks-disabled", CHECKS_OFF);
  const today = dayKey(new Date());
  const used = slotsUsed(cfg, today, ANSWER_CHECK_LEDGER);
  if (used === null) return no(UNPROCESSABLE, "ledger-unavailable", CHECKS_UNREAD);
  if (used + count > limit) return no(TOO_MANY, "daily-cap", `Daily limit reached: ${limit} typed answers were checked from the panel today. Type this one on the page yourself.`);
  for (let i = 0; i < count; i += 1) if (reserveRun(cfg, today, limit, ANSWER_CHECK_LEDGER) !== "reserved") return no(UNPROCESSABLE, "ledger-unavailable", CHECKS_UNREAD);
  return null;
}

/** POST /api/ext/apply-run-answer {job, n, k, answers}: the applicant's answers to question file `k`. Answers with the run: a question may have become the applicant's own. */
export const handleExtApplyRunAnswer = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serve(req, cfg, async () => {
    const wrong = methodGuard(req);
    if (wrong) return wrong;
    const { k, answers, ...ref } = parseApplyAnswer(await readJsonBody(req));
    const gone = noRun(ref) ?? takeChecks(cfg, answers.filter((one) => "text" in one).length);
    if (gone) return gone;
    const refused = await step(cfg, "answer", ref, [], JSON.stringify({ k, answers }));
    return refused?.done ?? json({ ok: true, run: await runNow(cfg) });
  });

/**
 * POST /api/ext/apply-run-state {job, n, state?, tab?, hold?}: who has the page (`paused` is the applicant), the run's tab, and the hold report: the scan the panel holds the page for, or null.
 * The state is written first. `held` says whether Claude may act on the report. A pause is answered once it is written, and takes the last report away whatever came with it.
 */
export const handleExtApplyRunState = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serve(req, cfg, async () => {
    const wrong = methodGuard(req);
    if (wrong) return wrong;
    const { state, tab, hold, ...ref } = parseApplyState(await readJsonBody(req));
    const gone = noRun(ref);
    if (gone) return gone;
    if (state !== undefined) {
      const refused = await step(cfg, "set-state", ref, [state, ...(tab === undefined ? [] : ["--tab", String(tab)])]);
      if (refused) return refused.done;
      if (!isRun(ref)) return no(CONFLICT, "no-run", NO_RUN);
    }
    if (state === "paused") noteHold(null);
    return json({ ok: true, held: state !== "paused" && hold !== undefined && noteHold(hold) });
  });

/** POST /api/ext/apply-run-cancel {job, n, reason?}: stop the run. `ok` too when that run has ended already. */
export const handleExtApplyRunCancel = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serve(req, cfg, async () => {
    const wrong = methodGuard(req);
    if (wrong) return wrong;
    const { reason, ...ref } = parseApplyCancel(await readJsonBody(req));
    if (!isRun(ref)) return no(CONFLICT, "no-run", NO_RUN);
    await stopApplyRun(reason);
    return json({ ok: true });
  });

// ---- the manager's own page -----------------------------------------------------------------------------------------------

/** What the job page shows: where the run is, how many questions the page has and how many wait in the panel, and the steps from their fixed table. */
async function progress(cfg: LocalConfig): Promise<Raw | null> {
  const run = await runNow(cfg);
  if (run === null) return null;
  const { form, ...base } = run;
  const open = form?.pending?.questions;
  return { ...base, page: form?.page ?? 0, questions: form?.rows.length ?? 0, open: Array.isArray(open) ? open.length : 0, steps: applyRunSteps().steps };
}

/** GET /api/apply-run: progress. POST {job, stop: true}: Stop, also while the run is still starting. The manager's session only; questions are answered in the panel, beside the form. */
export async function handleApplyRun(req: Request, cfg: LocalConfig): Promise<Response> {
  const denied = await authorize(req, "ui", cfg);
  if (denied) return denied;
  if (req.method === "GET") return jsonResponse({ ok: true, run: await progress(cfg) });
  if (req.method !== "POST") return jsonResponse({ ok: false, error: "method not allowed" }, METHOD);
  try {
    const { job } = parseApplyStop(await readJson(req));
    if (applyRunStatus()?.job !== job) return jsonResponse({ ok: false, error: NO_RUN }, CONFLICT);
    await stopApplyRun("stopped");
    return jsonResponse({ ok: true });
  } catch (error) {
    if (error instanceof ExtError || error instanceof ActionError) return jsonResponse({ ok: false, error: error.message }, BAD_REQUEST);
    throw error;
  }
}
