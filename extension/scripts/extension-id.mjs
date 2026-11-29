#!/usr/bin/env node
// Derives the unpacked extension's id from the public `key` in manifest.json and pins it in
// local/lib/extension-id.ts. Chrome's rule: SHA-256 of the DER public key, first 16 bytes, each hex digit
// mapped 0-9a-f -> a-p. Run it after changing `key`; local/lib/extension-id.test.ts fails when the two drift.
//   node extension/scripts/extension-id.mjs           rewrite local/lib/extension-id.ts
//   node extension/scripts/extension-id.mjs --print   print the id only
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const MANIFEST = path.join(here, "..", "manifest.json");
const TARGET = path.join(here, "..", "..", "local", "lib", "extension-id.ts");
const ID_LINE = /^export const EXTENSION_ID = "[^"]*";$/m;

export function extensionIdFromKey(keyBase64) {
  const der = Buffer.from(keyBase64, "base64");
  if (der.length < 100) throw new Error("manifest key is not a base64 DER public key");
  const hex = createHash("sha256").update(der).digest("hex").slice(0, 32);
  return [...hex].map((digit) => String.fromCharCode("a".charCodeAt(0) + Number.parseInt(digit, 16))).join("");
}

export function manifestExtensionId(manifestPath = MANIFEST) {
  const { key } = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (typeof key !== "string" || key === "") throw new Error("manifest.json has no key");
  return extensionIdFromKey(key);
}

function main() {
  const id = manifestExtensionId();
  if (process.argv.includes("--print")) return console.log(id);
  const source = readFileSync(TARGET, "utf8");
  if (!ID_LINE.test(source)) throw new Error(`${TARGET}: no 'export const EXTENSION_ID = "...";' line to rewrite`);
  writeFileSync(TARGET, source.replace(ID_LINE, `export const EXTENSION_ID = "${id}";`));
  console.log(`pinned ${id} in local/lib/extension-id.ts`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
