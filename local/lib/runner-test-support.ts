/** Shared rig for the runner tests: a workspace, a repo with the project settings, and a fake `claude` executable. Never the real CLI. */
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { LocalConfig } from "./config";
import type { JfRunner } from "./jf";
import { listRuns } from "./runner";
import { PAIR_TOKEN, testConfig } from "./test-support";

export const JOB = "2026-10-21-acme-vp";
export const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");

const FAKE = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const dir = __dirname;
const cfg = JSON.parse(fs.readFileSync(path.join(dir, "fake-config.json"), "utf8"));
fs.writeFileSync(path.join(dir, "env.json"), JSON.stringify(process.env));
fs.writeFileSync(path.join(dir, "cwd.txt"), process.cwd());
fs.writeFileSync(path.join(dir, "pid.txt"), String(process.pid));
if (cfg.watch) fs.writeFileSync(path.join(dir, "present.json"), JSON.stringify(cfg.watch.map((rel) => fs.existsSync(path.join(process.cwd(), rel)))));
if (process.env.JF_RUN_COUNTER_FILE) {
  // What the manager handed this run: the counter file must exist, be 0600 and hold zero counts and the run's nonce.
  try {
    const st = fs.statSync(process.env.JF_RUN_COUNTER_FILE);
    fs.writeFileSync(path.join(dir, "counter.json"), JSON.stringify({ mode: st.mode & 0o777, content: fs.readFileSync(process.env.JF_RUN_COUNTER_FILE, "utf8") }));
  } catch (error) {
    fs.writeFileSync(path.join(dir, "counter.json"), JSON.stringify({ missing: true }));
  }
}
if (process.env.JF_RUN_JOB) {
  // One file per run, so several children at once (parallel tailor runs) do not overwrite each other's record.
  fs.mkdirSync(path.join(dir, "jobs"), { recursive: true });
  fs.writeFileSync(path.join(dir, "jobs", process.env.JF_RUN_JOB + ".pid"), String(process.pid));
}
if (process.env.JF_RUN_ANSWER) {
  // One record per answer run (several run at once for one job), so a test can read each run's argv and environment.
  fs.mkdirSync(path.join(dir, "answers"), { recursive: true });
  fs.writeFileSync(path.join(dir, "answers", process.env.JF_RUN_JOB + "-" + process.env.JF_RUN_ANSWER + ".json"), JSON.stringify({ argv: process.argv.slice(2), env: process.env, pid: process.pid }));
}
if (process.env.JF_RUN_FORM_PLAN) {
  // One record per form-plan run, the same way.
  fs.mkdirSync(path.join(dir, "form-plans"), { recursive: true });
  fs.writeFileSync(path.join(dir, "form-plans", process.env.JF_RUN_JOB + "-" + process.env.JF_RUN_FORM_PLAN + ".json"), JSON.stringify({ argv: process.argv.slice(2), env: process.env, pid: process.pid }));
}
if (process.env.JF_RUN_APPLY) {
  // One record per apply run, the same way.
  fs.mkdirSync(path.join(dir, "applies"), { recursive: true });
  fs.writeFileSync(path.join(dir, "applies", process.env.JF_RUN_JOB + "-" + process.env.JF_RUN_APPLY + ".json"), JSON.stringify({ argv: process.argv.slice(2), env: process.env, pid: process.pid }));
}
fs.writeFileSync(path.join(dir, "argv.json"), JSON.stringify(process.argv.slice(2))); // last: "started" means everything is written
if (cfg.grandchild) {
  // A process that outlives its parent unless the whole group is signalled (stands in for uv, Chrome, an MCP server).
  const sleeper = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  fs.writeFileSync(path.join(dir, "grandchild.txt"), String(sleeper.pid));
}
if (cfg.stdoutEarly) process.stdout.write(cfg.stdoutEarly); // what a live run prints before it ends: stream events, while the child is still running
const finish = () => {
  if (cfg.counterBump && process.env.JF_RUN_COUNTER_FILE) {
    // Stands in for the hook: it counts the calls it allowed in the run's counter file.
    const file = process.env.JF_RUN_COUNTER_FILE;
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), ...cfg.counterBump }));
  }
  for (const [rel, content] of Object.entries(cfg.writeFiles ?? {})) {
    const file = path.join(process.cwd(), rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  if (cfg.stderr) process.stderr.write(cfg.stderr);
  const done = () => process.exit(cfg.exitCode ?? 0);
  if (cfg.stdout !== undefined) process.stdout.write(cfg.stdout, done); // a pipe write can be async: exit only once a large stream has been flushed
  else done();
};
setTimeout(finish, cfg.sleepMs ?? 0);
`;

export interface Rig {
  cfg: LocalConfig;
  dir: string;
  configure: (c: Record<string, unknown>) => void;
  read: (name: string) => string;
  started: () => boolean;
}

export function resultJson(over: Record<string, unknown> = {}): string {
  return JSON.stringify({ type: "result", subtype: "success", is_error: false, total_cost_usd: 0.0123, num_turns: 3, result: "Drafted.\nTAILOR_RESULT: ok", ...over });
}

/** What `claude -p --output-format stream-json --verbose` prints: one JSON event per line. With `result`, the final result event (carrying that text) comes last. */
export function streamOf(events: readonly object[], result?: string): string {
  const lines = events.map((event) => JSON.stringify(event));
  if (result !== undefined) lines.push(resultJson({ result }));
  return `${lines.join("\n")}\n`;
}

export function rig(): Rig {
  const base = mkdtempSync(path.join(tmpdir(), "jf-runner-"));
  const repo = path.join(base, "repo");
  const root = repo; // the tracker lives in the repository checkout: a runner refuses any other layout
  mkdirSync(path.join(repo, ".claude", "commands"), { recursive: true });
  copyFileSync(path.join(REPO_ROOT, ".claude", "settings.json"), path.join(repo, ".claude", "settings.json"));
  copyFileSync(path.join(REPO_ROOT, ".claude", "runner-settings.json"), path.join(repo, ".claude", "runner-settings.json"));
  mkdirSync(path.join(repo, "scripts", "hooks"), { recursive: true });
  copyFileSync(path.join(REPO_ROOT, "scripts", "hooks", "runner_bash_guard.py"), path.join(repo, "scripts", "hooks", "runner_bash_guard.py"));
  copyFileSync(path.join(REPO_ROOT, "scripts", "hooks", "runner_find_guard.py"), path.join(repo, "scripts", "hooks", "runner_find_guard.py")); // the hook loads the find-jobs rules from beside itself
  copyFileSync(path.join(REPO_ROOT, "scripts", "hooks", "runner_form_plan_guard.py"), path.join(repo, "scripts", "hooks", "runner_form_plan_guard.py")); // and the form-plan rules
  copyFileSync(path.join(REPO_ROOT, "scripts", "hooks", "runner_apply_guard.py"), path.join(repo, "scripts", "hooks", "runner_apply_guard.py")); // and the apply run's
  copyFileSync(path.join(REPO_ROOT, "scripts", "hooks", "apply_guard.py"), path.join(repo, "scripts", "hooks", "apply_guard.py")); // the project settings wire it for every browser call
  mkdirSync(path.join(repo, "jobfinder"), { recursive: true });
  copyFileSync(path.join(REPO_ROOT, "jobfinder", "employer.py"), path.join(repo, "jobfinder", "employer.py")); // the hook loads the one current-employer predicate from here
  copyFileSync(path.join(REPO_ROOT, "jobfinder", "archetypes.py"), path.join(repo, "jobfinder", "archetypes.py")); // and the archetype rule
  mkdirSync(path.join(repo, "profile"), { recursive: true });
  copyFileSync(path.join(REPO_ROOT, "tests", "fixtures", "employer", "vandelay.json"), path.join(repo, "profile", "employer.json")); // the fictional current employer
  copyFileSync(path.join(REPO_ROOT, "jobfinder", "platforms.py"), path.join(repo, "jobfinder", "platforms.py")); // and the host classes and the owner lookup from here
  writeFileSync(path.join(repo, ".claude", "commands", "jf-tailor-headless.md"), "# stub\n");
  mkdirSync(path.join(root, "tracker", "jobs", JOB), { recursive: true });
  writeFileSync(path.join(root, "tracker", "jobs", JOB, "job.md"), "---\n---\n");
  const fakeDir = path.join(base, "bin");
  mkdirSync(fakeDir);
  const bin = path.join(fakeDir, "claude");
  writeFileSync(bin, FAKE);
  chmodSync(bin, 0o755);
  const configure = (c: Record<string, unknown>) => writeFileSync(path.join(fakeDir, "fake-config.json"), JSON.stringify(c));
  configure({ stdout: resultJson() });
  process.env.JF_CLAUDE_BIN = bin;
  const cfg = testConfig({ repo, root, pairTokenFile: path.join(base, "cfg", "jf-local", "pair-token") });
  mkdirSync(path.dirname(cfg.pairTokenFile), { recursive: true });
  writeFileSync(cfg.pairTokenFile, `${PAIR_TOKEN}\n`, { mode: 0o600 });
  return {
    cfg, dir: fakeDir, configure,
    read: (name) => readFileSync(path.join(fakeDir, name), "utf8"),
    started: () => existsSync(path.join(fakeDir, "argv.json")),
  };
}

/** `jf local-data` output with one job in the given status. */
export const localData = (status = "pursue", extra: Record<string, unknown> = {}, transitions?: Record<string, string[]>) => JSON.stringify({
  generated_at: "2026-10-25T00:00:00+00:00", enums: { statuses: [], channels: [], apply_methods: [], ...(transitions ? { transitions } : {}) }, site_url: null, owner: { display_name: "Jordan Example", file_stem: "Jordan-Example" },
  jobs: [{ id: JOB, status, company: "Acme", title: "VP", link_token: null, ...extra }], contacts: [], bank: [], candidates: [], ignored: [],
});

/** `jf local-data` output with several jobs (each in the given status, company "Acme" and title "VP" unless given); `localData` keeps its one-job shape. */
export const localDataJobs = (jobs: ReadonlyArray<{ id: string; status?: string; company?: string; title?: string }>) => JSON.stringify({
  generated_at: "2026-10-25T00:00:00+00:00", enums: { statuses: [], channels: [], apply_methods: [] }, site_url: null, owner: { display_name: "Jordan Example", file_stem: "Jordan-Example" },
  jobs: jobs.map((j) => ({ id: j.id, status: j.status ?? "pursue", company: j.company ?? "Acme", title: j.title ?? "VP", link_token: null })), contacts: [], bank: [], candidates: [], ignored: [],
});

/** What the fake `claude` saw of one answer run (its argv, environment and pid), from the record it wrote when it started. */
export const answerRecord = (r: Rig, job: string, n: number): { argv: string[]; env: Record<string, string>; pid: number } =>
  JSON.parse(r.read(path.join("answers", `${job}-${n}.json`)));

/** True once the fake `claude` has started the answer run of this job and number. */
export const answerStarted = (r: Rig, job: string, n: number): boolean => existsSync(path.join(r.dir, "answers", `${job}-${n}.json`));

export interface AnswerJf {
  runner: JfRunner;
  /** Every `jf answer-request` call: its arguments, what came on stdin and the door. */
  requests: { args: string[]; stdin: string | undefined; via: string | undefined }[];
}

/**
 * A `jf` for the answer tests: `answer-request` mints the next number of the job and records the call; `local-data` lists these jobs in the status
 * `statusOf` gives; anything else is `other` (default: nothing printed, exit 0). The real `jf` is never run.
 */
export function answerJf(options: { jobs?: readonly string[]; statusOf?: (job: string) => string; other?: JfRunner; refuse?: string } = {}): AnswerJf {
  const jobs = options.jobs ?? [JOB];
  const statusOf = options.statusOf ?? (() => "pursue");
  const minted = new Map<string, number>();
  const requests: AnswerJf["requests"] = [];
  const runner: JfRunner = async (args, opts) => {
    if (args[0] === "answer-request") {
      requests.push({ args: [...args], stdin: opts?.stdin, via: opts?.via });
      if (options.refuse !== undefined) return { code: 2, stdout: "", stderr: `error: ${options.refuse}\n` };
      const n = (minted.get(args[1]) ?? 0) + 1;
      minted.set(args[1], n);
      return { code: 0, stdout: `${n}\n`, stderr: "" };
    }
    if (args[0] === "local-data") return { code: 0, stdout: localDataJobs(jobs.map((id) => ({ id, status: statusOf(id) }))), stderr: "" };
    return options.other ? options.other(args, opts) : { code: 0, stdout: "", stderr: "" };
  };
  return { runner, requests };
}

/** What the fake `claude` saw of one form-plan run (its argv, environment and pid), from the record it wrote when it started. */
export const formPlanRecord = (r: Rig, job: string, n: number): { argv: string[]; env: Record<string, string>; pid: number } =>
  JSON.parse(r.read(path.join("form-plans", `${job}-${n}.json`)));

/** True once the fake `claude` has started the form-plan run of this job and number. */
export const formPlanStarted = (r: Rig, job: string, n: number): boolean => existsSync(path.join(r.dir, "form-plans", `${job}-${n}.json`));

export interface FormPlanJf {
  runner: JfRunner;
  /** Every `jf form-plan request` call: its arguments, what came on stdin and the door. */
  requests: { args: string[]; stdin: string | undefined; via: string | undefined }[];
  /** Every `jf form-plan status` call (the check after a run ends). */
  statuses: string[][];
}

/**
 * A `jf` for the form-plan tests: `form-plan request` mints the next number of the job and records the call; `form-plan status` is recorded; `local-data` lists
 * these jobs in the status `statusOf` gives (default tailored); anything else is `other` (default: nothing printed, exit 0). The real `jf` is never run.
 */
export function formPlanJf(options: { jobs?: readonly string[]; statusOf?: (job: string) => string; other?: JfRunner; refuse?: string; code?: number } = {}): FormPlanJf {
  const jobs = options.jobs ?? [JOB];
  const statusOf = options.statusOf ?? (() => "tailored");
  const minted = new Map<string, number>();
  const requests: FormPlanJf["requests"] = [];
  const statuses: FormPlanJf["statuses"] = [];
  const runner: JfRunner = async (args, opts) => {
    if (args[0] === "form-plan" && args[1] === "request") {
      requests.push({ args: [...args], stdin: opts?.stdin, via: opts?.via });
      if (options.refuse !== undefined) return { code: options.code ?? 2, stdout: "", stderr: `error: ${options.refuse}\n` };
      const n = (minted.get(args[2]) ?? 0) + 1;
      minted.set(args[2], n);
      return { code: 0, stdout: `${n}\n`, stderr: "" };
    }
    if (args[0] === "form-plan" && args[1] === "status") statuses.push([...args]);
    if (args[0] === "local-data") return { code: 0, stdout: localDataJobs(jobs.map((id) => ({ id, status: statusOf(id) }))), stderr: "" };
    return options.other ? options.other(args, opts) : { code: 0, stdout: "", stderr: "" };
  };
  return { runner, requests, statuses };
}

/** What the fake `claude` saw of one apply run, and whether it has started. */
export const applyRecord = (r: Rig, job: string, n: number): { argv: string[]; env: Record<string, string>; pid: number } => JSON.parse(r.read(path.join("applies", `${job}-${n}.json`)));
export const applyStarted = (r: Rig, job: string, n: number): boolean => existsSync(path.join(r.dir, "applies", `${job}-${n}.json`));

/** The state file of an apply run as `jf apply-run new` writes it (jobfinder/applyrun.py), with `change` over it. */
export function writeApplyState(r: Rig, job: string, n: number, change: Record<string, unknown> = {}): void {
  const file = path.join(path.dirname(r.cfg.pairTokenFile), "runs", `apply-${job}-${n}.json`);
  const before = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as object) : { v: 1, job, n, state: "working", reason: null, page: 0, seen: "", asked: 0, tab: null, rev: 0, scan: "", pending: null };
  writeFileSync(file, JSON.stringify({ ...before, ...change }), { mode: 0o600 });
}

export interface ApplyJf { runner: JfRunner; calls: { args: string[]; stdin: string | undefined; via: string | undefined }[] }

/** A `jf` for the apply tests: `apply-run new` mints the next number and writes the state file, `set-state` changes it, `clear` removes it; `local-data` lists the jobs. The real `jf` is never run. */
export function applyJf(r: Rig, options: { jobs?: readonly string[]; statusOf?: (job: string) => string; other?: JfRunner; refuse?: string } = {}): ApplyJf {
  const minted = new Map<string, number>();
  const calls: ApplyJf["calls"] = [];
  const runner: JfRunner = async (args, opts) => {
    if (args[0] === "apply-run") calls.push({ args: [...args], stdin: opts?.stdin, via: opts?.via });
    const [, sub, job, n, word] = args;
    if (args[0] === "apply-run" && sub === "new") {
      if (options.refuse !== undefined) return { code: 2, stdout: "", stderr: `error: ${options.refuse}\n` };
      const next = (minted.get(job) ?? 0) + 1;
      minted.set(job, next);
      writeApplyState(r, job, next);
      return { code: 0, stdout: `${next}\n`, stderr: "" };
    }
    if (args[0] === "apply-run" && sub === "set-state") {
      writeApplyState(r, job, Number(n), { state: word, ...(args.includes("--tab") ? { tab: Number(args[args.indexOf("--tab") + 1]) } : {}) });
      return { code: 0, stdout: "", stderr: "" };
    }
    if (args[0] === "local-data") return { code: 0, stdout: localDataJobs((options.jobs ?? [JOB]).map((id) => ({ id, status: options.statusOf?.(id) ?? "tailored" }))), stderr: "" };
    return options.other ? options.other(args, opts) : { code: 0, stdout: "", stderr: "" };
  };
  return { runner, calls };
}

/** Waits until no run is running (with several runs at once, the status of one is not the answer). */
export async function settled(timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (listRuns().some((s) => s.state === "running") && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
}

export const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export async function gone(pid: number, timeoutMs = 4000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (alive(pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  return !alive(pid);
}

export async function waitFor(fn: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!fn() && Date.now() < deadline) await new Promise((res) => setTimeout(res, 20));
}
