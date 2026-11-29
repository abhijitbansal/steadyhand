import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NOT_FOUND_HEADERS, pdfHeaders, servePdf } from "./pdf";
import { freshDb } from "./testing/fake-d1";

const T_ACTIVE = "a".repeat(22);
const T_REVOKED = "b".repeat(22);
const T_NO_OBJECT = "c".repeat(22);
const PDF = new TextEncoder().encode("%PDF-1.4\n%%EOF\n");
const HUMAN_UA = "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/130.0 Safari/537.36";

let sqlite: DatabaseSync;
let db: D1Database;
let gets: string[];
let pending: Promise<unknown>[];

const docs = {
  get: async (key: string) => {
    gets.push(key);
    return key === "key-active" || key === "key-cover" ? { body: new Blob([PDF]).stream() } : null;
  },
} as unknown as R2Bucket;

const deps = () => ({ db, docs, waitUntil: (p: Promise<unknown>) => void pending.push(p) });
const req = (token: string, over: Partial<{ preview: boolean; ua: string | null; asn: number | null; ip: string | null; doc: "resume" | "cover" }> = {}) => ({
  token, preview: false, ua: HUMAN_UA, asn: 7922, country: "US", ip: null, ...over,
});
const opens = () => sqlite.prepare("SELECT token, class, event FROM opens").all() as { token: string; class: string; event: string }[];

beforeEach(() => {
  ({ sqlite, db } = freshDb());
  gets = [];
  pending = [];
  sqlite.exec(`INSERT INTO links (token, alias, intro, revoked) VALUES
    ('${T_ACTIVE}', 'A', 'x', NULL), ('${T_REVOKED}', 'B', 'y', '2026-10-01'), ('${T_NO_OBJECT}', 'C', 'z', NULL)`);
  sqlite.exec(`INSERT INTO dossiers (token, kind, applied_month, resume_json, pdf_key) VALUES
    ('${T_ACTIVE}', 'general', 'Oct 2026', '[]', 'key-active'),
    ('${T_REVOKED}', 'general', 'Oct 2026', '[]', 'key-revoked'),
    ('${T_NO_OBJECT}', 'general', 'Oct 2026', '[]', 'key-missing')`);
});

describe("servePdf", () => {
  it("names a company resume with the company and role", async () => {
    sqlite.exec(`UPDATE dossiers SET kind = 'company', company = 'Vandelay Industries', role = 'VP of Engineering' WHERE token = '${T_ACTIVE}'`);
    const res = await servePdf(deps(), req(T_ACTIVE));
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="Jordan-Example-Resume-Vandelay-Industries-VP-of-Engineering.pdf"');
  });

  it("serves the cover letter PDF under its own name and key, and 404s when the link has none", async () => {
    expect((await servePdf(deps(), req(T_ACTIVE, { doc: "cover" }))).status).toBe(404);
    sqlite.exec(`UPDATE dossiers SET kind = 'company', company = 'Acme AI', role = 'VP', cover_pdf_key = 'key-cover' WHERE token = '${T_ACTIVE}'`);
    const res = await servePdf(deps(), req(T_ACTIVE, { doc: "cover" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="Jordan-Example-Cover-Letter-Acme-AI-VP.pdf"');
    expect(gets.at(-1)).toBe("key-cover");
  });

  it("streams the object with the exact headers and logs a human pdf event", async () => {
    const res = await servePdf(deps(), req(T_ACTIVE));
    expect(res.status).toBe(200);
    expect(Object.fromEntries(res.headers)).toEqual(Object.fromEntries(Object.entries(pdfHeaders("Jordan-Example-Resume.pdf")).map(([k, v]) => [k.toLowerCase(), v])));
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="Jordan-Example-Resume.pdf"');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PDF);
    await Promise.all(pending);
    expect(opens()).toEqual([{ token: T_ACTIVE, class: "human", event: "pdf" }]);
  });

  it("records the visitor IP with the download", async () => {
    await servePdf(deps(), req(T_ACTIVE, { ip: "198.51.100.20" }));
    await Promise.all(pending);
    expect(sqlite.prepare("SELECT ip, net FROM opens").get()).toEqual({ ip: "198.51.100.20", net: "198.51.100.20" });
  });

  it("classifies a scanner download like a page open", async () => {
    await servePdf(deps(), req(T_ACTIVE, { ua: "Mozilla/5.0 (compatible; GoogleImageProxy)" }));
    await Promise.all(pending);
    expect(opens()[0].class).toBe("scanner");
  });

  it("does not log on ?preview=1", async () => {
    const res = await servePdf(deps(), req(T_ACTIVE, { preview: true }));
    expect(res.status).toBe(200);
    expect(pending).toHaveLength(0);
    expect(opens()).toEqual([]);
  });

  it("gives an identical 404 for a malformed, unknown or revoked token without touching R2", async () => {
    const results = await Promise.all([servePdf(deps(), req("short")), servePdf(deps(), req("z".repeat(22))), servePdf(deps(), req(T_REVOKED))]);
    for (const res of results) {
      expect(res.status).toBe(404);
      expect(Object.fromEntries(res.headers)).toEqual(Object.fromEntries(Object.entries(NOT_FOUND_HEADERS).map(([k, v]) => [k.toLowerCase(), v])));
    }
    expect(gets).toEqual([]);
    expect(opens()).toEqual([]);
  });

  it("gives the same 404 and logs a server error when the object is missing", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await servePdf(deps(), req(T_NO_OBJECT));
    expect(res.status).toBe(404);
    expect(gets).toEqual(["key-missing"]);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][0]).not.toContain(T_NO_OBJECT);
    expect(opens()).toEqual([]);
    error.mockRestore();
  });
});
