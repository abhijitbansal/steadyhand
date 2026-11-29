import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { csrfToken, uiCookieName } from "./auth";
import { COMMIT_TIMEOUT_MS, handleGitCommit, handleGitCounts, handleGitStatus, loadGitStatus, PUSH_TIMEOUT_MS, resetGitStatusCache, STATUS_TTL_MS } from "./git-route";
import { setJfRunner, type JfResult } from "./jf";
import { handleRun } from "./run-route";
import { cancelRun, resetRunnerForTests, setRunnerTestHooks } from "./runner";
import { JOB, localData, resultJson, rig, type Rig } from "./runner-test-support";
import { PORT, UI_TOKEN } from "./test-support";

const BASE = `http://127.0.0.1:${PORT}`;
const ORIGINAL_PATH = process.env.PATH;
const SECRET = "SYNTHETIC-FILE-TEXT-9137-salary-250000";
const BRANCH_FIRST = "branch first: restart `jf local` without --no-branch";
let r: Rig;
let calls: string[][];
let files: { paths: string; message: string }[];
let timeouts: Record<string, number | undefined>;
let respond: (args: readonly string[]) => JfResult;

const STATUS = {
  branch: "jobs/2026-10-25-local", detached: false, upstream: "origin/jobs/2026-10-25-local", ahead: 2, behind: 1,
  changed: [
    { path: "tracker/jobs/2026-10-21-acme-vp/job.md", state: "modified", allowed: true },
    { path: "tracker/jobs/2026-10-21-acme-vp/fields.yaml", state: "untracked", allowed: true },
    { path: "site/app/page.tsx", state: "modified", allowed: false },
  ],
};
const ok = (stdout = ""): JfResult => ({ code: 0, stdout, stderr: "" });

