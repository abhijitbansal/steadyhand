/** One run's environment, log files and result parsing: the child's environment, log trimming and opening, the result event and its markers, the masked tail, the Doctor's result file, draft progress. Like runner.ts it needs code-owner review. */
import path from "node:path";
import { chmodSync, lstatSync, mkdirSync, openSync, readdirSync, statSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { type LocalConfig } from "./config";
import { childEnv, maskOutput } from "./jf";
import { APPLY_BASH_TIMEOUT_MS, DOCTOR_QUERY, emailStatusTargets, type RunKind, TAILOR_DRAFT_FILES } from "./runner-config";
import { type DoctorGmail, writeDoctorLast } from "./runner-doctor";
import { removeFile } from "./runner-process";
import { type ActiveRun, allRuns, applyStateFile, isFile, APPLY_SAID, type ApplyReason, type Outcome, runsDir, type RunStatus, type RunVia } from "./runner-state";

const DRAFT_FILES = TAILOR_DRAFT_FILES;
const KEEP_LOGS = 10;
/** The Doctor's logs are kept apart from the others' ten: a daily check must not push the logs of a tailor or find run out. */
const KEEP_DOCTOR_LOGS = 2;
/** The answer runs' logs are kept apart too (up to twenty runs a day), and the form-plan runs' the same way. */
const KEEP_ANSWER_LOGS = 10;
const KEEP_FORM_PLAN_LOGS = 10;
const KEEP_APPLY_LOGS = 10;
/** What is kept of a child's stderr: the last bytes, written to the log when the run ends. */
export const STDERR_TAIL_BYTES = 4096;
const TAIL_LINES = 6;

const STRIPPED_ENV = /^(CLAUDECODE|CLAUDE_CODE_.*)$/;

/** The child's environment: `jf`'s, plus the run kind and job that the Bash hook (runner_bash_guard.py) reads. */
export function runEnv(cfg: LocalConfig, run: ActiveRun, counter: { nonce: string; file: string } | null): Record<string, string> {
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
  // form-plan: which plan of the job this run makes; the hook allows only that number's files and commands. The form is in the request file, never here.
  const formPlan: Record<string, string> = run.kind === "form-plan" && run.options.formPlan !== undefined ? { JF_RUN_FORM_PLAN: String(run.options.formPlan) } : {};
  // apply: which run of the job this is, and the state file the hook and `jf apply-run` read. Claude can read neither the file nor its folder. Both Bash limits: one wait is nine minutes.
  const apply: Record<string, string> = run.kind === "apply" && run.options.apply !== undefined
    ? { JF_RUN_APPLY: String(run.options.apply), JF_RUN_APPLY_STATE: applyStateFile(cfg, run.job, run.options.apply), BASH_DEFAULT_TIMEOUT_MS: String(APPLY_BASH_TIMEOUT_MS), BASH_MAX_TIMEOUT_MS: String(APPLY_BASH_TIMEOUT_MS) }
    : {};
  return { ...env, JF_RUN_KIND: run.kind, JF_RUN_JOB: run.job, ...email, ...find, ...doctor, ...answer, ...formPlan, ...apply };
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
  const all = readdirSync(dir).filter((n) => /^(tailor|check-email|find-jobs|doctor|answer|form-plan|apply)-.+\.log$/.test(n));
  const active = new Set(allRuns().map((run) => run.logName).filter((name): name is string => name !== null));
  const own = (name: string): boolean => name.startsWith("doctor-") || name.startsWith("answer-") || name.startsWith("form-plan-") || name.startsWith("apply-");
  const doctor = kind === "doctor";
  const answer = kind === "answer";
  const formPlan = kind === "form-plan";
  trimLogs(dir, all.filter((n) => !own(n)), doctor || answer || formPlan || kind === "apply" ? KEEP_LOGS : KEEP_LOGS - 1, active);
  trimLogs(dir, all.filter((n) => n.startsWith("doctor-")), doctor ? KEEP_DOCTOR_LOGS - 1 : KEEP_DOCTOR_LOGS, active);
  trimLogs(dir, all.filter((n) => n.startsWith("answer-")), answer ? KEEP_ANSWER_LOGS - 1 : KEEP_ANSWER_LOGS, active); // twenty a day must not push a tailor or find log out of the ten
  trimLogs(dir, all.filter((n) => n.startsWith("form-plan-")), formPlan ? KEEP_FORM_PLAN_LOGS - 1 : KEEP_FORM_PLAN_LOGS, active);
  trimLogs(dir, all.filter((n) => n.startsWith("apply-")), kind === "apply" ? KEEP_APPLY_LOGS - 1 : KEEP_APPLY_LOGS, active);
  return dir;
}

/** A side-lane run's log name carries its number (an answer's or a plan's): two runs of one job may start in the same millisecond. */
export function openLog(cfg: LocalConfig, kind: RunKind, job: string, via: RunVia, laneN?: number): { fd: number; name: string } {
  const dir = prepareLogDir(cfg, kind);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const name = laneN !== undefined ? `${kind}-${job}-${laneN}-${stamp}.log` : `${kind}-${job}-${stamp}.log`;
  const file = path.join(dir, name);
  const fd = openSync(file, "wx", 0o600);
  chmodSync(file, 0o600);
  writeSync(fd, `# via: ${via}\n`); // the log header: which door started the run
  return { fd, name };
}

interface ClaudeResult { cost: number | null; isError: boolean; subtype: string; text: string }

/** The final `result` event of the stream (null when the run ended without one): cost, error flag, subtype and the model's final text. */
export function parseResultEvent(event: Record<string, unknown> | null): ClaudeResult {
  if (event === null) return { cost: null, isError: false, subtype: "", text: "" };
  const cost = typeof event.total_cost_usd === "number" ? event.total_cost_usd : typeof event.cost_usd === "number" ? event.cost_usd : null;
  return { cost, isError: event.is_error === true, subtype: typeof event.subtype === "string" ? event.subtype : "", text: typeof event.result === "string" ? event.result : "" };
}

export function resultMarker(text: string, word = "TAILOR_RESULT"): Outcome {
  const marks = [...text.matchAll(new RegExp(`^${word}: (ok|failed)\\b`, "gm"))];
  const last = marks.at(-1)?.[1];
  return last === "ok" ? "ok" : last === "failed" ? "failed" : "unknown";
}

/** What the end of an apply run says, as one fixed word: a limit, `finished`, or the reason its last line names. Null for anything else: the model's own words go nowhere. */
export function applySaid({ subtype, text, isError }: ClaudeResult): ApplyReason | null {
  if (/budget|max_turns/i.test(subtype)) return "limit";
  const last = isError ? undefined : [...text.matchAll(/^APPLY_RUN_RESULT: (?:ok|stopped ([a-z-]{1,20}))[ \t]*$/gm)].at(-1);
  if (last === undefined) return null;
  return last[1] === undefined ? "finished" : (APPLY_SAID.find((word) => word === last[1]) ?? null);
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

export function draftFiles(cfg: LocalConfig, job: string): string[] {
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

export const tailOf = (text: string, cfg: LocalConfig): string[] =>
  text.split("\n").map((l) => l.trim()).filter(Boolean).slice(-TAIL_LINES).map((line) => maskDisplay(line, cfg));

export const RESULT_LINE = /^CHECK_EMAIL_RESULT: .*$/gm;

/** Save a Doctor run's result where the Doctor page reads it. False when there is no valid result or it could not be saved: a check that left no trace is not a check, so that run fails. */
export function saveDoctorResult(cfg: LocalConfig, block: { gmail: DoctorGmail } | null): boolean {
  if (block === null) return false;
  try {
    writeDoctorLast(runsDir(cfg), block.gmail);
    return true;
  } catch {
    return false; // the run's status says no-result; the folder is the owner's to look at
  }
}

export const linkJobOf = (run: Pick<ActiveRun, "linkJob">): Pick<RunStatus, "link_job"> => (run.linkJob === undefined ? {} : { link_job: run.linkJob });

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
