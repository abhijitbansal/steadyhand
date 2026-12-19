/** The side lanes of the runner (answer and form-plan): their waiting lists, memory of failed runs, request minting and refusal wording, the check after a run and the re-check of a waiting request. The lane run's own launch, drain and end are in runner-core.ts (they start and end runs); its cancel is in runner.ts. Like runner.ts it needs code-owner review. */
import { getData } from "./data";
import { runJf } from "./jf";
import { ANSWER_REFUSALS, FORM_PLAN_REFUSALS, knownRefusal } from "./lane-refusals";
import { availability } from "./runner-availability";
import { jfVia, type StartOptions } from "./runner-find-start";
import { type ActiveRun, type AnswerRunInfo, type FormPlanRunInfo, LANE_KINDS, type LaneEntry, type LaneInfo, type LaneKind, laneNumber, LANES, MAX_LANE_HISTORY, type RunVia, type StartHooks, state } from "./runner-state";

/** What `jf answer-request` says (jobfinder/answers.py `QUESTION_WITHHELD`; a drift test compares) when the question holds the comp figure, a bank literal or a grievance term. */
export const JF_QUESTION_WITHHELD = "the question holds text that may not be sent to a drafting run";
/** What `jf form-plan request` says (jobfinder/formplan_request.py `SENTENCES["withheld"]`; a drift test compares) when any label of the form holds text that may not be sent to a planning run (the whole request is refused; the panel's route keeps its daily slot). */
export const JF_FORM_PLAN_WITHHELD = "a label holds text that may not be sent to a planning run; the form was not planned";
const JF_ERROR_EXIT = 2; // `jf` exit code for an error (AGENTS.md Tooling); the withheld refusal is one

// ---- the side lanes: answer and form-plan -----------------------------------------------------------------------------------

const ANSWER_DEFAULT_CHARS = 600;
const ANSWER_MIN_CHARS = 100;
const ANSWER_MAX_CHARS = 2000;
/** The longest question a start takes (`jf answer-request` cuts it to 1000 and masks it). */
const ANSWER_MAX_QUESTION = 4000;
/** The largest form inventory a start takes, in bytes (`jf form-plan request` refuses more: MAX_BODY_BYTES in jobfinder/formplan_request.py). */
const FORM_PLAN_MAX_INVENTORY_BYTES = 512 * 1024;
export const DRAFTING = "This job's documents are being drafted; wait for that run to end.";
const SETUP_FAILED: Record<LaneKind, string> = {
  answer: "Claude could not be started: the answer request could not be set up.",
  "form-plan": "Claude could not be started: the plan request could not be set up.",
};
export const COULD_NOT_START = "Claude could not be started.";

type StartFailure = { ok: false; code: 400 | 404 | 409 | 422; error: string };
export const startFailure = (code: StartFailure["code"], error: string): StartFailure => ({ ok: false, code, error });

/** Seats of a lane: the places that run, the waiting list, and the starts that hold one and have not yet taken their place. */
export const seatsTaken = (kind: LaneKind): number => {
  const lane = state.lanes[kind];
  return lane.runs.size + lane.queue.length + lane.launching.size + lane.pending;
};
/** Places of a lane that run or are about to (a waiting request being checked holds one). */
export const placesUsed = (kind: LaneKind): number => state.lanes[kind].runs.size + state.lanes[kind].launching.size;

/** True while this job's documents are drafted or wait to be: an answer or a plan would read half-written drafts. */
export const documentsBeingDrafted = (job: string): boolean => [...state.runs.values()].some((run) => run.kind === "tailor" && run.job === job) || state.queue.some((entry) => entry.job === job);

const laneKey = (job: string, n: number): string => `${job}#${n}`;

/** A request that waits: in the list, or out of it and being checked once more before it launches. */
export const waitingEntry = (kind: LaneKind, job: string, n: number): LaneEntry | undefined => {
  const lane = state.lanes[kind];
  return lane.queue.find((entry) => entry.job === job && entry.n === n) ?? [...lane.launching].find((entry) => entry.job === job && entry.n === n);
};

