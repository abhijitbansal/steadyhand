import { forbidden } from "@local/lib/auth";
import { localConfig } from "@local/lib/config";
import { handleDoctor } from "@local/lib/doctor-route";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  try {
    return await handleDoctor(req, localConfig());
  } catch {
    return forbidden(); // unconfigured: fail closed
  }
}
