import { describe, expect, it } from "vitest";
import { MAX_MANUAL_ANSWERS, manualRows } from "../src/record.js";
import { coverChoices, resumeChoices } from "../src/record-flow.js";

const RESUME = "Jordan-Example-Resume-Acme.pdf";
const COVER_PDF = "Jordan-Example-Cover-Letter-Acme.pdf";
const COVER_TXT = "Jordan-Example-Cover-Letter-Acme.txt";

describe("manualRows", () => {
  it("the resume alone is one file row of the plan's I-11 shape", () => {
    expect(manualRows({ resume: RESUME, coverFile: "", answers: [] })).toEqual({
      rows: [{ label: "Resume", type: "file", value: RESUME, source: "user", read_back: false }],
      dropped: 0,
    });
  });

  it("a cover file adds the cover row, after the resume", () => {
    const { rows } = manualRows({ resume: RESUME, coverFile: COVER_PDF, answers: [] });
    expect(rows).toEqual([
      { label: "Resume", type: "file", value: RESUME, source: "user", read_back: false },
      { label: "Cover letter", type: "file", value: COVER_PDF, source: "user", read_back: false },
    ]);
  });

  it("a typed answer is a text row the applicant wrote, never read back", () => {
    const { rows } = manualRows({ resume: RESUME, coverFile: "", answers: [{ label: "Personal note", value: "Glad to be here." }] });
    expect(rows[1]).toEqual({ label: "Personal note", type: "text", value: "Glad to be here.", source: "user", read_back: false });
  });

  it("a pay label is dropped and counted; its value never appears", () => {
    const { rows, dropped } = manualRows({ resume: RESUME, coverFile: "", answers: [{ label: "Salary expectation", value: "123456" }, { label: "Note", value: "ok" }] });
    expect(dropped).toBe(1);
    expect(JSON.stringify(rows)).not.toContain("123456");
    expect(rows.map((row) => row.label)).toEqual(["Resume", "Note"]);
  });

  it("a sensitive label keeps its label and loses its value", () => {
    const { rows } = manualRows({ resume: RESUME, coverFile: "", answers: [{ label: "Date of birth", value: "1 Jan 1970" }] });
    expect(rows[1]).toMatchObject({ label: "Date of birth", value: "[redacted]", source: "user" });
    expect(JSON.stringify(rows)).not.toContain("1970");
  });

  it("a blank label or a blank value is skipped", () => {
    const { rows } = manualRows({ resume: RESUME, coverFile: "", answers: [{ label: " ", value: "x" }, { label: "Note", value: "  " }, { label: "Real", value: "yes" }] });
    expect(rows.map((row) => row.label)).toEqual(["Resume", "Real"]);
  });

  it("at most twenty answers are kept", () => {
    const answers = Array.from({ length: 30 }, (_, i) => ({ label: `Q${i}`, value: "a" }));
    const { rows } = manualRows({ resume: RESUME, coverFile: "", answers });
    expect(MAX_MANUAL_ANSWERS).toBe(20);
    expect(rows).toHaveLength(1 + 20);
  });

  it("with no resume there is no row at all for it", () => {
    expect(manualRows({ resume: "", coverFile: "", answers: [] }).rows).toEqual([]);
  });
});

describe("resumeChoices and coverChoices", () => {
  it("the resume choices are the job's resume PDFs only", () => {
    expect(resumeChoices([RESUME, COVER_PDF, "cover.md", "resume.html"])).toEqual([RESUME]);
  });

  it("the cover choices are the cover files, then pasted, then none", () => {
    expect(coverChoices([RESUME, COVER_PDF, COVER_TXT, "cover.md"])).toEqual([
      { value: COVER_PDF, disabled: false }, { value: COVER_TXT, disabled: false }, { value: "pasted", disabled: false }, { value: "none", disabled: false },
    ]);
  });

  it("without the cover .txt a cover file is listed but disabled (jf apply-record needs the .txt for a file record)", () => {
    expect(coverChoices([RESUME, COVER_PDF])).toEqual([
      { value: COVER_PDF, disabled: true }, { value: "pasted", disabled: false }, { value: "none", disabled: false },
    ]);
  });

  it("a job with no files still offers pasted and none", () => {
    expect(coverChoices([])).toEqual([{ value: "pasted", disabled: false }, { value: "none", disabled: false }]);
    expect(coverChoices(undefined)).toEqual([{ value: "pasted", disabled: false }, { value: "none", disabled: false }]);
  });
});
