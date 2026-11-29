import { ACCESS_JWT_HEADER, AccessDenied, verifyAccess } from "@/lib/access";
import { markOwnerNet, unmarkOwnerNet } from "@/lib/db";
import { siteEnv } from "@/lib/env";
import { parseOwnerNetForm, sameOrigin } from "@/lib/owner-net-form";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" } as const;

function plain(status: number, text: string): Response {
  return new Response(text, { status, headers: { ...NO_STORE, "Content-Type": "text/plain; charset=utf-8" } });
}

// Marks or unmarks a network as the owner's, from the Visits block on /mc. Owner tier only, same-origin posts only.
// Cloudflare Access covers /mc/* as well; the JWT is still verified here, as /mc itself does.
export async function POST(request: Request): Promise<Response> {
  const env = siteEnv();
  try {
    const { tier } = await verifyAccess(request.headers.get(ACCESS_JWT_HEADER), {
      teamDomain: env.accessTeamDomain,
      aud: env.accessAud,
      ownerEmail: env.ownerEmail,
    });
    if (tier !== "owner") return plain(403, "Forbidden");
  } catch (error) {
    if (error instanceof AccessDenied) {
      console.warn(`owner-ip denied: ${error.name}`);
      return plain(403, "Forbidden");
    }
    throw error;
  }
  if (!sameOrigin(request)) return plain(403, "Forbidden");
  const action = parseOwnerNetForm(await request.formData());
  if (!action) return plain(400, "Bad request");
  if (action.kind === "mark") await markOwnerNet(env.db, action.net, action.label);
  else await unmarkOwnerNet(env.db, action.net);
  return new Response(null, { status: 303, headers: { ...NO_STORE, Location: "/mc#visits" } });
}
