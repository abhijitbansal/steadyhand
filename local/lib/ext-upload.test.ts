import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetEnumsCache } from "./actions";
import { resetDataCache } from "./data";
import { handleExtFile, handleExtLinkCheck } from "./ext";
import { EXTENSION_ID } from "./extension-id";
import { setJfRunner, type JfResult } from "./jf";
import { MERGE_REMINDER } from "./documents-copy";
import { resetLinkLiveCache } from "./link-live";
import { PAIR_TOKEN, PORT, UI_TOKEN, testConfig } from "./test-support";

const JOB = "2026-10-12-acme-ai-vp-engineering";
const BASE = `http://127.0.0.1:${PORT}`;
const EXT_ORIGIN = `chrome-extension://${EXTENSION_ID}`;
const TOKEN = "tok-0123456789abcdefghijklmnopqrstuv";
const RESUME = "Jordan-Example-Resume-Acme.pdf";
const COVER_TXT = "Jordan-Example-Cover-Letter-Acme.txt";
const COVER_PDF = "Jordan-Example-Cover-Letter-Acme.pdf";
const NOT_ALLOWED = ["cover.md", "resume.html", "resume.md", "claims.md", "jd.md", "case.yaml", "link-intro.txt", "notes.txt"];
const ok = (stdout = ""): JfResult => ({ code: 0, stdout, stderr: "" });

function jobRow(over: Record<string, unknown> = {}) {
  return {
    id: JOB, company: "Acme", title: "VP", status: "tailored", score: 80, score_band: "high", found: "2026-10-01", applied_on: null,
    next_action: null, next_action_due: null, location: null, remote: null, apply_method: null, apply_url: "https://boards.greenhouse.io/acme/jobs/1",
    ats: "greenhouse", comp_posted: null, urls: [], contacts: [], score_reasons: [], messages: [],
    materials: [RESUME, COVER_TXT, COVER_PDF, ...NOT_ALLOWED, "fields.yaml"], record_missing: [], record_missing_no_cover: [], fields: null,
    link_token: TOKEN, ...over,
  };
}

/** A PDF starts with the magic bytes; every other fixture file is plain text. */
const bodyOf = (name: string) => (name.endsWith(".pdf") ? `%PDF-1.4 body of ${name}` : `body of ${name}`);

const live = () => vi.fn(async (url: string) => ({ status: 200, headers: { get: () => (url.includes("resume.pdf") ? "application/pdf" : "text/html") } }));

