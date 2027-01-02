import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetEnumsCache } from "./actions";
import { getData, resetDataCache } from "./data";
import { loadGitStatus, resetGitStatusCache } from "./git-route";
import { handleBind, handleExtFile, handleFillPlan, handleJobs, handlePing, handlePreflight, handleRecord, handleValue } from "./ext";
import { EXTENSION_ID } from "./extension-id";
import { setJfRunner, type JfResult } from "./jf";
import { resetLinkLiveCache } from "./link-live";
import { AVAILABILITY_TTL_MS, resetRunnerForTests, setRunnerTestHooks } from "./runner";
import { FAKE_EXT_ID, PAIR_TOKEN, PORT, UI_TOKEN, testConfig } from "./test-support";

const TAILORED = "2026-10-12-acme-ai-vp-engineering";
const UNTAILORED = "2026-10-14-northwind-head-of-engineering";
const NOCOVER = "2026-10-15-globex-cto"; // everything but the cover .txt
const UNTAILORED_NO_LINK = "2026-10-16-initech-cto"; // no apply_url yet
const BASE = `http://127.0.0.1:${PORT}`;
const EXT_ORIGIN = `chrome-extension://${EXTENSION_ID}`;
const ENUMS = { statuses: ["found", "pursue", "applied"], channels: ["email", "ats-form"], apply_methods: ["ats", "email"] };
const ok = (stdout = "", stderr = ""): JfResult => ({ code: 0, stdout, stderr });
const code = (c: number, stdout = "", stderr = ""): JfResult => ({ code: c, stdout, stderr });
const SECRET_STDERR = "Traceback: bank line 'salary: 100000' could not be parsed";

function job(id: string, over: Record<string, unknown> = {}) {
  return {
    id, company: "Acme", title: "VP Engineering", status: "tailored", score: 82, score_band: "high", found: "2026-10-01", applied_on: null,
    next_action: "apply", next_action_due: "2026-10-30", location: "Remote", remote: "yes", apply_method: null,
    apply_url: "https://boards.greenhouse.io/acme/jobs/1", ats: "greenhouse", comp_posted: "$200k", urls: ["https://www.linkedin.com/jobs/view/1"],
    contacts: [], score_reasons: ["secret score reason"], messages: [{ file: "m.md", body: "SECRET MESSAGE BODY", subject: "s", channel: "email", direction: "in", date: null, counterpart: null }],
    materials: ["resume.pdf", "cover.txt"], record_missing: [], record_missing_no_cover: [], fields: [{ label: "Salary", value: "SECRET FIELD VALUE" }], ...over,
  };
}
const LOCAL_DATA = {
  generated_at: "2026-10-21T00:00:00Z", enums: ENUMS, contacts: [], bank: [], candidates: [], ignored: [],
  jobs: [job(TAILORED), job(UNTAILORED, { company: "Northwind", status: "scored", record_missing: ["resume PDF (Jordan-Example-Resume-*.pdf)", "cover.txt"], record_missing_no_cover: ["resume PDF (Jordan-Example-Resume-*.pdf)"] }),
    job(NOCOVER, { company: "Globex", status: "tailored", record_missing: ["exactly one *-Cover-Letter-*.txt required (found 0)"], record_missing_no_cover: [] }),
    job(UNTAILORED_NO_LINK, { company: "Initech", status: "pursue", apply_url: null }),
  ],
};

type Call = { args: readonly string[]; stdin?: string; via?: string };

