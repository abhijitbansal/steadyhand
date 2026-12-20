import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDataCache } from "./data";
import { handlePing } from "./ext";
import { headers } from "./ext-run-support";
import { makeExec, runFreeChecks, type DoctorDeps, type DoctorCheck } from "./doctor";
import { recordExtContact } from "./ext-contact";
import { reserveRun } from "./ext-ledger";
import { setJfRunner, type JfResult, type JfRunner } from "./jf";
import { resetLinkLiveCache, type FetchLike } from "./link-live";
import { resetRunnerForTests } from "./runner";
import { JOB, localData, rig, type Rig } from "./runner-test-support";
import { PAIR_TOKEN, PORT, UI_TOKEN } from "./test-support";

const NOW = new Date("2026-10-26T15:00:00.000Z");
const TOKEN = "TOKEN-SECRET-0123456789abcdefghijkl";
const GIT_STATUS = { branch: "jobs/2026-10-26-local", detached: false, upstream: "origin/jobs/2026-10-26-local", ahead: 1, behind: 0, changed: [{ path: "tracker/x.md", state: "modified", allowed: true }] };
const ORDER = ["uv", "node", "git", "python3", "chrome", "claude", "workspace-is-repo", "git-branch", "gh-auth", "gh-pr", "gh-deploy", "cloudflare", "extension", "extension-install", "links", "jf-validate", "jf-bank", "bank-entries", "private-answers", "profile-files", "runs"];
const EXTENSION_READY = { verdict: "ready", code: { state: "latest", differing_files: 0, fetched: false }, chrome: { state: "installed" } };
const STATUSES = ["ok", "warning", "failing", "not-checked"];

let r: Rig;
let execCalls: { file: string; args: readonly string[] }[];
let jfCalls: string[][];
let jfAnswer: (args: readonly string[]) => JfResult;
let execAnswer: (file: string, args: readonly string[]) => Promise<JfResult>;
/** What `git remote get-url origin` prints; null means git has no origin. Answered apart from execAnswer so every test has a GitHub origin unless it says otherwise. */
let originUrl: string | null;
const REPO = ["--repo", "github.com/me/my-search"];

const ok = (stdout = ""): JfResult => ({ code: 0, stdout, stderr: "" });
const missing = () => Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
const VERSIONS: Record<string, string> = {
  uv: "uv 0.9.5 (d5f39331a 2025-10-21)\n", node: "v22.11.0\n", git: "git version 2.51.0\n", python3: "Python 3.14.0\n", "Google Chrome": "Google Chrome 130.0.6723.92\n",
};

function deps(over: Partial<DoctorDeps> = {}): Partial<DoctorDeps> {
  const fetchLike: FetchLike = async () => ({ status: 200, headers: { get: () => "application/pdf" } });
  return {
    exec: async (file, args) => {
      execCalls.push({ file, args });
      if (path.basename(file) === "git" && args[0] === "remote") return originUrl === null ? { code: 2, stdout: "", stderr: "error: No such remote 'origin'" } : ok(originUrl);
      return execAnswer(file, args);
    },
    runJf: (async (args) => {
      jfCalls.push([...args]);
      return jfAnswer(args);
    }) as JfRunner,
    fetchLike,
    now: () => NOW,
    env: { ...process.env, JF_CHROME: "/opt/chrome/Google Chrome", JF_EXT_RUNS_PER_DAY: undefined, JF_PRIVATE_ANSWERS: undefined, JF_RUN_BUDGET_USD: undefined, JF_RUN_MAX_TURNS: undefined },
    ...over,
  };
}

const byId = (checks: DoctorCheck[], id: string) => checks.find((check) => check.id === id) as DoctorCheck;

beforeEach(() => {
  resetRunnerForTests();
  resetDataCache();
  resetLinkLiveCache();
  r = rig();
  execCalls = [];
  originUrl = "git@github.com:me/my-search.git\n";
  jfCalls = [];
  jfAnswer = (args) => {
    if (args[0] === "git" && args[1] === "status") return ok(JSON.stringify(GIT_STATUS));
    if (args[0] === "validate") return ok("warning: some job: a note\n0 problem(s), 1 warning(s)\n");
    if (args[0] === "bank" && args[1] === "check") return ok("bank: in sync\n");
    if (args[0] === "bank" && args[1] === "count") return ok(JSON.stringify({ entries: 41, no_value: 13 }));
    if (args[0] === "extension") return ok(JSON.stringify(EXTENSION_READY));
    return ok(args[0] === "local-data" ? localData("tailored", { link_token: TOKEN }) : "");
  };
  execAnswer = async (file, args) => {
    const name = path.basename(file);
    if (name === "gh" && args[0] === "auth") return ok("Logged in to github.com account someone (keyring)\n- Token: gho_************\n");
    if (name === "gh" && args[0] === "pr") return ok(JSON.stringify([{ number: 29, state: "OPEN", statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }] }]));
    if (name === "gh" && args[0] === "variable") return ok("true\n");
    if (name === "gh" && args[0] === "secret") return ok(JSON.stringify([{ name: "CLOUDFLARE_API_TOKEN" }, { name: "CLOUDFLARE_ACCOUNT_ID" }]));
    if (name === "gh" && args[0] === "run") return ok(JSON.stringify([{ status: "completed", conclusion: "success", createdAt: "2026-10-26T12:00:00Z" }]));
    return ok(VERSIONS[name] ?? "");
  };
  r.configure({ stdout: "2.1.9 (Claude Code)\n" });
  Object.assign(process.env, { JF_ROOT: r.cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: String(PORT), JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: r.cfg.pairTokenFile, JF_LOCAL_REPO: r.cfg.repo });
  setJfRunner(async (args) => jfAnswer(args)); // getData() goes through the shared runner
});

