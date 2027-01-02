import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDataCache } from "./data";
import { setJfRunner } from "./jf";
import {
  AVAILABILITY_TTL_MS, availability, beginWrite, busyMessage, cachedAvailability, cancelRun, getRunStatus, publicStatus, resetRunnerForTests, resolveClaude, runLogDir, setRunnerTestHooks, shouldReraise,
  shutdownRunner, signalHandlers, startRun,
} from "./runner";
import { BRANCH_FIRST } from "./git-status";
import { RUN_KINDS, budgetFor, buildArgv, commandPath, maxTurnsFor } from "./runner-config";
import { JOB, REPO_ROOT, alive, gone, localData, resultJson, rig, settled, streamOf, waitFor, type Rig } from "./runner-test-support";
import { PAIR_TOKEN, UI_TOKEN, testConfig } from "./test-support";

let r: Rig;
const ORIGINAL_PATH = process.env.PATH;

beforeEach(() => {
  process.env.PATH = ORIGINAL_PATH;
  resetRunnerForTests();
  resetDataCache();
  r = rig();
  setJfRunner(async () => ({ code: 0, stdout: localData(), stderr: "" }));
  setRunnerTestHooks({ branch: async () => "jobs/2026-10-25-local" });
  Object.assign(process.env, { JF_ROOT: r.cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: "4827", JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: r.cfg.pairTokenFile, JF_LOCAL_REPO: r.cfg.repo });
});

afterEach(() => {
  resetRunnerForTests();
  setJfRunner(null);
  resetDataCache();
  delete process.env.JF_CLAUDE_BIN;
  process.env.PATH = ORIGINAL_PATH;
  for (const name of ["CLAUDECODE", "CLAUDE_CODE_SSE_PORT", "ANTHROPIC_API_KEY", "JF_RUN_BUDGET_USD", "JF_RUN_MAX_TURNS", "JF_VIA"]) delete process.env[name];
});

