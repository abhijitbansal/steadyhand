/** The rules that decide whether and how a run starts, and what a queued or cancelled run shows: refusals and their wording, the Check email seeds, the queue block and drop, and a search's panel slot. Like runner.ts it needs code-owner review. */
import { type LocalConfig } from "./config";
import { NO_SEEDS_MESSAGE } from "./documents-copy";
import { runJf } from "./jf";
import { EXTENSION_TAILOR_STATUSES, KINDS, type RunKind, RUN_PARALLEL, TAILOR_PARALLEL } from "./runner-config";
import { type EmailSeeds, parseEmailSeeds } from "./runner-email";
import { needsPosting } from "./runner-posting";
import { linkJobOf } from "./runner-run-io";
import { type ActiveRun, APPLY_HOLDS_DOCUMENTS, applyActive, IDLE, type QueueEntry, recordFinished, type RunStatus, type RunVia, sharesRunner, state, trackedJob } from "./runner-state";
import { busyMessage, queuedStatus, workingOn } from "./runner-status";

export const WRITE_PENDING = "A change is still being saved; try again in a moment.";

/** The alerts search a run's chain began with, and the door that started it, or null: the search itself, and a scoring run the runner started after one. A links run and a hand-started scoring run have none to hand on. */
export function chainOrigin(run: ActiveRun): ActiveRun["origin"] {
  if (run.kind !== "find-jobs") return null;
  if (run.options.mode === "alerts") return { run: run.job, via: run.via };
  return run.options.mode === "score" ? run.origin : null;
}

/** A search the panel started counts its automatic scoring against the panel's daily cap: no slot, no second billed run. */
export async function takePanelSlot(cfg: LocalConfig): Promise<{ release: () => void } | null> {
  try {
    const { dayKey, releaseRun, reserveRun, runsPerDay } = await import("./ext-ledger"); // the ledger imports this module
    const cap = runsPerDay();
    const today = dayKey(new Date());
    if (cap.limit <= 0 || reserveRun(cfg, today, cap.limit) !== "reserved") return null;
    return { release: () => releaseRun(cfg, today) };
  } catch {
    return null;
  }
}

const NO_SEEDS = NO_SEEDS_MESSAGE;
const NOT_FOR_THIS_COMPANY = "Check email is not available for this company.";
/** The words `jf email-seeds` prints when the job's company is the current employer (jobfinder/email_seeds.py EMPLOYER_COMPANY_MESSAGE): no search is built. */
const EMPLOYER_MARKER = "not available for this company";
/**
 * `jf employer check` exited non-zero: profile/employer.json is unusable, or profile/owner.yaml says it is required and it is
 * missing. The block keeps drafts and contacts away from the current employer, so no check-email run starts without it.
 */
const EMPLOYER_BLOCK_MISSING = "Check email is not available: the current-employer block (profile/employer.json) is missing or unusable. Run uv run jf employer check.";
const SEEDS_FAILED = "Claude could not be started: the Gmail search for this job could not be built.";

/**
 * The Gmail search of a check-email run, worked out here from the tracker (`jf email-seeds --json`) before anything starts, and handed
 * to the hook that checks every call. A string is the reason the run does not start.
 */
export async function emailSeeds(job: string): Promise<EmailSeeds | string> {
  try {
    const block = await runJf(["employer", "check"]);
    if (block.code !== 0) return EMPLOYER_BLOCK_MISSING;
    const done = await runJf(["email-seeds", "--json", job]);
    if (done.code === 1) return done.stdout.includes(EMPLOYER_MARKER) ? NOT_FOR_THIS_COMPANY : NO_SEEDS;
    return (done.code === 0 ? parseEmailSeeds(done.stdout) : null) ?? SEEDS_FAILED;
  } catch {
    return SEEDS_FAILED;
  }
}

const QUEUE_AHEAD = "Claude has jobs waiting in the queue; wait or remove them.";

/** Why a run may not start now: `wait` says the reason will pass (a tailor request is then queued); otherwise the request is a 409. */
interface Refusal { message: string; wait: boolean }

