/**
 * What the manager keeps of a find-jobs run. The model's last line (`FIND_JOBS_RESULT: {...}`) is read strictly and is only ever a
 * claim: of its words only two flags survive, and notes that are cleaned (no address, mail address or domain; long numbers and
 * token-like runs masked) before they are shown. The counts come from the candidate file `jf` wrote (`candidates.json`), never from
 * the model, and no string of that file reaches the summary: numbers only.
 *
 * Also here: the parsers of what `jf` prints before a run (the run id, the alert query) and the cleanup of the run's scratch files.
 * `jf candidates finish` is the cleanup the runner calls; `cleanFindScratch` is the same list, synchronous, for the paths that cannot
 * wait for a child process (server shutdown) and as the fallback when `jf` itself cannot run.
 */
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import { maskOutput } from "./jf";
import { FIND_RUN_ID, FIND_SCRATCH_FILES, type FindMode } from "./runner-config";
import { hasDuplicateKeys, removeIfPresent } from "./runner-email";

const MARKER = /^FIND_JOBS_RESULT: (.*)$/gm;
const KEYS = ["candidates", "skipped", "gmail_unavailable", "notes"] as const;
const COUNT_MAX = 100_000;
const MAX_NOTES = 5;
const MAX_NOTE_LENGTH = 200;
/** The largest candidate file `jf` reads (`MAX_DOC_READ_BYTES` in jobfinder/candidates_schema.py, with a drift test). `jf` writes less (`MAX_DOC_WRITE_BYTES`), so a bigger file is not one it wrote and not one it can read. */
export const MAX_CANDIDATE_FILE_BYTES = 8_000_000;
const MAX_QUERY_LENGTH = 2000;
/** A note that names a place: an address, a path, a mail address, `www.` or something shaped like a host name. */
const NAMES_A_PLACE = /:\/\/|[/\\@]|\bwww\b|\b[\w-]+\.[a-z]{2,24}\b/i;
const UNREADABLE_NOTE = "The candidate file could not be read.";

/** What the UI may show about a finished find-jobs run. The counts are from `candidates.json`; the flag and the notes are the model's, cleaned. */
export interface FindSummary {
  /** Items stored in the run's candidate file (every title-filtered row too). For a score run: items that carry scores now and did not when it started. For a links run: items that gained a suggested link. A one-job link run adds none. */
  candidates: number;
  /** Items `jf` received and did not store (already tracked, ignored, repeated, or structurally refused). */
  skipped: number;
  gmail_unavailable: boolean;
  notes: string[];
}

/** The block as the model wrote it, after the shape check. Claims, not facts. */
export interface FindResultBlock {
  candidates: number;
  skipped: number;
  gmail_unavailable: boolean;
  notes: string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= COUNT_MAX;

/** Notes safe to show: the ones that name no place, with numbers and token-like runs masked. */
const cleanNotes = (notes: readonly string[]): string[] =>
  notes.map((note) => note.trim()).filter((note) => note !== "" && !NAMES_A_PLACE.test(note)).map((note) => maskOutput(note));

/** The last `FIND_JOBS_RESULT:` line of the text, checked field by field; anything off its shape gives null. A repeated key is off its shape. */
export function parseFindResult(text: string): FindResultBlock | null {
  const found = [...text.matchAll(MARKER)].at(-1);
  if (!found) return null;
  let raw: unknown;
  try {
    if (hasDuplicateKeys(found[1])) return null;
    raw = JSON.parse(found[1]);
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;
  const own = Object.keys(raw);
  if (own.length !== KEYS.length || !KEYS.every((key) => own.includes(key))) return null;
  const { candidates, skipped, gmail_unavailable: unavailable, notes } = raw;
  if (!isCount(candidates) || !isCount(skipped) || typeof unavailable !== "boolean") return null;
  if (!Array.isArray(notes) || notes.length > MAX_NOTES || !notes.every((n) => typeof n === "string" && n.length <= MAX_NOTE_LENGTH)) return null;
  return { candidates, skipped, gmail_unavailable: unavailable, notes: cleanNotes(notes as string[]) };
}

// ---- the counts ------------------------------------------------------------------------------------------------------------

export interface RunCounts {
  items: number;
  received: number;
}

const candidateFile = (root: string, run: string): string => path.join(root, "tracker", "candidates", run, "candidates.json");

/** The parsed candidate file, `"missing"` when there is none yet, or null when it cannot be trusted (a link, too large, not JSON, off its shape). */
function readCandidateDoc(root: string, run: string): { items: unknown[]; received: number } | "missing" | null {
  const file = candidateFile(root, run);
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.size > MAX_CANDIDATE_FILE_BYTES) return null;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : null;
  }
  try {
    const doc: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!isRecord(doc) || !Array.isArray(doc.items) || !Number.isInteger(doc.received) || (doc.received as number) < 0) return null;
    return { items: doc.items, received: doc.received as number };
  } catch {
    return null;
  }
}

/** How many items the run's candidate file holds and how many `jf` was handed; zeros for a run that found nothing; null for a file that cannot be read. */
export function readRunCounts(root: string, run: string): RunCounts | null {
  const doc = readCandidateDoc(root, run);
  if (doc === "missing") return { items: 0, received: 0 };
  return doc === null ? null : { items: doc.items.length, received: doc.received };
}