/** The run of this job and number that is starting or running in the lane, if any. */
export const runningEntry = (kind: LaneKind, job: string, n: number): ActiveRun | undefined =>
  [...state.lanes[kind].runs.values()].find((run) => run.job === job && laneNumber(run) === n);

/** Remember a failed or cancelled run (the newest 50 of its lane): the files cannot say that a run did not finish, and the next poll should not wait for one that is gone. */
export function rememberLane(kind: LaneKind, job: string, n: number, info: LaneInfo): void {
  const history = state.lanes[kind].history;
  const key = laneKey(job, n);
  history.delete(key);
  history.set(key, info);
  while (history.size > MAX_LANE_HISTORY) {
    const oldest = history.keys().next();
    if (oldest.done === true) break;
    history.delete(oldest.value);
  }
}

/** Hand the caller back what it reserved for a waiting request that will not run. A caller's cleanup that throws must not stop the lane. */
export function laneDropped(entry: LaneEntry): void {
  try {
    entry.hooks.onDropped?.();
  } catch {
    // the caller's own cleanup failed: nothing more the runner can do for it
  }
}

/** What the lane knows of one run, or null: nothing in memory (a run that ended well, or a restart), so the files decide. */
function laneRun(kind: LaneKind, job: string, n: number): LaneInfo | null {
  const running = runningEntry(kind, job, n);
  if (running) return { state: "running", error: null, maxChars: running.maxChars };
  const waiting = waitingEntry(kind, job, n); // a request being checked once more before it launches still waits
  if (waiting) return { state: "queued", error: null, maxChars: waiting.maxChars };
  return state.lanes[kind].history.get(laneKey(job, n)) ?? null;
}

/** What the runner knows of one answer, or null: nothing in memory (a run that ended well, or a restart), so the files decide. */
export function answerRun(job: string, n: number): AnswerRunInfo | null {
  const info = laneRun("answer", job, n);
  return info === null ? null : { state: info.state, error: info.error, max_chars: info.maxChars ?? ANSWER_DEFAULT_CHARS };
}

/** What the runner knows of one form plan, or null: nothing in memory (a run that ended well, or a restart), so the files decide. */
export function formPlanRun(job: string, n: number): FormPlanRunInfo | null {
  const info = laneRun("form-plan", job, n);
  return info === null ? null : { state: info.state, error: info.error };
}

/** The number of the plan this job has waiting or running, or null: a second plan for one job is the caller's to refuse (the panel shows the first one's state). */
export function formPlanInFlight(job: string): number | null {
  const lane = state.lanes["form-plan"];
  const run = [...lane.runs.values()].find((candidate) => candidate.job === job);
  const waiting = [...lane.queue, ...lane.launching].find((entry) => entry.job === job);
  return (run ? laneNumber(run) : waiting?.n) ?? null;
}

/**
 * Remember that `jf` held this draft or plan (it answered `held` and has just deleted the files): the manager reads that from a status poll or from the applicant's edit as well as from
 * the end-of-run check, and the next poll would otherwise read none and show a failed run, and invite another billed run. Memory only: a manager restart forgets it (docs/local/form-plan-run.md).
 */
export const rememberAnswerHeld = (job: string, n: number, maxChars: number): void => rememberLane("answer", job, n, { state: "held", error: null, maxChars });
export const rememberFormPlanHeld = (job: string, n: number): void => rememberLane("form-plan", job, n, { state: "held", error: null, maxChars: null });

/** Forget a failed or cancelled answer: the applicant's own edit is now its draft, and the files say what it is. A waiting or running one is left alone. */
export function forgetAnswerRun(job: string, n: number): void {
  state.lanes.answer.history.delete(laneKey(job, n));
}

/** Forget a failed or cancelled plan: the files say what it is now. A waiting or running one is left alone. */
export function forgetFormPlanRun(job: string, n: number): void {
  state.lanes["form-plan"].history.delete(laneKey(job, n));
}

