/**
 * The words a refused answer or form-plan start may carry back to the panel. `jf answer-request` and `jf form-plan request` refuse with sentences that are fixed text, and with
 * whatever an operating-system error says (a full disk names the absolute path of the job's folder, with the home folder in it). Only a sentence of the tables below is ever passed on,
 * and only that sentence: nothing else of `jf`'s stderr is forwarded. Anything else is the lane's own fixed sentence (the caller's, `SETUP_FAILED` in runner.ts).
 *
 * Each pattern repeats text of jobfinder/answers.py or jobfinder/formplan_request.py / formplan_check.py (a drift test reads those files). The withheld refusals are not here: the runner
 * adds them, because it keeps the daily slot for them.
 */

/** Said by both commands: a job reference or folder that is not there. */
const JOB_REFUSALS: readonly RegExp[] = [
  /no such job/,
  /job is not a valid job reference \(an id like [\w-]{1,80}, not a path\)/,
];

/** `jf answer-request` (jobfinder/answers.py). */
export const ANSWER_REFUSALS: readonly RegExp[] = [
  ...JOB_REFUSALS,
  /the question is empty/,
  /a job in status [a-z-]{1,30} takes no answer draft \(allowed: [a-z, -]{1,100}\)/,
  /the job has no posting text \(jd\.md\)/,
  /all \d{1,3} answer numbers of this job are used/,
  /--max-chars must be a whole number from \d{1,5} to \d{1,5}/,
];

/** `jf form-plan request` (jobfinder/formplan_request.py, and `plan_dir` in jobfinder/formplan.py). */
export const FORM_PLAN_REFUSALS: readonly RegExp[] = [
  ...JOB_REFUSALS,
  /the form inventory is not readable JSON of the expected shape/,
  /the form inventory is over \d{1,5} KB/,
  /the form has more than \d{1,5} fields/,
  /the form has more than \d{1,5} file slots/,
  /a label is over \d{1,6} characters/,
  /a field has more than \d{1,5} options/,
  /an option is over \d{1,5} characters/,
  /a context is over \d{1,5} characters/,
  /the page address is not an http or https address/,
  /the form has no fields or file slots/,
  /a field or slot id is missing, repeated, too long or holds white space/,
  /answer bank invalid; run jf bank check/,
  /a bank entry's key, question or label holds text that may not be sent to a planning run; run jf local-data/,
  /all \d{1,3} plan numbers of this job are used/,
  /options\.json is not readable/,
];

/** The one known sentence in what `jf` said (a string is matched as it is, a pattern gives its own match), or null: the text around it is never returned. */
export function knownRefusal(stderr: string, known: readonly (string | RegExp)[]): string | null {
  for (const item of known) {
    if (typeof item === "string") {
      if (stderr.includes(item)) return item;
      continue;
    }
    const found = item.exec(stderr);
    if (found !== null) return found[0];
  }
  return null;
}
