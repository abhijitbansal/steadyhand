import { forbidden } from "@local/lib/auth";
import { localConfig } from "@local/lib/config";
import { handleGitCommit } from "@local/lib/git-route";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  try {
    return await handleGitCommit(req, localConfig());
  } catch {
    return forbidden(); // unconfigured: fail closed
  }
}
