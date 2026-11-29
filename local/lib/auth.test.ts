import { createHmac } from "node:crypto";
import { chmodSync, unlinkSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { authorize, authorizeWith, corsHeaders, csrfToken, forbidden, uiCookieName } from "./auth";
import { FAKE_EXT_ID, PAIR_TOKEN, PORT, UI_TOKEN, req, testConfig } from "./test-support";

const BASE = `http://127.0.0.1:${PORT}`;
const uiGet = (headers: Record<string, string> = {}) => req(`${BASE}/api/x`, { headers: { "x-jf-ui-token": UI_TOKEN, ...headers } });
const uiPost = (headers: Record<string, string> = {}) =>
  req(`${BASE}/api/x`, { method: "POST", headers: { "x-jf-ui-token": UI_TOKEN, origin: BASE, ...headers } });
const ext = (headers: Record<string, string> = {}) =>
  req(`${BASE}/api/ext`, { headers: { "x-jf-pair-token": PAIR_TOKEN, origin: `chrome-extension://${FAKE_EXT_ID}`, ...headers } });

const denied = (r: Response | null) => {
  expect(r).not.toBeNull();
  expect(r?.status).toBe(403);
};

describe("authorize: host", () => {
  it("test_rejects_rebinding_host", async () => {
    const cfg = testConfig();
    const hosts = [
      `127.0.0.1.evil.com:${PORT}`,
      `localhost.evil.com:${PORT}`,
      `evil.com:${PORT}`,
      `[::1]:${PORT}`,
      `127.0.0.1.:${PORT}`,
      `localhost.:${PORT}`,
      `127.0.0.1:${PORT + 1}`,
      `localhost:${PORT + 1}`,
      "127.0.0.1",
      "localhost",
      "",
    ];
    for (const host of hosts) {
      denied(await authorize(uiGet({ host }), "ui", cfg));
      denied(await authorizeWith(ext({ host }), "ext", cfg, FAKE_EXT_ID));
    }
  });

  it("test_rejects_missing_host_header", async () => {
    const request = new Request(`${BASE}/api/x`, { headers: { "x-jf-ui-token": UI_TOKEN } });
    request.headers.delete("host");
    denied(await authorize(request, "ui", testConfig()));
  });
});

describe("authorize: ui", () => {
  it("test_rejects_missing_ui_token", async () => {
    denied(await authorize(req(`${BASE}/api/x`), "ui", testConfig()));
  });

  it("test_rejects_wrong_ui_token", async () => {
    const cfg = testConfig();
    denied(await authorize(uiGet({ "x-jf-ui-token": UI_TOKEN.slice(0, -1) + "X" }), "ui", cfg));
    denied(await authorize(uiGet({ "x-jf-ui-token": "short" }), "ui", cfg));
    denied(await authorize(uiGet({ "x-jf-ui-token": "" }), "ui", cfg));
    denied(await authorize(req(`${BASE}/api/x`, { headers: { cookie: `${uiCookieName(PORT)}=wrong` } }), "ui", cfg));
  });

  it("rejects everything when the configured ui token is empty", async () => {
    denied(await authorize(uiGet({ "x-jf-ui-token": "" }), "ui", testConfig({ uiToken: "" })));
  });

  it("allows a GET carrying only the cookie", async () => {
    const r = await authorize(req(`${BASE}/api/x`, { headers: { cookie: `other=1; ${uiCookieName(PORT)}=${UI_TOKEN}` } }), "ui", testConfig());
    expect(r).toBeNull();
  });

  it("the cookie name is port-qualified: the unqualified or another port's cookie is not accepted", async () => {
    const cfg = testConfig();
    expect(uiCookieName(PORT)).toBe(`jf_ui_${PORT}`);
    denied(await authorize(req(`${BASE}/api/x`, { headers: { cookie: `jf_ui=${UI_TOKEN}` } }), "ui", cfg));
    denied(await authorize(req(`${BASE}/api/x`, { headers: { cookie: `jf_ui_${PORT + 1}=${UI_TOKEN}` } }), "ui", cfg));
  });

  it("test_post_with_cookie_only_is_rejected", async () => {
    const request = req(`${BASE}/api/x`, { method: "POST", headers: { cookie: `${uiCookieName(PORT)}=${UI_TOKEN}`, origin: BASE } });
    denied(await authorize(request, "ui", testConfig()));
  });

  it("test_post_with_foreign_origin_is_rejected", async () => {
    const cfg = testConfig();
    denied(await authorize(uiPost({ origin: "https://evil.com" }), "ui", cfg));
    denied(await authorize(uiPost({ origin: `http://127.0.0.1:${PORT + 1}` }), "ui", cfg));
    denied(await authorize(uiPost({ origin: "null" }), "ui", cfg));
    const noOrigin = req(`${BASE}/api/x`, { method: "POST", headers: { "x-jf-ui-token": UI_TOKEN } });
    denied(await authorize(noOrigin, "ui", cfg));
  });

  it("applies the header and origin rules to PUT, PATCH and DELETE too", async () => {
    const cfg = testConfig();
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      const cookieOnly = req(`${BASE}/api/x`, { method, headers: { cookie: `${uiCookieName(PORT)}=${UI_TOKEN}`, origin: BASE } });
      denied(await authorize(cookieOnly, "ui", cfg));
    }
  });

  it("does not accept the pair token as a ui token, nor the ui token as a pair token", async () => {
    denied(await authorize(uiGet({ "x-jf-ui-token": PAIR_TOKEN }), "ui", testConfig()));
    denied(await authorizeWith(ext({ "x-jf-pair-token": UI_TOKEN }), "ext", testConfig(), FAKE_EXT_ID));
  });
});

