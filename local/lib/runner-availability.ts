/** Whether Claude may start now: finding `claude`, the settings and hook checks, the branch rule and the extension's cached answer. Like runner.ts it needs code-owner review. */
import path from "node:path";
import { execFile } from "node:child_process";
import { type LocalConfig } from "./config";
import { BRANCH_FIRST, isUnsafeBranch } from "./git-status";
import { applyGuardPath, checkLocalSettings, checkRunnerAnswerHooks, checkRunnerApplyHooks, checkRunnerDoctorHooks, checkRunnerEmailHooks, checkRunnerFindHooks, checkRunnerFormPlanHooks, checkRunnerSettings, checkSettings, commandPath, FIND_CRITERIA_FILE, findNeedsCriteria, KINDS, repoPathProblem, type RunKind, runnerFindGuardPath, runnerApplyGuardPath, runnerFormPlanGuardPath, runnerHookPath, runnerSettingsPath, type RunOptions, settingsPath } from "./runner-config";
import { cleanAllEmailScratch } from "./runner-email";
import { EARLIER_RUN, earlierRun } from "./runner-pidfile";
import { insideTempDir, isExecutable, realpathOrNull } from "./runner-process";
import { type Availability, type BranchProbe, isFile, state } from "./runner-state";

const BRANCH_TIMEOUT_MS = 5_000;

const HAND_RUN = "Or run it by hand in a Claude Code session in this repository: ";

const gitBranch: BranchProbe = (root) =>
  new Promise((resolve) => {
    const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" };
    execFile("git", ["-C", root, "symbolic-ref", "--quiet", "--short", "HEAD"], { timeout: BRANCH_TIMEOUT_MS, env: env as NodeJS.ProcessEnv, encoding: "utf8" },
      (error: Error | null, stdout: string) => resolve(error ? null : stdout.trim() || null));
  });

/**
 * Absolute path of `claude`, resolved once found (a miss is not cached). Relative PATH entries are skipped (they would resolve against the
 * repository, which a run can write to). `JF_CLAUDE_BIN` is honoured only when NODE_ENV is "test" and the file is inside
 * the temp directory, so a stray `NODE_ENV=test` in the owner's shell cannot swap the binary in production.
 */
export function resolveClaude(env: NodeJS.ProcessEnv = process.env): string | null {
  if (state.claudeBin) return state.claudeBin; // only a hit is cached: a miss looks again, so installing claude needs no restart
  const override = env.NODE_ENV === "test" ? env.JF_CLAUDE_BIN : undefined;
  if (override) {
    state.claudeBin = path.isAbsolute(override) && isExecutable(override) && insideTempDir(override) ? path.resolve(override) : null;
    return state.claudeBin;
  }
  const found = (env.PATH ?? "").split(path.delimiter).filter((dir) => dir !== "" && path.isAbsolute(dir)).map((dir) => path.join(dir, "claude")).find(isExecutable);
  state.claudeBin = found === undefined ? null : path.resolve(found);
  return state.claudeBin;
}

/** How long `claude --version` may take before the Doctor gives up on it. */
const VERSION_TIMEOUT_MS = 5_000;

/**
 * The first line `claude --version` prints, or null when it does not run, fails or prints nothing. Only PATH, HOME and LANG reach the child;
 * `bin` is the resolved absolute path from `resolveClaude`, never something a request chose.
 */
export function claudeVersion(bin: string): Promise<string | null> {
  const env: Record<string, string> = {};
  for (const name of ["PATH", "HOME", "LANG"]) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return new Promise((resolve) => {
    execFile(bin, ["--version"], { timeout: VERSION_TIMEOUT_MS, maxBuffer: 64 * 1024, env: env as NodeJS.ProcessEnv, encoding: "utf8" }, (error, stdout) => {
      const first = error ? "" : (stdout.split(/\r?\n/).find((line) => line.trim() !== "") ?? "").trim();
      resolve(first === "" ? null : first.slice(0, 200));
    });
  });
}

/** Once per server start, when no run of an earlier server may be writing: remove every job's leftover Check email scratch files (a killed run leaves mail text behind). */
function cleanScratchAtStart(cfg: LocalConfig): void {
  if (state.startCleaned || state.runs.size > 0) return;
  if (earlierRun(cfg) !== null) return; // an earlier server's run may still be using them: try again at the next look
  state.startCleaned = true;
  try {
    cleanAllEmailScratch(cfg.root);
  } catch {
    // an unreadable tracker folder is reported by `jf validate`, not here
  }
}

/**
 * The real path of the repository when the workspace (JF_ROOT) is that same folder, else null. A run edits the tracker in the checkout it is
 * started from, so any other layout is refused; the Doctor's `workspace-is-repo` check reads the same rule.
 */
export function workspaceRepoReal(cfg: LocalConfig): string | null {
  const repoReal = realpathOrNull(cfg.repo);
  return repoReal !== null && repoReal === realpathOrNull(cfg.root) ? repoReal : null;
}

