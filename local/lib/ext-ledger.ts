/**
 * The files the panel's routes keep in the runs folder: the daily-cap ledger of billed runs (`ext-runs.log`, one `YYYY-MM-DD`
 * line per run the panel started), the daily-cap ledger of pages it added as candidates (`ext-pages.log`, one line per add)
 * and the Approve log (`approve-ext.log`, one line per Approve the panel made).
 *
 * A cap must fail CLOSED: a slot is reserved (one appended line) BEFORE the work starts, and when the ledger cannot be read or
 * written for any reason the work does not start. Every file is opened without following a link, only as a plain single-link
 * file, with mode 0600, so a planted symlink or hard link cannot make the manager overwrite another file. A ledger keeps only
 * today's lines: a reservation drops the lines of past days, so the file stays far below the size the reader accepts.
 */
import { chmodSync, closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import path from "node:path";
import type { LocalConfig } from "./config";
import { runLogDir } from "./runner";

export const EXT_RUN_LEDGER = "ext-runs.log";
export const PAGE_LEDGER = "ext-pages.log";
export const APPROVE_LOG = "approve-ext.log";
export const DEFAULT_RUNS_PER_DAY = 8;
export const MAX_RUNS_PER_DAY = 100;
export const RUNS_ENV = "JF_EXT_RUNS_PER_DAY";
export const DEFAULT_PAGES_PER_DAY = 50;
export const MAX_PAGES_PER_DAY = 500;
export const PAGES_ENV = "JF_EXT_PAGES_PER_DAY";
/** Answer drafts the panel starts, counted apart from the billed runs above (owner decision 2026-11-27): their own file and their own limit. */
export const ANSWER_LEDGER = "ext-answers.log";
export const DEFAULT_ANSWERS_PER_DAY = 20;
export const MAX_ANSWERS_PER_DAY = 100;
export const ANSWERS_ENV = "JF_EXT_ANSWERS_PER_DAY";
/**
 * Edits the panel sends to the answer check (`/api/ext/answer-check`), counted apart from the drafts above (the orchestrator's call, parked for the owner in docs/decisions-pending.md 2026-11-28; the cap bounds guessing at the comp figure through a held check, it does not remove it): each check runs `jf answer-edit`,
 * whose answer says `held` for the one text that touches the comp figure, so a check is a guess. Every check takes one slot BEFORE `jf` runs and never gives it back.
 */
export const ANSWER_CHECK_LEDGER = "ext-answer-checks.log";
export const DEFAULT_ANSWER_CHECKS_PER_DAY = 60;
export const MAX_ANSWER_CHECKS_PER_DAY = 500;
export const ANSWER_CHECKS_ENV = "JF_EXT_ANSWER_CHECKS_PER_DAY";
/** Form plans the panel starts (Plan with Claude), counted apart from the billed runs and the answer drafts above: their own file and their own limit. Each is a billed run of at most $1.50. */
export const FORM_PLAN_LEDGER = "ext-form-plans.log";
export const DEFAULT_FORM_PLANS_PER_DAY = 20;
export const MAX_FORM_PLANS_PER_DAY = 100;
export const FORM_PLANS_ENV = "JF_EXT_FORM_PLANS_PER_DAY";
/** Applications the panel starts (Apply with Claude), with their own file and their own limit. Each is a billed run of at most $5. */
export const APPLY_LEDGER = "ext-applies.log";
export const DEFAULT_APPLIES_PER_DAY = 10;
export const MAX_APPLIES_PER_DAY = 50;
export const APPLIES_ENV = "JF_EXT_APPLIES_PER_DAY";
/** Bank entries the panel adds for a question with no bank entry (owner request 2026-11-28): nothing is billed, but each is a write to the bank. */
export const BANK_ADD_LEDGER = "ext-bank-adds.log";
export const DEFAULT_BANK_ADDS_PER_DAY = 30;
export const MAX_BANK_ADDS_PER_DAY = 200;
export const BANK_ADDS_ENV = "JF_EXT_BANK_ADDS_PER_DAY";
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const MAX_LOG_BYTES = 256 * 1024;
const APPROVE_LINES_KEPT = 200;

/** `limit` a day; `invalid` when the variable is set but is not a whole number (the limit is then 0: fail closed). */
export type RunCap = { limit: number; invalid: boolean };

type Env = Readonly<Record<string, string | undefined>>;

/**
 * Unset: the default. A whole number (spaces around it are fine): that many, at most `max`; 0 turns the panel's work off. Anything
 * else that is set (negative, signed, decimal, exponent, hex, empty) is a mistake, and a mistake in a limit means none.
 */
function dailyCap(env: Env, name: string, fallback: number, max: number): RunCap {
  const raw = env[name];
  if (raw === undefined) return { limit: fallback, invalid: false };
  const text = raw.trim();
  if (!/^\d{1,6}$/.test(text)) return { limit: 0, invalid: true };
  return { limit: Math.min(Number(text), max), invalid: false };
}

/** Billed runs a day (JF_EXT_RUNS_PER_DAY, default 8, at most 100). */
export const runsPerDay = (env: Env = process.env): RunCap => dailyCap(env, RUNS_ENV, DEFAULT_RUNS_PER_DAY, MAX_RUNS_PER_DAY);

/** Pages added as candidates from the panel a day (JF_EXT_PAGES_PER_DAY, default 50, at most 500): nothing is billed, but each add stores page text. */
export const pagesPerDay = (env: Env = process.env): RunCap => dailyCap(env, PAGES_ENV, DEFAULT_PAGES_PER_DAY, MAX_PAGES_PER_DAY);

/** Answer drafts started from the panel a day (JF_EXT_ANSWERS_PER_DAY, default 20, at most 100; 0 or a bad value turns them off). Each is a billed run of at most one dollar, counted in `ANSWER_LEDGER`. */
export const answersPerDay = (env: Env = process.env): RunCap => dailyCap(env, ANSWERS_ENV, DEFAULT_ANSWERS_PER_DAY, MAX_ANSWERS_PER_DAY);

/** Form plans started from the panel a day (JF_EXT_FORM_PLANS_PER_DAY, default 20, at most 100; 0 or a bad value turns them off), counted in `FORM_PLAN_LEDGER`. */
export const formPlansPerDay = (env: Env = process.env): RunCap => dailyCap(env, FORM_PLANS_ENV, DEFAULT_FORM_PLANS_PER_DAY, MAX_FORM_PLANS_PER_DAY);

/** Apply runs started from the panel a day (JF_EXT_APPLIES_PER_DAY, default 10, at most 50; 0 or a bad value turns them off), counted in `APPLY_LEDGER`. */
export const appliesPerDay = (env: Env = process.env): RunCap => dailyCap(env, APPLIES_ENV, DEFAULT_APPLIES_PER_DAY, MAX_APPLIES_PER_DAY);

/** Answer checks the panel makes a day (JF_EXT_ANSWER_CHECKS_PER_DAY, default 60, at most 500; 0 or a bad value turns them off). Nothing is billed, but each is a guess at the comp figure, counted in `ANSWER_CHECK_LEDGER`. */
export const answerChecksPerDay = (env: Env = process.env): RunCap => dailyCap(env, ANSWER_CHECKS_ENV, DEFAULT_ANSWER_CHECKS_PER_DAY, MAX_ANSWER_CHECKS_PER_DAY);

/** Bank entries added from the panel a day (JF_EXT_BANK_ADDS_PER_DAY, default 30, at most 200; 0 or a bad value turns them off), counted in `BANK_ADD_LEDGER`. */
export const bankAddsPerDay = (env: Env = process.env): RunCap => dailyCap(env, BANK_ADDS_ENV, DEFAULT_BANK_ADDS_PER_DAY, MAX_BANK_ADDS_PER_DAY);

/** Local calendar day, `YYYY-MM-DD`: the unit of the daily cap. */
export function dayKey(at: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

type Hooks = { append?: (fd: number, text: string) => void };
let hooks: Hooks = {};
/** Tests stand in for a disk that will not take the write. */
export function setLedgerTestHooks(next: Hooks = {}): void {
  hooks = next;
}

const fileIn = (cfg: LocalConfig, name: string): string => path.join(runLogDir(cfg), name);
const lines = (text: string): string[] => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

/** The lines of a plain file, [] when it does not exist yet, null when it is anything else or cannot be read. */
function readLines(file: string): string[] | null {
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.size > MAX_LOG_BYTES) return null;
    return lines(readFileSync(file, "utf8"));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : null;
  }
}

