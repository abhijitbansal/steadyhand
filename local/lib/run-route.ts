import { JOB_REF } from "./actions";
import { readJson } from "./action-route";
import { authorize } from "./auth";
import type { LocalConfig } from "./config";
import { getData } from "./data";
import { jsonResponse } from "./http";
import { SITE_OFF_LIVE, checkLinkLive } from "./link-live";
import { lightRun } from "./run-activity";
import { availability, cachedAvailability, cancelRun, dismissRun, getRunStatus, listRuns, startRun, withDraftProgress, type Availability } from "./runner";
import { HEADLESS_FIND_MODES, RUN_KINDS, type RunKind } from "./runner-config";

const BAD_REQUEST = 400;
const NOT_FOUND = 404;
const CONFLICT = 409;
const ACCEPTED = 202;

function onlyKeys(raw: unknown, allowed: readonly string[]): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  return Object.keys(raw).every((key) => allowed.includes(key)) ? (raw as Record<string, unknown>) : null;
}

const badRequest = (error: string) => jsonResponse({ ok: false, error }, BAD_REQUEST);
/** The batch link lookup is the runner's own follow-on of an alerts search: no route starts it. */
const LINKS_BY_ITSELF = "The link lookup starts by itself after an alerts search.";

async function body(req: Request, allowed: readonly string[]): Promise<Record<string, unknown> | Response> {
  let raw: unknown;
  try {
    raw = await readJson(req);
  } catch (error) {
    return badRequest(error instanceof Error ? error.message : "request is not valid JSON");
  }
  return onlyKeys(raw, allowed) ?? badRequest(`request must be an object with only ${allowed.join(", ")}`);
}

/**
 * POST /api/run {kind, job} or {kind: "find-jobs", mode, text?, job?, target?}: start one headless Claude run. Same gate as /api/action:
 * UI cookie, derived CSRF, local Host and Origin, size cap. A find run takes its mode (and, by mode, a request text, a job or a target
 * run) here; `startRun` checks them, and no other kind accepts them.
 */
export async function handleRun(req: Request, cfg: LocalConfig): Promise<Response> {
  const denied = await authorize(req, "ui", cfg);
  if (denied) return denied;
  const parsed = await body(req, ["kind", "job", "mode", "text", "target"]);
  if (parsed instanceof Response) return parsed;
  const { kind, job, mode, text, target } = parsed;
  if (kind === "answer") return badRequest("An answer is started from its own route (/api/answer).");
  if (kind === "form-plan") return badRequest("A form plan is started from the panel's own route (/api/ext/form-plan).");
  if (kind === "apply") return badRequest("An apply run is started from the panel's own route (/api/ext/apply-run).");
  if (kind !== "find-jobs" && (mode !== undefined || text !== undefined || target !== undefined)) return badRequest("mode, text and target go with find-jobs only");
  if (kind === "find-jobs" && mode === "links") return badRequest(LINKS_BY_ITSELF);
  const result = await startRun(cfg, kind, job, "manager", kind === "find-jobs" ? { mode, text, job, target } : {});
  if (result.ok) return jsonResponse({ ok: true, status: result.status }, ACCEPTED);
  return jsonResponse({ ok: false, error: result.error }, result.code);
}

/** The find modes a person can start (every headless mode but `links`, which the runner starts by itself after an alerts search). */
export type HeadlessFindMode = Exclude<(typeof HEADLESS_FIND_MODES)[number], "links">;
const STARTABLE_FIND_MODES = HEADLESS_FIND_MODES.filter((mode): mode is HeadlessFindMode => mode !== "links");

/** What each find mode a person can start could do right now: whether it could start, and why not (no answer for `links`: no button starts it). `job` names the hint of the link mode. */
export async function findAvailability(cfg: LocalConfig, job?: string): Promise<Record<HeadlessFindMode, Availability>> {
  const found = {} as Record<HeadlessFindMode, Availability>;
  for (const mode of STARTABLE_FIND_MODES) found[mode] = await availability("find-jobs", cfg, mode === "link" ? job : undefined, { mode });
  return found;
}

/**
 * GET /api/run/status[?job=<id>][&status_only=1]: `status` is the run of that job (else the newest active run, else the newest finished one), `runs`
 * every run the manager shows (active first, then the newest finished; a running run with all its steps, an ended one with its last 20, tailor ones with draft progress), and what could start
 * now (hints name the job when given). `find_modes` answers per find mode, because the modes need different things (the search criteria, the web
 * hooks): `availability["find-jobs"]` is the kind alone. Both are null while any run is running.
 */
