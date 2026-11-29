import { describe, expect, it, vi } from "vitest";
import type { DossierRow } from "./db";
import { loadDossier, parseDossier } from "./dossier";
import { freshDb } from "./testing/fake-d1";

const RESUME = '[{"t":"h","level":1,"text":"Jordan Example"},{"t":"p","text":"a@b.c"},{"t":"li","text":"Built a team."}]';
const COMPANY: DossierRow = {
  token: "a".repeat(22), kind: "company", company: "E2E Co", role: "Director", applied_month: "Oct 2026",
  why: "Why text.", fit_json: '[{"need":"Lead","evidence":"Led"}]',
  timeline_json: '[{"text":"Found on a public job board","date":"2026-10-01"},{"text":"Scored","date":null}]',
  resume_json: RESUME, cover_json: '[{"t":"p","text":"Dear team,"}]', pdf_key: "k", show_system: 1, cover_pdf_key: null, highlights_json: null,
};
const GENERAL: DossierRow = {
  token: "d".repeat(22), kind: "general", company: null, role: null, applied_month: "Oct 2026", why: null,
  fit_json: null, timeline_json: null, resume_json: RESUME, cover_json: null, pdf_key: "k", show_system: 1, cover_pdf_key: null, highlights_json: null,
};

describe("parseDossier", () => {
  it("parses a company row", () => {
    const d = parseDossier(COMPANY);
    expect(d?.kind).toBe("company");
    if (d?.kind !== "company") throw new Error("kind");
    expect(d.company).toBe("E2E Co");
    expect(d.fit).toEqual([{ need: "Lead", evidence: "Led" }]);
    expect(d.timeline[1]).toEqual({ text: "Scored", date: null });
    expect(d.resume[0]).toEqual({ t: "h", level: 1, text: "Jordan Example" });
    expect(d.cover).toEqual([{ t: "p", text: "Dear team," }]);
    expect(d.appliedMonth).toBe("Oct 2026");
  });

  it("says whether a company link has a cover letter PDF", () => {
    const without = parseDossier(COMPANY);
    const withPdf = parseDossier({ ...COMPANY, cover_pdf_key: "ck" });
    expect(without?.kind === "company" && without.coverPdf).toBe(false);
    expect(withPdf?.kind === "company" && withPdf.coverPdf).toBe(true);
  });

  it("carries the show-system switch on a company row", () => {
    const shown = parseDossier(COMPANY);
    const hidden = parseDossier({ ...COMPANY, show_system: 0 });
    expect(shown?.kind === "company" && shown.showSystem).toBe(true);
    expect(hidden?.kind === "company" && hidden.showSystem).toBe(false);
  });

  it("parses the Highlights bullets of a company row", () => {
    const d = parseDossier({ ...COMPANY, highlights_json: '["A (Acme)","B (Globex)"]' });
    expect(d?.kind === "company" && d.highlights).toEqual(["A (Acme)", "B (Globex)"]);
  });

  it.each([
    ["NULL", null],
    ["malformed JSON", "{bad"],
    ["numbers", "[1,2]"],
    ["an empty string among text", '["", "x"]'],
    ["an object", '{"a":"b"}'],
  ])("leaves the Highlights row out, never the page, when highlights_json is %s", (_name, value) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const d = parseDossier({ ...COMPANY, highlights_json: value });
    expect(d?.kind).toBe("company");
    expect(d?.kind === "company" && d.highlights).toEqual([]);
    expect(d?.kind === "company" && d.fit).toEqual([{ need: "Lead", evidence: "Led" }]);
    error.mockRestore();
  });

  it("logs a malformed Highlights value by kind only, and stays quiet for NULL", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    parseDossier({ ...COMPANY, highlights_json: null });
    expect(error).not.toHaveBeenCalled();
    parseDossier({ ...COMPANY, token: "secret-token", highlights_json: "{bad" });
    expect(error).toHaveBeenCalledWith("dossier highlights malformed");
    expect(error.mock.calls.flat().join(" ")).not.toContain("secret-token");
    error.mockRestore();
  });

  it("parses a general row", () => {
    const d = parseDossier(GENERAL);
    expect(d).toEqual({ kind: "general", appliedMonth: "Oct 2026", resume: JSON.parse(RESUME) });
  });

  it("returns null for malformed JSON, a bad block, or a company row with a missing column", () => {
    expect(parseDossier({ ...COMPANY, resume_json: "{not json" })).toBeNull();
    expect(parseDossier({ ...COMPANY, resume_json: '[{"t":"x","text":"?"}]' })).toBeNull();
    expect(parseDossier({ ...COMPANY, resume_json: '[{"t":"h","text":"no level"}]' })).toBeNull();
    expect(parseDossier({ ...COMPANY, fit_json: '[{"need":"only"}]' })).toBeNull();
    expect(parseDossier({ ...COMPANY, why: null })).toBeNull();
    expect(parseDossier({ ...COMPANY, timeline_json: '[{"text":1,"date":null}]' })).toBeNull();
    expect(parseDossier({ ...GENERAL, applied_month: null })).toBeNull();
  });
});

describe("loadDossier", () => {
  it("loads a seeded row and logs plus returns null when the row is missing or malformed", async () => {
    const { sqlite, db } = freshDb();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    sqlite.exec(`INSERT INTO links (token, alias, intro, revoked) VALUES ('${COMPANY.token}', 'A', 'x', NULL), ('${GENERAL.token}', 'B', '', NULL)`);
    sqlite.prepare("INSERT INTO dossiers (token, kind, company, role, applied_month, why, fit_json, timeline_json, resume_json, cover_json, pdf_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(COMPANY.token, "company", "E2E Co", "Director", "Oct 2026", "Why text.", COMPANY.fit_json, COMPANY.timeline_json, RESUME, COMPANY.cover_json, "k");
    sqlite.prepare("INSERT INTO dossiers (token, kind, applied_month, resume_json, pdf_key) VALUES (?, 'general', 'Oct 2026', ?, 'k')").run(GENERAL.token, "{bad");
    expect((await loadDossier(db, COMPANY.token))?.kind).toBe("company");  // inserted without highlights_json: an older row
    expect(await loadDossier(db, GENERAL.token)).toBeNull();
    expect(await loadDossier(db, "z".repeat(22))).toBeNull();
    expect(error).toHaveBeenCalledTimes(2);
    expect(error.mock.calls.flat().join(" ")).not.toContain(GENERAL.token);
    error.mockRestore();
  });

  it("loads the stored Highlights bullets from a row written after migration 0006", async () => {
    const { sqlite, db } = freshDb();
    sqlite.exec(`INSERT INTO links (token, alias, intro, revoked) VALUES ('${COMPANY.token}', 'A', 'x', NULL)`);
    sqlite.prepare("INSERT INTO dossiers (token, kind, company, role, applied_month, why, fit_json, timeline_json, resume_json, cover_json, pdf_key, highlights_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(COMPANY.token, "company", "E2E Co", "Director", "Oct 2026", "Why text.", COMPANY.fit_json, COMPANY.timeline_json, RESUME, COMPANY.cover_json, "k", '["A (Acme)"]');
    const d = await loadDossier(db, COMPANY.token);
    expect(d?.kind === "company" && d.highlights).toEqual(["A (Acme)"]);
  });
});
