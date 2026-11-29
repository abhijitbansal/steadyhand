import { handleAction } from "@local/lib/action-route";
import { forbidden } from "@local/lib/auth";
import { localConfig } from "@local/lib/config";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  try {
    return await handleAction(req, localConfig());
  } catch {
    return forbidden(); // unconfigured: fail closed
  }
}
