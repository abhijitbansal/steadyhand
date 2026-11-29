import { handlePreflight } from "@local/lib/ext";
import { withConfig } from "@local/lib/ext-route";
import { handleExtRunStatus } from "@local/lib/ext-run";

export const dynamic = "force-dynamic";

// POST only: Chrome sends `Origin` on every POST, and the origin gate needs it.
export const POST = withConfig(handleExtRunStatus);
export const OPTIONS = withConfig(handlePreflight);