describe("authorize: ext", () => {
  it("test_ext_rejects_web_origin", async () => {
    const cfg = testConfig();
    denied(await authorizeWith(ext({ origin: "https://evil.com" }), "ext", cfg, FAKE_EXT_ID));
    denied(await authorizeWith(ext({ origin: BASE }), "ext", cfg, FAKE_EXT_ID));
    denied(await authorizeWith(ext({ origin: "chrome-extension://someotherextensionidxxxxxxxxxxx" }), "ext", cfg, FAKE_EXT_ID));
    const noOrigin = req(`${BASE}/api/ext`, { headers: { "x-jf-pair-token": PAIR_TOKEN } });
    denied(await authorizeWith(noOrigin, "ext", cfg, FAKE_EXT_ID));
  });

  it("test_ext_rejects_wrong_pair_token", async () => {
    const cfg = testConfig();
    denied(await authorizeWith(ext({ "x-jf-pair-token": PAIR_TOKEN + "x" }), "ext", cfg, FAKE_EXT_ID));
    denied(await authorizeWith(ext({ "x-jf-pair-token": "" }), "ext", cfg, FAKE_EXT_ID));
    const none = req(`${BASE}/api/ext`, { headers: { origin: `chrome-extension://${FAKE_EXT_ID}` } });
    denied(await authorizeWith(none, "ext", cfg, FAKE_EXT_ID));
  });

  it("test_ext_fails_closed_when_token_file_missing", async () => {
    const cfg = testConfig();
    unlinkSync(cfg.pairTokenFile);
    denied(await authorizeWith(ext(), "ext", cfg, FAKE_EXT_ID));
  });

  it("fails closed when the token file is unreadable", async () => {
    const cfg = testConfig();
    chmodSync(cfg.pairTokenFile, 0o000);
    const r = await authorizeWith(ext(), "ext", cfg, FAKE_EXT_ID);
    chmodSync(cfg.pairTokenFile, 0o600);
    // root can read a 0000 file; the test only proves fail-closed where the OS enforces the mode
    if (process.getuid?.() !== 0) denied(r);
  });

  it("fails closed when the token file is empty", async () => {
    const cfg = testConfig({ pairTokenFile: testConfig().pairTokenFile });
    const { writeFileSync } = await import("node:fs");
    writeFileSync(cfg.pairTokenFile, "\n");
    denied(await authorizeWith(ext({ "x-jf-pair-token": "" }), "ext", cfg, FAKE_EXT_ID));
  });

  it("re-reads the token file on every call (rotation takes effect immediately)", async () => {
    const cfg = testConfig();
    const { writeFileSync } = await import("node:fs");
    expect(await authorizeWith(ext(), "ext", cfg, FAKE_EXT_ID)).toBeNull();
    writeFileSync(cfg.pairTokenFile, "rotated-token-0123456789abcdefghij\n");
    denied(await authorizeWith(ext(), "ext", cfg, FAKE_EXT_ID));
  });

  it("denies every ext request while EXTENSION_ID is the unset placeholder", async () => {
    const cfg = testConfig();
    denied(await authorize(ext({ origin: "chrome-extension://unset" }), "ext", cfg));
    denied(await authorizeWith(ext({ origin: "chrome-extension://unset" }), "ext", cfg, "unset"));
    denied(await authorizeWith(ext({ origin: "chrome-extension://" }), "ext", cfg, ""));
  });
});

describe("authorize: valid requests", () => {
  it("test_valid_ui_and_ext_requests_pass", async () => {
    const cfg = testConfig();
    expect(await authorize(uiGet(), "ui", cfg)).toBeNull();
    expect(await authorize(uiPost(), "ui", cfg)).toBeNull();
    expect(await authorize(uiPost({ host: `localhost:${PORT}`, origin: `http://localhost:${PORT}` }), "ui", cfg)).toBeNull();
    expect(await authorizeWith(ext(), "ext", cfg, FAKE_EXT_ID)).toBeNull();
    const post = req(`${BASE}/api/ext`, {
      method: "POST",
      headers: { "x-jf-pair-token": PAIR_TOKEN, origin: `chrome-extension://${FAKE_EXT_ID}` },
    });
    expect(await authorizeWith(post, "ext", cfg, FAKE_EXT_ID)).toBeNull();
  });

  it("denial is a bare 403 'forbidden' with no detail", async () => {
    const r = await authorize(req(`${BASE}/api/x`), "ui", testConfig());
    expect(r?.status).toBe(403);
    expect(await r?.text()).toBe("forbidden");
  });
});

