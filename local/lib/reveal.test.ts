import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetEnumsCache } from "./actions";
import { csrfToken, uiCookieName } from "./auth";
import { resetDataCache } from "./data";
import { EXTENSION_ID } from "./extension-id";
import { setJfRunner, type JfResult } from "./jf";
import { resetLinkLiveCache } from "./link-live";
import { handleExtFilePath, handleExtReveal, handleReveal, resolveSentFile, setRevealTestHooks } from "./reveal";
import { PAIR_TOKEN, PORT, UI_TOKEN, testConfig } from "./test-support";

const JOB = "2026-10-12-acme-ai-vp-engineering";
const BASE = `http://127.0.0.1:${PORT}`;
const EXT_ORIGIN = `chrome-extension://${EXTENSION_ID}`;
const TOKEN = "tok-0123456789abcdefghijklmnopqrstuv";
const RESUME = "Jordan-Example-Resume-Acme.pdf";
const COVER_TXT = "Jordan-Example-Cover-Letter-Acme.txt";
const LINKED = "Jordan-Example-Resume-Linked.pdf";
const ok = (stdout = ""): JfResult => ({ code: 0, stdout, stderr: "" });

function jobRow(over: Record<string, unknown> = {}) {
  return {
    id: JOB, company: "Acme", title: "VP", status: "tailored", score: 80, score_band: "high", found: "2026-10-01", applied_on: null,
    next_action: null, next_action_due: null, location: null, remote: null, apply_method: null, apply_url: "https://boards.greenhouse.io/acme/jobs/1",
    ats: "greenhouse", comp_posted: null, urls: [], contacts: [], score_reasons: [], messages: [],
    materials: [RESUME, COVER_TXT, LINKED, "job.md", "resume.md"], record_missing: [], record_missing_no_cover: [], fields: null,
    link_token: TOKEN, ...over,
  };
}

const fakeExec = () => vi.fn(async (_file: string, _args: readonly string[], _opts: { timeout: number }): Promise<unknown> => undefined);
const live = () => vi.fn(async (url: string) => ({ status: 200, headers: { get: () => (url.includes("resume.pdf") ? "application/pdf" : "text/html") } }));

