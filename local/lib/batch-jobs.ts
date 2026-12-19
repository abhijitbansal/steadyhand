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
}

/** The statuses the manager's tailor run accepts (`KINDS.tailor.statuses` in runner-config.ts; a test compares them). */
export const BATCH_STATUSES: readonly string[] = ["scored", "pursue", "tailored"];

/**
 * The jobs a manager tailor run accepts (status scored, pursue or tailored, not applied), best score first, an unscored job last, ties by company;
 * only the five fields the picker shows.
 */
export function tailorBatchJobs(jobs: readonly (BatchJob & { applied_on?: string | null })[]): BatchJob[] {
  return jobs
    .filter((job) => BATCH_STATUSES.includes(job.status) && !job.applied_on)
    .map(({ id, company, title, score, status }) => ({ id, company, title, score, status }))
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.company.localeCompare(b.company));
}