describe("purpose=upload on /api/ext/file", () => {
  let cfg: ReturnType<typeof testConfig>;
  let data: Record<string, unknown>;

  beforeEach(() => {
    cfg = testConfig();
    const dir = path.join(cfg.root, "tracker", "jobs", JOB);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "job.md"), "---\n---\n");
    for (const name of [RESUME, COVER_PDF, "fields.yaml", ...NOT_ALLOWED]) writeFileSync(path.join(dir, name), bodyOf(name));
    writeFileSync(path.join(dir, COVER_TXT), "Dear team");
    Object.assign(process.env, {
      JF_ROOT: cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: String(PORT), JF_LOCAL_UI_TOKEN: UI_TOKEN,
      JF_LOCAL_PAIR_TOKEN_FILE: cfg.pairTokenFile, JF_LOCAL_REPO: cfg.root,
    });
    data = { generated_at: "x", enums: { statuses: ["tailored"], channels: [], apply_methods: [] }, contacts: [], bank: [], candidates: [], ignored: [], site_url: "https://site.example", owner: { display_name: "Jordan Example", file_stem: "Jordan-Example" }, jobs: [jobRow()] };
    resetEnumsCache();
    resetDataCache();
    resetLinkLiveCache();
    vi.stubGlobal("fetch", live());
    setJfRunner(async (args) => (args[0] === "local-data" ? ok(JSON.stringify(data)) : ok("0 problem(s)\n")));
  });
  afterEach(() => {
    setJfRunner(null);
    resetEnumsCache();
    resetDataCache();
    resetLinkLiveCache();
    vi.unstubAllGlobals();
  });

  const upload = (name: string, job = JOB, extra = "&purpose=upload") =>
    new Request(`${BASE}/api/ext/file?job=${encodeURIComponent(job)}&name=${encodeURIComponent(name)}${extra}`, {
      method: "POST", headers: { host: `127.0.0.1:${PORT}`, origin: EXT_ORIGIN, "x-jf-pair-token": PAIR_TOKEN },
    });
  const setJob = (over: Record<string, unknown>) => {
    data = { ...data, jobs: [jobRow(over)] };
    resetDataCache();
  };

  it("serves the resume PDF and both cover variants once the job is tailored, ready and the link is live", async () => {
    for (const name of [RESUME, COVER_TXT, COVER_PDF]) {
      const res = await handleExtFile(upload(name), cfg);
      expect(res.status, name).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe(EXT_ORIGIN);
      expect(await res.text()).toBe(name === COVER_TXT ? "Dear team" : bodyOf(name));
    }
  });

  it("refuses every other file in the job folder, even one the materials list names", async () => {
    for (const name of [...NOT_ALLOWED, "fields.yaml", "job.md", "../job.md", "Jordan-Example-Resume-Acme.pdf.bak", "Jordan-Example-Resume-.pdf", "jordan-example-resume-acme.pdf", "Jordan-Example-Cover-Letter-Acme.md", "Jordan-Example-Resume-A/../../x.pdf"]) {
      const res = await handleExtFile(upload(name), cfg);
      expect(res.status, name).toBe(404);
      expect(await res.text(), name).toBe("not found");
    }
  });

  it("without a purpose the resume and cover names are a 400, never the bytes (a protocol guard for the panel's attach flow)", async () => {
    for (const name of [RESUME, COVER_TXT, COVER_PDF]) {
      const res = await handleExtFile(upload(name, JOB, ""), cfg);
      expect(res.status, name).toBe(400);
      const text = await res.text();
      expect(JSON.parse(text), name).toMatchObject({ code: "purpose-required" });
      expect(text, name).not.toContain("body of");
    }
  });

  it("purpose=view serves those same names ungated, for the panel's human Open button", async () => {
    setJob({ status: "pursue", record_missing_no_cover: ["resume PDF"], link_token: null });
    for (const name of [RESUME, COVER_TXT, COVER_PDF]) {
      const res = await handleExtFile(upload(name, JOB, "&purpose=view"), cfg);
      expect(res.status, name).toBe(200);
      expect(await res.text(), name).toBe(name === COVER_TXT ? "Dear team" : bodyOf(name));
    }
  });

  it("purpose=view still lists only the job's materials and keeps the traversal checks", async () => {
    setJob({ materials: [COVER_TXT] });
    expect((await handleExtFile(upload(RESUME, JOB, "&purpose=view"), cfg)).status).toBe(404);
    expect((await handleExtFile(upload("../job.md", JOB, "&purpose=view"), cfg)).status).toBe(404);
  });

  it("purpose=view refuses a file over 2 MiB with a plain answer; the cap is the same without a purpose; exactly 2 MiB is fine", async () => {
    const dir = path.join(cfg.root, "tracker", "jobs", JOB);
    writeFileSync(path.join(dir, "notes.txt"), "x".repeat(2 * 1024 * 1024 + 1));
    writeFileSync(path.join(dir, "claims.md"), "y".repeat(2 * 1024 * 1024));
    for (const extra of ["&purpose=view", ""]) {
      const big = await handleExtFile(upload("notes.txt", JOB, extra), cfg);
      expect(big.status, extra).toBe(413);
      expect(await big.json()).toEqual({ error: "That file is too large to open here.", code: "too-large" });
      expect((await handleExtFile(upload("claims.md", JOB, extra), cfg)).status, extra).toBe(200); // exactly 2 MiB is fine
    }
  });

  it("a name that is not a resume or cover upload name still works without a purpose, as before", async () => {
    expect((await handleExtFile(upload("resume.md", JOB, ""), cfg)).status).toBe(200);
    expect((await handleExtFile(upload("resume.md", JOB, "&purpose=view"), cfg)).status).toBe(200);
  });

  it("an allowlisted name that is not in the job's materials is a 404", async () => {
    setJob({ materials: [COVER_TXT] });
    expect((await handleExtFile(upload(RESUME), cfg)).status).toBe(404);
  });

  it("an unknown job or a malformed job id is a 404", async () => {
    expect((await handleExtFile(upload(RESUME, "2026-10-12-nobody-here"), cfg)).status).toBe(404);
    expect((await handleExtFile(upload(RESUME, "../x"), cfg)).status).toBe(404);
  });

  it("an unknown purpose is a 400", async () => {
    const res = await handleExtFile(upload(RESUME, JOB, "&purpose=download"), cfg);
    expect(res.status).toBe(400);
  });

  it("refuses a job that is not tailored, with a stable code", async () => {
    for (const status of ["pursue", "scored", "applied", "found"]) {
      setJob({ status });
      const res = await handleExtFile(upload(RESUME), cfg);
      expect(res.status, status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "not-tailored" });
    }
  });

  it("refuses when the record readiness is not clear and lists what is missing", async () => {
    setJob({ record_missing_no_cover: ["resume PDF (Jordan-Example-Resume-*.pdf)"] });
    const res = await handleExtFile(upload(RESUME), cfg);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "not-ready", missing: ["resume PDF (Jordan-Example-Resume-*.pdf)"] });
  });

  it("a missing cover alone does not stop the resume (cover: none is legitimate)", async () => {
    setJob({ record_missing: ["exactly one *-Cover-Letter-*.txt required (found 0)"], record_missing_no_cover: [] });
    expect((await handleExtFile(upload(RESUME), cfg)).status).toBe(200);
  });

  it("refuses until the case-study link is live, with the merge reminder and without the token", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ status: 404, headers: { get: () => null } })));
    resetLinkLiveCache();
    for (const name of [RESUME, COVER_TXT]) {
      const res = await handleExtFile(upload(name), cfg);
      expect(res.status).toBe(409);
      const text = await res.text();
      expect(JSON.parse(text)).toMatchObject({ code: "link-not-live" });
      expect(JSON.parse(text).error).toContain(MERGE_REMINDER);
      expect(text).not.toContain(TOKEN);
    }
  });

  it("refuses a tailored job with no case-study link at all", async () => {
    setJob({ link_token: null });
    const res = await handleExtFile(upload(RESUME), cfg);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "link-not-live" });
  });

  describe("with the site on but no company link active anywhere (site_url null, site_on true)", () => {
    it("still refuses link-not-live and fetches nothing: null site_url is not the same as the site being off", async () => {
      const probe = live();
      vi.stubGlobal("fetch", probe);
      data = { ...data, site_url: null, site_on: true, jobs: [jobRow({ link_token: null })] };
      resetDataCache();
      for (const name of [RESUME, COVER_TXT, COVER_PDF]) {
        const res = await handleExtFile(upload(name), cfg);
        expect(res.status, name).toBe(409);
        expect(await res.json(), name).toMatchObject({ code: "link-not-live" });
      }
      expect(probe).not.toHaveBeenCalled();
    });

    it("refuses when the payload says nothing about the site (an older jf): fail closed", async () => {
      data = { ...data, site_url: null, jobs: [jobRow({ link_token: null })] };
      resetDataCache();
      expect(await (await handleExtFile(upload(RESUME), cfg)).json()).toMatchObject({ code: "link-not-live" });
    });
  });

  describe("with the site off (site_on false: site_url null in owner.yaml)", () => {
    const siteOff = (over: Record<string, unknown> = {}) => {
      data = { ...data, site_url: null, site_on: false, jobs: [jobRow({ link_token: null, ...over })] };
      resetDataCache();
    };

    it("needs no case-study link: a tailored job with clear readiness is served, and nothing is fetched", async () => {
      const probe = live();
      vi.stubGlobal("fetch", probe);
      siteOff();
      for (const name of [RESUME, COVER_TXT, COVER_PDF]) {
        const res = await handleExtFile(upload(name), cfg);
        expect(res.status, name).toBe(200);
        expect(await res.text()).toBe(name === COVER_TXT ? "Dear team" : bodyOf(name));
      }
      expect(probe).not.toHaveBeenCalled();
    });

    it("still refuses a job that is not tailored, or whose readiness is not clear", async () => {
      siteOff({ status: "pursue" });
      expect(await (await handleExtFile(upload(RESUME), cfg)).json()).toMatchObject({ code: "not-tailored" });
      siteOff({ record_missing_no_cover: ["resume PDF (Jordan-Example-Resume-*.pdf)"] });
      expect(await (await handleExtFile(upload(RESUME), cfg)).json()).toMatchObject({ code: "not-ready" });
    });

    it("still refuses a file that is not a plain PDF", async () => {
      siteOff();
      writeFileSync(path.join(cfg.root, "tracker", "jobs", JOB, RESUME), "not a pdf");
      expect(await (await handleExtFile(upload(RESUME), cfg)).json()).toMatchObject({ code: "bad-file" });
    });
  });

  it("a network failure of the live check is a refusal that never carries the fetch error text", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error(`boom https://site.example/c/${TOKEN}`); }));
    resetLinkLiveCache();
    const res = await handleExtFile(upload(RESUME), cfg);
    const text = await res.text();
    expect(res.status).toBe(409);
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain("boom");
  });

  it("refuses a file over the size cap", async () => {
    writeFileSync(path.join(cfg.root, "tracker", "jobs", JOB, RESUME), Buffer.alloc(11 * 1024 * 1024));
    const res = await handleExtFile(upload(RESUME), cfg);
    expect(res.status).toBe(413);
  });

  it("refuses a .pdf whose bytes are not a PDF, with a stable code and no bytes", async () => {
    writeFileSync(path.join(cfg.root, "tracker", "jobs", JOB, RESUME), "<html>not a pdf</html>");
    const res = await handleExtFile(upload(RESUME), cfg);
    const text = await res.text();
    expect(res.status).toBe(409);
    expect(JSON.parse(text)).toMatchObject({ code: "bad-file" });
    expect(text).not.toContain("not a pdf");
  });

  it("a file that cannot be read is told apart from one that is not a plain PDF: its own message, the same stable code", async () => {
    const file = path.join(cfg.root, "tracker", "jobs", JOB, RESUME);
    chmodSync(file, 0o000);
    const unreadable = await handleExtFile(upload(RESUME), cfg);
    chmodSync(file, 0o644);
    writeFileSync(file, "<html>not a pdf</html>");
    const notPdf = await handleExtFile(upload(RESUME), cfg);
    expect(unreadable.status).toBe(409);
    expect(notPdf.status).toBe(409);
    const [a, b] = [await unreadable.json(), await notPdf.json()];
    expect(a).toMatchObject({ code: "bad-file" });
    expect(b).toMatchObject({ code: "bad-file" });
    expect(a.error).toMatch(/could not be read/i);
    expect(a.error).not.toMatch(/not a plain PDF/i);
    expect(b.error).toMatch(/not a plain PDF/i);
  });

  it("does not check magic bytes on the text cover letter", async () => {
    expect((await handleExtFile(upload(COVER_TXT), cfg)).status).toBe(200);
  });

  it("refuses a symlink named like a cover letter even when it points at a real PDF inside the job folder", async () => {
    const dir = path.join(cfg.root, "tracker", "jobs", JOB);
    writeFileSync(path.join(dir, "elsewhere.pdf"), "%PDF-1.4 other");
    const link = path.join(dir, COVER_PDF);
    rmSync(link);
    symlinkSync(path.join(dir, "elsewhere.pdf"), link);
    const res = await handleExtFile(upload(COVER_PDF), cfg);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "bad-file" });
    expect((await handleExtFile(upload(RESUME), cfg)).status).toBe(200); // a regular file next to it is untouched
  });

  it("is 403 without the pair token, and does not look at the tracker", async () => {
    const bare = new Request(`${BASE}/api/ext/file?job=${JOB}&name=${RESUME}&purpose=upload`, { method: "POST", headers: { host: `127.0.0.1:${PORT}`, origin: EXT_ORIGIN } });
    expect((await handleExtFile(bare, cfg)).status).toBe(403);
  });
});

