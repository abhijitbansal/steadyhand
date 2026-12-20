/**
 * The Doctor's free checks: what this machine has (tools), what the workspace looks like (repository, branch, validation, answer bank),
 * what GitHub says (login, pull request, last deploy, the Cloudflare deploy switch and secrets), whether the extension is installed, current
 * and paired, whether the case-study links are alive, whether the answer bank and the profile files exist, and how much of today's panel
 * budget is used. Nothing here is billed and nothing is written.
 *
 * Every check is wrapped: a throw or a 5 second timeout becomes `not-checked` with a fixed word, never a crash and never the error text
 * (which can carry a path or a URL). What keeps secrets out is how a `detail` is made: from the fields each check parses (a version, a
 * count, a state word, a job id), never from raw tool output. `maskOutput` is a second layer, not a guarantee: it hides long numbers and
 * token-like runs, and does not recognise every secret. The only texts that skip it are literals the check itself validated: a version number
 * (digits and dots, from a tool's own `--version`), a branch name that is a plain ref name with no long word and no number but a date, a
 * pull request number in range, a count in range, and this file's own constants (the deploy variable, the Cloudflare secret names, the profile paths). No token, mail text, bank value or comp figure is read by any check.
 */
import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";
import type { LocalConfig } from "./config";
import { getData } from "./data";
import { lastExtContact } from "./ext-contact";
import { dayKey, runsPerDay, slotsUsed } from "./ext-ledger";
import { branchRefusal, parseGitStatus, type GitStatus } from "./git-status";
import { maskOutput, runJf, type JfRunner } from "./jf";
import { checkLinkLive, type FetchLike } from "./link-live";
import { claudeVersion, resolveClaude, workspaceRepoReal } from "./runner";
import { KINDS, budgetFor, maxTurnsFor } from "./runner-config";

export type CheckStatus = "ok" | "warning" | "failing" | "not-checked";

export interface DoctorCheck {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
  /** What in the manager depends on this check passing, in a few plain words. */
  usedFor: string;
  /** What to do about it; null when the check is ok. */
  hint: string | null;
  /** ISO time the check ran. */
  checkedAt: string;
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs a program with arguments and no shell. Resolves with the exit code; rejects (with a Node error carrying `code`) when it cannot be started. */
export type ExecLike = (file: string, args: readonly string[]) => Promise<ExecResult>;

export interface DoctorDeps {
  exec: ExecLike;
  runJf: JfRunner;
  fetchLike: FetchLike;
  now: () => Date;
  env: Readonly<Record<string, string | undefined>>;
  /** Skip the link check's 60 second cache ("Check again"). */
  force?: boolean;
}

const CHECK_TIMEOUT_MS = 5_000;
/** Each link is two HEAD requests of up to 8 seconds in parallel, and the owner data may need its first read. */
const LINK_TIMEOUT_MS = 20_000;
const MAX_OUTPUT_BYTES = 256 * 1024;
const DEFAULT_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
// Same list as jobfinder/render.py CHROME_PATHS then CHROME_COMMANDS (tests/test_doctor_chrome_paths.py pins it); the last four are looked up on PATH.
const OTHER_CHROMES = ["/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/opt/google/chrome/chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium", "google-chrome", "google-chrome-stable", "chromium", "chromium-browser"];
const BRANCH_NAME = /^[A-Za-z0-9._/-]{1,100}$/;
const VERSION = /(?<![\w.])v?(\d{1,3}(?:\.\d{1,4}){1,3})(?![\w.])/;
const DEPLOY_WORKFLOW = "deploy-site.yml";
const NOT_RUNNABLE = new Set(["ENOENT", "EACCES", "ENOTDIR", "EPERM"]);
const BASE_ENV = ["PATH", "HOME", "LANG"];
/** Only `gh` is handed these: its login can come from a token variable, and nothing else has a use for them. */
const GH_ENV = ["GH_TOKEN", "GITHUB_TOKEN", "GH_HOST", "GH_CONFIG_DIR", "XDG_CONFIG_HOME"];
/** The process timeout sits above the check's own, so the check's timer fires first and the detail reads "timed out" before the child is killed. */
const KILL_GRACE_MS = 1_000;
/** `jf validate` builds every dossier, so it is allowed longer than the other checks. */
const VALIDATE_TIMEOUT_MS = 20_000;

class CheckTimeout extends Error {}

const isNotRunnable = (error: unknown): boolean => NOT_RUNNABLE.has(String((error as NodeJS.ErrnoException | null)?.code ?? ""));
const failureWord = (error: unknown): string => (error instanceof CheckTimeout ? "timed out" : isNotRunnable(error) ? "not installed" : "could not run");

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new CheckTimeout()), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Runs a program with no shell and a small environment; `gh` alone also gets its login variables. Exported for its test. */
export function makeExec(cwd: string): ExecLike {
  const pick = (names: readonly string[]): Record<string, string> => {
    const env: Record<string, string> = {};
    for (const name of names) {
      const value = process.env[name];
      if (value !== undefined) env[name] = value;
    }
    return env;
  };
  return (file, args) =>
    new Promise<ExecResult>((resolve, reject) => {
      const env = { ...pick(BASE_ENV), ...(path.basename(file) === "gh" ? pick(GH_ENV) : {}) };
      const options = { cwd, timeout: CHECK_TIMEOUT_MS + KILL_GRACE_MS, maxBuffer: MAX_OUTPUT_BYTES, env: env as NodeJS.ProcessEnv, encoding: "utf8" as const };
      execFile(file, [...args], options, (error, stdout, stderr) => {
        if (!error) return resolve({ code: 0, stdout, stderr });
        if (typeof error.code === "number") return resolve({ code: error.code, stdout, stderr });
        reject(error);
      });
    });
}

