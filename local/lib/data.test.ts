import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getData, resetDataCache, toShared, treeStamp } from "./data";
import { setJfRunner, runJf, type JfResult } from "./jf";
import { stageView } from "./stages";
import { ENUMS } from "./stages-fixture";
import { APPLIED_STAGES, CLOSED_STAGE, PRE_TAILOR_STAGE, PURSUE_STATUS, TAILORED_STATUS } from "./timeline";
import { LOCAL_JOB_KEYS, type LocalData, type LocalJob } from "./types";

const REPO = path.resolve(__dirname, "..", "..");
const ok = (stdout: string): JfResult => ({ code: 0, stdout, stderr: "" });

function job(id: string, over: Partial<LocalJob> = {}): LocalJob {
  return {
    id, company: "Acme", title: "VP", status: "applied", score: 80, score_band: "pursue", found: "2026-10-01", applied_on: "2026-10-05",
    next_action: "follow up", next_action_due: "2026-10-20", location: "Remote", remote: "remote-us", apply_method: "ats", apply_url: "https://x.example/apply",
    apply_url_source: "posting", apply_url_suggested: null, links_withheld: false, jd_empty: false, jd_fetchable: false, ats: "ashby", comp_posted: "$1 to $2", sources: ["ats"], urls: ["https://x.example"], contacts: ["sam"], score_reasons: ["match: a"],
    messages: [{ file: "m.md", date: "2026-10-05", direction: "out", channel: "email", counterpart: "Sam", subject: "Hi", body: "private body" }],
    materials: ["resume.pdf"], record_missing: ["x"], record_missing_no_cover: [], fields: [{ label: "Name", type: "text", value: "Jordan", source: "bank", read_back: true, canonical_key: "full-name" }],
    link_token: "SECRETlinkTOKENabcdefghij",
    history: [{ date: "2026-10-05", kind: "dismissed", via: "panel", note: "SECRETnoteTEXT", action: "SECRETactionTEXT", due: null, index: 0, can_undo: true }],
    timeline: {
      documents: { files: 0, draft_files: 0, resume_pdf: false, cover_text: false, newest_on: null, resume_version: null },
      form: { rows: 0, by_source: { bank: 0, user: 0, generated: 0, assumed: 0 }, read_back: 0, recorded_on: null },
      responses: { received: 0, sent: 0, last_received_on: null, last_sent_on: null },
    },
    ...over,
  };
}

function bundle(jobs: LocalJob[]): LocalData {
  return {
    generated_at: "2026-10-21T00:00:00+00:00",
    enums: { ...ENUMS, statuses: ["applied"], channels: ["email"], apply_methods: ["ats"] },
    site_url: "https://build.example.com", owner: { display_name: "Jordan Example", file_stem: "Jordan-Example" }, jobs, contacts: [], bank: [], search_scope: { criteria: [], companies: [], unreadable: false }, candidates: [], candidates_unreadable: 0, ignored: [], ignored_unreadable: false,
  };
}

describe("toShared", () => {
  it("toShared drops owner-only fields", () => {
    const shared = toShared(bundle([job("2026-10-01-acme-vp")]));
    expect(shared.generated_at).toBe("2026-10-21T00:00:00+00:00");
    expect(Object.keys(shared.jobs[0]).sort()).toEqual(
      ["applied_on", "company", "found", "id", "next_action", "next_action_due", "score", "score_band", "status", "title"],
    );
    const text = JSON.stringify(shared);
    for (const secret of ["private body", "Jordan", "resume.pdf", "x.example", "sam", "SECRETlinkTOKEN", "SECRETnoteTEXT", "SECRETactionTEXT", "history", "build.example.com"]) expect(text).not.toContain(secret);
  });

  it("drops the link origin and the suggested link", () => {
    const planted = job("2026-10-01-acme-vp", { apply_url_source: "search", apply_url_suggested: "https://PLANTED-SUGGESTION.example/apply" });
    const shared = toShared(bundle([planted]));
    expect(Object.keys(shared.jobs[0])).not.toContain("apply_url_source");
    expect(Object.keys(shared.jobs[0])).not.toContain("apply_url_suggested");
    const text = JSON.stringify(shared);
    for (const secret of ["PLANTED-SUGGESTION", "search", "apply_url"]) expect(text).not.toContain(secret);
  });

  it("keeps null scores and due dates as null", () => {
    const shared = toShared(bundle([job("2026-10-01-acme-vp", { score: null, score_band: null, next_action_due: null, next_action: null })]));
    expect(shared.jobs[0]).toMatchObject({ score: null, score_band: null, next_action_due: null, next_action: null });
  });
});

