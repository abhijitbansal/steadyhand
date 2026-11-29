/**
 * What the manager keeps of a doctor run (the daily billed check of Claude and Gmail). The model's whole final message is one line,
 * `DOCTOR_RESULT: {"claude": true, "gmail": "ok" | "unavailable"}`, read strictly: any other text, key, value or count is no result at all.
 * A result is saved as `<runs folder>/doctor-last.json` (time, `claude: true`, the Gmail word) for the Doctor page (doctor-route.ts reads it back).
 * Nothing the model wrote besides the Gmail word is kept: no subject, sender or count, and no free text.
 *
 * Also the daily schedule's marker, `<runs folder>/doctor-started.json` (`{at}`): when a check was last started, so a check that left no
 * result is not started again every 15 minutes by a restarted server. Both files are private, written whole to a new name and renamed.
 */
import { randomBytes } from "node:crypto";
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs";
import path from "node:path";
import { hasDuplicateKeys } from "./runner-email";
import { removeFile } from "./runner-process";

/** The file the last result is saved in. */
export const DOCTOR_LAST_FILE = "doctor-last.json";
/** The file the schedule saves the time of its last start in. */
export const DOCTOR_STARTED_FILE = "doctor-started.json";

/** What the last billed Doctor run found: when, that Claude answered, and whether Gmail did. */
export interface DoctorBilled {
  at: string;
  claude: true;
  gmail: "ok" | "unavailable";
}

export type DoctorGmail = DoctorBilled["gmail"];

/** The whole message is this one line. No multi-line flag: a line among other lines, or text before or after it, does not match. */
const RESULT = /^DOCTOR_RESULT: (.*)$/;
const KEYS = ["claude", "gmail"] as const;
const PRIVATE_FILE_MODE = 0o600;
const PRIVATE_DIR_MODE = 0o700;
const TEMP_NAME_BYTES = 8;
/** The most a file of this module may hold when read back; both hold under a hundred bytes. */
const MAX_FILE_BYTES = 4096;
/** The only shape of time either file may hold (`new Date().toISOString()`, with or without milliseconds): free text never rides this field. */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isGmailWord = (value: unknown): value is DoctorGmail => value === "ok" || value === "unavailable";

/** A strict ISO time that is also a real date. */
export const isStrictTime = (value: unknown): value is string => typeof value === "string" && ISO_TIME.test(value) && !Number.isNaN(Date.parse(value));

/** True when the object has exactly these keys, no more and no fewer. */
export const hasExactlyKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
};

/** The Gmail word of a message that is exactly one valid result line, else null (the run is then "no result"). */
export function parseDoctorResult(text: string): { gmail: DoctorGmail } | null {
  const found = RESULT.exec(text.trim());
  if (!found) return null;
  let raw: unknown;
  try {
    if (hasDuplicateKeys(found[1])) return null;
    raw = JSON.parse(found[1]);
  } catch {
    return null;
  }
  if (!isRecord(raw) || !hasExactlyKeys(raw, KEYS)) return null;
  return raw.claude === true && isGmailWord(raw.gmail) ? { gmail: raw.gmail } : null;
}

/** `<date>-doctor-<8 hex>`: the run id, which stands where a job id stands for the other kinds (it is a valid JOB_REF). The date is the local day. */
export function newDoctorRunId(now: Date = new Date()): string {
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part, i) => String(part).padStart(i === 0 ? 4 : 2, "0")).join("-");
  return `${day}-doctor-${randomBytes(4).toString("hex")}`;
}

/**
 * `fsync` of a folder, so a rename in it survives a crash. Best effort: a folder that cannot be opened or synced (some file systems refuse) is not an
 * error, because the file itself is already written and synced. True when the folder was synced.
 */
export function syncDirectory(dir: string): boolean {
  let fd: number | null = null;
  try {
    fd = openSync(dir, constants.O_RDONLY);
    fsyncSync(fd);
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/**
 * Save an object as `<dir>/<name>`: written whole to a new private file next to the target (never following a link: `wx` creates it), synced, renamed
 * over the target, and the folder synced. A reader sees the old file or the new one, and a link planted at the target's name is replaced, not
 * written through. A folder that does not exist is made first (private, 0700). Throws when it cannot, leaving no temporary file.
 */
function writePrivateJson(dir: string, name: string, body: object): void {
  mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR_MODE }); // the runs folder may not exist yet (a first check before any other run); an existing one is left as it is
  const temp = path.join(dir, `${name}.${randomBytes(TEMP_NAME_BYTES).toString("hex")}.tmp`);
  let fd: number | null = null;
  try {
    fd = openSync(temp, "wx", PRIVATE_FILE_MODE);
    fchmodSync(fd, PRIVATE_FILE_MODE); // the open mode is subject to the umask
    writeSync(fd, `${JSON.stringify(body)}\n`);
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(temp, path.join(dir, name));
    syncDirectory(dir);
  } catch (error) {
    if (fd !== null) closeSync(fd);
    removeFile(temp);
    throw error;
  }
}

/** Save the result of a finished check where the Doctor page reads it. Throws when it cannot. */
export function writeDoctorLast(dir: string, gmail: DoctorGmail, now: Date = new Date()): void {
  const body: DoctorBilled = { at: now.toISOString(), claude: true, gmail };
  writePrivateJson(dir, DOCTOR_LAST_FILE, body);
}

/** Save the time the schedule started a check. Throws when it cannot. */
export function writeDoctorStarted(dir: string, now: Date = new Date()): void {
  writePrivateJson(dir, DOCTOR_STARTED_FILE, { at: now.toISOString() });
}

/** Take the started marker back (the schedule's check was refused). A marker that is not there is not an error; one that cannot be removed is. */
export function removeDoctorStarted(dir: string): void {
  try {
    unlinkSync(path.join(dir, DOCTOR_STARTED_FILE));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  syncDirectory(dir);
}

/**
 * The JSON object in `<dir>/<name>`, or null when there is none or it is not ours to read: opened without following a link, only a plain file of at
 * most 4 KB, strict JSON without a repeated key, and an object. Callers check the keys.
 */
export function readDoctorRecord(dir: string, name: string): Record<string, unknown> | null {
  let fd: number | null = null;
  try {
    fd = openSync(path.join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW);
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > MAX_FILE_BYTES) return null;
    const text = readFileSync(/*turbopackIgnore: true*/ fd, "utf8"); // an open descriptor, not a path: nothing for the bundler to trace
    if (hasDuplicateKeys(text)) return null;
    const raw: unknown = JSON.parse(text);
    return isRecord(raw) ? raw : null;
  } catch {
    return null; // no file yet, or one that is not ours to read
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** The time in the started marker, or null when there is no marker or it is not exactly `{at: strict ISO time}`. */
export function readDoctorStarted(dir: string): string | null {
  const raw = readDoctorRecord(dir, DOCTOR_STARTED_FILE);
  return raw !== null && hasExactlyKeys(raw, ["at"]) && isStrictTime(raw.at) ? raw.at : null;
}
