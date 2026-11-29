import { forbidden } from "@local/lib/auth";
import { localConfig } from "@local/lib/config";
import { handleGitStatus } from "@local/lib/git-route";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  try {
    return await handleGitStatus(req, localConfig());
  } catch {
    return forbidden(); // unconfigured: fail closed
  }
}
