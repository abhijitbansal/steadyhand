/** The runner's shared state and types: the run status shapes, the `ActiveRun` record, the side lanes' state and spec table, and the small helpers that read only that state. Like runner.ts it needs code-owner review. */
import path from "node:path";
import { type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { type LocalConfig } from "./config";
import { type RunStep, type StepLog } from "./run-steps";
import { ANSWER_JOB_STATUSES, ANSWER_PARALLEL, FORM_PLAN_JOB_STATUSES, FORM_PLAN_PARALLEL, KILL_GRACE_MS, type RunKind, type RunOptions, type TailorProfile } from "./runner-config";
import { type CheckEmailSummary, type EmailSeeds, type EmailSnapshot } from "./runner-email";
import { type FindSummary } from "./runner-find";
import { sharedState } from "./shared-state";

export type RunState = "idle" | "queued" | "running" | "done" | "failed" | "cancelled";
export type ErrorWord = "timeout" | "budget" | "claude-error" | "reported-failure" | "no-result" | "could-not-start" | null;
export type Outcome = "ok" | "failed" | "unknown" | null;
/** Who started a run: the manager's own page, or the browser extension's panel (pair-gated, confirmed, capped; see ext-run.ts). */
export type RunVia = "manager" | "extension";

/** Everything the UI may show about a run. `tail` is masked display text; the other fields are structured. */
export interface RunStatus {
  state: RunState;
  kind: RunKind | null;
  job: string | null;
  started_at: string | null;
  exit_code: number | null;
  cost_usd: number | null;
  outcome: Outcome;
  error: ErrorWord;
  /** Draft files present in the job folder when the run ended (tailor only). */
  files: string[];
  tail: string[];
  /** The result of a finished check-email run: counts from the tracker, flags from a valid result line (runner-email.ts). Null for the other kind. */
  check_email: CheckEmailSummary | null;
  /** The result of a finished find-jobs run: counts from the run's candidate file, a flag and cleaned notes from a valid result line (runner-find.ts). Null for the other kinds. */
  find: FindSummary | null;
  /** find-jobs: which kind of run. Lets a page say scoring, not searching. */
  find_mode?: string | null;
  /** A scoring run the search started by itself: what that search found, which the scoring run's own summary would otherwise replace. */
  search?: { find: FindSummary | null; cost_usd: number | null } | null;
  /** Who started it; null while idle. */
  via: RunVia | null;
  /** One masked label per step of the run, newest last (run-steps.ts builds them from a fixed table, never from event text). Empty while idle. */
  steps: RunStep[];
  /** How many older steps the 200-step cap dropped: the "N earlier steps" marker. */
  steps_dropped: number;
  /** ISO time of the last line the run printed, the heartbeat; null before the first line. */
  last_event_at: string | null;
  /** 16 hex, new per run: the key of the runs map. Null while idle. */
  run_id: string | null;
  /** The run_id of the first run of its chain (a search, its scoring run, its link run); a run's own run_id otherwise. Null while idle. */
  entry_id: string | null;
  /** "<Company> · <Title>" for a tailor, check-email or link run; null otherwise. */
  target: string | null;
  /** The job a single-job link run looks an application page up for (its `job` is the find run's id). Absent for every other run. */
  link_job?: string;
  /** A queued entry that could not start when its turn came: the sentence a direct start would have been refused with. One of the manager's own sentences, never a run's text. */
  refusal?: string;
  /** A queued entry's place in the queue, from 1 (the queue arrives with Task 6). */
  queue_position?: number;
  /** An answer run's status, which only `startRun` hands back (to the answer service): the answer number it drafts. No list, poll or panel ever carries one. */
  answer?: number;
  /** A form-plan run's status, handed back the same way (to the form-plan service): the plan number it makes. No list, poll or panel ever carries one. */
  formPlan?: number;
  /** An apply run's start, handed back to its route: the run number. No list, poll or panel ever carries one. */
  apply?: number;
}

export interface Availability {
  available: boolean;
  reason: string | null;
  /** What to run by hand in a Claude Code session when the runner is unavailable. */
  hint: string | null;
}

export type StartResult = { ok: true; status: RunStatus } | { ok: false; code: 400 | 404 | 409 | 422; error: string };

export const IDLE: RunStatus = {
  state: "idle", kind: null, job: null, started_at: null, exit_code: null, cost_usd: null, outcome: null, error: null, files: [], tail: [], check_email: null, find: null, via: null, steps: [], steps_dropped: 0, last_event_at: null,
  run_id: null, entry_id: null, target: null,
};

/**
 * The most finished runs the manager keeps in memory (with their steps) until the panel's Dismiss or a restart: the batch picker's 20 jobs
 * plus the 3 that run at once, with room to spare, so a batch never loses a result before it is dismissed. Past it the oldest go first.
 */
export const MAX_FINISHED_RUNS = 30;

export interface ActiveRun {
  /** 16 hex, the key of `state.runs`; entryId is the first run of its chain (a search, its scoring run, its link run), else the same. */
  runId: string;
  entryId: string;
  /** "<Company> · <Title>" of the job the run is about (tailor, check-email, link); null otherwise. */
  target: string | null;
  /** The job of a single-job link run, from the moment it claims its place (the start rules compare it, the panel shows it); absent otherwise. */
  linkJob?: string;
  /** The scoring run an automatic search started: what that search found, which the scoring run's own summary would replace. */
  handoff: RunStatus["search"];
  /** True while the run is in the pid file (`active.pid`): from the reservation before the spawn until it ends. */
  listed: boolean;
  /** What the pid file says of this run once its child exists. */
  pidInfo: { pid: number; leaderStart: string | null } | null;
  startedAt: string | null;
  kind: RunKind;
  /** An answer run: the most characters its answer may have (from its request). Null for every other kind. */
  maxChars: number | null;
  /** The job id; for a find-jobs run, the run id (a valid JOB_REF), empty until `jf candidates new-run` has minted it. */
  job: string;
  via: RunVia;
  /** find-jobs: the mode (and for score, the target run). Empty for the other kinds. */
  options: RunOptions;
  child: ChildProcess | null;
  /** True once the child has closed: a cancel or a shutdown after that has no process left to signal. */
  exited: boolean;
  cancelled: boolean;
  timedOut: boolean;
  /** `allowed_next` of the job's status when the run started (check-email builds its `set-status` rules from it). */
  allowedNext: readonly string[];
  /** Tailor: the archetype folders and the master resume folder from `jf local-data` (never from the request). */
  profile: TailorProfile;
  /** Check-email: the Gmail search and the people it may involve, worked out before the run (`jf email-seeds --json`) and handed to the hook. */
  seeds: EmailSeeds | null;
  /** Check-email: the tracker as it was before the run, so the result counts what changed. */
  before: EmailSnapshot | null;
  /** Check-email: the run's counter file and nonce, so the finish can read the hook's draft count before the file is deleted. */
  counter: { nonce: string; file: string } | null;
  /** Find-jobs alerts: the Gmail query `jf gmail-query alerts` printed before the run, handed to the hook as JF_RUN_QUERY. */
  query: string | null;
  /** Find-jobs score: how many items of the target run carried scores when the run started (the summary counts what changed). */
  scoredBefore: number | null;
  /** Find-jobs links: how many results of the target run carried a suggested link when the run started. */
  suggestedBefore: number | null;
  /** The alerts search a chain run (its scoring run, its links run) belongs to, and the door that started that search: the links run takes its panel slot by it. Null for a run that is not a follow-on. */
  origin: { run: string; via: RunVia } | null;
  /** The run's log file name in the runs folder, once it is open: trimming never removes the log of an active run. */
  logName: string | null;
  /** The masked steps the stream has shown so far, and when its last line came (the heartbeat). */
  steps: StepLog;
  lastEventAt: string | null;
  /** Removes the run's scratch files and its counter file (check-email); safe to call twice. */
  cleanup: () => void;
  /** An apply run: what its last line said, in the words of `ApplyReason`, and who hears that the child has closed (runner-apply.ts). Absent for every other kind. */
  said?: ApplyReason | null;
  onEnd?: (status: RunStatus) => void;
}

/** The most tailor requests that may wait at once. */
export const MAX_QUEUE = 20;

/** What a caller hands over besides its request: how to give back what it reserved for a request that never ran (the panel's daily slot). */
export interface StartHooks {
  onDropped?: () => void;
  /** An answer start refused because its question is withheld whole: the caller keeps what it reserved (an instant free refusal would let a guess at the figure be tried without limit). */
  onWithheld?: () => void;
}

export interface QueueEntry { runId: string; cfg: LocalConfig; job: string; via: RunVia; target: string; hooks: StartHooks }

/**
 * The side lane. An answer run and a form-plan run share one mechanism: each has a request file that `jf` already minted (number `n`), places that run, a waiting list of its own
 * and a memory of its failures, and none of it is visible to the tracker write gate, the busy message, the run status, the panel's list or the tailor queue. Each kind has its
 * own number space (answer 1 and plan 1 of one job are two things), its own places and its own list: `LANES`.
 */
export type LaneKind = "answer" | "form-plan";
export const LANE_KINDS: readonly LaneKind[] = ["answer", "form-plan"];
export const isLaneKind = (kind: RunKind): kind is LaneKind => kind === "answer" || kind === "form-plan";

/** A request that waits for one of its lane's places: its request file is already minted (`n`), it holds no draft or plan yet. `maxChars` is an answer's length (null for a plan). */
export interface LaneEntry { kind: LaneKind; cfg: LocalConfig; job: string; n: number; via: RunVia; maxChars: number | null; hooks: StartHooks }
/** The most answer requests that may wait at once (beside the ANSWER_PARALLEL that run). */
export const MAX_ANSWER_QUEUE = 10;
/** The most form-plan requests that may wait at once (beside the FORM_PLAN_PARALLEL that run). */
export const MAX_FORM_PLAN_QUEUE = 5;
/** How many failed, cancelled or held runs of one lane are remembered (by job and number) until a restart; a clean run is not remembered: its files say what it did. */
export const MAX_LANE_HISTORY = 50;
/** What the runner knows of one answer: only a run that is waiting, running, failed, cancelled or held by the comp scan (the files decide for the rest; a held one has none left). */
export interface AnswerRunInfo { state: "queued" | "running" | "failed" | "cancelled" | "held"; error: ErrorWord; max_chars: number }
/** The same for one form plan: no length. */
export interface FormPlanRunInfo { state: "queued" | "running" | "failed" | "cancelled" | "held"; error: ErrorWord }
/** What a lane remembers of one run, in memory. */
export interface LaneInfo { state: AnswerRunInfo["state"]; error: ErrorWord; maxChars: number | null }

/** What differs between the lanes: how many run at once, how many wait, the statuses a job may be in, the number of a run's options and the sentence for a full lane. */
interface LaneSpec { parallel: number; maxQueue: number; statuses: readonly string[]; numberOf: (options: RunOptions) => number | undefined; full: string }
export const LANES: Readonly<Record<LaneKind, LaneSpec>> = {
  answer: {
    parallel: ANSWER_PARALLEL, maxQueue: MAX_ANSWER_QUEUE, statuses: ANSWER_JOB_STATUSES, numberOf: (options) => options.answer,
    full: `${ANSWER_PARALLEL} answers are being drafted and ${MAX_ANSWER_QUEUE} more are waiting; try again in a moment.`,
  },
  "form-plan": {
    parallel: FORM_PLAN_PARALLEL, maxQueue: MAX_FORM_PLAN_QUEUE, statuses: FORM_PLAN_JOB_STATUSES, numberOf: (options) => options.formPlan,
    full: `${FORM_PLAN_PARALLEL} form plans are being made and ${MAX_FORM_PLAN_QUEUE} more are waiting; try again in a moment.`,
  },
};

/** The state of one lane. */
interface Lane {
  /** Runs that have a child (or are starting one), by run_id. A lane run is in none of the maps of `RunnerState` below, so everything that asks "is a run active" never sees one. The pid file, the logs and shutdown do (`allRuns`). */
  runs: Map<string, ActiveRun>;
  /** Requests that wait for a place, first in, first out; held in memory only. */
  queue: LaneEntry[];
  /** Starts that hold a seat (a place or a place in the waiting list) but have not yet run or queued: the seat is taken before the first await. */
  pending: number;
  /** Waiting requests that left the list for a place and are being checked once more (branch, settings, the job's status) before they launch: each holds a place and a seat meanwhile. */
  launching: Set<LaneEntry>;
  /** Failed and cancelled runs, newest last, keyed `<job>#<n>`. */
  history: Map<string, LaneInfo>;
}
const newLane = (): Lane => ({ runs: new Map(), queue: [], pending: 0, launching: new Set(), history: new Map() });

/** Why an apply run is over, a fixed word each: what stopped it, or what its own last line said (the command file names those). */
export const APPLY_SAID = ["applicant", "closed", "other-job", "no-permission", "browser", "not-ready"] as const;
export type ApplyReason = "finished" | "stopped" | "stopped-waiting" | "hold-lost" | "tab-closed" | "pay-shown" | "pay-asked" | "page-changes" | "job-moved" | "timeout" | "limit" | "claude-error" | (typeof APPLY_SAID)[number];
/** The one apply run: from the press until the next press. `n` is null until `jf` has numbered it, `ended` true once nothing of its process group is left. */
export interface ApplySlot {
  cfg: LocalConfig; job: string; n: number | null; /** The hosts of the addresses it was given: the only ones a scanned page may be on. */ hosts: readonly string[]; run: ActiveRun; startedAt: string; reason: ApplyReason | null; ended: boolean;
  /** When the page was last known to be held, or the applicant was last known to be the one to act. */
  calmSince: number;
  stopping: Promise<void> | null;
  timer: ReturnType<typeof setInterval> | null;
}

export type BranchProbe = (root: string) => Promise<string | null>;

export interface RunnerState {
  /** A search that leaves unscored results starts the scoring run. Off in tests unless one asks for it. */
  autoScore: boolean;
  /** An alerts search whose chain ends with LinkedIn results that still need an application link starts the link lookup. Off in tests unless one asks for it. */
  autoLinks: boolean;
  /** Every run that is starting or running, by run_id, oldest first. A run claims its place before its first await, so two quick requests cannot both pass the start rule. */
  runs: Map<string, ActiveRun>;
  /** The status of every active run and of the newest finished ones, by run_id, in the order they were first shown (the order of `listRuns`). */
  statuses: Map<string, RunStatus>;
  /** The run_ids of the finished runs, newest last, at most MAX_FINISHED_RUNS; a dropped id leaves `statuses` too. */
  finished: string[];
  /** The pid file this server holds while any run is listed in it; null otherwise. */
  pidFile: string | null;
  /** Tailor requests that wait for a slot, first in, first out; held in memory only. Each one's status (state "queued") is in `statuses` under its entry's run_id. */
  queue: QueueEntry[];
  /** True while the head of the queue is being started: one entry at a time. */
  draining: boolean;
  /** The 2 second retry while the head of the queue is held back only by a tracker write. */
  retryTimer: ReturnType<typeof setTimeout> | null;
  /** Run ids of follow-ons announced but not started (the scoring run of a search, while its panel slot is awaited): a direct start waits for them. */
  pendingChains: Set<string>;
  /** The runner's own `jf index` after the tailor runs, one at a time. */
  indexChain: Promise<void>;
  /** A tailor run has ended since the last `jf index` of the runner's own: it runs when no run is active. */
  reindexDue: boolean;
  /** Tracker writes of the runner's own that have not finished (its `jf index` after the last run; a job made ready before it is queued): each also counts in `pendingWrites`, and `beginWrite` refuses while any is running. */
  ownWrites: number;
  /** Jobs being made ready before they are queued (posting text, the move): a second request for one of them is refused, not queued beside the first. */
  readying: Set<string>;
  /** `timeoutMs` null: each kind's own limit (`timeoutFor`); a test sets one number for every kind. */
  timings: { timeoutMs: number | null; graceMs: number };
  branchProbe: BranchProbe | null;
  claudeBin: string | null | undefined;
  hooked: boolean;
  /** Tracker writes (Approve documents, set-status, bind, record) that have started and not finished. */
  pendingWrites: number;
  /** Leftover Check email scratch files of every job are removed once per server start. */
  startCleaned: boolean;
  /** The extension polls /api/ext/jobs; its availability answers are kept for AVAILABILITY_TTL_MS (cachedAvailability). */
  availCache: Map<string, { at: number; result: Availability }>;
  /** Test seam for the cache's clock. */
  clock: (() => number) | null;
  /**
   * The side lanes (answer, form-plan). A lane run is in none of the maps above, so everything that asks "is a run active" (the tracker write gate, the busy message, the start rules, the
   * queue, the run status and list, Cancel, the search chain) never sees one. The pid file, the logs and shutdown do (`allRuns`).
   */
  lanes: Record<LaneKind, Lane>;
  /** The apply run (runner-apply.ts): its slot, and the run itself while its process is there. Seen by what a lane run is seen by. */
  apply: { slot: ApplySlot | null; runs: Map<string, ActiveRun> };
}

export const state = sharedState<RunnerState>("runner", () => ({
  autoScore: true, autoLinks: true, runs: new Map(), statuses: new Map(), finished: [], pidFile: null, queue: [], draining: false, retryTimer: null, pendingChains: new Set(), indexChain: Promise.resolve(), reindexDue: false, ownWrites: 0, readying: new Set(), timings: { timeoutMs: null, graceMs: KILL_GRACE_MS }, branchProbe: null, claudeBin: undefined, hooked: false, pendingWrites: 0, startCleaned: false, availCache: new Map(), clock: null,
  lanes: { answer: newLane(), "form-plan": newLane() }, apply: { slot: null, runs: new Map() },
}));

/** True while an apply run is starting, going or being stopped: for this job, or for any. */
export const applyActive = (job?: string): boolean => state.apply.slot !== null && !state.apply.slot.ended && (job === undefined || state.apply.slot.job === job);
export const APPLY_ACTIVE = "Claude is already filling an application; finish or stop that one first.";
/** Why this job's documents may not be made or approved now: the run uploads them. */
export const APPLY_HOLDS_DOCUMENTS = "Claude is filling this job's application; stop that run first.";

/** Every run that has a child (or is starting one): the main runs and the side lanes'. The pid file, the log trimming and shutdown look at all of them; nothing else does. */
export const allRuns = (): ActiveRun[] => [...state.runs.values(), ...LANE_KINDS.flatMap((kind) => [...state.lanes[kind].runs.values()]), ...state.apply.runs.values()];
/** A tailor run, or a link run (one job's application link): the kinds that go side by side. A link run writes only its own candidates folder and its own job's suggested link. */
export const sharesRunner = (run: Pick<ActiveRun, "kind" | "linkJob">): boolean => run.kind === "tailor" || run.linkJob !== undefined;
/** The tracked job a run is about: a link run's own `job` is its find run's id. */
export const trackedJob = (run: Pick<ActiveRun, "job" | "linkJob">): string => run.linkJob ?? run.job;
/** The map a run lives in. */
export const runsOf = (kind: RunKind): Map<string, ActiveRun> => (isLaneKind(kind) ? state.lanes[kind].runs : kind === "apply" ? state.apply.runs : state.runs);
/** A run beside the main ones: no status entry, no place in a list, no part in the queue. */
export const isSideKind = (kind: RunKind): boolean => isLaneKind(kind) || kind === "apply";
/** The number (answer, plan or apply run) a side run is for. */
export const laneNumber = (run: Pick<ActiveRun, "kind" | "options">): number | undefined => (isLaneKind(run.kind) ? LANES[run.kind].numberOf(run.options) : run.kind === "apply" ? run.options.apply : undefined);

export const newRunId = (): string => randomBytes(8).toString("hex");

export const runsDir = (cfg: LocalConfig): string => path.join(path.dirname(cfg.pairTokenFile), "runs");
export const runLogDir = runsDir;
/** An apply run's state file, written only by `jf apply-run` (jobfinder/applyrun.py `state_path`). */
export const applyStateFile = (cfg: LocalConfig, job: string, n: number): string => path.join(runsDir(cfg), `apply-${job}-${n}.json`);

/** Forget the kept answers: a run starting, finishing, being refused or cancelled changes what can start. */
export function forgetAvailability(): void {
  state.availCache = new Map();
}

export function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** Remember a run as finished and let the oldest finished run beyond MAX_FINISHED_RUNS go (its status too). */
export function recordFinished(runId: string): void {
  state.finished = [...state.finished.filter((id) => id !== runId), runId];
  while (state.finished.length > MAX_FINISHED_RUNS) {
    const dropped = state.finished.shift();
    if (dropped !== undefined) state.statuses.delete(dropped);
  }
}

/** What links a run to the one before it in a chain (a search, its scoring run) or to the queue entry it came from: set by the runner itself, never by a request. */
export interface RunChain { runId: string; entryId: string; handoff: RunStatus["search"]; origin?: { run: string; via: RunVia } }
