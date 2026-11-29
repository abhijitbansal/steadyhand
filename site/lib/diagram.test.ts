import { beforeEach, describe, expect, it } from "vitest";
import { serveDiagram } from "./diagram";
import { freshDb } from "./testing/fake-d1";

const ACTIVE = "a".repeat(22);
const REVOKED = "b".repeat(22);
const HIDDEN = "d".repeat(22);
const PAGE = "<!doctype html><title>diagram</title>";

let db: D1Database;

beforeEach(() => {
  const fresh = freshDb();
  db = fresh.db;
  fresh.sqlite.exec(`INSERT INTO links (token, alias, intro, revoked) VALUES
    ('${ACTIVE}', 'Co', '', NULL),
    ('${REVOKED}', 'Old', '', '2026-01-01T00:00:00Z'),
    ('${HIDDEN}', 'Focused', '', NULL)`);
  fresh.sqlite.exec(`INSERT INTO dossiers (token, kind, resume_json, pdf_key, show_system) VALUES ('${HIDDEN}', 'company', '[]', 'k', 0)`);
});

describe("serveDiagram", () => {
  it("serves the page with privacy headers and a same-origin frame policy to an active link", async () => {
    const res = await serveDiagram(db, ACTIVE, PAGE);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(PAGE);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'self'");
  });

  it.each([
    ["a revoked token", REVOKED],
    ["an unknown token", "c".repeat(22)],
    ["a malformed token", "short"],
    ["a link whose dossier hides the system", HIDDEN],
  ])("returns the same bare 404 for %s", async (_name, token) => {
    const res = await serveDiagram(db, token, PAGE);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Not found");
  });
});
