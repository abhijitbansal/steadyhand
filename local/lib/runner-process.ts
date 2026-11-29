/** Small process and file helpers of the runner (runner.ts): no state of its own. */
import { execFileSync } from "node:child_process";
import { accessSync, constants, realpathSync, statSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const PS_TIMEOUT_MS = 2_000;

export function isExecutable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

export const insideTempDir = (file: string): boolean => {
  try {
    const rel = path.relative(realpathSync(tmpdir()), realpathSync(file));
    return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  } catch {
    return false;
  }
};

export function realpathOrNull(file: string): string | null {
  try {
    return realpathSync(file);
  } catch {
    return null;
  }
}

export function removeFile(file: string): void {
  try {
    unlinkSync(file);
  } catch {
    // already gone
  }
}

/** True while any process is left in the group (EPERM means one exists that we may not signal). */
export function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** When a process started, as `ps` prints it (one-second resolution), or null when there is no such process or `ps` cannot say. */
export function processStart(pid: number): string | null {
  try {
    const env: Record<string, string> = { PATH: process.env.PATH ?? "", LC_ALL: "C" };
    const out = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: PS_TIMEOUT_MS, stdio: ["ignore", "pipe", "ignore"], env: env as NodeJS.ProcessEnv });
    return out.trim() || null;
  } catch {
    return null;
  }
}

/** A process's own start time, asked for until `ps` answers and then kept: a failed lookup (null) is never remembered, so one bad `ps` cannot leave `server_start: null` in every pid file. */
export function makeStartCache(pid: number, lookup: (pid: number) => string | null = processStart): () => string | null {
  let known: string | null = null;
  return () => {
    known ??= lookup(pid);
    return known;
  };
}

/**
 * False when the process now at `pid` started at a different time than recorded (the id was reused). A missing record (an older
 * file) or a process `ps` cannot see counts as the same, so the check can only clear a stale file, never hide a live run.
 */
export function sameProcess(pid: number, recordedStart: unknown): boolean {
  if (typeof recordedStart !== "string") return true;
  const now = processStart(pid);
  return now === null || now === recordedStart;
}

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