describe("availability", () => {
  it("is available when the binary, command file, settings and branch are all fine", async () => {
    expect(await availability("tailor", r.cfg, JOB)).toEqual({ available: true, reason: null, hint: null });
  });

  it("is unavailable without a claude binary, with plain text and the command to run by hand", async () => {
    delete process.env.JF_CLAUDE_BIN;
    resetRunnerForTests();
    process.env.PATH = "/nonexistent-dir";
    const result = await availability("tailor", r.cfg, JOB);
    expect(result.available).toBe(false);
    expect(result.reason).toContain("not found");
    expect(result.hint).toContain(`/jf-tailor ${JOB}`);
  });

  it("honours JF_CLAUDE_BIN only under NODE_ENV=test and only for a file inside the temp directory", () => {
    resetRunnerForTests();
    expect(resolveClaude({ NODE_ENV: "production", JF_CLAUDE_BIN: path.join(r.dir, "claude"), PATH: "/nonexistent-dir" })).toBeNull();
    resetRunnerForTests();
    expect(resolveClaude({ NODE_ENV: "test", JF_CLAUDE_BIN: path.join(r.dir, "claude"), PATH: "/nonexistent-dir" })).toBe(path.join(r.dir, "claude"));
    resetRunnerForTests();
    expect(resolveClaude({ NODE_ENV: "test", JF_CLAUDE_BIN: "/bin/ls", PATH: "/nonexistent-dir" })).toBeNull(); // executable, but not under the temp directory
    resetRunnerForTests();
    expect(resolveClaude({ NODE_ENV: "test", JF_CLAUDE_BIN: path.join(r.dir, "..", "..", "..", "..", "bin", "ls"), PATH: "/nonexistent-dir" })).toBeNull(); // .. out of it
  });

  it("skips relative PATH entries and returns an absolute path", () => {
    resetRunnerForTests();
    delete process.env.JF_CLAUDE_BIN;
    const relativeToCwd = path.relative(process.cwd(), r.dir); // a real directory holding `claude`, spelled relative
    expect(path.isAbsolute(relativeToCwd)).toBe(false);
    expect(resolveClaude({ NODE_ENV: "production", PATH: `${relativeToCwd}${path.delimiter}.${path.delimiter}` })).toBeNull();
    resetRunnerForTests();
    const found = resolveClaude({ NODE_ENV: "production", PATH: `${relativeToCwd}${path.delimiter}${r.dir}` });
    expect(found).toBe(path.join(r.dir, "claude"));
    expect(path.isAbsolute(found as string)).toBe(true);
  });

  it("finds claude on PATH and resolves it once to an absolute path", () => {
    resetRunnerForTests();
    delete process.env.JF_CLAUDE_BIN;
    const found = resolveClaude({ NODE_ENV: "production", PATH: `/nonexistent-dir${path.delimiter}${r.dir}` });
    expect(found).toBe(path.join(r.dir, "claude"));
    expect(resolveClaude({ NODE_ENV: "production", PATH: "/elsewhere" })).toBe(found); // cached for the life of the process
  });

  it("looks again after a miss, so installing claude later needs no restart", () => {
    resetRunnerForTests();
    delete process.env.JF_CLAUDE_BIN;
    expect(resolveClaude({ NODE_ENV: "production", PATH: "/nonexistent-dir" })).toBeNull();
    expect(resolveClaude({ NODE_ENV: "production", PATH: `/nonexistent-dir${path.delimiter}${r.dir}` })).toBe(path.join(r.dir, "claude"));
  });

  it("is unavailable when the workspace has no command file", async () => {
    const empty = testConfig({ ...r.cfg, repo: mkdtempSync(path.join(tmpdir(), "jf-norepo-")) });
    const result = await availability("tailor", empty, JOB);
    expect(result.available).toBe(false);
    expect(result.reason).toContain("jf-tailor-headless.md");
  });

  it("is unavailable when the project settings lack the deny entries (the guard fires on the bad input)", async () => {
    writeFileSync(path.join(r.cfg.repo, ".claude", "settings.json"), JSON.stringify({ permissions: { deny: [] } }));
    const result = await availability("tailor", r.cfg, JOB);
    expect(result.available).toBe(false);
    expect(result.reason).toContain("Safety settings");
  });

  it("is unavailable when the runner settings lack the Bash hook or the hook script is missing (the guard fires on the bad input)", async () => {
    const file = path.join(r.cfg.repo, ".claude", "runner-settings.json");
    const real = JSON.parse(readFileSync(file, "utf8")) as { hooks?: unknown };
    writeFileSync(file, JSON.stringify({ ...real, hooks: {} }));
    const noHook = await availability("tailor", r.cfg, JOB);
    expect(noHook.available).toBe(false);
    expect(noHook.reason).toContain("allow-list hook");
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: false, code: 422 });
    expect(r.started()).toBe(false);
    writeFileSync(file, JSON.stringify(real));
    unlinkSync(path.join(r.cfg.repo, "scripts", "hooks", "runner_bash_guard.py"));
    const noScript = await availability("tailor", r.cfg, JOB);
    expect(noScript.available).toBe(false);
    expect(noScript.reason).toContain("hook script");
    copyFileSync(path.join(REPO_ROOT, "scripts", "hooks", "runner_bash_guard.py"), path.join(r.cfg.repo, "scripts", "hooks", "runner_bash_guard.py"));
    expect((await availability("tailor", r.cfg, JOB)).available).toBe(true);
    // the hook loads the find-jobs guard module at start: without it every call of every kind is refused, so no run starts
    unlinkSync(path.join(r.cfg.repo, "scripts", "hooks", "runner_find_guard.py"));
    const noGuard = await availability("tailor", r.cfg, JOB);
    expect(noGuard.available).toBe(false);
    expect(noGuard.reason).toContain("runner_find_guard.py");
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: false, code: 422 });
    expect(r.started()).toBe(false);
    // and the form-plan module the hook loads beside it
    copyFileSync(path.join(REPO_ROOT, "scripts", "hooks", "runner_find_guard.py"), path.join(r.cfg.repo, "scripts", "hooks", "runner_find_guard.py"));
    unlinkSync(path.join(r.cfg.repo, "scripts", "hooks", "runner_form_plan_guard.py"));
    const noPlanGuard = await availability("tailor", r.cfg, JOB);
    expect(noPlanGuard.available).toBe(false);
    expect(noPlanGuard.reason).toContain("runner_form_plan_guard.py");
    // and the apply run's rules, which the hook loads for every kind too
    copyFileSync(path.join(REPO_ROOT, "scripts", "hooks", "runner_form_plan_guard.py"), path.join(r.cfg.repo, "scripts", "hooks", "runner_form_plan_guard.py"));
    unlinkSync(path.join(r.cfg.repo, "scripts", "hooks", "runner_apply_guard.py"));
    const noApplyGuard = await availability("tailor", r.cfg, JOB);
    expect(noApplyGuard.available).toBe(false);
    expect(noApplyGuard.reason).toContain("runner_apply_guard.py");
    expect(r.started()).toBe(false);
  });

  it.each([["main"], ["master"], [null]])("is unavailable on %s with the branch-first message", async (branch) => {
    setRunnerTestHooks({ branch: async () => branch });
    const result = await availability("tailor", r.cfg, JOB);
    expect(result.available).toBe(false);
    expect(result.reason).toContain("branch first: restart `jf local` without --no-branch");
  });

  it.each([["Main"], ["MASTER"], ["mAsTeR"], ["HEAD"], ["head"], ["heads/x"], ["refs/heads/x"], ["refs/x"], ["maſter"]])(
    "is unavailable on the branch %s too: the same rule `jf git` applies (a trunk in any case, HEAD, a ref-prefixed name)", async (branch) => {
      setRunnerTestHooks({ branch: async () => branch });
      for (const kind of ["tailor", "doctor"] as const) {
        writeFileSync(path.join(r.cfg.repo, ".claude", "commands", "jf-doctor.md"), "# stub\n");
        const result = await availability(kind, r.cfg, kind === "tailor" ? JOB : undefined);
        expect(result.available, `${kind} on ${branch}`).toBe(false);
        expect(result.reason).toContain(`Claude will not edit the tracker on ${branch}: ${BRANCH_FIRST}.`);
      }
      expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: false, code: 422 });
      expect(r.started()).toBe(false);
    });

  it.each([["jobs/2026-10-25-local"], ["feature"], ["topic/main"], ["main2"], ["headx"], ["Heads/x"], ["maın"]])("is available on the branch %s: only the names `jf git` refuses are refused", async (branch) => {
    setRunnerTestHooks({ branch: async () => branch });
    expect(await availability("tailor", r.cfg, JOB)).toEqual({ available: true, reason: null, hint: null });
  });

  it("is unavailable when the repository has local settings with allow rules or env", async () => {
    writeFileSync(path.join(r.cfg.repo, ".claude", "settings.local.json"), JSON.stringify({ permissions: { allow: ["Bash(*)"] } }));
    const result = await availability("tailor", r.cfg, JOB);
    expect(result.available).toBe(false);
    expect(result.reason).toContain("settings.local.json");
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: false, code: 422 });
    expect(r.started()).toBe(false);
  });

  it("is unavailable when the workspace is not the repository checkout, and never spawns", async () => {
    const elsewhere = testConfig({ ...r.cfg, root: mkdtempSync(path.join(tmpdir(), "jf-otherws-")) });
    const result = await availability("tailor", elsewhere, JOB);
    expect(result.available).toBe(false);
    expect(result.reason).toContain("same folder");
    expect(await startRun(elsewhere, "tailor", JOB)).toMatchObject({ ok: false, code: 422 });
    expect(r.started()).toBe(false);
  });

  it("a root that is a symlink to the repository is the same folder", async () => {
    const link = path.join(mkdtempSync(path.join(tmpdir(), "jf-link-")), "ws");
    symlinkSync(r.cfg.repo, link);
    expect((await availability("tailor", testConfig({ ...r.cfg, root: link }), JOB)).available).toBe(true);
  });

  it("every run kind has its command file in the repository (a kind without one would be unavailable for ever)", () => {
    for (const kind of RUN_KINDS) expect(existsSync(commandPath(REPO_ROOT, kind)), kind).toBe(true);
  });

  it("check-email is unavailable until its command file exists", async () => {
    const result = await availability("check-email", r.cfg, JOB);
    expect(result.available).toBe(false);
    expect(result.reason).toContain("jf-check-email-job.md");
  });
});

