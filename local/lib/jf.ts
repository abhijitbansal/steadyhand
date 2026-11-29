import { execFile } from "node:child_process";
import { localConfig } from "./config";

export type JfResult = { code: number; stdout: string; stderr: string };
/** The door a change came through, as `jf` stamps it into a job's history (`JF_VIA`). */
export type JfVia = "manager" | "panel";
export type JfRunOptions = { stdin?: string; timeoutMs?: number; via?: JfVia };
export type JfRunner = (args: readonly string[], opts?: JfRunOptions) => Promise<JfResult>;

const TIMEOUT_MS = 60_000;
const MAX_BUFFER = 16 * 1024 * 1024;

/** Only these reach the child. JF_TODAY (a date override), JF_OWNER_DOMAINS (the owner's own mail domains, which `jf email-seeds` never searches) and the three variables that say where the private answers file is (JF_PRIVATE_ANSWERS, JF_CONFIG_DIR, XDG_CONFIG_HOME: paths, so `jf` here finds the file `jf bank privatize-comp` wrote in a terminal) pass through when set; secrets never do.
 * `JF_VIA` (which door a history entry came through) is set only when the caller names one, and is never read from this process's own
 * environment: a headless `claude -p` run is built from this function without `via`, so it never carries the manager's door. */
export function childEnv(root: string, via?: JfVia): Record<string, string> {
  const env: Record<string, string> = { JF_ROOT: root };
  for (const name of ["PATH", "HOME", "LANG", "JF_TODAY", "JF_OWNER_DOMAINS", "JF_PRIVATE_ANSWERS", "JF_CONFIG_DIR", "XDG_CONFIG_HOME"]) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  if (via !== undefined) env.JF_VIA = via;
  return env;
}

const NOT_CONFIGURED = "jf bridge is not configured";

const execJf: JfRunner = (args, opts) =>
  new Promise<JfResult>((resolve, reject) => {
    let cfg: ReturnType<typeof localConfig>;
    try {
      cfg = localConfig();
    } catch {
      return reject(new Error(NOT_CONFIGURED)); // fixed text: no variable names reach a caller
    }
    const child = execFile(
      cfg.python,
      ["-m", "jobfinder.cli", "--root", cfg.root, ...args],
      { cwd: cfg.repo, timeout: opts?.timeoutMs ?? TIMEOUT_MS, maxBuffer: MAX_BUFFER, env: childEnv(cfg.root, opts?.via) as NodeJS.ProcessEnv, encoding: "utf8" },
      (error, stdout, stderr) => {
        if (!error) return resolve({ code: 0, stdout, stderr });
        // A numeric `code` is the child's own exit status (1 findings, 2 error); anything else never ran to completion.
        if (typeof error.code === "number") return resolve({ code: error.code, stdout, stderr });
        reject(new Error(error.killed ? "jf timed out" : `jf could not run (${String(error.code ?? error.name)})`));
      },
    );
    child.stdin?.on("error", () => undefined); // an early-exiting child closes stdin: the exit code tells the story
    child.stdin?.end(opts?.stdin ?? "");
  });

let runner: JfRunner = execJf;

/** Test seam: pass null to restore the real runner. */
export function setJfRunner(fn: JfRunner | null): void {
  runner = fn ?? execJf;
}

export function runJf(args: readonly string[], opts?: JfRunOptions): Promise<JfResult> {
  return runner(args, opts);
}

const MAX_STDERR = 300;
const TOKEN_LIKE = /[A-Za-z0-9_-]{20,}/g;
/** A value holding a token-like run (20 or more letters, digits, "_" or "-"): the same test safeStderr masks with. */
export const looksLikeToken = (value: string): boolean => new RegExp(TOKEN_LIKE.source).test(value);
// 4+ digits, allowing thousands separators and decimals (100,000 / 1.850.000), so comp figures cannot survive.
const NUMBERISH = /\d(?:[,._']?\d){3,}/g;

/** The only form of jf stderr that may reach a browser: no long numbers, no token-like runs, at most 300 characters. */
export function safeStderr(stderr: string): string {
  return stderr.replace(TOKEN_LIKE, "[…]").replace(NUMBERISH, "[…]").slice(0, MAX_STDERR);
}

const JOB_SHAPED = /(\d{4}-\d{2}-\d{2}-[a-z0-9-]{1,120})/;

/**
 * Masking for jf stdout lines that go to a browser: like safeStderr, but job ids and message file names (which start
 * with a date and would otherwise read as numbers and tokens) pass through unmasked.
 */
export function maskOutput(line: string): string {
  return line
    .split(JOB_SHAPED)
    .map((part, index) => (index % 2 === 1 ? part : part.replace(TOKEN_LIKE, "[…]").replace(NUMBERISH, "[…]")))
    .join("")
    .slice(0, MAX_STDERR);
}
