import { explain, type Explainer } from "@/lib/explainers";
import type { SharedJob } from "@/lib/types";
import { Block } from "./Block";
import { rowItems, type StatusLabel } from "./JobRow";
import { JobRows } from "./JobRows";

/** Jobs found or scored and not pursued yet, best score first. Open, ten at a time. */
export function Pipeline({ jobs, skipped, jobHref, statusLabel, via, info = explain("pipeline") }: { jobs: SharedJob[]; skipped: number; jobHref?: (id: string) => string | undefined; statusLabel?: StatusLabel; via?: (id: string) => string | null; info?: Explainer }) {
  return (
    <Block id="pipeline" title="Pipeline" count={jobs.length} hint="Not pursuing yet, best score first." testId="pipeline" info={info}>
      {jobs.length === 0 ? (
        <p className="empty">Nothing in the pipeline.</p>
      ) : (
        <JobRows rows={rowItems(jobs, undefined, jobHref, statusLabel, via)} label="pipeline jobs" />
      )}
      {skipped > 0 && <p className="hint pipeline-note">{skipped} skipped {skipped === 1 ? "job is" : "jobs are"} hidden.</p>}
    </Block>
  );
}