describe("startRun preconditions", () => {
  it("rejects an unknown kind and a malformed job id before anything starts", async () => {
    expect(await startRun(r.cfg, "sweep", JOB)).toMatchObject({ ok: false, code: 400 });
    for (const bad of ["../x", "2026-10-21-Acme", "x", 5, null, "2026-10-21-a b"]) {
      expect(await startRun(r.cfg, "tailor", bad)).toMatchObject({ ok: false, code: 400 });
    }
    expect(r.started()).toBe(false);
  });

  it("is 404 for a job that does not exist", async () => {
    expect(await startRun(r.cfg, "tailor", "2026-10-21-nobody-here")).toMatchObject({ ok: false, code: 404 });
    expect(r.started()).toBe(false);
  });

  it.each(["found", "applied", "screen", "skip"])("tailor refuses a job in %s (only scored, pursue or tailored)", async (status) => {
    setJfRunner(async () => ({ code: 0, stdout: localData(status), stderr: "" }));
    const result = await startRun(r.cfg, "tailor", JOB);
    expect(result).toMatchObject({ ok: false, code: 422 });
    expect(JSON.stringify(result)).toContain("pursue or tailored");
    expect(r.started()).toBe(false);
    expect(busyMessage()).toBeNull();
  });

  it("tailor starts for a tailored job from the manager, a redraft (owner decision 2026-11-27)", async () => {
    r.configure({ stdout: resultJson(), sleepMs: 600 });
    setJfRunner(async () => ({ code: 0, stdout: localData("tailored", { applied_on: null }), stderr: "" }));
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: true });
    cancelRun();
    await settled();
  });

  it.each(["pursue", "tailored"])("tailor refuses a job in %s whose applied_on is set", async (status) => {
    setJfRunner(async () => ({ code: 0, stdout: localData(status, { applied_on: "2026-11-01" }), stderr: "" }));
    const result = await startRun(r.cfg, "tailor", JOB);
    expect(result).toMatchObject({ ok: false, code: 422 });
    expect(JSON.stringify(result)).toContain("applied");
    expect(r.started()).toBe(false);
  });

  it("the extension's door takes pursue and scored only: a tailored job is refused for via extension, and a pursue job still starts", async () => {
    setJfRunner(async () => ({ code: 0, stdout: localData("tailored"), stderr: "" }));
    const refused = await startRun(r.cfg, "tailor", JOB, "extension");
    expect(refused).toMatchObject({ ok: false, code: 422 });
    expect(JSON.stringify(refused)).toContain("needs the job in pursue or scored; it is tailored");
    expect(r.started()).toBe(false);
    resetDataCache();
    setJfRunner(async () => ({ code: 0, stdout: localData("pursue"), stderr: "" }));
    r.configure({ stdout: resultJson(), sleepMs: 600 });
    expect(await startRun(r.cfg, "tailor", JOB, "extension")).toMatchObject({ ok: true });
    cancelRun();
    await settled();
  });

  it("refuses to start on main and never spawns", async () => {
    setRunnerTestHooks({ branch: async () => "main" });
    const result = await startRun(r.cfg, "tailor", JOB);
    expect(result).toMatchObject({ ok: false, code: 422 });
    expect(JSON.stringify(result)).toContain("branch first");
    expect(r.started()).toBe(false);
  });

  it("refuses to start with unsafe settings and never spawns", async () => {
    writeFileSync(path.join(r.cfg.repo, ".claude", "settings.json"), "{}");
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: false, code: 422 });
    expect(r.started()).toBe(false);
  });

  it("answers 409 while a run is active, also for two simultaneous requests", async () => {
    r.configure({ stdout: resultJson(), sleepMs: 600 });
    const [first, second] = await Promise.all([startRun(r.cfg, "tailor", JOB), startRun(r.cfg, "tailor", JOB)]);
    expect([first.ok, second.ok].sort()).toEqual([false, true]);
    const loser = first.ok ? second : first;
    expect(loser).toMatchObject({ ok: false, code: 409 });
    expect(busyMessage()).toBe(`Claude is working on ${JOB}; wait or cancel.`);
    cancelRun();
    await settled();
    expect(busyMessage()).toBeNull();
  });
});

describe("cachedAvailability (the extension's jobs poll)", () => {
  let probes: number;
  let clock: number;
  beforeEach(() => {
    probes = 0;
    clock = 1_000_000;
    setRunnerTestHooks({ branch: async () => { probes += 1; return "jobs/2026-10-25-local"; }, clock: () => clock });
  });

  it("looks once per 10 s for a kind and job; a different job, or the 10 s mark, looks again", async () => {
    const first = await cachedAvailability("tailor", r.cfg);
    expect(first).toEqual({ available: true, reason: null, hint: null });
    clock += AVAILABILITY_TTL_MS - 1;
    expect(await cachedAvailability("tailor", r.cfg)).toEqual(first);
    expect(probes).toBe(1);
    await cachedAvailability("tailor", r.cfg, JOB); // another key
    expect(probes).toBe(2);
    clock += 1; // 10 s after the first look
    await cachedAvailability("tailor", r.cfg);
    expect(probes).toBe(3);
  });

  it("the plain availability is never cached (a page load and a start look fresh)", async () => {
    await availability("tailor", r.cfg, JOB);
    await availability("tailor", r.cfg, JOB);
    expect(probes).toBe(2);
  });

  it("a run starting and a run ending each forget the kept answer", async () => {
    await cachedAvailability("tailor", r.cfg, JOB);
    expect(probes).toBe(1);
    r.configure({ stdout: resultJson(), sleepMs: 300 });
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: true });
    const looksAtStart = probes; // startRun looks itself, fresh
    await cachedAvailability("tailor", r.cfg, JOB);
    expect(probes).toBe(looksAtStart + 1); // the start forgot the earlier answer
    await cachedAvailability("tailor", r.cfg, JOB);
    expect(probes).toBe(looksAtStart + 1); // and this one is kept again
    await settled();
    await cachedAvailability("tailor", r.cfg, JOB);
    expect(probes).toBe(looksAtStart + 2); // the finish forgot it
  });

  it("starting a run never trusts a kept answer: settings that went bad since the last look still refuse it", async () => {
    expect((await cachedAvailability("tailor", r.cfg, JOB)).available).toBe(true);
    writeFileSync(path.join(r.cfg.repo, ".claude", "settings.json"), "{}");
    expect((await cachedAvailability("tailor", r.cfg, JOB)).available).toBe(true); // kept, stale by design
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: false, code: 422 });
    expect(r.started()).toBe(false);
  });
});

