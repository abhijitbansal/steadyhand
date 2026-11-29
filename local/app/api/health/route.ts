import { localConfig } from "@local/lib/config";
import { healthResponse } from "@local/lib/health";

export const dynamic = "force-dynamic";

// Unauthenticated by design: `jf local` polls it to prove this process is its own server. Host check still applies.
export function GET(req: Request): Response {
  try {
    return healthResponse(req, localConfig());
  } catch {
    return new Response("local manager is not configured", { status: 500 });
  }
}
