import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AUTH_STATE, EMPTY_ORIGIN, EMPTY_PORT, EXAMPLE_SALARY, JOBS, ORIGIN, PORT, REPO, SCRATCH, UI_TOKEN } from "./env";

const COOKIE_PREFIX = "jf_ui_";
const READY_MS = 90_000;
const STOP_MS = 20_000;

type Server = { port: number; child: ChildProcess; log: string; exited: Promise<number | null> };

const uv = (args: string[]) => execFileSync("uv", ["run", ...args], { cwd: REPO, stdio: "pipe" }).toString();

function scaffold(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const ws = path.join(dir, "ws");
  uv(["jf", "init", ws]);
  return ws;
}

/** The submitted salary answer lives in fields.yaml; the manager must never show it, in a page or as a file. */
function addSalaryRow(ws: string): void {
  const file = path.join(ws, "tracker", "jobs", JOBS.tailored, "fields.yaml");
  appendFileSync(file, `- label: Salary expectations\n  type: text\n  canonical_key: salary-expectation\n  value: '${EXAMPLE_SALARY}'\n  source: user\n  read_back: true\n  guarded: false\n`);
  uv(["jf", "--root", ws, "validate"]); // still a valid tracker
}

type FixtureRun = { mode: string; text?: string; items: unknown[] };
type FixtureIgnore = { scope: string; company: string; title?: string; source_id?: string; reason: string; found_via: string };

/**
 * Seeds the find flow through `jf` itself (the commands a run and the owner use): three finished candidate runs and two ignore entries,
 * from `fixtures/candidates.json`. Synthetic companies only. The last candidate carries the example comp figure in its link and pay text.
 */
function seedFind(ws: string, tmp: string): void {
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "candidates.json");
  const fixture = JSON.parse(readFileSync(file, "utf8")) as { runs: FixtureRun[]; ignored: FixtureIgnore[] };
  const jf = (...args: string[]) => uv(["jf", "--root", ws, ...args]).trim();
  fixture.runs.forEach((run, index) => {
    const id = jf("candidates", "new-run", "--mode", run.mode, ...(run.text ? ["--text", run.text] : []));
    const posting = path.join(tmp, `find-fixture-${index}.json`); // outside the workspace: a posting file inside a run folder is the run's scratch
    writeFileSync(posting, JSON.stringify(run.items));
    jf("candidates", "add", "--run", id, "--json", posting);
    jf("candidates", "finish", id); // what the manager does when a run ends: the request file goes
  });
  for (const entry of fixture.ignored) {
    jf("ignore", "add", "--scope", entry.scope, "--company", entry.company, ...(entry.title ? ["--title", ...entry.title.split(" ")] : []),
      ...(entry.source_id ? ["--source-id", entry.source_id] : []), "--reason", entry.reason, "--found-via", entry.found_via);
  }
  jf("validate"); // throws on a non-zero exit
}

const sh = (cwd: string, ...args: string[]) => execFileSync(args[0], args.slice(1), { cwd, stdio: "pipe" }).toString();

/**
 * Makes the workspace a checkout on `branch` with one commit and a bare `origin` that already holds it, so Commit and push has
 * something real to push to. The identity is repository config because the manager hands its `jf` children no GIT_* variables.
 */
function makeGitRepo(ws: string, branch: string): string {
  const bare = `${ws}-origin.git`;
  const git = (...args: string[]) => sh(ws, "git", ...args);
  sh(path.dirname(ws), "git", "init", "--bare", "-b", "main", bare);
  git("init", "-b", branch);
  git("config", "user.name", "E2E Owner");
  git("config", "user.email", "e2e@example.com");
  git("config", "commit.gpgsign", "false");
  git("add", "-A");
  git("commit", "-m", "e2e baseline");
  git("remote", "add", "origin", bare);
  git("push", "-u", "origin", branch);
  if (branch !== "main") git("push", "origin", "HEAD:refs/heads/main"); // a trunk on origin, so a test can prove it never moves
  return bare;
}

/** A scaffold with no jobs: the empty-tracker case. Contacts point at jobs, so they go too. */
function scaffoldEmpty(dir: string): string {
  const ws = scaffold(dir);
  for (const sub of ["jobs", "contacts"]) {
    const folder = path.join(ws, "tracker", sub);
    for (const name of readdirSync(folder)) rmSync(path.join(folder, name), { recursive: true, force: true });
  }
  uv(["jf", "--root", ws, "index"]);
  uv(["jf", "--root", ws, "validate"]); // throws (non-zero exit) if the emptied tracker is not accepted
  return ws;
}

function start(root: string, port: number, tmp: string, extra: string[] = []): Server {
  const log = path.join(tmp, `server-${port}.log`);
  const fd = openSync(log, "w");
  const child = spawn("uv", ["run", "jf", "--root", root, "local", "--no-open", "--port", String(port), "--ui-token", UI_TOKEN, ...extra], {
    cwd: REPO,
    detached: true, // its own process group, so a leftover can be swept by group
    stdio: ["ignore", fd, fd],
    env: { ...process.env, JF_CONFIG_DIR: path.join(tmp, "config"), JF_DOCTOR_SCHEDULE: "0" }, // the daily billed Doctor check never starts under the suite, however long it runs
  });
  closeSync(fd);
  const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
  return { port, child, log, exited };
}

