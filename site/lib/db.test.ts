import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { activePdf, findActiveLink, findDossier, humanOpensPerDay, linkStats, recordOpen } from "./db";
import { freshDb } from "./testing/fake-d1";

const T_ACTIVE = "a".repeat(22);
const T_REVOKED = "b".repeat(22);
const T_NONE = "c".repeat(22);

let sqlite: DatabaseSync;
let db: D1Database;

beforeEach(() => {
  ({ sqlite, db } = freshDb());
  sqlite.exec(`INSERT INTO links (token, alias, intro, revoked) VALUES
    ('${T_ACTIVE}', 'zeta', 'hello', NULL),
    ('${T_REVOKED}', 'beta', 'bye', '2026-01-01T00:00:00Z'),
    ('${T_NONE}', 'alpha', 'hi', NULL)`);
  sqlite.exec(`INSERT INTO dossiers (token, kind, resume_json, pdf_key) VALUES
    ('${T_ACTIVE}', 'company', '[]', 'key-active'),
    ('${T_REVOKED}', 'general', '[]', 'key-revoked')`);
});

const open = (token: string, cls: "human" | "scanner" | "unfurl") =>
  recordOpen(db, { token, ua: "ua", asn: 1, country: "US", cls });

describe("findActiveLink", () => {
  it("returns null for a revoked link (kill switch)", async () => {
    expect(await findActiveLink(db, T_REVOKED)).toBeNull();
  });
  it("returns null for an unknown token", async () => {
    expect(await findActiveLink(db, "z".repeat(22))).toBeNull();
  });
  it("returns the link for an active token", async () => {
    expect(await findActiveLink(db, T_ACTIVE)).toEqual({ token: T_ACTIVE, alias: "zeta", intro: "hello" });
  });
});

describe("recordOpen / linkStats", () => {
  it("counts an inserted open in its class", async () => {
    await open(T_ACTIVE, "unfurl");
    await open(T_ACTIVE, "human");
    const row = (await linkStats(db)).find((r) => r.token === T_ACTIVE)!;
    expect([row.human, row.scanner, row.unfurl]).toEqual([1, 0, 1]);
  });

  it("returns 0 counts, not null, for a link with no opens", async () => {
    const row = (await linkStats(db)).find((r) => r.token === T_NONE)!;
    expect([row.human, row.scanner, row.unfurl]).toEqual([0, 0, 0]);
    expect(row.first_open).toBeNull();
    expect(row.last_human).toBeNull();
  });

  it("orders by last_human desc, nulls last, then alias", async () => {
    await open(T_ACTIVE, "human");
    const order = (await linkStats(db)).map((r) => r.alias);
    expect(order).toEqual(["zeta", "alpha", "beta"]);
  });

  it("truncates ua to 512 chars", async () => {
    await recordOpen(db, { token: T_ACTIVE, ua: "x".repeat(2000), asn: null, country: null, cls: "human" });
    const stored = sqlite.prepare("SELECT ua FROM opens").get() as { ua: string };
    expect(stored.ua).toHaveLength(512);
  });

  it("keeps a null ua null", async () => {
    await recordOpen(db, { token: T_ACTIVE, ua: null, asn: null, country: null, cls: "scanner" });
    const stored = sqlite.prepare("SELECT ua FROM opens").get() as { ua: string | null };
    expect(stored.ua).toBeNull();
  });

  it("a pdf event does not count as a human open and shows in pdf", async () => {
    await recordOpen(db, { token: T_ACTIVE, ua: "ua", asn: 1, country: "US", cls: "human", event: "pdf" });
    await recordOpen(db, { token: T_ACTIVE, ua: "ua", asn: 1, country: "US", cls: "scanner", event: "pdf" });
    const row = (await linkStats(db)).find((r) => r.token === T_ACTIVE)!;
    expect([row.human, row.scanner, row.unfurl, row.pdf]).toEqual([0, 0, 0, 1]);
    expect(row.first_open).toBeNull();
    expect(row.last_human).toBeNull();
  });

  it("event defaults to open", async () => {
    await open(T_ACTIVE, "human");
    const stored = sqlite.prepare("SELECT event FROM opens").get() as { event: string };
    expect(stored.event).toBe("open");
  });

  it("kind comes from the dossier row and is null without one", async () => {
    const stats = await linkStats(db);
    expect(stats.find((r) => r.token === T_ACTIVE)!.kind).toBe("company");
    expect(stats.find((r) => r.token === T_REVOKED)!.kind).toBe("general");
    expect(stats.find((r) => r.token === T_NONE)!.kind).toBeNull();
    expect(stats.find((r) => r.token === T_NONE)!.pdf).toBe(0);
  });
});

describe("findDossier / activePdfKey", () => {
  it("returns the dossier row for a token and null without one", async () => {
    expect((await findDossier(db, T_ACTIVE))?.pdf_key).toBe("key-active");
    expect(await findDossier(db, T_NONE)).toBeNull();
  });
  it("selects highlights_json: NULL on a row written before migration 0006, the stored text after", async () => {
    expect((await findDossier(db, T_ACTIVE))?.highlights_json).toBeNull();
    sqlite.prepare("UPDATE dossiers SET highlights_json = ? WHERE token = ?").run('["A (Acme)"]', T_ACTIVE);
    expect((await findDossier(db, T_ACTIVE))?.highlights_json).toBe('["A (Acme)"]');
  });
  it("activePdf is null for a revoked link, an unknown token, and an active link without a dossier", async () => {
    expect((await activePdf(db, T_ACTIVE, "resume"))?.key).toBe("key-active");
    expect(await activePdf(db, T_REVOKED, "resume")).toBeNull();
    expect(await activePdf(db, T_NONE, "resume")).toBeNull();
    expect(await activePdf(db, "z".repeat(22), "resume")).toBeNull();
  });

  it("activePdf gives the cover key only when the dossier has one, with company and role", async () => {
    expect(await activePdf(db, T_ACTIVE, "cover")).toBeNull();
    sqlite.prepare("UPDATE dossiers SET cover_pdf_key = 'key-cover', company = 'Acme', role = 'VP' WHERE token = ?").run(T_ACTIVE);
    expect(await activePdf(db, T_ACTIVE, "cover")).toEqual({ key: "key-cover", company: "Acme", role: "VP" });
  });
});

describe("humanOpensPerDay", () => {
  const at = (token: string, ts: string, cls: string, event = "open") =>
    sqlite.prepare("INSERT INTO opens (token, ts, class, event) VALUES (?, ?, ?, ?)").run(token, ts, cls, event);

  it("groups human page opens by UTC day since the cutoff and ignores scanners and pdf downloads", async () => {
    at(T_ACTIVE, "2026-10-18T09:00:00.000Z", "human");
    at(T_ACTIVE, "2026-10-18T23:00:00.000Z", "human");
    at(T_ACTIVE, "2026-10-19T01:00:00.000Z", "human");
    at(T_ACTIVE, "2026-10-19T02:00:00.000Z", "scanner");
    at(T_ACTIVE, "2026-10-19T03:00:00.000Z", "human", "pdf");
    at(T_ACTIVE, "2026-09-01T03:00:00.000Z", "human");
    expect(await humanOpensPerDay(db, "2026-10-01")).toEqual([
      { day: "2026-10-18", n: 2 },
      { day: "2026-10-19", n: 1 },
    ]);
  });
  it("returns an empty list when nothing matches", async () => {
    expect(await humanOpensPerDay(db, "2026-10-01")).toEqual([]);
  });
});
