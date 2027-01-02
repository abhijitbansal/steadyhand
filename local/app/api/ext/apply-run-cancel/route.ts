import { handlePreflight } from "@local/lib/ext";
import { handleExtApplyRunCancel } from "@local/lib/ext-apply-run";
import { withConfig } from "@local/lib/ext-route";

export const dynamic = "force-dynamic";

// POST only, like every route the panel writes through.
export const POST = withConfig(handleExtApplyRunCancel);
export const OPTIONS = withConfig(handlePreflight);