describe("POST /api/ext/link-check", () => {
  let cfg: ReturnType<typeof testConfig>;
  let fetchMock: ReturnType<typeof live>;
  const req = (body: unknown, headers: Record<string, string> = {}) =>
    new Request(`${BASE}/api/ext/link-check`, {
      method: "POST", body: JSON.stringify(body),
      headers: { host: `127.0.0.1:${PORT}`, origin: EXT_ORIGIN, "x-jf-pair-token": PAIR_TOKEN, "content-type": "application/json", ...headers },
    });

  beforeEach(() => {
    cfg = testConfig();
    Object.assign(process.env, {
      JF_ROOT: cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: String(PORT), JF_LOCAL_UI_TOKEN: UI_TOKEN,
      JF_LOCAL_PAIR_TOKEN_FILE: cfg.pairTokenFile, JF_LOCAL_REPO: cfg.root,
    });
    fetchMock = live();
    vi.stubGlobal("fetch", fetchMock);
    resetEnumsCache();
    resetDataCache();
    resetLinkLiveCache();
    const data = { generated_at: "x", enums: { statuses: [], channels: [], apply_methods: [] }, contacts: [], bank: [], candidates: [], ignored: [], site_url: "https://site.example", owner: { display_name: "Jordan Example", file_stem: "Jordan-Example" }, jobs: [jobRow()] };
    setJfRunner(async (args) => (args[0] === "local-data" ? ok(JSON.stringify(data)) : ok("")));
  });
  afterEach(() => {
    setJfRunner(null);
    resetDataCache();
    resetLinkLiveCache();
    vi.unstubAllGlobals();
  });

  it("answers a boolean and a short reason, bypassing the cache every time, and never the token", async () => {
    const first = await handleExtLinkCheck(req({ job: JOB }), cfg);
    const text = await first.text();
    expect(first.status).toBe(200);
    expect(JSON.parse(text)).toEqual({ live: true, reason: "live" });
    expect(text).not.toContain(TOKEN);
    await handleExtLinkCheck(req({ job: JOB }), cfg);
    expect(fetchMock).toHaveBeenCalledTimes(4); // two HEADs per check: Check again is never served from the cache
  });

  it("site off: answers that the site is off and makes no request", async () => {
    const off = { generated_at: "x", enums: { statuses: [], channels: [], apply_methods: [] }, contacts: [], bank: [], candidates: [], ignored: [], site_url: null, site_on: false, owner: { display_name: "Jordan Example", file_stem: "Jordan-Example" }, jobs: [jobRow()] };
    setJfRunner(async (args) => (args[0] === "local-data" ? ok(JSON.stringify(off)) : ok("")));
    resetDataCache();
    const res = await handleExtLinkCheck(req({ job: JOB }), cfg);
    expect(await res.json()).toEqual({ live: false, reason: "the case-study site is off" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports not live with the reason when the site does not answer 200", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ status: 404, headers: { get: () => null } })));
    const res = await handleExtLinkCheck(req({ job: JOB }), cfg);
    expect(await res.json()).toEqual({ live: false, reason: "case-study page not live (HTTP 404)" });
  });

  it("rejects a bad body, a bad job id and an unknown job; needs the pair token", async () => {
    expect((await handleExtLinkCheck(req({ job: JOB, extra: 1 }), cfg)).status).toBe(400);
    expect((await handleExtLinkCheck(req({ job: "../x" }), cfg)).status).toBe(400);
    expect((await handleExtLinkCheck(req({ job: "2026-10-12-nobody-here" }), cfg)).status).toBe(404);
    expect((await handleExtLinkCheck(req({ job: JOB }, { "x-jf-pair-token": "nope-nope-nope-nope-nope-nope-nope" }), cfg)).status).toBe(403);
  });
});
