import { describe, expect, it, vi } from "vitest";
import { ATS_VENDORS } from "./field-enums";
import type { Post } from "./find-client";
import { MAX_RECORD_ANSWERS, canRecord, coverChoices, finalCoverPdf, finalResume, initialForm, recordBody, resumeFiles, submitRecord, type RecordForm } from "./record-form";
import { coverUpload, isUploadName, resumeUpload } from "./upload-gate";
import * as names from "./upload-names";

const STEM = "Jordan-Example";
const RESUME = "Jordan-Example-Resume-Acme.pdf";
const COVER_PDF = "Jordan-Example-Cover-Letter-Acme.pdf";
const COVER_TXT = "Jordan-Example-Cover-Letter-Acme.txt";
const FULL = [RESUME, COVER_PDF, COVER_TXT, "job.md", "resume.md"];
const job = (over: Record<string, unknown> = {}) => ({ id: "2026-10-12-acme-vp", status: "tailored", materials: FULL, ats: "greenhouse", apply_url: "https://boards.greenhouse.io/acme/jobs/1", urls: [], ...over });
const enums = { apply_methods: ["email", "ats", "referral"] };

describe("the file name patterns", () => {
  it("are the upload gate's patterns (the same functions), for the owner's file stem", () => {
    expect(resumeUpload).toBe(names.resumeUpload);
    expect(coverUpload).toBe(names.coverUpload);
    expect(resumeFiles([RESUME, COVER_PDF, "Other-Person-Resume-Acme.pdf"], STEM)).toEqual([RESUME]);
  });
  it("match nothing without an owner file (stem null)", () => {
    expect(resumeFiles(FULL, null)).toEqual([]);
    expect(finalResume(FULL, null)).toBeNull();
    expect(finalCoverPdf(FULL, null)).toBeNull();
    expect(coverChoices(FULL, null).map((c) => c.value)).toEqual(["pasted", "none"]);
    expect(initialForm(job(), enums, null)).toMatchObject({ resume: "", cover: "none" });
  });
});

describe("finalResume and finalCoverPdf (the job page's approved files)", () => {
  it("pick the first name that passes the upload gate's pattern, as the reveal route will accept it", () => {
    expect(finalResume(FULL, STEM)).toBe(RESUME);
    expect(finalCoverPdf(FULL, STEM)).toBe(COVER_PDF);
    expect(finalCoverPdf([RESUME, COVER_TXT], STEM)).toBeNull(); // a text cover is not the cover PDF
  });
  it("skip a name the gate refuses (a space, a name over 80 characters), so no button points at a file reveal would refuse", () => {
    const spaced = "Jordan-Example-Cover-Letter-Acme Corp.pdf";
    const long = `Jordan-Example-Resume-${"a".repeat(82)}.pdf`;
    for (const name of [spaced, long]) expect(isUploadName(name, STEM)).toBe(false);
    expect(finalCoverPdf([spaced], STEM)).toBeNull();
    expect(finalResume([long], STEM)).toBeNull();
    expect(finalCoverPdf([spaced, COVER_PDF], STEM)).toBe(COVER_PDF);
  });
});

describe("coverChoices", () => {
  it("offers the job's cover files, then pasted and none, when the folder holds the cover text", () => {
    expect(coverChoices(FULL, STEM)).toEqual([
      { value: COVER_PDF, label: COVER_PDF, disabled: false }, { value: COVER_TXT, label: COVER_TXT, disabled: false },
      { value: "pasted", label: "Pasted into the form", disabled: false }, { value: "none", label: "No cover letter", disabled: false },
    ]);
  });
  it("disables every cover file without the cover .txt (a cover file needs it)", () => {
    const choices = coverChoices([RESUME, COVER_PDF], STEM);
    expect(choices.filter((c) => c.value === COVER_PDF)).toEqual([{ value: COVER_PDF, label: COVER_PDF, disabled: true }]);
    expect(choices.find((c) => c.value === "none")?.disabled).toBe(false);
  });
});

describe("initialForm", () => {
  it("starts on the resume, the cover PDF, method ats, the job's ATS and its application address", () => {
    expect(initialForm(job(), enums, STEM)).toEqual({
      resume: RESUME, cover: COVER_PDF, method: "ats", ats: "greenhouse", formUrl: "https://boards.greenhouse.io/acme/jobs/1", answers: [], confirmed: false,
    });
  });
  it("defaults the cover to none when the folder has no cover .txt, and the ATS to custom when the job's is not a known vendor", () => {
    const form = initialForm(job({ materials: [RESUME, COVER_PDF], ats: "comeet" }), enums, STEM);
    expect(form.cover).toBe("none");
    expect(form.ats).toBe("custom");
    expect(ATS_VENDORS).toContain(form.ats);
  });
  it("prefills the address from the posting when the job has no application link, and leaves it empty when there is none", () => {
    expect(initialForm(job({ apply_url: null, urls: ["https://jobs.example.test/p/1"] }), enums, STEM).formUrl).toBe("https://jobs.example.test/p/1");
    expect(initialForm(job({ apply_url: null, urls: ["https://www.linkedin.com/jobs/view/1"] }), enums, STEM).formUrl).toBe("");
  });
  it("picks the first method when ats is not offered, and no resume when the folder holds none", () => {
    expect(initialForm(job(), { apply_methods: ["email"] }, STEM).method).toBe("email");
    expect(initialForm(job({ materials: [COVER_TXT] }), enums, STEM).resume).toBe("");
  });
});