/**
 * Why this run may not start now, or null. A tailor run starts beside other tailor runs and link runs, each on its own job, up to TAILOR_PARALLEL
 * (and RUN_PARALLEL in all). It waits while a run of another kind is active, while a cap is reached, while a link run is about its job and while
 * other jobs are queued ahead of it; it is refused outright while its job already has a draft running or waiting. A link run (`linkJob`) starts beside
 * the same runs and never waits in the queue: a full runner is a 409. Every other kind needs the runner to itself and an empty queue. A tracker write in flight holds every
 * kind back. `ahead`: the run is the queue head's own start, or a follow-on of a run that just ended (a chain comes before the queue), so it
 * does not wait behind the entries in the queue. Looked at and acted on in one synchronous step.
 */
export function startRefusal(kind: RunKind, job: string, ahead = false, linkJob?: string): Refusal | null {
  const runs = [...state.runs.values()];
  if (kind === "tailor" && applyActive(job)) return { message: APPLY_HOLDS_DOCUMENTS, wait: false }; // it uploads the documents this run would replace
  // A follow-on that is about to start (the scoring run of a search: its placeholder is shown, its run is not made yet) holds back every
  // direct start exactly as it holds back the queue: it goes first, or the search would end unscored.
  if (!ahead && chainPending()) return { message: CHAIN_PENDING, wait: kind === "tailor" };
  if (linkJob !== undefined) return linkRefusal(runs, linkJob);
  if (kind !== "tailor") {
    const message = busyMessage() ?? (!ahead && state.queue.length > 0 ? QUEUE_AHEAD : null) ?? (state.pendingWrites > 0 ? WRITE_PENDING : null);
    return message === null ? null : { message, wait: false };
  }
  const other = runs.find((run) => !sharesRunner(run));
  if (other) return { message: workingOn(other), wait: true };
  const same = runs.find((run) => trackedJob(run) === job);
  if (same) return { message: workingOn(same), wait: same.kind !== "tailor" }; // a link run about the job ends by itself; a second draft of it is refused
  if (!ahead && state.queue.some((entry) => entry.job === job)) return { message: `${job} is already waiting in the queue.`, wait: false };
  if (!ahead && state.readying.has(job)) return { message: `${job} is already being made ready.`, wait: false };
  if (isFull(runs, "tailor")) return { message: FULL(runs.length), wait: true };
  if (!ahead && state.queue.length > 0) return { message: QUEUE_AHEAD, wait: true };
  // The runner's own write (its `jf index`, or readying a job before it is queued) passes by itself, so a request that meets it waits; a manager write is the owner's, so that stays a refusal.
  return state.pendingWrites > 0 ? { message: WRITE_PENDING, wait: state.pendingWrites === state.ownWrites } : null;
}

const FULL = (running: number): string => `Claude is already working on ${running} jobs; wait or cancel one.`;

/** No place for one more run of this kind beside the ones that share the runner. */
const isFull = (runs: readonly ActiveRun[], kind: "tailor" | "link"): boolean =>
  runs.length >= RUN_PARALLEL || (kind === "tailor" && runs.filter((run) => run.kind === "tailor").length >= TAILOR_PARALLEL);

/** Why a link run may not start now, or null. It is never queued, so nothing here waits. */
function linkRefusal(runs: readonly ActiveRun[], job: string): Refusal | null {
  const blocking = runs.find((run) => !sharesRunner(run)) ?? runs.find((run) => trackedJob(run) === job);
  const message = blocking ? workingOn(blocking)
    : state.queue.some((entry) => entry.job === job) ? `${job} is already waiting in the queue.`
      : isFull(runs, "link") ? FULL(runs.length)
        : state.pendingWrites > 0 ? WRITE_PENDING : null;
  return message === null ? null : { message, wait: false };
}

const CHAIN_PENDING = "A search is about to start its next step; wait a moment.";

/** True while a follow-on has been announced (`pendingChains`: its status is shown as running) but its run is not made yet. */
function chainPending(): boolean {
  return [...state.pendingChains].some((id) => !state.runs.has(id));
}

/**
 * Why a tailor run may not start for this job, or null. The manager takes `scored`, `pursue` and `tailored` (a redraft; owner decision
 * 2026-11-27), the extension's own door `pursue` and `scored` (owner ruling 2026-12-01), and a job with `applied_on` set never: its folder
 * must keep what the employer received. A job whose `jd.md` holds no posting text is refused too (`jd_empty`, which `jf local-data` works out from
 * `store.jd_is_empty`: the runner reads no tracker file itself), before any spend and before the move; an older `jf` that sends no flag refuses nothing.
 * One whose link a job board can answer for is not refused here: `ensurePosting` fetches the text first, and refuses when it cannot.
 * A `scored` job is moved to `pursue` by `ensurePursuing` once the run is otherwise ready to start.
 */
