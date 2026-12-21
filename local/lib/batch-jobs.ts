/**
 * The jobs the dashboard's "Generate documents" block offers. A plain module with no "use client": the dashboard page (a server component)
 * calls `tailorBatchJobs`, and a server component cannot call a function that a client module exports.
 */

export interface BatchJob {
  id: string;
  company: string;
  title: string;
  score: number | null;
  /** `scored` (a first draft: the run moves it to pursue), `pursue` (a first draft) or `tailored` (a redraft: the documents must be approved again). */
  status: string;
  /** Set when the job has no posting text (`postingState`). */
  posting?: PostingState;
}

/** A job with no posting text: `fetch` when Generate can read it from the job board first, `missing` when a person has to paste it (Generate is refused). */
export type PostingState = "fetch" | "missing";

/** Undefined for a job that has its posting text, and for a row of an older `jf` that does not say. */
export const postingState = (job: { jd_empty?: boolean; jd_fetchable?: boolean }): PostingState | undefined =>
  job.jd_empty !== true ? undefined : job.jd_fetchable === true ? "fetch" : "missing";

/** The statuses the manager's tailor run accepts (`KINDS.tailor.statuses` in runner-config.ts; a test compares them). */
export const BATCH_STATUSES: readonly string[] = ["scored", "pursue", "tailored"];

/**
 * The jobs a manager tailor run accepts (status scored, pursue or tailored, not applied), best score first, an unscored job last, ties by company;
 * only the fields the picker shows.
 */
export function tailorBatchJobs(jobs: readonly (Omit<BatchJob, "posting"> & { applied_on?: string | null; jd_empty?: boolean; jd_fetchable?: boolean })[]): BatchJob[] {
  return jobs
    .filter((job) => BATCH_STATUSES.includes(job.status) && !job.applied_on)
    .map((job) => {
      const { id, company, title, score, status } = job;
      const posting = postingState(job);
      return { id, company, title, score, status, ...(posting === undefined ? {} : { posting }) };
    })
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.company.localeCompare(b.company));
}
