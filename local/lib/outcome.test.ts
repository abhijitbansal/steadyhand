import { describe, expect, it } from "vitest";
import { outcomeFor } from "./outcome";

describe("outcomeFor", () => {
  it("is a plain success when validate is clean", () => {
    expect(outcomeFor(200, { ok: true, validate: 0, lines: ["job", "0 problem(s)"] })).toEqual({ tone: "ok", text: ["Saved.", "job", "0 problem(s)"] });
  });

  it("warns when jf printed a note: line, even though the write and validate succeeded (Approve documents, after the link was minted)", () => {
    const out = outcomeFor(200, { ok: true, validate: 0, lines: ["note: after the link was added, resume.md: line 3: dollar amount not in fact sheet", "tailored: job"] });
    expect(out.tone).toBe("warn");
    expect(out.text).toContain("note: after the link was added, resume.md: line 3: dollar amount not in fact sheet");
    expect(outcomeFor(200, { ok: true, validate: 0, lines: ["tailored: job"] }).tone).toBe("ok");
  });

  it("an Approve with the site off prints no link line: the result is the plain Saved box with the PDF lines, no mention of a link", () => {
    const out = outcomeFor(200, { ok: true, validate: 0, lines: ["tailored: acme-vp", "pdf: Jordan-Resume-Acme.pdf", "cover: Jordan-Cover-Letter-Acme.txt"] });
    expect(out).toEqual({ tone: "ok", text: ["Saved.", "tailored: acme-vp", "pdf: Jordan-Resume-Acme.pdf", "cover: Jordan-Cover-Letter-Acme.txt"] });
    expect(out.text.join("\n")).not.toMatch(/link/i);
  });

  it("warns, never silently succeeds, when validate reported problems", () => {
    const out = outcomeFor(200, { ok: true, validate: 1, lines: ["2 problem(s)"] });
    expect(out.tone).toBe("warn");
    expect(out.text[0]).toMatch(/validate reported problems \(exit 1\)/);
    expect(out.text).toContain("2 problem(s)");
  });

  it("warns when validate did not run", () => {
    const out = outcomeFor(200, { ok: true, validate: -1, lines: ["write saved; validate/index did not run"] });
    expect(out.tone).toBe("warn");
    expect(out.text[0]).toMatch(/validate did not run/);
  });

  it("warns on a missing or odd validate value rather than reporting success", () => {
    expect(outcomeFor(200, { ok: true }).tone).toBe("warn");
    expect(outcomeFor(200, { ok: true, validate: "0" }).tone).toBe("warn");
  });

  it("shows the API error for a rejected request", () => {
    expect(outcomeFor(400, { ok: false, error: "status is not an allowed value" })).toEqual({ tone: "error", text: ["status is not an allowed value"] });
  });

  it("shows masked jf lines for a failed write, and a fixed message when there is nothing", () => {
    expect(outcomeFor(502, { ok: false, lines: ["bad value"], validate: -1 })).toEqual({ tone: "error", text: ["bad value"] });
    expect(outcomeFor(500, {}).text[0]).toMatch(/did not go through/);
  });

  it("an index failure after a saved write is a warning that says the write was saved, not a failed write", () => {
    const out = outcomeFor(200, { ok: false, validate: 0, lines: ["job", "index failed"] });
    expect(out.tone).toBe("warn");
    expect(out.text[0]).toMatch(/^Saved, but the index could not be rebuilt/);
    expect(out.text).toContain("index failed");
  });

  it("ok false with validate -1 (nothing was written) stays an error", () => {
    expect(outcomeFor(200, { ok: false, validate: -1, lines: ["boom"] }).tone).toBe("error");
  });
});
