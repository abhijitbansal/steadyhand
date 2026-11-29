/**
 * What the manager keeps of a check-email run. The model's final line (`CHECK_EMAIL_RESULT: {...}`) is read strictly and is only
 * ever a claim: the counts of messages and contacts, and the status change, come from the tracker itself (a snapshot before the
 * run, a look after it). Of the model's own words only fixed-shape fields are kept: a flag, a list of fixed words, the number of
 * notes. No note text, subject, address or message body is stored in the status or shown.
 *
 * Also here: what the manager works out BEFORE a run (the Gmail seeds, read from `jf email-seeds --json`, and the per-run counter
 * file the hook counts in) and the scratch-file cleanup.
 */
import { createHash, randomBytes } from "node:crypto";
import { closeSync, lstatSync, openSync, readFileSync, readdirSync, unlinkSync, writeSync } from "node:fs";
import path from "node:path";
import {
  EMAIL_CONTACT_LIMIT, EMAIL_DRAFT_SLOTS, EMAIL_MESSAGE_SLOTS, EMAIL_SCRATCH_FILES, EMAIL_STATUS_LIMIT, EMAIL_STATUS_TARGETS, MAX_QUERY_ADDRESSES, MAX_QUERY_DOMAINS, MAX_QUERY_RELAYS,
} from "./runner-config";

/** Things a message suggested that this run does not do: the owner decides. `offer` and `rejected` are here because a forged mail must not set a status that cannot be undone. */
export const NEEDS_ATTENTION_WORDS = ["offer", "rejected", "accepted", "declined", "withdrawn", "ghosted", "applied", "other"] as const;
export type NeedsAttention = (typeof NEEDS_ATTENTION_WORDS)[number];

const MAX_NOTES = 5;
const MAX_NOTE_LENGTH = 200;
/** A report whose numbers are above the run's limits is not believed, but it is not a failed run: the tracker facts are shown instead. Above this, the line is not a report at all. */
const SHAPE_MAX = 100;
const MARKER = /^CHECK_EMAIL_RESULT: (.*)$/gm;
const THREAD_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const KEYS = ["messages_filed", "drafts", "status_changes", "contacts_added", "gmail_unavailable", "needs_attention", "notes"] as const;

/** The block as the model wrote it, after the shape check. Claims, not facts. */
export interface EmailResultBlock {
  messages_filed: number;
  drafts: Array<{ thread: string }>;
  status_changes: Array<{ to: string; thread: string }>;
  contacts_added: number;
  gmail_unavailable: boolean;
  needs_attention: NeedsAttention[];
  notes: string[];
  /** True when a number or a list is above what the run could have done (the hook's limits): the model's numbers are not trusted. */
  over_cap: boolean;
}

/** What the UI may show about a finished check-email run. */
export interface CheckEmailSummary {
  /** Message files `jf` filed under the job during the run (counted on disk). */
  messages_filed: number;
  /** New contact files (counted on disk). */
  contacts_added: number;
  /** Contact files that existed before the run and have different content now (compared by hash). A changed contact needs the owner's review. */
  contacts_changed: number;
  /** True when something the run did needs the owner to look before committing (a changed contact). */
  needs_review: boolean;
  /** The job's status before and after, read from job.md; `thread` is the model's word for which thread caused it, or null. */
  status_change: { from: string; to: string; thread: string | null } | null;
  /** `create_draft` calls the hook allowed during the run, read from the run's counter file before it was deleted (null: the file could not be read). Gmail is not read back, and a call the hook allowed may still have failed at Gmail; the person checks the Drafts folder. The model's own claim is not used. */
  drafts: number | null;
  gmail_unavailable: boolean;
  needs_attention: NeedsAttention[];
  /** How many notes the model wrote; their text is only in the run log. */
  notes: number;
  /** Whether the final result line was found and valid. `over-cap`: valid, but its numbers exceed the run's limits, so they are not trusted. */
  block: "ok" | "over-cap" | "missing" | "invalid";
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value: unknown, max: number): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;
const isThread = (value: unknown): value is string => typeof value === "string" && THREAD_ID.test(value);

function sameKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
}

/**
 * True when any object in the JSON text repeats a key (`JSON.parse` keeps the last one silently; the hook refuses such a line, and so does
 * this). A small scanner: strings are skipped with their escapes, and each object keeps the keys it has seen.
 */
export function hasDuplicateKeys(text: string): boolean {
  const seen: Array<Set<string> | null> = []; // one entry per open container: a key set for an object, null for an array
  let expectKey = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
      const top = seen.at(-1);
      if (top && expectKey) {
        const key = JSON.parse(text.slice(i, end + 1)) as string;
        if (top.has(key)) return true;
        top.add(key);
        expectKey = false;
      }
      i = end;
    } else if (ch === "{") {
      seen.push(new Set());
      expectKey = true;
    } else if (ch === "[") {
      seen.push(null);
      expectKey = false;
    } else if (ch === "}" || ch === "]") {
      seen.pop();
      expectKey = false;
    } else if (ch === "," && seen.at(-1)) {
      expectKey = true;
    }
  }
  return false;
}

/** The last `CHECK_EMAIL_RESULT:` line of the text, checked field by field; anything off its shape gives null. A repeated key is off its shape. */
export function parseEmailResult(text: string): EmailResultBlock | null {
  const found = [...text.matchAll(MARKER)].at(-1);
  if (!found) return null;
  let raw: unknown;
  try {
    if (hasDuplicateKeys(found[1])) return null;
    raw = JSON.parse(found[1]);
  } catch {
    return null;
  }
  if (!isRecord(raw) || !sameKeys(raw, KEYS)) return null;
  const { messages_filed: filed, drafts, status_changes: changes, contacts_added: contacts, gmail_unavailable: unavailable, needs_attention: attention, notes } = raw;
  if (!isCount(filed, SHAPE_MAX) || !isCount(contacts, SHAPE_MAX) || typeof unavailable !== "boolean") return null;
  if (!Array.isArray(drafts) || drafts.length > SHAPE_MAX || !drafts.every((d) => isRecord(d) && sameKeys(d, ["thread"]) && isThread(d.thread))) return null;
  if (!Array.isArray(changes) || changes.length > SHAPE_MAX) return null;
  if (!changes.every((c) => isRecord(c) && sameKeys(c, ["to", "thread"]) && typeof c.to === "string" && EMAIL_STATUS_TARGETS.includes(c.to) && isThread(c.thread))) return null;
  const words: readonly unknown[] = NEEDS_ATTENTION_WORDS;
  if (!Array.isArray(attention) || attention.length > words.length || new Set(attention).size !== attention.length || !attention.every((w) => words.includes(w))) return null;
  if (!Array.isArray(notes) || notes.length > MAX_NOTES || !notes.every((n) => typeof n === "string" && n.length <= MAX_NOTE_LENGTH)) return null;
  const overCap = filed > EMAIL_MESSAGE_SLOTS || contacts > EMAIL_CONTACT_LIMIT || drafts.length > EMAIL_DRAFT_SLOTS || changes.length > EMAIL_STATUS_LIMIT;
  return {
    messages_filed: filed, drafts: drafts as EmailResultBlock["drafts"], status_changes: changes as EmailResultBlock["status_changes"],
    contacts_added: contacts, gmail_unavailable: unavailable, needs_attention: attention as NeedsAttention[], notes: notes as string[], over_cap: overCap,
  };
}

const jobFolder = (root: string, job: string): string => path.join(root, "tracker", "jobs", job);

/** The job's status word from the front matter of job.md, or null when the file or the word is not as expected. */
export function emailStatusFrom(root: string, job: string): string | null {
  let text: string;
  try {
    text = readFileSync(path.join(jobFolder(root, job), "job.md"), "utf8");
  } catch {
    return null;
  }
  const front = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text)?.[1];
  const status = front === undefined ? undefined : /^status: ([a-z]+)$/m.exec(front)?.[1];
  return status ?? null;
}