/**
 * Remove the folder of a waiting plan that was cancelled: `jf form-plan clear <job> <n>` removes only `form-plans/<n>/`, so an earlier plan of the same job stays.
 * Nobody waits for it; a failure is logged by words alone (jf's output may name a path) and never thrown.
 */
export function clearPlanFolder(job: string, n: number): void {
  const failed = (): void => console.error(`plan ${n} of ${job} could not be cleared after it was cancelled while waiting`);
  runJf(["form-plan", "clear", job, String(n)]).then((done) => {
    if (done.code !== 0) failed();
  }, failed);
}

/**
 * The manager's own check of a run's files, once, whatever the run's outcome, and nobody waits for it: it holds the comp scan and the deletion of a draft (or a plan) that touches the
 * figure, and the files of a failed, timed-out or cancelled run are otherwise scanned only when someone polls. An answer is checked by `jf answer-status`, a plan by `jf form-plan status`.
 * A failure is logged by words alone (never jf's output, which may name a path) and never thrown. When jf says `held` (it has just deleted the files), the lane remembers it: the files
 * are gone, so the next poll would otherwise read none and show a failed run, and invite another billed run, for a draft that touched the figure.
 */
export function checkAfterRun(kind: LaneKind, job: string, n: number, maxChars: number | null): void {
  const failed = (): void => console.error(`the check of ${kind === "answer" ? "answer" : "plan"} ${n} of ${job} after its run did not complete`);
  const args = kind === "answer" ? ["answer-status", job, String(n)] : ["form-plan", "status", job, String(n)];
  runJf(args).then((done) => {
    if (done.code !== 0) return failed();
    if (saysHeld(done.stdout)) rememberLane(kind, job, n, { state: "held", error: null, maxChars });
  }, failed);
}

/** Whether what `jf answer-status` or `jf form-plan status` printed is a hold (state `held`); anything else, JSON or not, is not. */
function saysHeld(stdout: string): boolean {
  try {
    const data: unknown = JSON.parse(stdout);
    return typeof data === "object" && data !== null && (data as { state?: unknown }).state === "held";
  } catch {
    return false;
  }
}

/** A waiting request that will not run: it ends failed (`could-not-start`) and gives back what it reserved. */
export function failWaiting(entry: LaneEntry): void {
  rememberLane(entry.kind, entry.job, entry.n, { state: "failed", error: "could-not-start", maxChars: entry.maxChars });
  laneDropped(entry);
}

/** Whether a request that waited may still start: the job is still there and in a status that takes this kind of run, and the runner is available (branch, settings, claude) as a new start would find it. */
export async function stillAllowed(entry: LaneEntry): Promise<boolean> {
  try {
    const found = (await getData()).jobs.find((job) => job.id === entry.job);
    if (!found || !LANES[entry.kind].statuses.includes(found.status)) return false;
    return (await availability(entry.kind, entry.cfg, entry.job)).available;
  } catch {
    return false;
  }
}

/** Empty the waiting lists (shutdown, tests): every request's caller gets its reservation back, those being checked included (they do not launch afterwards). */
export function dropLaneQueues(): void {
  for (const kind of LANE_KINDS) {
    const lane = state.lanes[kind];
    const entries = [...lane.queue, ...lane.launching];
    lane.queue = [];
    lane.launching = new Set();
    for (const entry of entries) laneDropped(entry);
  }
}

/**
 * The words for a refused request, the same form for both lanes: one fixed sentence of `jf`'s own that the lane's table knows (the withheld refusal included), or the lane's fixed
 * `SETUP_FAILED` sentence. Nothing else of `jf`'s stderr is forwarded: a system error names an absolute path (`lane-refusals.ts`).
 */
function refusalWords(kind: LaneKind, stderr: string): string {
  const known = kind === "answer" ? [`${JF_QUESTION_WITHHELD}; reword it`, ...ANSWER_REFUSALS] : [JF_FORM_PLAN_WITHHELD, ...FORM_PLAN_REFUSALS];
  const why = knownRefusal(stderr, known);
  return why === null ? SETUP_FAILED[kind] : `Claude could not be started: ${why}.`;
}