describe("denial headers", () => {
  it("a 403 carries the framing and sniffing protections", () => {
    const r = forbidden();
    expect(r.headers.get("x-frame-options")).toBe("DENY");
    expect(r.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
    expect(r.headers.get("referrer-policy")).toBe("no-referrer");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
  });
});

describe("corsHeaders", () => {
  it("allows only the extension origin, with the two request headers", () => {
    const ok = corsHeaders(`chrome-extension://${FAKE_EXT_ID}`, FAKE_EXT_ID) as Record<string, string>;
    expect(ok["Access-Control-Allow-Origin"]).toBe(`chrome-extension://${FAKE_EXT_ID}`);
    expect(ok["Access-Control-Allow-Headers"]).toBe("content-type, x-jf-pair-token");
    expect(ok["Vary"]).toBe("Origin");
  });

  it("returns no allow-origin for web origins, null, or the unset placeholder", () => {
    for (const origin of ["https://evil.com", `http://127.0.0.1:${PORT}`, null, "chrome-extension://unset"]) {
      const h = corsHeaders(origin, "unset") as Record<string, string>;
      expect(h["Access-Control-Allow-Origin"]).toBeUndefined();
    }
    const h = corsHeaders("https://evil.com", FAKE_EXT_ID) as Record<string, string>;
    expect(h["Access-Control-Allow-Origin"]).toBeUndefined();
  });
});

describe("authorize: csrf (browser writes)", () => {
  const cookie = `${uiCookieName(PORT)}=${UI_TOKEN}`;
  const csrfPost = (headers: Record<string, string> = {}) =>
    req(`${BASE}/api/x`, { method: "POST", headers: { cookie, origin: BASE, "x-jf-csrf": csrfToken(testConfig()), ...headers } });

  it("csrfToken is a stable hex HMAC-SHA256 of 'jf-csrf-v1' keyed by the ui token, and is not the token", () => {
    const cfg = testConfig();
    expect(csrfToken(cfg)).toBe(createHmac("sha256", UI_TOKEN).update("jf-csrf-v1").digest("hex"));
    expect(csrfToken(cfg)).toMatch(/^[0-9a-f]{64}$/);
    expect(csrfToken(cfg)).not.toContain(UI_TOKEN);
    expect(csrfToken(testConfig({ uiToken: UI_TOKEN + "x" }))).not.toBe(csrfToken(cfg));
  });

  it("accepts a POST with the session cookie, a local Origin and the csrf header", async () => {
    expect(await authorize(csrfPost(), "ui", testConfig())).toBeNull();
  });

  it("rejects a wrong, empty or missing csrf value", async () => {
    const cfg = testConfig();
    denied(await authorize(csrfPost({ "x-jf-csrf": "0".repeat(64) }), "ui", cfg));
    denied(await authorize(csrfPost({ "x-jf-csrf": "" }), "ui", cfg));
    denied(await authorize(csrfPost({ "x-jf-csrf": UI_TOKEN }), "ui", cfg));
    const missing = req(`${BASE}/api/x`, { method: "POST", headers: { cookie, origin: BASE } });
    denied(await authorize(missing, "ui", cfg));
  });

  it("the csrf header alone, without the session cookie, does not authorize", async () => {
    const noCookie = req(`${BASE}/api/x`, { method: "POST", headers: { origin: BASE, "x-jf-csrf": csrfToken(testConfig()) } });
    denied(await authorize(noCookie, "ui", testConfig()));
  });

  it("still enforces origin and host with a valid csrf value", async () => {
    const cfg = testConfig();
    denied(await authorize(csrfPost({ origin: "https://evil.com" }), "ui", cfg));
    denied(await authorize(csrfPost({ host: `evil.com:${PORT}` }), "ui", cfg));
    const noOrigin = req(`${BASE}/api/x`, { method: "POST", headers: { cookie, "x-jf-csrf": csrfToken(cfg) } });
    denied(await authorize(noOrigin, "ui", cfg));
  });

  it("the csrf value does not authorize reads in place of the token (GET needs the cookie or token)", async () => {
    const getWithCsrfOnly = req(`${BASE}/api/x`, { headers: { "x-jf-csrf": csrfToken(testConfig()) } });
    denied(await authorize(getWithCsrfOnly, "ui", testConfig()));
  });

  it("a csrf header for a different ui token is rejected", async () => {
    const other = csrfToken(testConfig({ uiToken: "another-token-0123456789abcdefghij" }));
    denied(await authorize(csrfPost({ "x-jf-csrf": other }), "ui", testConfig()));
  });
});
