import { describe, expect, it } from "vitest";
import { downloadName } from "./download-name";

const STEM = "Jordan-Example"; // the owner's file_stem, from identity.json (jf export)

describe("downloadName", () => {
  it("names a company resume and cover letter with the owner's stem, the company and the role", () => {
    expect(downloadName("resume", "Vandelay Industries", "VP of Engineering", STEM)).toBe("Jordan-Example-Resume-Vandelay-Industries-VP-of-Engineering.pdf");
    expect(downloadName("cover", "Vandelay Industries", "VP of Engineering", STEM)).toBe("Jordan-Example-Cover-Letter-Vandelay-Industries-VP-of-Engineering.pdf");
  });

  it("keeps only plain letters, digits and single hyphens", () => {
    expect(downloadName("resume", "Société Générale & Co.", "Director, AI | Platform (Remote)", STEM)).toBe("Jordan-Example-Resume-Societe-Generale-Co-Director-AI-Platform-Remote.pdf");
    expect(downloadName("resume", "A\"B", "x/../y", STEM)).toBe("Jordan-Example-Resume-A-B-x-y.pdf");
  });

  it("falls back to the plain name for a general link or empty parts", () => {
    expect(downloadName("resume", null, null, STEM)).toBe("Jordan-Example-Resume.pdf");
    expect(downloadName("cover", "", "  ", STEM)).toBe("Jordan-Example-Cover-Letter.pdf");
  });

  it("drops the stem when the export carried none, and never lets a stem add unsafe characters", () => {
    expect(downloadName("resume", "Acme", "VP", null)).toBe("Resume-Acme-VP.pdf");
    expect(downloadName("cover", null, null, null)).toBe("Cover-Letter.pdf");
    expect(downloadName("resume", "Acme", null, "Bad \"Stem\"/..")).toBe("Bad-Stem-Resume-Acme.pdf");
  });

  it("caps a very long company and role", () => {
    const name = downloadName("resume", "C".repeat(200), "R".repeat(200), STEM);
    expect(name.length).toBeLessThanOrEqual(140);
    expect(name).toMatch(/^Jordan-Example-Resume-[A-Za-z0-9-]+\.pdf$/);
  });
});
