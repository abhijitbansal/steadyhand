import { handlePreflight } from "@local/lib/ext";
import { handleExtBank } from "@local/lib/ext-bank";
import { withConfig } from "@local/lib/ext-route";

export const dynamic = "force-dynamic";

export const POST = withConfig(handleExtBank);
export const OPTIONS = withConfig(handlePreflight);