/**
 * Marks where a validated literal goes in a detail (see `Row.literals`). A private-use character: nothing in a detail comes from tool output
 * unfiltered, and a stray one in a row without literals is just dropped.
 */
const SLOT = "";

interface Row {
  id?: string;
  label?: string;
  status: CheckStatus;
  /** Text with a SLOT wherever a literal goes; everything else is masked. */
  detail: string;
  /**
   * Put in place of each SLOT after the mask: text the check validated itself (a version of digits and dots, a plain branch name, a pull request
   * number in range). The number and token mask would eat them ("22.11.0", "jobs/2026-10-26", "worktree-New-Improvements", "#1234").
   */
  literals?: readonly string[];
  hint?: string | null;
}

interface Spec {
  id: string;
  label: string;
  usedFor: string;
  /** What to do when the check is not ok, unless the row names its own. */
  hint: string;
  timeoutMs?: number;
  run: () => Promise<Row[]>;
}

const one = (status: CheckStatus, detail: string, hint?: string | null): Promise<Row[]> => Promise.resolve([{ status, detail, hint }]);

/** The detail as shown: masked like any other jf text, then the row's validated literals put where its SLOTs are. */
function maskedDetail(row: Row): string {
  const literals = [...(row.literals ?? [])];
  return maskOutput(row.detail).replace(new RegExp(SLOT, "g"), () => literals.shift() ?? "");
}

async function execute(spec: Spec, deps: DoctorDeps): Promise<DoctorCheck[]> {
  const checkedAt = deps.now().toISOString();
  let rows: Row[];
  try {
    rows = await withTimeout(spec.run(), spec.timeoutMs ?? CHECK_TIMEOUT_MS);
  } catch (error) {
    rows = [{ status: "not-checked", detail: failureWord(error) }];
  }
  return rows.map((row) => ({
    id: row.id ?? spec.id,
    label: row.label ?? spec.label,
    status: row.status,
    detail: maskedDetail(row),
    usedFor: spec.usedFor,
    hint: row.status === "ok" ? null : row.hint === undefined ? spec.hint : row.hint,
    checkedAt,
  }));
}

const versionOf = (text: string): string | null => VERSION.exec(text)?.[1] ?? null;
const withVersion = (name: string, version: string): Promise<Row[]> => Promise.resolve([{ status: "ok", detail: `${name} ${SLOT}`, literals: [version] }]);

