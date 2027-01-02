import { handlePreflight } from "@local/lib/ext";
import { handleExtApplyRunStatus } from "@local/lib/ext-apply-run";
import { withConfig } from "@local/lib/ext-route";

export const dynamic = "force-dynamic";

// POST only: Chrome leaves `Origin` out of some GETs, and the origin gate needs it.
export const POST = withConfig(handleExtApplyRunStatus);
export const OPTIONS = withConfig(handlePreflight);
