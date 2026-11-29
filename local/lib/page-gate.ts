import { allowedHost, authorizeUi, forbidden, safeEqual, uiCookieName } from "./auth";
import type { LocalConfig } from "./config";
import { SECURITY_HEADERS } from "./security-headers";

/*
 * Accepted residual risks (owner ruling 2026-10-21; Task 12 docs can copy this block).
 *
 * 1. The `jf_ui_<port>` cookie is not port-scoped. Browsers send cookies per host, not per port, and SameSite=Strict
 *    does not help because 127.0.0.1:<other port> is same-site. Any other loopback listener the browser talks to
 *    (a dev server, a Docker or VM port-forward, a local tool that logs request headers) receives the UI token and
 *    could replay it with its own Host and Origin headers. The cookie value is the UI token itself, and the API
 *    header token is the same value: there is no separate session secret. A captured cookie therefore gives read AND
 *    write access from any non-browser client, and the derived CSRF value is not a second factor against cookie
 *    theft. Mitigations in place: per-launch token,
 *    HttpOnly, port-qualified cookie name (two instances do not overwrite each other), Host allow-list, loopback bind.
 * 2. Never embed the raw UI token in rendered HTML (a cookie-gated page that carries it hands it to anything that
 *    replays the cookie). Client code that needs to write must not read it from the page.
 * 3. The token travels once in the `?t=` URL, so the browser's history keeps the pre-redirect URL for the life of
 *    that launch's token. The redirect itself is immediate (303, no document), so there is no Referer leak.
 * 4. `/_next/static/` (matcher) and the exact paths `/_next/image`, `/favicon.ico`, `/icon.svg` and `/apple-icon.png`
 *    (checked in proxy.ts; the tab icons carry no owner data) skip this gate (no Host check). A longer path that only
 *    starts with one of them is gated. Owner data must never be bundled into client code.
 */

const HANDOFF_PARAM = "t";
const REDIRECT_STATUS = 303;

/**
 * Gate for page requests (used by proxy.ts). Returns a Response to send instead of the page, or null to let it render.
 * `?t=<uiToken>` is the one-time handoff from `jf local`: it becomes an HttpOnly cookie and the URL is cleaned.
 * Every Response built here carries SECURITY_HEADERS: config headers are not assumed to reach a proxy short-circuit.
 */
export function gatePage(req: Request, cfg: LocalConfig): Response | null {
  const host = req.headers.get("host");
  if (!allowedHost(host, cfg.port) || host === null) return forbidden();
  const url = new URL(req.url);
  const offered = url.searchParams.get(HANDOFF_PARAM);
  if (offered !== null && req.method.toUpperCase() === "GET") {
    if (!cfg.uiToken || !safeEqual(offered, cfg.uiToken)) return forbidden();
    url.searchParams.delete(HANDOFF_PARAM);
    const query = url.searchParams.toString();
    // Built from the validated Host, never from the request URL.
    const location = `http://${host}${url.pathname}${query ? `?${query}` : ""}`;
    const cookie = `${uiCookieName(cfg.port)}=${encodeURIComponent(cfg.uiToken)}; Path=/; HttpOnly; SameSite=Strict`;
    return new Response(null, {
      status: REDIRECT_STATUS,
      headers: { ...SECURITY_HEADERS, Location: location, "Set-Cookie": cookie, "Cache-Control": "no-store" },
    });
  }
  return authorizeUi(req, cfg);
}
