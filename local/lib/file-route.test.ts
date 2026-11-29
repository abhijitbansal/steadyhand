import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { uiCookieName } from "./auth";
import { resetDataCache } from "./data";
import { handleFile } from "./file-route";
import { setJfRunner } from "./jf";
import { PORT, UI_TOKEN, testConfig } from "./test-support";

const JOB = "2026-10-21-acme-vp";
const BASE = `http://127.0.0.1:${PORT}`;
const DRAFTS = ["resume.html", "resume.md", "cover.md", "link-intro.txt", "case.yaml", "claims.md"];
const LISTED = [...DRAFTS, "resume.pdf", "page.html", "notes.md", "notes.yaml", "blob.bin", "evil.pdf", "O'Brien (cv)*.txt", "line\r\nbreak;x.txt"];

describe("handleFile", () => {
  let cfg: ReturnType<typeof testConfig>;
  beforeEach(() => {
    cfg = testConfig();
    cfg.root = realpathSync(cfg.root);
    const dir = path.join(cfg.root, "tracker", "jobs", JOB);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "job.md"), "x");
    writeFileSync(path.join(dir, "resume.pdf"), "%PDF-1.4 body");
    writeFileSync(path.join(dir, "page.html"), "<script>alert(1)</script>");
    writeFileSync(path.join(dir, "notes.md"), "# notes");
    writeFileSync(path.join(dir, "notes.yaml"), "a: 1");
    writeFileSync(path.join(dir, "O'Brien (cv)*.txt"), "t");
    writeFileSync(path.join(dir, "line\r\nbreak;x.txt"), "t");
    writeFileSync(path.join(dir, "blob.bin"), "bin");
    for (const name of DRAFTS) writeFileSync(path.join(dir, name), name === "resume.html" ? "<script>alert(1)</script>" : `draft ${name}`);
    const outside = realpathSync(mkdtempSync(path.join(tmpdir(), "jf-out-")));
    writeFileSync(path.join(outside, "s.pdf"), "secret");
    symlinkSync(path.join(outside, "s.pdf"), path.join(dir, "evil.pdf"));
    Object.assign(process.env, { JF_ROOT: cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: String(PORT), JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: cfg.pairTokenFile, JF_LOCAL_REPO: cfg.root });
    resetDataCache();
    setJfRunner(async () => ({
      code: 0,
      stderr: "",
      stdout: JSON.stringify({ generated_at: "t", enums: { statuses: [], channels: [], apply_methods: [] }, jobs: [{ id: JOB, materials: LISTED }], contacts: [], bank: [], candidates: [], ignored: [] }),
    }));
  });
  afterEach(() => {
    setJfRunner(null);
    resetDataCache();
  });

  const get = (query: string, headers: Record<string, string> = {}) =>
    new Request(`${BASE}/api/file?${query}`, { headers: { host: `127.0.0.1:${PORT}`, cookie: `${uiCookieName(PORT)}=${UI_TOKEN}`, ...headers } });
  const q = (name: string, job = JOB) => `job=${encodeURIComponent(job)}&name=${encodeURIComponent(name)}`;

  it("serves a listed PDF inline with nosniff and the security headers", async () => {
    const res = await handleFile(get(q("resume.pdf")), cfg);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toMatch(/^inline/);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(await res.text()).toBe("%PDF-1.4 body");
  });

  it("serves md, txt-like and yaml as text/plain, and job HTML as text/plain never text/html", async () => {
    for (const name of ["notes.md", "notes.yaml", "page.html"]) {
      const res = await handleFile(get(q(name)), cfg);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toMatch(/^text\/plain/);
    }
    const html = await handleFile(get(q("page.html")), cfg);
    expect(html.headers.get("content-type")).not.toMatch(/html/);
  });

  it("serves each of the six draft files read-only as text/plain (the manager's Open links), HTML never as html", async () => {
    for (const name of DRAFTS) {
      const res = await handleFile(get(q(name)), cfg);
      expect(res.status, name).toBe(200);
      expect(res.headers.get("content-type"), name).toBe("text/plain; charset=utf-8");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    }
    expect(await (await handleFile(get(q("claims.md")), cfg)).text()).toBe("draft claims.md");
  });

  it("never serves job.md or fields.yaml, even when the folder holds them", async () => {
    writeFileSync(path.join(cfg.root, "tracker", "jobs", JOB, "fields.yaml"), "fields: []");
    for (const name of ["job.md", "fields.yaml"]) expect((await handleFile(get(q(name)), cfg)).status, name).toBe(404);
  });

  it("encodes the download name per RFC 5987, with no raw quote, paren, star, CR, LF or semicolon", async () => {
    for (const name of ["O'Brien (cv)*.txt", "line\r\nbreak;x.txt"]) {
      const res = await handleFile(get(q(name)), cfg);
      expect(res.status).toBe(200);
      const disposition = res.headers.get("content-disposition") ?? "";
      expect(disposition).toMatch(/^inline; filename\*=UTF-8''[A-Za-z0-9%._~-]+$/);
      expect(decodeURIComponent(disposition.split("''")[1])).toBe(name);
    }
  });

  it("falls back to octet-stream for unknown extensions", async () => {
    expect((await handleFile(get(q("blob.bin")), cfg)).headers.get("content-type")).toBe("application/octet-stream");
  });

  it("is 403 without a cookie", async () => {
    const bare = new Request(`${BASE}/api/file?${q("resume.pdf")}`, { headers: { host: `127.0.0.1:${PORT}` } });
    expect((await handleFile(bare, cfg)).status).toBe(403);
  });

  it("is 404 for traversal, unlisted names, unknown jobs, a symlink escape and missing params", async () => {
    for (const query of [q("../job.md"), q("job.md"), q("resume.pdf", "2026-10-21-nobody"), q("resume.pdf", ".."), q("evil.pdf"), "job=" + JOB, "name=resume.pdf", ""]) {
      expect((await handleFile(get(query), cfg)).status).toBe(404);
    }
  });

  it("404 bodies are fixed text", async () => {
    const res = await handleFile(get(q("../../etc/passwd")), cfg);
    expect(await res.text()).toBe("not found");
  });
});