function age(now: Date, iso: string): string | null {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return null;
  const minutes = Math.max(0, Math.floor((now.getTime() - then) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / (60 * 24))} d ago`;
}

type Probe = { found: false } | ({ found: true } & ExecResult);

async function probe(deps: DoctorDeps, file: string, args: readonly string[]): Promise<Probe> {
  try {
    return { found: true, ...(await deps.exec(file, args)) };
  } catch (error) {
    if (isNotRunnable(error)) return { found: false };
    throw error;
  }
}

async function toolRow(deps: DoctorDeps, name: string, file: string, args: readonly string[]): Promise<Row[]> {
  const found = await probe(deps, file, args);
  if (!found.found) return one("failing", "not found");
  const version = found.code === 0 ? versionOf(found.stdout) : null;
  return version === null ? one("failing", "did not report a version") : withVersion(name, version);
}

/**
 * Chrome for the PDF render. `JF_CHROME` names the one to ask; without it the macOS path first, then the Linux installs `jobfinder/render.py` also
 * knows (its CHROME_PATHS), and the first one that runs is the row.
 */
async function chromeRow(deps: DoctorDeps): Promise<Row[]> {
  const named = deps.env.JF_CHROME;
  const candidates = named ? [named] : [DEFAULT_CHROME, ...OTHER_CHROMES];
  let last: Row[] = [{ status: "failing", detail: "not found" }];
  for (const file of candidates) {
    last = await toolRow(deps, "Chrome", file, ["--version"]);
    if (last[0]?.status !== "failing" || last[0]?.detail !== "not found") return last;
  }
  return last;
}

async function claudeRow(deps: DoctorDeps): Promise<Row[]> {
  const bin = resolveClaude(deps.env as NodeJS.ProcessEnv);
  if (bin === null) return one("warning", "not found; headless runs are off");
  const said = await claudeVersion(bin);
  if (said === null) return one("not-checked", "`claude --version` did not answer in time");
  const version = versionOf(said);
  return version === null ? one("failing", "did not report a version") : withVersion("Claude Code", version);
}

// scheme URLs (https://, ssh://, git://) and scp-style `user@host:owner/name`; the host is checked by isGithubHost. Mirrors jobfinder/repo_cmd.py.
const REMOTE = /^(?:(https?|ssh|git):\/\/(?:[^@/\s]+@)?([^/:@\s]+)(?::\d+)?\/|(?:[^@/\s:]+@)?([^/:@\s]+):)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/;

/**
 * github.com itself, a subdomain of it (ssh.github.com), or over ssh a `~/.ssh/config` alias of it: `github.com-work`, or a bare alias such as
 * `gh-work` (a host with no dot cannot be another site). Never `notgithub.com`, `gitlab.com` or `ghe.corp.example`.
 */
function isGithubHost(rawHost: string, scheme: string | undefined): boolean {
  const host = rawHost.toLowerCase();
  if (host === "github.com" || host === "www.github.com" || host.endsWith(".github.com")) return true;
  if (scheme === "http" || scheme === "https") return false;
  return host.startsWith("github.com-") || !host.includes(".");
}

function githubSlug(url: string): string | null {
  const match = REMOTE.exec(url.trim());
  if (!match || !isGithubHost(match[2] ?? match[3] ?? "", match[1])) return null;
  return `${match[4]}/${match[5]}`;
}

const NAME_YOUR_REPOSITORY = "the origin remote is missing or is not a github.com address, so gh was not asked (a bare gh would ask the template, not your repository)";
const NAME_YOUR_REPOSITORY_HINT = "Check `git remote get-url origin`, or run `gh repo set-default <owner>/<repo>` and run the gh command yourself with `--repo <owner>/<repo>`.";

type RepoArgs = () => Promise<readonly string[] | null>;

/**
 * `["--repo", "github.com/owner/name"]` for this copy's `origin`, read once per run of the checks; null when origin cannot be read as a GitHub
 * repository. A copy keeps the public template as `upstream`, and `gh` without `--repo` then asks the template (or refuses with "multiple
 * remotes"), so every `gh` call about this repository carries these arguments, and with null no `gh` is run: the row says it was not
 * checked. The host is part of the value so a `GH_HOST` pointing elsewhere cannot redirect it. The same rule as `jobfinder/repo_cmd.py`.
 */
function originRepoArgsOnce(deps: DoctorDeps): RepoArgs {
  let pending: Promise<readonly string[] | null> | null = null;
  return () => {
    pending ??= probe(deps, "git", ["remote", "get-url", "origin"]).then(
      (result) => {
        const slug = result.found && result.code === 0 ? githubSlug(result.stdout) : null;
        return slug ? ["--repo", `github.com/${slug}`] : null;
      },
      () => null,
    );
    return pending;
  };
}

const unnamedRepository = (): Promise<Row[]> => one("not-checked", NAME_YOUR_REPOSITORY, NAME_YOUR_REPOSITORY_HINT);

/** `jf git status --json`, read once per run of the checks and shared by the two checks that need it; null when it did not answer. */
function gitStatusOnce(deps: DoctorDeps): () => Promise<GitStatus | null> {
  let pending: Promise<GitStatus | null> | null = null;
  return () => {
    pending ??= deps.runJf(["git", "status", "--json"], { timeoutMs: CHECK_TIMEOUT_MS + KILL_GRACE_MS }).then(
      (result) => (result.code === 0 ? parseGitStatus(result.stdout) : null),
      () => null,
    );
    return pending;
  };
}

/** A date inside a branch name (`jobs/2026-10-26-local`): all of it is digits and hyphens, and no letter or digit touches either end. */
const DATE_PIECE = /(?<!\w)\d{4}-\d{2}-\d{2}(?!\w)/g;
/** A word of a branch name that reads as a word, not as a token, a hash or a figure: one case style (lower, Capitalised or UPPER) up to 15 letters, up to 3 digits, or up to 6 letters and digits mixed (`e2e`, `v1`). */
const NAME_WORD = /^(?:[a-z]{1,15}|[A-Z][a-z]{0,14}|[A-Z]{1,15}|\d{1,3}|[A-Za-z0-9]{1,6})$/;

/**
 * A branch name that is safe to show whole, past the mask: a plain ref name (BRANCH_NAME) made of words (NAME_WORD, between `- _ . /`) and
 * dates, and that the mask itself would leave alone once the words are set aside. The mask's own rules decide the numbers: dates become a
 * letter, every word becomes one letter, and what remains (the digits and separators) must come out of `maskOutput` unchanged, so a number it
 * would hide is never shown. The mask's token rule is not used on the words themselves: it counts `-` and `_` as part of a run, which would
 * hide a long hyphenated name like `worktree-New-Improvements`; each word is looked at on its own instead. `worktree-New-Improvements` and
 * `jobs/2026-10-26` pass; `jobs/12026-10-261`, `salary-250000-...`, `ghp-<19 letters>-<17 letters>` and a UUID do not (a name that does not pass
 * is not dropped, only masked like any other text).
 */
function showableBranch(name: string): boolean {
  if (!BRANCH_NAME.test(name)) return false;
  const neutral = name.replace(DATE_PIECE, "d");
  if (!neutral.split(/[-_./]/).every((word) => NAME_WORD.test(word))) return false;
  const skeleton = neutral.replace(/[A-Za-z]+/g, "w"); // the digits and separators that are left, for the mask to judge
  return maskOutput(skeleton) === skeleton;
}

async function branchRow(status: () => Promise<GitStatus | null>): Promise<Row[]> {
  const found = await status();
  if (found === null) return one("not-checked", "jf git status did not answer");
  const name = found.detached ? null : found.branch;
  const whole = name !== null && showableBranch(name) ? name : null; // a name that is not shown whole goes through the mask like any other text
  const where = name === null ? "detached HEAD" : whole !== null ? SLOT : name;
  const detail = `${where}, ${found.changed.length} changed, ${found.ahead} ahead, ${found.behind} behind`;
  const refusal = branchRefusal(found);
  return [{ status: refusal === null ? "ok" : "warning", detail, literals: whole === null ? undefined : [whole], hint: refusal }];
}

/** Runs `gh` and hands the parser only its exit code and stdout. Raw `gh` text never becomes a detail: each parser keeps the fields it names. */
async function ghRows(deps: DoctorDeps, args: readonly string[], parse: (result: ExecResult) => Row[]): Promise<Row[]> {
  const result = await probe(deps, "gh", args);
  return result.found ? parse(result) : one("not-checked", "gh is not installed");
}

const GH_SILENT: Row[] = [{ status: "not-checked", detail: "gh could not answer" }];
const onStdout = (read: (stdout: string) => Row[]) => (result: ExecResult): Row[] => (result.code === 0 ? read(result.stdout) : GH_SILENT);

const FAILED = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"]);
const RUNNING = new Set(["IN_PROGRESS", "QUEUED", "PENDING", "WAITING", "REQUESTED"]);
const PR_STATES = new Set(["OPEN", "MERGED", "CLOSED"]);

const asArray = (stdout: string): unknown[] | null => {
  try {
    const raw: unknown = JSON.parse(stdout);
    return Array.isArray(raw) ? raw : null;
  } catch {
    return null;
  }
};
const asObject = (raw: unknown): Record<string, unknown> => (typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {});
const word = (raw: unknown): string => (typeof raw === "string" ? raw.toUpperCase() : "");

/** The words a pull request's check rollup reduces to; nothing but known state words is read from it. */
function rollup(raw: unknown): "failing" | "running" | "passing" | "none" {
  const items = Array.isArray(raw) ? raw.map(asObject) : [];
  if (items.length === 0) return "none";
  const words = items.flatMap((item) => [word(item.conclusion), word(item.state)]).filter(Boolean);
  if (words.some((w) => FAILED.has(w))) return "failing";
  const pending = items.some((item) => RUNNING.has(word(item.status)) || RUNNING.has(word(item.state)));
  return pending ? "running" : "passing";
}

function prRow(stdout: string): Row[] {
  const list = asArray(stdout);
  if (list === null) return [{ status: "not-checked", detail: "gh gave no usable answer" }];
  if (list.length === 0) return [{ status: "warning", detail: "no open pull request for this branch", hint: "Open one when the work is ready." }];
  const first = asObject(list[0]);
  const number = first.number;
  const state = word(first.state);
  if (typeof number !== "number" || !Number.isInteger(number) || number < 1 || number > 99_999 || !PR_STATES.has(state)) return [{ status: "not-checked", detail: "gh gave no usable answer" }];
  const checks = rollup(first.statusCheckRollup);
  const head = `PR #${SLOT} ${state.toLowerCase()}`;
  const literals = [String(number)]; // an integer from 1 to 99999 (checked above): shown whole, the mask would hide one of 1000 or more
  if (checks === "failing") return [{ status: "failing", detail: `${head}, a check is failing`, literals }];
  if (checks === "running") return [{ status: "warning", detail: `${head}, checks still running`, literals }];
  return [{ status: "ok", detail: checks === "none" ? `${head}, no checks` : `${head}, checks passing`, literals }];
}