function names(folder: string, pattern: RegExp): Set<string> {
  try {
    return new Set(readdirSync(folder).filter((name) => pattern.test(name)));
  } catch {
    return new Set();
  }
}

/** Contact file name -> hash of its bytes: a contact the run changed is found by content, not only by name. */
function contactHashes(root: string): Map<string, string> {
  const folder = path.join(root, "tracker", "contacts");
  const hashes = new Map<string, string>();
  for (const name of names(folder, /\.md$/)) {
    try {
      hashes.set(name, createHash("sha256").update(readFileSync(path.join(folder, name))).digest("hex"));
    } catch {
      hashes.set(name, "unreadable");
    }
  }
  return hashes;
}

export interface EmailSnapshot {
  messages: Set<string>;
  contacts: Map<string, string>;
  status: string | null;
}

/** What the tracker holds for this job before the run: message files, contact files (with a hash of each), status. */
export function snapshotEmail(root: string, job: string): EmailSnapshot {
  return {
    messages: names(path.join(jobFolder(root, job), "messages"), /\.md$/),
    contacts: contactHashes(root),
    status: emailStatusFrom(root, job),
  };
}

const added = (before: Set<string>, after: Set<string>): number => [...after].filter((name) => !before.has(name)).length;

/** The run's result: counts from the tracker, flags from the block when it was valid. `missing` or `invalid` says why there is no block. */
export function summariseEmail(
  root: string, job: string, before: EmailSnapshot, block: EmailResultBlock | null, why: "missing" | "invalid", draftsCreated: number | null,
): CheckEmailSummary {
  const after = snapshotEmail(root, job);
  const change = before.status !== null && after.status !== null && before.status !== after.status
    ? { from: before.status, to: after.status, thread: block?.status_changes.find((c) => c.to === after.status)?.thread ?? null }
    : null;
  const contactsAdded = [...after.contacts.keys()].filter((name) => !before.contacts.has(name)).length;
  const contactsChanged = [...after.contacts].filter(([name, hash]) => before.contacts.has(name) && before.contacts.get(name) !== hash).length;
  return {
    messages_filed: added(before.messages, after.messages),
    contacts_added: contactsAdded,
    contacts_changed: contactsChanged,
    needs_review: contactsChanged > 0,
    status_change: change,
    drafts: draftsCreated,
    gmail_unavailable: block?.gmail_unavailable ?? false,
    needs_attention: block?.needs_attention ?? [],
    notes: block?.notes.length ?? 0,
    block: block ? (block.over_cap ? "over-cap" : "ok") : why,
  };
}

/**
 * Remove the numbered scratch files from the job's messages folder: before a run (so Write never meets an old file it has not read)
 * and after it (they hold email text and must not reach the owner's `git add`). Exactly the names in EMAIL_SCRATCH_FILES; a
 * symbolic link under one of them is removed, never followed.
 */
export function cleanEmailScratch(root: string, job: string): void {
  for (const relative of EMAIL_SCRATCH_FILES) removeIfPresent(path.join(jobFolder(root, job), relative));
}

export function removeIfPresent(file: string): boolean {
  try {
    lstatSync(file);
    unlinkSync(file);
    return true;
  } catch {
    return false; // not there
  }
}

const LEFTOVER_SCRATCH = /^(inbox|draft)-[A-Za-z0-9._-]*\.txt$/;

/**
 * Every job's leftover scratch files (a run killed with SIGKILL, a crash): at manager start and before each run. Names matching
 * `inbox-*.txt` and `draft-*.txt` in a job's messages folder; symbolic links are removed, never followed. Returns how many were removed.
 */
export function cleanAllEmailScratch(root: string): number {
  let removed = 0;
  const jobs = path.join(root, "tracker", "jobs");
  for (const job of names(jobs, /^[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z0-9-]+$/)) {
    const messages = path.join(jobs, job, "messages");
    for (const name of names(messages, LEFTOVER_SCRATCH)) if (removeIfPresent(path.join(messages, name))) removed += 1;
  }
  return removed;
}

// ---- before the run: the seeds and the counter file ------------------------------------------------------------------------

