/** The answer run's fixed lists: its slots, statuses, files, read rules and extra denies. Like runner.ts and runner-config.ts it needs code-owner review. */
import { commandReadRelative, readFileTool, type RunOptions } from "./runner-config-base";

// ---- answer ------------------------------------------------------------------------------------------------------------------

/**
 * Answer. A drafted answer to one application question: Read of nine exact files, Write (allowed as `Edit(//...)` rules, see `scratchEditRule`) of the two draft
 * files of its own answer number, and the one `jf answer-guard <job> <n>` command. No web, no Gmail, no other `jf` command. The question is in the request file
 * the manager had `jf answer-request` write, never in the prompt, argv or environment. These numbers and the files repeat scripts/hooks/runner_bash_guard.py
 * (a drift test in runner-answer-config.test.ts compares them).
 */
export const ANSWER_SLOTS = 99;
/** How many answer runs the manager runs at once; a third waits in its own list (runner.ts). */
export const ANSWER_PARALLEL = 2;
export const ANSWER_TIMEOUT_MS = 5 * 60_000;
/** The statuses a job may be in to take an answer draft (`ANSWER_JOB_STATUSES` in jobfinder/answers.py): any job with a posting that is not closed. */
export const ANSWER_JOB_STATUSES: readonly string[] = ["pursue", "tailored", "applied", "screen", "interview"];

/** The request, the draft and the claims file of one answer, repository-relative. */
export const ANSWER_FILES = (job: string, n: number): string[] =>
  [`tracker/jobs/${job}/answers/request-${n}.json`, `tracker/jobs/${job}/answers/draft-${n}.md`, `tracker/jobs/${job}/answers/draft-${n}.claims.yaml`];

/** The two files an answer run writes: the answer and its claims. */
export const answerWrites = (job: string, n: number): string[] => ANSWER_FILES(job, n).slice(1);

/** The answer number a run is for, or an error: a run of this kind never starts without one (`runOptionsProblem` says why first). */
export function answerNumber(options: RunOptions | undefined): number {
  const n = options?.answer;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > ANSWER_SLOTS) throw new Error("an answer run needs an answer number from 1 to 99");
  return n;
}

/** What an answer run reads: its command, the fact sheet, the job's posting and the three documents already sent or drafted for it (the ones that exist), its request, and its own two drafts (Write over a file needs a prior Read). */
export const answerReadTools = (job: string, repo: string, n: number): string[] =>
  [commandReadRelative("jf-answer-headless"), "profile/fact-sheet.md", ...["jd.md", "case.yaml", "resume.md", "cover.md"].map((name) => `tracker/jobs/${job}/${name}`), ...ANSWER_FILES(job, n)]
    .map((relative) => readFileTool(repo, relative));

/** What an answer run never runs: the manager's three answer commands (the run has `answer-guard` alone), and the request file is not writable by it. */
export const ANSWER_EXTRA_DENIES: readonly string[] = ["Bash(uv run jf answer-request*)", "Bash(uv run jf answer-status*)", "Bash(uv run jf answer-edit*)"];
