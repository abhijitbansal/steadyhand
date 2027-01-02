/**
 * The panel's four run routes (owner override 2026-10-25): Generate, its status, Cancel, and Approve documents. They start
 * nothing the manager cannot start: the same runner (containment, availability, the status gate (pursue, or scored, which the runner moves to pursue first), the 409 write
 * lock, the per-run budget) and the same tailor-finalize action. What is new is the door, so the door is narrow:
 *   - the pair token and the extension's Origin (the same gate as every /api/ext/* route), POST only, strict bodies;
 *   - an explicit `confirm: true`, which the panel sends only after its own two-step confirmation;
 *   - a per-day cap on the runs this door starts (JF_EXT_RUNS_PER_DAY, default 8, at most 100, 0 = off), reserved in a ledger in the
 *     runs folder BEFORE the run starts, so a ledger that cannot be written means no run (ext-ledger.ts);
 *   - every run it starts is marked `via: extension` (run log header, run status);
 *   - answers carry the structured status only: no tail text, no log, no jf line (a finalize line can hold the link token).
 */
import { runAction, type ActionRefusal } from "./actions";
import type { LocalConfig } from "./config";
import { getData } from "./data";
import { isDraftComplete, siteIsOn } from "./documents-copy";
import { actionBody, busyDone, extRunState, json, serve, type Done } from "./ext";
import { jobRef, readJsonBody } from "./ext-input";
import { MAX_RUNS_PER_DAY, RUNS_ENV, dayKey, recordApprove, releaseRun, reserveRun, runsPerDay } from "./ext-ledger";
import { APPLY_HOLDS_DOCUMENTS, applyActive, activeFindMode, activeRunInfo, cancelRun, extensionRunStatus, isQueued, startRun, withWriteGate, type RunStatus, type StartHooks, type StartResult } from "./runner";
import { sharedState } from "./shared-state";

const ACCEPTED = 202;
const NOT_FOUND = 404;
const CONFLICT = 409;
const BAD_REQUEST = 400;
const METHOD_NOT_ALLOWED = 405;
const UNPROCESSABLE = 422;
const TOO_MANY = 429;
const FAIL_CLOSED = "The run counter could not be read, so no run was started. Start it from the manager instead.";
const RUNS_OFF = `Runs from the panel are turned off (${RUNS_ENV} is 0). Start the run from the manager instead.`;
const RUNS_INVALID = `${RUNS_ENV} is not a whole number from 0 to ${MAX_RUNS_PER_DAY}, so runs from the panel are turned off. Fix it and restart the manager, or start the run from the manager.`;

export const confirmRequired = (): Done => json({ ok: false, error: "This needs your confirmation in the panel first.", code: "confirm-required" }, BAD_REQUEST);

/** The only fields of a run the extension may see. */
export const extStatus = (s: RunStatus) => ({
  state: extRunState(s.state), kind: s.kind, job: s.job, mode: activeFindMode(s), started_at: s.started_at, cost_usd: s.cost_usd, outcome: s.outcome, error: s.error, via: s.via,
  ...(s.refusal === undefined ? {} : { refusal: s.refusal }), // why a queued entry did not start: the sentence a direct start would have answered
});

export const methodGuard = (req: Request): Response | null =>
  req.method === "POST" ? null : new Response("method not allowed", { status: METHOD_NOT_ALLOWED, headers: { Allow: "POST, OPTIONS" } });

/**
 * Start one run from the panel under the shared daily cap. The slot is reserved BEFORE `start` runs and goes back when the run
 * does not start; a ledger that cannot be written means no run. Used by every route that starts a billed run from the panel
 * (Generate here, Find jobs in ext-find.ts), so they count against the same JF_EXT_RUNS_PER_DAY. A tailor run that the runner queues
 * keeps its slot: the slot goes back through `onDropped` if the entry is removed or fails to start, and starting from the queue takes no second one.
 */
export async function startCapped(cfg: LocalConfig, start: (hooks: StartHooks) => Promise<StartResult>): Promise<Done> {
  const cap = runsPerDay();
  if (cap.invalid) return json({ ok: false, code: "runs-invalid", error: RUNS_INVALID }, UNPROCESSABLE);
  if (cap.limit === 0) return json({ ok: false, code: "runs-disabled", error: RUNS_OFF }, UNPROCESSABLE);
  const today = dayKey(new Date());
  const slot = reserveRun(cfg, today, cap.limit); // taken before the run starts: a ledger that cannot be written means no run
  if (slot === "unavailable") return json({ ok: false, code: "ledger-unavailable", error: FAIL_CLOSED }, UNPROCESSABLE);
  if (slot === "cap") {
    return json({ ok: false, code: "daily-cap", error: `Daily limit reached: ${cap.limit} runs were started from the panel today. Start more from the manager, or try again tomorrow.` }, TOO_MANY);
  }
  let started = false;
  try {
    const result = await start({ onDropped: () => releaseRun(cfg, today) });
    if (!result.ok) return json({ ok: false, error: result.error }, result.code);
    started = true;
    return json({ ok: true, status: extStatus(result.status) }, ACCEPTED);
  } finally {
    if (!started) releaseRun(cfg, today); // the run did not start: the slot goes back
  }
}

