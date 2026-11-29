import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pairToken } from "./auth";
import { PAIR_TOKEN, testConfig } from "./test-support";

describe("pairToken (the one reader the ext routes and the pair card share)", () => {
  it("returns the trimmed token", async () => {
    expect(await pairToken(testConfig().pairTokenFile)).toBe(PAIR_TOKEN);
  });
  it("is null when the file is missing or blank", async () => {
    const cfg = testConfig();
    expect(await pairToken(`${cfg.pairTokenFile}.missing`)).toBeNull();
    writeFileSync(cfg.pairTokenFile, "\n");
    expect(await pairToken(cfg.pairTokenFile)).toBeNull();
  });
});
