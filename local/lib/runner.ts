/**
 * The one place the local manager starts a headless `claude -p` run (Generate documents, Check email). A run edits the
 * owner's tracker, so it only starts when every containment precondition holds. The child leads its own process group
 * so that cancel, timeout and server shutdown reach the shell commands and helpers it started, not only `claude`.
 *
 * State lives on `globalThis` (see shared-state.ts): the page and each API route can be separate module copies, and
 * all of them must see one runner. A pid file in the runs directory outlives the process: if the server is killed
 * hard, the next start sees the old process group still alive and refuses to start a second run.
 * See docs/local/README.md, "Headless runs".
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { JOB_REF } from "./actions";
import { localConfig, type LocalConfig } from "./config";
import { getData } from "./data";
import { NO_SEEDS_MESSAGE } from "./documents-copy";
import { BRANCH_FIRST, isUnsafeBranch } from "./git-status";
import { childEnv, maskOutput, runJf, safeStderr } from "./jf";
import {
  ANSWER_JOB_STATUSES, ANSWER_PARALLEL, DOCTOR_QUERY, EXTENSION_TAILOR_STATUSES, FIND_CRITERIA_FILE, FIND_LINK_STATUSES, FIND_RUN_ID, KILL_GRACE_MS, KINDS, RUN_KINDS, TAILOR_DRAFT_FILES, budgetFor, buildArgv, checkLocalSettings, checkRunnerSettings,
  checkRunnerAnswerHooks, checkRunnerDoctorHooks, checkRunnerEmailHooks, checkRunnerFindHooks, checkSettings, commandPath, emailStatusTargets, findNeedsCriteria, maxTurnsFor, repoPathProblem, runnerFindGuardPath, runnerHookPath, runnerSettingsPath,
  settingsPath, timeoutFor, DEFAULT_TAILOR_PROFILE, TAILOR_PARALLEL, type RunKind, type RunOptions, type TailorProfile,
} from "./runner-config";
import { appendSteps, createStepper, isResultEvent, type RunStep, type StepLog } from "./run-steps";
import { createLineReader } from "./run-stream";
import { newDoctorRunId, parseDoctorResult, writeDoctorLast, type DoctorGmail } from "./runner-doctor";
import {
  cleanAllEmailScratch, cleanEmailScratch, createCounterFile, newRunNonce, parseEmailResult, parseEmailSeeds, readDraftsCreated, removeCounterFile, removeCounterFiles, snapshotEmail, summariseEmail,
  type CheckEmailSummary, type EmailSeeds, type EmailSnapshot,
} from "./runner-email";
import { cleanFindScratch, countLinkable, countUnscored, parseFindResult, summariseFind, type FindSummary } from "./runner-find";
import { closeFindRun, findRequest, handOverLinks, jfVia, prepareFind, type StartOptions } from "./runner-find-start";
import { groupAlive, insideTempDir, isExecutable, makeStartCache, processAlive, processStart, realpathOrNull, removeFile, sameProcess } from "./runner-process";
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
  /** A queued entry's place in the queue, from 1 (the queue arrives with Task 6). */
  queue_position?: number;
  /** An answer run's status, which only `startRun` hands back (to the answer service): the answer number it drafts. No list, poll or panel ever carries one. */
  answer?: number;
}

export interface Availability {
  available: boolean;
  reason: string | null;
  /** What to run by hand in a Claude Code session when the runner is unavailable. */
  hint: string | null;
}

export type StartResult = { ok: true; status: RunStatus } | { ok: false; code: 400 | 404 | 409 | 422; error: string };

const IDLE: RunStatus = {
  state: "idle", kind: null, job: null, started_at: null, exit_code: null, cost_usd: null, outcome: null, error: null, files: [], tail: [], check_email: null, find: null, via: null, steps: [], steps_dropped: 0, last_event_at: null,
  run_id: null, entry_id: null, target: null,
};
/**
 * The most finished runs the manager keeps in memory (with their steps) until the panel's Dismiss or a restart: the batch picker's 20 jobs
 * plus the 3 that run at once, with room to spare, so a batch never loses a result before it is dismissed. Past it the oldest go first.
 */
export const MAX_FINISHED_RUNS = 30;
const DRAFT_FILES = TAILOR_DRAFT_FILES;
const KEEP_LOGS = 10;
/** The Doctor's logs are kept apart from the others' ten: a daily check must not push the logs of a tailor or find run out. */
const KEEP_DOCTOR_LOGS = 2;
/** The answer runs' logs are kept apart too (up to twenty runs a day). */
const KEEP_ANSWER_LOGS = 10;
/** What is kept of a child's stderr: the last bytes, written to the log when the run ends. */
const STDERR_TAIL_BYTES = 4096;
const TAIL_LINES = 6;
const BRANCH_TIMEOUT_MS = 5_000;
const PID_FILE = "active.pid";
const HAND_RUN = "Or run it by hand in a Claude Code session in this repository: ";
const STRIPPED_ENV = /^(CLAUDECODE|CLAUDE_CODE_.*)$/;
const WRITE_PENDING = "A change is still being saved; try again in a moment.";
// A process id can be reused after the run ended, so the text asks for a look before any signal is sent. The pid file also records
// the process start time, so a reused id is usually recognised without help; when it is not, this is the way out.
const EARLIER_RUN = (pid: number): string =>
  `A Claude run from an earlier session may still be running (process ${pid}). Check \`ps -p ${pid}\` first; if it is a claude process, stop it. `
  + `If it is not a claude process, or is gone, delete ${PID_FILE} in the runs folder and try again.`;

interface ActiveRun {
  /** 16 hex, the key of `state.runs`; entryId is the first run of its chain (a search, its scoring run, its link run), else the same. */
  runId: string;
  entryId: string;
  /** "<Company> · <Title>" of the job the run is about (tailor, check-email, link); null otherwise. */
  target: string | null;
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
}

/** The most tailor requests that may wait at once. */
export const MAX_QUEUE = 20;
/** How long a queue head held back only by a tracker write waits before it looks again (a write that ends drains the queue at once). */
const QUEUE_RETRY_MS = 2_000;
/** What a caller hands over besides its request: how to give back what it reserved for a request that never ran (the panel's daily slot). */
export interface StartHooks {
  onDropped?: () => void;
  /** An answer start refused because its question is withheld whole: the caller keeps what it reserved (an instant free refusal would let a guess at the figure be tried without limit). */
  onWithheld?: () => void;
}
/** What `jf answer-request` says (jobfinder/answers.py `QUESTION_WITHHELD`; a drift test compares) when the question holds the comp figure, a bank literal or a grievance term. */
export const JF_QUESTION_WITHHELD = "the question holds text that may not be sent to a drafting run";
const JF_ERROR_EXIT = 2; // `jf` exit code for an error (AGENTS.md Tooling); the withheld refusal is one
interface QueueEntry { runId: string; cfg: LocalConfig; job: string; via: RunVia; target: string; hooks: StartHooks }

/** An answer request that waits for one of the ANSWER_PARALLEL places: its request file is already minted (`n`), it holds no draft yet. */
interface AnswerEntry { cfg: LocalConfig; job: string; n: number; via: RunVia; maxChars: number; hooks: StartHooks }
/** The most answer requests that may wait at once (beside the ANSWER_PARALLEL that run). */
export const MAX_ANSWER_QUEUE = 10;
/** How many failed or cancelled answer runs are remembered (by job and number) until a restart; a clean run is not remembered: its files say what it did. */
const MAX_ANSWER_HISTORY = 50;
/** What the runner knows of one answer: only a run that is waiting, running, failed or cancelled (the files decide for the rest). */
export interface AnswerRunInfo { state: "queued" | "running" | "failed" | "cancelled"; error: ErrorWord; max_chars: number }

type BranchProbe = (root: string) => Promise<string | null>;

interface RunnerState {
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
  /** `jf index` runs the runner started that have not finished: each also counts in `pendingWrites`, and `beginWrite` refuses while any is running. */
  reindexing: number;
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
   * The answer lane. An answer run is in none of the maps above, so everything that asks "is a run active" (the tracker write gate, the busy message, the start rules, the
   * queue, the run status and list, Cancel, the search chain) never sees one. The pid file, the logs and shutdown do (`allRuns`).
   */
  answerRuns: Map<string, ActiveRun>;
  /** Answer requests that wait for a place, first in, first out; held in memory only. */
  answerQueue: AnswerEntry[];
  /** Answer starts that hold a seat (a place or a place in the waiting list) but have not yet run or queued: the seat is taken before the first await. */
  answerPending: number;
  /** Waiting answer requests that left the list for a place and are being checked once more (branch, settings, the job's status) before they launch: each holds a place and a seat meanwhile. */
  answerLaunching: Set<AnswerEntry>;
  /** Failed and cancelled answer runs, newest last, keyed `<job>#<n>`. */
  answerHistory: Map<string, AnswerRunInfo>;
}

const state = sharedState<RunnerState>("runner", () => ({
  autoScore: true, autoLinks: true, runs: new Map(), statuses: new Map(), finished: [], pidFile: null, queue: [], draining: false, retryTimer: null, pendingChains: new Set(), indexChain: Promise.resolve(), reindexDue: false, reindexing: 0, timings: { timeoutMs: null, graceMs: KILL_GRACE_MS }, branchProbe: null, claudeBin: undefined, hooked: false, pendingWrites: 0, startCleaned: false, availCache: new Map(), clock: null,
  answerRuns: new Map(), answerQueue: [], answerPending: 0, answerLaunching: new Set(), answerHistory: new Map(),
}));

/** Every run that has a child (or is starting one): the main runs and the answer lane's. The pid file, the log trimming and shutdown look at all of them; nothing else does. */
const allRuns = (): ActiveRun[] => [...state.runs.values(), ...state.answerRuns.values()];
/** The map a run lives in. */
const runsOf = (kind: RunKind): Map<string, ActiveRun> => (kind === "answer" ? state.answerRuns : state.runs);

const newRunId = (): string => randomBytes(8).toString("hex");

const gitBranch: BranchProbe = (root) =>
  new Promise((resolve) => {
    const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" };
    execFile("git", ["-C", root, "symbolic-ref", "--quiet", "--short", "HEAD"], { timeout: BRANCH_TIMEOUT_MS, env: env as NodeJS.ProcessEnv, encoding: "utf8" },
      (error: Error | null, stdout: string) => resolve(error ? null : stdout.trim() || null));
  });

/** Test seams. */
export function setRunnerTestHooks(hooks: { branch?: BranchProbe | null; timings?: Partial<RunnerState["timings"]> | null; clock?: (() => number) | null; autoScore?: boolean; autoLinks?: boolean } = {}): void {
  if (hooks.autoScore !== undefined) state.autoScore = hooks.autoScore;
  if (hooks.autoLinks !== undefined) state.autoLinks = hooks.autoLinks;
  if (hooks.branch !== undefined) state.branchProbe = hooks.branch;
  if (hooks.clock !== undefined) state.clock = hooks.clock;
  if (hooks.timings !== undefined) state.timings = { timeoutMs: null, graceMs: KILL_GRACE_MS, ...(hooks.timings ?? {}) };
}

export function resetRunnerForTests(): void {
  for (const run of allRuns()) if (run.child) signalGroup(run.child, "SIGKILL");
  if (state.pidFile) removeFile(state.pidFile);
  state.pidFile = null;
  dropQueue();
  dropAnswerQueue();
  state.answerRuns = new Map();
  state.answerHistory = new Map();
  state.answerPending = 0;
  state.draining = false;
  state.indexChain = Promise.resolve();
  state.pendingChains = new Set();
  state.reindexDue = false;
  state.reindexing = 0;
  state.runs = new Map();
  state.statuses = new Map();
  state.finished = [];
  state.claudeBin = undefined;
  state.pendingWrites = 0;
  state.startCleaned = false;
  state.availCache = new Map();
  setRunnerTestHooks({ branch: null, timings: null, clock: null, autoScore: false, autoLinks: false }); // a test of scoring or the link lookup after a search turns it on
}

/**
 * Absolute path of `claude`, resolved once found (a miss is not cached). Relative PATH entries are skipped (they would resolve against the
 * repository, which a run can write to). `JF_CLAUDE_BIN` is honoured only when NODE_ENV is "test" and the file is inside
 * the temp directory, so a stray `NODE_ENV=test` in the owner's shell cannot swap the binary in production.
 */
