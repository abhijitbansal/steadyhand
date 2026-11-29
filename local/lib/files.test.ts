import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { realpathSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { NOT_MATERIALS, resolveMaterial } from "./files";

const JOB = "2026-10-21-acme-vp";
const LISTED = ["resume.pdf", "notes.md", "escape.pdf", "linkdir"] as const;

describe("resolveMaterial", () => {
  let root: string;
  let outside: string;
  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "jf-files-")));
    outside = realpathSync(mkdtempSync(path.join(tmpdir(), "jf-outside-")));
    const dir = path.join(root, "tracker", "jobs", JOB);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "job.md"), "---\n---\n");
    writeFileSync(path.join(dir, "resume.pdf"), "%PDF-1.4");
    writeFileSync(path.join(dir, "notes.md"), "hi");
    writeFileSync(path.join(outside, "secret.pdf"), "secret");
    symlinkSync(path.join(outside, "secret.pdf"), path.join(dir, "escape.pdf"));
    symlinkSync(outside, path.join(dir, "linkdir"));
    writeFileSync(path.join(root, "tracker", "jobs", "stray.pdf"), "x");
  });

  it("returns the absolute path for a listed file", async () => {
    const got = await resolveMaterial(root, JOB, "resume.pdf", LISTED);
    expect(got).toBe(path.join(root, "tracker", "jobs", JOB, "resume.pdf"));
  });

  it("resolveMaterial rejects traversal", async () => {
    const names = ["../job.md", "../../jobs/stray.pdf", "a/../resume.pdf", "..", "sub/resume.pdf", "..\\resume.pdf", "resume.pdf\0", "res\0ume.pdf", "/etc/passwd", "resume..pdf/.."];
    for (const name of names) expect(await resolveMaterial(root, JOB, name, [...LISTED, ...names])).toBeNull();
  });

  it("rejects a job ref that is not a job id", async () => {
    for (const job of ["..", "../jobs", "2026-10-21-acme-vp/../..", "", "2026-10-21", "/abs", `${JOB}/`, `${JOB}\0`]) {
      expect(await resolveMaterial(root, job, "resume.pdf", LISTED)).toBeNull();
    }
  });

  it("rejects names not listed", async () => {
    expect(await resolveMaterial(root, JOB, "job.md", LISTED)).toBeNull();
    expect(await resolveMaterial(root, JOB, "RESUME.PDF", LISTED)).toBeNull();
    expect(await resolveMaterial(root, JOB, "resume.pdf", [])).toBeNull();
  });

  it("rejects a listed name that does not exist on disk", async () => {
    expect(await resolveMaterial(root, JOB, "gone.pdf", ["gone.pdf"])).toBeNull();
  });

  it("rejects a listed name that is a directory", async () => {
    mkdirSync(path.join(root, "tracker", "jobs", JOB, "sub"));
    expect(await resolveMaterial(root, JOB, "sub", ["sub"])).toBeNull();
  });

  it("rejects symlink escaping the job folder (file link and directory link)", async () => {
    expect(await resolveMaterial(root, JOB, "escape.pdf", LISTED)).toBeNull();
    expect(await resolveMaterial(root, JOB, "linkdir", LISTED)).toBeNull();
  });

  it("rejects when the job folder itself is a symlink to somewhere else", async () => {
    const other = "2026-10-22-linked-job";
    const real = path.join(outside, "realjob");
    mkdirSync(real);
    writeFileSync(path.join(real, "resume.pdf"), "x");
    symlinkSync(real, path.join(root, "tracker", "jobs", other));
    expect(await resolveMaterial(root, other, "resume.pdf", ["resume.pdf"])).toBeNull();
  });

  it("refuses a symlink even when it stays inside the job folder", async () => {
    const dir = path.join(root, "tracker", "jobs", JOB);
    symlinkSync(path.join(dir, "resume.pdf"), path.join(dir, "alias.pdf"));
    expect(await resolveMaterial(root, JOB, "alias.pdf", ["alias.pdf"])).toBeNull();
  });

  describe("a link named like a draft (review 2026-10-25, item 2)", () => {
    const DRAFTS = ["resume.md", "cover.md", "claims.md", "case.yaml", "link-intro.txt", "resume.html"];
    const dir = () => path.join(root, "tracker", "jobs", JOB);

    it.each(DRAFTS)("%s as a same-folder link to job.md is refused, and so are links to fields.yaml, another draft and a file outside", async (name) => {
      writeFileSync(path.join(dir(), "fields.yaml"), "fields: []\n");
      writeFileSync(path.join(dir(), "other.md"), "other");
      for (const target of ["job.md", "fields.yaml", "other.md", path.join(outside, "secret.pdf")]) {
        const link = path.join(dir(), name);
        try {
          symlinkSync(target, link);
          expect(await resolveMaterial(root, JOB, name, [name])).toBeNull();
        } finally {
          rmSync(link, { force: true });
        }
      }
    });

    it("a hard link named like a draft (a second name for job.md) is refused for the six draft names", async () => {
      for (const name of DRAFTS) {
        linkSync(path.join(dir(), "job.md"), path.join(dir(), name));
        expect(await resolveMaterial(root, JOB, name, [name]), name).toBeNull();
      }
    });

    it("a hard link under another name is not held to the draft rule (only the six draft names are)", async () => {
      linkSync(path.join(dir(), "notes.md"), path.join(dir(), "copy.md"));
      expect(await resolveMaterial(root, JOB, "copy.md", ["copy.md"])).toBe(path.join(dir(), "copy.md"));
    });

    it("job.md and fields.yaml are refused even when a list wrongly names them, and so is a dotfile", async () => {
      writeFileSync(path.join(dir(), "fields.yaml"), "fields: []\n");
      writeFileSync(path.join(dir(), ".secret"), "x");
      for (const name of ["job.md", "fields.yaml", ".secret"]) expect(await resolveMaterial(root, JOB, name, [name])).toBeNull();
    });

    it("a plain draft file is still served", async () => {
      writeFileSync(path.join(dir(), "resume.md"), "# resume");
      expect(await resolveMaterial(root, JOB, "resume.md", ["resume.md"])).toBe(path.join(dir(), "resume.md"));
    });
  });

  it("the names the manager never serves are the ones jf local-data leaves out of materials", () => {
    const py = readFileSync(path.join(__dirname, "..", "..", "jobfinder", "localdata.py"), "utf8");
    const validate = readFileSync(path.join(__dirname, "..", "..", "jobfinder", "validate.py"), "utf8");
    expect(py).toMatch(/NOT_MATERIALS = frozenset\(\{"job\.md", validate\.FIELDS_FILE\}\)/);
    expect([...NOT_MATERIALS].sort()).toEqual(["fields.yaml", "job.md"]);
    expect(validate).toMatch(/FIELDS_FILE = "fields\.yaml"/);
  });
});
