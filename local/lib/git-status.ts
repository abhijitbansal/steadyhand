/** What `jf git status --json` says and how the manager and the pages read it. Names and counts only: there is no content here. */

export const GIT_FILE_STATES = ["modified", "added", "deleted", "renamed", "untracked"] as const;
export type GitFileState = (typeof GIT_FILE_STATES)[number];

export interface GitFile {
  path: string;
  state: GitFileState;
  /** True when `jf git commit` will take this path (the allowlist). A file that is not allowed is listed, never committed from here. */
  allowed: boolean;
}

export interface GitStatus {
  branch: string | null;
  detached: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  changed: GitFile[];
}

const MAX_TEXT = 400;
const MAX_COUNT = 1_000_000;
/** The trunks `jf git` and `jf local` refuse on (jobfinder/gitops.py and localbranch.py `TRUNKS`; a test compares them). */
export const TRUNK_BRANCHES: readonly string[] = ["main", "master"];

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_COUNT;
const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= MAX_TEXT;
const isState = (value: unknown): value is GitFileState => (GIT_FILE_STATES as readonly unknown[]).includes(value);

function parseFile(raw: unknown): GitFile | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { path, state, allowed } = raw as Record<string, unknown>;
  if (!isText(path) || !isState(state) || typeof allowed !== "boolean") return null;
  return { path, state, allowed };
}

/**
 * `jf git status --json` stdout to a GitStatus, or null when it is not exactly that shape. The result is rebuilt from the
 * known keys, so nothing else `jf` might print (or someone might add) can ride through to a page.
 */
export function parseGitStatus(stdout: string): GitStatus | null {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const { branch, detached, upstream, ahead, behind, changed } = raw as Record<string, unknown>;
  if (branch !== null && !isText(branch)) return null;
  if (upstream !== null && !isText(upstream)) return null;
  if (typeof detached !== "boolean" || !isCount(ahead) || !isCount(behind) || !Array.isArray(changed)) return null;
  const files = changed.map(parseFile);
  if (files.some((file) => file === null)) return null;
  return { branch: branch as string | null, detached, upstream: upstream as string | null, ahead, behind, changed: files as GitFile[] };
}

/** The words `jf git` uses when it refuses on a trunk or a detached HEAD (jobfinder/gitops.py BRANCH_FIRST). */
export const BRANCH_FIRST = "branch first: restart `jf local` without --no-branch";

/** Python's `str.casefold` for the names this rule meets: lower case, and the long s (U+017F), which casefold maps to `s` and `toLowerCase` leaves alone. */
const casefold = (name: string): string => name.toLowerCase().replaceAll("ſ", "s");

/**
 * The rule `jf git` applies to a branch name (`_unsafe_name` in jobfinder/gitops.py; a test feeds both the same names): a trunk or `HEAD` in any
 * letter case (a case-insensitive disk maps `Main` onto `main`), or a name starting `refs/` or `heads/`, which can alias another ref once shortened.
 * The runner (headless runs) and the Doctor use the same rule, so a branch that Commit refuses is one Claude will not edit the tracker on either.
 */
export function isUnsafeBranch(name: string): boolean {
  const folded = casefold(name);
  return TRUNK_BRANCHES.includes(folded) || folded === "head" || name.startsWith("refs/") || name.startsWith("heads/");
}

/**
 * Why Commit will not run on this branch, or null when the branch is fine: `jf git commit`'s own sentence, word for word
 * ("Commit will not run on main: ..."), so the page and the command read the same. `jf` stays the authority.
 */
export function branchRefusal(status: Pick<GitStatus, "branch" | "detached">): string | null {
  if (status.detached || status.branch === null) return `Commit will not run on a detached HEAD: ${BRANCH_FIRST}.`;
  if (isUnsafeBranch(status.branch)) return `Commit will not run on ${status.branch}: ${BRANCH_FIRST}.`;
  return null;
}

/** What the header chip reads: the branch and three counts, never a file name. */
export interface GitCounts {
  branch: string | null;
  ahead: number;
  behind: number;
  changed: number;
}

export const countsOf = (status: GitStatus): GitCounts => ({ branch: status.branch, ahead: status.ahead, behind: status.behind, changed: status.changed.length });

/** The counts-only answer, rebuilt from the known keys (a file list or anything else in it is dropped), or null when it is not that shape. */
export function parseGitCounts(raw: unknown): GitCounts | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const { branch, ahead, behind, changed } = raw as Record<string, unknown>;
  if (branch !== null && !isText(branch)) return null;
  if (!isCount(ahead) || !isCount(behind) || !isCount(changed)) return null;
  return { branch: branch as string | null, ahead, behind, changed };
}

export const chipText = (counts: GitCounts): string => `${counts.changed} changed · ${counts.ahead} to push · ${counts.behind} behind`;
export const chipIsAlert = (counts: GitCounts): boolean => counts.changed > 0 || counts.ahead > 0 || counts.behind > 0;

export const defaultCommitMessage = (today: string): string => `chore: tracker changes from the local manager (${today})`;

/** One commit takes at most this many files (the route refuses more, with its own message). */
export const MAX_COMMIT_PATHS = 200;
/** `jf git commit` takes one printable line of 5 to 120 characters. */
export const COMMIT_MESSAGE_MIN_CHARS = 5;
export const COMMIT_MESSAGE_MAX_CHARS = 120;

/** Allowed to commit, but never ticked for you: the answer bank holds the standing answers (and its rendering repeats them). */
export const UNTICKED_BY_DEFAULT: readonly string[] = ["profile/answer-bank.yaml", "profile/application-answers.md"];

/**
 * The names a find run's own scratch files go by inside `tracker/candidates/<run>/` (web or mail text, the manager's request, a write that died
 * before its rename). The same list as `SCRATCH_GLOBS` in jobfinder/candidates_schema.py, which `jf validate` and `jf candidates finish` use; a test
 * compares the two. They are allowed to commit (the tracker prefix) but never ticked for you, and `.gitignore` keeps them out of the list too.
 */
export const FIND_SCRATCH_GLOBS: readonly string[] = ["posting-*.json", "mail-*.txt", "link.txt", "links.json", "request.json", ".candidates-*.tmp"];

const globToPattern = (glob: string): string => glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*");
const FIND_SCRATCH_PATH = new RegExp(`^tracker/candidates/[^/]+/(?:${FIND_SCRATCH_GLOBS.map(globToPattern).join("|")})$`);

/** True for one of those scratch files directly inside a run folder. */
export const isFindScratch = (path: string): boolean => FIND_SCRATCH_PATH.test(path);

/**
 * The temp file of an atomic write under `tracker/` (`jf update` on a job.md, `jf index`): a dot file ending `.tmp`, left only when the writer is
 * killed between its write and its rename. `.gitignore` keeps it out of the list (its tracker rule for dot files ending .tmp); this is the second line, for a workspace
 * without that rule. Allowed to commit by the tracker prefix, never ticked for you.
 */
const WRITE_TEMP_PATH = /^tracker\/(?:[^/]+\/)*\.[^/]+\.tmp$/;
export const isWriteTemp = (path: string): boolean => WRITE_TEMP_PATH.test(path);

/** The request body of POST /api/git/commit. An empty `paths` with `push: true` is a push of what is already committed. */
export interface GitCommitRequest {
  paths: string[];
  message?: string;
  push: boolean;
}

/** What POST /api/git/commit answers on success: exactly these keys, never a diff or file content. `sha` is null for a push alone. */
export interface GitCommitResult {
  ok: true;
  sha: string | null;
  pushed: boolean;
  lines: string[];
}
