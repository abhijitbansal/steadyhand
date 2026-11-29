import { forbiddenNoStore, handleBankValue } from "@local/lib/bank-route";
import { localConfig } from "@local/lib/config";

export const dynamic = "force-dynamic";

/** POST only: one key's answer on an explicit Show click, never a GET a link or a prefetch could reach. */
export async function POST(req: Request): Promise<Response> {
  try {
    return await handleBankValue(req, localConfig());
  } catch {
    return forbiddenNoStore(); // unconfigured: fail closed
  }
}