function deployRow(stdout: string, now: Date): Row[] {
  const list = asArray(stdout);
  if (list === null) return [{ status: "not-checked", detail: "gh gave no usable answer" }];
  if (list.length === 0) return [{ status: "not-checked", detail: "no deploy run found" }];
  const first = asObject(list[0]);
  const status = typeof first.status === "string" ? first.status.toLowerCase() : "";
  const conclusion = typeof first.conclusion === "string" ? first.conclusion.toLowerCase() : "";
  const when = typeof first.createdAt === "string" ? age(now, first.createdAt) : null;
  const tail = when === null ? "" : `, ${when}`;
  if (status === "completed" && conclusion === "success") return [{ status: "ok", detail: `last deploy succeeded${tail}` }];
  if (status === "completed" && FAILED.has(conclusion.toUpperCase())) return [{ status: "failing", detail: `last deploy ${conclusion.replace(/_/g, " ")}${tail}` }];
  if (status === "queued" || status === "in_progress" || status === "waiting" || status === "pending") return [{ status: "warning", detail: `a deploy is ${status.replace(/_/g, " ")}${tail}` }];
  return [{ status: "not-checked", detail: "last deploy state is unclear" }];
}

/** The branch name on the remote: the upstream without its remote name. Null when it is not a plain branch name (it goes on a command line). */
function remoteBranch(upstream: string | null): string | null {
  if (upstream === null) return null;
  const name = upstream.slice(upstream.indexOf("/") + 1);
  return upstream.includes("/") && BRANCH_NAME.test(name) && !name.startsWith("-") && !name.includes("..") ? name : null;
}

