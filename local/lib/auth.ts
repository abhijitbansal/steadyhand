import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { LocalConfig } from "./config";
import { EXTENSION_ID } from "./extension-id";
import { SECURITY_HEADERS } from "./security-headers";

/** Cookies are not port-scoped, so two instances on one host would clobber a shared name. */
export const uiCookieName = (port: number): string => `jf_ui_${port}`;
export const UI_HEADER = "x-jf-ui-token";
export const PAIR_HEADER = "x-jf-pair-token";
export const CSRF_HEADER = "x-jf-csrf";
const CSRF_MESSAGE = "jf-csrf-v1";

const UNSET_EXTENSION = "unset";
const SAFE_METHODS = new Set(["GET", "HEAD"]);

export type AuthKind = "ui" | "ext";

export function forbidden(): Response {
  return new Response("forbidden", { status: 403, headers: SECURITY_HEADERS });
}

/** Constant time on both content and length: compare fixed-size digests. */
export function safeEqual(a: string, b: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}

/** DNS-rebinding defence: the Host header must be exactly the loopback name and our port. No suffixes, no trailing dot. */
export function allowedHost(host: string | null, port: number): boolean {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

export function cookieValue(header: string | null, name: string): string | null {
  for (const part of (header ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index > 0 && part.slice(0, index).trim() === name) {
      const raw = part.slice(index + 1).trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * The only credential a rendered page may carry. It is derived one way from the UI token (HMAC), so the token itself
 * never reaches HTML or client code. It authorizes browser writes only together with the session cookie.
 */
export function csrfToken(cfg: LocalConfig): string {
  return createHmac("sha256", cfg.uiToken).update(CSRF_MESSAGE).digest("hex");
}

function uiAllowed(req: Request, host: string, cfg: LocalConfig): boolean {
  if (!cfg.uiToken) return false;
  const cookie = cookieValue(req.headers.get("cookie"), uiCookieName(cfg.port));
  const cookieOk = cookie !== null && safeEqual(cookie, cfg.uiToken);
  if (SAFE_METHODS.has(req.method.toUpperCase())) {
    const header = req.headers.get(UI_HEADER);
    return header !== null ? safeEqual(header, cfg.uiToken) : cookieOk;
  }
  // A cookie rides along on any request the browser makes, so it never authorizes a write by itself:
  // a write also needs the token header (scripts) or the derived csrf header (pages), plus a local Origin.
  const header = req.headers.get(UI_HEADER);
  const csrf = req.headers.get(CSRF_HEADER);
  const credential = (header !== null && safeEqual(header, cfg.uiToken)) || (csrf !== null && cookieOk && safeEqual(csrf, csrfToken(cfg)));
  return credential && req.headers.get("origin") === `http://${host}`;
}

/** The one reader of the pairing token file: the ext routes compare against it and the authenticated pair card shows it. */
export async function pairToken(file: string): Promise<string | null> {
  try {
    const token = (await readFile(file, "utf8")).trim();
    return token === "" ? null : token;
  } catch {
    return null; // missing or unreadable: no extension may connect
  }
}

async function extAllowed(req: Request, cfg: LocalConfig, extensionId: string): Promise<boolean> {
  if (!extensionId || extensionId === UNSET_EXTENSION) return false;
  if (req.headers.get("origin") !== `chrome-extension://${extensionId}`) return false;
  const presented = req.headers.get(PAIR_HEADER);
  const expected = await pairToken(cfg.pairTokenFile);
  return presented !== null && expected !== null && safeEqual(presented, expected);
}

/** Synchronous ui check (host, token, and for writes header plus origin). Null when allowed, else a bare 403. */
export function authorizeUi(req: Request, cfg: LocalConfig): Response | null {
  const host = req.headers.get("host");
  if (!allowedHost(host, cfg.port) || host === null) return forbidden();
  return uiAllowed(req, host, cfg) ? null : forbidden();
}

/** Tests inject the extension id; production goes through `authorize`. Returns null when allowed, else a bare 403. */
export async function authorizeWith(req: Request, kind: AuthKind, cfg: LocalConfig, extensionId: string): Promise<Response | null> {
  if (kind === "ui") return authorizeUi(req, cfg);
  if (!allowedHost(req.headers.get("host"), cfg.port)) return forbidden();
  return (await extAllowed(req, cfg, extensionId)) ? null : forbidden();
}

export function authorize(req: Request, kind: AuthKind, cfg: LocalConfig): Promise<Response | null> {
  return authorizeWith(req, kind, cfg, EXTENSION_ID);
}

/** CORS for the extension only: no allow-origin at all for anything else, so a web page can never read a response. */
export function corsHeaders(origin: string | null, extensionId: string = EXTENSION_ID): HeadersInit {
  const base = { Vary: "Origin" };
  if (!extensionId || extensionId === UNSET_EXTENSION || origin !== `chrome-extension://${extensionId}`) return base;
  return {
    ...base,
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": "content-type, x-jf-pair-token",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  };
}
