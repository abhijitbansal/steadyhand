import { handleExtLinkCheck, handlePreflight } from "@local/lib/ext";
import { withConfig } from "@local/lib/ext-route";

export const dynamic = "force-dynamic";

// The panel POSTs every request: Chrome sends `Origin` on every POST, and the origin gate needs it.
export const POST = withConfig(handleExtLinkCheck);
export const OPTIONS = withConfig(handlePreflight);
