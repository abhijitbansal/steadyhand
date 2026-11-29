import { forbidden } from "@local/lib/auth";
import { localConfig } from "@local/lib/config";
import { handleDraftPdf } from "@local/lib/draft-preview";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  try {
    return await handleDraftPdf(req, localConfig());
  } catch {
    return forbidden(); // unconfigured: fail closed
  }
}