async function pullRequestRows(deps: DoctorDeps, status: () => Promise<GitStatus | null>, repoArgs: RepoArgs): Promise<Row[]> {
  const branch = remoteBranch((await status())?.upstream ?? null);
  if (branch === null) return one("not-checked", "this branch has no upstream to look up");
  const repo = await repoArgs();
  if (repo === null) return unnamedRepository();
  return ghRows(deps, ["pr", "list", "--head", branch, "--json", "number,state,statusCheckRollup", ...repo], onStdout(prRow));
}

const PAIR_HINT = "Open the Pair extension page and pair the Chrome extension.";

/**
 * Paired means the extension has made contact with the right token since this manager started. The token file is not the evidence: `jf local`
 * makes it at every launch, so it exists whether or not any extension ever used it.
 */
function extensionRow(cfg: LocalConfig, deps: DoctorDeps): Promise<Row[]> {
  const at = lastExtContact();
  if (at !== null) return one("ok", `paired; last contact ${age(deps.now(), at) ?? "at an unknown time"}`);
  let tokenMade = false;
  try {
    tokenMade = statSync(cfg.pairTokenFile).isFile();
  } catch {
    tokenMade = false;
  }
  return tokenMade
    ? one("warning", "token made; the extension has not connected since the manager started", PAIR_HINT)
    : one("warning", "not paired", PAIR_HINT);
}

const PRIVATE_ANSWERS_FILE = "private-answers.yaml";
const PRIVATE_ANSWERS_HINT =
  "In your own terminal window, type your salary figure with `uv run jf bank set-comp`, or record that you have none with `uv run jf bank set-comp --none`. " +
  "If you had a file, restore <config>/jf-local/private-answers.yaml from your own backup, or run `uv run jf bank privatize-comp` if the bank still holds the figure.";

/**
 * The comp figure lives outside the repository, in `<config>/jf-local/private-answers.yaml` (or the file `JF_PRIVATE_ANSWERS` names). Existence
 * only: the file is never opened here, so no value can reach a detail. Without it `jf local-data` refuses, so every local page shows "jf unavailable".
 */
function privateAnswersRow(cfg: LocalConfig, deps: DoctorDeps): Promise<Row[]> {
  const named = deps.env.JF_PRIVATE_ANSWERS;
  const file = named ? path.resolve(named) : path.join(path.dirname(cfg.pairTokenFile), PRIVATE_ANSWERS_FILE);
  let present = false;
  try {
    present = statSync(file).isFile();
  } catch {
    present = false;
  }
  return present ? one("ok", "private answers file is present") : one("warning", "private answers file is missing; the local pages cannot load the owner data", PRIVATE_ANSWERS_HINT);
}

const LINK_UNKNOWN = new Set(["could not reach the site", "site address unknown"]);

/** What a site row says when the case-study site is off (`site_on` false from `jf local-data`): one ok row, so Help can list nothing missing. */
const SITE_OFF_DETAIL = "the case-study site is off (site_url is not set); nothing to check";

/** Runs a site check (Cloudflare, deploy, links) only when the site is on; with it off the row is one ok line and nothing is asked of GitHub or the site. An unreadable bundle reads as on. */
async function whenSiteOn(run: () => Promise<Row[]>): Promise<Row[]> {
  let siteOn = true;
  try {
    siteOn = (await getData()).site_on !== false;
  } catch {
    // no owner data: run the check as before; the other rows say why the data failed
  }
  return siteOn ? run() : one("ok", SITE_OFF_DETAIL);
}

const summaryStatus = (rows: readonly Row[]): CheckStatus =>
  rows.some((row) => row.status === "failing") ? "failing" : rows.some((row) => row.status === "not-checked") ? "not-checked" : "ok";

/** One `links` summary row (how many are live), then one row per active company link, then a note on the general link. */
async function linkRows(deps: DoctorDeps): Promise<Row[]> {
  const general: Row = { id: "links:general", label: "General link", status: "not-checked", detail: "the general link is not in the owner data, so it is not checked here", hint: null };
  let data: Awaited<ReturnType<typeof getData>>;
  try {
    data = await getData();
  } catch {
    return [{ status: "not-checked", detail: "the owner data could not be read" }, general];
  }
  const active = data.jobs.filter((job) => job.link_token !== null && job.link_token !== "");
  if (active.length === 0) return [{ status: "ok", detail: "no active company links" }, general];
  const rows = await Promise.all(
    active.map(async (job): Promise<Row> => {
      const live = await checkLinkLive({ siteUrl: data.site_url ?? null, token: job.link_token }, { fetchImpl: deps.fetchLike, force: deps.force });
      const status: CheckStatus = live.live ? "ok" : LINK_UNKNOWN.has(live.reason) ? "not-checked" : "failing";
      const detail = live.live ? "the page and the resume PDF both answer 200" : live.reason;
      return { id: `links:${job.id}`, label: `Case-study link: ${job.id}`, status, detail, hint: live.live ? null : "Merge and deploy, or check the link in the Link panel." };
    }),
  );
  const summary: Row = { status: summaryStatus(rows), detail: `${rows.filter((row) => row.status === "ok").length} of ${rows.length} live` };
  return [summary, ...rows, general];
}

