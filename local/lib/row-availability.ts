import type { Availability } from "./runner";

/** What a row says when the runner could not be probed: the dashboard still renders, and Check email is off with a plain reason. */
export const PROBE_FAILED = "Check email could not check whether Claude is ready just now. Reload the page to try again.";

/** The by-hand hint names a job; the one shared probe is made for none, so each row puts its own in. */
const forJob = (answer: Availability, job: string): Availability => ({ ...answer, hint: answer.hint === null ? null : answer.hint.replace("<job>", job) });

/**
 * Whether a Check email run could start, for every Needs action row. Whether Claude, the settings and the branch allow a run does not depend on the
 * job, so the runner is asked once per render, not once per row. A probe that throws never reaches the page: every row gets `PROBE_FAILED`.
 */
export async function emailAvailabilityByJob(ids: readonly string[], probe: (job: undefined) => Promise<Availability>): Promise<Map<string, Availability>> {
  if (ids.length === 0) return new Map();
  let answer: Availability;
  try {
    answer = await probe(undefined);
  } catch {
    answer = { available: false, reason: PROBE_FAILED, hint: null };
  }
  return new Map(ids.map((id) => [id, forJob(answer, id)] as const));
}