/** `jf answer-request`: write the request file (the question on stdin, never on a command line) and take its number, or say why not in words for the caller. */
async function mintAnswer(job: string, question: string, maxChars: number, via: RunVia, hooks: StartHooks): Promise<number | string> {
  try {
    const done = await runJf(["answer-request", job, "--max-chars", String(maxChars)], { stdin: question, via: jfVia({ via }) });
    if (done.code !== 0) {
      if (done.code === JF_ERROR_EXIT && done.stderr.includes(JF_QUESTION_WITHHELD)) hooks.onWithheld?.(); // the refusal is `jf` exit 2 with that sentence; the text alone is not enough
      return refusalWords("answer", done.stderr);
    }
    const minted = /^([1-9][0-9]?)\s*$/.exec(done.stdout);
    return minted === null ? SETUP_FAILED.answer : Number(minted[1]);
  } catch {
    return SETUP_FAILED.answer;
  }
}

/** `jf form-plan request`: write the masked request, hint and bank index (the inventory on stdin, never on a command line) and take the plan's number, or say why not in words for the caller. */
async function mintFormPlan(job: string, inventory: string, via: RunVia, hooks: StartHooks): Promise<number | string> {
  try {
    const done = await runJf(["form-plan", "request", job], { stdin: inventory, via: jfVia({ via }) });
    if (done.code !== 0) {
      if (done.code === JF_ERROR_EXIT && done.stderr.includes(JF_FORM_PLAN_WITHHELD)) hooks.onWithheld?.(); // a label withheld (the whole form is refused): the caller keeps its slot, as an answer's withheld question does
      return refusalWords("form-plan", done.stderr);
    }
    const minted = /^([1-9][0-9]?)\s*$/.exec(done.stdout);
    return minted === null ? SETUP_FAILED["form-plan"] : Number(minted[1]);
  } catch {
    return SETUP_FAILED["form-plan"];
  }
}

/** What a lane start needs once its own input is checked: the length an answer is limited to (null for a plan) and how to mint the request. */
interface LaneRequest { maxChars: number | null; mint: () => Promise<number | string> }

/** The 400 answer for an answer start's own input, or its request. A question is text of at most 4000 characters and the length a whole number from 100 to 2000 (default 600). */
export function answerRequest(job: string, options: StartOptions, via: RunVia, hooks: StartHooks): LaneRequest | StartFailure {
  const { question, maxChars: wanted } = options;
  if (typeof question !== "string" || question.trim() === "") return startFailure(400, "question must be text");
  if (question.length > ANSWER_MAX_QUESTION) return startFailure(400, `question is longer than ${ANSWER_MAX_QUESTION} characters`);
  const maxChars = wanted === undefined ? ANSWER_DEFAULT_CHARS : wanted;
  if (typeof maxChars !== "number" || !Number.isInteger(maxChars) || maxChars < ANSWER_MIN_CHARS || maxChars > ANSWER_MAX_CHARS) {
    return startFailure(400, `max_chars must be a whole number from ${ANSWER_MIN_CHARS} to ${ANSWER_MAX_CHARS}`);
  }
  return { maxChars, mint: () => mintAnswer(job, question, maxChars, via, hooks) };
}

/** The 400 answer for a form-plan start's own input, or its request. The inventory is text, not empty, at most 512 KB (`jf` checks its shape and the caps; the size is checked here so nothing larger takes a seat). */
export function formPlanRequest(job: string, options: StartOptions, via: RunVia, hooks: StartHooks): LaneRequest | StartFailure {
  const { inventory } = options;
  if (typeof inventory !== "string" || inventory.trim() === "") return startFailure(400, "inventory must be text");
  if (Buffer.byteLength(inventory, "utf8") > FORM_PLAN_MAX_INVENTORY_BYTES) return startFailure(400, `the form is larger than ${FORM_PLAN_MAX_INVENTORY_BYTES / 1024} KB`);
  return { maxChars: null, mint: () => mintFormPlan(job, inventory, via, hooks) };
}
