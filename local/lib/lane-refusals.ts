/**
 * The words a refused answer, form-plan or apply start may carry back to the panel. `jf answer-request` and `jf form-plan request` refuse with sentences that are fixed text, and with
 * whatever an operating-system error says (a full disk names the absolute path of the job's folder, with the home folder in it). Only a sentence of the tables below is ever passed on,
 * and only that sentence: nothing else of `jf`'s stderr is forwarded. Anything else is the lane's own fixed sentence (the caller's, `SETUP_FAILED` in runner.ts).
 *
 * Each pattern repeats text of jobfinder/answers.py or jobfinder/formplan_request.py / formplan_check.py (a drift test reads those files). The withheld refusals are not here: the runner
 * adds them, because it keeps the daily slot for them.
 */

/** Said by all three commands: a job reference or folder that is not there. */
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

/** `jf apply-run new` (jobfinder/applyrun.py). */
export const APPLY_REFUSALS: readonly RegExp[] = [
  ...JOB_REFUSALS,
  /a job in status [a-z-]{1,30} takes no apply run \(allowed: [a-z, -]{1,100}\)/,
  /an address must be a plain https address, and never a LinkedIn one/,
  /a file must be this job's own resume or cover letter, as Approve made it/,
  /all \d{1,3} run numbers of this job are used/,
  /the apply-runs folder is not a plain folder/,
  /the state folder must be the absolute path of a plain folder outside the repository/,
];

/** What `jf apply-run request`, `answer` and `set-state` may say to the panel (applyrun.py, applyrun_form.py and applyrun_ask.py). */
export const PAY_SHOWN = "the page holds text that may not be written for a run; it was not sorted";
export const APPLY_STEP_REFUSALS: readonly RegExp[] = [
  new RegExp(PAY_SHOWN),
  /the run has ended/,
  /the page number must be the current page or the one after it/,
  /a run takes at most \d{1,2} pages/,
  /the run already has another tab/,
  /the applicant has an open question/,
  /the answer does not fit the question that is open/,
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
