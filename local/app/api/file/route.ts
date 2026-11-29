import { forbidden } from "@local/lib/auth";
import { localConfig } from "@local/lib/config";
import { handleFile } from "@local/lib/file-route";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  try {
    return await handleFile(req, localConfig());
  } catch {
    return forbidden(); // unconfigured: fail closed
  }
}
