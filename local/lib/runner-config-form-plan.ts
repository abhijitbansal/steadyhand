/** The form-plan run's fixed lists: its slots, statuses, plan-folder files, read rules and extra denies. Like runner.ts and runner-config.ts it needs code-owner review. */
import { commandReadRelative, readFileTool, type RunOptions } from "./runner-config-base";

// ---- form-plan ---------------------------------------------------------------------------------------------------------------

/**
 * Form-plan. A plan for one application form: Read of 31 exact files (its command, the fact sheet, four files of the job, the five files of its plan folder and the
 * twenty draft and claims files it may write), Write (allowed as `Edit(//...)` rules, see `scratchEditRule`) of `plan.json` and those twenty draft files, and the two
 * commands `jf form-plan values <job> <n>` and `jf form-plan check <job> <n>`. No web, no Gmail, no other `jf` command. The form (page text, so untrusted) is in the
 * request file the manager had `jf form-plan request` write, never in the prompt, argv or environment; `request.json`, `hint.json`, `bank-index.json` and `values.json`
 * are `jf`'s, never writable (`values.json` freezes the keys `jf` released), and the applicant's files (`user.json`, `draft-<k>.user.md`) are neither readable nor writable.
 * These numbers and the files repeat scripts/hooks/runner_bash_guard.py (a drift test in runner-form-plan-config.test.ts compares them).
 */
export const FORM_PLAN_SLOTS = 99;
/** How many form-plan runs the manager runs at once; a third waits in its own list of five (runner.ts). */
export const FORM_PLAN_PARALLEL = 2;
/** Drafts per plan: `draft-1.md` to `draft-10.md`, each with a `.claims.yaml`. */
export const FORM_PLAN_DRAFTS = 10;
/** A plan is up to twenty turns and 150 fields of reasoning: longer than an answer's five minutes, still far short of a tailor run's twenty. */
export const FORM_PLAN_TIMEOUT_MS = 8 * 60_000;
/** The statuses a job may be in to take a plan (`FORM_PLAN_STATUSES` in jobfinder/formplan.py): the upload gate needs `tailored`. */
export const FORM_PLAN_JOB_STATUSES: readonly string[] = ["tailored"];

export const formPlanFolder = (job: string, n: number): string => `tracker/jobs/${job}/form-plans/${n}`;

/** The five fixed files of a plan folder, repository-relative: three that `jf form-plan request` wrote, `values.json` (`jf form-plan values`) and `plan.json` (the run's). */
export const FORM_PLAN_FILES = (job: string, n: number): string[] =>
  ["request.json", "hint.json", "bank-index.json", "values.json", "plan.json"].map((name) => `${formPlanFolder(job, n)}/${name}`);

/** The twenty files a form-plan run may write besides `plan.json`: a draft and its claims for k 1 to 10. */
const formPlanDraftFiles = (job: string, n: number): string[] =>
  Array.from({ length: FORM_PLAN_DRAFTS }, (_, i) => [`${formPlanFolder(job, n)}/draft-${i + 1}.md`, `${formPlanFolder(job, n)}/draft-${i + 1}.claims.yaml`]).flat();

/** The files a form-plan run writes: `plan.json` and the draft files. */
export const formPlanWrites = (job: string, n: number): string[] => [`${formPlanFolder(job, n)}/plan.json`, ...formPlanDraftFiles(job, n)];

/** The plan number a run is for, or an error: a run of this kind never starts without one (`runOptionsProblem` says why first). */
export function formPlanNumber(options: RunOptions | undefined): number {
  const n = options?.formPlan;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > FORM_PLAN_SLOTS) throw new Error("a form-plan run needs a plan number from 1 to 99");
  return n;
}

/** What a form-plan run reads: its command, the fact sheet, the job's posting and the three documents already sent or drafted for it, its plan folder's five files and its draft files (Write over a file needs a prior Read). */
export const formPlanReadTools = (job: string, repo: string, n: number): string[] =>
  [commandReadRelative("jf-form-plan-headless"), "profile/fact-sheet.md", ...["jd.md", "case.yaml", "resume.md", "cover.md"].map((name) => `tracker/jobs/${job}/${name}`), ...FORM_PLAN_FILES(job, n), ...formPlanDraftFiles(job, n)]
    .map((relative) => readFileTool(repo, relative));

/**
 * What a form-plan run never runs: every `jf form-plan` command but `values` and `check`, one rule each. Never `jf form-plan*`: a deny beats an allow, and that rule would stop the two the run needs
 * (a test checks that no deny rule matches them). The answer commands go too, and so does the bank (ALWAYS_DENIED already denies `jf bank*`).
 */
export const FORM_PLAN_EXTRA_DENIES: readonly string[] = [
  "Bash(uv run jf form-plan request*)", "Bash(uv run jf form-plan status*)", "Bash(uv run jf form-plan edit*)", "Bash(uv run jf form-plan resolve*)", "Bash(uv run jf form-plan clear*)",
  "Bash(uv run jf answer-*)",
];

/** Files of the plan folder `jf` or the applicant owns: the run never writes them (the posting, `job.md` and `messages/` are denied for writing as for an answer run). */
export const FORM_PLAN_READ_ONLY = ["request.json", "hint.json", "bank-index.json", "values.json", "user.json", "*.user.md"] as const;
/** The applicant's own files, which the run does not read either. */
export const FORM_PLAN_APPLICANT_FILES = ["user.json", "*.user.md"] as const;