const SUMMARY = /^(\d{1,6}) problem\(s\), (\d{1,6}) warning\(s\)$/;
const lastLine = (stdout: string): string => stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).at(-1) ?? "";

async function validateRow(deps: DoctorDeps): Promise<Row[]> {
  const result = await deps.runJf(["validate"], { timeoutMs: VALIDATE_TIMEOUT_MS + KILL_GRACE_MS });
  const found = SUMMARY.exec(lastLine(result.stdout));
  if (result.code === 2 || (result.code !== 0 && found === null)) return [{ status: "failing", detail: "jf validate could not finish" }];
  const [problems, warnings] = found ? [Number(found[1]), Number(found[2])] : [0, 0];
  const detail = found ? `${problems} problem(s), ${warnings} warning(s)` : "passed";
  if (result.code !== 0 || problems > 0) return [{ status: "failing", detail }];
  return [{ status: warnings > 0 ? "warning" : "ok", detail }];
}

const BANK_FINDINGS = /^bank: (\d{1,6}) finding\(s\)$/;

async function bankRow(deps: DoctorDeps): Promise<Row[]> {
  const result = await deps.runJf(["bank", "check"], { timeoutMs: CHECK_TIMEOUT_MS + KILL_GRACE_MS });
  const line = lastLine(result.stdout);
  if (result.code === 0 && line === "bank: in sync") return [{ status: "ok", detail: "answer bank is in sync with its rendered copy" }];
  const found = BANK_FINDINGS.exec(line);
  if (result.code === 1 && found) return [{ status: "failing", detail: `${Number(found[1])} finding(s) in the answer bank check`, hint: "Run `uv run jf bank render`, then `uv run jf bank check`." }];
  return [{ status: "failing", detail: "the answer bank could not be checked" }];
}

/** The value a run of the panel's kind would really use (the runner's own rule), or "default" when that is the kind's default. */
const settingText = (effective: number, fallback: number): string => (effective === fallback ? "default" : String(effective));

function runsRow(cfg: LocalConfig, deps: DoctorDeps): Promise<Row[]> {
  const cap = runsPerDay(deps.env);
  const used = slotsUsed(cfg, dayKey(deps.now()));
  const kind = KINDS.tailor;
  const settings = `budget ${settingText(budgetFor("tailor", deps.env), kind.budgetUsd)}; max turns ${settingText(maxTurnsFor("tailor", deps.env), kind.maxTurns)}`;
  if (cap.invalid) return one("warning", `JF_EXT_RUNS_PER_DAY is not a whole number, so panel runs are off; ${settings}`);
  if (used === null) return one("warning", `the run ledger could not be read, so panel runs are refused; ${settings}`);
  const detail = `${used} of ${cap.limit} panel runs today; ${settings}`;
  return one(used >= cap.limit ? "warning" : "ok", detail, used >= cap.limit ? "The panel starts no more billed runs today; start one from the manager, or raise JF_EXT_RUNS_PER_DAY." : null);
}

const CLOUDFLARE_SECRETS = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"];
const DEPLOY_VARIABLE = "SITE_DEPLOY_ENABLED";
const CLOUDFLARE_UNSEEN = "D1, R2 and Access are not visible from here";
const GH_LOGIN_HINT = "Check `gh auth status`.";
const CLOUDFLARE_SILENT: Row[] = [{ status: "not-checked", detail: "gh could not answer", hint: GH_LOGIN_HINT }];

/**
 * What GitHub can say about the Cloudflare setup: the deploy switch and that the two secrets exist. Fixed words only: the variable's value is
 * compared and never shown, and of the secret list (names, never values) only these two names are looked for. They are SLOT literals because
 * the mask would hide a name this long. The rest of the setup lives in Cloudflare, and the detail says so.
 */