describe("a run", () => {
  it("spawns the exact argv from the repo root with a whitelisted environment", async () => {
    process.env.CLAUDECODE = "1";
    process.env.CLAUDE_CODE_SSE_PORT = "123";
    process.env.ANTHROPIC_API_KEY = "sk-test-not-real";
    process.env.JF_VIA = "manager"; // the door is for the manager's own jf writes: a headless claude -p child must never inherit it
    vi.stubEnv("XDG_CONFIG_HOME", "/tmp/jf-test-xdg"); // CI runners set it; a path, so it passes through (where jf finds the private answers file)
    const started = await startRun(r.cfg, "tailor", JOB);
    expect(started).toMatchObject({ ok: true });
    await settled();
    expect(JSON.parse(r.read("argv.json"))).toEqual(buildArgv({
      kind: "tailor", job: JOB, repo: realpathSync(r.cfg.repo), configDir: path.dirname(r.cfg.pairTokenFile),
      settingsFile: path.join(r.cfg.repo, ".claude", "runner-settings.json"), budgetUsd: 5, maxTurns: 40,
    }));
    expect(readFileSync(path.join(r.dir, "cwd.txt"), "utf8")).toBe(statRealpath(r.cfg.repo));
    const env = JSON.parse(r.read("env.json")) as Record<string, string>;
    expect(env.JF_ROOT).toBe(r.cfg.root);
    expect(Object.keys(env).filter((k) => !["PATH", "HOME", "USER", "LANG", "JF_TODAY", "JF_ROOT", "JF_RUN_KIND", "JF_RUN_JOB", "JF_PRIVATE_ANSWERS", "JF_CONFIG_DIR", "XDG_CONFIG_HOME", "PWD", "OLDPWD", "SHLVL", "_", "__CF_USER_TEXT_ENCODING"].includes(k))).toEqual([]);
    expect(env.XDG_CONFIG_HOME).toBe("/tmp/jf-test-xdg");
    vi.unstubAllEnvs();
    expect(env.JF_VIA).toBeUndefined();
    expect(env.JF_RUN_KIND).toBe("tailor"); // read by the Bash hook, which refuses every command without them
    expect(env.JF_RUN_JOB).toBe(JOB);
    for (const secret of [UI_TOKEN, PAIR_TOKEN, r.cfg.pairTokenFile, "sk-test-not-real"]) expect(JSON.stringify(env)).not.toContain(secret);
    expect(env.CLAUDECODE).toBeUndefined();
    expect(Object.keys(env).some((k) => k.startsWith("CLAUDE_CODE_"))).toBe(false);
  });

  it("hands the site state from jf local-data to the tailor run's system prompt when the site is off", async () => {
    const data = (extra: Record<string, unknown>) => JSON.stringify({ ...JSON.parse(localData()), ...extra });
    const systemOf = () => { const argv = JSON.parse(r.read("argv.json")) as string[]; return argv[argv.indexOf("--append-system-prompt") + 1]; };
    setJfRunner(async () => ({ code: 0, stdout: data({ site_on: false, owner: { archetypes: [], master_resume_dir: "profile/resumes/master" } }), stderr: "" }));
    resetDataCache();
    await startRun(r.cfg, "tailor", JOB);
    await settled();
    expect(systemOf()).toContain("- Case-study site: off (site_url is not set)");
    expect(systemOf()).toContain("Archetype folders under profile/resumes/archetypes: (none)");
  });

  it("passes USER to the child, because claude finds its keychain login by it", async () => {
    vi.stubEnv("USER", "job-finder-test-user");
    await startRun(r.cfg, "tailor", JOB);
    await settled();
    vi.unstubAllEnvs();
    expect((JSON.parse(r.read("env.json")) as Record<string, string>).USER).toBe("job-finder-test-user");
  });

  it("the prompt is the fixed template around the job id and nothing from the request", async () => {
    await startRun(r.cfg, "tailor", JOB);
    await settled();
    const argv = JSON.parse(r.read("argv.json")) as string[];
    expect(argv[0]).toBe("-p");
    expect(argv[1]).toBe(`/jf-tailor-headless ${JOB}`);
    expect(argv.join("\n")).not.toContain(UI_TOKEN);
  });

  it("reports done with cost, outcome, draft files and a masked tail", async () => {
    for (const name of ["resume.md", "cover.md"]) writeFileSync(path.join(r.cfg.root, "tracker", "jobs", JOB, name), "x");
    r.configure({ stdout: resultJson({ result: "Wrote 150000 and token abcdefghijklmnopqrstuvwxyz0123456789 here.\nTAILOR_RESULT: ok" }) });
    await startRun(r.cfg, "tailor", JOB);
    await settled();
    const status = getRunStatus();
    expect(status).toMatchObject({ state: "done", kind: "tailor", job: JOB, exit_code: 0, cost_usd: 0.0123, outcome: "ok", error: null });
    expect(status.files).toEqual(["resume.md", "cover.md"]);
    const text = JSON.stringify(status);
    expect(text).not.toContain("150000");
    expect(text).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
    expect(status.started_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("a reported failure marks the run failed even though claude exited 0", async () => {
    r.configure({ stdout: resultJson({ result: "Could not.\nTAILOR_RESULT: failed guard would not pass" }) });
    await startRun(r.cfg, "tailor", JOB);
    await settled();
    expect(getRunStatus()).toMatchObject({ state: "failed", outcome: "failed", error: "reported-failure" });
  });

  it("a missing result line is done with outcome unknown", async () => {
    r.configure({ stdout: resultJson({ result: "I think it went fine." }) });
    await startRun(r.cfg, "tailor", JOB);
    await settled();
    expect(getRunStatus()).toMatchObject({ state: "done", outcome: "unknown" });
  });

  describe("the stream", () => {
    const init = { type: "system", subtype: "init", session_id: "s1" };
    const use = (name: string, input: object, id: string) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
    const logLines = (): string[] => {
      const dir = runLogDir(r.cfg);
      const files = readdirSync(dir);
      expect(files).toHaveLength(1);
      return readFileSync(path.join(dir, files[0]), "utf8").split("\n").filter((line) => line !== "");
    };

    it("a running run shows the steps of the events seen so far and last_event_at", async () => {
      r.configure({ stdoutEarly: streamOf([init, use("WebSearch", { query: "q" }, "t1"), use("Bash", { command: "uv run jf validate" }, "t2")]), stdout: resultJson(), sleepMs: 30_000 });
      await startRun(r.cfg, "tailor", JOB);
      await waitFor(() => getRunStatus().steps.length >= 3);
      const status = getRunStatus();
      expect(status.state).toBe("running");
      expect(status.steps.map((s) => s.label)).toEqual(["started (Generate documents, budget $5)", "web search", "ran jf validate"]);
      expect(status.steps_dropped).toBe(0);
      expect(status.last_event_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      cancelRun();
      await settled();
    });

    it("a finished run keeps its steps, and cost and outcome come from the final result event", async () => {
      r.configure({ stdout: streamOf([init, use("WebSearch", { query: "q" }, "t1")], "Drafted.\nTAILOR_RESULT: ok") });
      await startRun(r.cfg, "tailor", JOB);
      await settled();
      const status = getRunStatus();
      expect(status).toMatchObject({ state: "done", cost_usd: 0.0123, outcome: "ok", error: null });
      expect(status.steps.map((s) => s.label)).toEqual(["started (Generate documents, budget $5)", "web search"]);
      expect(status.last_event_at).not.toBeNull();
    });

    it("the log holds the header line and the final result event only: no assistant or tool line", async () => {
      r.configure({ stdout: streamOf([init, use("Read", { file_path: "/x/y/notes.md" }, "t1"), { type: "assistant", message: { content: [{ type: "text", text: "Hartwell prose" }] } }], "Drafted.\nTAILOR_RESULT: ok") });
      await startRun(r.cfg, "tailor", JOB);
      await settled();
      const lines = logLines();
      expect(lines).toHaveLength(2);
      expect(lines[0]).toBe("# via: manager");
      expect(JSON.parse(lines[1])).toMatchObject({ type: "result", total_cost_usd: 0.0123 });
      expect(lines.join("\n")).not.toMatch(/tool_use|Hartwell|notes\.md/);
    });

    it("the log also holds the last 4096 bytes of stderr when stderr is not empty", async () => {
      r.configure({ stdout: streamOf([init], "Drafted.\nTAILOR_RESULT: ok"), stderr: `${"e".repeat(6000)}END\n` });
      await startRun(r.cfg, "tailor", JOB);
      await settled();
      const lines = logLines();
      expect(lines).toHaveLength(3);
      expect(lines[2].length).toBeLessThanOrEqual(4096);
      expect(lines[2].endsWith("END")).toBe(true);
    });

    it("a single result object with no stream events still finishes as before", async () => {
      r.configure({ stdout: resultJson({ result: "Drafted.\nTAILOR_RESULT: ok" }) }); // the old output, no trailing newline
      await startRun(r.cfg, "tailor", JOB);
      await settled();
      expect(getRunStatus()).toMatchObject({ state: "done", cost_usd: 0.0123, outcome: "ok", steps: [], steps_dropped: 0 });
    });

    it("a run that ends with no result event has cost null, no outcome from it, and releases the runner", async () => {
      r.configure({ stdoutEarly: streamOf([init]), stdout: resultJson(), sleepMs: 30_000 });
      await startRun(r.cfg, "tailor", JOB);
      await waitFor(() => getRunStatus().steps.length >= 1);
      cancelRun();
      await settled();
      expect(getRunStatus()).toMatchObject({ state: "cancelled", cost_usd: null, outcome: null });
      expect(getRunStatus().steps.map((s) => s.label)).toEqual(["started (Generate documents, budget $5)"]);
      expect(busyMessage()).toBeNull();
      expect(logLines()).toEqual(["# via: manager", "# no result event"]);

      r.configure({ stdout: "", stderr: "boom\n", exitCode: 1 });
      await startRun(r.cfg, "tailor", JOB);
      await settled();
      expect(getRunStatus()).toMatchObject({ state: "failed", error: "claude-error", cost_usd: null });
      expect(busyMessage()).toBeNull();
    });

    it("an 8 MB stream line neither crashes the runner nor loses the final result", async () => {
      const huge = { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "x".repeat(8 * 1024 * 1024) }] } };
      r.configure({ stdout: streamOf([init, huge, use("WebSearch", {}, "t2")], "Drafted.\nTAILOR_RESULT: ok") });
      await startRun(r.cfg, "tailor", JOB);
      await settled(10_000);
      const status = getRunStatus();
      expect(status).toMatchObject({ state: "done", cost_usd: 0.0123, outcome: "ok" });
      expect(status.steps.map((s) => s.label)).toEqual(["started (Generate documents, budget $5)", "web search"]);
    });

    it("a final result line over the line cap is dropped: cost null, the run still ends and the runner is released", async () => {
      r.configure({ stdout: streamOf([init], "z".repeat(3 * 1024 * 1024)) });
      await startRun(r.cfg, "tailor", JOB);
      await settled(10_000);
      expect(getRunStatus()).toMatchObject({ state: "done", cost_usd: null });
      expect(busyMessage()).toBeNull();
      expect(logLines()).toEqual(["# via: manager", "# no result event"]);
    });

    it("a line that is not JSON bumps the heartbeat and gives no step", async () => {
      r.configure({ stdoutEarly: "not json at all\n", stdout: resultJson(), sleepMs: 30_000 });
      await startRun(r.cfg, "tailor", JOB);
      await waitFor(() => getRunStatus().last_event_at !== null);
      expect(getRunStatus().steps).toEqual([]);
      cancelRun();
      await settled();
    });

    it("publicStatus still blanks the tail of find-jobs, check-email and doctor, and leaves steps", () => {
      const steps = [{ at: 1, kind: "tool" as const, label: "web search" }];
      const base = { ...getRunStatus(), tail: ["a line"], steps, steps_dropped: 3 };
      for (const kind of ["find-jobs", "check-email", "doctor"] as const) {
        const shown = publicStatus({ ...base, kind });
        expect(shown.tail, kind).toEqual([]);
        expect(shown.steps, kind).toEqual(steps);
        expect(shown.steps_dropped, kind).toBe(3);
      }
      expect(publicStatus({ ...base, kind: "tailor" }).tail).toEqual(["a line"]);
    });
  });

  it("a budget stop and a non-zero exit are failures with a named reason", async () => {
    r.configure({ stdout: resultJson({ subtype: "error_max_budget_usd", is_error: true, result: "" }), exitCode: 1 });
    await startRun(r.cfg, "tailor", JOB);
    await settled();
    expect(getRunStatus()).toMatchObject({ state: "failed", error: "budget" });
    r.configure({ stdout: "", stderr: "boom\n", exitCode: 3 });
    await startRun(r.cfg, "tailor", JOB);
    await settled();
    expect(getRunStatus()).toMatchObject({ state: "failed", error: "claude-error", exit_code: 3 });
  });

  it("uses JF_RUN_BUDGET_USD and JF_RUN_MAX_TURNS when set", async () => {
    process.env.JF_RUN_BUDGET_USD = "2.5";
    process.env.JF_RUN_MAX_TURNS = "12";
    expect(budgetFor("tailor")).toBe(2.5);
    expect(maxTurnsFor("tailor")).toBe(12);
    await startRun(r.cfg, "tailor", JOB);
    await settled();
    const argv = JSON.parse(r.read("argv.json")) as string[];
    expect(argv[argv.indexOf("--max-budget-usd") + 1]).toBe("2.5");
    expect(argv[argv.indexOf("--max-turns") + 1]).toBe("12");
  });

  it("passes the per-kind turn cap and project-only settings by default", async () => {
    await startRun(r.cfg, "tailor", JOB);
    await settled();
    const argv = JSON.parse(r.read("argv.json")) as string[];
    expect(argv[argv.indexOf("--max-turns") + 1]).toBe("40");
    expect(argv[argv.indexOf("--setting-sources") + 1]).toBe("project");
  });

  it("cancel stops the child and reports cancelled", async () => {
    r.configure({ stdout: resultJson(), sleepMs: 30_000 });
    await startRun(r.cfg, "tailor", JOB);
    await waitFor(() => r.started());
    const pid = Number(r.read("pid.txt"));
    expect(alive(pid)).toBe(true);
    cancelRun();
    await settled();
    expect(getRunStatus().state).toBe("cancelled");
    expect(await gone(pid)).toBe(true);
    expect(busyMessage()).toBeNull();
  });

  it("the timeout sends SIGTERM and the child is gone, reported as a timeout", async () => {
    setRunnerTestHooks({ timings: { timeoutMs: 1500, graceMs: 300 } });
    r.configure({ stdout: resultJson(), sleepMs: 30_000 });
    await startRun(r.cfg, "tailor", JOB);
    await waitFor(() => r.started());
    const pid = Number(r.read("pid.txt"));
    await settled();
    expect(getRunStatus()).toMatchObject({ state: "failed", error: "timeout" });
    expect(await gone(pid)).toBe(true);
  });

  it("a child that ignores SIGTERM is killed after the grace period", async () => {
    setRunnerTestHooks({ timings: { timeoutMs: 1500, graceMs: 400 } });
    const deaf = `#!/usr/bin/env node
const fs = require("node:fs"); const path = require("node:path");
process.on("SIGTERM", () => {});
fs.writeFileSync(path.join(__dirname, "pid.txt"), String(process.pid)); fs.writeFileSync(path.join(__dirname, "argv.json"), "[]");
setInterval(() => {}, 1000);
`;
    writeFileSync(path.join(r.dir, "claude"), deaf);
    await startRun(r.cfg, "tailor", JOB);
    await waitFor(() => r.started());
    const pid = Number(r.read("pid.txt"));
    await settled(6000);
    expect(await gone(pid)).toBe(true);
  });

  it("server shutdown kills the child (no orphan)", async () => {
    r.configure({ stdout: resultJson(), sleepMs: 30_000 });
    await startRun(r.cfg, "tailor", JOB);
    await waitFor(() => r.started());
    const pid = Number(r.read("pid.txt"));
    shutdownRunner();
    expect(await gone(pid)).toBe(true);
  });

  it("the child leads its own process group, and cancel reaches a grandchild in it", async () => {
    r.configure({ stdout: resultJson(), sleepMs: 30_000, grandchild: true });
    await startRun(r.cfg, "tailor", JOB);
    await waitFor(() => r.started() && existsSync(path.join(r.dir, "grandchild.txt")));
    const pid = Number(r.read("pid.txt"));
    const grandchild = Number(r.read("grandchild.txt"));
    const pgid = (p: number) => execFileSync("ps", ["-o", "pgid=", "-p", String(p)]).toString().trim();
    expect(pgid(pid)).toBe(String(pid));
    expect(pgid(grandchild)).toBe(String(pid));
    expect(alive(grandchild)).toBe(true);
    cancelRun();
    await settled();
    expect(await gone(pid)).toBe(true);
    expect(await gone(grandchild)).toBe(true);
  });

  it("the timeout also takes the grandchildren down", async () => {
    setRunnerTestHooks({ timings: { timeoutMs: 1500, graceMs: 300 } });
    r.configure({ stdout: resultJson(), sleepMs: 30_000, grandchild: true });
    await startRun(r.cfg, "tailor", JOB);
    await waitFor(() => existsSync(path.join(r.dir, "grandchild.txt")));
    const grandchild = Number(r.read("grandchild.txt"));
    await settled();
    expect(getRunStatus()).toMatchObject({ error: "timeout" });
    expect(await gone(grandchild)).toBe(true);
  });

  it("a grandchild left behind when claude itself exits is swept", async () => {
    r.configure({ stdout: resultJson(), sleepMs: 200, grandchild: true });
    await startRun(r.cfg, "tailor", JOB);
    await waitFor(() => existsSync(path.join(r.dir, "grandchild.txt")));
    const grandchild = Number(r.read("grandchild.txt"));
    await settled();
    expect(getRunStatus().state).toBe("done");
    expect(await gone(grandchild)).toBe(true);
  });

  it("server shutdown takes the grandchildren down too", async () => {
    r.configure({ stdout: resultJson(), sleepMs: 30_000, grandchild: true });
    await startRun(r.cfg, "tailor", JOB);
    await waitFor(() => existsSync(path.join(r.dir, "grandchild.txt")));
    const grandchild = Number(r.read("grandchild.txt"));
    shutdownRunner();
    expect(await gone(grandchild)).toBe(true);
  });

  it.each(["SIGTERM", "SIGINT", "SIGHUP"] as const)("the registered %s handler ends the child when other listeners exist (no re-raise)", async (signal) => {
    const other = vi.fn();
    process.on(signal, other); // a second listener: the handler must not re-raise the signal into the test worker
    try {
      r.configure({ stdout: resultJson(), sleepMs: 30_000 });
      await startRun(r.cfg, "tailor", JOB);
      await waitFor(() => r.started());
      const pid = Number(r.read("pid.txt"));
      expect(process.listeners(signal)).toContain(signalHandlers[signal]);
      signalHandlers[signal]();
      expect(await gone(pid)).toBe(true);
    } finally {
      process.off(signal, other);
    }
  });

  it("the exit hook is registered, and shouldReraise is true only for the sole listener", () => {
    expect(process.listeners("exit")).toContain(shutdownRunner);
    expect(shouldReraise(1)).toBe(true);
    expect(shouldReraise(2)).toBe(false);
  });

  it("runner state is shared by every copy of the module (the page and the API routes load separate copies)", async () => {
    r.configure({ stdout: resultJson(), sleepMs: 30_000 });
    const hooks = () => ["SIGTERM", "SIGINT", "SIGHUP", "exit"].map((name) => process.listenerCount(name));
    const before = hooks();
    vi.resetModules();
    const copy = await import("./runner");
    expect(copy.getRunStatus).not.toBe(getRunStatus); // a genuinely different module instance
    expect(hooks()).toEqual(before); // the shutdown hooks are not registered twice
    await startRun(r.cfg, "tailor", JOB); // the first copy starts it
    await waitFor(() => r.started());
    expect(copy.getRunStatus()).toMatchObject({ state: "running", kind: "tailor", job: JOB });
    expect(copy.busyMessage()).toBe(`Claude is working on ${JOB}; wait or cancel.`);
    copy.cancelRun(); // the second copy cancels it
    await settled();
    expect(getRunStatus().state).toBe("cancelled");
    expect(copy.getRunStatus().state).toBe("cancelled");
  });

  it("a finished run is still there for a module copy loaded afterwards (the page after a reload)", async () => {
    await startRun(r.cfg, "tailor", JOB);
    await settled();
    vi.resetModules();
    const copy = await import("./runner");
    expect(copy.getRunStatus()).toMatchObject({ state: "done", job: JOB });
  });

  it("writes the log under the config directory, directory 0700 and file 0600, even under a permissive umask", async () => {
    const previous = process.umask(0);
    try {
      await startRun(r.cfg, "tailor", JOB);
      await settled();
    } finally {
      process.umask(previous);
    }
    const dir = runLogDir(r.cfg);
    expect(dir).toBe(path.join(path.dirname(r.cfg.pairTokenFile), "runs"));
    expect(dir.startsWith(r.cfg.root)).toBe(false);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    const files = readdirSync(dir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(new RegExp(`^tailor-${JOB}-.+\\.log$`));
    expect(statSync(path.join(dir, files[0])).mode & 0o777).toBe(0o600);
    expect(readFileSync(path.join(dir, files[0]), "utf8")).toContain("TAILOR_RESULT: ok");
  });

  it("the log keeps a denied call's tool name and id but never its input (a Write's content can be mail text, a fetch's URL a posting address)", async () => {
    const denials = [{ tool_name: "Write", tool_use_id: "toolu_01", tool_input: { file_path: "/x/inbox-1.txt", content: "SECRET MAIL BODY" } }, { tool_name: "WebFetch", tool_use_id: "toolu_02", tool_input: { url: "https://posting.example/SECRET-PATH" } }];
    r.configure({ stdout: resultJson({ permission_denials: denials }) });
    await startRun(r.cfg, "tailor", JOB);
    await settled();
    const dir = runLogDir(r.cfg);
    const text = readFileSync(path.join(dir, readdirSync(dir)[0]), "utf8");
    expect(text).toContain("TAILOR_RESULT: ok"); // the rest of the result event is kept
    expect(text).toContain("toolu_01");
    expect(text).toContain('"tool_name":"WebFetch"');
    expect(text).not.toContain("SECRET");
    expect(text).not.toContain("tool_input");
    expect(text).not.toContain("inbox-1.txt");
  });

  it("keeps the 10 newest logs by modification time, whatever the names sort like", async () => {
    const dir = runLogDir(r.cfg);
    mkdirSync(dir, { recursive: true });
    const now = Date.now() / 1000;
    // The names sort the opposite way to their age: the first is the oldest and sorts last.
    const names = Array.from({ length: 14 }, (_, i) => `tailor-2026-10-21-${String.fromCharCode(122 - i)}-job-x.log`);
    names.forEach((name, i) => {
      writeFileSync(path.join(dir, name), "old");
      utimesSync(path.join(dir, name), now - 10_000 + i * 100, now - 10_000 + i * 100); // the last name is the newest
    });
    await startRun(r.cfg, "tailor", JOB);
    await settled();
    const left = readdirSync(dir).filter((n) => n.endsWith(".log"));
    expect(left).toHaveLength(10);
    expect(names.filter((n) => left.includes(n))).toEqual(names.slice(5)); // the nine newest old logs; the new log is the tenth
  });

  it("nothing in the status carries a token, the pair file path, the config directory or the home directory", async () => {
    const configDir = path.dirname(r.cfg.pairTokenFile);
    const home = homedir();
    r.configure({
      stdout: "",
      stderr: `warning: reading ${r.cfg.pairTokenFile}\nsee ${configDir}/jf-local/runs/x.log and ${home}/projects/secret/file.txt\nlast line ok\n`,
      exitCode: 2,
    });
    await startRun(r.cfg, "tailor", JOB);
    await settled();
    const text = JSON.stringify(getRunStatus());
    for (const secret of [UI_TOKEN, PAIR_TOKEN, r.cfg.pairTokenFile, configDir, home, "projects/secret", "jf-local"]) expect(text, secret).not.toContain(secret);
    expect(getRunStatus().tail.join(" ")).toContain("last line ok");
  });

  it("masks home-relative paths like ~/.ssh/id_rsa and ~/projects/x/file", async () => {
    r.configure({ stdout: "", stderr: "cannot read ~/.ssh/id_rsa and ~/projects/x/file.txt or ~/notes\nlast line\n", exitCode: 2 });
    await startRun(r.cfg, "tailor", JOB);
    await settled();
    const text = getRunStatus().tail.join(" ");
    for (const leaked of ["~/.ssh", "id_rsa", "~/projects", "file.txt", "~/notes"]) expect(text, leaked).not.toContain(leaked);
    expect(text).toContain("last line");
  });

  it("masks absolute paths in a result text too", async () => {
    r.configure({ stdout: resultJson({ result: `Wrote ${r.cfg.repo}/tracker/jobs/${JOB}/resume.md\nTAILOR_RESULT: ok` }) });
    await startRun(r.cfg, "tailor", JOB);
    await settled();
    expect(JSON.stringify(getRunStatus())).not.toContain(r.cfg.repo);
  });

  it("masks a config directory whose name has a space in it (a generic path pattern would stop at the space)", async () => {
    const spaced = path.join(path.dirname(r.cfg.repo), "my config", "jf-local");
    mkdirSync(spaced, { recursive: true });
    const tokenFile = path.join(spaced, "pair-token");
    writeFileSync(tokenFile, `${PAIR_TOKEN}\n`, { mode: 0o600 });
    const cfg = testConfig({ ...r.cfg, pairTokenFile: tokenFile });
    r.configure({ stdout: "", stderr: `cannot open ${tokenFile} for reading\nlast line\n`, exitCode: 2 });
    await startRun(cfg, "tailor", JOB);
    await settled();
    const text = getRunStatus().tail.join(" ");
    expect(text).not.toContain("my config");
    expect(text).not.toContain("pair-token");
    expect(text).toContain("last line");
  });
});

describe("cancel, locks and orphans", () => {
  it("cancel during preflight stops the run before it launches", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    setJfRunner(async () => {
      await gate; // preflight is stuck reading the job list
      return { code: 0, stdout: localData(), stderr: "" };
    });
    const pending = startRun(r.cfg, "tailor", JOB);
    await new Promise((res) => setTimeout(res, 50));
    expect(busyMessage()).not.toBeNull();
    expect(cancelRun().state).toBe("cancelled");
    release();
    expect(await pending).toMatchObject({ ok: false, code: 409 });
    expect(r.started()).toBe(false);
    expect(getRunStatus()).toMatchObject({ state: "cancelled", job: JOB });
    expect(busyMessage()).toBeNull();
  });

  it("cancel while the branch check is still running also stops the run before it launches", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    setRunnerTestHooks({ branch: async () => { await gate; return "jobs/2026-10-25-local"; } });
    const pending = startRun(r.cfg, "tailor", JOB);
    await new Promise((res) => setTimeout(res, 50));
    cancelRun();
    release();
    expect(await pending).toMatchObject({ ok: false, code: 409 });
    expect(r.started()).toBe(false);
    expect(getRunStatus().state).toBe("cancelled");
  });

  it("a write in flight blocks a new run, and a run blocks a new write", async () => {
    const first = beginWrite();
    expect(first.ok).toBe(true);
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: false, code: 409 });
    expect(r.started()).toBe(false);
    if (first.ok) first.end();
    r.configure({ stdout: resultJson(), sleepMs: 30_000 });
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: true });
    expect(beginWrite()).toMatchObject({ ok: false });
    cancelRun();
    await settled();
    const after = beginWrite();
    expect(after.ok).toBe(true);
    if (after.ok) after.end();
  });

  it("writes do not block each other", () => {
    const a = beginWrite();
    const b = beginWrite();
    expect([a.ok, b.ok]).toEqual([true, true]);
    if (a.ok) a.end();
    if (b.ok) b.end();
  });

  it("writes a pid file with pid and process group while running, and removes it afterwards", async () => {
    r.configure({ stdout: resultJson(), sleepMs: 30_000 });
    await startRun(r.cfg, "tailor", JOB);
    await waitFor(() => r.started());
    const file = path.join(runLogDir(r.cfg), "active.pid");
    const recorded = JSON.parse(readFileSync(file, "utf8")) as { runs: Array<{ pid: number; pgid: number; job: string }> };
    expect(recorded.runs).toHaveLength(1);
    expect(recorded.runs[0]).toMatchObject({ pid: Number(r.read("pid.txt")), pgid: Number(r.read("pid.txt")), job: JOB });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    cancelRun();
    await settled();
    expect(existsSync(file)).toBe(false);
  });

  it("refuses to start while a process from an earlier run is still alive, and ignores a stale file", async () => {
    const dir = runLogDir(r.cfg);
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "active.pid");
    const sleeper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
    const sleeperPid = sleeper.pid as number;
    try {
      writeFileSync(file, JSON.stringify({ pid: sleeperPid, pgid: sleeperPid, job: JOB, kind: "tailor", started_at: "2026-10-25T00:00:00Z" }));
      const result = await availability("tailor", r.cfg, JOB);
      expect(result.available).toBe(false);
      expect(result.reason).toContain("earlier");
      expect(result.reason).toContain(`ps -p ${sleeperPid}`); // a process group id can be reused: look before signalling
      expect(result.reason).not.toContain("kill --");
      expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: false, code: 422 });
      expect(r.started()).toBe(false);
    } finally {
      process.kill(-sleeperPid, "SIGKILL");
      await gone(sleeperPid);
    }
    expect((await availability("tailor", r.cfg, JOB)).available).toBe(true); // the process is gone: the file is stale
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: true });
    await settled();
  });

  it("a pid file that is not valid JSON does not block (and does not crash) the runner", async () => {
    const dir = runLogDir(r.cfg);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "active.pid"), "garbage");
    expect((await availability("tailor", r.cfg, JOB)).available).toBe(true);
  });

  /** Pids of processes whose command line names this rig's fake claude (the child and, when the fake starts one, its grandchild's parent). */
  const fakeProcesses = (): number[] => {
    try {
      return execFileSync("pgrep", ["-f", r.dir], { encoding: "utf8" }).split("\n").filter(Boolean).map(Number).filter((pid) => pid !== process.pid);
    } catch {
      return []; // pgrep exits 1 when nothing matches
    }
  };
  const noFakeLeft = async (): Promise<boolean> => {
    for (let i = 0; i < 60; i += 1) {
      if (fakeProcesses().length === 0) return true;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return false;
  };
  /** The process start time as `ps` prints it: what the pid file records so a reused process id is not taken for the run. */
  const startOf = (pid: number): string => execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" }).trim();
  const livePidFile = async (extra: Record<string, unknown> = {}): Promise<{ file: string; pid: number; stop: () => Promise<void> }> => {
    const dir = runLogDir(r.cfg);
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "active.pid");
    const sleeper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
    const pid = sleeper.pid as number;
    writeFileSync(file, JSON.stringify({ pid, pgid: pid, job: JOB, kind: "tailor", started_at: "2026-10-25T00:00:00Z", ...extra }));
    return { file, pid, stop: async () => { process.kill(-pid, "SIGKILL"); await gone(pid); } };
  };

  it("the pid file is reserved before the child is spawned: when it cannot be created, no child ever exists", async () => {
    r.configure({ stdout: resultJson(), sleepMs: 30_000, grandchild: true });
    const dir = runLogDir(r.cfg);
    mkdirSync(path.join(dir, "active.pid"), { recursive: true }); // a directory where the pid file must go: the exclusive create fails
    const result = await startRun(r.cfg, "tailor", JOB);
    expect(result).toMatchObject({ ok: false, code: 422 });
    expect(busyMessage()).toBeNull();
    expect(getRunStatus().state).not.toBe("running");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(r.started()).toBe(false); // spawned-then-killed would leave argv.json behind within this wait
    expect(await noFakeLeft()).toBe(true);
  });

  it("the pid file is created exclusively before the spawn: a live run that appears after the checks is not overwritten and no child starts", async () => {
    const live = await livePidFile();
    try {
      // The branch probe runs after the earlier-run check and before the launch: the file appears in that window.
      unlinkSync(live.file);
      setRunnerTestHooks({ branch: async () => { writeFileSync(live.file, JSON.stringify({ pid: live.pid, pgid: live.pid, job: JOB, kind: "tailor", started_at: "x" })); return "jobs/2026-10-25-local"; } });
      r.configure({ stdout: resultJson(), sleepMs: 30_000 });
      expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: false, code: 422 });
      expect(JSON.parse(readFileSync(live.file, "utf8"))).toMatchObject({ pid: live.pid }); // not overwritten
      expect(busyMessage()).toBeNull();
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(r.started()).toBe(false); // refused before the spawn, not killed after it
      expect(await noFakeLeft()).toBe(true);
    } finally {
      await live.stop();
    }
  });

  it("while a run is active the pid file holds the child's pid and process start time, and this server's pid and start time", async () => {
    r.configure({ stdout: resultJson(), sleepMs: 30_000 });
    await startRun(r.cfg, "tailor", JOB);
    await waitFor(() => r.started());
    const recorded = JSON.parse(readFileSync(path.join(runLogDir(r.cfg), "active.pid"), "utf8")) as { runs: Array<Record<string, unknown>> } & Record<string, unknown>;
    const child = Number(r.read("pid.txt"));
    expect(recorded).toMatchObject({ server_pid: process.pid, server_start: startOf(process.pid) });
    expect(recorded.runs[0]).toMatchObject({ pid: child, pgid: child, leader_start: startOf(child) });
    expect(typeof recorded.runs[0].leader_start).toBe("string");
    cancelRun();
    await settled();
  });

  it("a process id that was reused by an unrelated process (different start time) does not block runs or writes", async () => {
    const live = await livePidFile({ leader_start: "Mon Jan  1 00:00:00 2001" });
    try {
      expect((await availability("tailor", r.cfg, JOB)).available).toBe(true);
      const gate = beginWrite();
      expect(gate.ok).toBe(true);
      if (gate.ok) gate.end();
    } finally {
      await live.stop();
    }
  });

  it("a recorded start time that still matches does block, and the message says what to do when the process is not Claude", async () => {
    const live = await livePidFile({});
    try {
      writeFileSync(live.file, JSON.stringify({ pid: live.pid, pgid: live.pid, job: JOB, kind: "tailor", started_at: "x", leader_start: startOf(live.pid) }));
      const result = await availability("tailor", r.cfg, JOB);
      expect(result.available).toBe(false);
      expect(result.reason).toContain(`ps -p ${live.pid}`);
      expect(result.reason).toContain("is not a claude process");
      expect(result.reason).toContain("delete active.pid");
      const gate = beginWrite();
      expect(gate).toMatchObject({ ok: false });
      if (!gate.ok) expect(gate.message).toContain("delete active.pid");
    } finally {
      await live.stop();
    }
  });

  it("a reservation left by a server that is gone does not block; one held by another live server does", async () => {
    const dir = runLogDir(r.cfg);
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "active.pid");
    writeFileSync(file, JSON.stringify({ pid: null, pgid: null, job: JOB, kind: "tailor", started_at: "x", server_pid: 999999, server_start: "x" }));
    expect((await availability("tailor", r.cfg, JOB)).available).toBe(true);
    const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
    const otherPid = other.pid as number;
    try {
      writeFileSync(file, JSON.stringify({ pid: null, pgid: null, job: JOB, kind: "tailor", started_at: "x", server_pid: otherPid, server_start: startOf(otherPid) }));
      expect((await availability("tailor", r.cfg, JOB)).available).toBe(false);
      expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: false, code: 422 });
      expect(r.started()).toBe(false);
    } finally {
      process.kill(-otherPid, "SIGKILL");
      await gone(otherPid);
    }
  });

  it("a leftover pid file of a dead run is replaced by the new run's", async () => {
    const dir = runLogDir(r.cfg);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "active.pid"), JSON.stringify({ pid: 999999, pgid: 999999, job: JOB, kind: "tailor", started_at: "x" }));
    r.configure({ stdout: resultJson(), sleepMs: 30_000 });
    expect(await startRun(r.cfg, "tailor", JOB)).toMatchObject({ ok: true });
    await waitFor(() => r.started());
    expect((JSON.parse(readFileSync(path.join(dir, "active.pid"), "utf8")) as { runs: unknown[] }).runs[0]).toMatchObject({ pid: Number(r.read("pid.txt")) });
    cancelRun();
    await settled();
  });

  it("a tracker write is refused while a run from an earlier session is alive (live pid file), and allowed when the file is stale", async () => {
    const live = await livePidFile();
    try {
      const gate = beginWrite();
      expect(gate).toMatchObject({ ok: false });
      if (!gate.ok) expect(gate.message).toContain(`ps -p ${live.pid}`);
    } finally {
      await live.stop();
    }
    const stale = beginWrite();
    expect(stale.ok).toBe(true);
    if (stale.ok) stale.end();
  });
});

function statRealpath(p: string): string {
  return realpathSync(p);
}
