import { invalidateTrackerCaches, requireExactJob, serialized, stopPlanOf } from "./actions";
import type { RecordRequest } from "./ext-input";
import { toYamlDoc } from "./ext-input";
import { withTempFile } from "./ext-temp";
import { maskOutput, runJf, safeStderr, type JfVia } from "./jf";

const UNPROCESSABLE = 422;
const MAX_RECORD_LINES = 6;

/** The same shape as `Done` in ext.ts (that module imports this one, so the type is repeated here). */
export type RecordDone = { status: number; body: unknown };

const recordLines = (stdout: string): string[] =>
  stdout.split("\n").map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("git add ")).slice(0, MAX_RECORD_LINES).map(maskOutput);

/**
 * Write one validated record to `fields.yaml` in a temp file and hand it to `jf apply-record` (which validates, logs the message,
 * sets `applied` and re-indexes). The one place a submission is recorded: the panel's `/api/ext/record` (via `panel`) and the
 * manager's `/api/record` (via `manager`) both call it, after their own checks and under the tracker write gate.
 *
 * `recheck` runs inside the write queue, after the caches are dropped, so it sees the job as the write before it left it: the
 * checks made before queueing can be stale when two records are in flight. A refusal it returns is the answer; jf is not run.
 */
export function runRecord(request: RecordRequest, via: JfVia, recheck?: () => Promise<RecordDone | null>): Promise<RecordDone> {
  return serialized(async () => {
    await requireExactJob(request.job);
    if (recheck) {
      invalidateTrackerCaches();
      const refusal = await recheck();
      if (refusal) return refusal;
    }
    const result = await withTempFile("fields.yaml", toYamlDoc(request.doc), (file) =>
      runJf(["apply-record", request.job, "--fields-file", file, "--method", request.method], { via })).finally(invalidateTrackerCaches);
    // apply-record validates and re-indexes itself: its exit code is validate's (0 clean, 1 findings), 2 = refused.
    if (result.code === 0 || result.code === 1) {
      await stopPlanOf(request.job); // `jf apply-record` has cleared the job's plan folder: a plan run must not outlive it (a refused record leaves the plan alone)
      return { status: 200, body: { ok: true, lines: recordLines(result.stdout), validate: result.code } };
    }
    return { status: UNPROCESSABLE, body: { ok: false, error: "jf rejected the record", lines: [safeStderr(result.stderr)].filter(Boolean) } };
  });
}