describe("canRecord", () => {
  const ready = (over: Partial<RecordForm> = {}): RecordForm => ({ ...initialForm(job(), enums, STEM), confirmed: true, ...over });
  it("needs the box ticked, a resume and an address", () => {
    expect(canRecord(ready())).toBe(true);
    expect(canRecord(ready({ confirmed: false }))).toBe(false);
    expect(canRecord(ready({ resume: "" }))).toBe(false);
    expect(canRecord(ready({ formUrl: "  " }))).toBe(false);
  });
  it("refuses a half-filled answer and ignores a blank one", () => {
    expect(canRecord(ready({ answers: [{ label: "Why?", value: "" }] }))).toBe(false);
    expect(canRecord(ready({ answers: [{ label: "", value: "x" }] }))).toBe(false);
    expect(canRecord(ready({ answers: [{ label: "", value: "" }] }))).toBe(true);
  });
  it("holds at most the server's number of answers", () => {
    expect(MAX_RECORD_ANSWERS).toBe(20);
    expect(canRecord(ready({ answers: Array.from({ length: 21 }, () => ({ label: "Q", value: "a" })) }))).toBe(false);
  });
});

describe("recordBody", () => {
  const form = (over: Partial<RecordForm> = {}): RecordForm => ({ ...initialForm(job(), enums, STEM), confirmed: true, ...over });
  it("names the cover file for cover file", () => {
    expect(recordBody("2026-10-12-acme-vp", form())).toEqual({
      job: "2026-10-12-acme-vp", method: "ats", ats: "greenhouse", cover: "file", form_url: "https://boards.greenhouse.io/acme/jobs/1", resume: RESUME, cover_file: COVER_PDF, confirm: true,
    });
  });
  it("sends no cover_file for pasted or none, drops blank answers and trims the address", () => {
    const body = recordBody("j", form({ cover: "none", formUrl: " https://x.example.test/a ", answers: [{ label: "Why?", value: "Because" }, { label: "", value: "" }] }));
    expect(body).toEqual({ job: "j", method: "ats", ats: "greenhouse", cover: "none", form_url: "https://x.example.test/a", resume: RESUME, answers: [{ label: "Why?", value: "Because" }], confirm: true });
    expect(recordBody("j", form({ cover: "pasted" }))).not.toHaveProperty("cover_file");
    expect(recordBody("j", form())).not.toHaveProperty("answers");
  });
});

describe("submitRecord", () => {
  const body = recordBody("j", { ...initialForm(job(), enums, STEM), confirmed: true });
  const run = (status: number, reply: Record<string, unknown>) => submitRecord((async () => ({ status, body: reply })) as Post, "tok", body);

  it("posts the body to /api/record with the csrf value", async () => {
    const post = vi.fn<Post>(async () => ({ status: 200, body: { ok: true, validate: 0, lines: [] } }));
    await submitRecord(post, "tok", body);
    expect(post).toHaveBeenCalledWith("/api/record", "tok", body);
  });
  it("is ok on validate 0 and a warning on validate 1, with jf's lines", async () => {
    expect(await run(200, { ok: true, validate: 0, lines: ["applied: j (ats)"] })).toMatchObject({ tone: "ok", done: true, text: ["Recorded.", "applied: j (ats)"] });
    expect(await run(200, { ok: true, validate: 1, lines: ["2 problem(s)"] })).toMatchObject({ tone: "warn", done: true });
  });
  it("lists what is missing on a 409 with a missing list", async () => {
    const outcome = await run(409, { ok: false, missing: ["resume PDF (Jordan-Example-Resume-*.pdf)"] });
    expect(outcome).toMatchObject({ tone: "error", done: false, missing: ["resume PDF (Jordan-Example-Resume-*.pdf)"] });
    expect(outcome.text.join(" ")).toContain("not ready");
  });
  it("shows the server's sentence for an already-recorded, busy or refused record", async () => {
    expect((await run(409, { ok: false, code: "already-recorded", error: "This application is already recorded." })).text).toEqual(["This application is already recorded."]);
    expect((await run(422, { ok: false, error: "jf rejected the record", lines: ["error: x"] })).text).toEqual(["error: x"]);
  });
  it("does not claim a record when the request throws", async () => {
    const outcome = await submitRecord(async () => { throw new Error("x"); }, "tok", body);
    expect(outcome).toMatchObject({ tone: "error", done: false });
  });
});