async function cloudflareRow(deps: DoctorDeps, repoArgs: RepoArgs): Promise<Row[]> {
  const repo = await repoArgs();
  if (repo === null) return unnamedRepository();
  const [variable, secrets] = await Promise.all([probe(deps, "gh", ["variable", "get", DEPLOY_VARIABLE, ...repo]), probe(deps, "gh", ["secret", "list", "--json", "name", ...repo])]);
  if (!variable.found || !secrets.found) return one("not-checked", "gh is not installed", "Install the GitHub CLI, then run `gh auth login`.");
  const notSet = variable.code !== 0 && /was not found\s*$/.test(variable.stderr); // gh's words for an unset variable; any other failure says nothing
  if ((variable.code !== 0 && !notSet) || secrets.code !== 0) return CLOUDFLARE_SILENT;
  const listed = asArray(secrets.stdout);
  if (listed === null) return CLOUDFLARE_SILENT;
  const names = new Set(listed.map((item) => asObject(item).name));
  const missing = CLOUDFLARE_SECRETS.filter((name) => !names.has(name));
  const deployOn = variable.code === 0 && variable.stdout.trim().toLowerCase() === "true"; // the workflow's `==` ignores case
  if (deployOn && missing.length === 0) return one("ok", `deploys are on and both secrets are set; ${CLOUDFLARE_UNSEEN}`);
  const parts = [...(deployOn ? [] : [`${SLOT} is not true`]), ...missing.map(() => `${SLOT} is missing`)];
  return [{ status: "warning", detail: `${parts.join("; ")}; ${CLOUDFLARE_UNSEEN}`, literals: [...(deployOn ? [] : [DEPLOY_VARIABLE]), ...missing] }];
}

const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 99_999;

const EXTENSION_WORDS: Readonly<Record<string, string>> = { "not-installed": "not installed in Chrome", "other-folder": "loaded from another folder", disabled: "turned off in Chrome" };

/** `jf extension status` is the only reader of Chrome's settings; only its state words and a file count are read from it, never a path. */
async function extensionInstallRow(deps: DoctorDeps): Promise<Row[]> {
  const result = await deps.runJf(["extension", "status", "--json", "--no-fetch"], { timeoutMs: CHECK_TIMEOUT_MS + KILL_GRACE_MS });
  if (result.code !== 0 && result.code !== 1) return one("not-checked", "jf extension status could not tell");
  let raw: unknown;
  try {
    raw = JSON.parse(result.stdout);
  } catch {
    return one("not-checked", "jf extension status could not tell");
  }
  const body = asObject(raw);
  const chrome = asObject(body.chrome).state;
  const code = asObject(body.code);
  if (typeof chrome === "string" && Object.hasOwn(EXTENSION_WORDS, chrome)) return one("warning", EXTENSION_WORDS[chrome]);
  if (chrome !== "installed") return one("not-checked", "Chrome's settings could not be read");
  if (code.state === "latest") return one("ok", "installed; this folder matches the last fetch of origin/main (Chrome does not record a Reload, so press Reload on its card after a pull)");
  if (code.state !== "differs" || !isCount(code.differing_files)) return one("not-checked", "could not compare with origin/main");
  return [{ status: "warning", detail: `installed, but differs from origin/main in ${SLOT} file(s); your branch's own edits count`, literals: [String(code.differing_files)] }];
}

/** Numbers only (`jf bank count` prints no value). A bank with no entries does not pass `jf`'s own schema, so it lands here as unreadable. */
async function bankEntriesRow(deps: DoctorDeps): Promise<Row[]> {
  const result = await deps.runJf(["bank", "count", "--json"], { timeoutMs: CHECK_TIMEOUT_MS + KILL_GRACE_MS });
  if (result.code !== 0) return one("not-checked", "the entries could not be counted");
  let raw: unknown;
  try {
    raw = JSON.parse(result.stdout);
  } catch {
    return one("not-checked", "the entries could not be counted");
  }
  const { entries, no_value: noValue } = asObject(raw);
  if (!isCount(entries) || !isCount(noValue)) return one("not-checked", "the entries could not be counted");
  return [{ status: "ok", detail: `Entries: ${SLOT}. You answer ${SLOT} yourself, so they hold no stored answer.`, literals: [String(entries), String(noValue)] }];
}

/** The master resume folder comes from profile/owner.yaml through `jf local-data`; a copy without one uses the default. */
const DEFAULT_MASTER_DIR = "profile/resumes/master";
const profileFiles = (masterDir: string): string[] => ["profile/fact-sheet.md", "profile/search-criteria.md", `${masterDir}/resume.md`];

/** Existence only: none of these is opened. */
async function profileFilesRow(cfg: LocalConfig): Promise<Row[]> {
  let masterDir = DEFAULT_MASTER_DIR;
  try {
    masterDir = (await getData()).owner?.master_resume_dir ?? DEFAULT_MASTER_DIR;
  } catch {
    // no data: check the default folder; the local-data row says why the data failed
  }
  const present = (name: string): boolean => {
    try {
      return statSync(path.join(cfg.root, name)).isFile();
    } catch {
      return false;
    }
  };
  const missing = profileFiles(masterDir).filter((name) => !present(name));
  if (missing.length === 0) return one("ok", "the fact sheet, the search criteria and the master resume are on file");
  return Promise.resolve([{ status: "warning", detail: `${missing.map(() => SLOT).join(", ")} missing`, literals: missing }]);
}

