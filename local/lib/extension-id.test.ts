import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { EXTENSION_ID } from "./extension-id";

const REPO = path.resolve(__dirname, "..", "..");
const MANIFEST = path.join(REPO, "extension", "manifest.json");

/** Chrome's rule, written out independently of extension/scripts/extension-id.mjs: SHA-256 of the DER key, first 16 bytes, hex digits 0-f -> a-p. */
function idFromKey(base64: string): string {
  const hex = createHash("sha256").update(Buffer.from(base64, "base64")).digest("hex").slice(0, 32);
  return [...hex].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join("");
}

describe("EXTENSION_ID", () => {
  it("is a pinned 32 character a-p id, not the unset placeholder", () => {
    expect(EXTENSION_ID).toMatch(/^[a-p]{32}$/);
    expect(EXTENSION_ID).not.toBe("unset");
  });

  it("equals the id derived from the key in extension/manifest.json (they cannot drift)", () => {
    const { key } = JSON.parse(readFileSync(MANIFEST, "utf8")) as { key: string };
    expect(key).toMatch(/^[A-Za-z0-9+/]{300,}={0,2}$/);
    expect(EXTENSION_ID).toBe(idFromKey(key));
  });

  it("agrees with the pin script's own derivation", async () => {
    const script = await import("../../extension/scripts/extension-id.mjs");
    expect(script.manifestExtensionId()).toBe(EXTENSION_ID);
  });

  it("is a plain string literal in the source: nothing computed at run time, no environment seam", () => {
    const source = readFileSync(path.join(__dirname, "extension-id.ts"), "utf8");
    expect(source).toContain(`export const EXTENSION_ID = "${EXTENSION_ID}";`);
    expect(source).not.toMatch(/process\.env|JF_LOCAL_TEST_EXTENSION_ID|currentExtensionId/);
  });

  it("the manifest holds a public key only (no private key material anywhere in extension/)", () => {
    const text = readFileSync(MANIFEST, "utf8");
    expect(text).not.toMatch(/PRIVATE KEY/);
    const { key } = JSON.parse(text) as { key: string };
    const der = Buffer.from(key, "base64");
    expect(der.length).toBeLessThan(400); // a 2048-bit RSA SubjectPublicKeyInfo is 294 bytes; a private key is over 1000
  });
});
