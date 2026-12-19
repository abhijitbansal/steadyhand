/** Moving a `scored` job to `pursue` when documents start (owner ruling 2026-12-01). Used by `startRunAs` and `enqueueTailor` in runner.ts. */
import { runJfWrite } from "./actions";
import { getData, resetDataCache } from "./data";
import type { RunVia } from "./runner";

/** The history note `jf set-status` records for the move. */
export const MOVE_NOTE = "auto: documents started";
/** The fixed refusal when the move did not land: a start that meets it runs nothing and queues nothing. */
export const MOVE_FAILED = "The job could not be moved to Pursuing. Try again.";

const statusOf = async (job: string): Promise<string | undefined> => (await getData()).jobs.find((j) => j.id === job)?.status;

/**
 * Make a job ready for documents: null when it is (already `pursue` or `tailored`, or moved just now), else a fixed refusal sentence. Only a
 * `scored` job is acted on: it is read fresh, and when it is still `scored` it is moved with `jf set-status <job> pursue` through the same write queue as
 * every tracker write (`runJfWrite`: the write, then validate and index), noted `auto: documents started` with the door (`extension` is the panel's). A job another door
 * moved meanwhile counts as ready, so two requests for one job move it once; a write that fails for any other reason refuses and changes nothing.
 * A start refused before this call leaves the job `scored`; once the move has landed the job stays `pursue`, whatever happens to the start after it.
 * The caller decides when it is safe: this makes a tracker write, so it is never called while a run of another kind is active.
 */
export async function ensurePursuing(job: string, status: string, via: RunVia): Promise<string | null> {
  if (status !== "scored") return null;
  const ready = (now: string | undefined): boolean => now === "pursue" || now === "tailored";
  try {
    resetDataCache();
    const now = await statusOf(job);
    if (ready(now)) return null;
    if (now === "scored") {
      const moved = await runJfWrite(["set-status", job, "pursue", `--note=${MOVE_NOTE}`], via === "extension" ? "panel" : "manager");
      if (moved.ok || moved.indexFailed) return null; // the status landed; a failed index is rerun by the manager when the last run ends
    }
    resetDataCache();
    return ready(await statusOf(job)) ? null : MOVE_FAILED;
  } catch {
    return MOVE_FAILED;
  }
}