const tail = (file: string) => readFileSync(file, "utf8").split("\n").slice(-25).join("\n");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitReady(server: Server): Promise<void> {
  const deadline = Date.now() + READY_MS;
  let dead = false;
  void server.exited.then(() => (dead = true));
  while (Date.now() < deadline) {
    if (dead) throw new Error(`jf local on ${server.port} exited early:\n${tail(server.log)}`);
    const ok = await fetch(`http://127.0.0.1:${server.port}/api/health`).then((r) => r.ok, () => false);
    if (ok) return;
    await sleep(300);
  }
  throw new Error(`jf local on ${server.port} was not ready in time:\n${tail(server.log)}`);
}

/** The real cookie handoff: `?t=` -> 303 + Set-Cookie. */
async function handoffCookie(origin: string, port: number) {
  const res = await fetch(`${origin}/?t=${encodeURIComponent(UI_TOKEN)}`, { redirect: "manual" });
  const raw = res.headers.getSetCookie().find((c) => c.startsWith(`${COOKIE_PREFIX}${port}=`));
  if (res.status !== 303 || !raw) throw new Error(`cookie handoff failed on ${port}: status ${res.status}`);
  const [pair] = raw.split(";");
  const eq = pair.indexOf("=");
  return {
    name: pair.slice(0, eq), value: pair.slice(eq + 1), domain: "127.0.0.1", path: "/", expires: -1,
    httpOnly: true, secure: false, sameSite: "Strict" as const,
  };
}

const listening = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.once("connect", () => (socket.destroy(), resolve(true)));
    socket.once("error", () => resolve(false));
  });

function listenerPids(port: number): string[] {
  try {
    return execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"]).toString().split("\n").filter(Boolean);
  } catch {
    return []; // lsof exits 1 when nothing matches
  }
}

function recordProcessTree(servers: Server[]): void {
  const lines: string[] = [];
  for (const s of servers) {
    lines.push(`# port ${s.port}: spawned pid ${s.child.pid}, listener pids ${listenerPids(s.port).join(",") || "none"}`);
    const ps = execFileSync("ps", ["-axo", "pid,ppid,pgid,sess,command"]).toString().split("\n");
    lines.push(...ps.filter((l, i) => i === 0 || /jf local|local run start|next start|next-server|jobfinder/.test(l)).filter((l) => !l.includes("ps -axo")));
  }
  mkdirSync(SCRATCH, { recursive: true });
  writeFileSync(path.join(SCRATCH, "local-e2e-processes.txt"), lines.join("\n") + "\n");
}

async function stop(server: Server): Promise<string | null> {
  const pid = server.child.pid;
  if (pid && server.child.exitCode === null) server.child.kill("SIGTERM"); // what Ctrl-C or a service manager sends
  const result = await Promise.race([server.exited.then(() => "exited"), sleep(STOP_MS).then(() => "timeout")]);
  let problem: string | null = result === "timeout" ? `jf local (pid ${pid}) did not exit within ${STOP_MS / 1000}s of SIGTERM` : null;
  await sleep(500);
  if (await listening(server.port)) {
    const left = listenerPids(server.port);
    problem = `${problem ? `${problem}; ` : ""}port ${server.port} still has a listener after SIGTERM (pids ${left.join(",")})`;
    for (const p of left) process.kill(Number(p), "SIGKILL"); // clean up so the machine is left tidy, but the run still fails
    if (pid) try { process.kill(-pid, "SIGKILL"); } catch { /* group already gone */ }
  }
  return problem;
}

export default async function globalSetup(): Promise<() => Promise<void>> {
  for (const port of [PORT, EMPTY_PORT]) if (await listening(port)) throw new Error(`port ${port} is already in use; stop that process first`);
  const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "jf-local-e2e-")));
  const example = scaffold(path.join(tmp, "example"));
  addSalaryRow(example);
  seedFind(example, tmp); // before the baseline commit, so a decision made later shows up as a change
  const empty = scaffoldEmpty(path.join(tmp, "empty"));
  process.env.E2E_BARE_ORIGIN = makeGitRepo(example, "jobs/e2e-local"); // a feature branch: `jf local` leaves it alone
  process.env.E2E_EMPTY_BARE_ORIGIN = makeGitRepo(empty, "main"); // on main and started with --no-branch: Commit and push must refuse
  process.env.E2E_WORKSPACE = example;
  process.env.E2E_EMPTY_WORKSPACE = empty;
  process.env.E2E_PAIR_TOKEN_FILE = path.join(tmp, "config", "jf-local", "pair-token");

  if (process.env.E2E_SKIP_BUILD !== "1") execFileSync("npm", ["run", "build"], { cwd: path.join(REPO, "local"), stdio: "pipe" });

  const servers = [start(example, PORT, tmp), start(empty, EMPTY_PORT, tmp, ["--no-branch"])];
  try {
    await Promise.all(servers.map(waitReady));
  } catch (error) {
    await Promise.all(servers.map(stop));
    throw error;
  }
  recordProcessTree(servers);

  const cookies = [await handoffCookie(ORIGIN, PORT), await handoffCookie(EMPTY_ORIGIN, EMPTY_PORT)];
  mkdirSync(path.dirname(AUTH_STATE), { recursive: true });
  writeFileSync(AUTH_STATE, JSON.stringify({ cookies, origins: [] }), { mode: 0o600 });

  return async () => {
    const problems = (await Promise.all(servers.map(stop))).filter((p): p is string => p !== null);
    rmSync(AUTH_STATE, { force: true });
    rmSync(tmp, { recursive: true, force: true });
    if (problems.length > 0) throw new Error(`teardown: ${problems.join("; ")}`);
  };
}
