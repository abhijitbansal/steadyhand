import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetEnumsCache } from "./actions";
import { csrfToken, uiCookieName } from "./auth";
import { resetDataCache } from "./data";
import { handleRecord } from "./ext";
import { ExtError } from "./ext-input";
import { EXTENSION_ID } from "./extension-id";
import { setJfRunner, type JfResult, type JfRunOptions } from "./jf";
import { handleRecordApplication } from "./record-route";
import { PAIR_TOKEN, PORT, UI_TOKEN, testConfig } from "./test-support";

let gateBusy: string | null = null;
const planCancels: string[] = []; // the jobs whose form plan the record stopped, in order
vi.mock("./runner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./runner")>();
  return { ...actual, cancelFormPlanOfJob: (job: string) => { planCancels.push(job); return actual.cancelFormPlanOfJob(job); }, withWriteGate: ((work, busy) => (gateBusy === null ? actual.withWriteGate(work, busy) : busy(gateBusy))) as typeof actual.withWriteGate };
});

let parseFailure: ExtError | null = null;
vi.mock("./ext-input", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./ext-input")>();
  return { ...actual, parseRecordBody: ((...args) => { if (parseFailure) throw parseFailure; return actual.parseRecordBody(...args); }) as typeof actual.parseRecordBody };
});

const JOB = "2026-10-12-acme-ai-vp-engineering";
const BASE = `http://127.0.0.1:${PORT}`;
const EXT_ORIGIN = `chrome-extension://${EXTENSION_ID}`;
const RESUME = "Jordan-Example-Resume-Acme.pdf";
const COVER_PDF = "Jordan-Example-Cover-Letter-Acme.pdf";
const COVER_TXT = "Jordan-Example-Cover-Letter-Acme.txt";
const FORM = "https://boards.greenhouse.io/acme/jobs/1";
const ENUMS = { statuses: ["pursue", "tailored", "applied"], channels: ["ats-form"], apply_methods: ["ats", "email"] };
const ok = (stdout = ""): JfResult => ({ code: 0, stdout, stderr: "" });

function jobRow(over: Record<string, unknown> = {}) {
  return {
    id: JOB, company: "Acme", title: "VP", status: "tailored", score: 80, score_band: "high", found: "2026-10-01", applied_on: null,
    next_action: null, next_action_due: null, location: null, remote: null, apply_method: null, apply_url: FORM,
    ats: "greenhouse", comp_posted: null, urls: [], contacts: [], score_reasons: [], messages: [],
    materials: [RESUME, COVER_PDF, COVER_TXT, "job.md", "resume.md"], record_missing: [], record_missing_no_cover: [], fields: null,
    link_token: null, ...over,
  };
}

type Call = { args: readonly string[]; opts?: JfRunOptions };

