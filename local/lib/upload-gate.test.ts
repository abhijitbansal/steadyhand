import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Lets one test make `stat` fail for a file that resolved fine (a file removed or locked between the checks).
const failure = vi.hoisted(() => ({ stat: false, calls: 0 }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    stat: async (...args: Parameters<typeof real.stat>) => {
      // the first stat belongs to resolveMaterial and must pass; the size check after it is the one that fails
      if (failure.stat && String(args[0]).endsWith(".pdf") && (failure.calls += 1) > 1) throw new Error("EIO");
      return real.stat(...args);
    },
  };
});

import { uploadFileProblem } from "./upload-gate";

const JOB = "2026-10-12-acme-ai-vp-engineering";
const RESUME = "Jordan-Example-Resume-Acme.pdf";

describe("uploadFileProblem", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "jf-gate-"));
    mkdirSync(path.join(root, "tracker", "jobs", JOB), { recursive: true });
    writeFileSync(path.join(root, "tracker", "jobs", JOB, RESUME), "%PDF-1.4 ok");
    failure.stat = false;
    failure.calls = 0;
  });
  afterEach(() => {
    failure.stat = false;
    failure.calls = 0;
    rmSync(root, { recursive: true, force: true });
  });

  it("is clear for a regular PDF within the cap", async () => {
    expect(await uploadFileProblem(root, JOB, RESUME, [RESUME])).toBeNull();
  });

  it("fails closed when the size cannot be read", async () => {
    failure.stat = true;
    expect(await uploadFileProblem(root, JOB, RESUME, [RESUME])).toBe("unreadable");
  });

  it("reports a file that is not listed or not there as missing", async () => {
    expect(await uploadFileProblem(root, JOB, RESUME, [])).toBe("missing");
    expect(await uploadFileProblem(root, JOB, "Jordan-Example-Resume-Gone.pdf", ["Jordan-Example-Resume-Gone.pdf"])).toBe("missing");
  });

  it("a link named like an upload file is a 'link', whether it points at job.md, fields.yaml, another file in the folder or a file outside", async () => {
    const dir = path.join(root, "tracker", "jobs", JOB);
    writeFileSync(path.join(dir, "job.md"), "---\n---\n");
    writeFileSync(path.join(dir, "fields.yaml"), "fields: []\n");
    const outside = path.join(root, "outside.pdf");
    writeFileSync(outside, "%PDF-1.4 outside");
    for (const target of ["job.md", "fields.yaml", RESUME, outside]) {
      const name = "Jordan-Example-Resume-Linked.pdf";
      symlinkSync(target.includes("/") ? target : path.join(dir, target), path.join(dir, name));
      try {
        expect(await uploadFileProblem(root, JOB, name, [name]), target).toBe("link");
      } finally {
        rmSync(path.join(dir, name), { force: true });
      }
    }
  });
});

describe("upload names come from the owner's file stem (profile/owner.yaml via jf local-data)", () => {
  it("accepts only the configured stem's resume and cover names", async () => {
    const { resumeUpload, coverUpload, isUploadName } = await import("./upload-gate");
    expect(resumeUpload("Jordan-Example").test("Jordan-Example-Resume-Acme.pdf")).toBe(true);
    expect(coverUpload("Jordan-Example").test("Jordan-Example-Cover-Letter-Acme.txt")).toBe(true);
    expect(isUploadName("Other-Person-Resume-Acme.pdf", "Jordan-Example")).toBe(false);
    expect(isUploadName("fields.yaml", "Jordan-Example")).toBe(false);
    expect(isUploadName("Jordan-Example-Resume-../x.pdf", "Jordan-Example")).toBe(false);
  });

  it("escapes the stem, so a stem can never widen the pattern", async () => {
    const { isUploadName } = await import("./upload-gate");
    expect(isUploadName("AxB-Resume-Acme.pdf", "A.B")).toBe(false);
  });

  it("refuses every name when the workspace has no owner file", async () => {
    const { isUploadName } = await import("./upload-gate");
    expect(isUploadName("Jordan-Example-Resume-Acme.pdf", null)).toBe(false);
  });

  it("a resume name and a cover name never match each other's pattern, for the exact stem and for the any-stem shapes", async () => {
    const { resumeUpload, coverUpload, RESUME_SHAPE, COVER_SHAPE } = await import("./upload-gate");
    const stem = "Jordan-Example";
    const coverAsResume = [`${stem}-Cover-Letter-Resume-io.pdf`, `${stem}-Cover-Letter-Resume-io.txt`];
    const resumeAsCover = [`${stem}-Resume-Cover-Letter-X.pdf`];
    for (const name of coverAsResume) {
      expect(resumeUpload(stem).test(name), `exact resume ${name}`).toBe(false);
      expect(RESUME_SHAPE.test(name), `shape resume ${name}`).toBe(false);
    }
    expect(coverUpload(stem).test(coverAsResume[0]), "exact cover").toBe(true);
    expect(COVER_SHAPE.test(coverAsResume[0]), "shape cover").toBe(true);
    for (const name of resumeAsCover) {
      expect(coverUpload(stem).test(name), `exact cover ${name}`).toBe(false);
      expect(COVER_SHAPE.test(name), `shape cover ${name}`).toBe(false);
    }
    expect(resumeUpload(stem).test(resumeAsCover[0]), "exact resume").toBe(true);
    expect(RESUME_SHAPE.test(resumeAsCover[0]), "shape resume").toBe(true);
    for (const name of ["Jordan-Example-Cover-Letter-Resume-io.pdf", "Jordan-Cover-Letter-Resume-Letter-x.pdf", "Resume-Resume-Acme.pdf", "Cover-Letter-Acme.pdf"]) {
      expect(RESUME_SHAPE.test(name) && COVER_SHAPE.test(name), name).toBe(false);
    }
  });

  it("the cover text check is as narrow as the cover gate: no spaces, no slash, at most 80 characters after the label", async () => {
    const { coverTextUpload, coverUpload } = await import("./upload-names");
    const stem = "Jordan-Example";
    const good = `${stem}-Cover-Letter-Acme.txt`;
    expect(coverTextUpload(stem).test(good)).toBe(true);
    for (const name of [`${stem}-Cover-Letter-Acme Corp.txt`, `${stem}-Cover-Letter-A/../x.txt`, `${stem}-Cover-Letter-${"a".repeat(82)}.txt`, `${stem}-Cover-Letter-Acme.pdf`, `${stem}-Cover-Letter-.txt`]) {
      expect(coverTextUpload(stem).test(name), name).toBe(false);
    }
    for (const name of [good, `${stem}-Cover-Letter-Acme_Corp.v2.txt`]) {
      expect(coverTextUpload(stem).test(name), name).toBe(coverUpload(stem).test(name));
    }
  });

  it("knows the generic shape of an upload name without the stem (the purpose-required check)", async () => {
    const { looksLikeUploadName } = await import("./upload-gate");
    expect(looksLikeUploadName("Any-Stem-Resume-Acme.pdf")).toBe(true);
    expect(looksLikeUploadName("Any-Stem-Cover-Letter-Acme.pdf")).toBe(true);
    expect(looksLikeUploadName("resume.html")).toBe(false);
  });
});