export function resolveClaude(env: NodeJS.ProcessEnv = process.env): string | null {
  if (state.claudeBin) return state.claudeBin; // only a hit is cached: a miss looks again, so installing claude needs no restart
  const override = env.NODE_ENV === "test" ? env.JF_CLAUDE_BIN : undefined;
  if (override) {
    state.claudeBin = path.isAbsolute(override) && isExecutable(override) && insideTempDir(override) ? path.resolve(override) : null;
    return state.claudeBin;
  }
  const found = (env.PATH ?? "").split(path.delimiter).filter((dir) => dir !== "" && path.isAbsolute(dir)).map((dir) => path.join(dir, "claude")).find(isExecutable);
  state.claudeBin = found === undefined ? null : path.resolve(found);
  return state.claudeBin;
}

/** How long `claude --version` may take before the Doctor gives up on it. */
const VERSION_TIMEOUT_MS = 5_000;

/**
 * The first line `claude --version` prints, or null when it does not run, fails or prints nothing. Only PATH, HOME and LANG reach the child;
 * `bin` is the resolved absolute path from `resolveClaude`, never something a request chose.
 */
export function claudeVersion(bin: string): Promise<string | null> {
  const env: Record<string, string> = {};
  for (const name of ["PATH", "HOME", "LANG"]) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return new Promise((resolve) => {
    execFile(bin, ["--version"], { timeout: VERSION_TIMEOUT_MS, maxBuffer: 64 * 1024, env: env as NodeJS.ProcessEnv, encoding: "utf8" }, (error, stdout) => {
      const first = error ? "" : (stdout.split(/\r?\n/).find((line) => line.trim() !== "") ?? "").trim();
      resolve(first === "" ? null : first.slice(0, 200));
    });
  });
}

const runsDir = (cfg: LocalConfig): string => path.join(path.dirname(cfg.pairTokenFile), "runs");
export const runLogDir = runsDir;

interface PidRecord { pid?: unknown; pgid?: unknown; server_pid?: unknown; server_start?: unknown; leader_start?: unknown; runs?: unknown }
interface PidEntry { pid?: unknown; pgid?: unknown; leader_start?: unknown }

const isProcessId = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 1;

/**
 * The file of a server that runs several children at once: `{ server_pid, server_start, runs: [{ run_id, kind, job, started_at, pid, pgid, leader_start }] }`.
 * A run listed with no `pid` yet is a reservation made just before its spawn. The earlier run is the first listed group that is alive with its recorded
 * start time, else the server itself while it holds a reservation (or lists no run yet) and is alive with its recorded start time.
 */
function earlierListedRun(recorded: PidRecord, runs: unknown[]): number | null {
  const serverPid = recorded.server_pid;
  if (isProcessId(serverPid) && serverPid === process.pid && sameProcess(serverPid, recorded.server_start)) return null; // this server's own file: state.runs covers it
  for (const entry of runs as Array<PidEntry | null>) {
    if (entry && isProcessId(entry.pgid) && groupAlive(entry.pgid) && sameProcess(entry.pgid, entry.leader_start)) return entry.pgid;
  }
  const reserved = runs.length === 0 || runs.some((entry) => (entry as PidEntry | null)?.pid == null);
  return reserved && isProcessId(serverPid) && processAlive(serverPid) && sameProcess(serverPid, recorded.server_start) ? serverPid : null;
}

/**
 * The id of an earlier run that may still be going, or null. Shapes of file that count: the current one (see `earlierListedRun`) and the older
 * single-run one, which is either a started run (its child's process group is alive and its leader has the recorded start time) or a
 * reservation another live server made just before it spawns.
 */
function earlierRun(cfg: LocalConfig): number | null {
  try {
    const recorded = JSON.parse(readFileSync(path.join(runsDir(cfg), PID_FILE), "utf8")) as PidRecord;
    if (Array.isArray(recorded.runs)) return earlierListedRun(recorded, recorded.runs);
    const { pid, pgid, server_pid: serverPid } = recorded;
    if (pid === null && isProcessId(serverPid)) {
      if (serverPid === process.pid) return null; // this server's own reservation: state.runs covers it
      return processAlive(serverPid) && sameProcess(serverPid, recorded.server_start) ? serverPid : null;
    }
    if (typeof pid !== "number" || !isProcessId(pgid)) return null;
    if (allRuns().some((run) => run.child?.pid === pid)) return null; // this server's own run
    if (!groupAlive(pgid)) return null;
    return sameProcess(pgid, recorded.leader_start) ? pgid : null;
  } catch {
    return null; // no file, or one that is not ours to read
  }
}

/** Once per server start, when no run of an earlier server may be writing: remove every job's leftover Check email scratch files (a killed run leaves mail text behind). */
function cleanScratchAtStart(cfg: LocalConfig): void {
  if (state.startCleaned || state.runs.size > 0) return;
  if (earlierRun(cfg) !== null) return; // an earlier server's run may still be using them: try again at the next look
  state.startCleaned = true;
  try {
    cleanAllEmailScratch(cfg.root);
  } catch {
    // an unreadable tracker folder is reported by `jf validate`, not here
  }
}

/**
 * The real path of the repository when the workspace (JF_ROOT) is that same folder, else null. A run edits the tracker in the checkout it is
 * started from, so any other layout is refused; the Doctor's `workspace-is-repo` check reads the same rule.
 */
export function workspaceRepoReal(cfg: LocalConfig): string | null {
  const repoReal = realpathOrNull(cfg.repo);
  return repoReal !== null && repoReal === realpathOrNull(cfg.root) ? repoReal : null;
}

export async function availability(kind: RunKind, cfg: LocalConfig, job?: string, options: RunOptions = {}): Promise<Availability> {
  cleanScratchAtStart(cfg);
  const hand = HAND_RUN + KINDS[kind].handCommand(job ?? "<job>");
  const no = (reason: string, hint: string | null = hand): Availability => ({ available: false, reason, hint });
  if (resolveClaude() === null) return no("Claude Code (`claude`) was not found on this machine.");
  if (!isFile(commandPath(cfg.repo, kind))) return no(`This workspace has no .claude/commands/${KINDS[kind].command}.md, so Claude has no instructions for it.`);
  if (findNeedsCriteria(options.mode) && !isFile(path.join(cfg.repo, FIND_CRITERIA_FILE))) {
    return no(`This workspace has no ${FIND_CRITERIA_FILE}, which a search judges by; run \`uv run jf criteria render\` first.`, null);
  }
  const settings = checkSettings(settingsPath(cfg.repo));
  if (!settings.ok) return no(`Safety settings check failed: ${settings.reason}.`, null);
  const runnerSettings = checkRunnerSettings(runnerSettingsPath(cfg.repo));
  if (!runnerSettings.ok) return no(`Safety settings check failed: ${runnerSettings.reason}.`, null);
  // A find run needs the file hooks (Read, Write, Edit) in every mode, and the web hooks (WebFetch, WebSearch) where it has the web: they hold it to its mode's exact files and to plain public pages.
  // A doctor run needs the Read hook, which holds its one file call to its command file.
  // A check-email run needs the Write and Edit hooks, which hold its writes to its thirteen scratch files.
  // An answer run needs the Read, Write and Edit hooks, which hold it to its nine files and its two drafts.
  const kindHooks = kind === "find-jobs" ? checkRunnerFindHooks(runnerSettingsPath(cfg.repo), options.mode) : kind === "doctor" ? checkRunnerDoctorHooks(runnerSettingsPath(cfg.repo))
    : kind === "check-email" ? checkRunnerEmailHooks(runnerSettingsPath(cfg.repo)) : kind === "answer" ? checkRunnerAnswerHooks(runnerSettingsPath(cfg.repo)) : runnerSettings;
  if (!kindHooks.ok) return no(`Safety settings check failed: ${kindHooks.reason}.`, null);
  if (!isFile(runnerHookPath(cfg.repo))) return no("Safety settings check failed: the shell allow-list hook script (scripts/hooks/runner_bash_guard.py) is missing.", null);
  if (!isFile(runnerFindGuardPath(cfg.repo))) return no("Safety settings check failed: the find-jobs rules the shell allow-list hook loads (scripts/hooks/runner_find_guard.py) are missing.", null);
  if (!isFile(path.join(cfg.repo, "jobfinder", "employer.py"))) return no("Safety settings check failed: the current-employer rule the shell allow-list hook loads (jobfinder/employer.py) is missing.", null);
  if (!isFile(path.join(cfg.repo, "jobfinder", "platforms.py"))) return no("Safety settings check failed: the host lists the shell allow-list hook loads (jobfinder/platforms.py) are missing.", null);
  if (!isFile(path.join(cfg.repo, "jobfinder", "archetypes.py"))) return no("Safety settings check failed: the archetype rule the shell allow-list hook loads (jobfinder/archetypes.py) is missing.", null);
  const local = checkLocalSettings(cfg.repo);
  if (!local.ok) return no(`Safety settings check failed: ${local.reason}.`, null);
  const repoReal = workspaceRepoReal(cfg);
  if (repoReal === null) {
    return no("Claude only runs when the workspace and the repository are the same folder (JF_ROOT is somewhere else).", null);
  }
  const pathProblem = repoPathProblem(repoReal);
  if (pathProblem) return no(`${pathProblem[0].toUpperCase()}${pathProblem.slice(1)}.`, null);
  const earlier = earlierRun(cfg);
  if (earlier !== null) {
    return no(EARLIER_RUN(earlier), null);
  }
  const branch = await (state.branchProbe ?? gitBranch)(cfg.root);
  if (branch === null || isUnsafeBranch(branch)) return no(`Claude will not edit the tracker on ${branch ?? "a detached HEAD or outside a git checkout"}: ${BRANCH_FIRST}.`, null);
  return { available: true, reason: null, hint: null };
}

/** How long the extension's polls reuse one availability answer (each look runs `ps`, `git` and file checks). */
export const AVAILABILITY_TTL_MS = 10_000;

/** Forget the kept answers: a run starting, finishing, being refused or cancelled changes what can start. */
function forgetAvailability(): void {
  state.availCache = new Map();
}

/**
 * `availability` for a poller (the extension's jobs poll): the answer for a kind and job is kept for AVAILABILITY_TTL_MS and
 * forgotten when a run starts or ends. A decision to start a run never uses it (startRun looks fresh).
 */
