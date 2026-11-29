import { serialized } from "./actions";
import { readJson } from "./action-route";
import { authorize } from "./auth";
import type { LocalConfig } from "./config";
import { pageToday } from "./dates";
import { withTempFile } from "./ext-temp";
import {
  COMMIT_MESSAGE_MAX_CHARS, COMMIT_MESSAGE_MIN_CHARS, MAX_COMMIT_PATHS, countsOf, defaultCommitMessage, parseGitStatus, type GitStatus,
} from "./git-status";
import { gitStatusCache, resetGitStatusCache } from "./git-status-cache";
import { jsonResponse } from "./http";
import { maskOutput, runJf, type JfResult } from "./jf";
import { withWriteGate } from "./runner";

/**
 * The only way the manager commits or pushes. It runs `jf git status|commit|push` and nothing else: Node never starts git,
 * never reads a diff or a file, and answers with file names, a short sha and masked one-line results.
 */

export const STATUS_TTL_MS = 20_000;
const MAX_PATH_CHARS = 400;
/** `jf git commit` makes up to six git calls of 10 seconds, one of 30 and the add: 80 seconds in the worst case. These sit above it. */
export const COMMIT_TIMEOUT_MS = 120_000;
/** `jf git push` makes up to five calls of 10 seconds and the push itself of 60: 110 seconds in the worst case. */
export const PUSH_TIMEOUT_MS = 150_000;
const TOO_MANY_PATHS = `at most ${MAX_COMMIT_PATHS} files at a time`;
const BAD_MESSAGE = `the message must be one line of ${COMMIT_MESSAGE_MIN_CHARS} to ${COMMIT_MESSAGE_MAX_CHARS} characters`;
const SHA = /^[0-9a-f]{7,40}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const REFUSED = "refused:";
const GIT_ERROR = "error: git ";
const BAD_REQUEST = 400;
const BUSY = 409;
const REFUSAL = 422;
const UNAVAILABLE = 502;
const STATUS_UNAVAILABLE = "git status is not available for this workspace";
const GIT_FAILED = "git could not finish that. Run git status in a terminal to see why.";

const cache = gitStatusCache;
export { resetGitStatusCache };

export type StatusOutcome = { ok: true; status: GitStatus } | { ok: false; code: number; error: string };

/**
 * Stderr never reaches a browser whole. Only the first line, and only when it is one of `jf git`'s own fixed sentences
 * (a refusal, or a git failure it worded itself), masked; anything else becomes `fallback`.
 */
function failure(result: JfResult, fallback: string): { code: number; error: string } {
  const first = result.stderr.split("\n").find((line) => line.trim() !== "")?.trim() ?? "";
  if (result.code === 1 && first.startsWith(REFUSED)) return { code: REFUSAL, error: maskOutput(first.slice(REFUSED.length).trim()) };
  if (result.code === 2 && first.startsWith(GIT_ERROR)) return { code: UNAVAILABLE, error: maskOutput(first.slice("error: ".length)) };
  return { code: UNAVAILABLE, error: fallback };
}

/** `jf git status --json`, cached for 20 seconds; only a parsed success is cached. `force` skips the cache. */
export async function loadGitStatus(force = false, now: () => number = Date.now): Promise<StatusOutcome> {
  if (!force && cache.status !== null && now() - cache.at < STATUS_TTL_MS) return { ok: true, status: cache.status };
  let result: JfResult;
  try {
    result = await runJf(["git", "status", "--json"]);
  } catch {
    return { ok: false, code: UNAVAILABLE, error: STATUS_UNAVAILABLE };
  }
  const status = result.code === 0 ? parseGitStatus(result.stdout) : null;
  if (status === null) return { ok: false, ...(result.code === 0 ? { code: UNAVAILABLE, error: STATUS_UNAVAILABLE } : failure(result, STATUS_UNAVAILABLE)) };
  cache.at = now();
  cache.status = status;
  return { ok: true, status };
}

/** GET /api/git/status: branch, counts and changed file names. UI auth. */
export async function handleGitStatus(req: Request, cfg: LocalConfig): Promise<Response> {
  const denied = await authorize(req, "ui", cfg);
  if (denied) return denied;
  const outcome = await loadGitStatus();
  return outcome.ok ? jsonResponse({ ok: true, status: outcome.status }) : jsonResponse({ ok: false, error: outcome.error }, outcome.code);
}

/** GET /api/git/counts: the branch and three counts for the header chip, and no file name. The same cached read as the status. UI auth. */
export async function handleGitCounts(req: Request, cfg: LocalConfig): Promise<Response> {
  const denied = await authorize(req, "ui", cfg);
  if (denied) return denied;
  const outcome = await loadGitStatus();
  return outcome.ok ? jsonResponse({ ok: true, counts: countsOf(outcome.status) }) : jsonResponse({ ok: false, error: outcome.error }, outcome.code);
}

