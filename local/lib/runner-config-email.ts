/** The check-email run's fixed lists: its numbered scratch files, limits, status targets, exact shell rules and extra denies. Like runner.ts and runner-config.ts it needs code-owner review. */
import { commandReadRelative, readFileTool, scratchEditRule, slotNames } from "./runner-config-base";

/**
 * Check-email. Its files are fixed names, never a folder: the model writes a message into one of ten numbered body files and a
 * reply into one of three draft files, and `jf` reads them. The runner removes them before and after a run (they are scratch, and
 * must not reach the owner's `git add`). The numbers repeat scripts/hooks/runner_bash_guard.py (a drift test compares them).
 */
export const EMAIL_MESSAGE_SLOTS = 10;
export const EMAIL_DRAFT_SLOTS = 3;
export const EMAIL_CONTACT_KINDS = ["recruiter", "search-firm", "hiring-manager"] as const;
/** Limits of one run, counted by the hook in a counter file (scripts/hooks/runner_bash_guard.py repeats them; a drift test compares). */
export const EMAIL_CONTACT_LIMIT = 3;
/** The most seeds `jf email-seeds` keeps (jobfinder/email_seeds.py), repeated in the hook. */
export const MAX_QUERY_DOMAINS = 8;
export const MAX_QUERY_ADDRESSES = 12;
export const MAX_QUERY_RELAYS = 6;
export const EMAIL_STATUS_LIMIT = 1;
/**
 * The only statuses a check-email run sets. Owner decision (2026-10-25): `screen` and `interview`, along `allowed_next`. `offer` and
 * `rejected` (like accepted, declined, withdrawn, ghosted, applied) are REPORTED for the owner to apply, because a forged mail could
 * otherwise set a status that `jf set-status` cannot undo. The owner can widen this list here and in the hook.
 */
export const EMAIL_STATUS_TARGETS: readonly string[] = ["screen", "interview"];

export const EMAIL_BODY_FILES: readonly string[] = slotNames("inbox", EMAIL_MESSAGE_SLOTS);
export const EMAIL_DRAFT_FILES: readonly string[] = slotNames("draft", EMAIL_DRAFT_SLOTS);
/** Every scratch file a check-email run may create, relative to the job folder. */
export const EMAIL_SCRATCH_FILES: readonly string[] = [...EMAIL_BODY_FILES, ...EMAIL_DRAFT_FILES].map((name) => `messages/${name}`);

/** The targets a check-email run may set: `allowed_next` of the job's status, cut down to what an email can justify, in a fixed order. */
export function emailStatusTargets(allowedNext: readonly string[]): string[] {
  return EMAIL_STATUS_TARGETS.filter((target) => allowedNext.includes(target));
}

export const emailScratchTools = (job: string, repo: string): string[] =>
  EMAIL_SCRATCH_FILES.map((name) => scratchEditRule(repo, `tracker/jobs/${job}/${name}`));

/**
 * What a check-email run reads: its command, the fact sheet (for a draft), this job's record, and its own three draft files (a
 * Write over an existing file needs a prior Read, and a draft is rewritten after a guard finding). Not the messages folder, not the posting.
 */
export const checkEmailReadTools = (job: string, repo: string): string[] =>
  [commandReadRelative("jf-check-email-job"), "profile/fact-sheet.md", `tracker/jobs/${job}/job.md`, ...EMAIL_DRAFT_FILES.map((name) => `tracker/jobs/${job}/messages/${name}`)]
    .map((relative) => readFileTool(repo, relative));

/**
 * Exact Bash rules of a check-email run, one per command shape of `.claude/commands/jf-check-email-job.md`. Values that change per
 * message (a date, an address, an id) are `*`; the permission matcher cannot be stricter, so scripts/hooks/runner_bash_guard.py
 * gives every one of them a pattern and is the exact layer. The fixed words, the order of the options and the folder are not wild.
 */
export const checkEmailShellTools = (job: string, allowedNext: readonly string[]): string[] => [
  `Bash(uv run jf email-seeds ${job})`,
  ...EMAIL_BODY_FILES.map((name) => `Bash(uv run jf add-message ${job} --direction in --channel email --date * --counterpart * --subject-first-line --body-file tracker/jobs/${job}/messages/${name} --gmail-id * --thread-id *)`),
  ...EMAIL_DRAFT_FILES.map((name) => `Bash(uv run jf guard --quiet-terms tracker/jobs/${job}/messages/${name})`),
  ...emailStatusTargets(allowedNext).map((target) => `Bash(uv run jf set-status ${job} ${target})`),
  ...EMAIL_CONTACT_KINDS.map((kind) => `Bash(uv run jf add-contact --new-only --name * --kind ${kind} --company * --email * --job ${job})`),
  "Bash(uv run jf validate)", "Bash(uv run jf index)",
];

/** The one fixed deny a check-email run drops (it sets a status through exact allow rules instead), and what it adds. */
export const EMAIL_UNDENIED: ReadonlySet<string> = new Set(["Bash(uv run jf set-status*)"]);
/** No bare `Edit` (see FIND_EXTRA_DENIES): it would deny the `Write` of the scratch files too. The job's protected files are denied by path in `runDenies`. */
export const EMAIL_EXTRA_DENIES: readonly string[] = ["Bash(uv run jf upsert*)", "Bash(uv run jf update*)", "Bash(uv run jf tailor*)"];
