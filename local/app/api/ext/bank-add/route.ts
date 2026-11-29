import { handlePreflight } from "@local/lib/ext";
import { withConfig } from "@local/lib/ext-route";
import { handleExtBankAdd } from "@local/lib/ext-bank-add";

export const dynamic = "force-dynamic";

// POST only: Chrome sends `Origin` on every POST, and the origin gate needs it.
export const POST = withConfig(handleExtBankAdd);
export const OPTIONS = withConfig(handlePreflight);
