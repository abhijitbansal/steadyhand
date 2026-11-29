import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { LocalConfig } from "./config";

export const PORT = 4827;
export const UI_TOKEN = "ui-token-0123456789abcdefghijklmnop";
export const PAIR_TOKEN = "pair-token-0123456789abcdefghijklmnop";
export const FAKE_EXT_ID = "abcdefghijklmnopabcdefghijklmnop";

export function testConfig(overrides: Partial<LocalConfig> = {}): LocalConfig {
  const dir = mkdtempSync(path.join(tmpdir(), "jf-local-test-"));
  const pairTokenFile = path.join(dir, "pair-token");
  writeFileSync(pairTokenFile, `${PAIR_TOKEN}\n`, { mode: 0o600 });
  return { root: dir, python: "python3", port: PORT, uiToken: UI_TOKEN, pairTokenFile, repo: dir, ...overrides };
}

export function req(url: string, init: { method?: string; headers?: Record<string, string> } = {}): Request {
  const headers = { host: `127.0.0.1:${PORT}`, ...init.headers };
  return new Request(url, { method: init.method ?? "GET", headers });
}
