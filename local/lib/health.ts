import { createHash } from "node:crypto";
import { allowedHost, forbidden } from "./auth";
import type { LocalConfig } from "./config";
import { SECURITY_HEADERS } from "./security-headers";

const ID_LENGTH = 16;

/** What `jf local` compares against: `hashlib.sha256(token.encode()).hexdigest()[:16]` in jobfinder/local.py. */
export function healthId(uiToken: string): string {
  return createHash("sha256").update(uiToken).digest("hex").slice(0, ID_LENGTH);
}

/** Unauthenticated liveness plus identity proof. The Host check still applies; nothing else is returned. */
export function healthResponse(req: Request, cfg: LocalConfig): Response {
  if (!allowedHost(req.headers.get("host"), cfg.port)) return forbidden();
  return Response.json({ ok: true, id: healthId(cfg.uiToken) }, { headers: { ...SECURITY_HEADERS, "Cache-Control": "no-store" } });
}
