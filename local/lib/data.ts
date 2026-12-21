import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import type { SharedBundle } from "@/lib/types";
import { localConfig } from "./config";
import { runJf, safeStderr } from "./jf";
import type { LocalData } from "./types";

const WATCHED_DIR = "tracker";
const WATCHED_FILE = path.join("profile", "answer-bank.yaml");
const SKIPPED_DIRS: ReadonlySet<string> = new Set(["node_modules", ".git"]);
const MAX_ENTRIES = 50_000;
const MAX_DEPTH = 8;

/**
 * Newest mtime (ms) among the files and folders under `tracker/` plus the answer bank; 0 when none exist.
 * Bounded: breadth-first with an entry cap and a depth cap, never follows symlinks, skips node_modules and .git.
 * Folders count as well as files, so adding or deleting a file moves the stamp.
 */
export async function treeStamp(root: string, limits: { maxEntries?: number } = {}): Promise<number> {
  const maxEntries = limits.maxEntries ?? MAX_ENTRIES;
  let newest = 0;
  let seen = 0;
  const note = async (target: string): Promise<boolean> => {
    const stats = await lstat(target).catch(() => null);
    if (stats === null || stats.isSymbolicLink()) return false;
    newest = Math.max(newest, stats.mtimeMs);
    return stats.isDirectory();
  };
  await note(path.join(root, WATCHED_FILE));
  let level: string[] = (await note(path.join(root, WATCHED_DIR))) ? [path.join(root, WATCHED_DIR)] : [];
  for (let depth = 0; depth < MAX_DEPTH && level.length > 0 && seen < maxEntries; depth += 1) {
    const next: string[] = [];
    for (const dir of level) {
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (seen >= maxEntries) break;
        if (entry.isSymbolicLink() || (entry.isDirectory() && SKIPPED_DIRS.has(entry.name))) continue;
        seen += 1;
        if (await note(path.join(dir, entry.name))) next.push(path.join(dir, entry.name));
      }
    }
    level = next;
  }
  return newest;
}

function parse(stdout: string): LocalData {
  const data = JSON.parse(stdout) as Partial<LocalData>;
  if (!data || !Array.isArray(data.jobs) || !Array.isArray(data.contacts) || !Array.isArray(data.bank) || !Array.isArray(data.candidates) || !Array.isArray(data.ignored) || !data.enums || typeof data.generated_at !== "string") {
    throw new Error("jf local-data returned an unexpected shape");
  }
  // The two flags are read strictly but default to "fine", so an older `jf` that does not send them cannot hide a list or take the pages down.
  // A job row without `jd_empty` or `jd_fetchable` (an older `jf`) reads as false, so a missing flag refuses no tailor start and asks for no command that `jf` lacks.
  const jobs = data.jobs.map((job) => ({ ...job, jd_empty: job.jd_empty === true, jd_fetchable: job.jd_fetchable === true }));
  return { ...data, jobs, search_scope: data.search_scope ?? { criteria: [], companies: [], unreadable: false }, candidates_unreadable: Number.isInteger(data.candidates_unreadable) ? data.candidates_unreadable : 0, ignored_unreadable: data.ignored_unreadable === true } as LocalData;
}

let cached: { stamp: number; root: string; data: LocalData } | null = null;
let inflight: { stamp: number; root: string; promise: Promise<LocalData> } | null = null;

/** Tests reset the cache between cases. */
export function resetDataCache(): void {
  cached = null;
  inflight = null;
}

async function load(): Promise<LocalData> {
  const res = await runJf(["local-data"]);
  if (res.code !== 0) throw new Error(`jf local-data failed: ${safeStderr(res.stderr) || `exit ${res.code}`}`);
  try {
    return parse(res.stdout);
  } catch {
    throw new Error("jf local-data returned output that could not be read");
  }
}

/** Owner data from `jf local-data`, re-read only when something under tracker/ or the answer bank changed. */
export async function getData(): Promise<LocalData> {
  const { root } = localConfig();
  const stamp = await treeStamp(root);
  if (cached && cached.stamp === stamp && cached.root === root) return cached.data;
  if (inflight && inflight.stamp === stamp && inflight.root === root) return inflight.promise;
  const promise = load().then(
    (data) => {
      cached = { stamp, root, data };
      return data;
    },
  );
  inflight = { stamp, root, promise };
  try {
    return await promise;
  } finally {
    if (inflight?.promise === promise) inflight = null;
  }
}

/** The subset the hosted shared view renders: everything owner-only is dropped by construction. */
export function toShared(data: LocalData): SharedBundle {
  return {
    generated_at: data.generated_at,
    jobs: data.jobs.map((j) => ({
      id: j.id, company: j.company, title: j.title, status: j.status, score: j.score, score_band: j.score_band, found: j.found,
      applied_on: j.applied_on, next_action: j.next_action, next_action_due: j.next_action_due,
    })),
  };
}
