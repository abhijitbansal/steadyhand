import { handleExtFile, handlePreflight } from "@local/lib/ext";
import { withConfig } from "@local/lib/ext-route";

export const dynamic = "force-dynamic";

export const GET = withConfig(handleExtFile);
// The panel POSTs this route: Chrome sends `Origin` on every POST, and the origin gate needs it.
export const POST = withConfig(handleExtFile);
export const OPTIONS = withConfig(handlePreflight);
