import { HOW_IT_WORKS_HTML } from "@/content/diagram/how-it-works-page";
import { serveDiagram } from "@/lib/diagram";
import { siteEnv } from "@/lib/env";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return serveDiagram(siteEnv().db, token, HOW_IT_WORKS_HTML);
}
