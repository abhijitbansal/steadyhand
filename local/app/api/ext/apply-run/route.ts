import { handlePreflight } from "@local/lib/ext";
import { handleExtApplyRun } from "@local/lib/ext-apply-run";
import { withConfig } from "@local/lib/ext-route";

export const dynamic = "force-dynamic";

// POST only, like form-plan: Chrome sends `Origin` on every POST, and the origin gate needs it. A route that starts a billed run is never a GET.
export const POST = withConfig(handleExtApplyRun);
export const OPTIONS = withConfig(handlePreflight);