export async function availability(kind: RunKind, cfg: LocalConfig, job?: string, options: RunOptions = {}): Promise<Availability> {
  cleanScratchAtStart(cfg);
  const hand = HAND_RUN + KINDS[kind].handCommand(job ?? "<job>");
  const no = (reason: string, hint: string | null = hand): Availability => ({ available: false, reason, hint });
  if (resolveClaude() === null) return no("Claude Code (`claude`) was not found on this machine.");
  if (!isFile(commandPath(cfg.repo, kind))) return no(`This workspace has no .claude/commands/${KINDS[kind].command}.md, so Claude has no instructions for it.`);
  if (findNeedsCriteria(options.mode) && !isFile(path.join(cfg.repo, FIND_CRITERIA_FILE))) {
    return no(`This workspace has no ${FIND_CRITERIA_FILE}, which a search judges by; run \`uv run jf criteria render\` first.`, null);
  }
  const settings = checkSettings(settingsPath(cfg.repo));
  if (!settings.ok) return no(`Safety settings check failed: ${settings.reason}.`, null);
  const runnerSettings = checkRunnerSettings(runnerSettingsPath(cfg.repo));
  if (!runnerSettings.ok) return no(`Safety settings check failed: ${runnerSettings.reason}.`, null);
  // A find run needs the file hooks (Read, Write, Edit) in every mode, and the web hooks (WebFetch, WebSearch) where it has the web: they hold it to its mode's exact files and to plain public pages.
  // A doctor run needs the Read hook, which holds its one file call to its command file.
  // A check-email run needs the Write and Edit hooks, which hold its writes to its thirteen scratch files.
  // An answer run needs the Read, Write and Edit hooks, which hold it to its nine files and its two drafts; a form-plan run needs the same hooks, which hold it to its 31 files and its 21 outputs.
  // An apply run needs those and both browser hooks, one in each settings file.
  const kindHooks = kind === "find-jobs" ? checkRunnerFindHooks(runnerSettingsPath(cfg.repo), options.mode) : kind === "doctor" ? checkRunnerDoctorHooks(runnerSettingsPath(cfg.repo))
    : kind === "check-email" ? checkRunnerEmailHooks(runnerSettingsPath(cfg.repo)) : kind === "answer" ? checkRunnerAnswerHooks(runnerSettingsPath(cfg.repo))
      : kind === "form-plan" ? checkRunnerFormPlanHooks(runnerSettingsPath(cfg.repo))
        : kind === "apply" ? checkRunnerApplyHooks(runnerSettingsPath(cfg.repo), settingsPath(cfg.repo)) : runnerSettings;
  if (!kindHooks.ok) return no(`Safety settings check failed: ${kindHooks.reason}.`, null);
  if (!isFile(runnerHookPath(cfg.repo))) return no("Safety settings check failed: the shell allow-list hook script (scripts/hooks/runner_bash_guard.py) is missing.", null);
  if (!isFile(runnerFindGuardPath(cfg.repo))) return no("Safety settings check failed: the find-jobs rules the shell allow-list hook loads (scripts/hooks/runner_find_guard.py) are missing.", null);
  if (!isFile(runnerFormPlanGuardPath(cfg.repo))) return no("Safety settings check failed: the form-plan rules the shell allow-list hook loads (scripts/hooks/runner_form_plan_guard.py) are missing.", null);
  if (!isFile(runnerApplyGuardPath(cfg.repo))) return no("Safety settings check failed: the apply run's rules the shell allow-list hook loads (scripts/hooks/runner_apply_guard.py) are missing.", null);
  if (!isFile(path.join(cfg.repo, "jobfinder", "employer.py"))) return no("Safety settings check failed: the current-employer rule the shell allow-list hook loads (jobfinder/employer.py) is missing.", null);
  if (!isFile(path.join(cfg.repo, "jobfinder", "platforms.py"))) return no("Safety settings check failed: the host lists the shell allow-list hook loads (jobfinder/platforms.py) are missing.", null);
  if (!isFile(path.join(cfg.repo, "jobfinder", "archetypes.py"))) return no("Safety settings check failed: the archetype rule the shell allow-list hook loads (jobfinder/archetypes.py) is missing.", null);
  if (kind === "apply" && !isFile(applyGuardPath(cfg.repo))) return no("Safety settings check failed: the click hook (scripts/hooks/apply_guard.py) is missing.", null);
  const local = checkLocalSettings(cfg.repo);
  if (!local.ok) return no(`Safety settings check failed: ${local.reason}.`, null);
  const repoReal = workspaceRepoReal(cfg);
  if (repoReal === null) {
    return no("Claude only runs when the workspace and the repository are the same folder (JF_ROOT is somewhere else).", null);
  }
  const pathProblem = repoPathProblem(repoReal);
  if (pathProblem) return no(`${pathProblem[0].toUpperCase()}${pathProblem.slice(1)}.`, null);
  const earlier = earlierRun(cfg);
  if (earlier !== null) {
    return no(EARLIER_RUN(earlier), null);
  }
  const branch = await (state.branchProbe ?? gitBranch)(cfg.root);
  if (branch === null || isUnsafeBranch(branch)) return no(`Claude will not edit the tracker on ${branch ?? "a detached HEAD or outside a git checkout"}: ${BRANCH_FIRST}.`, null);
  return { available: true, reason: null, hint: null };
}

/** How long the extension's polls reuse one availability answer (each look runs `ps`, `git` and file checks). */
export const AVAILABILITY_TTL_MS = 10_000;

/**
 * `availability` for a poller (the extension's jobs poll): the answer for a kind and job is kept for AVAILABILITY_TTL_MS and
 * forgotten when a run starts or ends. A decision to start a run never uses it (startRun looks fresh).
 */
export async function cachedAvailability(kind: RunKind, cfg: LocalConfig, job?: string, options: RunOptions = {}): Promise<Availability> {
  const key = `${kind}|${job ?? ""}|${options.mode ?? ""}|${cfg.repo}|${cfg.root}`;
  const now = (state.clock ?? Date.now)();
  const hit = state.availCache.get(key);
  if (hit && now - hit.at >= 0 && now - hit.at < AVAILABILITY_TTL_MS) return hit.result;
  const result = await availability(kind, cfg, job, options);
  state.availCache.set(key, { at: now, result });
  return result;
}
