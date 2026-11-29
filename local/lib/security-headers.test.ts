import { describe, expect, it } from "vitest";
import config from "../next.config";
import { SECURITY_HEADERS } from "./security-headers";

describe("security headers", () => {
  it("define the four protections", () => {
    expect(SECURITY_HEADERS).toMatchObject({
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "frame-ancestors 'none'",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    });
  });

  it("next.config applies them to every route", async () => {
    const rules = (await config.headers?.()) ?? [];
    const all = rules.find((rule) => rule.source === "/:path*");
    const byKey = Object.fromEntries((all?.headers ?? []).map((h) => [h.key, h.value]));
    for (const [key, value] of Object.entries(SECURITY_HEADERS)) expect(byKey[key]).toBe(value);
  });
});