afterEach(() => {
  vi.useRealTimers();
  setJfRunner(null);
  resetRunnerForTests();
  delete process.env.JF_CLAUDE_BIN;
});

describe("the setup basics", () => {
  const gh = (variable: JfResult, secrets: JfResult) => {
    const base = execAnswer;
    execAnswer = async (file, args) => {
      if (path.basename(file) === "gh" && args[0] === "variable") return variable;
      if (path.basename(file) === "gh" && args[0] === "secret") return secrets;
      return base(file, args);
    };
  };
  const secrets = (...names: string[]) => ok(JSON.stringify(names.map((name) => ({ name }))));

  it("Cloudflare is OK when deploys are on and both secrets exist, and says what it cannot see", async () => {
    const row = byId(await runFreeChecks(r.cfg, deps()), "cloudflare");
    expect(row.status).toBe("ok");
    expect(row.detail).toContain("deploys are on");
    expect(row.detail).toContain("D1, R2 and Access are not visible from here");
    expect(execCalls.filter((c) => c.args[0] === "variable")[0]?.args).toEqual(["variable", "get", "SITE_DEPLOY_ENABLED", ...REPO]);
    expect(execCalls.filter((c) => c.args[0] === "secret")[0]?.args).toEqual(["secret", "list", "--json", "name", ...REPO]);
  });

  it("Cloudflare warns and points at the runbook when deploys are off", async () => {
    gh({ code: 1, stdout: "", stderr: "variable SITE_DEPLOY_ENABLED was not found\n" }, secrets("CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"));
    const row = byId(await runFreeChecks(r.cfg, deps()), "cloudflare");
    expect(row.status).toBe("warning");
    expect(row.detail).toContain("SITE_DEPLOY_ENABLED is not true");
    expect(row.hint).toContain("docs/site/runbook.md");
  });

  it("Cloudflare names only the secret that is missing, and never another secret's name", async () => {
    gh(ok("true\n"), secrets("CLOUDFLARE_API_TOKEN", "SOME_OTHER_SECRET"));
    const row = byId(await runFreeChecks(r.cfg, deps()), "cloudflare");
    expect(row.status).toBe("warning");
    expect(row.detail).toContain("CLOUDFLARE_ACCOUNT_ID is missing");
    expect(JSON.stringify(row)).not.toContain("SOME_OTHER_SECRET");
  });

  it("Cloudflare never shows a variable's odd value", async () => {
    gh(ok("sneaky-value\n"), secrets("CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"));
    const row = byId(await runFreeChecks(r.cfg, deps()), "cloudflare");
    expect(row.status).toBe("warning");
    expect(JSON.stringify(row)).not.toContain("sneaky-value");
  });

  it("Cloudflare is Not checked when gh cannot answer for the secrets", async () => {
    gh(ok("true\n"), { code: 1, stdout: "", stderr: "HTTP 403" });
    expect(byId(await runFreeChecks(r.cfg, deps()), "cloudflare").status).toBe("not-checked");
  });

  it("Cloudflare does not read a failed variable lookup as not set", async () => {
    gh({ code: 1, stdout: "", stderr: "HTTP 500: Server Error\n" }, secrets("CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"));
    const row = byId(await runFreeChecks(r.cfg, deps()), "cloudflare");
    expect(row.status).toBe("not-checked");
    expect(row.hint).toContain("gh auth status");
    expect(row.hint).not.toContain("runbook");
  });

  it("Cloudflare treats the switch as the workflow does: case does not matter", async () => {
    gh(ok("True\n"), secrets("CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"));
    expect(byId(await runFreeChecks(r.cfg, deps()), "cloudflare").status).toBe("ok");
  });

  it("the bank row gives counts without reading the by-design blanks as gaps", async () => {
    const full = byId(await runFreeChecks(r.cfg, deps()), "bank-entries");
    expect(full.status).toBe("ok");
    expect(full.detail).toBe("Entries: 41. You answer 13 yourself, so they hold no stored answer.");
  });

  it("the bank row sends a bank that cannot be read to the bank check", async () => {
    const base = jfAnswer;
    jfAnswer = (args) => (args[1] === "count" ? { code: 2, stdout: "", stderr: "boom" } : base(args));
    const row = byId(await runFreeChecks(r.cfg, deps()), "bank-entries");
    expect(row.status).toBe("not-checked");
    expect(row.hint).toContain("uv run jf bank check");
  });

  it("the bank row is Not checked when the count has the wrong shape", async () => {
    const base = jfAnswer;
    jfAnswer = (args) => (args[1] === "count" ? ok(JSON.stringify({ entries: "a value" })) : base(args));
    const row = byId(await runFreeChecks(r.cfg, deps()), "bank-entries");
    expect(row.status).toBe("not-checked");
    expect(JSON.stringify(row)).not.toContain("a value");
  });

  it("the extension install row uses --no-fetch and is OK when Chrome has the latest code", async () => {
    const row = byId(await runFreeChecks(r.cfg, deps()), "extension-install");
    expect(row.status).toBe("ok");
    expect(jfCalls).toContainEqual(["extension", "status", "--json", "--no-fetch"]);
  });

  it.each([
    [{ verdict: "action-needed", code: { state: "latest", differing_files: 0 }, chrome: { state: "not-installed" } }, "not installed in Chrome"],
    [{ verdict: "action-needed", code: { state: "latest", differing_files: 0 }, chrome: { state: "other-folder" } }, "loaded from another folder"],
    [{ verdict: "action-needed", code: { state: "latest", differing_files: 0 }, chrome: { state: "disabled" } }, "turned off"],
    [{ verdict: "action-needed", code: { state: "differs", differing_files: 7 }, chrome: { state: "installed" } }, "differs from origin/main"],
  ])("the extension install row warns in fixed words: %#", async (answer, words) => {
    const base = jfAnswer;
    jfAnswer = (args) => (args[0] === "extension" ? { code: 1, stdout: JSON.stringify(answer), stderr: "" } : base(args));
    const row = byId(await runFreeChecks(r.cfg, deps()), "extension-install");
    expect(row.status).toBe("warning");
    expect(row.detail).toContain(words);
    expect(row.hint).toContain("uv run jf extension status");
  });

  it("the extension install row is Not checked on exit 2 or a bad answer, and shows none of it", async () => {
    const base = jfAnswer;
    jfAnswer = (args) => (args[0] === "extension" ? { code: 2, stdout: "/Users/someone/secret/path", stderr: "boom" } : base(args));
    const row = byId(await runFreeChecks(r.cfg, deps()), "extension-install");
    expect(row.status).toBe("not-checked");
    expect(JSON.stringify(row)).not.toContain("secret");
  });

  it.each(["constructor", "toString"])("the extension install row does not take %s for a state word", async (state) => {
    const base = jfAnswer;
    jfAnswer = (args) => (args[0] === "extension" ? ok(JSON.stringify({ chrome: { state }, code: { state: "latest" } })) : base(args));
    expect(byId(await runFreeChecks(r.cfg, deps()), "extension-install").status).toBe("not-checked");
  });

  it("the extension install row refuses a file count that is not a count", async () => {
    const base = jfAnswer;
    jfAnswer = (args) => (args[0] === "extension" ? { code: 1, stdout: JSON.stringify({ chrome: { state: "installed" }, code: { state: "differs", differing_files: -1 } }), stderr: "" } : base(args));
    expect(byId(await runFreeChecks(r.cfg, deps()), "extension-install").status).toBe("not-checked");
  });

  it("the extension install row's OK says Chrome's reload is not known", async () => {
    expect(byId(await runFreeChecks(r.cfg, deps()), "extension-install").detail).toContain("press Reload");
  });

  it("the profile row names the files that are missing and opens none", async () => {
    const row = byId(await runFreeChecks(r.cfg, deps()), "profile-files");
    expect(row.status).toBe("warning");
    expect(row.detail).toContain("profile/fact-sheet.md");
    mkdirSync(path.join(r.cfg.root, "profile", "resumes", "master"), { recursive: true });  // no owner.yaml here: the default master folder
    for (const name of ["fact-sheet.md", "search-criteria.md", "resumes/master/resume.md"]) writeFileSync(path.join(r.cfg.root, "profile", name), "x");
    expect(byId(await runFreeChecks(r.cfg, deps()), "profile-files").status).toBe("ok");
  });
});