describe("extension API handlers", () => {
  let cfg: ReturnType<typeof testConfig>;
  let calls: Call[];
  let consoleSpies: ReturnType<typeof vi.spyOn>[];

  beforeEach(() => {
    cfg = testConfig();
    for (const id of [TAILORED, UNTAILORED, NOCOVER, UNTAILORED_NO_LINK]) {
      mkdirSync(path.join(cfg.root, "tracker", "jobs", id), { recursive: true });
      writeFileSync(path.join(cfg.root, "tracker", "jobs", id, "job.md"), "---\n---\n");
    }
    writeFileSync(path.join(cfg.root, "tracker", "jobs", TAILORED, "resume.pdf"), "%PDF-fake");
    Object.assign(process.env, {
      JF_ROOT: cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: String(PORT), JF_LOCAL_UI_TOKEN: UI_TOKEN,
      JF_LOCAL_PAIR_TOKEN_FILE: cfg.pairTokenFile, JF_LOCAL_REPO: cfg.root,
    });
    resetEnumsCache();
    resetDataCache();
    calls = [];
    consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
  });
  afterEach(() => {
    setJfRunner(null);
    resetEnumsCache();
    resetDataCache();
    delete process.env.JF_LOCAL_TEST_EXTENSION_ID; // only set by the seam tests below
    vi.restoreAllMocks();
  });

  /** A fake `jf`; `over` maps a first arg (or `bank show`, `apply-record`, `fill-plan`) to a result or a function. */
  function runner(over: Record<string, JfResult | ((c: Call) => JfResult)> = {}) {
    setJfRunner(async (args, opts) => {
      const call = { args, stdin: opts?.stdin, via: opts?.via };
      calls.push(call);
      const key = args[0] === "bank" ? `bank ${args[1]}` : args[0];
      const hit = over[key];
      if (hit) return typeof hit === "function" ? hit(call) : hit;
      if (key === "local-data") return ok(JSON.stringify(LOCAL_DATA));
      if (key === "validate") return ok("0 problem(s)\n");
      return ok(`${TAILORED}\n`);
    });
  }
  const jfCalls = (name: string) => calls.filter((c) => c.args[0] === name);

  function ext(urlPath: string, init: { method?: string; body?: unknown; headers?: Record<string, string>; raw?: boolean } = {}): Request {
    const method = init.method ?? (init.body === undefined ? "GET" : "POST");
    const headers: Record<string, string> = { host: `127.0.0.1:${PORT}`, origin: EXT_ORIGIN, "x-jf-pair-token": PAIR_TOKEN, ...init.headers };
    if (init.body !== undefined) headers["content-type"] ??= "application/json";
    const body = init.body === undefined ? undefined : init.raw ? (init.body as string) : JSON.stringify(init.body);
    return new Request(`${BASE}${urlPath}`, { method, headers, body });
  }

  describe("auth and CORS", () => {
    it("ping requires pair token", async () => {
      runner();
      expect((await handlePing(ext("/api/ext/ping", { headers: { "x-jf-pair-token": "wrong-wrong-wrong-wrong-wrong-wrong" } }), cfg)).status).toBe(403);
      const missing = new Request(`${BASE}/api/ext/ping`, { headers: { host: `127.0.0.1:${PORT}`, origin: EXT_ORIGIN } });
      expect((await handlePing(missing, cfg)).status).toBe(403);
      const res = await handlePing(ext("/api/ext/ping"), cfg);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, version: 1 });
    });

    it("ping, jobs and file also answer a POST (Chrome always sends Origin on a POST), with the same gates as a GET", async () => {
      runner();
      const noOrigin = (urlPath: string) => new Request(`${BASE}${urlPath}`, { method: "POST", headers: { host: `127.0.0.1:${PORT}`, "x-jf-pair-token": PAIR_TOKEN } });
      for (const [handler, urlPath] of [[handlePing, "/api/ext/ping"], [handleJobs, "/api/ext/jobs"], [handleExtFile, "/api/ext/file?job=x&name=y"]] as const) {
        expect((await handler(noOrigin(urlPath), cfg)).status, `${urlPath} POST without Origin`).toBe(403);
        expect((await handler(ext(urlPath, { method: "POST", headers: { origin: "https://evil.example" } }), cfg)).status).toBe(403);
        expect((await handler(ext(urlPath, { method: "POST", headers: { "x-jf-pair-token": "wrong-wrong-wrong-wrong-wrong-wrong" } }), cfg)).status).toBe(403);
      }
      const ping = await handlePing(ext("/api/ext/ping", { method: "POST" }), cfg);
      expect(ping.status).toBe(200);
      expect(ping.headers.get("access-control-allow-origin")).toBe(EXT_ORIGIN);
      const jobs = await handleJobs(ext("/api/ext/jobs", { method: "POST" }), cfg);
      expect(jobs.status).toBe(200);
      expect(((await jobs.json()) as { jobs: unknown[] }).jobs.length).toBeGreaterThan(0);
      const file = await handleExtFile(ext(`/api/ext/file?job=${TAILORED}&name=resume.pdf`, { method: "POST" }), cfg);
      expect(file.status).toBe(200);
    });

    it("a GET without the extension Origin stays a 403 (the Origin gate is deliberate)", async () => {
      runner();
      for (const [handler, urlPath] of [[handlePing, "/api/ext/ping"], [handleJobs, "/api/ext/jobs"], [handleExtFile, `/api/ext/file?job=${TAILORED}&name=resume.pdf`]] as const) {
        const bare = new Request(`${BASE}${urlPath}`, { headers: { host: `127.0.0.1:${PORT}`, "x-jf-pair-token": PAIR_TOKEN } });
        expect((await handler(bare, cfg)).status).toBe(403);
      }
    });

    it("ping from a web origin is 403 and carries no allow-origin header", async () => {
      const res = await handlePing(ext("/api/ext/ping", { headers: { origin: "https://evil.example" } }), cfg);
      expect(res.status).toBe(403);
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
    });

    it("a wrong pair token from the extension origin is 403 but readable by the extension", async () => {
      const res = await handlePing(ext("/api/ext/ping", { headers: { "x-jf-pair-token": "wrong-wrong-wrong-wrong-wrong-wrong" } }), cfg);
      expect(res.status).toBe(403);
      expect(res.headers.get("access-control-allow-origin")).toBe(EXT_ORIGIN);
    });

    it("a rebinding Host is a bare 403 with no CORS headers", async () => {
      const res = await handlePing(ext("/api/ext/ping", { headers: { host: "evil.example" } }), cfg);
      expect(res.status).toBe(403);
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
    });

    it("real responses carry CORS for the extension origin, Vary, no-store and the security headers", async () => {
      runner();
      const res = await handlePing(ext("/api/ext/ping"), cfg);
      expect(res.headers.get("access-control-allow-origin")).toBe(EXT_ORIGIN);
      expect(res.headers.get("vary")).toBe("Origin");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("x-frame-options")).toBe("DENY");
    });

    it("has no test seam: the pinned extension id is the only trusted origin, whatever the environment says", async () => {
      runner();
      process.env.JF_LOCAL_TEST_EXTENSION_ID = FAKE_EXT_ID; // the old override, now inert
      const stand = `chrome-extension://${FAKE_EXT_ID}`;
      expect((await handlePing(ext("/api/ext/ping", { headers: { origin: stand } }), cfg)).status).toBe(403);
      const res = await handlePing(ext("/api/ext/ping"), cfg);
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe(EXT_ORIGIN);
    });

    it("options preflight allows only the extension origin", async () => {
      const preflight = (headers: Record<string, string>) =>
        handlePreflight(new Request(`${BASE}/api/ext/ping`, { method: "OPTIONS", headers: { host: `127.0.0.1:${PORT}`, "access-control-request-method": "POST", ...headers } }), cfg);
      const good = await preflight({ origin: EXT_ORIGIN });
      expect(good.status).toBe(204);
      expect(good.headers.get("access-control-allow-origin")).toBe(EXT_ORIGIN);
      expect(good.headers.get("access-control-allow-headers")).toContain("x-jf-pair-token");
      expect(good.headers.get("vary")).toBe("Origin");
      const web = await preflight({ origin: "https://evil.example" });
      expect(web.status).toBe(403);
      expect(web.headers.get("access-control-allow-origin")).toBeNull();
      expect((await preflight({})).status).toBe(403);
      expect((await preflight({ origin: EXT_ORIGIN, host: "evil.example" })).status).toBe(403);
    });

    it("options preflight ignores the old test seam environment variable", async () => {
      process.env.JF_LOCAL_TEST_EXTENSION_ID = FAKE_EXT_ID;
      const preflight = (origin: string) =>
        handlePreflight(new Request(`${BASE}/api/ext/ping`, { method: "OPTIONS", headers: { host: `127.0.0.1:${PORT}`, origin, "access-control-request-method": "POST" } }), cfg);
      expect((await preflight(`chrome-extension://${FAKE_EXT_ID}`)).status).toBe(403);
      expect((await preflight("chrome-extension://unset")).status).toBe(403);
      expect((await preflight(EXT_ORIGIN)).status).toBe(204);
    });
  });

  describe("jobs", () => {
    it("jobs omits messages and score reasons", async () => {
      runner();
      const res = await handleJobs(ext("/api/ext/jobs"), cfg);
      expect(res.status).toBe(200);
      const text = await res.text();
      for (const secret of ["SECRET MESSAGE BODY", "secret score reason", "SECRET FIELD VALUE", "$200k"]) expect(text).not.toContain(secret);
      const body = JSON.parse(text) as { jobs: Record<string, unknown>[] };
      expect(body.jobs).toHaveLength(4);
      expect(Object.keys(body.jobs[0]).sort()).toEqual(["apply_url", "ats", "company", "contacts", "id", "link_live", "link_live_reason", "materials", "record_missing", "record_missing_no_cover", "status", "title", "urls"]);
      expect(body.jobs[1].record_missing).toEqual(LOCAL_DATA.jobs[1].record_missing);
    });

    it("jobs names the known people at a tailored job's company, and nothing else about them", async () => {
      const person = (name: string, company: string | null) => ({ slug: "s", name, kind: "referrer", company, channel: "email", email: "person@example.test", linkedin_url: "https://www.linkedin.com/in/x", jobs: null, last_touch: null, next_action: "PRIVATE NEXT STEP", next_action_due: null });
      const contacts = [person("Dana Reyes", "Acme, Inc."), person("Sam Ito", "Acmeology"), person("Lee Park", "Northwind"), person("No Company", null)];
      runner({ "local-data": { code: 0, stdout: JSON.stringify({ ...LOCAL_DATA, contacts }), stderr: "" } });
      const text = await (await handleJobs(ext("/api/ext/jobs"), cfg)).text();
      const { jobs } = JSON.parse(text) as { jobs: { contacts: string[] }[] };
      expect(jobs.map((j) => j.contacts)).toEqual([["Dana Reyes"], [], [], []]); // Northwind is not tailored: nobody asked to apply there
      for (const secret of ["person@example.test", "linkedin.com/in", "PRIVATE NEXT STEP"]) expect(text).not.toContain(secret);
    });

    it("jobs carries the runner state read-only, with no trigger and no secret", async () => {
      runner();
      const body = (await (await handleJobs(ext("/api/ext/jobs"), cfg)).json()) as { run: Record<string, unknown> };
      expect(Object.keys(body.run).sort()).toEqual(["available", "job", "kind", "mode", "state", "unavailable_reason", "via"]);
      expect(body.run).toMatchObject({ state: "idle", kind: null, job: null, available: false });
      expect(String(body.run.unavailable_reason)).toContain("Claude");
    });

    it("jobs keeps the runner availability for 10 s (each look runs ps, git and file checks), then looks again", async () => {
      runner();
      resetRunnerForTests();
      const bin = path.join(cfg.root, "claude");
      writeFileSync(bin, "#!/bin/sh\n", { mode: 0o755 });
      process.env.JF_CLAUDE_BIN = bin;
      let clock = 5_000_000;
      setRunnerTestHooks({ clock: () => clock });
      try {
        const reason = async () => ((await (await handleJobs(ext("/api/ext/jobs"), cfg)).json()) as { run: { unavailable_reason: string } }).run.unavailable_reason;
        expect(await reason()).toContain("jf-tailor-headless.md"); // the workspace has no command file yet
        mkdirSync(path.join(cfg.root, ".claude", "commands"), { recursive: true });
        writeFileSync(path.join(cfg.root, ".claude", "commands", "jf-tailor-headless.md"), "x");
        expect(await reason()).toContain("jf-tailor-headless.md"); // kept: a fresh look would now fail on the next check
        clock += AVAILABILITY_TTL_MS - 1;
        expect(await reason()).toContain("jf-tailor-headless.md");
        clock += 1;
        expect(await reason()).toContain("Safety settings"); // looked again
      } finally {
        delete process.env.JF_CLAUDE_BIN;
        resetRunnerForTests();
      }
    });

    it("jobs reports link_live for a tailored job with a link, from two HEAD checks, and never the token", async () => {
      const token = "tok-0123456789abcdefghijklmnopqrstuv";
      const withLink = { ...LOCAL_DATA, site_url: "https://site.example", jobs: [job(TAILORED, { link_token: token }), job(UNTAILORED, { status: "scored", link_token: token })] };
      runner({ "local-data": ok(JSON.stringify(withLink)) });
      const fetchMock = vi.fn(async (url: string, _init?: unknown) => ({ status: 200, headers: { get: () => (url.includes("resume.pdf") ? "application/pdf" : "text/html") } }));
      vi.stubGlobal("fetch", fetchMock);
      resetLinkLiveCache();
      const text = await (await handleJobs(ext("/api/ext/jobs"), cfg)).text();
      const body = JSON.parse(text) as { jobs: { id: string; link_live: boolean | null; link_live_reason: string | null }[] };
      expect(body.jobs[0]).toMatchObject({ id: TAILORED, link_live: true, link_live_reason: "live" });
      expect(body.jobs[1]).toMatchObject({ id: UNTAILORED, link_live: null, link_live_reason: null }); // only tailored jobs are checked
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(text).not.toContain(token);
      vi.unstubAllGlobals();
    });

    it("jobs carries site_on (true unless the bundle says false); with the site off a leftover link is not checked and link_live stays null", async () => {
      const token = "tok-0123456789abcdefghijklmnopqrstuv";
      const off = { ...LOCAL_DATA, site_url: null, site_on: false, jobs: [job(TAILORED, { link_token: token })] };
      runner({ "local-data": ok(JSON.stringify(off)) });
      const fetchMock = vi.fn(async () => ({ status: 200, headers: { get: () => "text/html" } }));
      vi.stubGlobal("fetch", fetchMock);
      resetLinkLiveCache();
      const text = await (await handleJobs(ext("/api/ext/jobs"), cfg)).text();
      const body = JSON.parse(text) as { site_on: boolean; jobs: { link_live: boolean | null; link_live_reason: string | null }[] };
      expect(body.site_on).toBe(false);
      expect(body.jobs[0]).toMatchObject({ link_live: null, link_live_reason: null });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(text).not.toContain(token);
      vi.unstubAllGlobals();
      resetDataCache();
      runner();
      expect(((await (await handleJobs(ext("/api/ext/jobs"), cfg)).json()) as { site_on: boolean }).site_on).toBe(true); // a bundle with no site_on reads as on
    });

    it("jobs is 403 without the pair token and never reads the tracker", async () => {
      runner();
      const res = await handleJobs(ext("/api/ext/jobs", { headers: { "x-jf-pair-token": "nope-nope-nope-nope-nope-nope-nope" } }), cfg);
      expect(res.status).toBe(403);
      expect(calls).toHaveLength(0);
    });

    it("jobs answers 502 with a fixed message when jf local-data fails", async () => {
      runner({ "local-data": code(2, "", SECRET_STDERR) });
      const res = await handleJobs(ext("/api/ext/jobs"), cfg);
      expect(res.status).toBe(502);
      expect(await res.text()).not.toContain("100000");
    });
  });

  describe("bind", () => {
    it("bind rejects non-http url", async () => {
      runner();
      for (const url of ["javascript:alert(1)", "file:///etc/passwd", "ftp://x.example/a", "not a url"]) {
        const res = await handleBind(ext("/api/ext/bind", { body: { job: TAILORED, url } }), cfg);
        expect(res.status).toBe(400);
      }
      expect(jfCalls("update")).toHaveLength(0);
    });

    it("bind writes apply_url through the action allowlist", async () => {
      runner();
      const res = await handleBind(ext("/api/ext/bind", { body: { job: TAILORED, url: "https://boards.greenhouse.io/acme/jobs/1" } }), cfg);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ok: true, validate: 0 });
      expect(jfCalls("update")[0].args).toEqual(["update", TAILORED, "--field", "apply_url=https://boards.greenhouse.io/acme/jobs/1"]);
    });

    it("bind carries the source the panel sends and refuses any other word", async () => {
      runner();
      const body = { job: UNTAILORED_NO_LINK, url: "https://boards.greenhouse.io/acme/jobs/1" };
      const res = await handleBind(ext("/api/ext/bind", { body: { ...body, source: "extension" } }), cfg);
      expect(res.status).toBe(200);
      expect(jfCalls("update")[0].args).toEqual(["update", UNTAILORED_NO_LINK, "--field", `apply_url=${body.url}`, "--field", "apply_url_source=extension"]);
      for (const source of ["owner", "search", "posting", "", 5]) {
        expect((await handleBind(ext("/api/ext/bind", { body: { ...body, source } }), cfg)).status).toBe(400);
      }
      expect(jfCalls("update")).toHaveLength(1);
    });

    it("an extension bind never replaces a link the job already has: it answers ok, saved false, and runs no write", async () => {
      runner();
      const body = { job: TAILORED, url: "https://boards.greenhouse.io/acme/jobs/other", source: "extension" }; // TAILORED holds an apply_url
      const res = await handleBind(ext("/api/ext/bind", { body }), cfg);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, saved: false, reason: "already-set" });
      expect(jfCalls("update")).toHaveLength(0);
      expect(jfCalls("validate")).toHaveLength(0);
    });

    it("of two concurrent extension binds of a job only the one that reaches the write queue first is saved (the check reads the tracker as it is when the write's turn comes)", async () => {
      let stored: string | null = null;
      const data = () => ({ ...LOCAL_DATA, jobs: LOCAL_DATA.jobs.map((j) => (j.id === UNTAILORED_NO_LINK ? { ...j, apply_url: stored } : j)) });
      runner({
        "local-data": () => ok(JSON.stringify(data())),
        update: (c) => { stored = c.args.find((a) => a.startsWith("apply_url="))!.slice("apply_url=".length); resetDataCache(); return ok("updated\n"); },
      });
      const urls = ["https://boards.greenhouse.io/acme/jobs/1", "https://boards.greenhouse.io/acme/jobs/2"];
      const send = (url: string) => handleBind(ext("/api/ext/bind", { body: { job: UNTAILORED_NO_LINK, url, source: "extension" } }), cfg);
      // Which request enters the queue first is not ours to choose: each one awaits its own body read before it queues, and under load that order flips.
      const bodies = await Promise.all((await Promise.all(urls.map(send))).map((res) => res.json() as Promise<Record<string, unknown>>));
      const winner = bodies.findIndex((b) => b.saved !== false);
      expect(winner).not.toBe(-1);
      expect(bodies[winner]).toMatchObject({ ok: true, validate: 0 });
      expect(bodies[1 - winner]).toEqual({ ok: true, saved: false, reason: "already-set" });
      expect(jfCalls("update")).toHaveLength(1);
      expect(stored).toBe(urls[winner]);
    });

    it("an extension bind after a link the owner or the search set does not overwrite it, while an owner bind (no source) still does", async () => {
      runner();
      for (const apply_url_source of ["owner", "search", "posting"]) {
        resetDataCache();
        runner({ "local-data": () => ok(JSON.stringify({ ...LOCAL_DATA, jobs: [job(UNTAILORED_NO_LINK, { apply_url: "https://careers.acme.example/apply/1", apply_url_source })] })) });
        const res = await handleBind(ext("/api/ext/bind", { body: { job: UNTAILORED_NO_LINK, url: "https://boards.greenhouse.io/acme/jobs/9", source: "extension" } }), cfg);
        expect(await res.json()).toEqual({ ok: true, saved: false, reason: "already-set" });
      }
      expect(jfCalls("update")).toHaveLength(0);
      const owner = await handleBind(ext("/api/ext/bind", { body: { job: UNTAILORED_NO_LINK, url: "https://boards.greenhouse.io/acme/jobs/9" } }), cfg);
      expect(await owner.json()).toMatchObject({ ok: true, validate: 0 });
      expect(jfCalls("update")).toHaveLength(1);
    });

    it("the ext routes run jf as the browser panel, never as the manager", async () => {
      runner();
      await handleBind(ext("/api/ext/bind", { body: { job: TAILORED, url: "https://boards.greenhouse.io/acme/jobs/1" } }), cfg);
      expect(jfCalls("update").map((c) => c.via)).toEqual(["panel"]);
    });

    it("bind refuses a job whose folder does not exist exactly, and an unknown job", async () => {
      runner();
      expect((await handleBind(ext("/api/ext/bind", { body: { job: "2026-10-12-acme", url: "https://a.example/x" } }), cfg)).status).toBe(404);
      expect((await handleBind(ext("/api/ext/bind", { body: { job: "bad ref", url: "https://a.example/x" } }), cfg)).status).toBe(400);
      expect(jfCalls("update")).toHaveLength(0);
    });

    it("bind maps a failed jf write to 502 without raw stderr", async () => {
      runner({ update: code(2, "", SECRET_STDERR) });
      const res = await handleBind(ext("/api/ext/bind", { body: { job: TAILORED, url: "https://a.example/x" } }), cfg);
      expect(res.status).toBe(502);
      expect(await res.text()).not.toContain("100000");
    });

    it("bind needs a JSON content type and a pair token", async () => {
      runner();
      expect((await handleBind(ext("/api/ext/bind", { body: "x", raw: true, headers: { "content-type": "text/plain" } }), cfg)).status).toBe(415);
      expect((await handleBind(ext("/api/ext/bind", { body: {}, headers: { "x-jf-pair-token": "x" } }), cfg)).status).toBe(403);
    });
  });

  describe("fillplan", () => {
    const field = (id: string, label: string, widget = "text") => ({ id, label, widget, options: null });
    const plan = (over: Record<string, unknown> = {}) => ({ job: TAILORED, ats: "greenhouse", fields: [field("a", "First name")], ...over });
    const planItem = (id: string, action: string, over: Record<string, unknown> = {}) => ({
      id, label: "x", widget: "text", action, key: null, value: null, chosen_option: null, option_texts: null, reason: "", ...over,
    });

    it("fillplan keeps option_texts on a fill item only: strings, at most 10, each cut to 300 characters", async () => {
      const long = "y".repeat(400);
      const texts = ["1 - United States", 7, long, ...Array.from({ length: 12 }, (_, i) => `t${i}`)];
      runner({
        "fill-plan": ok(JSON.stringify([
          planItem("a", "fill", { widget: "react-select", value: "United States", key: "work-country", option_texts: texts }),
          planItem("b", "copy", { widget: "react-select", key: "k", option_texts: ["BANK-OPTION"] }),
          planItem("c", "fill", { value: "Jordan", key: "first-name", option_texts: "not a list" }),
        ])),
      });
      const fields = [field("a", "x", "react-select"), field("b", "y", "react-select"), field("c", "z")];
      const res = await handleFillPlan(ext("/api/ext/fillplan", { body: plan({ fields }) }), cfg);
      const text = await res.text();
      expect(text).not.toContain("BANK-OPTION");
      const items = JSON.parse(text) as { option_texts: string[] | null }[];
      expect(items[0].option_texts).toEqual(["1 - United States", "y".repeat(300), ...Array.from({ length: 8 }, (_, i) => `t${i}`)]);
      expect(items[1].option_texts).toBeNull();
      expect(items[2].option_texts).toBeNull();
    });

    it("fillplan caps fields and label length", async () => {
      runner();
      const many = Array.from({ length: 1001 }, (_, i) => field(`f${i}`, "x"));
      expect((await handleFillPlan(ext("/api/ext/fillplan", { body: plan({ fields: many }) }), cfg)).status).toBe(400);
      expect((await handleFillPlan(ext("/api/ext/fillplan", { body: plan({ fields: [field("a", "x".repeat(501))] }) }), cfg)).status).toBe(400);
      expect(jfCalls("fill-plan")).toHaveLength(0);
    });

    it("fillplan returns the jf fill-plan array", async () => {
      const items = [planItem("a", "fill", { key: "first-name", value: "Jordan", label: "First name" })];
      let sent = "";
      runner({
        "fill-plan": (c) => {
          const file = c.args[c.args.indexOf("--fields") + 1];
          sent = readFileSync(file, "utf8");
          expect(statSync(file).mode & 0o777).toBe(0o600);
          return ok(JSON.stringify(items));
        },
      });
      const res = await handleFillPlan(ext("/api/ext/fillplan", { body: plan() }), cfg);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(items);
      expect(JSON.parse(sent)).toEqual([field("a", "First name")]);
      const args = jfCalls("fill-plan")[0].args;
      expect(args.slice(0, 1)).toEqual(["fill-plan"]);
      expect(args).toContain("--ats=greenhouse");
      expect(existsSync(args[args.indexOf("--fields") + 1])).toBe(false); // temp file removed
    });

    it("fillplan falls back to the job's ats when the request has none", async () => {
      runner({ "fill-plan": ok("[]") });
      await handleFillPlan(ext("/api/ext/fillplan", { body: { job: TAILORED, fields: [] } }), cfg);
      expect(jfCalls("fill-plan")[0].args).toContain("--ats=greenhouse");
    });

    it("fillplan never returns a bank value for copy, suggest or manual items", async () => {
      const leaky = ["copy", "suggest", "manual"].map((action, i) =>
        planItem(`f${i}`, action, { value: "BANK-VALUE-100000", chosen_option: "BANK-OPTION", key: "k", reason: "r" }));
      runner({ "fill-plan": ok(JSON.stringify(leaky)) });
      const fields = leaky.map((item) => field(item.id, "x"));
      const res = await handleFillPlan(ext("/api/ext/fillplan", { body: plan({ fields }) }), cfg);
      const text = await res.text();
      expect(text).not.toContain("BANK-VALUE");
      expect(text).not.toContain("BANK-OPTION");
      const items = JSON.parse(text) as { value: unknown; chosen_option: unknown; action: string }[];
      expect(items.map((i) => i.action)).toEqual(["copy", "suggest", "manual"]);
      for (const item of items) expect([item.value, item.chosen_option]).toEqual([null, null]);
    });

    it("fillplan keeps the value of fill items only", async () => {
      runner({ "fill-plan": ok(JSON.stringify([planItem("a", "fill", { value: "Jordan", chosen_option: "Jordan", key: "first-name" })])) });
      const body = (await (await handleFillPlan(ext("/api/ext/fillplan", { body: plan() }), cfg)).json()) as { value: string }[];
      expect(body[0].value).toBe("Jordan");
    });

    it("fillplan drops keys jf did not promise and rejects a malformed plan", async () => {
      runner({ "fill-plan": ok(JSON.stringify([{ ...planItem("a", "manual"), extra: "BANK-LEAK" }])) });
      expect(await (await handleFillPlan(ext("/api/ext/fillplan", { body: plan() }), cfg)).text()).not.toContain("BANK-LEAK");
      runner({ "fill-plan": ok("not json") });
      const bad = await handleFillPlan(ext("/api/ext/fillplan", { body: plan() }), cfg);
      expect(bad.status).toBe(502);
      runner({ "fill-plan": ok(JSON.stringify([planItem("a", "explode")])) });
      expect((await handleFillPlan(ext("/api/ext/fillplan", { body: plan() }), cfg)).status).toBe(502);
    });

    it("fillplan gives a fixed message when jf fails, with no stderr text", async () => {
      runner({ "fill-plan": code(2, "", SECRET_STDERR) });
      const res = await handleFillPlan(ext("/api/ext/fillplan", { body: plan() }), cfg);
      expect(res.status).toBe(502);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({ error: "answer bank unavailable" });
      expect(text).not.toContain("100000");
      expect(text).not.toContain("Traceback");
    });

    it("fillplan removes its temp file even when jf fails", async () => {
      let file = "";
      runner({ "fill-plan": (c) => ((file = c.args[c.args.indexOf("--fields") + 1]), code(2)) });
      await handleFillPlan(ext("/api/ext/fillplan", { body: plan() }), cfg);
      expect(file).not.toBe("");
      expect(existsSync(file)).toBe(false);
    });
  });

  describe("value", () => {
    const entry = (value: unknown) => JSON.stringify({ key: "first-name", question: "q", labels: [], value, policy: "fill", comp: false });

    it("value returns the bank value for a known key", async () => {
      runner({ "bank show": ok(entry("Jordan")) });
      const res = await handleValue(ext("/api/ext/value", { body: { key: "first-name" } }), cfg);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ value: "Jordan" });
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("access-control-allow-origin")).toBe(EXT_ORIGIN);
    });

    it("value answers 404 with no value when jf prints the entry as comp with no value (a laundered figure)", async () => {
      runner({ "bank show": ok(JSON.stringify({ key: "first-name", comp: true, value: null })) });
      const res = await handleValue(ext("/api/ext/value", { body: { key: "first-name" } }), cfg);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "no value stored" });
    });

    it("value rejects keys with slashes or uppercase", async () => {
      runner({ "bank show": ok(entry("x")) });
      for (const key of ["a/b", "../x", "Upper", "a b", "", "x".repeat(81), 5, null]) {
        const res = await handleValue(ext("/api/ext/value", { body: { key } }), cfg);
        expect(res.status).toBe(400);
      }
      expect(calls.filter((c) => c.args[0] === "bank")).toHaveLength(0);
    });

    it("value 404s for an unknown key", async () => {
      runner({ "bank show": code(1, "", "no bank entry with key 'nope'") });
      const res = await handleValue(ext("/api/ext/value", { body: { key: "nope" } }), cfg);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "unknown key" });
    });

    it("value never invokes bank show without --key", async () => {
      runner({ "bank show": ok(entry("x")) });
      await handleValue(ext("/api/ext/value", { body: { key: "first-name" } }), cfg);
      await handleValue(ext("/api/ext/value", { body: {} }), cfg);
      await handleValue(ext("/api/ext/value", { body: { key: "-evil" } }), cfg);
      const shows = calls.filter((c) => c.args[0] === "bank" && c.args[1] === "show");
      expect(shows.length).toBeGreaterThan(0);
      for (const call of shows) {
        expect(call.args.some((a) => /^--key=[a-z0-9-]{1,80}$/.test(a))).toBe(true);
        expect(call.args).toEqual(["bank", "show", call.args[2], "--value-only"]); // bank show --key=K --value-only: nothing else, never bare
      }
    });

    it("value passes a key that starts with a hyphen as --key=K so it cannot be read as a flag", async () => {
      runner({ "bank show": ok(entry("x")) });
      await handleValue(ext("/api/ext/value", { body: { key: "-evil" } }), cfg);
      expect(jfCalls("bank")[0].args).toEqual(["bank", "show", "--key=-evil", "--value-only"]);
    });

    it("value with jf exit 2 gives the fixed message with no stderr text", async () => {
      runner({ "bank show": code(2, "", SECRET_STDERR) });
      const res = await handleValue(ext("/api/ext/value", { body: { key: "first-name" } }), cfg);
      expect(res.status).toBe(502);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({ error: "answer bank unavailable" });
      expect(text).not.toContain("100000");
    });

    it("value answers 502 when jf prints something that is not an entry with a value", async () => {
      runner({ "bank show": ok("not json") });
      expect((await handleValue(ext("/api/ext/value", { body: { key: "first-name" } }), cfg)).status).toBe(502);
      runner({ "bank show": ok(JSON.stringify({ key: "first-name" })) });
      expect((await handleValue(ext("/api/ext/value", { body: { key: "first-name" } }), cfg)).status).toBe(502);
    });

    it("value logs nothing and caches nothing", async () => {
      let n = 0;
      runner({ "bank show": () => ok(entry(`v${++n}`)) });
      const first = await (await handleValue(ext("/api/ext/value", { body: { key: "first-name" } }), cfg)).json();
      const second = await (await handleValue(ext("/api/ext/value", { body: { key: "first-name" } }), cfg)).json();
      expect([first, second]).toEqual([{ value: "v1" }, { value: "v2" }]);
      for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
    });

    it("value is 403 without the pair token, before jf", async () => {
      runner({ "bank show": ok(entry("x")) });
      const res = await handleValue(ext("/api/ext/value", { body: { key: "first-name" }, headers: { "x-jf-pair-token": "nope-nope-nope-nope-nope-nope-nope" } }), cfg);
      expect(res.status).toBe(403);
      expect(calls).toHaveLength(0);
    });
  });

  describe("record", () => {
    const row = (over: Record<string, unknown> = {}) => ({ label: "First name", type: "text", value: "Jordan", source: "bank", read_back: true, canonical_key: "first-name", ...over });
    const body = (over: Record<string, unknown> = {}) => ({
      job: TAILORED, method: "ats", ats: "greenhouse", form_url: "https://boards.greenhouse.io/acme/jobs/1", cover_letter: "file", fields: [row()], ...over,
    });
    const record = (b: unknown, headers: Record<string, string> = {}) => handleRecord(ext("/api/ext/record", { body: b, headers }), cfg);

    it("a record and a bind that wrote drop the cached job data and git status, so the manager shows them at once", async () => {
      const status = JSON.stringify({ branch: "jobs/x", detached: false, upstream: null, ahead: 0, behind: 0, changed: [] });
      runner({ git: ok(status), "apply-record": ok(`applied: ${TAILORED} (ats)\n0 problem(s)\n`) });
      const rereads = async (write: () => Promise<Response>) => {
        resetGitStatusCache();
        await getData();
        await loadGitStatus();
        expect((await write()).status).toBe(200);
        const [afterData, afterGit] = [jfCalls("local-data").length, jfCalls("git").length];
        await getData();
        await loadGitStatus();
        return [jfCalls("local-data").length - afterData, jfCalls("git").length - afterGit];
      };
      expect(await rereads(() => record(body()))).toEqual([1, 1]);
      const bind = () => handleBind(ext("/api/ext/bind", { body: { job: UNTAILORED_NO_LINK, url: "https://boards.greenhouse.io/acme/jobs/1", source: "extension" } }), cfg);
      expect(await rereads(bind)).toEqual([1, 1]);
    });

    it("record 409s for an untailored job with the missing list and writes nothing", async () => {
      runner();
      const res = await record(body({ job: UNTAILORED }));
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ missing: LOCAL_DATA.jobs[1].record_missing });
      expect(jfCalls("apply-record")).toHaveLength(0);
    });

    it("record with cover_letter none is not blocked by a missing cover letter", async () => {
      runner({ "apply-record": ok(`applied: ${NOCOVER} (ats)\n0 problem(s)\n`) });
      const res = await record(body({ job: NOCOVER, cover_letter: "none" }));
      expect(res.status).toBe(200);
      expect(jfCalls("apply-record")).toHaveLength(1);
    });

    it("record with cover_letter file still 409s and lists the missing cover letter", async () => {
      runner();
      const res = await record(body({ job: NOCOVER, cover_letter: "file" }));
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ missing: ["exactly one *-Cover-Letter-*.txt required (found 0)"] });
      expect(jfCalls("apply-record")).toHaveLength(0);
    });

    it("record with cover_letter none still 409s for other missing files, listing the no-cover set", async () => {
      runner();
      const res = await record(body({ job: UNTAILORED, cover_letter: "none" }));
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ missing: ["resume PDF (Jordan-Example-Resume-*.pdf)"] });
      expect(jfCalls("apply-record")).toHaveLength(0);
    });

    it("record writes fields.yaml and calls apply-record for a tailored job", async () => {
      let written: unknown;
      let mode = 0;
      let file = "";
      runner({
        "apply-record": (c) => {
          file = c.args[c.args.indexOf("--fields-file") + 1];
          mode = statSync(file).mode & 0o777;
          written = JSON.parse(readFileSync(file, "utf8")); // JSON-in-YAML
          return code(0, `created: tracker/jobs/${TAILORED}/messages/2026-10-21-acme-careers.md\napplied: ${TAILORED} (ats)\n0 problem(s)\ngit add tracker/jobs/${TAILORED} tracker/INDEX.md\n`);
        },
      });
      const res = await record(body({ requisition_id: "R-9" }));
      expect(res.status).toBe(200);
      const json = (await res.json()) as { ok: boolean; lines: string[]; validate: number };
      expect(json.ok).toBe(true);
      expect(json.validate).toBe(0);
      expect(json.lines.join("\n")).toContain("applied:");
      const call = jfCalls("apply-record")[0];
      expect(call.via).toBe("panel");
      expect(call.args.slice(0, 2)).toEqual(["apply-record", TAILORED]);
      expect(call.args).toContain("--method");
      expect(call.args[call.args.indexOf("--method") + 1]).toBe("ats");
      expect(mode).toBe(0o600);
      expect(written).toEqual({ ats: "greenhouse", form_url: "https://boards.greenhouse.io/acme/jobs/1", cover_letter: "file", requisition_id: "R-9", fields: [row()] });
      expect(existsSync(file)).toBe(false); // removed in finally
    });

    describe("a pre-submit record of a job that is already recorded", () => {
      const withStatus = (status: string) => ({ "local-data": ok(JSON.stringify({ ...LOCAL_DATA, jobs: [job(TAILORED, { status }), ...LOCAL_DATA.jobs.slice(1)] })) });

      it.each(["applied", "screen", "interview", "offer", "accepted", "declined", "rejected", "ghosted", "withdrawn"])("is refused with 409 already recorded when the job is %s, and jf is not run", async (status) => {
        runner(withStatus(status));
        const res = await record(body({ basis: "pre-submit" }));
        expect(res.status).toBe(409);
        expect(await res.json()).toEqual({ error: "already recorded", code: "already-recorded" });
        expect(jfCalls("apply-record")).toHaveLength(0);
      });

      it.each(["tailored", "pursue", "scored"])("is accepted when the job is %s, and fields.yaml carries the basis", async (status) => {
        let written: { basis?: string } = {};
        runner({
          ...withStatus(status),
          "apply-record": (c) => ((written = JSON.parse(readFileSync(c.args[c.args.indexOf("--fields-file") + 1], "utf8"))), ok(`applied: ${TAILORED} (ats)\n0 problem(s)\n`)),
        });
        const res = await record(body({ basis: "pre-submit" }));
        expect(res.status).toBe(200);
        expect(written.basis).toBe("pre-submit");
      });

      it("a record without the basis (Mark applied, or a repeat of the same record) still goes to jf for an applied job", async () => {
        runner({ ...withStatus("applied"), "apply-record": ok(`exists: x\napplied: ${TAILORED} (ats)\n0 problem(s)\n`) });
        const res = await record(body());
        expect(res.status).toBe(200);
        expect(jfCalls("apply-record")).toHaveLength(1);
      });

      it("an unknown basis is a 400, even for a job that is not recorded", async () => {
        runner();
        expect((await record(body({ basis: "whenever" }))).status).toBe(400);
        expect(jfCalls("apply-record")).toHaveLength(0);
      });
    });

    it("record surfaces validate findings (exit 1) as ok with validate 1", async () => {
      runner({ "apply-record": code(1, `applied: ${TAILORED} (ats)\n2 problem(s)\n`) });
      const json = (await (await record(body())).json()) as { ok: boolean; validate: number };
      expect(json).toMatchObject({ ok: true, validate: 1 });
    });

    it("record maps a jf failure to a fixed error with only masked output, removing the temp file", async () => {
      let file = "";
      runner({ "apply-record": (c) => ((file = c.args[c.args.indexOf("--fields-file") + 1]), code(2, "", `error: fields: row Salary 100000 and token ${"A".repeat(40)} invalid`)) });
      const res = await record(body());
      expect(res.status).toBe(422);
      const text = await res.text();
      expect(text).not.toContain("100000");
      expect(text).not.toContain("A".repeat(40));
      expect(JSON.parse(text)).toMatchObject({ ok: false, error: "jf rejected the record" });
      expect(existsSync(file)).toBe(false);
    });

    it("record masks long numbers in jf output lines", async () => {
      runner({ "apply-record": ok("applied: x\nSalary 100000 recorded\n0 problem(s)\n") });
      expect(await (await record(body())).text()).not.toContain("100000");
    });

    it("record rejects an invalid row type", async () => {
      runner();
      const res = await record(body({ fields: [row({ type: "slider" })] }));
      expect(res.status).toBe(400);
      expect(jfCalls("apply-record")).toHaveLength(0);
    });

    it("record rejects page-controlled text that could reshape the committed record, writing nothing", async () => {
      runner();
      const bads: Record<string, unknown>[] = [
        { form_url: "https://user:pw@boards.greenhouse.io/acme/1" },
        { form_url: "https://" },
        { form_url: "https://boards.greenhouse.io/\u202eacme" },
        { requisition_id: "R1\n| Injected | text | x | bank | yes |" },
        { requisition_id: "R1\u2028x" },
        { ats: "myspace" },
        { fields: [row({ label: "Name\u202e" })] },
        { fields: [row({ canonical_key: "full-name\n- label: x" })] },
      ];
      for (const bad of bads) expect((await record(body(bad))).status).toBe(400);
      expect(jfCalls("apply-record")).toHaveLength(0);
    });

    it("fillplan and record agree on a label with a line break and a tab (both succeed)", async () => {
      const label = "First\n\tname";
      let sent: { id: string; label: string; widget: string }[] = [];
      let recorded = "";
      runner({
        "fill-plan": (c) => {
          sent = JSON.parse(readFileSync(c.args[c.args.indexOf("--fields") + 1], "utf8"));
          return ok(JSON.stringify(sent.map((f) => ({ ...f, action: "manual", key: null, value: null, chosen_option: null, reason: "" }))));
        },
        "apply-record": (c) => ((recorded = readFileSync(c.args[c.args.indexOf("--fields-file") + 1], "utf8")), ok("0 problem(s)\n")),
      });
      const plan = await handleFillPlan(ext("/api/ext/fillplan", { body: { job: TAILORED, fields: [{ id: "a", label, widget: "text", options: null }] } }), cfg);
      expect(plan.status).toBe(200);
      const items = (await plan.json()) as { label: string }[];
      expect(items[0].label).toBe("First name"); // the cleaned label is echoed back
      expect(sent[0].label).toBe("First name");
      expect((await record(body({ fields: [row({ label: items[0].label })] }))).status).toBe(200);
      expect((await record(body({ fields: [row({ label })] }))).status).toBe(200); // a raw label collapses the same way
      expect(JSON.parse(recorded).fields[0].label).toBe("First name");
    });

    it("fillplan plans the other fields when one label is empty, and strips bidi characters from labels", async () => {
      runner({
        "fill-plan": (c) => {
          const sent = JSON.parse(readFileSync(c.args[c.args.indexOf("--fields") + 1], "utf8")) as { id: string; label: string; widget: string }[];
          return ok(JSON.stringify(sent.map((f) => ({ ...f, action: f.label === "" ? "manual" : "fill", key: null, value: f.label === "" ? null : "v", chosen_option: null, reason: "" }))));
        },
      });
      const field = (id: string, label: string) => ({ id, label, widget: "text", options: null });
      const fields = [field("a", "Full name"), field("b", "  \n"), field("c", "Em\u202eail")];
      const res = await handleFillPlan(ext("/api/ext/fillplan", { body: { job: TAILORED, ats: "greenhouse", fields } }), cfg);
      expect(res.status).toBe(200);
      const items = (await res.json()) as { id: string; label: string; action: string }[];
      expect(items.map((i) => [i.id, i.label, i.action])).toEqual([["a", "Full name", "fill"], ["b", "", "manual"], ["c", "Email", "fill"]]);
    });

    it("record normalises form_url and keeps a multi-line text answer intact", async () => {
      let raw = "";
      runner({ "apply-record": (c) => ((raw = readFileSync(c.args[c.args.indexOf("--fields-file") + 1], "utf8")), ok("0 problem(s)\n")) });
      const res = await record(body({ form_url: "HTTPS://Boards.Greenhouse.io/acme/jobs/1", fields: [row({ type: "textarea", value: "line one\nline two" })] }));
      expect(res.status).toBe(200);
      expect(JSON.parse(raw)).toMatchObject({ form_url: "https://boards.greenhouse.io/acme/jobs/1" });
      expect(JSON.parse(raw).fields[0].value).toBe("line one\nline two");
    });

    it("record rejects a method outside enums.apply_methods and a missing job folder", async () => {
      runner();
      expect((await record(body({ method: "carrier-pigeon" }))).status).toBe(400);
      expect((await record(body({ job: "2026-10-12-acme" }))).status).toBe(404);
      expect(jfCalls("apply-record")).toHaveLength(0);
    });

    it("record is 403 without the pair token and 413/415 for bad bodies, before any jf write", async () => {
      runner();
      expect((await record(body(), { "x-jf-pair-token": "nope-nope-nope-nope-nope-nope-nope" })).status).toBe(403);
      const big = JSON.stringify(body({ fields: [row({ value: "x".repeat(1_100_000) })] }));
      expect((await handleRecord(ext("/api/ext/record", { body: big, raw: true }), cfg)).status).toBe(413);
      expect((await handleRecord(ext("/api/ext/record", { body: "x", raw: true, headers: { "content-type": "text/plain" } }), cfg)).status).toBe(415);
      expect((await handleRecord(ext("/api/ext/record", { body: "{oops", raw: true }), cfg)).status).toBe(400);
      expect(jfCalls("apply-record")).toHaveLength(0);
    });

    it("record serialises JSON-in-YAML as plain ASCII so special characters survive", async () => {
      let raw = "";
      runner({ "apply-record": (c) => ((raw = readFileSync(c.args[c.args.indexOf("--fields-file") + 1], "utf8")), ok("0 problem(s)\n")) });
      await record(body({ fields: [row({ value: "line two é 😀" })] }));
      expect(raw).toMatch(/^[\x20-\x7e\n]*$/);
    });
  });

  describe("file", () => {
    const fileReq = (job: string, name: string, headers: Record<string, string> = {}) =>
      ext(`/api/ext/file?job=${encodeURIComponent(job)}&name=${encodeURIComponent(name)}`, { headers });

    it("serves a listed material with the extension CORS headers", async () => {
      runner();
      const res = await handleExtFile(fileReq(TAILORED, "resume.pdf"), cfg);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/pdf");
      expect(res.headers.get("access-control-allow-origin")).toBe(EXT_ORIGIN);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.text()).toBe("%PDF-fake");
    });

    it("file route rejects traversal", async () => {
      runner();
      for (const [job, name] of [
        [TAILORED, "../job.md"], [TAILORED, "../../profile/private-comp.md"], [TAILORED, "/etc/passwd"],
        [TAILORED, "job.md"], [TAILORED, "fields.yaml"], ["../tracker", "resume.pdf"], [UNTAILORED, "resume.pdf"], ["nope", "resume.pdf"],
      ]) {
        const res = await handleExtFile(fileReq(job, name), cfg);
        expect(res.status).toBe(404);
        expect(await res.text()).toBe("not found");
      }
    });

    it("file route is 403 without the pair token", async () => {
      runner();
      expect((await handleExtFile(fileReq(TAILORED, "resume.pdf", { "x-jf-pair-token": "nope-nope-nope-nope-nope-nope-nope" }), cfg)).status).toBe(403);
    });
  });

  it("no ext handler writes to the console", async () => {
    runner({ "bank show": ok(JSON.stringify({ value: "v" })), "fill-plan": ok("[]"), "apply-record": ok("0 problem(s)\n") });
    await handlePing(ext("/api/ext/ping"), cfg);
    await handleJobs(ext("/api/ext/jobs"), cfg);
    await handleValue(ext("/api/ext/value", { body: { key: "k" } }), cfg);
    await handleFillPlan(ext("/api/ext/fillplan", { body: { job: TAILORED, fields: [] } }), cfg);
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });
});