function specs(cfg: LocalConfig, deps: DoctorDeps): Spec[] {
  const status = gitStatusOnce(deps);
  const repoArgs = originRepoArgsOnce(deps);
  const deployRows = async (): Promise<Row[]> => {
    const repo = await repoArgs();
    if (repo === null) return unnamedRepository();
    return ghRows(deps, ["run", "list", "--workflow", DEPLOY_WORKFLOW, "--limit", "1", "--json", "status,conclusion,createdAt", ...repo], onStdout((out) => deployRow(out, deps.now())));
  };
  return [
    { id: "uv", label: "uv", usedFor: "every jf command", hint: "Install uv, then run `uv sync`.", run: () => toolRow(deps, "uv", "uv", ["--version"]) },
    { id: "node", label: "Node", usedFor: "the local manager and the site", hint: "Install Node.js.", run: () => toolRow(deps, "Node", "node", ["--version"]) },
    { id: "git", label: "git", usedFor: "branches, Commit and push", hint: "Install git (Xcode command line tools).", run: () => toolRow(deps, "git", "git", ["--version"]) },
    { id: "python3", label: "Python", usedFor: "jf, the tracker and the resume render", hint: "Check JF_PYTHON points at the project's Python.", run: () => toolRow(deps, "Python", cfg.python, ["--version"]) },
    { id: "chrome", label: "Chrome", usedFor: "rendering resume and cover letter PDFs", hint: "Install Chrome, or set JF_CHROME to its executable.", run: () => chromeRow(deps) },
    { id: "claude", label: "Claude Code", usedFor: "Generate documents, Check email, Find jobs", hint: "Install Claude Code so `claude` is on PATH; until then the headless runs stay off.", run: () => claudeRow(deps) },
    {
      id: "workspace-is-repo", label: "Workspace is the repository", usedFor: "every headless run (it edits the tracker in this checkout)",
      hint: "Start `jf local` from the repository checkout so JF_ROOT is that folder.",
      run: () => (workspaceRepoReal(cfg) !== null ? one("ok", "JF_ROOT and the repository are the same folder") : one("failing", "JF_ROOT is a different folder from the repository")),
    },
    { id: "git-branch", label: "Branch", usedFor: "Commit and push, and every headless run", hint: "Switch to a session branch.", run: () => branchRow(status) },
    { id: "gh-auth", label: "GitHub login", usedFor: "pull request and deploy status", hint: "Run `gh auth login`.", run: () => ghRows(deps, ["auth", "status"], (result) => (result.code === 0 ? [{ status: "ok", detail: "logged in" }] : [{ status: "failing", detail: "not logged in" }])) },
    { id: "gh-pr", label: "Pull request", usedFor: "knowing whether the branch is up for review", hint: "Check `gh pr list` in a terminal.", run: () => pullRequestRows(deps, status, repoArgs) },
    { id: "gh-deploy", label: "Last deploy", usedFor: "whether the hosted site is current", hint: "Open the deploy workflow's page on GitHub.", run: () => whenSiteOn(deployRows) },
    { id: "cloudflare", label: "Cloudflare setup", usedFor: "publishing the case-study pages", hint: "Follow `docs/site/runbook.md`, sections 1 to 7.", run: () => whenSiteOn(() => cloudflareRow(deps, repoArgs)) },
    { id: "extension", label: "Chrome extension", usedFor: "the apply panel", hint: "Pair the extension again.", run: () => extensionRow(cfg, deps) },
    { id: "extension-install", label: "Extension install", usedFor: "the apply panel's code being current", hint: "Run `uv run jf extension status` for the steps, or type `/jf-extension`.", run: () => extensionInstallRow(deps) },
    { id: "links", label: "Case-study links", usedFor: "attaching a link to an application", hint: "Check the link in the Link panel.", timeoutMs: LINK_TIMEOUT_MS, run: () => whenSiteOn(() => linkRows(deps)) },
    { id: "jf-validate", label: "Tracker validation", usedFor: "every commit and the deploy", hint: "Run `uv run jf validate` to see the findings.", timeoutMs: VALIDATE_TIMEOUT_MS, run: () => validateRow(deps) },
    { id: "jf-bank", label: "Answer bank", usedFor: "filling application forms", hint: "Run `uv run jf bank check`.", run: () => bankRow(deps) },
    { id: "bank-entries", label: "Answer bank entries", usedFor: "filling application forms", hint: "Run `uv run jf bank check`.", run: () => bankEntriesRow(deps) },
    { id: "private-answers", label: "Private answers file", usedFor: "every local page, the document scan and form filling", hint: PRIVATE_ANSWERS_HINT, run: () => privateAnswersRow(cfg, deps) },
    { id: "profile-files", label: "Profile files", usedFor: "Generate documents and Find jobs", hint: "Add the missing files under `profile/`; every outbound claim traces to the fact sheet.", run: () => profileFilesRow(cfg) },
    { id: "runs", label: "Panel runs today", usedFor: "the extension's Generate button", hint: "Raise JF_EXT_RUNS_PER_DAY, or start runs from the manager.", run: () => runsRow(cfg, deps) },
  ];
}

/** Runs every free check, concurrently, and returns the rows in the order the page shows them. Never throws. */
export async function runFreeChecks(cfg: LocalConfig, overrides: Partial<DoctorDeps> = {}): Promise<DoctorCheck[]> {
  const deps: DoctorDeps = { exec: makeExec(cfg.repo), runJf, fetchLike: fetch as FetchLike, now: () => new Date(), env: process.env, ...overrides };
  const groups = await Promise.all(specs(cfg, deps).map((spec) => execute(spec, deps)));
  return groups.flat();
}