export function tailorRefusal(found: { status: string; applied_on?: string | null; jd_empty?: boolean; jd_fetchable?: boolean }, via: RunVia): string | null {
  const allowed = via === "extension" ? EXTENSION_TAILOR_STATUSES : KINDS.tailor.statuses ?? [];
  if (!allowed.includes(found.status)) return `${KINDS.tailor.label} needs the job in ${allowed.join(" or ")}; it is ${found.status}.`;
  if (found.applied_on) return `${KINDS.tailor.label} does not run for a job that is already applied.`;
  if (found.jd_empty === true && !needsPosting(found)) return NO_POSTING_TEXT;
  return null;
}

const NO_POSTING_TEXT = "This job has no posting text yet: paste the posting into its jd.md (or run /jf-find-jobs linkedin), then press Generate.";

/**
 * True while only runs that share the runner (tailor and link runs) are active, none of them about this job (a link run writes to its `job.md`): no run of another kind, no follow-on about to start and no tracker
 * write in flight. Only then may a queued request's job be moved now; otherwise the move waits for the entry's own start (`startRunAs`), so a
 * manager write never overlaps a Check email or find run (a Check email run's before/after diff would report the status change as its own).
 */
export function onlySharedRuns(job: string): boolean {
  return [...state.runs.values()].every((run) => sharesRunner(run) && trackedJob(run) !== job) && !chainPending() && state.pendingWrites === 0;
}

/** The entry that may start next: the first whose job no link run is looking at (that run's end drains the queue again), so one held entry does not hold up the others. */
export function nextEntry(): QueueEntry | undefined {
  const busyJobs = new Set([...state.runs.values()].map(trackedJob));
  return state.queue.find((entry) => !busyJobs.has(entry.job));
}

/** What holds the queue back: a run (its end drains the queue), a tracker write (a timer looks again; a write that ends drains at once), or nothing. */
export function queueBlock(): "run" | "write" | null {
  const runs = [...state.runs.values()];
  if (!runs.every(sharesRunner) || isFull(runs, "tailor") || nextEntry() === undefined) return "run";
  const done = new Set(state.finished);
  const starting = [...state.statuses.entries()].some(([id, status]) => status.state === "running" && !done.has(id) && !state.runs.has(id));
  if (starting || chainPending()) return "run"; // a follow-on of a search (its scoring run) is about to start: a chain comes before the queue
  return state.pendingWrites > 0 ? "write" : null;
}

/** A queued entry that will not start: it becomes a finished run that failed (with the refusal a direct start would have answered, when there is one), and what its caller reserved goes back. */
export function failEntry(entry: QueueEntry, refusal?: string): void {
  state.statuses.set(entry.runId, { ...queuedStatus(entry, 0), state: "failed", error: "could-not-start", queue_position: undefined, ...(refusal === undefined ? {} : { refusal }) });
  recordFinished(entry.runId);
  entryDropped(entry);
}

/** Hand the caller back what it reserved for an entry that will not run. A caller's cleanup that throws must not stop the queue or the other entries. */
export function entryDropped(entry: QueueEntry): void {
  try {
    entry.hooks.onDropped?.();
  } catch {
    // the caller's own cleanup failed: nothing more the runner can do for it
  }
}

/** Empty the queue (shutdown, tests): every entry's caller gets its reservation back. */
export function dropQueue(): void {
  if (state.retryTimer !== null) clearTimeout(state.retryTimer);
  state.retryTimer = null;
  const entries = state.queue;
  state.queue = [];
  for (const entry of entries) {
    state.statuses.delete(entry.runId);
    entryDropped(entry); // a caller's cleanup must not stop the others
  }
}

/** The status of a run that was cancelled while it was still starting: shown as one finished run. */
export function cancelledStatus(run: ActiveRun): RunStatus {
  return { ...IDLE, state: "cancelled", kind: run.kind, job: run.job || null, via: run.via, run_id: run.runId, entry_id: run.entryId, target: run.target, ...linkJobOf(run) };
}