const creds = () => ({
  host: `127.0.0.1:${PORT}`, origin: BASE, "content-type": "application/json",
  cookie: `${uiCookieName(PORT)}=${UI_TOKEN}`, "x-jf-csrf": csrfToken(r.cfg),
});
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${BASE}/api/git/commit`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { ...creds(), ...headers } });
const get = (headers: Record<string, string> = {}) =>
  new Request(`${BASE}/api/git/status`, { headers: { host: `127.0.0.1:${PORT}`, cookie: `${uiCookieName(PORT)}=${UI_TOKEN}`, ...headers } });
const json = async (res: Response) => (await res.json()) as Record<string, unknown>;
const COMMIT_BODY = { paths: ["tracker/jobs/2026-10-21-acme-vp/job.md", "tracker/jobs/2026-10-21-acme-vp/fields.yaml"], message: "chore: save the tracker", push: false };

beforeEach(() => {
  resetRunnerForTests();
  resetGitStatusCache();
  r = rig();
  calls = [];
  files = [];
  timeouts = {};
  respond = (args) => {
    if (args[1] === "status") return ok(JSON.stringify(STATUS));
    if (args[1] === "commit") return ok("abc1234\n");
    if (args[1] === "push") return ok("pushed jobs/2026-10-25-local to origin/jobs/2026-10-25-local\n");
    return ok(args[0] === "local-data" ? localData() : "");
  };
  setJfRunner(async (args, opts) => {
    calls.push([...args]);
    if (args[0] === "git") timeouts[args[1]] = opts?.timeoutMs;
    if (args[0] === "git" && args[1] === "commit") {
      // The files exist only for the length of the call: read them now.
      files.push({ paths: readFileSync(args[args.indexOf("--paths-file") + 1], "utf8"), message: readFileSync(args[args.indexOf("--message-file") + 1], "utf8") });
    }
    return respond(args);
  });
  setRunnerTestHooks({ branch: async () => "jobs/2026-10-25-local" });
  Object.assign(process.env, { JF_ROOT: r.cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: String(PORT), JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: r.cfg.pairTokenFile, JF_LOCAL_REPO: r.cfg.repo });
});

afterEach(() => {
  cancelRun();
  resetRunnerForTests();
  resetGitStatusCache();
  setJfRunner(null);
  vi.unstubAllGlobals();
  delete process.env.JF_CLAUDE_BIN;
  process.env.PATH = ORIGINAL_PATH;
});

describe("GET /api/git/status", () => {
  it("needs the ui credentials: a bare 403 for no cookie and for a wrong host, and jf is not called", async () => {
    expect((await handleGitStatus(new Request(`${BASE}/api/git/status`, { headers: { host: `127.0.0.1:${PORT}` } }), r.cfg)).status).toBe(403);
    expect((await handleGitStatus(get({ host: "evil.example:4827" }), r.cfg)).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("returns the branch, counts and file names, from `jf git status --json` only", async () => {
    const res = await handleGitStatus(get(), r.cfg);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(await json(res)).toEqual({ ok: true, status: STATUS });
    expect(calls).toEqual([["git", "status", "--json"]]);
  });

  it("rebuilds the answer from the known keys: an extra key from jf (a diff, text) never reaches the page", async () => {
    respond = () => ok(JSON.stringify({ ...STATUS, diff: SECRET, changed: STATUS.changed.map((row) => ({ ...row, content: SECRET })) }));
    const text = JSON.stringify(await json(await handleGitStatus(get(), r.cfg)));
    expect(text).not.toContain(SECRET);
    expect(text).toContain("fields.yaml");
  });

  it("caches a success for 20 seconds and asks again after that", async () => {
    let clock = 1_000;
    expect((await loadGitStatus(true, () => clock)).ok).toBe(true);
    clock += STATUS_TTL_MS - 1;
    await loadGitStatus(false, () => clock);
    expect(calls).toHaveLength(1);
    clock += 2;
    await loadGitStatus(false, () => clock);
    expect(calls).toHaveLength(2);
  });

  it("answers 502 with fixed words, never stderr, when jf fails or prints something else", async () => {
    respond = () => ({ code: 2, stdout: "", stderr: `Traceback ${SECRET}` });
    const failed = await handleGitStatus(get(), r.cfg);
    expect(failed.status).toBe(502);
    expect(JSON.stringify(await json(failed))).not.toContain("Traceback");
    resetGitStatusCache();
    respond = () => ok(`not json ${SECRET}`);
    const odd = await handleGitStatus(get(), r.cfg);
    expect(odd.status).toBe(502);
    expect(JSON.stringify(await json(odd))).not.toContain(SECRET);
  });

  it("relays jf's own fixed git sentence (masked), and nothing else from a failure", async () => {
    respond = () => ({ code: 2, stdout: "", stderr: "error: git status failed (exit 128)\nsecond line\n" });
    const body = await json(await handleGitStatus(get(), r.cfg));
    expect(body.error).toBe("git status failed (exit 128)");
  });
});

describe("POST /api/git/commit: gate", () => {
  it("is a bare 403 without credentials, with a cookie but no CSRF, a wrong host and a foreign origin; jf is not called", async () => {
    const noCsrf = { ...creds() } as Record<string, string>;
    delete noCsrf["x-jf-csrf"];
    const bare = new Request(`${BASE}/api/git/commit`, { method: "POST", body: JSON.stringify(COMMIT_BODY), headers: { host: `127.0.0.1:${PORT}` } });
    expect((await handleGitCommit(bare, r.cfg)).status).toBe(403);
    for (const headers of [noCsrf, { ...creds(), host: "evil.example:4827" }, { ...creds(), origin: "http://evil.example" }, { ...creds(), "x-jf-csrf": "wrong" }]) {
      const res = await handleGitCommit(new Request(`${BASE}/api/git/commit`, { method: "POST", body: JSON.stringify(COMMIT_BODY), headers }), r.cfg);
      expect(res.status).toBe(403);
    }
    expect(calls).toEqual([]);
  });

  it("is 409 while a Claude run is active, and jf git is not called", async () => {
    r.configure({ stdout: resultJson(), sleepMs: 5000 });
    respond = (args) => ok(args[0] === "local-data" ? localData() : args[0] === "validate" ? "0 problem(s)\n" : `${JOB}\n`);
    expect((await handleRun(new Request(`${BASE}/api/run`, { method: "POST", body: JSON.stringify({ kind: "tailor", job: JOB }), headers: creds() }), r.cfg)).status).toBe(202);
    calls = [];
    const res = await handleGitCommit(post(COMMIT_BODY), r.cfg);
    expect(res.status).toBe(409);
    expect((await json(res)).error).toBe(`Claude is working on ${JOB}; wait or cancel.`);
    expect(calls.filter((call) => call[0] === "git")).toEqual([]);
  });

  it("is 400 for a bad body and calls nothing", async () => {
    const bad: unknown[] = [
      "{nope", "[]", "null", {}, { push: false }, { paths: [], push: false }, { paths: "tracker/x", push: false },
      { paths: ["tracker/x"] }, { paths: ["tracker/x"], push: "yes" }, { paths: [5], push: false }, { paths: [""], push: false },
      { paths: ["tracker/a\ntracker/b"], push: false }, { paths: ["tracker/a\0"], push: false }, { paths: ["tracker/x"], push: false, extra: 1 },
      { paths: ["tracker/x"], push: false, message: "two\nlines" }, { paths: ["tracker/x"], push: false, message: 7 },
      { paths: Array.from({ length: 201 }, (_, i) => `tracker/${i}`), push: false }, { paths: ["tracker/x"], push: false, message: "a".repeat(300) },
      { paths: ["tracker/x"], push: false, pad: "a".repeat(200_000) },
    ];
    for (const body of bad) expect((await handleGitCommit(post(body), r.cfg)).status, JSON.stringify(body).slice(0, 80)).toBe(400);
    expect(calls).toEqual([]);
  });
});

describe("POST /api/git/commit: the work", () => {
  it("passes exactly the ticked paths and the message to jf in temp files, and removes them", async () => {
    const res = await handleGitCommit(post(COMMIT_BODY), r.cfg);
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0].slice(0, 2)).toEqual(["git", "commit"]);
    expect(files).toEqual([{ paths: `${COMMIT_BODY.paths.join("\n")}\n`, message: "chore: save the tracker\n" }]);
    const [pathsFile, messageFile] = [calls[0][calls[0].indexOf("--paths-file") + 1], calls[0][calls[0].indexOf("--message-file") + 1]];
    expect(() => readFileSync(pathsFile)).toThrow();
    expect(() => readFileSync(messageFile)).toThrow();
  });

  it("answers exactly ok, sha, pushed and lines: no diff, no content, no extra key", async () => {
    respond = (args) => (args[1] === "commit" ? { code: 0, stdout: "abc1234\n", stderr: SECRET } : ok());
    const body = await json(await handleGitCommit(post(COMMIT_BODY), r.cfg));
    expect(Object.keys(body).sort()).toEqual(["lines", "ok", "pushed", "sha"]);
    expect(body).toMatchObject({ ok: true, sha: "abc1234", pushed: false });
    expect(JSON.stringify(body)).not.toContain(SECRET);
  });

  it("pushes after the commit when asked, with `jf git push` and nothing else", async () => {
    const body = await json(await handleGitCommit(post({ ...COMMIT_BODY, push: true }), r.cfg));
    expect(calls.map((call) => call.slice(0, 2))).toEqual([["git", "commit"], ["git", "push"]]);
    expect(calls[1]).toEqual(["git", "push"]);
    expect(Object.keys(body).sort()).toEqual(["lines", "ok", "pushed", "sha"]);
    expect(body).toMatchObject({ ok: true, sha: "abc1234", pushed: true });
    expect(body.lines).toEqual(["Committed abc1234.", "pushed jobs/2026-10-25-local to origin/jobs/2026-10-25-local"]);
  });

  it("runs no command but `jf git commit` and `jf git push`: no git, no add, no status", async () => {
    await handleGitCommit(post({ ...COMMIT_BODY, push: true }), r.cfg);
    for (const call of calls) expect(call[0]).toBe("git");
    expect(calls.map((call) => call[1])).toEqual(["commit", "push"]);
  });

  it("uses a generated one-line message when none is sent", async () => {
    await handleGitCommit(post({ paths: ["tracker/x"], push: false }), r.cfg);
    expect(files[0].message).toMatch(/^chore: tracker changes from the local manager \(\d{4}-\d{2}-\d{2}\)\n$/);
  });

  it("a refusal from jf (exit 1) is 422 with the masked sentence, and nothing is pushed", async () => {
    respond = (args) => (args[1] === "commit" ? { code: 1, stdout: "", stderr: `refused: Commit will not run on main: ${BRANCH_FIRST}.\n` } : ok());
    const res = await handleGitCommit(post({ ...COMMIT_BODY, push: true }), r.cfg);
    expect(res.status).toBe(422);
    expect((await json(res)).error).toBe(`Commit will not run on main: ${BRANCH_FIRST}.`);
    expect(calls.map((call) => call[1])).toEqual(["commit"]);
  });

  it("masks a long number or token in a refusal", async () => {
    respond = () => ({ code: 1, stdout: "", stderr: "refused: 'tracker/salary-250000-abcdefghijklmnopqrstuvwxyz' has no pending change\n" });
    const error = (await json(await handleGitCommit(post(COMMIT_BODY), r.cfg))).error as string;
    expect(error).not.toContain("250000");
    expect(error).not.toContain("abcdefghijklmnopqrstuvwxyz");
  });

  it("never relays stderr that is not jf's own sentence (a traceback, a hook's text)", async () => {
    for (const result of [{ code: 2, stderr: `error: unexpected OSError: ${SECRET}\n` }, { code: 1, stderr: `Traceback (most recent call last):\n${SECRET}\n` }, { code: 137, stderr: SECRET }]) {
      respond = () => ({ code: result.code, stdout: SECRET, stderr: result.stderr });
      const res = await handleGitCommit(post(COMMIT_BODY), r.cfg);
      expect(res.status).toBe(502);
      expect(JSON.stringify(await json(res))).not.toContain(SECRET);
    }
  });

  it("a commit that worked and a push that was refused answers 422 with the sha, pushed false and the refusal", async () => {
    respond = (args) => (args[1] === "push" ? { code: 1, stdout: "", stderr: `refused: Push will not run on main: ${BRANCH_FIRST}.\n` } : ok("abc1234\n"));
    const res = await handleGitCommit(post({ ...COMMIT_BODY, push: true }), r.cfg);
    expect(res.status).toBe(422);
    expect(await json(res)).toMatchObject({ ok: false, sha: "abc1234", pushed: false, error: `Push will not run on main: ${BRANCH_FIRST}.` });
  });

  it("a git failure on push (exit 2, jf's fixed sentence) is 502 with the sha kept", async () => {
    respond = (args) => (args[1] === "push" ? { code: 2, stdout: "", stderr: "error: git refused the push (rejected, a hook or git error); run git push yourself to see why\n" } : ok("abc1234\n"));
    const res = await handleGitCommit(post({ ...COMMIT_BODY, push: true }), r.cfg);
    expect(res.status).toBe(502);
    expect(await json(res)).toMatchObject({ ok: false, sha: "abc1234", pushed: false });
  });

  it("an odd sha from jf, or a sha followed by other text, is not trusted", async () => {
    respond = () => ok(`abc1234\n${SECRET}\n`);
    const extra = await handleGitCommit(post(COMMIT_BODY), r.cfg);
    expect(extra.status).toBe(502);
    expect(JSON.stringify(await json(extra))).not.toContain(SECRET);
    respond = () => ok("not a sha; ../../etc/passwd\n");
    const res = await handleGitCommit(post(COMMIT_BODY), r.cfg);
    expect(res.status).toBe(502);
    expect(JSON.stringify(await json(res))).not.toContain("passwd");
  });

  it("forgets the cached status after a commit, so the chip is not stale", async () => {
    await handleGitStatus(get(), r.cfg);
    await handleGitStatus(get(), r.cfg);
    expect(calls.filter((call) => call[1] === "status")).toHaveLength(1);
    await handleGitCommit(post(COMMIT_BODY), r.cfg);
    await handleGitStatus(get(), r.cfg);
    expect(calls.filter((call) => call[1] === "status")).toHaveLength(2);
  });

  it("two commits queue: the second starts after the first has finished", async () => {
    let active = 0;
    let overlap = false;
    setJfRunner(async (args) => {
      if (args[1] === "commit") {
        active += 1;
        overlap ||= active > 1;
        await new Promise((resolve) => setTimeout(resolve, 30));
        active -= 1;
      }
      return respond(args);
    });
    const results = await Promise.all([handleGitCommit(post(COMMIT_BODY), r.cfg), handleGitCommit(post(COMMIT_BODY), r.cfg)]);
    expect(results.map((res) => res.status)).toEqual([200, 200]);
    expect(overlap).toBe(false);
  });
});

describe("GET /api/git/counts: what the header chip reads", () => {
  const getCounts = (headers: Record<string, string> = {}) =>
    new Request(`${BASE}/api/git/counts`, { headers: { host: `127.0.0.1:${PORT}`, cookie: `${uiCookieName(PORT)}=${UI_TOKEN}`, ...headers } });

  it("needs the ui credentials", async () => {
    expect((await handleGitCounts(new Request(`${BASE}/api/git/counts`, { headers: { host: `127.0.0.1:${PORT}` } }), r.cfg)).status).toBe(403);
    expect((await handleGitCounts(getCounts({ host: "evil.example:4827" }), r.cfg)).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("answers the branch and three counts, with no file name anywhere in the response", async () => {
    const res = await handleGitCounts(getCounts(), r.cfg);
    expect(res.status).toBe(200);
    const text = JSON.stringify(await json(res));
    expect(JSON.parse(text)).toEqual({ ok: true, counts: { branch: "jobs/2026-10-25-local", ahead: 2, behind: 1, changed: 3 } });
    for (const row of STATUS.changed) expect(text).not.toContain(row.path);
    expect(text).not.toContain("fields.yaml");
    expect(text).not.toContain("tracker/");
  });

  it("shares the status cache: the chip and the page cost one jf call together", async () => {
    await handleGitCounts(getCounts(), r.cfg);
    await handleGitStatus(get(), r.cfg);
    expect(calls).toHaveLength(1);
  });

  it("answers 502 with fixed words when the status is not available", async () => {
    respond = () => ({ code: 2, stdout: "", stderr: `Traceback ${SECRET}` });
    const res = await handleGitCounts(getCounts(), r.cfg);
    expect(res.status).toBe(502);
    expect(JSON.stringify(await json(res))).not.toContain(SECRET);
  });
});

describe("POST /api/git/commit: push alone, caps, message, timeouts", () => {
  it("{paths: [], push: true} runs `jf git push` and nothing else, and answers the same four keys with a null sha", async () => {
    const res = await handleGitCommit(post({ paths: [], push: true }), r.cfg);
    expect(res.status).toBe(200);
    expect(calls).toEqual([["git", "push"]]);
    const body = await json(res);
    expect(Object.keys(body).sort()).toEqual(["lines", "ok", "pushed", "sha"]);
    expect(body).toMatchObject({ ok: true, sha: null, pushed: true });
    expect(body.lines).toEqual(["pushed jobs/2026-10-25-local to origin/jobs/2026-10-25-local"]);
    expect(files).toEqual([]); // no temp files, no message
  });

  it("the push-only request goes through the same gate: 403 without csrf, 409 while a run is active", async () => {
    const noCsrf = { ...creds() } as Record<string, string>;
    delete noCsrf["x-jf-csrf"];
    expect((await handleGitCommit(new Request(`${BASE}/api/git/commit`, { method: "POST", body: JSON.stringify({ paths: [], push: true }), headers: noCsrf }), r.cfg)).status).toBe(403);
    expect(calls).toEqual([]);
    r.configure({ stdout: resultJson(), sleepMs: 5000 });
    respond = (args) => ok(args[0] === "local-data" ? localData() : args[0] === "validate" ? "0 problem(s)\n" : `${JOB}\n`);
    expect((await handleRun(new Request(`${BASE}/api/run`, { method: "POST", body: JSON.stringify({ kind: "tailor", job: JOB }), headers: creds() }), r.cfg)).status).toBe(202);
    calls = [];
    expect((await handleGitCommit(post({ paths: [], push: true }), r.cfg)).status).toBe(409);
    expect(calls.filter((call) => call[0] === "git")).toEqual([]);
  });

  it("an empty list with push false is nothing to do: 400", async () => {
    expect((await handleGitCommit(post({ paths: [], push: false }), r.cfg)).status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("a refused push-only request is 422 with jf's sentence", async () => {
    respond = () => ({ code: 1, stdout: "", stderr: `refused: Push will not run on main: ${BRANCH_FIRST}.\n` });
    const res = await handleGitCommit(post({ paths: [], push: true }), r.cfg);
    expect(res.status).toBe(422);
    expect((await json(res)).error).toBe(`Push will not run on main: ${BRANCH_FIRST}.`);
  });

  it("more than 200 paths is refused with its own words, not the generic path message", async () => {
    const many = Array.from({ length: 201 }, (_, i) => `tracker/${i}.md`);
    const res = await handleGitCommit(post({ paths: many, push: false }), r.cfg);
    expect(res.status).toBe(400);
    expect((await json(res)).error).toBe("at most 200 files at a time");
    const exact = await handleGitCommit(post({ paths: many.slice(0, 200), push: false }), r.cfg);
    expect(exact.status).toBe(200);
  });

  it("trims the message before it goes to jf, and a blank one becomes the generated line", async () => {
    await handleGitCommit(post({ ...COMMIT_BODY, message: "   chore: save the tracker \t " }), r.cfg);
    expect(files[0].message).toBe("chore: save the tracker\n");
    await handleGitCommit(post({ ...COMMIT_BODY, message: "   " }), r.cfg);
    expect(files[1].message).toMatch(/^chore: tracker changes from the local manager \(\d{4}-\d{2}-\d{2}\)\n$/);
  });

  it("takes the message length jf takes: 5 to 120 characters after the trim", async () => {
    for (const message of ["abcd", "  abcd  ", "a".repeat(121), `  ${"a".repeat(121)}`]) {
      const res = await handleGitCommit(post({ ...COMMIT_BODY, message }), r.cfg);
      expect(res.status, message.slice(0, 10)).toBe(400);
      expect((await json(res)).error).toBe("the message must be one line of 5 to 120 characters");
    }
    expect(calls).toEqual([]);
    for (const message of ["abcde", "a".repeat(120), `  ${"a".repeat(120)}  `]) {
      expect((await handleGitCommit(post({ ...COMMIT_BODY, message }), r.cfg)).status).toBe(200);
    }
  });

  it("gives commit and push their own timeouts, above jf's worst case of git calls", async () => {
    await handleGitCommit(post({ ...COMMIT_BODY, push: true }), r.cfg);
    expect(COMMIT_TIMEOUT_MS).toBeGreaterThanOrEqual(120_000);
    expect(PUSH_TIMEOUT_MS).toBeGreaterThanOrEqual(150_000);
    expect(timeouts.commit).toBe(COMMIT_TIMEOUT_MS);
    expect(timeouts.push).toBe(PUSH_TIMEOUT_MS);
  });
});
