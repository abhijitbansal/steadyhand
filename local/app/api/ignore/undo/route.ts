import { forbidden } from "@local/lib/auth";
import { handleIgnoreUndo } from "@local/lib/candidates-route";
import { localConfig } from "@local/lib/config";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  try {
    return await handleIgnoreUndo(req, localConfig());
  } catch {
    return forbidden(); // unconfigured: fail closed
  }
}