/** The Gmail search of a run, as `jf email-seeds --json` printed it. The hook checks the same lists and rebuilds the same query. */
export interface EmailSeeds {
  company: string;
  domains: string[];
  addresses: string[];
  relays: string[];
  query: string;
}

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const DOMAIN = new RegExp(`^(?:${LABEL}\\.)+[a-z]{2,24}$`);
const ADDRESS = new RegExp(`^[a-z0-9][a-z0-9._+-]{0,63}@(?:${LABEL}\\.)+[a-z]{2,24}$`);
const PRINTABLE = /^[ -~]{0,120}$/;

/** The text `jobfinder.email_seeds.build_query` makes (a drift test compares them). */
export function buildEmailQuery(domains: readonly string[], addresses: readonly string[], relays: readonly string[]): string {
  const terms = [...domains.flatMap((d) => [`from:${d}`, `to:${d}`]), ...addresses.flatMap((a) => [`from:${a}`, `to:${a}`]), ...relays.map((r) => `from:${r}`)];
  return terms.length === 0 ? "" : `(${terms.join(" OR ")})`;
}

function stringList(value: unknown, pattern: RegExp, max: number): string[] | null {
  if (!Array.isArray(value) || value.length > max || !value.every((item) => typeof item === "string" && pattern.test(item))) return null;
  return new Set(value).size === value.length ? (value as string[]) : null;
}

/** The seeds from the command's JSON, or null when anything is off (the run then does not start). */
export function parseEmailSeeds(stdout: string): EmailSeeds | null {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!isRecord(raw) || !sameKeys(raw, ["company", "domains", "addresses", "relays", "query"])) return null;
  const domains = stringList(raw.domains, DOMAIN, MAX_QUERY_DOMAINS);
  const addresses = stringList(raw.addresses, ADDRESS, MAX_QUERY_ADDRESSES);
  const relays = stringList(raw.relays, ADDRESS, MAX_QUERY_RELAYS);
  if (!domains || !addresses || !relays || typeof raw.company !== "string" || !PRINTABLE.test(raw.company) || typeof raw.query !== "string") return null;
  if (raw.query === "" || raw.query !== buildEmailQuery(domains, addresses, relays)) return null;
  return { company: raw.company, domains, addresses, relays, query: raw.query };
}

/** A fresh run id: 32 lowercase hex characters. */
export const newRunNonce = (): string => randomBytes(16).toString("hex");

export const counterFileName = (nonce: string): string => `counters-${nonce}.json`;
const STALE_COUNTER = /^counters-[0-9a-f]{32}\.json$/;

/** Create the run's counter file (0600, exclusive) in the runs folder, which the run cannot write or read. The hook increments it. */
export function createCounterFile(runsDir: string, nonce: string): string {
  const file = path.join(runsDir, counterFileName(nonce));
  const fd = openSync(file, "wx", 0o600);
  try {
    writeSync(fd, JSON.stringify({ nonce, create_draft: 0, add_contact: 0, set_status: 0, guard: 0, draft_guard: 0 }));
  } finally {
    closeSync(fd);
  }
  return file;
}

/**
 * How many `create_draft` calls the hook allowed, from the run's counter file: the manager's own count, not the model's claim. Read BEFORE the
 * file is deleted. Null when the file is missing, is not this run's, or holds anything but a whole number from 0 to the draft limit.
 */
export function readDraftsCreated(file: string | null, nonce: string | null): number | null {
  if (!file || !nonce) return null;
  try {
    const data: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!isRecord(data) || data.nonce !== nonce) return null;
    const used = data.create_draft;
    return typeof used === "number" && Number.isInteger(used) && used >= 0 && used <= EMAIL_DRAFT_SLOTS ? used : null;
  } catch {
    return null;
  }
}

/** Counter files of earlier runs (the process was killed before it cleaned up). */
export function removeCounterFiles(runsDir: string): void {
  for (const name of names(runsDir, STALE_COUNTER)) removeIfPresent(path.join(runsDir, name));
}

export const removeCounterFile = (file: string | null): void => {
  if (file) removeIfPresent(file);
};
