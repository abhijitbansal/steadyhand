import { SECURITY_HEADERS } from "./security-headers";

/** JSON response for the API routes: security headers set by hand, never cached. */
export function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { ...SECURITY_HEADERS, "Cache-Control": "no-store" } });
}
