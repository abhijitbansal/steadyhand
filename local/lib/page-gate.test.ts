import { describe, expect, it } from "vitest";
import { gatePage } from "./page-gate";
import { PORT, UI_TOKEN, req, testConfig } from "./test-support";

const BASE = `http://127.0.0.1:${PORT}`;

describe("gatePage", () => {
  it("turns a valid ?t into an HttpOnly SameSite=Strict cookie and a redirect to the clean URL", () => {
    const res = gatePage(req(`${BASE}/?t=${encodeURIComponent(UI_TOKEN)}`), testConfig());
    expect(res?.status).toBe(303);
    expect(res?.headers.get("location")).toBe(`${BASE}/`);
    const cookie = res?.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`jf_ui_${PORT}=${encodeURIComponent(UI_TOKEN)}`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(/Path=\//i);
    expect(res?.headers.get("cache-control")).toBe("no-store");
  });

  it("sets the framing and sniffing protections on the redirect and on every denial", () => {
    const responses = [
      gatePage(req(`${BASE}/?t=${encodeURIComponent(UI_TOKEN)}`), testConfig()),
      gatePage(req(`${BASE}/?t=wrong`), testConfig()),
      gatePage(req(`${BASE}/`), testConfig()),
      gatePage(req(`${BASE}/`, { headers: { host: `evil.com:${PORT}` } }), testConfig()),
    ];
    for (const res of responses) {
      expect(res).not.toBeNull();
      expect(res?.headers.get("x-frame-options")).toBe("DENY");
      expect(res?.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
      expect(res?.headers.get("referrer-policy")).toBe("no-referrer");
      expect(res?.headers.get("x-content-type-options")).toBe("nosniff");
    }
  });

  it("keeps the path and other query parameters, drops only t", () => {
    const res = gatePage(req(`${BASE}/jobs/x?tab=2&t=${encodeURIComponent(UI_TOKEN)}&z=1`), testConfig());
    expect(res?.headers.get("location")).toBe(`${BASE}/jobs/x?tab=2&z=1`);
  });

  it("builds the redirect from the validated Host, not from the request URL", () => {
    const res = gatePage(req("http://evil.example/?t=" + encodeURIComponent(UI_TOKEN), { headers: { host: `localhost:${PORT}` } }), testConfig());
    expect(res?.headers.get("location")).toBe(`http://localhost:${PORT}/`);
  });

  it("rejects a wrong ?t without setting a cookie", () => {
    const res = gatePage(req(`${BASE}/?t=wrong`), testConfig());
    expect(res?.status).toBe(403);
    expect(res?.headers.get("set-cookie")).toBeNull();
  });

  it("rejects a rebinding Host even with a correct ?t", () => {
    const res = gatePage(req(`${BASE}/?t=${encodeURIComponent(UI_TOKEN)}`, { headers: { host: `evil.com:${PORT}` } }), testConfig());
    expect(res?.status).toBe(403);
    expect(res?.headers.get("set-cookie")).toBeNull();
  });

  it("lets a request with a valid cookie through (null)", () => {
    expect(gatePage(req(`${BASE}/`, { headers: { cookie: `jf_ui_${PORT}=${UI_TOKEN}` } }), testConfig())).toBeNull();
  });

  it("denies a page request with no cookie and no token", () => {
    expect(gatePage(req(`${BASE}/`), testConfig())?.status).toBe(403);
  });

  it("does not hand off a token on non-GET requests", () => {
    const res = gatePage(req(`${BASE}/?t=${encodeURIComponent(UI_TOKEN)}`, { method: "POST" }), testConfig());
    expect(res?.status).toBe(403);
    expect(res?.headers.get("set-cookie")).toBeNull();
  });
});