/** Opens a plain, single-link file for appending (created 0600 when absent). Throws for a link, a directory, a second link, or no permission. */
function openForAppend(file: string): number {
  mkdirSync(path.dirname(file), { recursive: true, mode: DIR_MODE });
  chmodSync(path.dirname(file), DIR_MODE);
  try {
    if (!lstatSync(file).isFile()) throw new Error("not a plain file");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const fd = openSync(file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, FILE_MODE);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink > 1) throw new Error("not a plain single-link file");
    fchmodSync(fd, FILE_MODE);
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function appendLine(file: string, text: string): void {
  const fd = openForAppend(file);
  try {
    if (hooks.append) hooks.append(fd, text);
    else writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

export type Reservation = "reserved" | "cap" | "unavailable";

/** Replaces the file with these lines through a temporary file and a rename. Best effort: the caller has already done what it had to. */
function rewriteLines(file: string, kept: readonly string[]): void {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, kept.map((day) => `${day}\n`).join(""), { mode: FILE_MODE, flag: "wx" });
    renameSync(temp, file);
  } catch {
    try {
      unlinkSync(temp);
    } catch {
      // nothing to clean
    }
  }
}

/**
 * Takes one slot of today's cap by appending `today` to the ledger BEFORE the work starts. "cap" when the day is full;
 * "unavailable" when the ledger cannot be read or written (the work must not start). Synchronous, so two requests cannot
 * both take the last slot. After the slot is taken, the lines of past days are dropped (the append is what has to succeed, so a
 * file that cannot be written still fails closed). `ledger` is the run ledger by default; the page ledger is the other one.
 */
export function reserveRun(cfg: LocalConfig, today: string, limit: number, ledger: string = EXT_RUN_LEDGER): Reservation {
  const file = fileIn(cfg, ledger);
  const days = readLines(file);
  if (days === null) return "unavailable";
  const todays = days.filter((day) => day === today);
  if (todays.length >= limit) return "cap";
  try {
    appendLine(file, `${today}\n`);
  } catch {
    return "unavailable";
  }
  if (todays.length < days.length) rewriteLines(file, [...todays, today]);
  return "reserved";
}

/** How many slots of today's cap the ledger holds (the panel-started runs of `today`), or null when the ledger cannot be read. Read-only. */
export function slotsUsed(cfg: LocalConfig, today: string, ledger: string = EXT_RUN_LEDGER): number | null {
  const days = readLines(fileIn(cfg, ledger));
  return days === null ? null : days.filter((day) => day === today).length;
}

/** Gives back the slot of work that did not start (the last line for today). If that cannot be written the slot stays used: the safe side. */
export function releaseRun(cfg: LocalConfig, today: string, ledger: string = EXT_RUN_LEDGER): void {
  const file = fileIn(cfg, ledger);
  const days = readLines(file);
  if (days === null) return;
  const at = days.lastIndexOf(today);
  if (at < 0) return;
  rewriteLines(file, [...days.slice(0, at), ...days.slice(at + 1)]);
}

const APPROVE_LINE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z) (\d{4}-\d{2}-\d{2}-[a-z0-9-]{1,120}) via: extension$/;

/** One line per Approve the panel made: when, which job, and where it came from. Never a link, a token or a file name. Best effort. */
export function recordApprove(cfg: LocalConfig, job: string, at: Date = new Date()): void {
  const file = fileIn(cfg, APPROVE_LOG);
  try {
    const kept = (readLines(file) ?? []).filter((line) => APPROVE_LINE.test(line)).slice(-APPROVE_LINES_KEPT);
    if (kept.length >= APPROVE_LINES_KEPT) writeFileSync(file, `${kept.join("\n")}\n`, { mode: FILE_MODE }); // a plain file (readLines checked); keeps the log short
    appendLine(file, `${at.toISOString()} ${job} via: extension\n`);
  } catch {
    // the record is a courtesy to the manager's status area; the approval itself is already decided
  }
}

/** When the panel last approved this job (an ISO time), or null. */
export function lastPanelApprove(cfg: LocalConfig, job: string): string | null {
  const found = (readLines(fileIn(cfg, APPROVE_LOG)) ?? []).map((line) => APPROVE_LINE.exec(line)).filter((m) => m !== null && m[2] === job).at(-1);
  return found ? found[1] : null;
}