describe("getData", () => {
  let root: string;
  let calls: string[][];
  beforeEach(() => {
    resetDataCache();
    root = mkdtempSync(path.join(tmpdir(), "jf-data-"));
    mkdirSync(path.join(root, "tracker", "jobs", "2026-10-01-acme-vp"), { recursive: true });
    writeFileSync(path.join(root, "tracker", "jobs", "2026-10-01-acme-vp", "job.md"), "a");
    Object.assign(process.env, { JF_ROOT: root, JF_PYTHON: "python3", JF_LOCAL_PORT: "4827", JF_LOCAL_UI_TOKEN: "t", JF_LOCAL_PAIR_TOKEN_FILE: "/x", JF_LOCAL_REPO: root });
    calls = [];
  });
  afterEach(() => {
    setJfRunner(null);
    resetDataCache();
  });

  function stub(result: JfResult = ok(JSON.stringify(bundle([job("2026-10-01-acme-vp")])))) {
    setJfRunner(async (args) => {
      calls.push([...args]);
      return result;
    });
  }

  it("getData caches until a tracker file changes", async () => {
    stub();
    const first = await getData();
    const second = await getData();
    expect(calls).toEqual([["local-data"]]);
    expect(second).toBe(first);
    const file = path.join(root, "tracker", "jobs", "2026-10-01-acme-vp", "job.md");
    const later = new Date(Date.now() + 5_000);
    writeFileSync(file, "changed");
    utimesSync(file, later, later);
    await getData();
    expect(calls).toHaveLength(2);
  });

  it("a new file or a new job folder invalidates the cache", async () => {
    stub();
    await getData();
    const later = new Date(Date.now() + 10_000);
    const dir = path.join(root, "tracker", "jobs", "2026-10-02-new-job");
    mkdirSync(dir);
    utimesSync(dir, later, later);
    await getData();
    expect(calls).toHaveLength(2);
  });

  it("the answer bank is part of the stamp", async () => {
    stub();
    mkdirSync(path.join(root, "profile"));
    const bank = path.join(root, "profile", "answer-bank.yaml");
    writeFileSync(bank, "a");
    await getData();
    const later = new Date(Date.now() + 5_000);
    utimesSync(bank, later, later);
    await getData();
    expect(calls).toHaveLength(2);
  });

  it("getData throws with stderr when local-data exits 2", async () => {
    stub({ code: 2, stdout: "", stderr: "local-data audit failed: bundle.jobs[0]: money amount" });
    await expect(getData()).rejects.toThrow(/local-data audit failed/);
  });

  it("does not cache a failure", async () => {
    stub({ code: 2, stdout: "", stderr: "boom" });
    await expect(getData()).rejects.toThrow();
    stub();
    await expect(getData()).resolves.toBeTruthy();
  });

  it("a job row without jd_empty (an older jf) reads as false", async () => {
    const { jd_empty: _omitted, ...older } = job("2026-10-01-acme-vp", { jd_empty: true });
    stub(ok(JSON.stringify(bundle([older as unknown as LocalJob]))));
    const data = await getData();
    expect(data.jobs[0].jd_empty).toBe(false);
  });

  it("jd_fetchable reads as false unless jf sent true, so an older jf is never asked to fetch a posting", async () => {
    const { jd_fetchable: _omitted, ...older } = job("2026-10-01-acme-vp", { jd_empty: true });
    stub(ok(JSON.stringify(bundle([older as unknown as LocalJob, job("2026-10-02-beta-vp", { jd_empty: true, jd_fetchable: true })]))));
    expect((await getData()).jobs.map((row) => row.jd_fetchable)).toEqual([false, true]);
  });

  it("a job row that sends jd_empty keeps it", async () => {
    stub(ok(JSON.stringify(bundle([job("2026-10-01-acme-vp", { jd_empty: true })]))));
    expect((await getData()).jobs[0].jd_empty).toBe(true);
  });

  it("rejects output that is not the expected shape", async () => {
    stub(ok("not json"));
    await expect(getData()).rejects.toThrow();
    stub(ok(JSON.stringify({ jobs: "nope" })));
    await expect(getData()).rejects.toThrow();
  });
});