export async function cachedAvailability(kind: RunKind, cfg: LocalConfig, job?: string, options: RunOptions = {}): Promise<Availability> {
  const key = `${kind}|${job ?? ""}|${options.mode ?? ""}|${cfg.repo}|${cfg.root}`;
  const now = (state.clock ?? Date.now)();
  const hit = state.availCache.get(key);
  if (hit && now - hit.at >= 0 && now - hit.at < AVAILABILITY_TTL_MS) return hit.result;
  const result = await availability(kind, cfg, job, options);
  state.availCache.set(key, { at: now, result });
  return result;
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** Kinds whose last lines are never shown: they can quote an email, a posting or a question, and every job page carries this payload. */
const TAIL_HIDDEN: readonly RunKind[] = ["check-email", "find-jobs", "doctor", "answer"];
/** The status for the browser. A check-email, find-jobs, doctor or answer run never shows its last lines. */
export const publicStatus = (status: RunStatus): RunStatus => (status.kind !== null && TAIL_HIDDEN.includes(status.kind) && status.tail.length > 0 ? { ...status, tail: [] } : status);

/** A queued entry's status: waiting, with its place in the queue (from 1). */
const queuedStatus = (entry: QueueEntry, position: number): RunStatus => ({
  ...IDLE, state: "queued", kind: "tailor", job: entry.job, via: entry.via, run_id: entry.runId, entry_id: entry.runId, target: entry.target, queue_position: position,
});

/**
 * The statuses of the runs that are running, newest first, then the queued ones in queue order. A finished run is not here; a placeholder the
 * runner shows between a search and its scoring run, or for a queue head that is being started, is (it is running, with no ActiveRun yet).
 */
function activeStatuses(): RunStatus[] {
  const done = new Set(state.finished);
  const running = [...state.statuses.entries()].filter(([id, status]) => !done.has(id) && status.state === "running").map(([, status]) => status).reverse();
  return [...running, ...state.queue.map((entry, index) => queuedStatus(entry, index + 1))];
}

/** The finished runs the manager still holds, newest first. */
const finishedStatuses = (): RunStatus[] =>
  [...state.finished].reverse().map((id) => state.statuses.get(id)).filter((status): status is RunStatus => status !== undefined);

/**
 * One run's status. With a job: that job's active run, else its newest finished run, else idle. Without one: the newest active run, else the
 * newest finished run, else idle. A check-email, find-jobs or doctor run never shows its last lines (`publicStatus`).
 */
export function getRunStatus(job?: string): RunStatus {
  const matches = (status: RunStatus): boolean => job === undefined || status.job === job;
  return publicStatus(activeStatuses().find(matches) ?? finishedStatuses().find(matches) ?? IDLE);
}

/**
 * The one run the browser extension sees (its routes take no job): the newest active or queued run that the extension started, else the
 * runner's own answer (the newest active run, else the newest finished). The extension is unchanged and still gets one run.
 */
export const extensionRunStatus = (): RunStatus => publicStatus(activeStatuses().find((status) => status.via === "extension") ?? getRunStatus());

/** Every run the manager shows: the active ones first (newest first), then the finished ones (newest first), each as the browser may see it. */
export const listRuns = (): RunStatus[] => [...activeStatuses(), ...finishedStatuses()].map(publicStatus);

/** Remember a run as finished and let the oldest finished run beyond MAX_FINISHED_RUNS go (its status too). */
function recordFinished(runId: string): void {
  state.finished = [...state.finished.filter((id) => id !== runId), runId];
  while (state.finished.length > MAX_FINISHED_RUNS) {
    const dropped = state.finished.shift();
    if (dropped !== undefined) state.statuses.delete(dropped);
  }
}

/** The panel's Dismiss: forget one finished run. An active, queued or unknown run is left alone (false); a run is dismissed once. */
export function dismissRun(runId: string): boolean {
  if (!state.finished.includes(runId)) return false;
  state.finished = state.finished.filter((id) => id !== runId);
  state.statuses.delete(runId);
  return true;
}

const describeRun = (run: Pick<ActiveRun, "kind" | "job">): string => (run.kind === "find-jobs" ? "a job search" : run.kind === "doctor" ? "the Doctor check" : run.job);
const workingOn = (run: Pick<ActiveRun, "kind" | "job">): string => `Claude is working on ${describeRun(run)}; wait or cancel.`;

/** The run that holds the others back, a doctor run last: the one whose name the 409 carries. */
function blockingRun(): ActiveRun | undefined {
  const runs = [...state.runs.values()];
  return runs.find((run) => run.kind !== "doctor") ?? runs[0];
}

/** Set while a run is starting or running: the tracker-writing routes answer 409 with this text (it names one run). */
export function busyMessage(): string | null {
  const run = blockingRun();
  return run ? workingOn(run) : null;
}

/**
 * What the daily Doctor check waits on: whether a run is active (or starting) and whether a tracker write (Approve documents, set-status, bind,
 * record) has started and not finished. `startRun` refuses in both cases; the schedule looks first, so it does not ask for a run it knows is refused.
 */
export const runnerLoad = (): { runActive: boolean; writePending: boolean } => ({ runActive: state.runs.size > 0, writePending: state.pendingWrites > 0 });

/** A run recorded by an earlier server process that is still alive blocks tracker writes too: it may be writing. */
function earlierRunMessage(): string | null {
  let pgid: number | null;
  try {
    pgid = earlierRun(localConfig());
  } catch {
    return null; // not configured here: nothing to look for
  }
  return pgid === null ? null : EARLIER_RUN(pgid);
}

export type WriteGate = { ok: true; end: () => void } | { ok: false; message: string };

/**
 * Take the tracker-write side of the lock. It fails while a run is active (a doctor run excepted: it writes no tracker file), and while it is
 * held a run cannot start, so a write and a run never overlap. Checking and taking are one synchronous step, so two requests cannot both pass.
 * Writes do not block each other (they queue behind one another elsewhere).
 */
export function beginWrite(): WriteGate {
  // A doctor run writes nothing under the tracker (one Gmail search, one result file in the runs folder), so it does not hold a write back. Every other kind does.
  const working = [...state.runs.values()].find((run) => run.kind !== "doctor");
  const busy = (working ? workingOn(working) : null) ?? (state.reindexing > 0 ? REINDEXING : null) ?? earlierRunMessage();
  if (busy) return { ok: false, message: busy };
  state.pendingWrites += 1;
  let ended = false;
  return {
    ok: true,
    end: () => {
      if (ended) return;
      ended = true;
      state.pendingWrites -= 1;
      if (state.pendingWrites === 0) drainQueue(); // a queue head the write held back may start now
    },
  };
}

/** Run a tracker write under the gate; `busy` builds the 409 answer. */
export async function withWriteGate<T>(work: () => Promise<T>, busy: (message: string) => T): Promise<T> {
  const gate = beginWrite();
  if (!gate.ok) return busy(gate.message);
  try {
    return await work();
  } finally {
    gate.end();
  }
}

/** The child's environment: `jf`'s, plus the run kind and job that the Bash hook (runner_bash_guard.py) reads. */
function runEnv(cfg: LocalConfig, run: ActiveRun, counter: { nonce: string; file: string } | null): Record<string, string> {
  const env = childEnv(cfg.root);
  for (const name of Object.keys(env)) if (STRIPPED_ENV.test(name)) delete env[name];
  // claude looks up its macOS keychain login by USER; without it every run ends "Not logged in" at no cost.
  if (process.env.USER !== undefined) env.USER = process.env.USER;
  const { seeds } = run;
  const email: Record<string, string> = run.kind === "check-email" && seeds && counter
    ? {
      JF_RUN_STATUS_TARGETS: emailStatusTargets(run.allowedNext).join(","),
      JF_RUN_SEED_DOMAINS: seeds.domains.join(","), JF_RUN_SEED_ADDRESSES: seeds.addresses.join(","), JF_RUN_SEED_RELAYS: seeds.relays.join(","),
      JF_RUN_QUERY: seeds.query, JF_RUN_COMPANY: seeds.company, JF_RUN_NONCE: counter.nonce, JF_RUN_COUNTER_FILE: counter.file,
    }
    : {};
  // find-jobs: the mode the hook gates commands and files by, for alerts the exact query the hook compares the model's Gmail search with, and for score the run whose candidates.json the run may read.
  const mode = run.kind === "find-jobs" ? run.options.mode : undefined;
  const find: Record<string, string> = mode
    ? { JF_RUN_MODE: mode, ...(mode === "alerts" && run.query ? { JF_RUN_QUERY: run.query } : {}), ...(mode === "score" && run.options.target ? { JF_RUN_TARGET: run.options.target } : {}) }
    : {};
  // doctor: the one Gmail query the hook compares the model's search with (it also checks this value itself).
  const doctor: Record<string, string> = run.kind === "doctor" ? { JF_RUN_QUERY: DOCTOR_QUERY } : {};
  // answer: which answer of the job this run drafts; the hook allows only that number's files and command. The question is in the request file, never here.
  const answer: Record<string, string> = run.kind === "answer" && run.options.answer !== undefined ? { JF_RUN_ANSWER: String(run.options.answer) } : {};
  return { ...env, JF_RUN_KIND: run.kind, JF_RUN_JOB: run.job, ...email, ...find, ...doctor, ...answer };
}

/**
 * Remove the oldest of these log files (by modification time, then name) until at most `keep` are left. A log of an active run is never
 * removed (it keeps its creation time while it runs, since it is written at the start and the end only) and counts toward `keep`.
 */
function trimLogs(dir: string, names: readonly string[], keep: number, active: ReadonlySet<string>): void {
  const logs = names
    .filter((name) => !active.has(name))
    .map((name) => ({ name, at: statSync(path.join(dir, name)).mtimeMs }))
    .sort((a, b) => a.at - b.at || a.name.localeCompare(b.name));
  const room = Math.max(0, keep - names.filter((name) => active.has(name)).length);
  for (const old of logs.slice(0, Math.max(0, logs.length - room))) removeFile(path.join(dir, old.name));
}

/**
 * Make the runs folder and trim its logs before the new one is made: the newest 10 of the tailor, check-email and find-jobs logs, and apart from them
 * the newest 2 of the Doctor's (a daily check would otherwise push the logs of real work out). The log about to be made counts in its own group.
 * The logs of runs that are active now are never trimmed.
 */
function prepareLogDir(cfg: LocalConfig, kind: RunKind): string {
  const dir = runsDir(cfg);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700); // mkdir's mode is subject to the umask and ignored for an existing directory
  const all = readdirSync(dir).filter((n) => /^(tailor|check-email|find-jobs|doctor|answer)-.+\.log$/.test(n));
  const active = new Set(allRuns().map((run) => run.logName).filter((name): name is string => name !== null));
  const own = (name: string): boolean => name.startsWith("doctor-") || name.startsWith("answer-");
  const doctor = kind === "doctor";
  const answer = kind === "answer";
  trimLogs(dir, all.filter((n) => !own(n)), doctor || answer ? KEEP_LOGS : KEEP_LOGS - 1, active);
  trimLogs(dir, all.filter((n) => n.startsWith("doctor-")), doctor ? KEEP_DOCTOR_LOGS - 1 : KEEP_DOCTOR_LOGS, active);
  trimLogs(dir, all.filter((n) => n.startsWith("answer-")), answer ? KEEP_ANSWER_LOGS - 1 : KEEP_ANSWER_LOGS, active); // twenty a day must not push a tailor or find log out of the ten
  return dir;
}

/** An answer run's log name carries its number: two runs of one job may start in the same millisecond. */
function openLog(cfg: LocalConfig, kind: RunKind, job: string, via: RunVia, answer?: number): { fd: number; name: string } {
  const dir = prepareLogDir(cfg, kind);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const name = kind === "answer" && answer !== undefined ? `${kind}-${job}-${answer}-${stamp}.log` : `${kind}-${job}-${stamp}.log`;
  const file = path.join(dir, name);
  const fd = openSync(file, "wx", 0o600);
  chmodSync(file, 0o600);
  writeSync(fd, `# via: ${via}\n`); // the log header: which door started the run
  return { fd, name };
}

interface ClaudeResult { cost: number | null; isError: boolean; subtype: string; text: string }

/** The final `result` event of the stream (null when the run ended without one): cost, error flag, subtype and the model's final text. */
function parseResultEvent(event: Record<string, unknown> | null): ClaudeResult {
  if (event === null) return { cost: null, isError: false, subtype: "", text: "" };
  const cost = typeof event.total_cost_usd === "number" ? event.total_cost_usd : typeof event.cost_usd === "number" ? event.cost_usd : null;
  return { cost, isError: event.is_error === true, subtype: typeof event.subtype === "string" ? event.subtype : "", text: typeof event.result === "string" ? event.result : "" };
}

function resultMarker(text: string, word = "TAILOR_RESULT"): Outcome {
  const marks = [...text.matchAll(new RegExp(`^${word}: (ok|failed)\\b`, "gm"))];
  const last = marks.at(-1)?.[1];
  return last === "ok" ? "ok" : last === "failed" ? "failed" : "unknown";
}

/**
 * The draft files a running tailor run has written so far: their names, from their times on disk, and never their text. The run's model
 * output stays hidden by design, so this is what a page can show as progress. An older draft being replaced does not count.
 */
export function withDraftProgress(cfg: LocalConfig, status: RunStatus): RunStatus {
  if (status.state !== "running" || status.kind !== "tailor" || status.job === null || status.started_at === null) return status;
  const since = Date.parse(status.started_at);
  const folder = path.join(cfg.root, "tracker", "jobs", status.job);
  const written = DRAFT_FILES.filter((name) => {
    try {
      const info = lstatSync(path.join(folder, name));
      return info.isFile() && info.mtimeMs >= since;
    } catch {
      return false;
    }
  });
  return { ...status, files: written };
}

function draftFiles(cfg: LocalConfig, job: string): string[] {
  return DRAFT_FILES.filter((name) => isFile(path.join(cfg.root, "tracker", "jobs", job, name)));
}