type Parsed ={ ok: true; paths: string[]; message: string; push: boolean } | { ok: false; error: string };

function parseCommitBody(raw: unknown): Parsed {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, error: "request must be an object" };
  const body = raw as Record<string, unknown>;
  if (!Object.keys(body).every((key) => ["paths", "message", "push"].includes(key))) return { ok: false, error: "request must have only paths, message and push" };
  const { paths, message, push } = body;
  if (typeof push !== "boolean") return { ok: false, error: "push must be true or false" };
  if (!Array.isArray(paths)) return { ok: false, error: "paths must be a list of file names" };
  if (paths.length > MAX_COMMIT_PATHS) return { ok: false, error: TOO_MANY_PATHS };
  if (!paths.every((path) => typeof path === "string" && path.length > 0 && path.length <= MAX_PATH_CHARS && !CONTROL.test(path))) {
    return { ok: false, error: "paths must be a list of file names" };
  }
  // No paths is a push of what is already committed: it needs push, and it carries no message.
  if (paths.length === 0) return push ? { ok: true, paths: [], message: "", push } : { ok: false, error: "nothing to commit or push" };
  if (message !== undefined && typeof message !== "string") return { ok: false, error: BAD_MESSAGE };
  const trimmed = (message ?? "").trim();
  if (trimmed === "") return { ok: true, paths: paths as string[], message: defaultCommitMessage(pageToday()), push };
  const oneLine = trimmed.length >= COMMIT_MESSAGE_MIN_CHARS && trimmed.length <= COMMIT_MESSAGE_MAX_CHARS && !CONTROL.test(trimmed);
  return oneLine ? { ok: true, paths: paths as string[], message: trimmed, push } : { ok: false, error: BAD_MESSAGE };
}

function failed(result: JfResult, extra: Record<string, unknown> = {}): Response {
  const { code, error } = failure(result, GIT_FAILED);
  return jsonResponse({ ok: false, error, ...extra }, code);
}

async function commitAndPush(paths: string[], message: string, push: boolean): Promise<Response> {
  let sha: string | null = null;
  const lines: string[] = [];
  if (paths.length > 0) {
    const committed = await withTempFile("paths.txt", `${paths.join("\n")}\n`, (pathsFile) =>
      withTempFile("message.txt", `${message}\n`, (messageFile) =>
        runJf(["git", "commit", "--paths-file", pathsFile, "--message-file", messageFile], { timeoutMs: COMMIT_TIMEOUT_MS })));
    if (committed.code !== 0) return failed(committed);
    const out = committed.stdout.trim();
    if (!SHA.test(out)) return jsonResponse({ ok: false, error: GIT_FAILED }, UNAVAILABLE);
    sha = out;
    lines.push(`Committed ${sha}.`); // built here from a checked sha, not masked: a sha with four digits in a row would read as a number
  }
  if (!push) return jsonResponse({ ok: true, sha, pushed: false, lines });
  const pushed = await runJf(["git", "push"], { timeoutMs: PUSH_TIMEOUT_MS });
  if (pushed.code !== 0) return failed(pushed, sha === null ? {} : { sha, pushed: false, lines });
  const pushLines = pushed.stdout.split("\n").map((line) => line.trim()).filter((line) => line !== "").map(maskOutput);
  return jsonResponse({ ok: true, sha, pushed: true, lines: [...lines, ...pushLines] });
}

/**
 * POST /api/git/commit {paths, message?, push}: commit exactly the ticked paths, then push when asked. UI auth with CSRF, size
 * cap, 409 while a Claude run is active, one write at a time. A success answers `{ok, sha, pushed, lines}`: never a diff or file content.
 */
export async function handleGitCommit(req: Request, cfg: LocalConfig): Promise<Response> {
  const denied = await authorize(req, "ui", cfg);
  if (denied) return denied;
  return withWriteGate(async () => {
    let parsed: Parsed;
    try {
      parsed = parseCommitBody(await readJson(req));
    } catch (error) {
      return jsonResponse({ ok: false, error: error instanceof Error ? error.message : "request is not valid JSON" }, BAD_REQUEST);
    }
    if (!parsed.ok) return jsonResponse({ ok: false, error: parsed.error }, BAD_REQUEST);
    const { paths, message, push } = parsed;
    try {
      return await serialized(() => commitAndPush(paths, message, push));
    } catch {
      return jsonResponse({ ok: false, error: GIT_FAILED }, UNAVAILABLE);
    } finally {
      resetGitStatusCache(); // the working tree just changed
    }
  }, (busy) => jsonResponse({ ok: false, error: busy }, BUSY));
}
