import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { uiCookieName } from "./auth";
import { resetDataCache } from "./data";
import { casePreviewHref, draftPdfHref } from "./draft-links";
import { handleDraftPdf, loadCaseView } from "./draft-preview";
import { setJfRunner } from "./jf";
import { PORT, UI_TOKEN, testConfig } from "./test-support";

const JOB = "2026-10-21-acme-vp";
const BASE = `http://127.0.0.1:${PORT}`;
const VIEW = { company: "Acme", role: "VP", appliedMonth: "November 2026", why: "w", fit: [], timeline: [], resume: [], cover: [], intro: "i" };

const LOCAL_DATA = (status = "pursue") => JSON.stringify({ generated_at: "t", enums: { statuses: [], channels: [], apply_methods: [] }, jobs: [{ id: JOB, status, materials: [] }], contacts: [], bank: [], candidates: [], ignored: [] });

describe("draft preview", () => {
  let cfg: ReturnType<typeof testConfig>;
  let calls: string[][];
  let status: string;
  let render: { code: number; stderr: string; write: boolean };

  beforeEach(() => {
    cfg = testConfig();
    mkdirSync(path.join(cfg.root, "tracker", "jobs", JOB), { recursive: true });
    Object.assign(process.env, { JF_ROOT: cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: String(PORT), JF_LOCAL_UI_TOKEN: UI_TOKEN, JF_LOCAL_PAIR_TOKEN_FILE: cfg.pairTokenFile, JF_LOCAL_REPO: cfg.root });
    resetDataCache();
    calls = [];
    status = "pursue";
    render = { code: 0, stderr: "", write: true };
    setJfRunner(async (args) => {
      if (args[0] === "local-data") {
        return { code: 0, stderr: "", stdout: JSON.stringify({ generated_at: "t", enums: { statuses: [], channels: [], apply_methods: [] }, jobs: [{ id: JOB, status, materials: [] }], contacts: [], bank: [], candidates: [], ignored: []  }) };
      }
      calls.push([...args]);
      if (args.includes("case")) return { code: render.code, stderr: render.stderr, stdout: render.code === 0 ? JSON.stringify(VIEW) : "" };
      if (render.write) writeFileSync(String(args[args.indexOf("--out") + 1]), `%PDF-1.4 ${args[args.indexOf("--doc") + 1]}`);
      return { code: render.code, stderr: render.stderr, stdout: "" };
    });
  });
  afterEach(() => {
    setJfRunner(null);
    resetDataCache();
  });

  const get = (query: string, headers: Record<string, string> = { cookie: `${uiCookieName(PORT)}=${UI_TOKEN}` }) =>
    new Request(`${BASE}/api/draft-pdf?${query}`, { headers: { host: `127.0.0.1:${PORT}`, ...headers } });
  const previewsDir = () => path.join(path.dirname(cfg.pairTokenFile), "previews");

  it("serves a rendered draft inline, never cached, and keeps no copy", async () => {
    const res = await handleDraftPdf(get(`job=${JOB}&doc=resume`), cfg);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toMatch(/^inline/);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toBe("%PDF-1.4 resume");
    expect(readdirSync(previewsDir())).toEqual([]);
  });

  it("renders in the manager's own folder, never in the tracker", async () => {
    await handleDraftPdf(get(`job=${JOB}&doc=cover`), cfg);
    const out = calls[0][calls[0].indexOf("--out") + 1];
    expect(path.dirname(out)).toBe(previewsDir());
    expect(out.startsWith(path.join(cfg.root, "tracker") + path.sep)).toBe(false);
  });

  it("refuses a request with no UI session", async () => {
    const res = await handleDraftPdf(get(`job=${JOB}&doc=resume`, {}), cfg);
    expect(res.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it.each([
    ["an unknown doc", `job=${JOB}&doc=claims`],
    ["the case doc", `job=${JOB}&doc=case`],
    ["no doc", `job=${JOB}`],
    ["an unknown job", "job=2026-10-21-nope&doc=resume"],
    ["no job", "doc=resume"],
    ["a path as the job", "job=..%2F..%2Fetc&doc=resume"],
  ])("answers 404 and renders nothing for %s", async (_name, query) => {
    const res = await handleDraftPdf(get(query), cfg);
    expect(res.status).toBe(404);
    expect(calls).toEqual([]);
  });

  it.each(["found", "scored", "applied"])("answers 404 for a job at %s, which has no open draft", async (value) => {
    status = value;
    const res = await handleDraftPdf(get(`job=${JOB}&doc=resume`), cfg);
    expect(res.status).toBe(404);
    expect(calls).toEqual([]);
  });

  it("says why when the draft cannot be rendered, as plain text, and leaves nothing behind", async () => {
    render = { code: 2, stderr: "error: resume.html would fetch something", write: true };
    const res = await handleDraftPdf(get(`job=${JOB}&doc=resume`), cfg);
    expect(res.status).toBe(422);
    expect(res.headers.get("content-type")).toMatch(/^text\/plain/);
    expect(await res.text()).toContain("would fetch something");
    expect(readdirSync(previewsDir())).toEqual([]);
  });

  it("does not run two renders at once", async () => {
    let active = 0;
    let most = 0;
    setJfRunner(async (args) => {
      if (args[0] === "local-data") return { code: 0, stderr: "", stdout: JSON.stringify({ generated_at: "t", enums: { statuses: [], channels: [], apply_methods: [] }, jobs: [{ id: JOB, status, materials: [] }], contacts: [], bank: [], candidates: [], ignored: []  }) };
      active += 1;
      most = Math.max(most, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      writeFileSync(String(args[args.indexOf("--out") + 1]), "%PDF");
      active -= 1;
      return { code: 0, stderr: "", stdout: "" };
    });
    await Promise.all([handleDraftPdf(get(`job=${JOB}&doc=resume`), cfg), handleDraftPdf(get(`job=${JOB}&doc=cover`), cfg)]);
    expect(most).toBe(1);
  });

  it("a failed render does not block the next one", async () => {
    render = { code: 2, stderr: "error: no", write: false };
    await handleDraftPdf(get(`job=${JOB}&doc=resume`), cfg);
    render = { code: 0, stderr: "", write: true };
    expect((await handleDraftPdf(get(`job=${JOB}&doc=resume`), cfg)).status).toBe(200);
  });

  it("answers 429 instead of queuing without limit", async () => {
    setJfRunner(async (args) => {
      if (args[0] === "local-data") return { code: 0, stderr: "", stdout: LOCAL_DATA() };
      await new Promise((resolve) => setTimeout(resolve, 5));
      writeFileSync(String(args[args.indexOf("--out") + 1]), "%PDF");
      return { code: 0, stderr: "", stdout: "" };
    });
    const results = await Promise.all(Array.from({ length: 8 }, () => handleDraftPdf(get(`job=${JOB}&doc=resume`), cfg)));
    const codes = results.map((r) => r.status);
    expect(codes).toContain(429);
    expect(codes).toContain(200);
  });

  it("skips a queued render whose request was closed", async () => {
    const controller = new AbortController();
    controller.abort();
    const req = new Request(`${BASE}/api/draft-pdf?job=${JOB}&doc=resume`, { signal: controller.signal, headers: { host: `127.0.0.1:${PORT}`, cookie: `${uiCookieName(PORT)}=${UI_TOKEN}` } });
    await handleDraftPdf(req, cfg);
    expect(calls).toEqual([]);
  });

  it("clears a PDF left behind by a crash on its first render", async () => {
    mkdirSync(previewsDir(), { recursive: true });
    writeFileSync(path.join(previewsDir(), "left-behind.pdf"), "old");
    await handleDraftPdf(get(`job=${JOB}&doc=resume`), cfg);
    expect(readdirSync(previewsDir())).toEqual([]);
  });

  it("keeps the job id readable in an error, and masks figures", async () => {
    render = { code: 2, stderr: `error: ${JOB}: cover.md: is missing, near 250000`, write: false };
    const body = await (await handleDraftPdf(get(`job=${JOB}&doc=cover`), cfg)).text();
    expect(body).toContain(JOB);
    expect(body).not.toContain("250000");
  });

  it("loads the case view from jf", async () => {
    expect(await loadCaseView(JOB)).toEqual({ ok: true, view: VIEW });
    expect(calls[0]).toEqual(["draft-preview", JOB, "--doc", "case"]);
  });

  it("reports why the case view could not be built, with numbers and tokens masked", async () => {
    render = { code: 2, stderr: "error: link 'Acme': guard findings in resume or cover (comp 250000)", write: false };
    const result = await loadCaseView(JOB);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).toContain("guard findings");
    expect(JSON.stringify(result)).not.toContain("250000");
  });

  it("builds addresses with the job id encoded", () => {
    expect(draftPdfHref("a b/c", "resume")).toBe("/api/draft-pdf?job=a%20b%2Fc&doc=resume");
    expect(casePreviewHref("a b/c")).toBe("/jobs/a%20b%2Fc/case-preview");
  });

  it("creates its folder only when asked to render", () => {
    expect(existsSync(previewsDir())).toBe(false);
  });
});
