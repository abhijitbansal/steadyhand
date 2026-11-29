import { siteEnv } from "@/lib/env";
import { servePdf } from "@/lib/pdf";
import { VISITOR_IP_HEADER } from "@/lib/ip";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const env = siteEnv();
  const preview = new URL(request.url).searchParams.get("preview") === "1";
  const asn = typeof env.cf?.asn === "number" ? env.cf.asn : null;
  const country = typeof env.cf?.country === "string" ? env.cf.country : null;
  return servePdf(
    { db: env.db, docs: env.docs, waitUntil: (promise) => env.ctx.waitUntil(promise) },
    { token, preview, ua: request.headers.get("user-agent"), asn, country, ip: request.headers.get(VISITOR_IP_HEADER), doc: "cover" },
  );
}
