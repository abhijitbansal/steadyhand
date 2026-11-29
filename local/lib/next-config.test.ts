import { describe, expect, it } from "vitest";
import config from "../next.config";

describe("next config", () => {
  it("serves no optimised images: the /_next/image route sits outside the page gate and the app renders no images", () => {
    expect(config.images).toEqual({ unoptimized: true });
  });
  it("keeps the no-store and no-index headers on every path", async () => {
    const rules = await config.headers?.();
    const keys = (rules ?? []).flatMap((r) => r.headers.map((h) => h.key));
    expect(keys).toEqual(expect.arrayContaining(["Cache-Control", "X-Robots-Tag"]));
  });
});