describe("manager and panel record routes", () => {
  let cfg: ReturnType<typeof testConfig>;
  let data: Record<string, unknown>;
  let calls: Call[];
  let written: Record<string, unknown> | null;
  let tempFile: string;
  let applyResult: JfResult;
  let cancelledWhenRecorded: string[] | null;

  beforeEach(() => {
    cfg = testConfig();
    mkdirSync(path.join(cfg.root, "tracker", "jobs", JOB), { recursive: true });
    writeFileSync(path.join(cfg.root, "tracker", "jobs", JOB, "job.md"), "---\n---\n");
    Object.assign(process.env, {
      JF_ROOT: cfg.root, JF_PYTHON: "python3", JF_LOCAL_PORT: String(PORT), JF_LOCAL_UI_TOKEN: UI_TOKEN,
      JF_LOCAL_PAIR_TOKEN_FILE: cfg.pairTokenFile, JF_LOCAL_REPO: cfg.root,
    });
    data = { generated_at: "x", enums: ENUMS, contacts: [], bank: [], candidates: [], ignored: [], site_url: null, owner: { display_name: "Jordan Example", file_stem: "Jordan-Example" }, jobs: [jobRow()] };
    calls = [];
    written = null;
    tempFile = "";
    gateBusy = null;
    parseFailure = null;
    planCancels.length = 0;
    cancelledWhenRecorded = null;
    applyResult = ok(`applied: ${JOB} (ats)\n0 problem(s)\ngit add tracker/jobs/${JOB}\n`);
    setJfRunner(async (args, opts) => {
      calls.push({ args, opts });
      if (args[0] === "local-data") return ok(JSON.stringify(data));
      if (args[0] === "apply-record") {
        cancelledWhenRecorded = [...planCancels];
        tempFile = args[args.indexOf("--fields-file") + 1];
        written = JSON.parse(readFileSync(tempFile, "utf8")) as Record<string, unknown>;
        return applyResult;
      }
      return ok("0 problem(s)\n");
    });
    resetEnumsCache();
    resetDataCache();
  });
  afterEach(() => {
    setJfRunner(null);
    resetEnumsCache();
    resetDataCache();
    gateBusy = null;
  });

  const jfCalls = (name: string) => calls.filter((c) => c.args[0] === name);
  const setJob = (over: Record<string, unknown>) => {
    data = { ...data, jobs: [jobRow(over)] };
    resetDataCache();
  };
  const goodBody = (over: Record<string, unknown> = {}) => ({
    job: JOB, method: "ats", ats: "greenhouse", cover: "file", form_url: FORM, resume: RESUME, cover_file: COVER_PDF, confirm: true, ...over,
  });
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    new Request(`${BASE}/api/record`, {
      method: "POST", body: JSON.stringify(body),
      headers: { host: `127.0.0.1:${PORT}`, origin: BASE, "content-type": "application/json", cookie: `${uiCookieName(PORT)}=${UI_TOKEN}`, "x-jf-csrf": csrfToken(cfg), ...headers },
    });
  const record = (body: unknown) => handleRecordApplication(post(body), cfg);

  describe("POST /api/record", () => {
    it("runs jf apply-record with via manager and records the resume row and the cover row of the files-only shape", async () => {
      const res = await record(goodBody());
      expect(res.status).toBe(200);
      const json = (await res.json()) as { ok: boolean; lines: string[]; validate: number };
      expect(json).toMatchObject({ ok: true, validate: 0 });
      expect(json.lines.join("\n")).toContain("applied:");
      expect(json.lines.join("\n")).not.toContain("git add");
      const call = jfCalls("apply-record")[0];
      expect(call.args.slice(0, 2)).toEqual(["apply-record", JOB]);
      expect(call.args[call.args.indexOf("--method") + 1]).toBe("ats");
      expect(call.opts?.via).toBe("manager");
      expect(written).toEqual({
        ats: "greenhouse", form_url: FORM, cover_letter: "file", save_link: false,
        fields: [
          { label: "Resume", type: "file", value: RESUME, source: "user", read_back: false },
          { label: "Cover letter", type: "file", value: COVER_PDF, source: "user", read_back: false },
        ],
      });
      expect(existsSync(tempFile)).toBe(false);
    });

    it("cover none sends the resume row alone and is held to the no-cover missing list", async () => {
      setJob({ record_missing: ["exactly one *-Cover-Letter-*.txt required (found 0)"], record_missing_no_cover: [] });
      expect((await record(goodBody({ cover: "none", cover_file: undefined }))).status).toBe(200);
      expect(written).toMatchObject({ cover_letter: "none", fields: [{ label: "Resume", value: RESUME }] });
      expect((written as { fields: unknown[] }).fields).toHaveLength(1);
      setJob({ record_missing_no_cover: ["resume PDF (Jordan-Example-Resume-*.pdf)"] });
      const res = await record(goodBody({ cover: "none", cover_file: undefined }));
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ ok: false, missing: ["resume PDF (Jordan-Example-Resume-*.pdf)"] });
    });

    it("cover pasted sends the resume row and says pasted", async () => {
      expect((await record(goodBody({ cover: "pasted", cover_file: undefined }))).status).toBe(200);
      expect(written).toMatchObject({ cover_letter: "pasted" });
      expect((written as { fields: unknown[] }).fields).toHaveLength(1);
    });

    it("typed answers follow the file rows as user rows that were not read back", async () => {
      const answers = [{ label: "Why this role?", value: "I like building teams." }];
      expect((await record(goodBody({ answers }))).status).toBe(200);
      const fields = (written as { fields: unknown[] }).fields;
      expect(fields).toHaveLength(3);
      expect(fields[2]).toEqual({ label: "Why this role?", type: "text", value: "I like building teams.", source: "user", read_back: false });
    });

    it("stops the job's form plan once jf apply-record has written (the record clears the plan folder), and not for a record that is refused first or that jf refuses", async () => {
      expect((await record(goodBody())).status).toBe(200);
      expect(cancelledWhenRecorded).toEqual([]); // not before jf writes
      expect(planCancels).toEqual([JOB]);
      planCancels.length = 0;
      setJob({ status: "applied" });
      expect((await record(goodBody())).status).toBe(409);
      expect(planCancels).toEqual([]);
      setJob({});
      applyResult = { code: 2, stdout: "", stderr: "error: refused\n" };
      expect((await record(goodBody())).status).toBe(422);
      expect(planCancels).toEqual([]);
    });

    it("a job still missing files for the chosen cover mode is 409 with the list, and jf is not run", async () => {
      setJob({ record_missing: ["exactly one *-Cover-Letter-*.txt required (found 0)"] });
      const res = await record(goodBody());
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ ok: false, missing: ["exactly one *-Cover-Letter-*.txt required (found 0)"] });
      expect(jfCalls("apply-record")).toHaveLength(0);
    });

    it.each(["applied", "screen", "interview", "offer", "rejected", "withdrawn"])("a job at %s is already recorded: 409 and jf is not run", async (status) => {
      setJob({ status });
      const res = await record(goodBody());
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ ok: false, code: "already-recorded", error: "This application is already recorded." });
      expect(jfCalls("apply-record")).toHaveLength(0);
    });

    it.each(["found", "scored", "pursue", "skip"])("a job at %s is not tailored: 409 before jf runs (jf never records from there)", async (status) => {
      setJob({ status });
      const res = await record(goodBody());
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ ok: false, code: "not-tailored", error: "Approve the documents first: only a tailored job can be recorded." });
      expect(jfCalls("apply-record")).toHaveLength(0);
    });

    it("two POSTs at once: one records, the other finds the job already recorded inside the write queue and gets 409", async () => {
      setJfRunner(async (args, opts) => {
        calls.push({ args, opts });
        if (args[0] === "local-data") return ok(JSON.stringify(data));
        if (args[0] === "apply-record") {
          data = { ...data, jobs: [jobRow({ status: "applied" })] };
          return applyResult;
        }
        return ok("0 problem(s)\n");
      });
      const results = await Promise.all([record(goodBody()), record(goodBody())]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(jfCalls("apply-record")).toHaveLength(1);
      const refused = results.find((r) => r.status === 409);
      expect(await refused?.json()).toMatchObject({ ok: false, code: "already-recorded" });
    });

    it("keeps an ExtError's own status instead of flattening it to 400", async () => {
      parseFailure = new ExtError(422, "form_url is not allowed");
      const res = await record(goodBody());
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({ ok: false, error: "form_url is not allowed" });
    });

    it("a resume or cover file that is not in the job's materials or not a resume or cover name is a 400", async () => {
      for (const over of [
        { resume: "Jordan-Example-Resume-Other.pdf" }, { resume: "job.md" }, { resume: "resume.md" }, { resume: COVER_PDF },
        { cover_file: "Jordan-Example-Cover-Letter-Other.pdf" }, { cover_file: "resume.md" }, { cover_file: RESUME }, { cover_file: undefined },
        { cover: "none" }, { cover: "pasted" },
      ]) {
        const res = await record(goodBody(over));
        expect(res.status, JSON.stringify(over)).toBe(400);
      }
      expect(jfCalls("apply-record")).toHaveLength(0);
    });

    it("rejects a bad address, an unknown key, a bad method, a bad ATS and too many answers", async () => {
      const many = Array.from({ length: 21 }, (_, i) => ({ label: `Q${i}`, value: "a" }));
      for (const over of [
        { form_url: "ftp://x" }, { form_url: undefined }, { form_url: "https://user:pw@boards.greenhouse.io/x" }, { extra: 1 }, { method: "carrier-pigeon" },
        { ats: "myspace" }, { answers: many }, { answers: [{ label: "", value: "x" }] }, { answers: [{ label: "Q", value: "[withheld: comp]" }] },
        { answers: [{ label: "Q", value: "x", extra: 1 }] }, { answers: "no" },
      ]) {
        expect((await record(goodBody(over))).status, JSON.stringify(over)).toBe(400);
      }
      expect(jfCalls("apply-record")).toHaveLength(0);
    });

    it("needs confirm: true", async () => {
      expect((await record(goodBody({ confirm: undefined }))).status).toBe(400);
      expect((await record(goodBody({ confirm: false }))).status).toBe(400);
      expect((await record(goodBody({ confirm: "true" }))).status).toBe(400);
      expect(jfCalls("apply-record")).toHaveLength(0);
    });

    it("an unknown job is 404 and a malformed job is 400", async () => {
      expect((await record(goodBody({ job: "2026-10-12-nobody-here" }))).status).toBe(404);
      expect((await record(goodBody({ job: "../x" }))).status).toBe(400);
    });

    it("answers 409 with the busy text while a run holds the write gate", async () => {
      gateBusy = "Claude is working on another job. Wait for it to finish.";
      const res = await record(goodBody());
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ ok: false, error: "Claude is working on another job. Wait for it to finish." });
      expect(jfCalls("apply-record")).toHaveLength(0);
    });

    it("maps a jf refusal to 422 with masked lines only", async () => {
      applyResult = { code: 2, stdout: "", stderr: `error: fields: row Salary 100000 and token ${"A".repeat(40)} invalid` };
      const res = await record(goodBody());
      expect(res.status).toBe(422);
      const text = await res.text();
      expect(JSON.parse(text)).toMatchObject({ ok: false, error: "jf rejected the record" });
      expect(text).not.toContain("100000");
      expect(text).not.toContain("A".repeat(40));
    });

    it("jf validate findings (exit 1) are ok with validate 1", async () => {
      applyResult = { code: 1, stdout: `applied: ${JOB} (ats)\n2 problem(s)\n`, stderr: "" };
      expect(await (await record(goodBody())).json()).toMatchObject({ ok: true, validate: 1 });
    });

    it("is refused without the UI session cookie or the csrf header, and runs nothing", async () => {
      expect((await handleRecordApplication(post(goodBody(), { cookie: "" }), cfg)).status).toBe(403);
      expect((await handleRecordApplication(post(goodBody(), { "x-jf-csrf": "nope" }), cfg)).status).toBe(403);
      expect(jfCalls("apply-record")).toHaveLength(0);
    });
  });

  describe("pin: the panel's POST /api/ext/record takes a files-only body, no server change needed", () => {
    const extPost = (body: unknown) =>
      new Request(`${BASE}/api/ext/record`, {
        method: "POST", body: JSON.stringify(body),
        headers: { host: `127.0.0.1:${PORT}`, origin: EXT_ORIGIN, "x-jf-pair-token": PAIR_TOKEN, "content-type": "application/json" },
      });
    const panelBody = (over: Record<string, unknown> = {}) => ({
      job: JOB, method: "ats", ats: "workday", form_url: FORM, cover_letter: "none", save_link: false,
      fields: [{ label: "Resume", type: "file", value: RESUME, source: "user", read_back: false }], ...over,
    });

    it("accepts the single resume row and a typed answer row", async () => {
      expect((await handleRecord(extPost(panelBody()), cfg)).status).toBe(200);
      expect(written).toMatchObject({ cover_letter: "none", save_link: false });
      const fields = [...panelBody().fields, { label: "Why us?", type: "text", value: "Because", source: "user", read_back: false }];
      expect((await handleRecord(extPost(panelBody({ fields })), cfg)).status).toBe(200);
    });

    it("the panel's record stops the job's form plan once jf apply-record has written too", async () => {
      expect((await handleRecord(extPost(panelBody()), cfg)).status).toBe(200);
      expect(cancelledWhenRecorded).toEqual([]);
      expect(planCancels).toEqual([JOB]);
    });

    it("keeps an empty fields list a 400", async () => {
      expect((await handleRecord(extPost(panelBody({ fields: [] })), cfg)).status).toBe(400);
    });
  });
});