describe("Show in Finder and Copy path", () => {
  let cfg: ReturnType<typeof testConfig>;
  let data: Record<string, unknown>;
  let platform: string;
  let execFile: ReturnType<typeof fakeExec>;
  let dir: string;

  beforeEach(() => {
    cfg = testConfig();
    dir = path.join(cfg.root, "tracker", "jobs", JOB);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "job.md"), "---\n---\n");
    writeFileSync(path.join(dir, RESUME), "%PDF-1.4 resume");
    writeFileSync(path.join(dir, COVER_TXT), "Dear team");
    writeFileSync(path.join(dir, "resume.md"), "# resume");
    writeFileSync(path.join(dir, "elsewhere.pdf"), "%PDF-1.4 other");
    symlinkSync(path.join(dir, "elsewhere.pdf"), path.join(dir, LINKED));
    Object.assign(process.env, {
      JF_ROOT: cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: String(PORT), JF_LOCAL_UI_TOKEN: UI_TOKEN,
      JF_LOCAL_PAIR_TOKEN_FILE: cfg.pairTokenFile, JF_LOCAL_REPO: cfg.root,
    });
    data = { generated_at: "x", enums: { statuses: ["tailored"], channels: [], apply_methods: [] }, contacts: [], bank: [], candidates: [], ignored: [], site_url: "https://site.example", owner: { display_name: "Jordan Example", file_stem: "Jordan-Example" }, jobs: [jobRow()] };
    platform = "darwin";
    execFile = fakeExec();
    setRevealTestHooks({ platform: () => platform, execFile });
    setJfRunner(async (args) => (args[0] === "local-data" ? ok(JSON.stringify(data)) : ok("")));
    resetEnumsCache();
    resetDataCache();
    resetLinkLiveCache();
    vi.stubGlobal("fetch", live());
  });
  afterEach(() => {
    setRevealTestHooks(null);
    setJfRunner(null);
    resetEnumsCache();
    resetDataCache();
    resetLinkLiveCache();
    vi.unstubAllGlobals();
  });

  const extReq = (route: string, body: unknown, headers: Record<string, string> = {}) =>
    new Request(`${BASE}/api/ext/${route}`, {
      method: "POST", body: JSON.stringify(body),
      headers: { host: `127.0.0.1:${PORT}`, origin: EXT_ORIGIN, "x-jf-pair-token": PAIR_TOKEN, "content-type": "application/json", ...headers },
    });
  const uiReq = (body: unknown, headers: Record<string, string> = {}) =>
    new Request(`${BASE}/api/reveal`, {
      method: "POST", body: JSON.stringify(body),
      headers: { host: `127.0.0.1:${PORT}`, origin: BASE, "content-type": "application/json", cookie: `${uiCookieName(PORT)}=${UI_TOKEN}`, "x-jf-csrf": csrfToken(cfg), ...headers },
    });
  const setJob = (over: Record<string, unknown>) => {
    data = { ...data, jobs: [jobRow(over)] };
    resetDataCache();
  };

  describe("resolveSentFile", () => {
    it("resolves a listed resume to its absolute path inside the job folder", async () => {
      const found = await resolveSentFile(cfg, JOB, RESUME);
      expect(found.ok).toBe(true);
      if (found.ok) {
        expect(path.isAbsolute(found.path)).toBe(true);
        expect(found.path.endsWith(`${path.sep}tracker${path.sep}jobs${path.sep}${JOB}${path.sep}${RESUME}`)).toBe(true);
        expect(found.entry.id).toBe(JOB);
      }
    });
    it("refuses every name when the workspace has no owner file (no file stem to match)", async () => {
      data = { ...data, owner: null };
      resetDataCache();
      expect(await resolveSentFile(cfg, JOB, RESUME)).toMatchObject({ ok: false, status: 400 });
    });
    it("refuses a value that is not text", async () => {
      expect(await resolveSentFile(cfg, 5, RESUME)).toMatchObject({ ok: false, status: 400 });
      expect(await resolveSentFile(cfg, JOB, undefined)).toMatchObject({ ok: false, status: 400 });
    });
  });

  describe("POST /api/ext/reveal", () => {
    it("reveals a listed resume PDF with open -R and answers no path", async () => {
      const res = await handleExtReveal(extReq("reveal", { job: JOB, name: RESUME }), cfg);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({ ok: true });
      expect(text).not.toContain("tracker");
      expect(execFile).toHaveBeenCalledTimes(1);
      const [file, args, opts] = execFile.mock.calls[0];
      expect(opts).toEqual({ timeout: 5000 });
      expect(file).toBe("open");
      expect(args[0]).toBe("-R");
      expect(path.isAbsolute(args[1])).toBe(true);
      expect(args[1].endsWith(`${path.sep}${RESUME}`)).toBe(true);
    });

    it("reveals the cover letter text too", async () => {
      expect((await handleExtReveal(extReq("reveal", { job: JOB, name: COVER_TXT }), cfg)).status).toBe(200);
    });

    it("answers 400 for a name that is not a resume or cover file, and runs nothing", async () => {
      for (const name of ["job.md", "resume.md", "../x.pdf", "Jordan-Example-Resume-A/b.pdf"]) {
        const res = await handleExtReveal(extReq("reveal", { job: JOB, name }), cfg);
        expect(res.status, name).toBe(400);
        expect(await res.json(), name).toEqual({ error: "name is not a resume or cover letter file" });
      }
      expect(execFile).not.toHaveBeenCalled();
    });

    it("answers 400 for a bad job reference and for an unknown body key", async () => {
      const bad = await handleExtReveal(extReq("reveal", { job: "../x", name: RESUME }), cfg);
      expect(bad.status).toBe(400);
      expect(await bad.json()).toEqual({ error: "job is not a valid job reference" });
      expect((await handleExtReveal(extReq("reveal", { job: JOB, name: RESUME, path: "/x" }), cfg)).status).toBe(400);
    });

    it("answers 404 for a name not in the materials, a symbolic link and an unknown job", async () => {
      setJob({ materials: [COVER_TXT] });
      expect((await handleExtReveal(extReq("reveal", { job: JOB, name: RESUME }), cfg)).status).toBe(404);
      setJob({});
      const link = await handleExtReveal(extReq("reveal", { job: JOB, name: LINKED }), cfg);
      expect(link.status).toBe(404);
      expect(await link.json()).toEqual({ error: "not found" });
      expect((await handleExtReveal(extReq("reveal", { job: "2026-10-12-nobody-here", name: RESUME }), cfg)).status).toBe(404);
      expect(execFile).not.toHaveBeenCalled();
    });

    it("answers 501 on a platform other than macOS and does not run open", async () => {
      platform = "linux";
      const res = await handleExtReveal(extReq("reveal", { job: JOB, name: RESUME }), cfg);
      expect(res.status).toBe(501);
      expect(await res.json()).toEqual({ ok: false, code: "unsupported-platform", error: "Show in Finder works on macOS only." });
      expect(execFile).not.toHaveBeenCalled();
    });

    it("answers 502 when open fails, with a fixed sentence", async () => {
      execFile.mockRejectedValueOnce(new Error("boom /Users/secret/path"));
      const res = await handleExtReveal(extReq("reveal", { job: JOB, name: RESUME }), cfg);
      expect(res.status).toBe(502);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({ ok: false, code: "reveal-failed", error: "Finder could not be opened." });
      expect(text).not.toContain("secret");
    });

    it("is a bare 403 without the pair token", async () => {
      const res = await handleExtReveal(extReq("reveal", { job: JOB, name: RESUME }, { "x-jf-pair-token": "nope-nope-nope-nope-nope-nope-nope" }), cfg);
      expect(res.status).toBe(403);
      expect(execFile).not.toHaveBeenCalled();
    });
  });

  describe("POST /api/ext/file-path", () => {
    it("answers the absolute path of one file of a tailored, ready job whose link is live", async () => {
      const res = await handleExtFilePath(extReq("file-path", { job: JOB, name: RESUME }), cfg);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; path: string };
      expect(body.ok).toBe(true);
      expect(path.isAbsolute(body.path)).toBe(true);
      expect(body.path.endsWith(`${path.sep}tracker${path.sep}jobs${path.sep}${JOB}${path.sep}${RESUME}`)).toBe(true);
      expect(execFile).not.toHaveBeenCalled();
    });

    it("is refused through the upload gate for a job that is not tailored", async () => {
      setJob({ status: "pursue" });
      const res = await handleExtFilePath(extReq("file-path", { job: JOB, name: RESUME }), cfg);
      expect(res.status).toBe(409);
      const text = await res.text();
      expect(JSON.parse(text)).toMatchObject({ code: "not-tailored" });
      expect(text).not.toContain("tracker/jobs");
    });

    it("is refused when the link is not live, and when the file is a symbolic link", async () => {
      vi.stubGlobal("fetch", vi.fn(async () => ({ status: 404, headers: { get: () => null } })));
      resetLinkLiveCache();
      const dead = await handleExtFilePath(extReq("file-path", { job: JOB, name: RESUME }), cfg);
      expect(dead.status).toBe(409);
      expect(await dead.json()).toMatchObject({ code: "link-not-live" });
    });

    it("is refused link-not-live when the site is on and no company link is active anywhere (site_url null)", async () => {
      data = { ...data, site_url: null, site_on: true, jobs: [jobRow({ link_token: null })] };
      resetDataCache();
      const res = await handleExtFilePath(extReq("file-path", { job: JOB, name: RESUME }), cfg);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "link-not-live" });
    });

    it("skips the link check only when the site is off", async () => {
      data = { ...data, site_url: null, site_on: false, jobs: [jobRow({ link_token: null })] };
      resetDataCache();
      const res = await handleExtFilePath(extReq("file-path", { job: JOB, name: RESUME }), cfg);
      expect(res.status).toBe(200);
    });

    it("answers 400 and 404 as Show in Finder does", async () => {
      expect((await handleExtFilePath(extReq("file-path", { job: JOB, name: "job.md" }), cfg)).status).toBe(400);
      expect((await handleExtFilePath(extReq("file-path", { job: "../x", name: RESUME }), cfg)).status).toBe(400);
      expect((await handleExtFilePath(extReq("file-path", { job: JOB, name: LINKED }), cfg)).status).toBe(404);
      expect((await handleExtFilePath(extReq("file-path", { job: "2026-10-12-nobody-here", name: RESUME }), cfg)).status).toBe(404);
    });

    it("is a bare 403 without the pair token", async () => {
      const res = await handleExtFilePath(extReq("file-path", { job: JOB, name: RESUME }, { "x-jf-pair-token": "nope-nope-nope-nope-nope-nope-nope" }), cfg);
      expect(res.status).toBe(403);
    });
  });

  describe("POST /api/reveal (the manager's own page)", () => {
    it("reveals a file for the signed-in page, any status, and answers no path", async () => {
      setJob({ status: "pursue", link_token: null });
      const res = await handleReveal(uiReq({ job: JOB, name: RESUME }), cfg);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({ ok: true });
      expect(text).not.toContain("tracker");
      expect(execFile).toHaveBeenCalledTimes(1);
    });

    it("is refused without the UI session cookie or without the csrf header", async () => {
      const noCookie = uiReq({ job: JOB, name: RESUME }, { cookie: "" });
      expect((await handleReveal(noCookie, cfg)).status).toBe(403);
      const noCsrf = new Request(`${BASE}/api/reveal`, {
        method: "POST", body: JSON.stringify({ job: JOB, name: RESUME }),
        headers: { host: `127.0.0.1:${PORT}`, origin: BASE, "content-type": "application/json", cookie: `${uiCookieName(PORT)}=${UI_TOKEN}` },
      });
      expect((await handleReveal(noCsrf, cfg)).status).toBe(403);
      expect(execFile).not.toHaveBeenCalled();
    });

    it("gives the same refusals as the extension route", async () => {
      expect((await handleReveal(uiReq({ job: JOB, name: "job.md" }), cfg)).status).toBe(400);
      expect((await handleReveal(uiReq({ job: JOB, name: LINKED }), cfg)).status).toBe(404);
      platform = "linux";
      const res = await handleReveal(uiReq({ job: JOB, name: RESUME }), cfg);
      expect(res.status).toBe(501);
      expect(await res.json()).toMatchObject({ ok: false, code: "unsupported-platform" });
      platform = "darwin";
      execFile.mockRejectedValueOnce(new Error("x"));
      expect((await handleReveal(uiReq({ job: JOB, name: RESUME }), cfg)).status).toBe(502);
    });

    it("answers a fixed 500 for an unexpected error, never a bare 403 and never the error text", async () => {
      setJfRunner(async () => {
        throw new Error("/Users/someone/secret/path exploded");
      });
      resetDataCache();
      const res = await handleReveal(uiReq({ job: JOB, name: RESUME }), cfg);
      expect(res.status).toBe(500);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({ error: "Show in Finder could not run. Try again." });
      expect(text).not.toContain("secret");
      expect(execFile).not.toHaveBeenCalled();
    });
  });
});