const PATH_MASK = "[path]";
// An absolute path of two or more parts, not preceded by a path character (so `tracker/jobs/x` is left alone).
// A home-relative path (`~/x`, `~/.ssh/id`) is masked at any depth: it names a place on this machine.
const ABSOLUTE_PATH = /(?<![\w.@+~-])(?:\/[\w.@+~-]+){2,}\/?|(?<![\w.@+~-])~(?:\/[\w.@+~-]+)+\/?/g;

/** Free text for display: known local paths first (token file, config, home, repository), then any absolute path, then the usual number and token masks. */
function maskDisplay(line: string, cfg: LocalConfig): string {
  const known = [cfg.pairTokenFile, path.dirname(cfg.pairTokenFile), cfg.repo, cfg.root, homedir(), process.env.HOME ?? ""]
    .filter((p) => p.length > 1)
    .sort((a, b) => b.length - a.length);
  const withoutKnown = known.reduce((text, p) => text.split(p).join(PATH_MASK), line);
  return maskOutput(withoutKnown.replace(ABSOLUTE_PATH, PATH_MASK));
}

const tailOf = (text: string, cfg: LocalConfig): string[] =>
  text.split("\n").map((l) => l.trim()).filter(Boolean).slice(-TAIL_LINES).map((line) => maskDisplay(line, cfg));

const RESULT_LINE = /^CHECK_EMAIL_RESULT: .*$/gm;

/** Save a Doctor run's result where the Doctor page reads it. False when there is no valid result or it could not be saved: a check that left no trace is not a check, so that run fails. */
function saveDoctorResult(cfg: LocalConfig, block: { gmail: DoctorGmail } | null): boolean {
  if (block === null) return false;
  try {
    writeDoctorLast(runsDir(cfg), block.gmail);
    return true;
  } catch {
    return false; // the run's status says no-result; the folder is the owner's to look at
  }
}

function finish(run: ActiveRun, cfg: LocalConfig, started: string, code: number | null, resultEvent: Record<string, unknown> | null, stderr: string, spawnFailed: boolean): void {
  if (runsOf(run.kind).get(run.runId) !== run) return; // the runner was reset (tests) while this child was ending
  const { kind, job } = run;
  const result = parseResultEvent(resultEvent);
  const wasCancelled = run.cancelled;
  const timedOut = run.timedOut;
  const draftsCreated = readDraftsCreated(run.counter?.file ?? null, run.counter?.nonce ?? null); // the hook's own count, before the counter file goes
  run.cleanup(); // the child is gone: its scratch files and counter file go before anything is read back
  const ended = !wasCancelled && code === 0 && !result.isError;
  const block = kind === "check-email" && ended ? parseEmailResult(result.text) : null;
  const findBlock = kind === "find-jobs" && ended ? parseFindResult(result.text) : null;
  const doctorBlock = kind === "doctor" && ended ? parseDoctorResult(result.text) : null;
  const checkEmail = kind === "check-email" && run.before
    ? summariseEmail(cfg.root, job, run.before, block, block === null && result.text.includes("CHECK_EMAIL_RESULT:") ? "invalid" : "missing", draftsCreated)
    : null;
  // The counts of a find run are the candidate file's, read after the run's scratch files are gone (the file stays); the model's line gives a flag and cleaned notes.
  const find = kind === "find-jobs" && run.options.mode
    ? summariseFind({
      root: cfg.root, run: job, mode: run.options.mode, target: run.options.mode === "links" ? run.origin?.run : run.options.target,
      scoredBefore: run.scoredBefore, suggestedBefore: run.suggestedBefore, block: findBlock,
    })
    : null;
  let outcome: Outcome = null;
  if (kind === "tailor" && !wasCancelled) outcome = resultMarker(result.text);
  else if (kind === "check-email" && ended) outcome = block ? "ok" : "failed";
  else if (kind === "find-jobs" && ended) outcome = findBlock ? "ok" : "failed";
  else if (kind === "doctor" && ended) outcome = saveDoctorResult(cfg, doctorBlock) ? "ok" : "failed";
  else if (kind === "answer" && ended) outcome = resultMarker(result.text, "ANSWER_RESULT");
  let next: RunState = code === 0 && !result.isError ? "done" : "failed";
  let error: ErrorWord = null;
  if (spawnFailed) error = "could-not-start";
  else if (timedOut) error = "timeout";
  else if (/budget/i.test(result.subtype)) error = "budget";
  else if (next === "failed" && !wasCancelled) error = "claude-error";
  if (kind === "answer" && next === "done" && outcome !== "ok") {
    next = "failed"; // a run that says failed, or that says nothing the runner can read, has no draft to trust (the files still decide what is shown)
    error = outcome === "failed" ? "reported-failure" : "no-result";
  }
  if (next === "done" && outcome === "failed") {
    next = "failed";
    error = kind === "tailor" ? "reported-failure" : "no-result";
  }
  if (wasCancelled) {
    next = "cancelled";
    error = null;
  }
  unlistRun(run);
  endRun(run, {
    state: next, kind, job, started_at: started, exit_code: code, cost_usd: result.cost, outcome, error,
    files: kind === "tailor" ? draftFiles(cfg, job) : [], tail: TAIL_HIDDEN.includes(kind) ? [] : tailOf((result.text || stderr).replace(RESULT_LINE, ""), cfg), check_email: checkEmail,
    find, via: run.via, find_mode: run.options.mode ?? null, search: run.handoff,
    steps: run.steps.steps, steps_dropped: run.steps.dropped, last_event_at: run.lastEventAt, run_id: run.runId, entry_id: run.entryId, target: run.target,
  });
}

/** The run is over: its final status is kept with the newest finished ones, and the run leaves the map that holds the runner busy. */
function endRun(run: ActiveRun, status: RunStatus): void {
  if (run.kind === "answer") {
    endAnswerRun(run, status.state, status.error); // the lane keeps no status, no finished entry and runs no index
    return;
  }
  state.statuses.set(run.runId, status);
  recordFinished(run.runId);
  state.runs.delete(run.runId);
  forgetAvailability();
  if (run.kind === "tailor") state.reindexDue = true;
  reindexWhenIdle();
}

const REINDEXING = "The tracker index is being updated; try again in a moment.";

/**
 * Parallel tailor runs each end with `jf index`, and one of them may write the index before another's `job.md` is final, so once no run is
 * active the runner runs it once more (a promise chain): the index is whole after the last run. Not before: while a run is active every
 * writer is held back, and this is a write too, so it counts as one (`pendingWrites`: no run starts and no queue entry starts under it) and
 * `beginWrite` refuses while it runs (Commit and the other writers never stage an INDEX.md that is then rewritten). A failure is not the run's.
 */
function reindexWhenIdle(): void {
  if (!state.reindexDue || state.runs.size > 0) return;
  state.reindexDue = false;
  state.reindexing += 1;
  state.pendingWrites += 1;
  const finished = (): void => {
    state.reindexing = Math.max(0, state.reindexing - 1);
    state.pendingWrites = Math.max(0, state.pendingWrites - 1);
    if (state.pendingWrites === 0) drainQueue(); // a queue head the index held back may start now
  };
  state.indexChain = state.indexChain.then(() => runJf(["index"]).then(() => undefined, () => undefined)).then(finished, finished);
}

/** The child has closed. A find run's folder is closed first (jf runs, so this waits), still holding the runner; then the status is set. */
async function settle(run: ActiveRun, cfg: LocalConfig, started: string, code: number | null, resultEvent: Record<string, unknown> | null, stderr: string, spawnFailed: boolean): Promise<void> {
  if (runsOf(run.kind).get(run.runId) !== run) return; // the runner was reset (tests) while this child was ending
  if (run.kind === "answer") {
    finish(run, cfg, started, code, resultEvent, stderr, spawnFailed); // no folder to close, no chain, and the main queue is not its business
    return;
  }
  await handOverLinks(cfg, run, run.options.mode); // before the folder is closed: closing removes links.json
  await closeFindRun(cfg, run);
  finish(run, cfg, started, code, resultEvent, stderr, spawnFailed);
  try {
    // A chain comes before the queue: the scoring run starts first, then (when no scoring run started or after it) the link lookup, and only then is the queue looked at.
    if (!(await scoreAfterSearch(cfg, run))) await linksAfterSearch(cfg, run);
  } finally {
    drainQueue();
  }
}

/**
 * Every search ends scored (owner request, 2026-11-06): a search that left unscored results starts the scoring run itself, with its own
 * budget and containment, as the manager's run. A refusal or a failure here costs nothing: the page keeps its Score button for that run.
 */
async function scoreAfterSearch(cfg: LocalConfig, run: ActiveRun): Promise<boolean> {
  const mode = run.options.mode;
  if (!state.autoScore || run.kind !== "find-jobs" || (mode !== "alerts" && mode !== "boards" && mode !== "free")) return false;
  const finished = state.statuses.get(run.runId);
  try {
    if (finished === undefined || finished.state !== "done" || state.runs.size > 0 || countUnscored(cfg.root, run.job) === 0) return false;
  } catch {
    return false;
  }
  // No gap a poll can land in: the page goes from the search straight to "scoring", before the first await. The placeholder is the scoring run's
  // own status entry (its run_id is minted here and handed to the run that starts), so the panel never lists a second, ghost entry.
  const search = { find: finished.find, cost_usd: finished.cost_usd };
  const entryId = finished.entry_id ?? run.runId;
  const chain: RunChain = { runId: newRunId(), entryId, handoff: search, origin: mode === "alerts" ? { run: run.job, via: run.via } : undefined }; // only an alerts search's chain ends in the link lookup
  state.statuses.set(chain.runId, { ...IDLE, state: "running", kind: "find-jobs", job: run.job, started_at: finished.started_at, via: "manager", find_mode: "score", search, run_id: chain.runId, entry_id: entryId });
  state.pendingChains.add(chain.runId); // direct starts wait for it, as the queue does
  let started = false;
  let slot: { release: () => void } | null = null;
  try {
    slot = run.via === "extension" ? await takePanelSlot(cfg) : null;
    if (run.via !== "extension" || slot !== null) started = (await startRunAs(cfg, "find-jobs", null, "manager", { mode: "score", target: run.job }, chain)).ok;
  } catch {
    // the Score button is still there
  } finally {
    state.pendingChains.delete(chain.runId); // started (it is in the runs map now) or not
  }
  if (!started) {
    if (slot !== null) slot.release();
    const placeholder = state.statuses.get(chain.runId);
    if (placeholder?.state === "running" && !state.runs.has(chain.runId)) state.statuses.delete(chain.runId); // not started: the search's own entry stands
  }
  return started;
}

/** The alerts search a run's chain began with, and the door that started it, or null: the search itself, and a scoring run the runner started after one. A links run and a hand-started scoring run have none to hand on. */
function chainOrigin(run: ActiveRun): ActiveRun["origin"] {
  if (run.kind !== "find-jobs") return null;
  if (run.options.mode === "alerts") return { run: run.job, via: run.via };
  return run.options.mode === "score" ? run.origin : null;
}

/**
 * The chain of an alerts search ends with one link lookup (a `links` run, the manager's own): when the search itself leaves nothing to score, or
 * after its scoring run (whatever its outcome, unless the owner cancelled it), and some LinkedIn result still has no application link. It goes in the
 * same panel entry, with no gap a poll can land in (the placeholder is shown before the first await). A search the panel started takes a slot of the
 * panel's daily cap for it; no slot, no run. A refusal or a failure to start costs nothing: the finished sections stand.
 */
async function linksAfterSearch(cfg: LocalConfig, ended: ActiveRun): Promise<void> {
  const origin = chainOrigin(ended);
  if (!state.autoLinks || origin === null) return;
  const finished = state.statuses.get(ended.runId);
  try {
    if (finished === undefined || ended.cancelled || state.runs.size > 0) return;
    if (ended.options.mode === "alerts" && finished.state !== "done") return; // a search that failed has no results to look up
    if (countLinkable(cfg.root, origin.run) === 0) return;
  } catch {
    return;
  }
  const chain: RunChain = { runId: newRunId(), entryId: ended.entryId, handoff: null, origin };
  state.statuses.set(chain.runId, { ...IDLE, state: "running", kind: "find-jobs", job: origin.run, started_at: new Date().toISOString(), via: "manager", find_mode: "links", run_id: chain.runId, entry_id: ended.entryId });
  state.pendingChains.add(chain.runId);
  let started = false;
  let slot: { release: () => void } | null = null;
  try {
    slot = origin.via === "extension" ? await takePanelSlot(cfg) : null;
    if (origin.via !== "extension" || slot !== null) started = (await startRunAs(cfg, "find-jobs", null, "manager", { mode: "links", target: origin.run }, chain)).ok;
  } catch {
    // the finished sections stand
  } finally {
    state.pendingChains.delete(chain.runId);
  }
  if (!started) {
    if (slot !== null) slot.release();
    const placeholder = state.statuses.get(chain.runId);
    if (placeholder?.state === "running" && !state.runs.has(chain.runId)) state.statuses.delete(chain.runId);
  }
}