/** POST /api/ext/run {job, confirm: true}: start one tailor run. */
export const handleExtRun = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serve(req, cfg, async () => {
    const wrong = methodGuard(req);
    if (wrong) return wrong;
    const body = actionBody(await readJsonBody(req), ["job", "confirm"]);
    const job = jobRef(body.job);
    if (body.confirm !== true) return confirmRequired();
    return startCapped(cfg, (hooks) => startRun(cfg, "tailor", job, "extension", {}, hooks));
  });

/** POST /api/ext/run-status {} or {job}: the shared status, or that job's own newest run (the one the panel waits for); structured fields only. */
export const handleExtRunStatus = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serve(req, cfg, async () => {
    const wrong = methodGuard(req);
    if (wrong) return wrong;
    const body = actionBody(await readJsonBody(req), ["job"]);
    return json({ ok: true, status: extStatus(extensionRunStatus(body.job === undefined ? undefined : jobRef(body.job))) });
  });

/** The find runs the panel offers Cancel for: the searches it can start. A scoring or link run belongs to the manager's own page. */
const PANEL_CANCELLABLE_FIND_MODES: readonly (string | null)[] = ["alerts", "boards", "free"];

/** POST /api/ext/run-cancel {job}: stops the active tailor run of that job, or the active search (alerts, boards, web) of that run id; anything else is left alone. */
export const handleExtRunCancel = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serve(req, cfg, async () => {
    const wrong = methodGuard(req);
    if (wrong) return wrong;
    const job = jobRef(actionBody(await readJsonBody(req), ["job"]).job);
    const active = activeRunInfo(job);
    const mine = active?.kind === "tailor" || (active?.kind === "find-jobs" && PANEL_CANCELLABLE_FIND_MODES.includes(active.mode)); // a find run's "job" is its run id
    if ((active && mine && active.job === job) || isQueued(job)) cancelRun({ job });
    return json({ ok: true, status: extStatus(extensionRunStatus()) });
  });

const APPROVE_BUSY = "Approve is already running";
const INDEX_NOTICE = "Approved. The index did not update; run `uv run jf index`.";
/** The jobs whose Approve is running right now (one process-wide set: the four routes can be bundled separately). */
const approving = sharedState("ext-approve-running", () => new Set<string>());

/** Whether this job may be approved now, read from the tracker as it is at this moment; null means it may. */
async function approveRefusal(job: string): Promise<ActionRefusal | null> {
  if (applyActive(job)) return { status: CONFLICT, code: "apply-running", error: APPLY_HOLDS_DOCUMENTS };
  const data = await getData();
  const entry = data.jobs.find((j) => j.id === job);
  if (!entry) return { status: NOT_FOUND, code: "not-found", error: "job not found" };
  if (entry.status !== "pursue") return { status: UNPROCESSABLE, code: "not-pursue", error: `Approve documents needs the job in pursue; it is ${entry.status}.` };
  if (!isDraftComplete(entry.materials, siteIsOn(data))) {
    return { status: UNPROCESSABLE, code: "draft-incomplete", error: "The draft is not complete yet: some files are missing or empty, or Claude is still writing. Generate again, or open the job in the manager." };
  }
  return null;
}

const refused = (r: ActionRefusal): Done => json({ ok: false, code: r.code, error: r.error }, r.status);

/** POST /api/ext/approve {job, confirm: true}: the manager's Approve documents, for a pursue job whose draft is complete. */
export const handleExtApprove = (req: Request, cfg: LocalConfig): Promise<Response> =>
  serve(req, cfg, async () => {
    const wrong = methodGuard(req);
    if (wrong) return wrong;
    const body = actionBody(await readJsonBody(req), ["job", "confirm"]);
    const job = jobRef(body.job);
    if (body.confirm !== true) return confirmRequired();
    if (approving.has(job)) return json({ ok: false, code: "approve-running", error: APPROVE_BUSY }, CONFLICT);
    approving.add(job); // taken before the first await: a second click cannot pass the checks while this one runs
    try {
      const early = await approveRefusal(job);
      if (early) return refused(early);
      return await withWriteGate(async () => {
        const result = await runAction({ action: "tailor-finalize", job }, () => approveRefusal(job), "panel"); // the alias is the job's company, set on the server
        if (result.refusal) return refused(result.refusal);
        if (result.ok || result.indexFailed) recordApprove(cfg, job); // where it came from: the manager shows it next to the job's documents
        if (result.ok) return json({ ok: true, validate: result.validate });
        if (result.indexFailed) return json({ ok: true, code: "index-failed", notice: INDEX_NOTICE, validate: result.validate });
        return json({ ok: false, error: "Approve did not finish. Open this job in the manager to see why." }, UNPROCESSABLE);
      }, busyDone);
    } finally {
      approving.delete(job);
    }
  });