describe("runFreeChecks", () => {
  it("reports every check in order, each with a status and no secret", async () => {
    const checks = await runFreeChecks(r.cfg, deps());
    const ids = checks.map((check) => check.id.split(":")[0]);
    expect([...new Set(ids)]).toEqual(ORDER);
    for (const check of checks) {
      expect(STATUSES).toContain(check.status);
      expect(check.label).not.toBe("");
      expect(check.usedFor).not.toBe("");
      expect(check.checkedAt).toBe(NOW.toISOString());
      if (check.status === "ok") expect(check.hint).toBeNull();
    }
    expect(byId(checks, "uv").detail).toBe("uv 0.9.5");
    expect(byId(checks, "node").detail).toBe("Node 22.11.0");
    expect(byId(checks, "claude").status).toBe("ok");
    expect(byId(checks, "workspace-is-repo").status).toBe("ok");
    expect(byId(checks, "jf-bank").detail).toBe("answer bank is in sync with its rendered copy");
  });

  it("every check reports a status and never throws when a tool is missing", async () => {
    execAnswer = async () => {
      throw missing();
    };
    jfAnswer = () => {
      throw new Error("jf could not run (ENOENT)");
    };
    process.env.JF_CLAUDE_BIN = path.join(r.dir, "nowhere");
    resetRunnerForTests();
    const checks = await runFreeChecks(r.cfg, deps());
    expect([...new Set(checks.map((check) => check.id.split(":")[0]))]).toEqual(ORDER);
    for (const check of checks) expect(STATUSES).toContain(check.status);
    expect(byId(checks, "uv").status).toBe("failing");
    expect(byId(checks, "gh-auth").status).toBe("not-checked");
    expect(byId(checks, "gh-pr").status).toBe("not-checked");
    expect(byId(checks, "git-branch").status).toBe("not-checked");
    expect(byId(checks, "jf-validate").status).toBe("not-checked");
    expect(byId(checks, "claude").status).not.toBe("ok");
  });

  it("a timed-out command is not-checked, not failing", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    execAnswer = (file) => (path.basename(file) === "git" ? new Promise<JfResult>(() => undefined) : Promise.resolve(ok(VERSIONS[path.basename(file)] ?? "")));
    const pending = runFreeChecks(r.cfg, deps());
    await vi.advanceTimersByTimeAsync(5_001);
    const checks = await pending;
    expect(byId(checks, "git").status).toBe("not-checked");
    expect(byId(checks, "git").detail).toBe("timed out");
    expect(byId(checks, "uv").status).toBe("ok");
  });

  it("jf calls get a kill timeout just above their check's, and validate gets 20 s", async () => {
    const seen: Record<string, number | undefined> = {};
    const runJfSpy: JfRunner = async (args, opts) => {
      seen[args.join(" ")] = opts?.timeoutMs;
      return jfAnswer(args);
    };
    await runFreeChecks(r.cfg, deps({ runJf: runJfSpy }));
    expect(seen["git status --json"]).toBe(6_000);
    expect(seen["bank check"]).toBe(6_000);
    expect(seen["validate"]).toBe(21_000);
  });

  it("jf validate waits longer than 5 s before it is not-checked", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const hang: JfRunner = (args) => (args[0] === "validate" ? new Promise<JfResult>(() => undefined) : Promise.resolve(jfAnswer(args)));
    const pending = runFreeChecks(r.cfg, deps({ runJf: hang }));
    await vi.advanceTimersByTimeAsync(5_001);
    await vi.advanceTimersByTimeAsync(10_000);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(5_000);
    const checks = await pending;
    expect(byId(checks, "jf-validate").status).toBe("not-checked");
    expect(byId(checks, "jf-validate").detail).toBe("timed out");
  });

  it("the gh login variables reach gh and no other program", async () => {
    const bin = path.join(r.dir, "tools");
    mkdirSync(bin);
    for (const name of ["gh", "other"]) {
      writeFileSync(path.join(bin, name), '#!/bin/sh\nprintf "%s" "$GITHUB_TOKEN|$GH_TOKEN"\n');
      chmodSync(path.join(bin, name), 0o755);
    }
    process.env.GITHUB_TOKEN = "SYNTHETIC-GITHUB";
    process.env.GH_TOKEN = "SYNTHETIC-GH";
    try {
      const exec = makeExec(r.dir);
      expect((await exec(path.join(bin, "gh"), [])).stdout).toBe("SYNTHETIC-GITHUB|SYNTHETIC-GH");
      expect((await exec(path.join(bin, "other"), [])).stdout).toBe("|");
    } finally {
      delete process.env.GITHUB_TOKEN;
      delete process.env.GH_TOKEN;
    }
  });

  it("git-branch warns on main", async () => {
    jfAnswer = (args) => (args[0] === "git" ? ok(JSON.stringify({ ...GIT_STATUS, branch: "main", upstream: "origin/main" })) : ok(args[0] === "local-data" ? localData() : "0 problem(s), 0 warning(s)\n"));
    const checks = await runFreeChecks(r.cfg, deps());
    const branch = byId(checks, "git-branch");
    expect(branch.status).toBe("warning");
    expect(branch.detail).toContain("main");
    expect(branch.hint).toContain("branch first");
  });

  it("git-branch reports branch, changes, ahead and behind, and is ok on a session branch", async () => {
    const branch = byId(await runFreeChecks(r.cfg, deps()), "git-branch");
    expect(branch.status).toBe("ok");
    expect(branch.detail).toContain("jobs/2026-10-26-local");
    expect(branch.detail).toContain("1 changed");
    expect(branch.detail).toContain("1 ahead");
    expect(branch.detail).toContain("0 behind");
  });

  it("a long branch name and a dated one are shown whole, not eaten by the number and token mask", async () => {
    for (const branch of [
      "worktree-New-Improvements", "jobs/2026-10-26", "feat/2026-10-21-local-manager-extension", "jobs/2026-10-26-local", "release-v1.2.3", "main", "jobs/e2e-local",
      "feature-improve-documentation-generation-flow", "fix-login-page", "bot/run-2026-10-26", "docs_site_runbook_update",
    ]) {
      jfAnswer = (args) => (args[0] === "git" ? ok(JSON.stringify({ ...GIT_STATUS, branch })) : jfAnswer0(args));
      const found = byId(await runFreeChecks(r.cfg, deps()), "git-branch");
      expect(found.detail, branch).toBe(`${branch}, 1 changed, 1 ahead, 0 behind`);
    }
    expect("worktree-New-Improvements").toHaveLength(25);
  });

  it("an invalid branch name is still masked like any other text: it is not carried past the mask", async () => {
    for (const branch of ["bad branch 250000 AAAAAAAAAAAAAAAAAAAAAAAA", "x;echo 250000", `${"a".repeat(101)}`, "salary-250000-AAAAAAAAAAAAAAAAAAAAAAAA", "ghp_SECRETSECRETSECRETSECRET1234567890", "offer-250,000", "id-123e4567-e89b-12d3-a456-426614174000", "ghp_abcdefghijklmnopqrstuvwxyzABCDEF",
      // the date strip is bounded by what is around it, and a token cut into words under 20 characters each is still a token
      "jobs/12026-10-261", "pay-1802026-10-26", "ghp-abcdefghijklmnopqrs-tuvwxyzABCDEFGHIJ", "ghp_abcdefghijklmnopqrs_tuvwxyzABCDEFGHIJ", "a/2026-10-261",
    ]) {
      jfAnswer = (args) => (args[0] === "git" ? ok(JSON.stringify({ ...GIT_STATUS, branch })) : jfAnswer0(args));
      const text = JSON.stringify(byId(await runFreeChecks(r.cfg, deps()), "git-branch"));
      for (const piece of ["250000", "250,000", "AAAAAAAAAAAAAAAAAAAA", "SECRETSECRET", "426614174000", "a".repeat(30), "abcdefghijklmnopqrstuvwxyz", "12026", "1802026", "abcdefghijklmnopqrs", "tuvwxyzABCDEFGHIJ", "2026-10-261"]) expect(text, `${branch} / ${piece}`).not.toContain(piece);
      expect(text, branch).toContain("[…]");
    }
  });

  it("a date in a branch name is a date only when no letter or digit touches it: one more digit or a letter beside it and the mask applies", async () => {
    const shown = async (branch: string) => {
      jfAnswer = (args) => (args[0] === "git" ? ok(JSON.stringify({ ...GIT_STATUS, branch })) : jfAnswer0(args));
      return byId(await runFreeChecks(r.cfg, deps()), "git-branch").detail;
    };
    expect(await shown("jobs/2026-10-26")).toContain("jobs/2026-10-26,");
    expect(await shown("jobs/12026-10-26")).not.toContain("12026");
    expect(await shown("jobs/2026-10-261")).not.toContain("2026-10-261");
    expect(await shown("jobs/2026-10-26x")).not.toContain("2026");
    expect(await shown("jobs/x2026-10-26")).not.toContain("2026");
  });

  it("a pull request number of 1000 or more is shown whole; one outside the range is not checked", async () => {
    for (const number of [29, 999, 1000, 1234, 99_999]) {
      execAnswer = async (file, args) => (path.basename(file) === "gh" && args[0] === "pr" ? ok(JSON.stringify([{ number, state: "OPEN", statusCheckRollup: [] }])) : ok(VERSIONS[path.basename(file)] ?? ""));
      const found = byId(await runFreeChecks(r.cfg, deps()), "gh-pr");
      expect(found.detail, String(number)).toBe(`PR #${number} open, no checks`);
    }
    for (const number of [0, 100_000, 12.5, "1234", -5, null]) {
      execAnswer = async (file, args) => (path.basename(file) === "gh" && args[0] === "pr" ? ok(JSON.stringify([{ number, state: "OPEN", statusCheckRollup: [] }])) : ok(VERSIONS[path.basename(file)] ?? ""));
      expect(byId(await runFreeChecks(r.cfg, deps()), "gh-pr").status, String(number)).toBe("not-checked");
    }
  });

  it("gh pr list asks about the upstream branch name, not the local one", async () => {
    jfAnswer = (args) => (args[0] === "git" ? ok(JSON.stringify({ ...GIT_STATUS, branch: "worktree-New-Improvements", upstream: "origin/feat/2026-10-21-local-manager-extension" })) : ok(args[0] === "local-data" ? localData() : ""));
    await runFreeChecks(r.cfg, deps());
    const pr = execCalls.find((call) => path.basename(call.file) === "gh" && call.args[0] === "pr");
    expect(pr?.args).toEqual(["pr", "list", "--head", "feat/2026-10-21-local-manager-extension", "--json", "number,state,statusCheckRollup", ...REPO]);
  });

  it("gh-pr is not-checked without an upstream, and a hostile upstream never reaches gh", async () => {
    for (const upstream of [null, "origin/--upload-pack=x", "origin/a b"]) {
      execCalls = [];
      jfAnswer = (args) => (args[0] === "git" ? ok(JSON.stringify({ ...GIT_STATUS, upstream })) : ok(args[0] === "local-data" ? localData() : ""));
      const checks = await runFreeChecks(r.cfg, deps());
      expect(byId(checks, "gh-pr").status).toBe("not-checked");
      expect(execCalls.some((call) => call.args[0] === "pr")).toBe(false);
    }
  });

  it("gh output is reduced to the parsed fields: a token or url in it never reaches a detail", async () => {
    const SECRET = "ghp_SECRETSECRETSECRETSECRET1234567890";
    execAnswer = async (file, args) => {
      const name = path.basename(file);
      if (name === "gh" && args[0] === "auth") return { code: 1, stdout: `token ${SECRET}`, stderr: `https://x:${SECRET}@github.com` };
      if (name === "gh" && args[0] === "pr") return ok(JSON.stringify([{ number: 29, state: "OPEN", url: `https://x/${SECRET}`, title: SECRET, statusCheckRollup: [{ status: "COMPLETED", conclusion: "FAILURE", detailsUrl: SECRET }] }]));
      if (name === "gh" && args[0] === "run") return ok(JSON.stringify([{ status: "completed", conclusion: "failure", createdAt: "2026-10-26T12:00:00Z", url: SECRET }]));
      return ok(VERSIONS[name] ?? "");
    };
    const checks = await runFreeChecks(r.cfg, deps());
    expect(JSON.stringify(checks)).not.toContain(SECRET);
    expect(byId(checks, "gh-auth").status).toBe("failing");
    expect(byId(checks, "gh-pr").status).toBe("failing");
    expect(byId(checks, "gh-pr").detail).toContain("#29");
    expect(byId(checks, "gh-deploy").status).toBe("failing");
  });

  it("every gh call names origin's repository, so an upstream remote (the public template) is never the one asked", async () => {
    await runFreeChecks(r.cfg, deps());
    const ghCalls = execCalls.filter((call) => path.basename(call.file) === "gh" && ["pr", "run", "variable", "secret"].includes(call.args[0]));
    expect(ghCalls.map((call) => call.args[0]).sort()).toEqual(["pr", "run", "secret", "variable"]);
    for (const call of ghCalls) expect(call.args.slice(-2), call.args.join(" ")).toEqual(REPO);
    const asked = execCalls.find((call) => path.basename(call.file) === "git" && call.args[0] === "remote");
    expect(asked?.args).toEqual(["remote", "get-url", "origin"]);
  });

  it.each([
    "git@github.com-personal:me/my-search.git\n", // an ~/.ssh/config alias, common with two GitHub accounts
    "git@gh-work:me/my-search.git\n",
    "ssh://git@github.com/me/my-search.git\n",
    "https://github.com/me/my-search\n",
  ])("origin %s is read as a GitHub repository, so gh still names it", async (url) => {
    originUrl = url;
    await runFreeChecks(r.cfg, deps());
    const ghCalls = execCalls.filter((call) => path.basename(call.file) === "gh" && ["pr", "run", "variable", "secret"].includes(call.args[0]));
    expect(ghCalls).toHaveLength(4);
    for (const call of ghCalls) expect(call.args.slice(-2), call.args.join(" ")).toEqual(REPO);
  });

  it.each([
    "https://gitlab.com/me/my-search.git\n",
    "git@gitlab.com:me/my-search.git\n",
    "https://notgithub.com/me/my-search\n",
    "https://evil.example/github.com/me/my-search\n",
    "git@ghe.corp.example:me/my-search.git\n",
    "/Users/me/clone\n",
    "",
    null,
  ])("origin %j is not read as a GitHub repository: no gh runs for this repo and each row says it was not checked", async (url) => {
    originUrl = url;
    const checks = await runFreeChecks(r.cfg, deps());
    const gh = execCalls.filter((c) => path.basename(c.file) === "gh");
    expect(gh.every((call) => call.args[0] === "auth"), gh.map((call) => call.args.join(" ")).join("; ")).toBe(true); // a bare gh would ask the public template
    for (const id of ["gh-pr", "gh-deploy", "cloudflare"]) {
      const row = byId(checks, id);
      expect(row.status, id).toBe("not-checked");
      expect(row.detail, id).toContain("origin remote");
      expect(row.hint, id).toContain("gh repo set-default <owner>/<repo>");
    }
  });

  it("gh-deploy asks for the last deploy-site.yml run", async () => {
    await runFreeChecks(r.cfg, deps());
    const run = execCalls.find((call) => path.basename(call.file) === "gh" && call.args[0] === "run");
    expect(run?.args).toEqual(["run", "list", "--workflow", "deploy-site.yml", "--limit", "1", "--json", "status,conclusion,createdAt", ...REPO]);
  });

  it("links reports one row per active link and never the token", async () => {
    const fetched: string[] = [];
    const fetchLike: FetchLike = async (url) => {
      fetched.push(url);
      return { status: 200, headers: { get: () => "application/pdf" } };
    };
    jfAnswer = (args) =>
      args[0] === "local-data"
        ? ok(JSON.stringify({
            ...JSON.parse(localData()), site_url: "https://site.example",
            jobs: [
              { id: JOB, status: "tailored", company: "Acme", title: "VP", link_token: TOKEN },
              { id: "2026-10-22-beta-cto", status: "tailored", company: "Beta", title: "CTO", link_token: "OTHER-0123456789abcdefghijklmnop" },
              { id: "2026-10-23-gamma-vp", status: "pursue", company: "Gamma", title: "VP", link_token: null },
            ],
          }))
        : jfAnswer0(args);
    const checks = await runFreeChecks(r.cfg, deps({ fetchLike }));
    const rows = checks.filter((check) => check.id.startsWith("links:") && check.id !== "links:general");
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.status)).toEqual(["ok", "ok"]);
    expect(rows[0].id).toBe(`links:${JOB}`);
    expect(rows[0].label).toContain(JOB);
    expect(fetched.length).toBeGreaterThan(0);
    const text = JSON.stringify(checks);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain("OTHER-0123456789abcdefghijklmnop");
    expect(byId(checks, "links:general").status).toBe("not-checked");
    expect(byId(checks, "links:general").hint).toBeNull();
    const summary = byId(checks, "links");
    expect(summary.status).toBe("ok");
    expect(summary.detail).toBe("2 of 2 live");
  });

  it("a link that is not live is failing, with the site's reason and no token", async () => {
    jfAnswer = (args) => (args[0] === "local-data" ? ok(JSON.stringify({ ...JSON.parse(localData("tailored", { link_token: TOKEN })), site_url: "https://site.example" })) : jfAnswer0(args));
    const fetchLike: FetchLike = async (url) => ({ status: url.includes("resume.pdf") ? 404 : 200, headers: { get: () => null } });
    const checks = await runFreeChecks(r.cfg, deps({ fetchLike }));
    const row = byId(checks, `links:${JOB}`);
    expect(row.status).toBe("failing");
    expect(row.detail).toContain("404");
    expect(byId(checks, "links").status).toBe("failing");
    expect(byId(checks, "links").detail).toBe("0 of 1 live");
    expect(JSON.stringify(checks)).not.toContain(TOKEN);
  });

  it("with no active link the links summary is ok and the general link is still noted", async () => {
    jfAnswer = (args) => (args[0] === "local-data" ? ok(localData("pursue")) : jfAnswer0(args));
    const checks = await runFreeChecks(r.cfg, deps());
    expect(checks.filter((check) => check.id.startsWith("links"))).toHaveLength(2);
    expect(byId(checks, "links").status).toBe("ok");
    expect(byId(checks, "links").detail).toBe("no active company links");
  });

  describe("with the case-study site off (site_on false)", () => {
    const SITE_OFF = "the case-study site is off (site_url is not set); nothing to check";
    const siteOff = () => {
      jfAnswer = (args) => (args[0] === "local-data" ? ok(JSON.stringify({ ...JSON.parse(localData("tailored", { link_token: TOKEN })), site_url: null, site_on: false })) : jfAnswer0(args));
    };

    it("the Cloudflare setup, Last deploy and links rows each become one ok row saying the site is off, and gh is never asked about them", async () => {
      siteOff();
      execAnswer = async (file, args) => {
        if (path.basename(file) === "gh" && ["variable", "secret", "run"].includes(args[0])) return { code: 1, stdout: "", stderr: "must not be asked" };
        return VERSIONS[path.basename(file)] ? ok(VERSIONS[path.basename(file)]) : ok("");
      };
      const checks = await runFreeChecks(r.cfg, deps());
      for (const id of ["cloudflare", "gh-deploy", "links"]) {
        const rows = checks.filter((check) => check.id === id);
        expect(rows, id).toHaveLength(1);
        expect(rows[0].status, id).toBe("ok");
        expect(rows[0].detail, id).toBe(SITE_OFF);
        expect(rows[0].hint, id).toBeNull();
      }
      expect(checks.filter((check) => check.id.startsWith("links:"))).toEqual([]); // no per-link rows, no general-link row
      expect(execCalls.filter((c) => path.basename(c.file) === "gh" && ["variable", "secret", "run"].includes(c.args[0]))).toEqual([]);
      expect(JSON.stringify(checks)).not.toContain(TOKEN);
    });

    it("every row is ok or not a site row: nothing about the site can be left over for Help to list", async () => {
      siteOff();
      const checks = await runFreeChecks(r.cfg, deps());
      for (const check of checks.filter((c) => ["cloudflare", "gh-deploy", "links"].includes(c.id) || c.id.startsWith("links:"))) expect(check.status, check.id).toBe("ok");
    });

    it("a bundle with no site_on field is read as on, so the site rows still check", async () => {
      const checks = await runFreeChecks(r.cfg, deps());
      expect(byId(checks, "cloudflare").detail).toContain("deploys are on");
      expect(byId(checks, "gh-deploy").detail).toContain("last deploy succeeded");
    });
  });

  it("jf validate and jf bank check show their summary only, never their finding lines", async () => {
    const LEAK = "SYNTHETIC-FINDING-TEXT-salary-250000-secret";
    jfAnswer = (args) => {
      if (args[0] === "validate") return { code: 1, stdout: `${LEAK}\n3 problem(s), 2 warning(s)\n`, stderr: LEAK };
      if (args[0] === "bank") return { code: 1, stdout: `${LEAK}\nbank: 2 finding(s)\n`, stderr: "" };
      return jfAnswer0(args);
    };
    const checks = await runFreeChecks(r.cfg, deps());
    expect(byId(checks, "jf-validate").status).toBe("failing");
    expect(byId(checks, "jf-validate").detail).toBe("3 problem(s), 2 warning(s)");
    expect(byId(checks, "jf-bank").status).toBe("failing");
    expect(byId(checks, "jf-bank").detail).toBe("2 finding(s) in the answer bank check");
    expect(JSON.stringify(checks)).not.toContain(LEAK);
    expect(jfCalls).toContainEqual(["validate"]);
    expect(jfCalls).toContainEqual(["bank", "check"]);
  });

  it("jf validate with only warnings is a warning", async () => {
    expect(byId(await runFreeChecks(r.cfg, deps()), "jf-validate").status).toBe("warning");
  });

  it("extension is paired only once it has made contact, and shows the last contact as an age", async () => {
    recordExtContact(new Date(NOW.getTime() - 3 * 60_000));
    const found = byId(await runFreeChecks(r.cfg, deps()), "extension");
    expect(found.status).toBe("ok");
    expect(found.detail).toBe("paired; last contact 3 min ago");
    expect(found.hint).toBeNull();
  });

  it("the pair-token file exists from the moment the manager starts, so the file alone is not a pairing: no contact is a warning with the Pair page hint", async () => {
    recordExtContact(null);
    const found = byId(await runFreeChecks(r.cfg, deps()), "extension"); // the rig made the token file, as `jf local` does at launch
    expect(found.status).toBe("warning");
    expect(found.detail).toBe("token made; the extension has not connected since the manager started");
    expect(found.hint).toContain("Pair extension page");
    expect(found.detail).not.toMatch(/^paired/);
  });

  it("no token file at all is not paired, with the same hint", async () => {
    recordExtContact(null);
    const found = byId(await runFreeChecks({ ...r.cfg, pairTokenFile: path.join(r.dir, "none") }, deps()), "extension");
    expect(found.status).toBe("warning");
    expect(found.detail).toBe("not paired");
    expect(found.hint).toContain("Pair extension page");
  });

  it("the private answers file beside the pair token is reported by existence only, never opened", async () => {
    const dir = path.join(r.dir, "private-config");
    mkdirSync(dir, { recursive: true });
    const cfg = { ...r.cfg, pairTokenFile: path.join(dir, "pair-token") };
    const absent = byId(await runFreeChecks(cfg, deps()), "private-answers");
    expect(absent.status).toBe("warning");
    expect(absent.detail).toBe("private answers file is missing; the local pages cannot load the owner data");
    expect(absent.hint).toContain("privatize-comp");
    writeFileSync(path.join(dir, "private-answers.yaml"), "salary-number: '5550123'\n");
    const present = byId(await runFreeChecks(cfg, deps()), "private-answers");
    expect(present.status).toBe("ok");
    expect(JSON.stringify(present)).not.toContain("5550123");
  });

  it("JF_PRIVATE_ANSWERS names another file for the check", async () => {
    const file = path.join(r.dir, "elsewhere.yaml");
    writeFileSync(file, "salary-number: '5550123'\n");
    const found = byId(await runFreeChecks({ ...r.cfg, pairTokenFile: path.join(r.dir, "none") }, deps({ env: { ...deps().env, JF_PRIVATE_ANSWERS: file } })), "private-answers");
    expect(found.status).toBe("ok");
  });

  it("a contact counts as paired even if the token file cannot be seen from here", async () => {
    recordExtContact(new Date(NOW.getTime() - 60_000));
    const found = byId(await runFreeChecks({ ...r.cfg, pairTokenFile: path.join(r.dir, "none") }, deps()), "extension");
    expect(found.status).toBe("ok");
    expect(found.detail).toBe("paired; last contact 1 min ago");
  });

  it("a ping with the pair token records the extension's contact; a wrong token does not", async () => {
    recordExtContact(null);
    const ping = (token: string) => new Request(`http://127.0.0.1:${PORT}/api/ext/ping`, { headers: headers({ "x-jf-pair-token": token }) });
    expect((await handlePing(ping("wrong-token-0123456789abcdefghijkl"), r.cfg)).status).toBe(403);
    expect(byId(await runFreeChecks(r.cfg, deps()), "extension").detail).toContain("has not connected since the manager started");
    expect((await handlePing(ping(PAIR_TOKEN), r.cfg)).status).toBe(200);
    const after = byId(await runFreeChecks(r.cfg, deps({ now: () => new Date(Date.now() + 2 * 60_000) })), "extension");
    expect(after.status).toBe("ok");
    expect(after.detail).toContain("2 min ago");
  });

  it("runs counts today's panel-started runs against the cap and shows budget and turns as set or default", async () => {
    const today = "2026-10-26";
    expect(reserveRun(r.cfg, today, 8)).toBe("reserved");
    expect(reserveRun(r.cfg, today, 8)).toBe("reserved");
    const base = deps();
    const plain = byId(await runFreeChecks(r.cfg, base), "runs");
    expect(plain.status).toBe("ok");
    expect(plain.detail).toBe("2 of 8 panel runs today; budget default; max turns default");
    const set = byId(await runFreeChecks(r.cfg, deps({ env: { ...base.env, JF_EXT_RUNS_PER_DAY: "2", JF_RUN_BUDGET_USD: "3.5", JF_RUN_MAX_TURNS: "50" } })), "runs");
    expect(set.status).toBe("warning");
    expect(set.detail).toBe("2 of 2 panel runs today; budget 3.5; max turns 50");
  });

  it("runs shows the effective budget and turns the runner would use, and default when that equals the default", async () => {
    const base = deps();
    const odd = byId(await runFreeChecks(r.cfg, deps({ env: { ...base.env, JF_RUN_BUDGET_USD: "1e1", JF_RUN_MAX_TURNS: "3.5" } })), "runs");
    expect(odd.detail).toBe("0 of 8 panel runs today; budget 10; max turns default");
    const same = byId(await runFreeChecks(r.cfg, deps({ env: { ...base.env, JF_RUN_BUDGET_USD: "5", JF_RUN_MAX_TURNS: "40" } })), "runs");
    expect(same.detail).toBe("0 of 8 panel runs today; budget default; max turns default");
    const unusable = byId(await runFreeChecks(r.cfg, deps({ env: { ...base.env, JF_RUN_BUDGET_USD: "-3", JF_RUN_MAX_TURNS: "9999" } })), "runs");
    expect(unusable.detail).toBe("0 of 8 panel runs today; budget default; max turns default");
  });

  it("workspace-is-repo fails when the workspace is another folder", async () => {
    const other = path.join(r.dir, "elsewhere");
    mkdirSync(other);
    expect(byId(await runFreeChecks({ ...r.cfg, root: other }, deps()), "workspace-is-repo").status).toBe("failing");
  });

  it("claude reports its version; a binary whose --version errors or prints nothing is not-checked; one that prints no version is failing", async () => {
    resetRunnerForTests();
    expect(byId(await runFreeChecks(r.cfg, deps()), "claude").detail).toBe("Claude Code 2.1.9");
    r.configure({ stdout: "", exitCode: 1 });
    resetRunnerForTests();
    expect(byId(await runFreeChecks(r.cfg, deps()), "claude").status).toBe("not-checked");
    r.configure({ stdout: "hello there\n" });
    resetRunnerForTests();
    expect(byId(await runFreeChecks(r.cfg, deps()), "claude").status).toBe("failing");
  });

  it("chrome uses JF_CHROME when set", async () => {
    await runFreeChecks(r.cfg, deps());
    expect(execCalls.some((call) => call.file === "/opt/chrome/Google Chrome")).toBe(true);
  });

  it("without JF_CHROME the Chrome row also looks at the Linux install paths, as jf's own render does", async () => {
    const base = execAnswer;
    execAnswer = async (file, args) => {
      if (file === "/usr/bin/chromium") return ok("Chromium 130.0.6723.92 snap\n");
      if (file.includes("Chrome") || file.includes("chrom") || file.includes("Chromium")) throw missing();
      return base(file, args);
    };
    const checks = await runFreeChecks(r.cfg, deps({ env: { ...deps().env, JF_CHROME: undefined } }));
    expect(byId(checks, "chrome").status).toBe("ok");
  });

  it("a detail is masked like any other jf text: a long number or token-like run never survives", async () => {
    jfAnswer = (args) => (args[0] === "git" ? ok(JSON.stringify({ ...GIT_STATUS, branch: "salary-250000-AAAAAAAAAAAAAAAAAAAAAAAA" })) : jfAnswer0(args));
    const text = JSON.stringify(await runFreeChecks(r.cfg, deps()));
    expect(text).not.toContain("250000");
    expect(text).not.toContain("AAAAAAAAAAAAAAAAAAAA");
  });
});

function jfAnswer0(args: readonly string[]): JfResult {
  if (args[0] === "git") return ok(JSON.stringify(GIT_STATUS));
  if (args[0] === "validate") return ok("0 problem(s), 1 warning(s)\n");
  if (args[0] === "bank") return ok("bank: in sync\n");
  return ok("");
}