/** A search the panel started counts its automatic scoring against the panel's daily cap: no slot, no second billed run. */
async function takePanelSlot(cfg: LocalConfig): Promise<{ release: () => void } | null> {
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

/** The ending threw: finish is tried once more, and if that throws too the runner is released with a plain failed status, so it can never stay busy. */
function retryEnd(run: ActiveRun, cfg: LocalConfig, started: string, code: number | null, resultEvent: Record<string, unknown> | null, stderr: string, spawnFailed: boolean): void {
  try {
    finish(run, cfg, started, code, resultEvent, stderr, spawnFailed);
    drainQueue();
  } catch {
    if (runsOf(run.kind).get(run.runId) !== run) return;
    try {
      run.cleanup(); // the scratch files still go (mail text must not stay for a `git add`) even when the ending itself keeps failing
    } catch {
      // `jf validate` reports a leftover run folder
    }
    try {
      unlistRun(run);
    } catch {
      // the pid file is the next start's to judge: a stale one names a group that is gone
    }
    endRun(run, {
      ...IDLE, state: "failed", kind: run.kind, job: run.job || null, started_at: started, exit_code: code, error: "claude-error", via: run.via,
      steps: run.steps.steps, steps_dropped: run.steps.dropped, last_event_at: run.lastEventAt, run_id: run.runId, entry_id: run.entryId, target: run.target,
    });
    drainQueue();
  }
}

/** Run every step, one at a time, each in its own try: one that throws never skips the ones after it. True when none threw. */
export function runCleanups(steps: ReadonlyArray<() => void>): boolean {
  let clean = true;
  for (const step of steps) {
    try {
      step();
    } catch {
      clean = false;
    }
  }
  return clean;
}

/** Signal the child's whole process group (the child leads it). A group with nobody left in it is not an error. */
function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  const pid = child.pid;
  if (pid === undefined) return;
  try {
    process.kill(-pid, signal);
  } catch {
    // nothing left in the group
  }
}

function terminate(child: ChildProcess): void {
  signalGroup(child, "SIGTERM");
  const hard = setTimeout(() => signalGroup(child, "SIGKILL"), state.timings.graceMs);
  hard.unref();
  child.once("close", () => clearTimeout(hard));
}

/** When this server started, as `ps` prints it (looked up until it answers, then kept). */
const thisServerStart = makeStartCache(process.pid);

/** The pid file's text: this server, and every run listed in it (a run with no `pid` yet is a reservation made before its spawn). */
function pidFileBody(): string {
  const runs = allRuns().filter((run) => run.listed).map((run) => ({
    run_id: run.runId, kind: run.kind, job: run.job, started_at: run.startedAt,
    pid: run.pidInfo?.pid ?? null, pgid: run.pidInfo?.pid ?? null, leader_start: run.pidInfo?.leaderStart ?? null,
  }));
  return JSON.stringify({ server_pid: process.pid, server_start: thisServerStart(), runs });
}

/** Rewrite the pid file this server holds through a temp file and a rename, so a reader never sees half of it. */
function rewritePidFile(): void {
  const file = state.pidFile;
  if (file === null) return;
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, pidFileBody(), { mode: 0o600 });
  renameSync(temp, file);
}

/**
 * List the run in the pid file before its child is spawned. The first run creates the file exclusively: one that is already there is either
 * a live run of an earlier server (this run must not start, and no child is made) or a leftover from a dead one (removed, then created). A
 * later run, while this server already holds the file, is added to it. The run is listed with no child yet; `recordChild` fills it in right
 * after the spawn.
 */
function reservePidFile(file: string, run: ActiveRun, started: string, cfg: LocalConfig): void {
  run.startedAt = started;
  run.listed = true;
  if (state.pidFile === file) {
    try {
      rewritePidFile();
    } catch (error) {
      run.listed = false;
      throw error;
    }
    return;
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFileSync(file, pidFileBody(), { mode: 0o600, flag: "wx" });
      chmodSync(file, 0o600);
      state.pidFile = file;
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt === 1) {
        run.listed = false;
        throw error;
      }
      if (earlierRun(cfg) !== null) {
        run.listed = false;
        throw new Error("an earlier Claude run is still alive");
      }
      removeFile(file); // a leftover from a run that is gone
    }
  }
}

/** Fill the run's entry in with its child's process group and the time it started, so a reused id is not mistaken for it. */
function recordChild(child: ChildProcess, run: ActiveRun): void {
  const pid = child.pid;
  if (pid === undefined) throw new Error("the child has no pid");
  run.pidInfo = { pid, leaderStart: processStart(pid) };
  rewritePidFile();
}

/** Take the run out of the pid file; the last run to leave removes the file. */
function unlistRun(run: ActiveRun): void {
  if (!run.listed) return;
  run.listed = false;
  const file = state.pidFile;
  if (file === null) return;
  if (allRuns().some((other) => other.listed)) {
    rewritePidFile();
    return;
  }
  removeFile(file);
  state.pidFile = null;
}

function launch(run: ActiveRun, cfg: LocalConfig, bin: string): void {
  const { kind, job } = run;
  const started = new Date().toISOString();
  const argv = buildArgv({
    kind, job, repo: realpathSync(cfg.repo), configDir: path.dirname(cfg.pairTokenFile), settingsFile: runnerSettingsPath(cfg.repo),
    budgetUsd: budgetFor(kind), maxTurns: maxTurnsFor(kind), allowedNext: run.allowedNext, options: run.options, profile: run.profile,
  });
  let counter: { nonce: string; file: string } | null = null;
  if (kind === "check-email") {
    // Scratch files of every job go first (Write must never meet a file it has not read, and a leftover holds mail text), then the
    // tracker is looked at, so the result counts only this run. The counter file is made in the runs folder, which the run cannot touch.
    run.cleanup = () => {
      cleanEmailScratch(cfg.root, job);
      removeCounterFile(counter?.file ?? null);
    };
    cleanAllEmailScratch(cfg.root);
    run.before = snapshotEmail(cfg.root, job);
  }
  const log = openLog(cfg, kind, job, run.via, run.options.answer);
  const logFd = log.fd;
  run.logName = log.name;
  if (kind === "check-email") {
    removeCounterFiles(runsDir(cfg)); // counter files of runs that were killed
    const nonce = newRunNonce();
    counter = { nonce, file: createCounterFile(runsDir(cfg), nonce) };
    run.counter = counter;
  }
  let logOpen = true;
  const closeLog = () => {
    if (logOpen) closeSync(logFd);
    logOpen = false;
  };
  let child: ChildProcess | null = null;
  try {
    reservePidFile(path.join(runsDir(cfg), PID_FILE), run, started, cfg); // before the spawn: a refusal here means no child exists
    // detached: the child gets its own process group (and session), so one signal reaches everything it started.
    // Server shutdown does not rely on the shared group any more: the signal handlers below kill this group.
    child = spawn(bin, argv, { cwd: cfg.repo, env: runEnv(cfg, run, counter) as NodeJS.ProcessEnv, stdio: ["ignore", "pipe", "pipe"], detached: true });
    run.child = child;
    recordChild(child, run);
    watch(run, cfg, child, logFd, closeLog, started);
  } catch (error) {
    // Anything that fails once the child exists must not leave it running untracked: stop its group first, then let the caller clear the state.
    if (child) signalGroup(child, "SIGKILL");
    // Each step on its own: a pid-file rewrite that fails here (the error that got us here may repeat) must not leave the counter file or the log open.
    runCleanups([() => unlistRun(run), () => removeCounterFile(counter?.file ?? null), closeLog]);
    throw error;
  }
  if (kind === "answer") return; // the lane keeps no status entry: nothing but `answerRun` shows it
  state.statuses.set(run.runId, {
    ...IDLE, state: "running", kind, job, started_at: started, via: run.via, find_mode: run.options.mode ?? null, search: run.handoff, run_id: run.runId, entry_id: run.entryId, target: run.target,
  });
}

/**
 * The result event as the log keeps it: each `permission_denials` entry reduced to its `tool_name` and `tool_use_id`. A denied call's input is
 * what the run tried to send (a Write's content can be mail text, a fetch's URL a posting address); the log is a record of what happened, not of that.
 */
export function withoutDenialInputs(event: Record<string, unknown>): Record<string, unknown> {
  const denials = event.permission_denials;
  if (!Array.isArray(denials)) return event;
  const kept = denials.map((entry: unknown) => {
    const { tool_name, tool_use_id } = (typeof entry === "object" && entry !== null ? entry : {}) as Record<string, unknown>;
    return { tool_name, tool_use_id };
  });
  return { ...event, permission_denials: kept };
}

/**
 * Read the child's stream line by line, enforce the timeout and settle the run when the child ends. Each line is a JSON event: the
 * final `result` event is kept (the last one wins), every other event goes to the stepper, which gives masked labels from a fixed
 * table. Neither the stream nor the model's text is stored: the log gets the header (written at open), the result event as one line
 * (or `# no result event`) and the last 4096 bytes of stderr, all at the end.
 */
