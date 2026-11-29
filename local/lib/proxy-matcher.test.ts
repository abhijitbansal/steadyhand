import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config, proxy } from "../proxy";
import { PORT, testConfig } from "./test-support";

const BASE = `http://127.0.0.1:${PORT}`;

function setEnv(): void {
  const cfg = testConfig();
  vi.stubEnv("JF_ROOT", cfg.root);
  vi.stubEnv("JF_PYTHON", cfg.python);
  vi.stubEnv("JF_LOCAL_PORT", String(cfg.port));
  vi.stubEnv("JF_LOCAL_UI_TOKEN", cfg.uiToken);
  vi.stubEnv("JF_LOCAL_PAIR_TOKEN_FILE", cfg.pairTokenFile);
  vi.stubEnv("JF_LOCAL_REPO", cfg.repo);
}

// No cookie: a gated page answers 403, a path the proxy lets through answers with Next's pass-through marker.
const fetchPage = (path: string) => proxy(new NextRequest(`${BASE}${path}`, { headers: { host: `127.0.0.1:${PORT}` } }));
const passesThrough = (res: Response) => res.status === 200 && res.headers.get("x-middleware-next") === "1";

describe("proxy page gate", () => {
  beforeEach(setEnv);
  afterEach(() => vi.unstubAllEnvs());

  it("lets the browser fetch exactly the tab icons and the image route without the cookie", () => {
    for (const path of ["/favicon.ico", "/icon.svg", "/apple-icon.png", "/_next/image"]) {
      expect(passesThrough(fetchPage(path)), path).toBe(true);
    }
  });

  it("gates every look-alike of those paths", () => {
    const lookAlikes = [
      "/icon.svg.php", "/icon.svgfoo", "/icon.svg/x", "/apple-icon.pngx", "/apple-icon.png/x",
      "/iconXsvg", "/favicon.ico.x", "/favicon.icoX", "/_next/imagefoo", "/_next/image/x",
    ];
    for (const path of lookAlikes) expect(fetchPage(path).status, path).toBe(403);
  });

  it("gates pages", () => {
    for (const path of ["/", "/jobs/x", "/queue", "/pair"]) expect(fetchPage(path).status, path).toBe(403);
  });
});

describe("proxy matcher", () => {
  const matched = (path: string) => new RegExp(`^${config.matcher[0]}$`).test(path);

  it("excludes only /api/ and the static asset folder, by whole path segment", () => {
    for (const path of ["/api/ext/fillplan", "/_next/static/chunks/a.js"]) expect(matched(path), path).toBe(false);
    for (const path of ["/apix", "/_next/staticfoo", "/api"]) expect(matched(path), path).toBe(true);
  });

  it("routes the icon paths through proxy() instead of skipping it", () => {
    for (const path of ["/favicon.ico", "/icon.svg", "/apple-icon.png", "/_next/image"]) expect(matched(path), path).toBe(true);
  });
});
