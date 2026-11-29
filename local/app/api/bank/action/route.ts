import { forbiddenNoStore, handleBankAction } from "@local/lib/bank-route";
import { localConfig } from "@local/lib/config";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  try {
    return await handleBankAction(req, localConfig());
  } catch {
    return forbiddenNoStore(); // unconfigured: fail closed
  }
}