describe("treeStamp", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "jf-stamp-"));
  });

  it("is 0 when there is nothing to stat", async () => {
    expect(await treeStamp(root)).toBe(0);
  });

  it("takes the newest mtime under tracker/ and skips node_modules and .git", async () => {
    const dir = path.join(root, "tracker", "jobs", "j");
    mkdirSync(path.join(dir, "node_modules"), { recursive: true });
    mkdirSync(path.join(dir, ".git"), { recursive: true });
    const file = path.join(dir, "job.md");
    writeFileSync(file, "x");
    const t1 = new Date("2026-01-01T00:00:00Z");
    const t2 = new Date("2030-01-01T00:00:00Z");
    for (const p of [file, dir, path.join(root, "tracker", "jobs"), path.join(root, "tracker")]) utimesSync(p, t1, t1);
    expect(await treeStamp(root)).toBe(t1.getTime());
    const ignored = path.join(dir, "node_modules", "x");
    writeFileSync(ignored, "x");
    utimesSync(ignored, t2, t2);
    utimesSync(path.join(dir, ".git"), t2, t2);
    expect(await treeStamp(root)).toBe(t1.getTime());
  });

  it("does not follow symlinks (a cycle terminates)", async () => {
    const dir = path.join(root, "tracker", "jobs");
    mkdirSync(dir, { recursive: true });
    symlinkSync(path.join(root, "tracker"), path.join(dir, "loop"));
    await expect(treeStamp(root)).resolves.toBeGreaterThan(0);
  });

  it("stops after a bounded number of entries", async () => {
    const dir = path.join(root, "tracker", "jobs");
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 60; i += 1) writeFileSync(path.join(dir, `f${i}`), "x");
    await expect(treeStamp(root, { maxEntries: 10 })).resolves.toBeGreaterThan(0);
  });
});

describe("LocalJob keys", () => {
  it("LocalJob keys equal the keys jf local-data emits", async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), "jf-keys-"));
    const ws = path.join(tmp, "ws");
    execFileSync("uv", ["run", "jf", "init", ws], { cwd: REPO, stdio: "ignore" });
    // The scaffold's bank holds no comp value: `jf local-data` reads the fictional one from the example private-answers file.
    process.env.JF_PRIVATE_ANSWERS = path.join(ws, "private-answers.example.yaml");
    Object.assign(process.env, { JF_ROOT: ws, JF_PYTHON: "python3", JF_LOCAL_PORT: "4827", JF_LOCAL_UI_TOKEN: "t", JF_LOCAL_PAIR_TOKEN_FILE: "/x", JF_LOCAL_REPO: REPO });
    // `python3` on PATH may lack the package deps: use uv's interpreter for the real bridge.
    const python = execFileSync("uv", ["run", "python", "-c", "import sys;print(sys.executable)"], { cwd: REPO }).toString().trim();
    process.env.JF_PYTHON = python;
    setJfRunner(null);
    const res = await runJf(["local-data"]);
    expect(res.code).toBe(0);
    const parsed = JSON.parse(res.stdout) as LocalData;
    expect(parsed.jobs.length).toBeGreaterThan(0);
    for (const j of parsed.jobs) expect(Object.keys(j).sort()).toEqual([...LOCAL_JOB_KEYS].sort());
    expect(Object.keys(parsed).sort()).toEqual(["bank", "candidates", "candidates_unreadable", "contacts", "enums", "generated_at", "ignored", "ignored_unreadable", "jobs", "owner", "search_scope", "site_on", "site_url"]);
    expect(parsed.site_url).toBeNull(); // the example workspace has no company links
    expect(parsed.site_on).toBe(false); // and its owner file has the site off
    // The stage map: the real command's map equals the copy the other tests use, and no real status falls outside it.
    expect(parsed.enums.stages).toEqual(ENUMS.stages);
    expect(parsed.enums.status_labels).toEqual(ENUMS.status_labels);
    expect(parsed.enums.transitions).toEqual(ENUMS.transitions);
    for (const status of parsed.enums.statuses) expect(stageView(status, parsed.enums).unknown, status).toBe(false);
    // The ids timeline.ts hard-codes exist in what the command emits (not only in the fixture copy).
    const emitted = parsed.enums.stages.map((s) => s.id);
    expect(emitted).toEqual(expect.arrayContaining([CLOSED_STAGE, PRE_TAILOR_STAGE, ...APPLIED_STAGES]));
    expect(stageView(TAILORED_STATUS, parsed.enums).stage?.id).toBe("pursuing");
    expect(stageView(PURSUE_STATUS, parsed.enums).stage?.id).toBe("pursuing");
    for (const j of parsed.jobs) expect(Object.keys(j.timeline).sort()).toEqual(["documents", "form", "responses"]);
    expect(parsed.jobs.every((j) => j.link_token === null)).toBe(true);
  }, 60_000);
});