/** Items of a run that carry scores. Zero for a run with no file, null for one that cannot be read. */
export function countScored(root: string, run: string): number | null {
  const doc = readCandidateDoc(root, run);
  if (doc === "missing") return 0;
  if (doc === null) return null;
  return doc.items.filter((item) => isRecord(item) && item.subscores !== null && item.subscores !== undefined).length;
}

/** Undecided items of a run that the page would ask to score: not the rows the title filter dropped. A run that cannot be read counts as none: the Score button stays for it. */
export function countUnscored(root: string, run: string): number {
  const doc = readCandidateDoc(root, run);
  if (doc === "missing" || doc === null) return 0;
  return doc.items.filter((item) => isRecord(item) && item.status === "new" && (item.filtered === null || item.filtered === undefined) && (item.subscores === null || item.subscores === undefined)).length;
}

const hasLinkedinKey = (item: Record<string, unknown>): boolean => typeof item.source_id === "string" && item.source_id.startsWith("linkedin:");
const isUnset = (value: unknown): boolean => value === null || value === undefined;

/**
 * How many results of an alerts run a link lookup would serve: the TypeScript twin of `linkable_items` in jobfinder/candidates.py, uncapped (a links run
 * takes the best 15). Undecided, not dropped by the title filter, a LinkedIn result (its posting key starts `linkedin:`), no suggested link yet.
 * A run that cannot be read counts as none: no lookup is started for it.
 */
export function countLinkable(root: string, run: string): number {
  const doc = readCandidateDoc(root, run);
  if (doc === "missing" || doc === null) return 0;
  return doc.items.filter((item) => isRecord(item) && item.status === "new" && isUnset(item.filtered) && hasLinkedinKey(item) && isUnset(item.apply_url_suggested)).length;
}

/** Items of a run that carry a suggested application link. Zero for a run with no file, null for one that cannot be read. */
export function countSuggested(root: string, run: string): number | null {
  const doc = readCandidateDoc(root, run);
  if (doc === "missing") return 0;
  if (doc === null) return null;
  return doc.items.filter((item) => isRecord(item) && typeof item.apply_url_suggested === "string" && item.apply_url_suggested !== "").length;
}

export interface SummariseInput {
  root: string;
  run: string;
  mode: FindMode;
  /** score mode: the run whose items were scored, and how many carried scores before this run started. links mode: the run whose results were looked up, and how many carried a suggested link before. */
  target?: string;
  scoredBefore: number | null;
  suggestedBefore?: number | null;
  /** The model's valid result line, or null when there was none. Only its flag and its cleaned notes are used. */
  block: FindResultBlock | null;
}

/** The run's result: counts from the candidate file, the flag and the notes from the block when it was valid. */
export function summariseFind({ root, run, mode, target, scoredBefore, suggestedBefore = null, block }: SummariseInput): FindSummary {
  const notes = block?.notes ?? [];
  const flags = { gmail_unavailable: block?.gmail_unavailable ?? false };
  if (mode === "link") return { candidates: 0, skipped: 0, ...flags, notes };
  if (mode === "links") {
    const after = target ? countSuggested(root, target) : null;
    if (after === null || suggestedBefore === null) return { candidates: 0, skipped: 0, ...flags, notes: [...notes, UNREADABLE_NOTE] };
    return { candidates: Math.max(0, after - suggestedBefore), skipped: 0, ...flags, notes }; // the rows that gained a link
  }
  if (mode === "score") {
    const after = target ? countScored(root, target) : null;
    if (after === null || scoredBefore === null) return { candidates: 0, skipped: 0, ...flags, notes: [...notes, UNREADABLE_NOTE] };
    return { candidates: Math.max(0, after - scoredBefore), skipped: 0, ...flags, notes };
  }
  const counts = readRunCounts(root, run);
  if (counts === null) return { candidates: 0, skipped: 0, ...flags, notes: [...notes, UNREADABLE_NOTE] };
  return { candidates: counts.items, skipped: Math.max(0, counts.received - counts.items), ...flags, notes };
}

// ---- the scratch files -----------------------------------------------------------------------------------------------------

/**
 * Remove the run's scratch files by exact name (the numbered posting and mail files, `link.txt`) and its `request.json`; keep
 * `candidates.json`. The same list as `jf candidates finish`, run synchronously: for server shutdown, and when `jf` cannot run.
 * A symbolic link under one of the names is removed, never followed. Another run's files are never touched.
 */
export function cleanFindScratch(root: string, run: string): void {
  if (!FIND_RUN_ID.test(run)) throw new Error("not a find run id");
  for (const relative of [...FIND_SCRATCH_FILES(run), `tracker/candidates/${run}/request.json`]) removeIfPresent(path.join(root, relative));
}

// ---- what jf prints before the run ------------------------------------------------------------------------------------------

/** The run id `jf candidates new-run` printed: exactly one find run id, or null. */
export function parseNewRunId(stdout: string): string | null {
  const id = stdout.trim();
  return FIND_RUN_ID.test(id) ? id : null;
}

/** The Gmail query `jf gmail-query alerts` printed: one printable line of bounded length, or null. The hook compares the model's search with this text exactly. */
export function parseGmailQuery(stdout: string): string | null {
  const query = stdout.replace(/\n$/, "");
  return /^[ -~]+$/.test(query) && query.trim() === query && query.length <= MAX_QUERY_LENGTH ? query : null;
}