export async function handleRunStatus(req: Request, cfg: LocalConfig): Promise<Response> {
  const denied = await authorize(req, "ui", cfg);
  if (denied) return denied;
  const params = new URL(req.url).searchParams;
  const job = params.get("job") ?? undefined;
  const hintJob = job !== undefined && JOB_REF.test(job) ? job : undefined;
  const status = lightRun(withDraftProgress(cfg, getRunStatus(hintJob)));
  const runs = listRuns().map((run) => lightRun(withDraftProgress(cfg, run)));
  if (params.get("status_only") === "1") return jsonResponse({ ok: true, status, runs }); // a page's idle look: no git, no settings checks
  const running = runs.some((run) => run.state === "running");
  const available = {} as Record<RunKind, Availability>;
  // The Doctor page polls this route; its availability look (ps, git, files) is kept for a few seconds like the extension's poll. A job page needs the others fresh.
  // An answer draft and a form plan are not runs of this panel (each has its own lane and routes, and no button here), so they get no entry.
  if (!running) for (const kind of RUN_KINDS.filter((k) => k !== "answer" && k !== "form-plan" && k !== "apply")) available[kind] = kind === "doctor" ? await cachedAvailability(kind, cfg) : await availability(kind, cfg, hintJob);
  return jsonResponse({ ok: true, status, runs, availability: running ? null : available, find_modes: running ? null : await findAvailability(cfg, hintJob) });
}

const RUN_ID = /^[0-9a-f]{16}$/;

/**
 * POST /api/run/cancel {run_id?}: stop that run (or take that job out of the queue). Without a run_id it stops the one active run; with several
 * active and no run_id it is a 409. Nothing to cancel is not an error.
 */
export async function handleRunCancel(req: Request, cfg: LocalConfig): Promise<Response> {
  const denied = await authorize(req, "ui", cfg);
  if (denied) return denied;
  const parsed = await body(req, ["run_id"]);
  if (parsed instanceof Response) return parsed;
  const runId = parsed.run_id;
  if (runId !== undefined && (typeof runId !== "string" || !RUN_ID.test(runId))) return badRequest("run_id must be 16 lower-case hex characters");
  if (runId === undefined && listRuns().filter((run) => run.state === "running" || run.state === "queued").length > 1) return jsonResponse({ ok: false, error: "Name the run to cancel." }, CONFLICT);
  return jsonResponse({ ok: true, status: cancelRun(runId === undefined ? {} : { run_id: runId }) });
}

/**
 * POST /api/run/dismiss {run_id}: the panel's Dismiss forgets one finished run, so a batch's results stay (up to the cap) until someone dismisses them.
 * Same gate as /api/run/cancel. A run that is active, queued, unknown or already dismissed is left alone: `dismissed` says whether one was forgotten.
 */
export async function handleRunDismiss(req: Request, cfg: LocalConfig): Promise<Response> {
  const denied = await authorize(req, "ui", cfg);
  if (denied) return denied;
  const parsed = await body(req, ["run_id"]);
  if (parsed instanceof Response) return parsed;
  const runId = parsed.run_id;
  if (typeof runId !== "string" || !RUN_ID.test(runId)) return badRequest("run_id must be 16 lower-case hex characters");
  return jsonResponse({ ok: true, dismissed: dismissRun(runId) });
}

const MAX_BATCH = 20;

/**
 * POST /api/run/queue {jobs: [...]}: Generate documents for several jobs. Each goes through the same start as POST /api/run (same gate, same checks)
 * in the order given: up to three run at once and the rest wait in the queue. A job the start refuses is reported and the others go on.
 */
export async function handleRunQueue(req: Request, cfg: LocalConfig): Promise<Response> {
  const denied = await authorize(req, "ui", cfg);
  if (denied) return denied;
  const parsed = await body(req, ["jobs"]);
  if (parsed instanceof Response) return parsed;
  const jobs = parsed.jobs;
  if (!Array.isArray(jobs) || jobs.length === 0 || jobs.length > MAX_BATCH) return badRequest(`jobs must be a list of 1 to ${MAX_BATCH} job references`);
  if (!jobs.every((job): job is string => typeof job === "string" && JOB_REF.test(job))) return badRequest("every job must be a valid job reference");
  if (new Set(jobs).size !== jobs.length) return badRequest("a job may be listed once");
  const results: { job: string; state: "running" | "queued" | "refused"; error?: string }[] = [];
  for (const job of jobs) {
    const result = await startRun(cfg, "tailor", job, "manager");
    results.push(result.ok ? { job, state: result.status.state === "queued" ? "queued" : "running" } : { job, state: "refused", error: result.error });
  }
  return jsonResponse({ ok: true, results }, ACCEPTED);
}

/** POST /api/link-check {job}: "Check again" for the case-study link, bypassing the 60 second cache. */
export async function handleLinkCheck(req: Request, cfg: LocalConfig): Promise<Response> {
  const denied = await authorize(req, "ui", cfg);
  if (denied) return denied;
  const parsed = await body(req, ["job"]);
  if (parsed instanceof Response) return parsed;
  const job = parsed.job;
  if (typeof job !== "string" || !JOB_REF.test(job)) return badRequest("job is not a valid job reference");
  const data = await getData();
  const found = data.jobs.find((j) => j.id === job);
  if (!found) return jsonResponse({ ok: false, error: "job not found" }, NOT_FOUND);
  const live = data.site_on === false ? SITE_OFF_LIVE : await checkLinkLive({ siteUrl: data.site_url ?? null, token: found.link_token }, { force: true });
  return jsonResponse({ ok: true, ...live });
}
