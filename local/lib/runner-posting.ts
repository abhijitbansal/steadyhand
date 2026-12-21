/** Filling a job's empty `jd.md` from its own job-board link when documents start (`jf fetch-posting`: deterministic, no agent, nothing billed). Used by `startRunAs` and `enqueueTailor`. Like runner.ts it needs code-owner review. */
import { runJfWrite } from "./actions";
import { getData, resetDataCache } from "./data";
import type { RunVia } from "./runner";

/** The two flags of a job row, as `jf local-data` sends them; an older `jf` sends neither. */
interface PostingFlags { jd_empty?: boolean; jd_fetchable?: boolean }

/** True when the job has no posting text and one of its links is one `jf fetch-posting` can ask a job board about. */
export const needsPosting = (found: PostingFlags): boolean => found.jd_empty === true && found.jd_fetchable === true;

/** What `jf fetch-posting` prints on stderr before its reason (one of its own fixed sentences, never text from the web). */
const NOT_FETCHED = "not fetched: ";
const refusal = (line: string | undefined): string => {
  const reason = line?.startsWith(NOT_FETCHED) ? ` (${line.slice(NOT_FETCHED.length).trim()})` : "";
  return `This job has no posting text, and it could not be read from the job board${reason}. Paste the posting into its jd.md, then press Generate.`;
};

/**
 * Give a job its posting text: null when it has it (it did before, or `jf` wrote it just now), else the refusal sentence. The write goes through the same queue as
 * every tracker write (`runJfWrite`), so like `ensurePursuing` it is never called while a run of another kind is active. It runs before the move to `pursue`: a job whose posting
 * cannot be read stays where it was. `jf` never replaces posting text that is there, so a person's paste that lands meanwhile stands and counts as ready.
 */
export async function ensurePosting(job: string, found: PostingFlags, via: RunVia): Promise<string | null> {
  if (!needsPosting(found)) return null;
  try {
    const done = await runJfWrite(["fetch-posting", job], via === "extension" ? "panel" : "manager").catch(() => null); // null: `jf` was stopped or did not run
    if (done?.ok || done?.indexFailed) return null; // the text landed; a failed index is rerun by the manager when the last run ends
    resetDataCache();
    const now = (await getData()).jobs.find((j) => j.id === job);
    return now !== undefined && !now.jd_empty ? null : refusal(done?.lines[0]);
  } catch {
    return refusal(undefined);
  }
}
