import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { healthResponse } from "./health";
import { PORT, UI_TOKEN, req, testConfig } from "./test-support";

describe("healthResponse", () => {
  it("returns exactly {ok, id} with the launcher's identity, without any token", async () => {
    const res = healthResponse(req(`http://127.0.0.1:${PORT}/api/health`), testConfig());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, id: createHash("sha256").update(UI_TOKEN).digest("hex").slice(0, 16) });
  });

  it("never reveals the token itself", async () => {
    const text = await healthResponse(req(`http://127.0.0.1:${PORT}/api/health`), testConfig()).text();
    expect(text).not.toContain(UI_TOKEN);
  });

  it("still enforces the Host check", async () => {
    for (const host of [`evil.com:${PORT}`, `127.0.0.1.evil.com:${PORT}`, "127.0.0.1", `[::1]:${PORT}`]) {
      const res = healthResponse(req(`http://127.0.0.1:${PORT}/api/health`, { headers: { host } }), testConfig());
      expect(res.status).toBe(403);
      expect(await res.text()).toBe("forbidden");
    }
  });

  it("carries the framing and sniffing protections", () => {
    const h = healthResponse(req(`http://127.0.0.1:${PORT}/api/health`), testConfig()).headers;
    expect(h.get("x-frame-options")).toBe("DENY");
    expect(h.get("content-security-policy")).toBe("frame-ancestors 'none'");
    expect(h.get("referrer-policy")).toBe("no-referrer");
    expect(h.get("x-content-type-options")).toBe("nosniff");
  });

  it("is a no-store response", () => {
    expect(healthResponse(req(`http://127.0.0.1:${PORT}/api/health`), testConfig()).headers.get("cache-control")).toBe("no-store");
  });
});