function watch(run: ActiveRun, cfg: LocalConfig, child: ChildProcess, logFd: number, closeLog: () => void, started: string): void {
  let stderr: Buffer = Buffer.alloc(0);
  let resultEvent: Record<string, unknown> | null = null;
  let spawnFailed = false;
  const startedMs = Date.parse(started);
  const stepper = createStepper({
    kind: run.kind, mode: run.options.mode ?? null, budgetUsd: budgetFor(run.kind), allowedTools: KINDS[run.kind].allowedTools(run.job, cfg.repo, run.allowedNext, run.options),
  });
  const onLine = (line: string): void => {
    const nowMs = Date.now();
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      event = undefined; // not JSON: no step, but the child is alive
    }
    let steps: RunStep[] = [];
    if (isResultEvent(event)) resultEvent = event;
    else if (event !== undefined) steps = stepper.push(event, Math.floor((nowMs - startedMs) / 1000));
    run.lastEventAt = new Date(nowMs).toISOString();
    if (steps.length > 0) run.steps = appendSteps(run.steps, steps);
    if (run.kind === "answer") return; // no status entry to refresh
    const current = state.statuses.get(run.runId);
    if (state.runs.get(run.runId) !== run || current?.state !== "running") return;
    state.statuses.set(run.runId, { ...current, steps: run.steps.steps, steps_dropped: run.steps.dropped, last_event_at: run.lastEventAt });
  };
  const lines = createLineReader(onLine);
  const writeLogTail = (): void => {
    writeSync(logFd, `${resultEvent === null ? "# no result event" : JSON.stringify(withoutDenialInputs(resultEvent))}\n`);
    if (stderr.length > 0) writeSync(logFd, `${stderr.toString("utf8")}\n`);
  };
  child.stdout?.on("data", (c: Buffer) => lines.push(c));
  child.stderr?.on("data", (c: Buffer) => {
    stderr = Buffer.concat([stderr, c]).subarray(-STDERR_TAIL_BYTES);
  });
  const timer = setTimeout(() => {
    run.timedOut = true;
    terminate(child);
  }, state.timings.timeoutMs ?? timeoutFor(run.kind));
  timer.unref();
  child.once("error", () => {
    spawnFailed = true;
  });
  // When claude itself ends, whatever it left running in the group (a shell command, Chrome, an MCP server) goes too.
  child.once("exit", () => signalGroup(child, "SIGKILL"));
  child.once("close", (code) => {
    clearTimeout(timer);
    lines.end(); // a last line with no newline
    try {
      writeLogTail();
    } catch {
      // the log is a record, not the result: a write that fails must not keep the runner busy
    }
    closeLog();
    run.exited = true;
    const ended = [run, cfg, started, code, resultEvent, stderr.toString("utf8"), spawnFailed] as const;
    settle(...ended).catch(() => retryEnd(...ended));
  });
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
async function emailSeeds(job: string): Promise<EmailSeeds | string> {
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
 * Why this run may not start now, or null. A tailor run starts beside other tailor runs, each on its own job, up to TAILOR_PARALLEL. It waits
 * while a run of another kind is active, while the cap is reached and while other jobs are queued ahead of it; it is refused outright while its
 * job already has a run or a queue entry. Every other kind needs the runner to itself and an empty queue. A tracker write in flight holds every
 * kind back. `ahead`: the run is the queue head's own start, or a follow-on of a run that just ended (a chain comes before the queue), so it
 * does not wait behind the entries in the queue. Looked at and acted on in one synchronous step.
 */
function startRefusal(kind: RunKind, job: string, ahead = false): Refusal | null {
  const runs = [...state.runs.values()];
  // A follow-on that is about to start (the scoring run of a search: its placeholder is shown, its run is not made yet) holds back every
  // direct start exactly as it holds back the queue: it goes first, or the search would end unscored.
  if (!ahead && chainPending()) return { message: CHAIN_PENDING, wait: kind === "tailor" };
  if (kind !== "tailor") {
    const message = busyMessage() ?? (!ahead && state.queue.length > 0 ? QUEUE_AHEAD : null) ?? (state.pendingWrites > 0 ? WRITE_PENDING : null);
    return message === null ? null : { message, wait: false };
  }
  const other = runs.find((run) => run.kind !== "tailor");
  if (other) return { message: workingOn(other), wait: true };
  const same = runs.find((run) => run.job === job);
  if (same) return { message: workingOn(same), wait: false };
  if (!ahead && state.queue.some((entry) => entry.job === job)) return { message: `${job} is already waiting in the queue.`, wait: false };
  if (runs.length >= TAILOR_PARALLEL) return { message: `Claude is already working on ${TAILOR_PARALLEL} jobs; wait or cancel one.`, wait: true };
  if (!ahead && state.queue.length > 0) return { message: QUEUE_AHEAD, wait: true };
  // The runner's own `jf index` passes by itself, so a request that meets it waits; a manager write is the owner's, so that stays a refusal.
  return state.pendingWrites > 0 ? { message: WRITE_PENDING, wait: state.pendingWrites === state.reindexing } : null;
}

const CHAIN_PENDING = "A search is about to start its next step; wait a moment.";

/** True while a follow-on has been announced (`pendingChains`: its status is shown as running) but its run is not made yet. */
function chainPending(): boolean {
  return [...state.pendingChains].some((id) => !state.runs.has(id));
}

/** What links a run to the one before it in a chain (a search, its scoring run) or to the queue entry it came from: set by the runner itself, never by a request. */
interface RunChain { runId: string; entryId: string; handoff: RunStatus["search"]; origin?: { run: string; via: RunVia } }

/** Start one run if every precondition holds. Tailor runs run up to three at once and, when they cannot start now for a reason that will pass, wait in a queue of up to 20; every other kind runs alone, and none starts while a tracker write is in flight. A find-jobs run takes no job: `jobRaw` is ignored and the run id comes from `jf`. A doctor run takes no job and no option (anything given is a 400) and mints its own run id. */
export const startRun = (cfg: LocalConfig, kindRaw: unknown, jobRaw: unknown, via: RunVia = "manager", startOptions: StartOptions = {}, hooks: StartHooks = {}): Promise<StartResult> =>
  startRunAs(cfg, kindRaw, jobRaw, via, startOptions, undefined, hooks);

/**
 * Why a tailor run may not start for this job, or null. The manager takes `pursue` and `tailored` (a redraft; owner decision 2026-11-27), the
 * extension's own door only `pursue`, and a job with `applied_on` set never: its folder must keep what the employer received.
 */
function tailorRefusal(found: { status: string; applied_on?: string | null }, via: RunVia): string | null {
  const allowed = via === "extension" ? EXTENSION_TAILOR_STATUSES : KINDS.tailor.statuses ?? [];
  if (!allowed.includes(found.status)) return `${KINDS.tailor.label} needs the job in ${allowed.join(" or ")}; it is ${found.status}.`;
  if (found.applied_on) return `${KINDS.tailor.label} does not run for a job that is already applied.`;
  return null;
}

/**
 * Queue a tailor request that cannot start now. It is checked as a start is (the job exists, is in pursue or tailored and is not applied), then looked at again once that
 * answer is in, because a slot may have freed meanwhile (it then starts at once) and the same job may have been queued by a second request.
 */
async function enqueueTailor(cfg: LocalConfig, job: string, via: RunVia, hooks: StartHooks): Promise<StartResult> {
  const full = (): StartResult => ({ ok: false, code: 409, error: `The queue is full (${MAX_QUEUE} jobs).` });
  if (state.queue.length >= MAX_QUEUE) return full();
  let target: string;
  try {
    const found = (await getData()).jobs.find((j) => j.id === job);
    if (!found) return { ok: false, code: 404, error: "job not found" };
    const refusal = tailorRefusal(found, via);
    if (refusal !== null) return { ok: false, code: 422, error: refusal };
    target = `${found.company} · ${found.title}`;
  } catch {
    return { ok: false, code: 422, error: "Claude could not be started." };
  }
  // The same availability look as a start, before the request takes a place and its caller's slot: a run that cannot start must not wait for one.
  try {
    const avail = await availability("tailor", cfg, job);
    if (!avail.available) return { ok: false, code: 422, error: [avail.reason, avail.hint].filter(Boolean).join(" ") };
  } catch {
    return { ok: false, code: 422, error: "Claude could not be started." };
  }
  const again = startRefusal("tailor", job);
  if (again === null) return startRunAs(cfg, "tailor", job, via, {}, undefined, hooks); // a slot freed while the job was being checked
  if (!again.wait) return { ok: false, code: 409, error: again.message };
  if (state.queue.length >= MAX_QUEUE) return full();
  const entry: QueueEntry = { runId: newRunId(), cfg, job, via, target, hooks };
  state.queue.push(entry);
  state.statuses.set(entry.runId, queuedStatus(entry, state.queue.length));
  const status = queuedStatus(entry, state.queue.length);
  drainQueue();
  return { ok: true, status };
}

/** What holds the queue head back: a run (its end drains the queue), a tracker write (a timer looks again; a write that ends drains at once), or nothing. */
function queueBlock(): "run" | "write" | null {
  const runs = [...state.runs.values()];
  if (runs.some((run) => run.kind !== "tailor") || runs.length >= TAILOR_PARALLEL) return "run";
  const done = new Set(state.finished);
  const starting = [...state.statuses.entries()].some(([id, status]) => status.state === "running" && !done.has(id) && !state.runs.has(id));
  if (starting || chainPending()) return "run"; // a follow-on of a search (its scoring run) is about to start: a chain comes before the queue
  return state.pendingWrites > 0 ? "write" : null;
}

function armQueueRetry(): void {
  if (state.retryTimer !== null) return;
  state.retryTimer = setTimeout(() => {
    state.retryTimer = null;
    drainQueue();
  }, QUEUE_RETRY_MS);
  state.retryTimer.unref();
}

/** A queued entry that will not start: it becomes a finished run that failed, and what its caller reserved goes back. */
function failEntry(entry: QueueEntry): void {
  state.statuses.set(entry.runId, { ...queuedStatus(entry, 0), state: "failed", error: "could-not-start", queue_position: undefined });
  recordFinished(entry.runId);
  entryDropped(entry);
}

/** Hand the caller back what it reserved for an entry that will not run. A caller's cleanup that throws must not stop the queue or the other entries. */
function entryDropped(entry: QueueEntry): void {
  try {
    entry.hooks.onDropped?.();
  } catch {
    // the caller's own cleanup failed: nothing more the runner can do for it
  }
}

/** Start the head of the queue through the ordinary start path, as the entry's own run (it keeps the entry's run_id). A 409 keeps it queued; a 404 or 422 fails it. Returns true when it stays queued. */
async function startQueued(entry: QueueEntry): Promise<boolean> {
  const result = await startRunAs(entry.cfg, "tailor", entry.job, entry.via, {}, { runId: entry.runId, entryId: entry.runId, handoff: null });
  if (result.ok) return false;
  if (state.statuses.get(entry.runId)?.state === "cancelled") {
    entryDropped(entry); // cancelled while it was starting: it never ran
    return false;
  }
  if (result.code === 409) {
    state.queue.unshift(entry); // something else started first: it keeps its place at the front
    state.statuses.set(entry.runId, queuedStatus(entry, 1));
    return true;
  }
  failEntry(entry);
  return false;
}

/** Start queue heads while a slot is free, one at a time. Called whenever a slot may have freed: a run ends or fails to start, the last pending write ends, an entry is added. */
function drainQueue(): void {
  if (state.draining || state.queue.length === 0) return;
  const block = queueBlock();
  if (block === "run") return;
  if (block === "write") {
    armQueueRetry();
    return;
  }
  const entry = state.queue.shift() as QueueEntry;
  state.draining = true;
  // shown as running from now: the start takes a few steps, and the entry must not vanish from the panel meanwhile
  state.statuses.delete(entry.runId);
  state.statuses.set(entry.runId, { ...queuedStatus(entry, 0), state: "running", queue_position: undefined, started_at: new Date().toISOString() });
  void startHead(entry);
}

/** One queue head's start, whatever happens in it: the drain flag is always released, and the next head or the retry always follows. */
async function startHead(entry: QueueEntry): Promise<void> {
  let held = false;
  try {
    try {
      held = await startQueued(entry);
    } catch {
      failEntry(entry);
    }
  } catch {
    // failEntry itself threw: the entry is already out of the queue, and the queue goes on below
  } finally {
    state.draining = false;
    if (held) armQueueRetry();
    else drainQueue();
  }
}

/** Empty the queue (shutdown, tests): every entry's caller gets its reservation back. */
function dropQueue(): void {
  if (state.retryTimer !== null) clearTimeout(state.retryTimer);
  state.retryTimer = null;
  const entries = state.queue;
  state.queue = [];
  for (const entry of entries) {
    state.statuses.delete(entry.runId);
    entryDropped(entry); // a caller's cleanup must not stop the others
  }
}

async function startRunAs(cfg: LocalConfig, kindRaw: unknown, jobRaw: unknown, via: RunVia, startOptions: StartOptions, chain?: RunChain, hooks: StartHooks = {}): Promise<StartResult> {
  const kind = RUN_KINDS.find((k) => k === kindRaw);
  if (!kind) return { ok: false, code: 400, error: "kind is not an allowed value" };
  if (kind === "answer") return chain === undefined ? startAnswerRun(cfg, jobRaw, via, startOptions, hooks) : { ok: false, code: 400, error: "an answer run is no follow-on" };
  const needsJob = KINDS[kind].needsJob;
  if (needsJob && (typeof jobRaw !== "string" || !JOB_REF.test(jobRaw))) return { ok: false, code: 400, error: "job is not a valid job reference" };
  if (kind === "doctor" && ((jobRaw !== undefined && jobRaw !== null) || Object.values(startOptions).some((value) => value !== undefined))) return { ok: false, code: 400, error: "the Doctor check takes no job and no options" };
  const request = kind === "find-jobs" ? findRequest(startOptions) : null;
  if (typeof request === "string") return { ok: false, code: 400, error: request };
  const job = needsJob ? (jobRaw as string) : kind === "doctor" ? newDoctorRunId() : ""; // a doctor run's id is made here; a find run's is minted by `jf`
  const busy = startRefusal(kind, job, chain !== undefined); // a chain (the queue head's own start, a search's scoring run) goes ahead of the queue
  if (busy) return kind === "tailor" && busy.wait && chain === undefined ? enqueueTailor(cfg, job, via, hooks) : { ok: false, code: 409, error: busy.message };
  // Only a score run's options carry its target (its rules read that run's candidates.json). A links run's target rides in its request.json, written by `jf`.
  const options: RunOptions = request ? { mode: request.mode, ...(request.mode === "score" ? { target: request.target } : {}) } : {};
  const runId = chain?.runId ?? newRunId();
  const run: ActiveRun = {
    runId, entryId: chain?.entryId ?? runId, target: null, handoff: chain?.handoff ?? null, listed: false, pidInfo: null, startedAt: null,
    kind, maxChars: null, job, via, options, child: null, exited: false, cancelled: false, timedOut: false, allowedNext: [], profile: DEFAULT_TAILOR_PROFILE, seeds: null, before: null, counter: null, query: null, scoredBefore: null, suggestedBefore: null, origin: chain?.origin ?? null,
    logName: null, steps: { steps: [], dropped: 0 }, lastEventAt: null, cleanup: () => undefined,
  };
  // The synchronous twin of `jf candidates finish`, set before the id is minted (it reads the id when it runs): server shutdown calls it, the end of a run calls jf.
  if (request) run.cleanup = () => FIND_RUN_ID.test(run.job) && cleanFindScratch(cfg.root, run.job);
  state.runs.set(run.runId, run); // claimed before any await, so two quick requests cannot both start, and no write can slip in
  forgetAvailability();
  try {
    // The job the run is about: its own for tailor and check-email, the one a link run looks an application page up for.
    const tracked = needsJob ? job : request?.job;
    if (tracked !== undefined) {
      const data = await getData();
      const found = data.jobs.find((j) => j.id === tracked);
      if (run.cancelled) return cancelledBeforeStart(run);
      if (!found) return refuse(run, 404, "job not found");
      run.target = `${found.company} · ${found.title}`;
      run.allowedNext = data.enums.transitions?.[found.status] ?? [];
      run.profile = { archetypes: data.owner?.archetypes ?? [], masterResumeDir: data.owner?.master_resume_dir ?? DEFAULT_TAILOR_PROFILE.masterResumeDir };
      const allowed = needsJob ? KINDS[kind].statuses : FIND_LINK_STATUSES;
      const what = needsJob ? KINDS[kind].label : "Finding an application link";
      const tailorProblem = kind === "tailor" ? tailorRefusal(found, via) : null;
      if (tailorProblem !== null) return refuse(run, 422, tailorProblem);
      if (kind !== "tailor" && allowed && !allowed.includes(found.status)) return refuse(run, 422, `${what} needs the job in ${allowed.join(" or ")}; it is ${found.status}.`);
    }
    const avail = await availability(kind, cfg, tracked, options);
    if (run.cancelled) return cancelledBeforeStart(run);
    if (!avail.available) return refuse(run, 422, [avail.reason, avail.hint].filter(Boolean).join(" "));
    if (kind === "check-email") {
      const seeds = await emailSeeds(job);
      if (run.cancelled) return cancelledBeforeStart(run);
      if (typeof seeds === "string") return refuse(run, 422, seeds);
      run.seeds = seeds;
    }
    if (request) {
      const problem = await prepareFind(cfg, run, request);
      if (run.cancelled || problem) {
        await closeFindRun(cfg, run); // the run id may be minted: its request file goes
        return run.cancelled ? cancelledBeforeStart(run) : refuse(run, 422, problem as string);
      }
    }
    launch(run, cfg, resolveClaude() as string);
    return { ok: true, status: state.statuses.get(run.runId) ?? IDLE };
  } catch {
    if (run.child) signalGroup(run.child, "SIGKILL"); // belt: launch already did, and the state is cleared only after
    await closeFindRun(cfg, run);
    return refuse(run, 422, "Claude could not be started.");
  }
}

/** The run did not start: it leaves the runs map (and only itself: other runs go on) and nothing is shown for it. */
function refuse(run: ActiveRun, code: 404 | 422, error: string): StartResult {
  state.runs.delete(run.runId);
  forgetAvailability();
  reindexWhenIdle(); // an earlier tailor run may have been waiting for this one to leave
  queueMicrotask(drainQueue); // the place it held may be what the queue was waiting for
  return { ok: false, code, error };
}

/** The status of a run that was cancelled while it was still starting: shown as one finished run. */
function cancelledStatus(run: ActiveRun): RunStatus {
  return { ...IDLE, state: "cancelled", kind: run.kind, job: run.job || null, via: run.via, run_id: run.runId, entry_id: run.entryId, target: run.target };
}

function cancelledBeforeStart(run: ActiveRun): StartResult {
  state.statuses.set(run.runId, cancelledStatus(run));
  recordFinished(run.runId);
  state.runs.delete(run.runId);
  forgetAvailability();
  reindexWhenIdle();
  queueMicrotask(drainQueue);
  return { ok: false, code: 409, error: "Cancelled before Claude started." };
}

/** The newest run that is starting or running (with a job: the newest one about that job), including one whose child does not exist yet. */
export function activeRunInfo(job?: string): { kind: RunKind; job: string; mode: string | null; run_id: string } | null {
  const run = [...state.runs.values()].reverse().find((candidate) => job === undefined || candidate.job === job);
  return run ? { kind: run.kind, job: run.job, mode: run.options.mode ?? null, run_id: run.runId } : null;
}

/** The find mode of the run the status describes while that run is active (alerts, boards, free, score, link); null for any other run, and once it has ended. */
export function activeFindMode(status: Pick<RunStatus, "kind" | "job">): string | null {
  const active = status.kind === "find-jobs" && status.job !== null ? activeRunInfo(status.job) : null;
  return active?.kind === "find-jobs" ? active.mode : null;
}

/** The queued entry a cancel names, by run_id or by job; a cancel with no name never takes one. */
function queuedEntry(target: { run_id?: string; job?: string }): QueueEntry | undefined {
  if (target.run_id !== undefined) return state.queue.find((entry) => entry.runId === target.run_id);
  return target.job === undefined ? undefined : state.queue.find((entry) => entry.job === target.job);
}

/** Whether this job is waiting in the queue. */
export const isQueued = (job: string): boolean => state.queue.some((entry) => entry.job === job);

/** Take an entry out of the queue (Remove, or the panel's Cancel): it ends as a cancelled run that never started, and its caller's reservation goes back. */
function removeQueued(entry: QueueEntry): RunStatus {
  state.queue = state.queue.filter((other) => other !== entry);
  const cancelled: RunStatus = { ...queuedStatus(entry, 0), state: "cancelled", queue_position: undefined };
  state.statuses.set(entry.runId, cancelled);
  recordFinished(entry.runId);
  entryDropped(entry);
  return cancelled;
}

/** The run a cancel names: by run_id, else the newest run of the job, else the one active run when exactly one exists (with two or more and no name, none). */
function runToCancel(target: { run_id?: string; job?: string }): ActiveRun | undefined {
  const runs = [...state.runs.values()];
  if (target.run_id !== undefined) return runs.find((run) => run.runId === target.run_id);
  if (target.job !== undefined) return runs.reverse().find((run) => run.job === target.job);
  return runs.length === 1 ? runs[0] : undefined;
}

/**
 * Cancel a run (SIGTERM to its group, then SIGKILL after the grace period). Cancelling while it is still starting stops it before launch.
 * Without a target it cancels the one active run; with several and no target nothing changes. The answer is the cancelled run's status, or the
 * runner's current one when nothing was cancelled.
 */
export function cancelRun(target: { run_id?: string; job?: string } = {}): RunStatus {
  const waiting = queuedEntry(target);
  if (waiting) return removeQueued(waiting);
  const run = runToCancel(target);
  if (!run || run.exited) return run ? (state.statuses.get(run.runId) ?? getRunStatus()) : getRunStatus(target.job); // a run whose child has closed (a find run closing its folder) has ended: its outcome stands
  run.cancelled = true;
  if (run.child) {
    terminate(run.child);
    return publicStatus(state.statuses.get(run.runId) ?? IDLE);
  }
  const cancelled = cancelledStatus(run);
  state.statuses.set(run.runId, cancelled);
  recordFinished(run.runId);
  return cancelled;
}

// ---- the answer lane --------------------------------------------------------------------------------------------------------

const ANSWER_DEFAULT_CHARS = 600;
const ANSWER_MIN_CHARS = 100;
const ANSWER_MAX_CHARS = 2000;
/** The longest question a start takes (`jf answer-request` cuts it to 1000 and masks it). */
const ANSWER_MAX_QUESTION = 4000;
const ANSWER_FULL = `${ANSWER_PARALLEL} answers are being drafted and ${MAX_ANSWER_QUEUE} more are waiting; try again in a moment.`;
const ANSWER_DRAFTING = "This job's documents are being drafted; wait for that run to end.";
const ANSWER_SETUP_FAILED = "Claude could not be started: the answer request could not be set up.";
const ANSWER_COULD_NOT_START = "Claude could not be started.";

type StartFailure = { ok: false; code: 400 | 404 | 409 | 422; error: string };
const startFailure = (code: StartFailure["code"], error: string): StartFailure => ({ ok: false, code, error });

/** Seats of the lane: the places that run, the waiting list, and the starts that hold one and have not yet taken their place. */
const answerSeatsTaken = (): number => state.answerRuns.size + state.answerQueue.length + state.answerLaunching.size + state.answerPending;
/** Places of the lane that run or are about to (a waiting request being checked holds one). */
const answerPlacesUsed = (): number => state.answerRuns.size + state.answerLaunching.size;

/** True while this job's documents are drafted or wait to be: an answer run would read half-written drafts. */
const documentsBeingDrafted = (job: string): boolean => [...state.runs.values()].some((run) => run.kind === "tailor" && run.job === job) || state.queue.some((entry) => entry.job === job);

const answerKey = (job: string, n: number): string => `${job}#${n}`;

/** A request that waits: in the list, or out of it and being checked once more before it launches. */
const waitingAnswer = (job: string, n: number): AnswerEntry | undefined =>
  state.answerQueue.find((entry) => entry.job === job && entry.n === n) ?? [...state.answerLaunching].find((entry) => entry.job === job && entry.n === n);

/** Remember a failed or cancelled answer (the newest 50): the files cannot say that a run did not finish, and the next poll should not wait for one that is gone. */
function rememberAnswer(job: string, n: number, info: AnswerRunInfo): void {
  const key = answerKey(job, n);
  state.answerHistory.delete(key);
  state.answerHistory.set(key, info);
  while (state.answerHistory.size > MAX_ANSWER_HISTORY) {
    const oldest = state.answerHistory.keys().next();
    if (oldest.done === true) break;
    state.answerHistory.delete(oldest.value);
  }
}

/** Hand the caller back what it reserved for a waiting request that will not run. A caller's cleanup that throws must not stop the lane. */
function answerDropped(entry: AnswerEntry): void {
  try {
    entry.hooks.onDropped?.();
  } catch {
    // the caller's own cleanup failed: nothing more the runner can do for it
  }
}

/** What the runner knows of one answer, or null: nothing in memory (a run that ended well, or a restart), so the files decide. */
export function answerRun(job: string, n: number): AnswerRunInfo | null {
  const running = [...state.answerRuns.values()].find((run) => run.job === job && run.options.answer === n);
  if (running) return { state: "running", error: null, max_chars: running.maxChars ?? ANSWER_DEFAULT_CHARS };
  const waiting = waitingAnswer(job, n); // a request being checked once more before it launches still waits
  if (waiting) return { state: "queued", error: null, max_chars: waiting.maxChars };
  return state.answerHistory.get(answerKey(job, n)) ?? null;
}

/** Forget a failed or cancelled answer: the applicant's own edit is now its draft, and the files say what it is. A waiting or running one is left alone. */
export function forgetAnswerRun(job: string, n: number): void {
  state.answerHistory.delete(answerKey(job, n));
}

/**
 * Stop one answer: a waiting request leaves the list (it ends cancelled, and its caller's reservation goes back), a running one is stopped as any run is. False when there is none to stop.
 * No route calls this today; shutdown and the tests do.
 */
export function cancelAnswerRun(job: string, n: number): boolean {
  const waiting = waitingAnswer(job, n);
  if (waiting) {
    state.answerQueue = state.answerQueue.filter((entry) => entry !== waiting);
    const wasLaunching = state.answerLaunching.delete(waiting); // launchWaitingAnswer sees the delete and does not launch
    rememberAnswer(job, n, { state: "cancelled", error: null, max_chars: waiting.maxChars });
    answerDropped(waiting);
    if (wasLaunching) drainAnswerQueue(); // the place it held is free
    return true;
  }
  const run = [...state.answerRuns.values()].find((candidate) => candidate.job === job && candidate.options.answer === n);
  if (!run || run.exited) return false;
  run.cancelled = true;
  if (run.child) terminate(run.child);
  return true;
}

/** An answer run is over (or was never started): it leaves the lane, a failure or a cancel is remembered, and the next waiting request may start. */
function endAnswerRun(run: ActiveRun, outcome: RunState, error: ErrorWord): void {
  state.answerRuns.delete(run.runId);
  const n = run.options.answer;
  if (n !== undefined && (outcome === "failed" || outcome === "cancelled")) rememberAnswer(run.job, n, { state: outcome, error, max_chars: run.maxChars ?? ANSWER_DEFAULT_CHARS });
  const entry = launchedAnswers.get(run);
  launchedAnswers.delete(run);
  if (n !== undefined && error === "could-not-start") {
    if (entry) answerDropped(entry); // the child never started and nothing was billed: what its caller reserved (the panel's daily slot) goes back
  } else if (n !== undefined) {
    checkDraftAfterRun(run.job, n);
  }
  drainAnswerQueue();
}

/**
 * `jf answer-status` once, whatever the run's outcome, and nobody waits for it: it holds the comp scan and the deletion of a draft that touches the figure, and a draft of a
 * failed, timed-out or cancelled run is otherwise scanned only when someone polls. A failure is logged by words alone (never jf's output, which may name a path) and never thrown.
 */
function checkDraftAfterRun(job: string, n: number): void {
  const failed = (): void => console.error(`the check of answer ${n} of ${job} after its run did not complete`);
  runJf(["answer-status", job, String(n)]).then((done) => {
    if (done.code !== 0) failed();
  }, failed);
}

/** Start one answer run now, in the lane. False when it could not start (no claude, or the spawn failed); nothing is left in the lane then. */
function launchAnswer(entry: AnswerEntry): { runId: string; startedAt: string } | null {
  const bin = resolveClaude();
  if (bin === null) return null;
  const runId = newRunId();
  const run: ActiveRun = {
    runId, entryId: runId, target: null, handoff: null, listed: false, pidInfo: null, startedAt: null,
    kind: "answer", maxChars: entry.maxChars, job: entry.job, via: entry.via, options: { answer: entry.n }, child: null, exited: false, cancelled: false, timedOut: false, allowedNext: [], profile: DEFAULT_TAILOR_PROFILE, seeds: null, before: null, counter: null,
    query: null, scoredBefore: null, suggestedBefore: null, origin: null, logName: null, steps: { steps: [], dropped: 0 }, lastEventAt: null, cleanup: () => undefined,
  };
  state.answerRuns.set(runId, run);
  launchedAnswers.set(run, entry);
  try {
    launch(run, entry.cfg, bin);
  } catch {
    state.answerRuns.delete(runId);
    return null;
  }
  return { runId, startedAt: run.startedAt ?? new Date().toISOString() };
}

/** What a launched answer run was asked by, so a child that fails to start after the request was accepted can hand back what its caller reserved. */
const launchedAnswers = new WeakMap<ActiveRun, AnswerEntry>();

/** A waiting request that will not run: it ends failed (`could-not-start`) and gives back what it reserved. */
function failWaitingAnswer(entry: AnswerEntry): void {
  rememberAnswer(entry.job, entry.n, { state: "failed", error: "could-not-start", max_chars: entry.maxChars });
  answerDropped(entry);
}

/** Whether a request that waited may still start: the job is still there and in a status that takes an answer, and the runner is available (branch, settings, claude) as a new start would find it. */
async function answerStillAllowed(entry: AnswerEntry): Promise<boolean> {
  try {
    const found = (await getData()).jobs.find((job) => job.id === entry.job);
    if (!found || !ANSWER_JOB_STATUSES.includes(found.status)) return false;
    return (await availability("answer", entry.cfg, entry.job)).available;
  } catch {
    return false;
  }
}

/** Check one waiting request again, then start it; a request that is no longer allowed ends failed and the next one gets the place. Never throws. */
async function launchWaitingAnswer(entry: AnswerEntry): Promise<void> {
  const allowed = await answerStillAllowed(entry);
  if (!state.answerLaunching.delete(entry)) return; // dropped while it was checked (shutdown, tests): its caller already has its reservation back
  if (allowed && !documentsBeingDrafted(entry.job) && launchAnswer(entry) !== null) return;
  failWaitingAnswer(entry);
  drainAnswerQueue();
}

/**
 * Start waiting answer requests while a place is free, first in, first out. Each is checked again first (the owner may have left the branch, or the job closed, since it was queued),
 * and holds its place while it is. One whose job began drafting meanwhile, that is no longer allowed or that cannot start ends failed and gives back what it reserved.
 */
function drainAnswerQueue(): void {
  while (state.answerQueue.length > 0 && answerPlacesUsed() < ANSWER_PARALLEL) {
    const entry = state.answerQueue.shift() as AnswerEntry;
    if (documentsBeingDrafted(entry.job)) {
      failWaitingAnswer(entry);
      continue;
    }
    state.answerLaunching.add(entry);
    launchWaitingAnswer(entry).catch(() => undefined);
  }
}

/** Empty the waiting list (shutdown, tests): every request's caller gets its reservation back, those being checked included (they do not launch afterwards). */
function dropAnswerQueue(): void {
  const entries = [...state.answerQueue, ...state.answerLaunching];
  state.answerQueue = [];
  state.answerLaunching = new Set();
  for (const entry of entries) answerDropped(entry);
}

/** `jf answer-request`: write the request file (the question on stdin, never on a command line) and take its number, or say why not in words for the caller. */
async function mintAnswer(job: string, question: string, maxChars: number, via: RunVia, hooks: StartHooks): Promise<number | string> {
  try {
    const done = await runJf(["answer-request", job, "--max-chars", String(maxChars)], { stdin: question, via: jfVia({ via }) });
    if (done.code !== 0) {
      if (done.code === JF_ERROR_EXIT && done.stderr.includes(JF_QUESTION_WITHHELD)) hooks.onWithheld?.(); // the refusal is `jf` exit 2 with that sentence; the text alone is not enough
      const why = safeStderr(done.stderr).replace(/^error:\s*/i, "").trim().replace(/\.$/, "");
      return `Claude could not be started: ${why === "" ? "the answer request could not be set up" : why}.`;
    }
    const minted = /^([1-9][0-9]?)\s*$/.exec(done.stdout);
    return minted === null ? ANSWER_SETUP_FAILED : Number(minted[1]);
  } catch {
    return ANSWER_SETUP_FAILED;
  }
}

/**
 * Start one answer run, or queue it. The lane is its own: two runs at once, a waiting list of ten, and nothing here asks or changes anything the other kinds use.
 * Every refusal that can be known is made before `jf answer-request` mints a number (one of the job's 99, which a refusal after the mint would burn), and the seat is
 * taken before the first await, so two requests cannot both take the last one. A refusal after the mint is rare (the job began drafting) and leaves a request file with no draft.
 * `hooks.onDropped` fires only for a request that was queued (the caller got a 202 and its slot) and then never ran; a request refused here is its caller's to give back.
 */
async function startAnswerRun(cfg: LocalConfig, jobRaw: unknown, via: RunVia, options: StartOptions, hooks: StartHooks): Promise<StartResult> {
  if (typeof jobRaw !== "string" || !JOB_REF.test(jobRaw)) return startFailure(400, "job is not a valid job reference");
  const { question, maxChars: wanted } = options;
  if (typeof question !== "string" || question.trim() === "") return startFailure(400, "question must be text");
  if (question.length > ANSWER_MAX_QUESTION) return startFailure(400, `question is longer than ${ANSWER_MAX_QUESTION} characters`);
  const maxChars = wanted === undefined ? ANSWER_DEFAULT_CHARS : wanted;
  if (typeof maxChars !== "number" || !Number.isInteger(maxChars) || maxChars < ANSWER_MIN_CHARS || maxChars > ANSWER_MAX_CHARS) {
    return startFailure(400, `max_chars must be a whole number from ${ANSWER_MIN_CHARS} to ${ANSWER_MAX_CHARS}`);
  }
  const job = jobRaw;
  if (answerSeatsTaken() >= ANSWER_PARALLEL + MAX_ANSWER_QUEUE) return startFailure(409, ANSWER_FULL);
  if (documentsBeingDrafted(job)) return startFailure(409, ANSWER_DRAFTING);
  state.answerPending += 1; // the seat is held until this call has run or queued the request
  try {
    let found: { status: string };
    try {
      const jobs = (await getData()).jobs;
      const match = jobs.find((j) => j.id === job);
      if (!match) return startFailure(404, "job not found");
      found = match;
    } catch {
      return startFailure(422, ANSWER_COULD_NOT_START);
    }
    if (!ANSWER_JOB_STATUSES.includes(found.status)) return startFailure(422, `${KINDS.answer.label} needs the job in ${ANSWER_JOB_STATUSES.join(", ")}; it is ${found.status}.`);
    const avail = await availability("answer", cfg, job);
    if (!avail.available) return startFailure(422, [avail.reason, avail.hint].filter(Boolean).join(" "));
    const minted = await mintAnswer(job, question, maxChars, via, hooks);
    if (typeof minted === "string") return startFailure(422, minted);
    if (documentsBeingDrafted(job)) return startFailure(409, ANSWER_DRAFTING);
    const entry: AnswerEntry = { cfg, job, n: minted, via, maxChars, hooks };
    const base: RunStatus = { ...IDLE, kind: "answer", job, via, answer: minted, state: "running", started_at: new Date().toISOString(), target: null };
    if (state.answerQueue.length === 0 && answerPlacesUsed() < ANSWER_PARALLEL) {
      const launched = launchAnswer(entry);
      if (launched === null) return startFailure(422, ANSWER_COULD_NOT_START);
      return { ok: true, status: { ...base, run_id: launched.runId, entry_id: launched.runId, started_at: launched.startedAt } };
    }
    state.answerQueue.push(entry);
    const position = state.answerQueue.length;
    return { ok: true, status: { ...base, state: "queued", started_at: null, queue_position: position } };
  } finally {
    state.answerPending -= 1;
  }
}

/** Called when the server is going down: every child and everything it started must not outlive it. */
export function shutdownRunner(): void {
  const runs = allRuns();
  for (const run of runs) {
    run.cancelled = true; // a start still under way stops at its next step
    if (run.child) signalGroup(run.child, "SIGKILL");
  }
  // Every child is down before any cleanup runs, and each cleanup is its own try: one that throws leaves neither another child nor the queue nor the pid file behind.
  runCleanups([
    ...runs.map((run) => run.cleanup), // a find run's files go even before its child exists (the id may already be minted)
    dropQueue, // a queued request never runs: what its caller reserved goes back
    dropAnswerQueue, // and so does a waiting answer request
    () => { if (state.pidFile !== null) removeFile(state.pidFile); },
  ]);
  state.pidFile = null;
}

/** A listener replaces Node's default action for a signal, so when this handler is the only one it re-raises the signal. */
export const shouldReraise = (listenerCount: number): boolean => listenerCount === 1;

const SHUTDOWN_SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"] as const;

export function onShutdownSignal(signal: (typeof SHUTDOWN_SIGNALS)[number]): void {
  shutdownRunner();
  if (!shouldReraise(process.listenerCount(signal))) return;
  process.off(signal, signalHandlers[signal]);
  process.kill(process.pid, signal);
}

export const signalHandlers = {
  SIGTERM: () => onShutdownSignal("SIGTERM"),
  SIGINT: () => onShutdownSignal("SIGINT"),
  SIGHUP: () => onShutdownSignal("SIGHUP"),
};

/**
 * The child is in its own process group, so a stop signal to the server's group no longer reaches it by itself:
 * these handlers kill the child's group first. Registered once per process, whatever number of module copies load.
 * A hard kill of the server skips them; the pid file is how the next start finds the leftover.
 */
export function hookShutdown(): void {
  if (state.hooked) return;
  state.hooked = true;
  for (const signal of SHUTDOWN_SIGNALS) process.on(signal, signalHandlers[signal]);
  process.on("exit", shutdownRunner);
}
hookShutdown();
